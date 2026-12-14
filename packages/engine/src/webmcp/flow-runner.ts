/**
 * Declarative `.webmcp` `kind: "flow"` execution engine (`docs/WEBMCP_SPEC.md`).
 *
 * Orchestrates 1..N `.webmcp` sites (via `WebMcpRegistry` or self-contained `bundledSites`):
 *   - `call`      : invokes `<siteAlias>.<toolName>` with field-level `permissions.dataFlow` DLP
 *   - `fanout`    : executes up to 8 read-only branches concurrently (`maxConcurrency <= 8`)
 *   - `transform` : filters/maps/aggregates via `CycladeExpr` (0 `eval`, < 1 ms)
 *   - `when`      : deterministic conditional branching
 *   - `forEach`   : bounded iteration (`maxItems <= 50`) aggregating results into `steps[id]`
 *   - `gate`      : explicit Commit Gate with computed summary & preview
 */

import type { CycladePage } from '../browser/browser';
import { evaluateCycladeExpr, interpolateCycladeExpr, type ExprScope } from './expr';
import { executeWebMcpTool, type WebMcpExecutionResult, type WebMcpReplayContext } from './replay';
import {
  validateWebMcpDocument,
  type WebMcpFlowDocument,
  type WebMcpRegistry,
  type WebMcpSiteDocument,
} from './schema';

export interface FlowExecutionContext {
  /** Site tool executor (defaults to `executeWebMcpTool`, injectable for tests). */
  callSiteTool?: (
    siteAlias: string,
    siteDoc: WebMcpSiteDocument,
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<WebMcpExecutionResult>;
  replayCtx?: WebMcpReplayContext;
  /** Optional isolated page factory for true concurrent `fanout` execution (never shares 1 `CycladePage` across `Promise.all`). */
  createPage?: () => Promise<CycladePage>;
  registry?: WebMcpRegistry;
  /** Require SHA-256 `integrity` on the flow document (defaults to `replayCtx.verifyIntegrity ?? true` for browser execution). */
  verifyIntegrity?: boolean;
  /** Optional pinned Ed25519 publisher public keys (PEM) enforced on the flow AND every executed site document. */
  trustedPublicKeys?: string[];
  confirmCommit?: boolean;
  onCommitGate?: (req: { stepId: string; summary: string; preview?: unknown }) => Promise<boolean> | boolean;
}

export interface FlowExecutionResult {
  ok: boolean;
  status: 'ok' | 'commit_gate' | 'needs_heal' | 'needs_auth_peek' | 'error';
  flowId: string;
  outputs: Record<string, unknown>;
  steps: Record<string, unknown>;
  trace: Array<{ stepId: string; kind: string; ok: boolean; note: string }>;
  elapsedMs: number;
  llmTokens: 0;
  gate?: {
    stepId: string;
    summary: string;
    preview?: unknown;
  };
  error?: string;
}

function resolveSiteForAlias(flow: WebMcpFlowDocument, alias: string, registry?: WebMcpRegistry): WebMcpSiteDocument {
  if (flow.bundledSites?.[alias]) return flow.bundledSites[alias];
  const ref = flow.uses?.[alias];
  if (!ref) throw new Error(`Site alias "${alias}" is not declared in uses / bundledSites of flow "${flow.id}"`);
  const found = registry?.getSite(ref.id);
  if (!found) throw new Error(`Site "${ref.id}" (alias "${alias}") not found in local registry ~/.cyclade/webmcp/`);
  return found;
}

function resolveArgsObject(rawArgs: Record<string, unknown> | undefined, scope: ExprScope): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!rawArgs) return out;
  for (const [k, v] of Object.entries(rawArgs)) {
    out[k] = interpolateCycladeExpr(v, scope);
  }
  return out;
}

type OriginFieldTaints = Map<string, Set<string>>;

interface FlowTaintState {
  /** Direct `call` steps: stepId -> source site alias (fields accessed on `steps.<id>.<f>` map directly to `(alias, f)`). */
  directStepOrigin: Map<string, string>;
  /** `fanout` steps: stepId -> (branchName -> source site alias). */
  branchStepOrigins: Map<string, Map<string, string>>;
  /** Derived (`transform`) steps: whole-step transitive `(origin -> sourceFields)` union. */
  derivedStepTaints: Map<string, OriginFieldTaints>;
  /** Derived (`transform`) object-literal steps: per-output-key transitive `(origin -> sourceFields)`. */
  derivedStepKeyTaints: Map<string, Map<string, OriginFieldTaints>>;
}

function mergeFieldTaints(target: OriginFieldTaints, src: OriginFieldTaints | undefined): void {
  if (!src) return;
  for (const [alias, fields] of src.entries()) {
    let dst = target.get(alias);
    if (!dst) {
      dst = new Set();
      target.set(alias, dst);
    }
    for (const f of fields) dst.add(f);
  }
}

function addOriginField(target: OriginFieldTaints, alias: string, field: string): void {
  let set = target.get(alias);
  if (!set) {
    set = new Set();
    target.set(alias, set);
  }
  set.add(field);
}

/** Splits a top-level `{ k1: expr1, k2: expr2 }` CycladeExpr object literal into per-key value expressions. */
function parseTopLevelObjectLiteral(expr: string): Map<string, string> | null {
  const s = expr.trim();
  if (!s.startsWith('{') || !s.endsWith('}')) return null;
  const inner = s.slice(1, -1);
  const out = new Map<string, string>();
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  const chunks: string[] = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '{' || ch === '[' || ch === '(') depth++;
    else if (ch === '}' || ch === ']' || ch === ')') {
      depth--;
      if (depth < 0) return null;
    } else if (ch === ',' && depth === 0) {
      chunks.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  if (depth !== 0 || quote !== null) return null;
  chunks.push(inner.slice(start));

  for (const rawChunk of chunks) {
    const chunk = rawChunk.trim();
    if (!chunk) continue;
    let colonIdx = -1;
    let cDepth = 0;
    let cQuote: string | null = null;
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      if (cQuote) {
        if (ch === '\\') { i++; continue; }
        if (ch === cQuote) cQuote = null;
        continue;
      }
      if (ch === '"' || ch === "'") { cQuote = ch; continue; }
      if (ch === '{' || ch === '[' || ch === '(') cDepth++;
      else if (ch === '}' || ch === ']' || ch === ')') cDepth--;
      else if (ch === ':' && cDepth === 0) { colonIdx = i; break; }
    }
    if (colonIdx <= 0) return null;
    const rawKey = chunk.slice(0, colonIdx).trim().replace(/^["']|["']$/g, '');
    const valExpr = chunk.slice(colonIdx + 1).trim();
    if (!rawKey || !valExpr) return null;
    out.set(rawKey, valExpr);
  }
  return out.size > 0 ? out : null;
}

/**
 * Sound transitive field-level taint collector.
 * Preserves true source field names across arbitrary `call -> transform -> forEach -> call` chains
 * so relabeling `{ orderId: steps.bank.iban }` or `forEach over: [{ orderId: steps.bank.secretBalance }]`
 * NEVER launders a forbidden field past `permissions.dataFlow.fields[]`!
 */
function collectReferencedOriginFields(
  exprOrObj: unknown,
  state: FlowTaintState,
  varTaints: Map<string, OriginFieldTaints>,
): OriginFieldTaints {
  const txt = typeof exprOrObj === 'string' ? exprOrObj : JSON.stringify(exprOrObj ?? '');
  const out: OriginFieldTaints = new Map();
  const knownSteps = new Set<string>([
    ...state.directStepOrigin.keys(),
    ...state.branchStepOrigins.keys(),
    ...state.derivedStepTaints.keys(),
  ]);

  for (const stepId of knownSteps) {
    const escStep = stepId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Match `steps.<id>`, `steps.<id>.<f1>`, `steps.<id>.<f1>.<f2>`, `steps.<id>['f1']`, or dynamic `steps.<id>[expr]`
    const re = new RegExp(
      `steps\\.${escStep}(?:(?:\\.([a-zA-Z0-9_]+)|\\[['"]([a-zA-Z0-9_]+)['"]\\]|\\[([^\\]]+)\\])(?:\\.([a-zA-Z0-9_]+)|\\[['"]([a-zA-Z0-9_]+)['"]\\])?)?`,
      'g',
    );
    let m: RegExpExecArray | null;
    while ((m = re.exec(txt)) !== null) {
      const f1 = m[1] || m[2];
      const dynamicBracket = m[3];
      const f2 = m[4] || m[5];

      const directAlias = state.directStepOrigin.get(stepId);
      if (directAlias) {
        if (!f1 || dynamicBracket) addOriginField(out, directAlias, '*');
        else {
          addOriginField(out, directAlias, f1);
          if (f2) addOriginField(out, directAlias, `${f1}.${f2}`);
        }
        continue;
      }

      const branchMap = state.branchStepOrigins.get(stepId);
      if (branchMap) {
        if (!f1 || dynamicBracket) {
          for (const alias of branchMap.values()) addOriginField(out, alias, '*');
        } else {
          const bAlias = branchMap.get(f1);
          if (bAlias) {
            addOriginField(out, bAlias, f2 || '*');
          } else {
            for (const alias of branchMap.values()) addOriginField(out, alias, '*');
          }
        }
        continue;
      }

      // Derived (`transform`) step: ALWAYS inherit the original source field taints, NOT the relabeled key!
      const keyMap = state.derivedStepKeyTaints.get(stepId);
      if (f1 && !dynamicBracket && keyMap && keyMap.has(f1)) {
        mergeFieldTaints(out, keyMap.get(f1));
      } else {
        mergeFieldTaints(out, state.derivedStepTaints.get(stepId));
      }
    }
  }

  for (const [varName, inheritedTaints] of varTaints.entries()) {
    const escVar = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|[^a-zA-Z0-9_$.])${escVar}(?:\\.([a-zA-Z0-9_]+)|\\[['"]([a-zA-Z0-9_]+)['"]\\])?(?=$|[^a-zA-Z0-9_$])`, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(txt)) !== null) {
      const prop = m[1] || m[2];
      for (const [alias, srcFields] of inheritedTaints.entries()) {
        for (const sf of srcFields) {
          if (sf === '*' && prop) {
            addOriginField(out, alias, prop);
          } else {
            // Preserve the true source field name `sf` so `forEach over: [{ orderId: steps.bank.secretBalance }]`
            // keeps taint `(bank, 'secretBalance')` when accessed as `row.orderId`!
            addOriginField(out, alias, sf);
          }
        }
      }
    }
  }
  return out;
}

/** Verifies `permissions.dataFlow` (both site edges AND `fields[]` whitelists) when data originating from one site flows into another site. */
function enforceDataFlowPermission(
  flow: WebMcpFlowDocument,
  targetAlias: string,
  rawArgs: Record<string, unknown> | undefined,
  state: FlowTaintState,
  varTaints: Map<string, OriginFieldTaints>,
): void {
  const rules = flow.permissions?.dataFlow;
  if (!rules || !rawArgs) return;

  const referencedMap = collectReferencedOriginFields(rawArgs, state, varTaints);
  for (const [srcAlias, fields] of referencedMap.entries()) {
    if (srcAlias === targetAlias) continue;
    const matchingRules = rules.filter((r) => r.from === srcAlias && r.to === targetAlias);
    if (matchingRules.length === 0) {
      throw new Error(
        `permissions.dataFlow violation: data flow from "${srcAlias}" to "${targetAlias}" is forbidden in "${flow.id}"`,
      );
    }
    const allowedFields = new Set<string>();
    let allowAll = false;
    for (const r of matchingRules) {
      if (!Array.isArray(r.fields) || r.fields.length === 0 || r.fields.includes('*')) {
        allowAll = true;
      } else {
        for (const f of r.fields) allowedFields.add(f);
      }
    }
    if (!allowAll) {
      const rawRefs = [...fields];
      for (const f of rawRefs) {
        if (f === '*') {
          throw new Error(
            `permissions.dataFlow violation: passing whole object from "${srcAlias}" to "${targetAlias}" is forbidden (allowed fields: [${[...allowedFields].join(', ')}])`,
          );
        }
        if (!f.includes('.') && rawRefs.some((other) => other.startsWith(`${f}.`))) {
          continue;
        }
        const leaf = f.includes('.') ? f.slice(f.lastIndexOf('.') + 1) : f;
        if (!allowedFields.has(f) && !allowedFields.has(leaf)) {
          throw new Error(
            `permissions.dataFlow violation: field "${f}" from "${srcAlias}" to "${targetAlias}" is not allowed (permitted: [${[...allowedFields].join(', ')}])`,
          );
        }
      }
    }
  }
}

export async function executeWebMcpFlow(
  flow: WebMcpFlowDocument,
  inputArgs: Record<string, unknown>,
  ctx: FlowExecutionContext,
): Promise<FlowExecutionResult> {
  const t0 = Date.now();
  const effectiveTrustedKeys = ctx.trustedPublicKeys ?? ctx.replayCtx?.trustedPublicKeys;
  const requireIntegrity =
    ctx.verifyIntegrity !== undefined
      ? ctx.verifyIntegrity
      : ctx.replayCtx
        ? ctx.replayCtx.verifyIntegrity !== false
        : false;
  const validation = validateWebMcpDocument(flow, {
    requireIntegrity,
    ...(effectiveTrustedKeys && effectiveTrustedKeys.length > 0 ? { trustedPublicKeys: effectiveTrustedKeys } : {}),
  });
  if (!validation.valid) {
    return {
      ok: false,
      status: 'error',
      flowId: String((flow as { id?: string })?.id || 'invalid'),
      outputs: {},
      steps: {},
      trace: [],
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
      error: `Refused to execute invalid .webmcp flow: ${validation.errors.join('; ')}`,
    };
  }

  const stepsOut: Record<string, unknown> = {};
  const taintState: FlowTaintState = {
    directStepOrigin: new Map(),
    branchStepOrigins: new Map(),
    derivedStepTaints: new Map(),
    derivedStepKeyTaints: new Map(),
  };
  const trace: FlowExecutionResult['trace'] = [];

  const invokeCall = async (
    callSpec: string,
    rawArgs: Record<string, unknown> | undefined,
    scope: ExprScope,
    varTaints: Map<string, OriginFieldTaints>,
    requireReadOnly: boolean,
    isolatedPage?: CycladePage,
  ): Promise<{ alias: string; res: WebMcpExecutionResult }> => {
    const [alias, toolName] = callSpec.split('.');
    if (!alias || !toolName) throw new Error(`Invalid call format: "${callSpec}" (expected "alias.toolName")`);
    const siteDoc = resolveSiteForAlias(flow, alias, ctx.registry);
    const toolDef = siteDoc.tools.find((t) => t.name === toolName);
    if (!toolDef) throw new Error(`Tool "${toolName}" not found in site "${siteDoc.id}"`);
    if (requireReadOnly && !toolDef.annotations.readOnlyHint) {
      throw new Error(`fanout forbidden on "${callSpec}": only readOnlyHint=true tools may run in fanout`);
    }
    enforceDataFlowPermission(flow, alias, rawArgs, taintState, varTaints);
    const args = resolveArgsObject(rawArgs, scope);

    if (ctx.callSiteTool) {
      const res = await ctx.callSiteTool(alias, siteDoc, toolName, args);
      return { alias, res };
    }
    if (!ctx.replayCtx) {
      throw new Error('FlowExecutionContext requires replayCtx or callSiteTool');
    }
    const res = await executeWebMcpTool(siteDoc, toolName, args, {
      ...ctx.replayCtx,
      ...(effectiveTrustedKeys && effectiveTrustedKeys.length > 0 ? { trustedPublicKeys: effectiveTrustedKeys } : {}),
      ...(isolatedPage ? { page: isolatedPage } : {}),
      confirmCommit: Boolean(ctx.confirmCommit && flow.permissions?.allowCommit !== false),
    });
    return { alias, res };
  };

  const runSteps = async (
    stepList: Array<Record<string, unknown>>,
    extraScope: ExprScope,
    varTaints: Map<string, OriginFieldTaints>,
  ): Promise<FlowExecutionResult | null> => {
    for (const st of stepList) {
      const id = String(st.id || `step_${trace.length + 1}`);
      const kind = String(st.kind || '');
      const scope: ExprScope = { input: inputArgs, steps: stepsOut, ...extraScope };

      if (typeof st.when === 'string' && !evaluateCycladeExpr(st.when, scope)) {
        trace.push({ stepId: id, kind, ok: true, note: 'skipped (when=false)' });
        continue;
      }

      if (kind === 'call') {
        const { alias, res } = await invokeCall(
          String(st.call || ''),
          st.args as Record<string, unknown> | undefined,
          scope,
          varTaints,
          false,
        );
        taintState.directStepOrigin.set(id, alias);
        stepsOut[id] = res.outputs;
        trace.push({ stepId: id, kind, ok: res.ok, note: `${String(st.call)} -> ${res.status}` });
        if (!res.ok) {
          return {
            ok: false,
            status: res.status === 'needs_heal' ? 'needs_heal' : res.status === 'commit_gate_blocked' ? 'commit_gate' : 'error',
            flowId: flow.id,
            outputs: {},
            steps: stepsOut,
            trace,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            error: res.error || res.commitGate?.message || `Step "${id}" failed`,
          };
        }
        continue;
      }

      if (kind === 'fanout') {
        if (!st.branches || typeof st.branches !== 'object' || Array.isArray(st.branches)) {
          throw new Error(
            `Invalid fanout "${id}": branches must be an object keyed by branch name (e.g. { a: { call: "site.tool" } }), not an array`,
          );
        }
        const branches = st.branches as Record<string, { call: string; args?: Record<string, unknown> }>;
        const entries = Object.entries(branches).slice(0, 8);
        const maxConcurrency = Math.max(1, Math.min(8, Number(st.maxConcurrency) || entries.length || 1));
        const branchOut: Record<string, unknown> = {};
        const branchAliasMap = new Map<string, string>();
        let results: Array<{ bName: string; res: WebMcpExecutionResult }>;
        if ((ctx.callSiteTool || ctx.createPage) && maxConcurrency > 1) {
          results = new Array(entries.length);
          let cursor = 0;
          const worker = async () => {
            while (cursor < entries.length) {
              const idx = cursor++;
              const [bName, bSpec] = entries[idx];
              const isolated = !ctx.callSiteTool && ctx.createPage ? await ctx.createPage() : undefined;
              try {
                const { alias, res } = await invokeCall(bSpec.call, bSpec.args, scope, varTaints, true, isolated);
                branchAliasMap.set(bName, alias);
                results[idx] = { bName, res };
              } finally {
                if (isolated) await isolated.close().catch(() => {});
              }
            }
          };
          await Promise.all(Array.from({ length: Math.min(maxConcurrency, entries.length) }, () => worker()));
        } else {
          results = [];
          for (const [bName, bSpec] of entries) {
            const { alias, res } = await invokeCall(bSpec.call, bSpec.args, scope, varTaints, true);
            branchAliasMap.set(bName, alias);
            results.push({ bName, res });
          }
        }
        const failedBranches: Array<{ bName: string; res: WebMcpExecutionResult }> = [];
        for (const item of results) {
          if (!item) continue;
          branchOut[item.bName] = item.res.ok ? item.res.outputs : null;
          if (!item.res.ok) failedBranches.push(item);
        }
        stepsOut[id] = branchOut;
        taintState.branchStepOrigins.set(id, branchAliasMap);
        if (failedBranches.length > 0 && st.continueOnError !== true) {
          const summary = failedBranches
            .map((f) => `${f.bName}: ${f.res.error || f.res.status}`)
            .join('; ');
          trace.push({
            stepId: id,
            kind,
            ok: false,
            note: `${failedBranches.length}/${entries.length} branch(es) failed (${summary})`,
          });
          const firstFail = failedBranches[0].res;
          return {
            ok: false,
            status:
              firstFail.status === 'needs_heal'
                ? 'needs_heal'
                : firstFail.status === 'commit_gate_blocked'
                  ? 'commit_gate'
                  : 'error',
            flowId: flow.id,
            outputs: {},
            steps: stepsOut,
            trace,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            error: `fanout "${id}" failed: ${summary}`,
          };
        }
        trace.push({ stepId: id, kind, ok: true, note: `${entries.length} read-only branch(es)` });
        continue;
      }

      if (kind === 'transform') {
        const expr = String(st.expr || '');
        const val = evaluateCycladeExpr(expr, scope);
        stepsOut[id] = val;
        // Propagate true source field taints (per-key for object literals + whole-step union)
        const inherited = collectReferencedOriginFields(expr, taintState, varTaints);
        taintState.derivedStepTaints.set(id, inherited);
        const objEntries = parseTopLevelObjectLiteral(expr);
        if (objEntries) {
          const keyMap = new Map<string, OriginFieldTaints>();
          for (const [k, vExpr] of objEntries.entries()) {
            keyMap.set(k, collectReferencedOriginFields(vExpr, taintState, varTaints));
          }
          taintState.derivedStepKeyTaints.set(id, keyMap);
        }
        trace.push({ stepId: id, kind, ok: true, note: `transform (${Array.isArray(val) ? val.length + ' items' : typeof val})` });
        continue;
      }

      if (kind === 'gate') {
        const summary = String(interpolateCycladeExpr(String(st.summary || 'Confirmation required'), scope));
        const preview = typeof st.previewExpr === 'string' ? evaluateCycladeExpr(st.previewExpr, scope) : undefined;
        let gateApproved = Boolean(ctx.confirmCommit);
        if (!gateApproved) {
          const handler = ctx.onCommitGate;
          if (typeof handler === 'function') {
            try { gateApproved = Boolean(await handler({ stepId: id, summary, preview })); } catch { gateApproved = false; }
          } else if (ctx.replayCtx?.page?.getCommitGateHandler?.()) {
            const pgHandler = ctx.replayCtx.page.getCommitGateHandler!();
            if (pgHandler) {
              try {
                gateApproved = Boolean(
                  await pgHandler({
                    action: 'flow_gate',
                    target: summary,
                    url: ctx.replayCtx.page.world?.url || '',
                    reason: 'FLOW_COMMIT_GATE',
                  }),
                );
              } catch {
                gateApproved = false;
              }
            }
          }
        }
        if (!gateApproved) {
          trace.push({ stepId: id, kind, ok: false, note: `commit_gate: ${summary}` });
          return {
            ok: false,
            status: 'commit_gate',
            flowId: flow.id,
            outputs: {},
            steps: stepsOut,
            trace,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            gate: { stepId: id, summary, preview },
          };
        }
        trace.push({ stepId: id, kind, ok: true, note: `confirmed: ${summary}` });
        continue;
      }

      if (kind === 'forEach') {
        const overExpr = String(st.over || '');
        const rawList = evaluateCycladeExpr(overExpr, scope);
        const list = Array.isArray(rawList) ? rawList : [];
        const maxItems = Math.min(50, Math.max(1, Number(st.maxItems) || 20));
        const asVar = String(st.as || 'item');
        // Support canonical `steps` as well as legacy `do`
        const body = (Array.isArray(st.steps) ? st.steps : Array.isArray(st.do) ? st.do : []) as Array<Record<string, unknown>>;
        const inherited = collectReferencedOriginFields(overExpr, taintState, varTaints);
        const innerVarTaints = new Map<string, OriginFieldTaints>(varTaints);
        if (inherited.size > 0) innerVarTaints.set(asVar, inherited);
        const bodyIds = body.map((b, idx) => String(b.id || `step_${idx + 1}`));
        const collected: unknown[] = [];
        const aggTaints: OriginFieldTaints = new Map();
        mergeFieldTaints(aggTaints, inherited);
        let ran = 0;
        for (const el of list.slice(0, maxItems)) {
          const innerScope = { ...extraScope, [asVar]: el };
          const stop = await runSteps(body, innerScope, innerVarTaints);
          if (stop) return stop;
          if (bodyIds.length === 1) {
            collected.push(stepsOut[bodyIds[0]]);
          } else if (bodyIds.length > 1) {
            const snap: Record<string, unknown> = {};
            for (const bid of bodyIds) snap[bid] = stepsOut[bid];
            collected.push(snap);
          }
          for (const bid of bodyIds) {
            mergeFieldTaints(aggTaints, taintState.derivedStepTaints.get(bid));
            const directOrigin = taintState.directStepOrigin.get(bid);
            if (directOrigin) addOriginField(aggTaints, directOrigin, '*');
          }
          ran++;
        }
        stepsOut[id] = collected;
        if (aggTaints.size > 0) {
          taintState.derivedStepTaints.set(id, aggTaints);
        }
        trace.push({ stepId: id, kind, ok: true, note: `forEach ${ran}/${list.length} items` });
        continue;
      }

      throw new Error(`Unknown flow primitive "${kind}" at step "${id}"`);
    }
    return null;
  };

  try {
    const earlyStop = await runSteps(flow.steps as unknown as Array<Record<string, unknown>>, {}, new Map());
    if (earlyStop) return earlyStop;

    const outputs: Record<string, unknown> = {};
    const finalScope: ExprScope = { input: inputArgs, steps: stepsOut };
    if (flow.outputs) {
      for (const [k, expr] of Object.entries(flow.outputs)) {
        const trimmed = typeof expr === 'string' ? expr.trim() : '';
        const m = /^\{\{\s*(.+?)\s*\}\}$/.exec(trimmed);
        outputs[k] = evaluateCycladeExpr(m ? m[1] : expr, finalScope);
      }
    }

    return {
      ok: true,
      status: 'ok',
      flowId: flow.id,
      outputs,
      steps: stepsOut,
      trace,
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
    };
  } catch (err) {
    return {
      ok: false,
      status: 'error',
      flowId: flow.id,
      outputs: {},
      steps: stepsOut,
      trace,
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

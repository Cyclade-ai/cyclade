/**
 * Moteur d'exécution déclaratif `.webmcp` `kind: "flow"` (`docs/03-WEBMCP-SPEC-AND-COMPILER.md §4`).
 *
 * Orchestre 1 à N sites `.webmcp` (modulaires via `WebMcpRegistry` OU autonomes via `bundledSites`) :
 *   - `call`      : appelle `<siteAlias>.<toolName>` avec vérification `permissions.dataFlow`
 *   - `fanout`    : exécute N branches lecture-seule (`readOnlyHint: true`, `maxConcurrency <= 8`)
 *   - `transform` : filtre / trie / agrège via `CycladeExpr` (0 `eval`, < 1 ms)
 *   - `when`      : branchement conditionnel déterministe
 *   - `forEach`   : boucle strictement bornée (`maxItems <= 50`)
 *   - `gate`      : Commit Gate explicite avec résumé calculé et aperçu avant poursuite !
 */

import type { CycladePage } from '../browser/browser';
import { evaluateCycladeExpr, interpolateCycladeExpr, type ExprScope } from './expr';
import { executeWebMcpTool, type WebMcpExecutionResult, type WebMcpReplayContext } from './replay';
import type { WebMcpFlowDocument, WebMcpRegistry, WebMcpSiteDocument } from './schema';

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

/** Collects all source site aliases tainted by an expression or raw args object (including `steps.*` AND bound `forEach` variables). */
function collectReferencedOrigins(
  exprOrObj: unknown,
  stepOrigins: Map<string, Set<string>>,
  varOrigins: Map<string, Set<string>>,
): Set<string> {
  const txt = typeof exprOrObj === 'string' ? exprOrObj : JSON.stringify(exprOrObj ?? '');
  const out = new Set<string>();
  for (const [stepId, aliases] of stepOrigins.entries()) {
    if (txt.includes(`steps.${stepId}`)) {
      for (const a of aliases) out.add(a);
    }
  }
  for (const [varName, aliases] of varOrigins.entries()) {
    const varRe = new RegExp(`(?:^|[^a-zA-Z0-9_$])${varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-zA-Z0-9_$])`);
    if (varRe.test(txt)) {
      for (const a of aliases) out.add(a);
    }
  }
  return out;
}

/** Collects accessed field names per source site alias (supporting `steps.<id>.<field>`, `steps.<id>.<branch>.<field>`, and bound `forEach` vars). */
function collectReferencedOriginFields(
  exprOrObj: unknown,
  stepOrigins: Map<string, Set<string>>,
  varOrigins: Map<string, Set<string>>,
): Map<string, Set<string>> {
  const txt = typeof exprOrObj === 'string' ? exprOrObj : JSON.stringify(exprOrObj ?? '');
  const out = new Map<string, Set<string>>();
  const addField = (alias: string, field: string) => {
    let set = out.get(alias);
    if (!set) {
      set = new Set();
      out.set(alias, set);
    }
    set.add(field);
  };
  for (const [stepId, aliases] of stepOrigins.entries()) {
    const escStep = stepId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`steps\\.${escStep}(?:\\.([a-zA-Z0-9_]+)(?:\\.([a-zA-Z0-9_]+))?)?`, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(txt)) !== null) {
      const f1 = m[1];
      const f2 = m[2];
      for (const a of aliases) {
        if (!f1) addField(a, '*');
        else {
          addField(a, f1);
          if (f2) addField(a, `${f1}.${f2}`);
        }
      }
    }
  }
  for (const [varName, aliases] of varOrigins.entries()) {
    const escVar = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|[^a-zA-Z0-9_$.])${escVar}(?:\\.([a-zA-Z0-9_]+))?(?=$|[^a-zA-Z0-9_$])`, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(txt)) !== null) {
      const f1 = m[1] || '*';
      for (const a of aliases) addField(a, f1);
    }
  }
  return out;
}

/** Verifies `permissions.dataFlow` (both site edges AND `fields[]` whitelists) when data originating from one site flows into another site. */
function enforceDataFlowPermission(
  flow: WebMcpFlowDocument,
  targetAlias: string,
  rawArgs: Record<string, unknown> | undefined,
  stepOrigins: Map<string, Set<string>>,
  varOrigins: Map<string, Set<string>>,
): void {
  const rules = flow.permissions?.dataFlow;
  if (!rules || !rawArgs) return;

  const referencedMap = collectReferencedOriginFields(rawArgs, stepOrigins, varOrigins);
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
      // For each accessed field path (or `branch.field` for fanout), verify it is whitelisted!
      const rawRefs = [...fields];
      for (const f of rawRefs) {
        if (f === '*') {
          throw new Error(
            `permissions.dataFlow violation: passing whole object from "${srcAlias}" to "${targetAlias}" is forbidden (allowed fields: [${[...allowedFields].join(', ')}])`,
          );
        }
        // If `f` is a branch prefix paired with `f.<leaf>` (e.g. `siteA` + `siteA.price`), check the leaf path instead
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
  const stepsOut: Record<string, unknown> = {};
  const stepOrigins = new Map<string, Set<string>>();
  const trace: FlowExecutionResult['trace'] = [];

  const invokeCall = async (
    callSpec: string,
    rawArgs: Record<string, unknown> | undefined,
    scope: ExprScope,
    varOrigins: Map<string, Set<string>>,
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
    enforceDataFlowPermission(flow, alias, rawArgs, stepOrigins, varOrigins);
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
      ...(isolatedPage ? { page: isolatedPage } : {}),
      confirmCommit: Boolean(ctx.confirmCommit && flow.permissions?.allowCommit !== false),
    });
    return { alias, res };
  };

  const runSteps = async (
    stepList: Array<Record<string, unknown>>,
    extraScope: ExprScope,
    varOrigins: Map<string, Set<string>>,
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
          varOrigins,
          false,
        );
        stepOrigins.set(id, new Set([alias]));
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
        const originSet = new Set<string>();
        // Concurrency safety: NEVER interleave `Promise.all` on the SAME `CycladePage`!
        // Run concurrently (bounded by `maxConcurrency`) when custom `callSiteTool` or `createPage()` factory provides isolated pages;
        // otherwise execute read-only branches sequentially on the shared page to prevent CDP state corruption.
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
                const { alias, res } = await invokeCall(bSpec.call, bSpec.args, scope, varOrigins, true, isolated);
                originSet.add(alias);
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
            const { alias, res } = await invokeCall(bSpec.call, bSpec.args, scope, varOrigins, true);
            originSet.add(alias);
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
        stepOrigins.set(id, originSet);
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
        // Propagate origins from BOTH `steps.*` AND bound `forEach` variables into `stepOrigins`!
        const inherited = collectReferencedOrigins(expr, stepOrigins, varOrigins);
        stepOrigins.set(id, inherited);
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
        const body = (Array.isArray(st.do) ? st.do : []) as Array<Record<string, unknown>>;
        const inherited = collectReferencedOrigins(overExpr, stepOrigins, varOrigins);
        const innerVarOrigins = new Map<string, Set<string>>(varOrigins);
        if (inherited.size > 0) innerVarOrigins.set(asVar, inherited);
        let ran = 0;
        for (const el of list.slice(0, maxItems)) {
          const innerScope = { ...extraScope, [asVar]: el };
          const stop = await runSteps(body, innerScope, innerVarOrigins);
          if (stop) return stop;
          ran++;
        }
        trace.push({ stepId: id, kind, ok: true, note: `forEach ${ran}/${list.length} items` });
        continue;
      }

      throw new Error(`Unknown flow primitive "${kind}" at step "${id}"`);
    }
    return null;
  };

  try {
    const earlyStop = await runSteps(flow.steps, {}, new Map());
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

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

import { FORBIDDEN_EXPR_PROTO_KEYS, FORBIDDEN_PROTO_KEYS } from '../security/redact';
import { evaluateCycladeExpr, interpolateCycladeExpr, type ExprScope } from './expr';
import { executeWebMcpTool } from './replay-steps';
import {
  validateSchemaInputs,
  type WebMcpExecutionResult,
  type WebMcpReplayContext,
  type WebMcpReplayPage,
} from './replay-types';
import {
  MAX_FLOW_DYNAMIC_STEPS,
  MAX_FOREACH_DEPTH,
  type WebMcpFlowDocument,
  type WebMcpPatchOverlay,
  type WebMcpSiteDocument,
} from './schema-types';
import type { WebMcpRegistry } from './registry';
import { validateWebMcpDocument } from './schema-validate';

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
  createPage?: () => Promise<WebMcpReplayPage>;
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
  warnings?: string[];
  error?: string;
}

function resolveSiteForAlias(flow: WebMcpFlowDocument, alias: string, registry?: WebMcpRegistry): WebMcpSiteDocument {
  if (flow.bundledSites?.[alias]) return flow.bundledSites[alias];
  const ref = flow.uses?.[alias];
  if (!ref) throw new Error(`Site alias "${alias}" is not declared in uses / bundledSites of flow "${flow.id}"`);
  const found = registry?.getSite(ref.id);
  const registryDir = registry?.webmcpDir || '~/.cyclade/webmcp/';
  if (!found) throw new Error(`Site "${ref.id}" (alias "${alias}") not found in local registry ${registryDir}`);
  return found;
}

const FORBIDDEN_ARG_KEYS = FORBIDDEN_PROTO_KEYS;
const MAX_FLOW_ARG_DEPTH = 8;

function isStrictPrefix(a: string[], b: string[]): boolean {
  if (a.length >= b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function extractLeafPaths(paths: string[][]): string[][] {
  return paths.filter((p) => !paths.some((q) => isStrictPrefix(p, q)));
}

function resolveArgsValue(
  raw: unknown,
  scope: ExprScope,
  depth = 0,
  onLeafPath?: (path: string[]) => void,
): unknown {
  if (depth > MAX_FLOW_ARG_DEPTH) {
    throw new Error(`Flow arguments exceed maximum nesting depth (${MAX_FLOW_ARG_DEPTH})`);
  }
  if (typeof raw === 'string') {
    if (!onLeafPath) return interpolateCycladeExpr(raw, scope);
    // Compute leaf paths PER individual expression evaluation so a second arg/template
    // can NEVER shadow or elide a forbidden access in an earlier expression!
    const exprPaths: string[][] = [];
    const val = interpolateCycladeExpr(raw, scope, { onAccess: (p) => exprPaths.push(p) });
    for (const lp of extractLeafPaths(exprPaths)) onLeafPath(lp);
    return val;
  }
  if (Array.isArray(raw)) return raw.map((el) => resolveArgsValue(el, scope, depth + 1, onLeafPath));
  if (raw && typeof raw === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (FORBIDDEN_ARG_KEYS.has(k)) continue;
      out[k] = resolveArgsValue(v, scope, depth + 1, onLeafPath);
    }
    return out;
  }
  return raw;
}

function resolveArgsObject(
  rawArgs: Record<string, unknown> | undefined,
  scope: ExprScope,
  onLeafPath?: (path: string[]) => void,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!rawArgs) return out;
  for (const [k, v] of Object.entries(rawArgs)) {
    if (FORBIDDEN_ARG_KEYS.has(k)) continue;
    out[k] = resolveArgsValue(v, scope, 0, onLeafPath);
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

/** Splits a top-level `{ k1: expr1, k2: expr2 }` CycladeExpr object literal into ordered per-key value expressions. */
function parseTopLevelObjectLiteral(expr: string): Array<[string, string]> | null {
  const s = expr.trim();
  if (!s.startsWith('{') || !s.endsWith('}')) return null;
  const inner = s.slice(1, -1);
  const out: Array<[string, string]> = [];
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
    out.push([rawKey, valExpr]);
  }
  return out.length > 0 ? out : null;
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
          addOriginField(out, directAlias, f2 ? `${f1}.${f2}` : f1);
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

/**
 * Maps dynamically recorded `CycladeExpr` leaf property/index accesses (computed per expression!) AND any whole
 * step-output objects leaked into `resolvedVal` into sound `(originAlias -> fields)` taints!
 */
function collectDynamicOriginFields(
  leafPaths: string[][],
  resolvedVal: unknown,
  stepsOut: Record<string, unknown>,
  state: FlowTaintState,
  varTaints: Map<string, OriginFieldTaints>,
): OriginFieldTaints {
  const out: OriginFieldTaints = new Map();

  // Detect direct leakage of whole `stepsOut[stepId]` / fanout branch objects in `resolvedVal`
  // AND fail closed if nesting depth exceeds `MAX_FLOW_ARG_DEPTH`!
  const leakedWholePaths: string[][] = [];
  const stepObjToPath = new Map<object, string[]>();
  stepObjToPath.set(stepsOut, ['steps']);
  for (const [sid, sval] of Object.entries(stepsOut)) {
    if (sval && typeof sval === 'object') {
      stepObjToPath.set(sval, ['steps', sid]);
      if (state.branchStepOrigins.has(sid) && !Array.isArray(sval)) {
        for (const [bName, bVal] of Object.entries(sval as Record<string, unknown>)) {
          if (bVal && typeof bVal === 'object') {
            stepObjToPath.set(bVal, ['steps', sid, bName]);
          }
        }
      }
    }
  }
  const visited = new Set<object>();
  const scanLeakedObjects = (node: unknown, depth = 0): void => {
    if (!node || typeof node !== 'object') return;
    if (depth > MAX_FLOW_ARG_DEPTH) {
      // Fail closed: cannot verify deeper subtrees are free of leaked step objects
      leakedWholePaths.push(['steps']);
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);
    const leaked = stepObjToPath.get(node);
    if (leaked) leakedWholePaths.push(leaked);
    if (Array.isArray(node)) {
      for (const el of node) scanLeakedObjects(el, depth + 1);
    } else {
      for (const v of Object.values(node as Record<string, unknown>)) scanLeakedObjects(v, depth + 1);
    }
  };
  scanLeakedObjects(resolvedVal);

  const recordPath = (p: string[]) => {
    if (p.length === 0) return;
    const root = p[0];
    if (root === 'steps') {
      if (p.length === 1) {
        for (const alias of state.directStepOrigin.values()) addOriginField(out, alias, '*');
        for (const bm of state.branchStepOrigins.values()) {
          for (const alias of bm.values()) addOriginField(out, alias, '*');
        }
        for (const dt of state.derivedStepTaints.values()) mergeFieldTaints(out, dt);
        return;
      }
      const stepId = p[1];
      const fieldSegs = p.slice(2).filter((seg) => !/^\d+$/.test(seg));
      const f1 = fieldSegs[0];
      const fullPath = fieldSegs.join('.');

      const directAlias = state.directStepOrigin.get(stepId);
      if (directAlias) {
        if (!fullPath) addOriginField(out, directAlias, '*');
        else addOriginField(out, directAlias, fullPath);
        return;
      }

      const branchMap = state.branchStepOrigins.get(stepId);
      if (branchMap) {
        if (!f1) {
          for (const alias of branchMap.values()) addOriginField(out, alias, '*');
        } else {
          const bAlias = branchMap.get(f1);
          if (bAlias) {
            const branchFieldPath = fieldSegs.slice(1).join('.');
            addOriginField(out, bAlias, branchFieldPath || '*');
          } else {
            for (const alias of branchMap.values()) addOriginField(out, alias, '*');
          }
        }
        return;
      }

      const keyMap = state.derivedStepKeyTaints.get(stepId);
      if (f1 && keyMap && keyMap.has(f1)) {
        mergeFieldTaints(out, keyMap.get(f1));
      } else {
        mergeFieldTaints(out, state.derivedStepTaints.get(stepId));
      }
      return;
    }

    const inheritedTaints = varTaints.get(root);
    if (inheritedTaints) {
      const propPath = p.slice(1).filter((seg) => !/^\d+$/.test(seg)).join('.');
      for (const [alias, srcFields] of inheritedTaints.entries()) {
        for (const sf of srcFields) {
          if (sf === '*' && propPath) addOriginField(out, alias, propPath);
          else addOriginField(out, alias, sf);
        }
      }
    }
  };

  for (const p of leafPaths) recordPath(p);
  for (const p of leakedWholePaths) recordPath(p);
  return out;
}

/** Verifies `permissions.dataFlow` (both site edges AND `fields[]` whitelists) when data originating from one site flows into another site. */
function enforceDataFlowPermission(
  flow: WebMcpFlowDocument,
  targetAlias: string,
  rawArgs: Record<string, unknown> | undefined,
  state: FlowTaintState,
  varTaints: Map<string, OriginFieldTaints>,
  dynamicTaints?: OriginFieldTaints,
): void {
  const rules = flow.permissions?.dataFlow;
  if (!rules || !rawArgs) return;

  const referencedMap = collectReferencedOriginFields(rawArgs, state, varTaints);
  mergeFieldTaints(referencedMap, dynamicTaints);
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
      const allowedList = [...allowedFields];
      for (const f of rawRefs) {
        if (f === '*') {
          throw new Error(
            `permissions.dataFlow violation: passing whole object from "${srcAlias}" to "${targetAlias}" is forbidden (allowed fields: [${allowedList.join(', ')}])`,
          );
        }
        // Strict exact path membership OR explicit whitelisted parent prefix (ZERO prefix-elision, ZERO bare leaf collision!)
        const isPermitted =
          allowedFields.has(f) ||
          (f.includes('.') && allowedList.some((af) => f.startsWith(`${af}.`)));
        if (!isPermitted) {
          throw new Error(
            `permissions.dataFlow violation: field "${f}" from "${srcAlias}" to "${targetAlias}" is not allowed (permitted: [${allowedList.join(', ')}])`,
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

  const flowInputCheck = validateSchemaInputs(
    flow.inputSchema as Record<string, unknown> | undefined,
    inputArgs,
    flow.id,
  );
  if (!flowInputCheck.ok) {
    return {
      ok: false,
      status: 'error',
      flowId: flow.id,
      outputs: {},
      steps: {},
      trace: [],
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
      error: flowInputCheck.error,
    };
  }
  const effectiveInputArgs = flowInputCheck.args;

  const stepsOut: Record<string, unknown> = Object.create(null);
  const taintState: FlowTaintState = {
    directStepOrigin: new Map(),
    branchStepOrigins: new Map(),
    derivedStepTaints: new Map(),
    derivedStepKeyTaints: new Map(),
  };
  const clearStepTaints = (stepId: string) => {
    taintState.directStepOrigin.delete(stepId);
    taintState.branchStepOrigins.delete(stepId);
    taintState.derivedStepTaints.delete(stepId);
    taintState.derivedStepKeyTaints.delete(stepId);
  };
  const trace: FlowExecutionResult['trace'] = [];
  const flowWarnings: string[] = [];
  const failFlow = (
    status: Exclude<FlowExecutionResult['status'], 'ok'>,
    extra?: Partial<Pick<FlowExecutionResult, 'error' | 'gate'>>,
  ): FlowExecutionResult => ({
    ok: false,
    status,
    flowId: flow.id,
    outputs: {},
    steps: stepsOut,
    trace,
    elapsedMs: Date.now() - t0,
    llmTokens: 0,
    ...(extra?.gate ? { gate: extra.gate } : {}),
    ...(flowWarnings.length > 0 ? { warnings: flowWarnings } : {}),
    ...(extra?.error !== undefined ? { error: extra.error } : {}),
  });

  const commitForbidden = flow.permissions?.allowCommit === false;

  const invokeCall = async (
    callSpec: string,
    rawArgs: Record<string, unknown> | undefined,
    scope: ExprScope,
    varTaints: Map<string, OriginFieldTaints>,
    requireReadOnly: boolean,
    isolatedPage?: WebMcpReplayPage,
  ): Promise<{ alias: string; res: WebMcpExecutionResult }> => {
    const [alias, toolName] = callSpec.split('.');
    if (!alias || !toolName) throw new Error(`Invalid call format: "${callSpec}" (expected "alias.toolName")`);
    const siteDoc = resolveSiteForAlias(flow, alias, ctx.registry);
    const toolDef = siteDoc.tools.find((t) => t.name === toolName);
    if (!toolDef) throw new Error(`Tool "${toolName}" not found in site "${siteDoc.id}"`);
    if (requireReadOnly && !toolDef.annotations.readOnlyHint) {
      throw new Error(`fanout forbidden on "${callSpec}": only readOnlyHint=true tools may run in fanout`);
    }
    const accessedPaths: string[][] = [];
    const args = resolveArgsObject(rawArgs, scope, (p) => accessedPaths.push(p));
    const dynTaints = collectDynamicOriginFields(accessedPaths, args, stepsOut, taintState, varTaints);
    enforceDataFlowPermission(flow, alias, rawArgs, taintState, varTaints, dynTaints);
    if (commitForbidden && (toolDef.annotations?.destructiveHint || toolDef.annotations?.consequentialHint)) {
      return {
        alias,
        res: {
          ok: false,
          status: 'commit_gate_blocked',
          speed: 2,
          siteId: siteDoc.id,
          toolName,
          outputs: {},
          steps: [],
          elapsedMs: 0,
          llmTokens: 0,
          url: '',
          commitGate: {
            stepId: callSpec,
            label: toolName,
            reason: 'FLOW_ALLOW_COMMIT_FALSE',
            message: `Flow "${flow.id}" forbids commits (permissions.allowCommit=false): blocked "${callSpec}"`,
          },
          error: `Flow "${flow.id}" forbids commits (permissions.allowCommit=false): blocked "${callSpec}"`,
        },
      };
    }

    if (ctx.callSiteTool) {
      const res = await ctx.callSiteTool(alias, siteDoc, toolName, args);
      return { alias, res };
    }
    if (!ctx.replayCtx) {
      throw new Error('FlowExecutionContext requires replayCtx or callSiteTool');
    }
    let sitePatch: WebMcpPatchOverlay | null = null;
    const regPatch = ctx.registry?.getPatch(siteDoc.id) ?? null;
    if (regPatch) {
      if (siteDoc.integrity && regPatch.targetIntegrity && regPatch.targetIntegrity === siteDoc.integrity) {
        sitePatch = regPatch;
      } else {
        trace.push({
          stepId: `overlay:${siteDoc.id}`,
          kind: 'warn',
          ok: true,
          note: `Skipped stale registry patch overlay for "${siteDoc.id}" (targetIntegrity mismatch)`,
        });
      }
    }
    if (!sitePatch && ctx.replayCtx.patchOverlay?.targetId === siteDoc.id) {
      sitePatch = ctx.replayCtx.patchOverlay;
    }
    const res = await executeWebMcpTool(siteDoc, toolName, args, {
      ...ctx.replayCtx,
      patchOverlay: sitePatch,
      ...(effectiveTrustedKeys && effectiveTrustedKeys.length > 0 ? { trustedPublicKeys: effectiveTrustedKeys } : {}),
      ...(isolatedPage ? { page: isolatedPage } : {}),
      ...(commitForbidden
        ? { allowCommit: false, confirmCommit: false, onCommitGate: undefined }
        : {
            confirmCommit:
              ctx.confirmCommit !== undefined ? Boolean(ctx.confirmCommit) : Boolean(ctx.replayCtx.confirmCommit),
          }),
    });
    return { alias, res };
  };

  let dynamicStepExecutions = 0;
  const reservedExplicitIds = new Set<string>();
  const collectExplicitIds = (arr: unknown[]): void => {
    for (const raw of arr) {
      const st = raw as Record<string, unknown> | null;
      if (!st || typeof st !== 'object') continue;
      if (typeof st.id === 'string' && st.id.trim()) reservedExplicitIds.add(st.id.trim());
      if (Array.isArray(st.steps)) collectExplicitIds(st.steps);
      if (Array.isArray(st.do)) collectExplicitIds(st.do);
    }
  };
  collectExplicitIds(flow.steps as unknown[]);
  const allocateStepId = (rawId: unknown): string => {
    if (typeof rawId === 'string' && rawId.trim()) return rawId.trim();
    let idx = trace.length + 1;
    while (
      reservedExplicitIds.has(`step_${idx}`) ||
      Object.prototype.hasOwnProperty.call(stepsOut, `step_${idx}`) ||
      taintState.directStepOrigin.has(`step_${idx}`) ||
      taintState.branchStepOrigins.has(`step_${idx}`) ||
      taintState.derivedStepTaints.has(`step_${idx}`)
    ) {
      idx++;
    }
    const generated = `step_${idx}`;
    reservedExplicitIds.add(generated);
    return generated;
  };

  const runSteps = async (
    stepList: Array<Record<string, unknown>>,
    extraScope: ExprScope,
    varTaints: Map<string, OriginFieldTaints>,
    forEachDepth = 0,
  ): Promise<FlowExecutionResult | null> => {
    for (const st of stepList) {
      dynamicStepExecutions++;
      if (dynamicStepExecutions > MAX_FLOW_DYNAMIC_STEPS) {
        throw new Error(
          `Flow "${flow.id}" exceeded maximum dynamic step executions (${MAX_FLOW_DYNAMIC_STEPS})`,
        );
      }
      const id = allocateStepId(st.id);
      if (FORBIDDEN_ARG_KEYS.has(id)) {
        throw new Error(`Forbidden flow step id "${id}"`);
      }
      const kind = String(st.kind || '');
      const scope: ExprScope = { input: effectiveInputArgs, steps: stepsOut, ...extraScope };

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
        clearStepTaints(id);
        taintState.directStepOrigin.set(id, alias);
        stepsOut[id] = res.outputs;
        if (Array.isArray(res.warnings)) {
          for (const w of res.warnings) flowWarnings.push(`${id}: ${w}`);
        }
        trace.push({ stepId: id, kind, ok: res.ok, note: `${String(st.call)} -> ${res.status}` });
        if (!res.ok) {
          return failFlow(
            res.status === 'needs_heal' ? 'needs_heal' : res.status === 'commit_gate_blocked' ? 'commit_gate' : 'error',
            { error: res.error || res.commitGate?.message || `Step "${id}" failed` },
          );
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
        const branchOut: Record<string, unknown> = Object.create(null);
        const branchAliasMap = new Map<string, string>();
        let results: Array<{ bName: string; res: WebMcpExecutionResult }>;
        const makeBranchErr = (callSpec: string, err: unknown): WebMcpExecutionResult => ({
          ok: false,
          status: 'error',
          speed: 2,
          siteId: callSpec.split('.')[0] || flow.id,
          toolName: callSpec.split('.')[1] || 'unknown',
          outputs: {},
          steps: [],
          elapsedMs: 0,
          llmTokens: 0,
          url: '',
          error: err instanceof Error ? err.message : String(err),
        });
        const runBranch = async (bName: string, bSpec: { call: string; args?: Record<string, unknown> }, useIsolated: boolean) => {
          let isolated: WebMcpReplayPage | undefined;
          try {
            if (useIsolated && !ctx.callSiteTool && ctx.createPage) {
              isolated = await ctx.createPage();
            }
            const { alias, res } = await invokeCall(bSpec.call, bSpec.args, scope, varTaints, true, isolated);
            branchAliasMap.set(bName, alias);
            return { bName, res };
          } catch (err) {
            // Preserve hard security/policy errors (permissions.dataFlow / readOnlyHint violations) even with continueOnError!
            const msg = err instanceof Error ? err.message : String(err);
            if (/permissions\.dataFlow|fanout forbidden/i.test(msg)) throw err;
            if (st.continueOnError !== true) throw err;
            return { bName, res: makeBranchErr(bSpec.call, err) };
          } finally {
            if (isolated?.close) await isolated.close().catch(() => {});
          }
        };
        if ((ctx.callSiteTool || ctx.createPage) && maxConcurrency > 1) {
          results = new Array(entries.length);
          let cursor = 0;
          const worker = async () => {
            while (cursor < entries.length) {
              const idx = cursor++;
              const [bName, bSpec] = entries[idx];
              results[idx] = await runBranch(bName, bSpec, true);
            }
          };
          await Promise.all(Array.from({ length: Math.min(maxConcurrency, entries.length) }, () => worker()));
        } else {
          results = [];
          for (const [bName, bSpec] of entries) {
            results.push(await runBranch(bName, bSpec, false));
          }
        }
        const failedBranches: Array<{ bName: string; res: WebMcpExecutionResult }> = [];
        for (const item of results) {
          if (!item) continue;
          branchOut[item.bName] = item.res.ok ? item.res.outputs : null;
          if (Array.isArray(item.res.warnings)) {
            for (const w of item.res.warnings) flowWarnings.push(`${id}.${item.bName}: ${w}`);
          }
          if (!item.res.ok) failedBranches.push(item);
        }
        clearStepTaints(id);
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
          return failFlow(
            firstFail.status === 'needs_heal' ? 'needs_heal' : firstFail.status === 'commit_gate_blocked' ? 'commit_gate' : 'error',
            { error: `fanout "${id}" failed: ${summary}` },
          );
        }
        trace.push({ stepId: id, kind, ok: true, note: `${entries.length} read-only branch(es)` });
        continue;
      }

      if (kind === 'transform') {
        const expr = String(st.expr || '');
        const objEntries = parseTopLevelObjectLiteral(expr);
        // Compute value & transitive taints BEFORE clearing/overwriting `stepsOut[id]` so self-referential
        // or reused step IDs NEVER lose prior-step `permissions.dataFlow` taints!
        let val: unknown;
        let inherited: OriginFieldTaints;
        let keyMap: Map<string, OriginFieldTaints> | null = null;
        if (objEntries) {
          // Single-pass evaluation for top-level `{ k: expr }` object literals (zero double evaluation!)
          const valObj: Record<string, unknown> = {};
          keyMap = new Map<string, OriginFieldTaints>();
          inherited = new Map();
          for (const [k, vExpr] of objEntries) {
            if (FORBIDDEN_EXPR_PROTO_KEYS.has(k)) continue;
            const kPaths: string[][] = [];
            const kVal = evaluateCycladeExpr(vExpr, scope, { onAccess: (p) => kPaths.push(p) });
            valObj[k] = kVal;
            const kTaints = collectReferencedOriginFields(vExpr, taintState, varTaints);
            mergeFieldTaints(kTaints, collectDynamicOriginFields(extractLeafPaths(kPaths), kVal, stepsOut, taintState, varTaints));
            const existingKeyTaint = keyMap.get(k);
            if (existingKeyTaint) {
              mergeFieldTaints(existingKeyTaint, kTaints);
            } else {
              keyMap.set(k, kTaints);
            }
            mergeFieldTaints(inherited, kTaints);
          }
          val = valObj;
        } else {
          const accessedPaths: string[][] = [];
          val = evaluateCycladeExpr(expr, scope, { onAccess: (p) => accessedPaths.push(p) });
          inherited = collectReferencedOriginFields(expr, taintState, varTaints);
          mergeFieldTaints(inherited, collectDynamicOriginFields(extractLeafPaths(accessedPaths), val, stepsOut, taintState, varTaints));
        }
        clearStepTaints(id);
        stepsOut[id] = val;
        taintState.derivedStepTaints.set(id, inherited);
        if (keyMap) taintState.derivedStepKeyTaints.set(id, keyMap);
        trace.push({ stepId: id, kind, ok: true, note: `transform (${Array.isArray(val) ? val.length + ' items' : typeof val})` });
        continue;
      }

      if (kind === 'gate') {
        const summary = String(interpolateCycladeExpr(String(st.summary || 'Confirmation required'), scope));
        const previewRaw =
          typeof st.previewExpr === 'string'
            ? st.previewExpr
            : typeof st.preview === 'string'
              ? st.preview
              : undefined;
        const preview = previewRaw ? evaluateCycladeExpr(previewRaw, scope) : undefined;
        // Security invariant: `permissions.allowCommit === false` fails closed UNCONDITIONALLY —
        // NEVER invoke `onCommitGate` or `page.getCommitGateHandler()` and NEVER honor `confirmCommit: true`!
        let gateApproved = false;
        if (!commitForbidden) {
          gateApproved = Boolean(ctx.confirmCommit);
          if (!gateApproved) {
            const handler = ctx.onCommitGate;
            if (typeof handler === 'function') {
              try {
                const d: unknown = await handler({ stepId: id, summary, preview });
                gateApproved = d === true || d === 'allow';
              } catch { gateApproved = false; }
            } else if (ctx.replayCtx?.page?.getCommitGateHandler?.()) {
              const pgHandler = ctx.replayCtx.page.getCommitGateHandler!();
              if (pgHandler) {
                try {
                  const d: unknown = await pgHandler({
                    action: 'flow_gate',
                    target: summary,
                    url: ctx.replayCtx.page.world?.url || '',
                    reason: 'FLOW_COMMIT_GATE',
                  });
                  gateApproved = d === true || d === 'allow';
                } catch {
                  gateApproved = false;
                }
              }
            }
          }
        }
        if (!gateApproved) {
          trace.push({
            stepId: id,
            kind,
            ok: false,
            note: `commit_gate: ${summary}${commitForbidden ? ' (permissions.allowCommit=false)' : ''}`,
          });
          return failFlow('commit_gate', { gate: { stepId: id, summary, preview } });
        }
        trace.push({ stepId: id, kind, ok: true, note: `confirmed: ${summary}` });
        continue;
      }

      if (kind === 'forEach') {
        if (forEachDepth + 1 > MAX_FOREACH_DEPTH) {
          throw new Error(`Flow "${flow.id}" exceeded maximum forEach nesting depth (${MAX_FOREACH_DEPTH})`);
        }
        const overExpr = String(st.over || '');
        const overPaths: string[][] = [];
        const rawList = evaluateCycladeExpr(overExpr, scope, { onAccess: (p) => overPaths.push(p) });
        const list = Array.isArray(rawList) ? rawList : [];
        const maxItems = Math.min(50, Math.max(1, Number(st.maxItems) || 20));
        const asVar = String(st.as || 'item');
        // Support canonical `steps` as well as legacy `do`
        const body = (Array.isArray(st.steps) ? st.steps : Array.isArray(st.do) ? st.do : []) as Array<Record<string, unknown>>;
        const inherited = collectReferencedOriginFields(overExpr, taintState, varTaints);
        mergeFieldTaints(inherited, collectDynamicOriginFields(extractLeafPaths(overPaths), rawList, stepsOut, taintState, varTaints));
        const innerVarTaints = new Map<string, OriginFieldTaints>(varTaints);
        if (inherited.size > 0) innerVarTaints.set(asVar, inherited);
        const bodyIds = body.map((b, idx) =>
          typeof b.id === 'string' && b.id.trim() ? b.id.trim() : `step_${idx + 1}`,
        );
        const collected: unknown[] = [];
        const aggTaints: OriginFieldTaints = new Map();
        mergeFieldTaints(aggTaints, inherited);
        let ran = 0;
        for (const el of list.slice(0, maxItems)) {
          // Clear per-iteration body outputs & taints BEFORE running so `when: false` NEVER bleeds prior iteration data!
          for (const bid of bodyIds) {
            delete stepsOut[bid];
            clearStepTaints(bid);
          }
          const innerScope = { ...extraScope, [asVar]: el };
          const stop = await runSteps(body, innerScope, innerVarTaints, forEachDepth + 1);
          if (stop) return stop;
          if (bodyIds.length === 1) {
            collected.push(Object.prototype.hasOwnProperty.call(stepsOut, bodyIds[0]) ? stepsOut[bodyIds[0]] : null);
          } else if (bodyIds.length > 1) {
            const snap: Record<string, unknown> = {};
            for (const bid of bodyIds) {
              snap[bid] = Object.prototype.hasOwnProperty.call(stepsOut, bid) ? stepsOut[bid] : null;
            }
            collected.push(snap);
          }
          for (const bid of bodyIds) {
            mergeFieldTaints(aggTaints, taintState.derivedStepTaints.get(bid));
            const directOrigin = taintState.directStepOrigin.get(bid);
            if (directOrigin) addOriginField(aggTaints, directOrigin, '*');
            const branchMap = taintState.branchStepOrigins.get(bid);
            if (branchMap) {
              for (const bAlias of branchMap.values()) addOriginField(aggTaints, bAlias, '*');
            }
          }
          ran++;
        }
        clearStepTaints(id);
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
    const finalScope: ExprScope = { input: effectiveInputArgs, steps: stepsOut };
    if (flow.outputs) {
      for (const [k, expr] of Object.entries(flow.outputs)) {
        if (FORBIDDEN_ARG_KEYS.has(k)) continue;
        if (typeof expr !== 'string') {
          outputs[k] = expr;
          continue;
        }
        outputs[k] = expr.includes('{{')
          ? interpolateCycladeExpr(expr, finalScope)
          : evaluateCycladeExpr(expr, finalScope);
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
      ...(flowWarnings.length > 0 ? { warnings: flowWarnings } : {}),
    };
  } catch (err) {
    return failFlow('error', { error: err instanceof Error ? err.message : String(err) });
  }
}

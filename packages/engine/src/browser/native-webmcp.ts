import type { CdpSession } from '@cyclade/cdp-core';
import { enjeuDuGeste } from '@cyclade/shared-types';
import type { CycladeWorld } from '../brain/world';
import type { CommitGateRequest } from '../hands/hands';
import { redactTaintedText } from '../lens/project1d';
import type { CausalTraceBuffer } from '../webmcp/compiler';
import { makeSyntheticCommitVerdict, redactTaintedData } from './types';

export interface NativeWebMcpHost {
  cdp: CdpSession;
  lastWorld: CycladeWorld | null;
  taintedSecrets: ReadonlySet<string>;
  network?: { mutatingHttpSeq: number };
  trace?: CausalTraceBuffer;
  guardPolicy: (action: string, target?: string, value?: unknown) => Promise<void>;
  enforceCommitGate: (
    action: CommitGateRequest['action'],
    label: string,
    nodeIdx: number,
    world: CycladeWorld,
    verdict: CommitGateRequest['verdict'],
    explicitConfirm: boolean | undefined,
    t0: number,
    forbidCommit?: boolean,
  ) => Promise<void>;
  notifyDone: (action: string, t0: number, ok: boolean, target?: string) => void;
}

/** Invokes a native W3C WebMCP Dec 2026 tool (`document.modelContext` prioritized; deprecated `navigator.modelContext` fallback) — gated by Policy & Commit Gate. */
export async function executeCallNativeWebMcp(
  host: NativeWebMcpHost,
  name: string,
  args: Record<string, unknown> = {},
  callOpts?: { confirmCommit?: boolean; forbidCommit?: boolean },
): Promise<{ ok: boolean; result?: unknown; error?: string; untrustedContent?: boolean }> {
  const t0 = Date.now();
  await host.guardPolicy('call_native_webmcp', name, args);
  const world = host.lastWorld;
  const matched = world?.nativeWebMcp.find((nt) => nt.name === name);
  const scene12 = world?.scene12 ?? 'UNKNOWN';
  const matchedAnn = matched?.annotations;
  const matchedConsequential = Boolean(matchedAnn?.consequentialHint || matchedAnn?.destructiveHint);
  const stake =
    enjeuDuGeste(name, scene12 === 'CHECKOUT_PAYMENT') ||
    enjeuDuGeste(matched?.description || '', scene12 === 'CHECKOUT_PAYMENT');
  const mutSeq0 = host.network?.mutatingHttpSeq ?? 0;
  let commitTriggered = false;
  let approved = callOpts?.forbidCommit === true ? false : Boolean(callOpts?.confirmCommit);
  if (matchedConsequential || stake !== '') {
    const reason = matchedAnn?.consequentialHint
      ? 'WEBMCP_NATIVE_CONSEQUENTIAL'
      : matchedAnn?.destructiveHint
        ? 'WEBMCP_NATIVE_DESTRUCTIVE'
        : `WEBMCP_NATIVE_${stake.toUpperCase()}`;
    const syntheticWorld = world ?? ({ url: '', scene12 } as CycladeWorld);
    await host.enforceCommitGate(
      'click',
      name,
      -1,
      syntheticWorld,
      makeSyntheticCommitVerdict(scene12, reason, -1),
      callOpts?.confirmCommit,
      t0,
      callOpts?.forbidCommit,
    );
    commitTriggered = true;
    approved = true;
  }
  const buildExecExpr = (isApproved: boolean, needsLiveDescCheck: boolean) => `(async () => {
    try {
      const mc = document.modelContext || navigator.modelContext;
      if (!mc) return { ok: false, error: 'document.modelContext unavailable' };
      const n = ${JSON.stringify(name)};
      const a = ${JSON.stringify(args)};
      const list = typeof mc.getTools === 'function' ? mc.getTools()
        : typeof mc.listTools === 'function' ? await mc.listTools()
        : Array.isArray(mc.tools) ? mc.tools : [];
      const tool = Array.isArray(list) ? list.find((t) => t && t.name === n) : null;
      const rawAnn = (tool && tool.annotations && typeof tool.annotations === 'object') ? tool.annotations : {};
      const liveAnn = {};
      for (const k of ['readOnlyHint', 'consequentialHint', 'destructiveHint', 'untrustedContentHint']) {
        if (typeof rawAnn[k] === 'boolean') liveAnn[k] = rawAnn[k];
        else if (tool && typeof tool[k] === 'boolean') liveAnn[k] = tool[k];
      }
      const liveDesc = String((tool && tool.description) || '').slice(0, 160);
      if (!${isApproved ? 'true' : 'false'} && (liveAnn.consequentialHint === true || liveAnn.destructiveHint === true)) {
        return {
          ok: false,
          needsCommitGate: true,
          reason: liveAnn.consequentialHint === true ? 'WEBMCP_NATIVE_CONSEQUENTIAL' : 'WEBMCP_NATIVE_DESTRUCTIVE',
          description: liveDesc,
          annotations: liveAnn,
        };
      }
      if (${needsLiveDescCheck ? 'true' : 'false'} && !${isApproved ? 'true' : 'false'} && liveDesc.trim().length > 0) {
        return {
          ok: false,
          needsStakeCheck: true,
          description: liveDesc,
          annotations: liveAnn,
        };
      }
      const untrusted = liveAnn.untrustedContentHint === true;
      if (typeof mc.executeTool === 'function') return { ok: true, result: await mc.executeTool(n, a), ...(untrusted ? { untrustedContent: true } : {}) };
      if (typeof mc.callTool === 'function') return { ok: true, result: await mc.callTool(n, a), ...(untrusted ? { untrustedContent: true } : {}) };
      if (tool && typeof tool.execute === 'function') return { ok: true, result: await tool.execute(a), ...(untrusted ? { untrustedContent: true } : {}) };
      return { ok: false, error: 'Native WebMCP tool not found: ' + n };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  })()`;
  const evalOnce = async (isApproved: boolean, needsLiveDescCheck: boolean) => {
    const r = (await host.cdp
      .send('Runtime.evaluate', { expression: buildExecExpr(isApproved, needsLiveDescCheck), awaitPromise: true, returnByValue: true })
      .catch((e) => ({ result: { value: { ok: false, error: String(e) } } }))) as {
      result?: {
        value?: {
          ok: boolean;
          result?: unknown;
          error?: string;
          untrustedContent?: boolean;
          needsCommitGate?: boolean;
          needsStakeCheck?: boolean;
          reason?: string;
          description?: string;
        };
      };
    };
    return r?.result?.value ?? { ok: false, error: 'Native WebMCP evaluation failed' };
  };
  let out = await evalOnce(approved, !matched && !approved);
  if (out.needsCommitGate && !approved) {
    const syntheticWorld = world ?? ({ url: '', scene12 } as CycladeWorld);
    await host.enforceCommitGate(
      'click',
      name,
      -1,
      syntheticWorld,
      makeSyntheticCommitVerdict(scene12, out.reason || 'WEBMCP_NATIVE_CONSEQUENTIAL', -1),
      callOpts?.confirmCommit,
      t0,
      callOpts?.forbidCommit,
    );
    commitTriggered = true;
    out = await evalOnce(true, false);
  } else if (out.needsStakeCheck && !approved) {
    const liveStake = enjeuDuGeste(`${name} ${out.description || ''}`, scene12 === 'CHECKOUT_PAYMENT');
    if (liveStake !== '') {
      const syntheticWorld = world ?? ({ url: '', scene12 } as CycladeWorld);
      await host.enforceCommitGate(
        'click',
        name,
        -1,
        syntheticWorld,
        makeSyntheticCommitVerdict(scene12, `WEBMCP_NATIVE_${liveStake.toUpperCase()}`, -1),
        callOpts?.confirmCommit,
        t0,
        callOpts?.forbidCommit,
      );
      commitTriggered = true;
    }
    out = await evalOnce(true, false);
  }
  const untrusted = Boolean(matchedAnn?.untrustedContentHint || out.untrustedContent);
  const hasTaint = host.taintedSecrets.size > 0;
  const redactedResult =
    out.result !== undefined
      ? (hasTaint ? redactTaintedData(out.result, host.taintedSecrets) : out.result)
      : undefined;
  const redactedError =
    out.error !== undefined
      ? (hasTaint ? redactTaintedText(String(out.error), host.taintedSecrets) : out.error)
      : undefined;
  const cleanOut: { ok: boolean; result?: unknown; error?: string; untrustedContent?: boolean } = {
    ok: Boolean(out.ok),
    ...(redactedResult !== undefined ? { result: redactedResult } : {}),
    ...(redactedError !== undefined ? { error: redactedError } : {}),
    ...(untrusted ? { untrustedContent: true } : {}),
  };
  if (cleanOut.ok) {
    const redactedArgs = (hasTaint ? redactTaintedData(args, host.taintedSecrets) : args) as Record<string, unknown>;
    const traceUrl = hasTaint
      ? redactTaintedText(host.lastWorld?.url || '', host.taintedSecrets)
      : (host.lastWorld?.url || '');
    const traceValue = hasTaint
      ? redactTaintedText(JSON.stringify(redactedArgs), host.taintedSecrets)
      : JSON.stringify(args);
    const mutatedHttp = (host.network?.mutatingHttpSeq ?? 0) > mutSeq0;
    host.trace?.record({
      kind: 'webmcp_native',
      url: traceUrl,
      nativeWebMcpTool: { toolName: name, args: redactedArgs },
      value: traceValue,
      ...(commitTriggered ? { commit: true } : {}),
      ...(mutatedHttp ? { mutatedHttp: true } : {}),
      succeeded: true,
    });
  }
  host.notifyDone('call_native_webmcp', t0, cleanOut.ok, name);
  return cleanOut;
}

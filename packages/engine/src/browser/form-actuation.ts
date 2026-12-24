import { mkRef } from '@cyclade/cdp-core';
import { enjeuDuGeste } from '@cyclade/shared-types';
import {
  evaluateEffectiveCommitGuard,
  evaluateFormSubmitCommitGuard,
  performSelect,
  performToggle,
  performType,
} from '../hands/hands';
import { valueMatches } from '../hands/input-value';
import { settleAfterAction, waitForDocumentReady, waitWhileBusy } from '../hands/stabilizer';
import { isOneTimeCode } from '../labels';
import { isSelectLikeControl, isToggleLikeControl } from '../shared/obstacles';
import { prepareFieldPaint } from '../retina/capture';
import { sensitiveSubmissions } from '../retina/control-identity';
import { buildSemanticAnchorFromNode } from '../webmcp/anchor-resolver';
import { AbortError, CycladeError, TargetNotFoundError } from './errors';
import { validateExpectation } from './evidence';
import { beginFieldTasks, recordsFieldTasks, type FieldTasks } from './field-tasks';
import { bindFields, fieldInterruption, parseFieldEdits, visibleFields, type FieldEdit } from './fields';
import { verifyNativeSubmission } from './native-submission';
import {
  assertHandleEpochFresh,
  revealClippedControlInInnerPane,
  assertSameRowLive,
  verifyHandleIdentityLive,
} from './node-resolver';
import { finishWithCondition, observeAfterSubmit } from './observe';
import { defaultSubmitter } from './action-reviews';
import { lookBeforeActing } from './optical-look';
import type { PageRuntimeHost } from './page-host';
import { validateUntil } from './text-wait';
import { computeTraceTransition } from './trace-hooks';
import {
  actionView,
  type ActionOptions,
  type FieldPaint,
  type PageActionOutcome,
  type ResolveNodeOptions,
} from './types';

export async function executeFillFields(
  host: PageRuntimeHost,
  edits: ReturnType<typeof parseFieldEdits>,
  url: string | undefined,
  settleMs: number | undefined,
  signal: AbortSignal | undefined,
): Promise<PageActionOutcome & { verified: number; invalid: number[] }> {
  const t0 = Date.now();
  let before = host.lastWorld;
  let attempted = false;
  let ok = false;
  try {
    await host.ensureNavigationGuardReady();
    const check = () => {
      host.checkAborted();
      if (signal?.aborted) throw new AbortError();
    };
    check();
    const failures = host.network.appFailureSeq;
    let openingPaint: FieldPaint = null;
    if (url) {
      const epoch = host.cdp.hardNavEpoch;
      const { result: opened, paint } = await host.navigateToInternal(url, undefined, { signal });
      check();
      if (
        !opened.ok ||
        opened.botChallenge ||
        opened.url !== url ||
        opened.httpStatus === undefined ||
        opened.httpStatus < 200 ||
        opened.httpStatus >= 300 ||
        host.cdp.hardNavEpoch === epoch ||
        opened.world !== host.lastWorld ||
        !opened.world.retina.documentKey ||
        opened.world.retina.navigationEpoch !== host.cdp.navEpoch ||
        host.cdp.transport.isLoadingMainFrame()
      ) {
        throw fieldInterruption('document');
      }
      before = opened.world;
      openingPaint = paint;
    }
    for (const edit of edits) {
      check();
      if (
        url &&
        (before !== host.lastWorld ||
          before?.retina.navigationEpoch !== host.cdp.navEpoch ||
          host.cdp.transport.isLoadingMainFrame())
      ) {
        throw fieldInterruption('document');
      }
      if (host.network.appFailureSeq !== failures) throw fieldInterruption('network');
      await host.guardPolicy('type', edit.label, edit.to);
    }
    check();
    const fieldGroup = {
      objectId: undefined as string | undefined,
      settleMs,
      waitForIdle: (ms: number) => host.network.waitForAppIdle(ms),
    };
    const wait = (appRequestSeqBefore: number, tasks?: FieldTasks) =>
      settleAfterAction(host.cdp, {
        mode: 'input',
        fieldGroup: { ...fieldGroup, tasks, lastReply: () => host.network.appFinishedAt },
        getInflightRequests: () => host.network.inflightAppCount,
        getAppRequestSeq: () => host.network.appRequestSeq,
        appRequestSeqBefore,
        maxMs: Math.max(1200, (settleMs ?? 0) + 600),
      });
    const quiet = () => {
      const pending = host.network.inflightAppCount;
      if (host.network.appFailureSeq !== failures) throw fieldInterruption('network');
      if (pending) throw fieldInterruption('pending');
    };
    let verifiedSeq = host.network.appRequestSeq;
    const readFields = async (paint: FieldPaint = null, seq = host.network.appRequestSeq) => {
      const pending = host.network.inflightAppCount;
      const observed = paint ? await host.observeWithPaint(paint) : await host.observe();
      if (!pending && host.network.appRequestSeq === seq && !host.network.inflightAppCount) {
        verifiedSeq = seq;
        return observed;
      }
      check();
      if (host.network.appFailureSeq !== failures) throw fieldInterruption('network');
      const settled = await wait(pending ? seq - 1 : seq);
      await host.enforceLandedUrlSafe('type', before?.url ?? observed.world.url, t0);
      quiet();
      if (!settled.networkSettled) throw fieldInterruption('pending');
      const retrySeq = settled.observedRequestSeq;
      if (retrySeq !== host.network.appRequestSeq) throw fieldInterruption('pending');
      const fresh = await host.observe();
      quiet();
      if (retrySeq !== host.network.appRequestSeq) throw fieldInterruption('pending');
      verifiedSeq = retrySeq;
      return fresh;
    };
    let obs = await readFields(openingPaint);
    openingPaint = null;
    const start = before ?? obs.world;
    const stable = () => {
      check();
      const { world } = obs;
      if (
        !start.retina.documentKey ||
        world.url !== start.url ||
        world.retina.documentKey !== start.retina.documentKey ||
        world.retina.navigationEpoch !== start.retina.navigationEpoch ||
        world.retina.navigationEpoch !== host.cdp.navEpoch ||
        host.cdp.transport.isLoadingMainFrame()
      ) {
        throw fieldInterruption('document');
      }
      quiet();
      if (host.network.appRequestSeq !== verifiedSeq) throw fieldInterruption('pending');
    };
    stable();
    const pinned = visibleFields(start, edits, 0, host.taintedBackendIds, host.taintedSecrets);
    let nodes = visibleFields(obs.world, edits, 0, host.taintedBackendIds, host.taintedSecrets, pinned);
    const native = settleMs === undefined && recordsFieldTasks(host.cdp);
    const group = await bindFields(host.cdp, start.url, nodes, edits, settleMs === undefined, native);
    fieldGroup.objectId = group.objectId;
    try {
      for (let i = 0; i < edits.length; i++) {
        stable();
        const node = nodes[i];
        const seq = host.network.appRequestSeq;
        host.lastBlockedSsrf = null;
        host.guardOriginUrl = start.url;
        host.pendingAction = { kind: 'fill', targetIdx: node.idx, url: start.url };
        host.recordInteractedNode(node);
        attempted = true;
        const tasks = native ? await beginFieldTasks(host.cdp) : undefined;
        let applied: unknown;
        try {
          stable();
          applied = await group.step(i);
        } catch (error) {
          await tasks?.stop();
          throw error;
        }
        const early = async () => {
          if (
            applied !== true ||
            host.opts.captureCrops === false ||
            (settleMs ?? 0) >= 200 ||
            obs.world.nodes.length > 200 ||
            host.cdp.navEpoch !== start.retina.navigationEpoch
          ) {
            return null;
          }
          if (host.network.inflightAppCount && !(await fieldGroup.waitForIdle(950))) return null;
          if (host.network.inflightAppCount || host.network.appFailureSeq !== failures) return null;
          if ((await host.enforceLandedUrlSafe('type', start.url, t0)) !== start.url) return null;
          const sequence = host.network.appRequestSeq;
          const paint = await prepareFieldPaint(host.cdp, group.executionContextId);
          return { paint, sequence };
        };
        const [settled, candidate] = await Promise.all([wait(seq, tasks), early()]).finally(() => tasks?.stop());
        await host.enforceLandedUrlSafe('type', start.url, t0);
        if (!settled.networkSettled) throw fieldInterruption('pending');
        const paint =
          !settled.domMutated &&
          candidate?.sequence === host.network.appRequestSeq &&
          !host.network.inflightAppCount
            ? candidate.paint
            : null;
        obs = await readFields(paint, settled.observedRequestSeq);
        stable();
        if (applied !== true) throw fieldInterruption('contact');
        nodes = visibleFields(obs.world, edits, i + 1, host.taintedBackendIds, host.taintedSecrets, pinned);
      }
      const invalid = await group.step(edits.length);
      stable();
      if (!Array.isArray(invalid) || invalid.length !== edits.length) throw fieldInterruption('contact');
      ok = true;
      return {
        ...obs,
        ok,
        verified: edits.length,
        invalid: nodes.flatMap((n, i) =>
          invalid[i] || n.guard.isInvalid || n.validationIssue || n.atom.invalid ? [i] : [],
        ),
      };
    } finally {
      await group.release();
    }
  } catch (err) {
    if (err instanceof CycladeError && err.code === 'FIELD_CHANGED') {
      const details = { ...(err.details ?? {}) };
      Object.defineProperty(details, 'attempted', { value: attempted, enumerable: false, configurable: true });
      const msg =
        !attempted && details.reason === 'perception'
          ? 'No fields were modified. Batch fillFields() requires 2–8 visible <input type="text|number"> controls with explicit <label> elements (use single-field page.type(target, value) otherwise).'
          : err.message;
      throw new CycladeError('FIELD_CHANGED', msg, details);
    }
    throw err;
  } finally {
    if (attempted && host.opts.trace && !host.opts.trace.isPaused) {
      host.opts.trace.record({ kind: 'fill_form', requiresFieldCheck: true, succeeded: ok, url: before?.url ?? '' });
    }
    host.notifyDone('fillFields', t0, ok);
  }
}

export function validateFillFieldsArgs(
  fields: readonly FieldEdit[],
  opts: { open?: string; settleMs?: number; signal?: AbortSignal } = {},
) {
  const edits = parseFieldEdits(fields);
  const { signal, open, settleMs } = opts;
  if ('open' in opts) validateExpectation({ url: open });
  if (
    'settleMs' in opts &&
    (typeof settleMs !== 'number' || !Number.isInteger(settleMs) || settleMs < 60 || settleMs > 2000)
  ) {
    throw new TypeError('Expected an integer settleMs from 60 to 2000.');
  }
  const url = open === undefined ? undefined : new URL(open).href;
  if (signal?.aborted) throw new AbortError();
  return { edits, url, settleMs, signal };
}

export async function executeType(
  host: PageRuntimeHost,
  target: string | number,
  text: string,
  typeOpts?: {
    submit?: boolean;
    blur?: boolean;
    confirmCommit?: boolean;
    forbidCommit?: boolean;
    sensitive?: boolean;
    secretAlias?: string;
    timeoutMs?: number;
  } & ActionOptions &
    Omit<ResolveNodeOptions, 'fieldsOnly'>,
): Promise<PageActionOutcome & { target: string; label: string; value: string; method: string; blocked?: string }> {
  if (typeOpts?.until !== undefined) validateUntil(typeOpts.until, typeOpts.untilTimeoutMs);
  const projection = actionView(typeOpts);
  const t0 = Date.now();
  host.checkAborted();
  await host.ensureNavigationGuardReady();
  let world = await host.ensureWorld();
  assertHandleEpochFresh(host.cdp, target, world);
  let node = host.resolveNode(target, world, { ...typeOpts, fieldsOnly: true });
  if (!node) {
    const revealed = await revealClippedControlInInnerPane(
      host.cdp,
      host.engine,
      target,
      world,
      (ms) => host.sleepAbortable(ms),
      () => host.observe(),
      { ...typeOpts, fieldsOnly: true },
    );
    if (revealed) {
      world = revealed.world;
      node = host.resolveNode(target, world, { ...typeOpts, fieldsOnly: true });
    }
  }
  const label = node ? world.labelOf(node.idx) || `@${node.idx}` : String(target);
  const strText = String(text);
  const isSensitive = Boolean(
    typeOpts?.sensitive ||
      typeOpts?.secretAlias ||
      node?.atom.textMasked ||
      isOneTimeCode(label, node?.atom.autocomplete) ||
      (node && (node.atom.inputType === 'password' || node.role40 === 'PASSWORD_INPUT')) ||
      /(?:password|passwd|mot[\s_-]?de[\s_-]?passe|secret|api[\s_-]?key|cvv|cvc)/i.test(label),
  );
  await host.guardPolicy('type', String(target), isSensitive ? '[REDACTED]' : strText);
  if (!node) {
    host.notifyDone('type', t0, false, String(target));
    throw new TargetNotFoundError(target, 'input field not found');
  }
  await verifyHandleIdentityLive(host.cdp, target, world, node);
  if (isSensitive) {
    host.taintedBackendIds.add(node.atom.backendId);
    const trimmedSecret = strText.trim();
    if (trimmedSecret.length >= 4) {
      host.taintedSecrets.add(trimmedSecret);
    }
  }
  const isMultilineField = node.atom.tag === 'TEXTAREA' || (!node.atom.isNativeInput && node.atom.isEditable);
  const hasEmbeddedNewlineSubmit = /[\r\n]/.test(strText) && !isMultilineField;
  const directWrite = sensitiveSubmissions.has(node.atom);
  let commitTriggered = false;
  if (typeOpts?.submit || hasEmbeddedNewlineSubmit || directWrite) {
    const submitter = defaultSubmitter(world, node);
    if (submitter) ({ world, node } = await lookBeforeActing(host, world, node, submitter));
    const hit = evaluateFormSubmitCommitGuard(world, node);
    if (hit) {
      commitTriggered = true;
      await host.enforceCommitGate(
        'type_submit',
        hit.label,
        hit.targetNode.idx,
        world,
        hit.verdict,
        typeOpts?.confirmCommit,
        t0,
        typeOpts?.forbidCommit,
      );
    }
  }
  await verifyNativeSubmission(host.cdp, node, 'edit');
  const urlBefore = world.url;
  const appSeqBefore = host.network.appRequestSeq;
  const mutHttpBefore = host.network.mutatingHttpSeq ?? 0;
  host.lastBlockedSsrf = null;
  host.guardOriginUrl = urlBefore || '';
  host.pendingAction = { kind: 'fill', targetIdx: node.idx, url: urlBefore };
  host.recordInteractedNode(node);
  if (typeOpts?.blur) host.lastFocusedBackendId = 0;
  const numberInput = node.atom.inputType === 'number';
  const textToType =
    typeOpts?.submit === false && !isMultilineField && !numberInput ? strText.replace(/[\r\n]+/g, '') : strText;
  host.checkAborted();
  const submitting = Boolean(typeOpts?.submit || hasEmbeddedNewlineSubmit);
  const settle = (mode: 'navigation' | 'commit_control' | 'input') =>
    settleAfterAction(host.cdp, {
      mode,
      getInflightRequests: () => host.network.inflightAppCount,
      getAppRequestSeq: () => host.network.appRequestSeq,
      appRequestSeqBefore: appSeqBefore,
      maxMs: typeOpts?.timeoutMs ?? (mode === 'navigation' ? 2600 : mode === 'commit_control' ? 2400 : 1200),
    }).catch(() => {});
  const plainInput =
    !submitting &&
    node.atom.tag === 'INPUT' &&
    !node.atom.roleAttr &&
    !node.atom.hasPopup &&
    node.atom.expanded == null &&
    /^(?:text|email|tel|url|number)?$/.test(node.atom.inputType) &&
    !isSensitive &&
    node.role40 !== 'COMBOBOX_ASYNC' &&
    node.role40 !== 'SEARCH_INPUT' &&
    node.role40 !== 'RANGE_SLIDER';
  let pendingInput: ReturnType<typeof settle> | undefined;
  const res = await performType(host.cdp, node, textToType, {
    submit: Boolean(typeOpts?.submit),
    beforeSubmit: () => verifyNativeSubmission(host.cdp, node, 'enter', world, typeOpts?.forbidCommit),
    blur: typeOpts?.blur,
    getAppRequestSeq: () => host.network.appRequestSeq,
    onKeysSent: plainInput
      ? () => {
          pendingInput = settle('input');
        }
      : undefined,
  });
  const isSliderCommit =
    res.method.startsWith('range-') ||
    res.method.startsWith('aria-slider-') ||
    (node.atom.tag === 'INPUT' && (node.atom.inputType || '').toLowerCase() === 'range') ||
    node.role40 === 'RANGE_SLIDER';
  if (pendingInput) await pendingInput;
  if (
    !pendingInput ||
    !res.ok ||
    (res.method !== 'cdp-keys' && res.method !== 'cdp-number') ||
    host.network.inflightAppCount > 0
  ) {
    await settle(submitting ? 'navigation' : isSliderCommit ? 'commit_control' : 'input');
  }
  if (typeOpts?.submit || hasEmbeddedNewlineSubmit) {
    await waitForDocumentReady(host.cdp, Math.min(2500, typeOpts?.timeoutMs ?? 2500));
    await waitWhileBusy(host.cdp, typeOpts?.timeoutMs ?? 3500);
  } else if (isSliderCommit) {
    await waitWhileBusy(host.cdp, Math.min(1500, typeOpts?.timeoutMs ?? 1500));
  }
  await host.enforceLandedUrlSafe('type', urlBefore, t0);
  const obs =
    typeOpts?.submit || hasEmbeddedNewlineSubmit
      ? await observeAfterSubmit(host, 'type', urlBefore, t0, typeOpts?.timeoutMs)
      : await host.observe();
  if ((pendingInput || (numberInput && !submitting)) && res.ok) {
    const current = await host.cdp
      .readControlContactState(mkRef(node.atom.backendId, node.atom.frameSessionId ?? null))
      .catch(() => null);
    if (
      !current ||
      current.inputType === 'password' ||
      (numberInput
        ? current.inputType !== 'number' || current.value !== textToType
        : !valueMatches(textToType, current.value, true))
    ) {
      res.ok = false;
      res.value = '';
      res.blocked = current ? 'value_changed' : 'field_detached';
      res.method = 'type-unverified';
    }
  }
  const traceSafeValue = isSensitive
    ? typeOpts?.secretAlias
      ? `{{secret:${typeOpts.secretAlias}}}`
      : '[REDACTED]'
    : strText;
  if (host.opts.trace && !host.opts.trace.isPaused) {
    const anchor = buildSemanticAnchorFromNode(world, node.idx, { taintedValues: host.taintedSecrets });
    const transition = computeTraceTransition(world, obs.world, node);
    const mutatedHttp = (host.network.mutatingHttpSeq ?? 0) > mutHttpBefore;
    host.opts.trace.record(
      typeOpts?.submit
        ? {
            kind: 'search',
            url: urlBefore,
            afterUrl: obs.world.url,
            succeeded: res.ok,
            anchor,
            value: traceSafeValue,
            ...(commitTriggered ? { commit: true } : {}),
            ...(mutatedHttp ? { mutatedHttp: true } : {}),
            ...transition,
          }
        : {
            kind: 'fill_form',
            url: urlBefore,
            afterUrl: obs.world.url,
            succeeded: res.ok,
            formFields: [{ targetKey: label, value: traceSafeValue, anchor, action: 'fill' }],
            ...(commitTriggered ? { commit: true } : {}),
            ...(mutatedHttp ? { mutatedHttp: true } : {}),
            ...transition,
          },
    );
  }
  host.notifyDone('type', t0, res.ok, label);
  return finishWithCondition(
    host,
    {
      ok: res.ok,
      target: `@${node.idx}`,
      label,
      value: isSensitive ? '•••' : res.value,
      method: res.method,
      ...(res.blocked ? { blocked: res.blocked } : {}),
      ...obs,
    },
    typeOpts,
    world,
    projection,
  );
}

export async function executeSelect(
  host: PageRuntimeHost,
  target: string | number,
  option: string,
  selectOpts?: { confirmCommit?: boolean; forbidCommit?: boolean; timeoutMs?: number } & ActionOptions &
    Omit<ResolveNodeOptions, 'fieldsOnly'>,
): Promise<PageActionOutcome & { target: string; label: string; value: string; method: string }> {
  if (selectOpts?.until !== undefined) validateUntil(selectOpts.until, selectOpts.untilTimeoutMs);
  const projection = actionView(selectOpts);
  const t0 = Date.now();
  await host.guardPolicy('select', String(target), option);
  let world = await host.ensureWorld();
  assertHandleEpochFresh(host.cdp, target, world);
  let node =
    host.resolveNode(target, world, { ...selectOpts, fieldsOnly: true }) ??
    host.resolveNode(target, world, selectOpts);
  if (!node) {
    const revealed = await revealClippedControlInInnerPane(
      host.cdp,
      host.engine,
      target,
      world,
      (ms) => host.sleepAbortable(ms),
      () => host.observe(),
      { ...selectOpts, fieldsOnly: true },
    );
    if (revealed) {
      world = revealed.world;
      node = revealed.node;
    }
  }
  if (!node) {
    host.notifyDone('select', t0, false, String(target));
    throw new TargetNotFoundError(target, 'select control not found');
  }
  await verifyHandleIdentityLive(host.cdp, target, world, node);
  const last = host.lastClick;
  const field = node.atom;
  if (
    last &&
    last.epoch === host.cdp.hardNavEpoch &&
    last.backendId !== field.backendId &&
    field.isNativeInput &&
    field.roleAttr === 'combobox' &&
    field.expanded === false
  ) {
    const remaining = last.at + 500 - performance.now();
    if (remaining > 0) {
      await host.sleepAbortable(Math.ceil(remaining), { epoch: host.cdp.navEpoch });
      const fresh = (await host.observe()).world;
      const current = fresh.nodes.find(
        ({ atom }) =>
          atom.backendId === field.backendId &&
          atom.frameSessionId === field.frameSessionId &&
          atom.frameOwnerBackendId === field.frameOwnerBackendId,
      );
      if (
        !current ||
        host.cdp.hardNavEpoch !== last.epoch ||
        host.cdp.transport.isLoadingMainFrame() ||
        fresh.retina.navigationEpoch !== world.retina.navigationEpoch ||
        fresh.retina.navigationEpoch !== host.cdp.navEpoch ||
        fresh.url !== world.url ||
        !current.atom.isNativeInput ||
        current.atom.inputType !== field.inputType ||
        current.atom.roleAttr !== field.roleAttr ||
        current.atom.expanded !== false ||
        current.atom.disabled ||
        current.atom.occluded ||
        current.atom.opticallyInvisible ||
        current.atom.valeur !== field.valeur ||
        fresh.labelOf(current.idx) !== world.labelOf(node.idx)
      ) {
        host.notifyDone('select', t0, false, String(target));
        throw new TargetNotFoundError(target, 'combobox changed before selection');
      }
      world = fresh;
      node = current;
      host.checkAborted();
    }
  }
  const label = world.labelOf(node.idx) || `@${node.idx}`;
  const isSelectLike = isSelectLikeControl(node);
  const verdict = evaluateEffectiveCommitGuard(world, node);
  const selectCommitTriggered =
    verdict.requiresConfirmation || (!isSelectLike && enjeuDuGeste(label, world.scene12 === 'CHECKOUT_PAYMENT') !== '');
  if (selectCommitTriggered) {
    const effectiveVerdict = verdict.requiresConfirmation
      ? verdict
      : { ...verdict, requiresConfirmation: true, reason: 'NON_SELECT_COMMIT_FALLBACK' };
    await host.enforceCommitGate('click', label, node.idx, world, effectiveVerdict, selectOpts?.confirmCommit, t0, selectOpts?.forbidCommit);
  }
  const urlBefore = world.url;
  const appSeqBefore = host.network.appRequestSeq;
  const mutHttpBefore = host.network.mutatingHttpSeq ?? 0;
  host.lastBlockedSsrf = null;
  host.guardOriginUrl = urlBefore || '';
  await verifyNativeSubmission(host.cdp, node, 'edit');
  host.checkAborted();
  host.pendingAction = { kind: 'select', targetIdx: node.idx, url: urlBefore };
  host.recordInteractedNode(node);
  const res = await performSelect(
    host.cdp,
    world,
    node,
    String(option),
    async () => {
      host.checkAborted();
      await verifyNativeSubmission(host.cdp, node, 'edit');
      host.checkAborted();
    },
    () => host.network.appRequestSeq,
  );
  if (!res.ok) host.pendingAction = null;
  await settleAfterAction(host.cdp, {
    mode: 'action',
    predictedCausal: node.causal8,
    getInflightRequests: () => host.network.inflightAppCount,
    getAppRequestSeq: () => host.network.appRequestSeq,
    appRequestSeqBefore: appSeqBefore,
    maxMs: 1400,
  }).catch(() => {});
  await host.enforceLandedUrlSafe('select', urlBefore, t0);
  const obs = await host.observe();
  if (host.opts.trace && !host.opts.trace.isPaused) {
    const anchor = buildSemanticAnchorFromNode(world, node.idx, { taintedValues: host.taintedSecrets });
    host.opts.trace.record({
      kind: 'fill_form',
      url: urlBefore,
      afterUrl: obs.world.url,
      succeeded: res.ok,
      formFields: [{ targetKey: label, value: String(option), anchor, action: 'select' }],
      ...(selectCommitTriggered ? { commit: true } : {}),
      ...((host.network.mutatingHttpSeq ?? 0) > mutHttpBefore ? { mutatedHttp: true } : {}),
      ...computeTraceTransition(world, obs.world, node),
    });
  }
  host.notifyDone('select', t0, res.ok, label);
  return finishWithCondition(
    host,
    { ok: res.ok, target: `@${node.idx}`, label, value: res.value, method: res.method, ...obs },
    selectOpts,
    world,
    projection,
  );
}

export async function executeToggle(
  host: PageRuntimeHost,
  target: string | number,
  desired?: boolean,
  toggleOpts?: { confirmCommit?: boolean; forbidCommit?: boolean; timeoutMs?: number } & ActionOptions &
    Omit<ResolveNodeOptions, 'fieldsOnly'>,
): Promise<PageActionOutcome & { target: string; label: string; checked: boolean; method: string }> {
  if (toggleOpts?.until !== undefined) validateUntil(toggleOpts.until, toggleOpts.untilTimeoutMs);
  const projection = actionView(toggleOpts);
  const t0 = Date.now();
  await host.guardPolicy('toggle', String(target), desired);
  let world = await host.ensureWorld();
  assertHandleEpochFresh(host.cdp, target, world);
  let node =
    host.resolveNode(target, world, { ...toggleOpts, fieldsOnly: true }) ??
    host.resolveNode(target, world, toggleOpts);
  if (!node) {
    const revealed = await revealClippedControlInInnerPane(
      host.cdp,
      host.engine,
      target,
      world,
      (ms) => host.sleepAbortable(ms),
      () => host.observe(),
      { ...toggleOpts, fieldsOnly: true },
    );
    if (revealed) {
      world = revealed.world;
      node = revealed.node;
    }
  }
  if (!node) {
    host.notifyDone('toggle', t0, false, String(target));
    throw new TargetNotFoundError(target, 'toggle control not found');
  }
  await verifyHandleIdentityLive(host.cdp, target, world, node);
  ({ world, node } = await lookBeforeActing(host, world, node));
  const label = world.labelOf(node.idx) || `@${node.idx}`;
  const isToggleLike = isToggleLikeControl(node);
  const verdict = evaluateEffectiveCommitGuard(world, node);
  const toggleCommitTriggered =
    verdict.requiresConfirmation || (!isToggleLike && enjeuDuGeste(label, world.scene12 === 'CHECKOUT_PAYMENT') !== '');
  if (toggleCommitTriggered) {
    const effectiveVerdict = verdict.requiresConfirmation
      ? verdict
      : { ...verdict, requiresConfirmation: true, reason: 'NON_TOGGLE_COMMIT_FALLBACK' };
    await host.enforceCommitGate('click', label, node.idx, world, effectiveVerdict, toggleOpts?.confirmCommit, t0, toggleOpts?.forbidCommit);
  }
  const urlBefore = world.url;
  const appSeqBefore = host.network.appRequestSeq;
  const mutHttpBefore = host.network.mutatingHttpSeq ?? 0;
  host.lastBlockedSsrf = null;
  host.guardOriginUrl = urlBefore || '';
  // Pass `skipPostRead: true` so we perform ONE authoritative post-settle `readControlContactState` below.
  const res = await performToggle(
    host.cdp,
    world,
    node,
    desired,
    async () => {
      await verifyNativeSubmission(host.cdp, node, 'click', world, toggleOpts?.forbidCommit);
      await assertSameRowLive(host.cdp, node);
      host.checkAborted();
    },
    true,
  );
  const dispatched = res.previous !== undefined;
  if (dispatched) {
    host.pendingAction = { kind: 'toggle', targetIdx: node.idx, url: urlBefore };
    host.recordInteractedNode(node);
  }
  const isFilterToggle = node.region8 === 'LEFT_RAIL' || node.role40 === 'FILTER_OPTION';
  await settleAfterAction(host.cdp, {
    mode: isFilterToggle ? 'commit_control' : 'action',
    predictedCausal: node.causal8,
    minListenMs: 90,
    getInflightRequests: () => host.network.inflightAppCount,
    getAppRequestSeq: () => host.network.appRequestSeq,
    appRequestSeqBefore: appSeqBefore,
  }).catch(() => {});
  await host.enforceLandedUrlSafe('toggle', urlBefore, t0);
  const postSt = await host.cdp
    .readControlContactState(mkRef(node.atom.backendId, node.atom.frameSessionId ?? null))
    .catch(() => null);
  const observed = postSt?.checked ?? postSt?.pressed;
  const finalChecked = observed ?? res.checked;
  const verified = observed != null && !postSt?.indeterminate;
  const finalOk =
    verified &&
    (dispatched || res.method === 'already-set') &&
    (desired === undefined ? observed !== res.previous : observed === desired);
  const method = dispatched ? (finalOk ? 'toggle-click' : 'toggle-unverified') : res.method;
  const obs = await host.observe();
  if (dispatched && host.opts.trace && !host.opts.trace.isPaused) {
    const anchor = buildSemanticAnchorFromNode(world, node.idx, { taintedValues: host.taintedSecrets });
    host.opts.trace.record({
      kind: 'fill_form',
      url: urlBefore,
      afterUrl: obs.world.url,
      succeeded: finalOk,
      formFields: [{ targetKey: label, value: finalChecked, anchor, action: 'toggle' }],
      ...(toggleCommitTriggered ? { commit: true } : {}),
      ...((host.network.mutatingHttpSeq ?? 0) > mutHttpBefore ? { mutatedHttp: true } : {}),
      ...computeTraceTransition(world, obs.world, node),
    });
  }
  host.notifyDone('toggle', t0, finalOk, label);
  return finishWithCondition(
    host,
    { ok: finalOk, target: `@${node.idx}`, label, checked: finalChecked, method, ...obs },
    toggleOpts,
    world,
    projection,
  );
}

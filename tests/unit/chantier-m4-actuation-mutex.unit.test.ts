import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CdpSession } from '@cyclade/cdp-core';
import type { CdpTransport } from '@cyclade/cdp-core';
import { ActionMutex } from '../../packages/engine/src/browser/types';
import { verifyNativeSubmission } from '../../packages/engine/src/browser/native-submission';
import { resolveWorldNode } from '../../packages/engine/src/browser/node-resolver';
import type { Cyclade1OnnxEngine } from '../../packages/engine/src/brain/cyclade1';
import type { CycladeNode, CycladeWorld } from '../../packages/engine/src/brain/world';

function createMockTransport() {
  const listeners = new Set<(method: string, params: Record<string, unknown>, sessionId?: string) => void>();
  const calls: Array<{ method: string; params: Record<string, unknown>; sessionId?: string }> = [];
  let nextWorldId = 100;
  let customHandler: ((method: string, params: Record<string, unknown>, sessionId?: string) => unknown) | null = null;

  const transport: CdpTransport = {
    kind: 'websocket',
    attach() {},
    isAttached: () => true,
    detach() {},
    async sendCommand(method, params = {}, sessionId) {
      calls.push({ method, params, ...(sessionId ? { sessionId } : {}) });
      if (customHandler) {
        const res = customHandler(method, params, sessionId);
        if (res !== undefined) return res;
      }
      if (method === 'Page.createIsolatedWorld') return { executionContextId: ++nextWorldId };
      return {};
    },
    onMessage(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    onDetach() {
      return () => {};
    },
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    getURL: () => 'https://example.com',
  };

  const emit = (method: string, params: Record<string, unknown>, sessionId?: string) => {
    for (const cb of listeners) cb(method, params, sessionId);
  };

  return {
    transport,
    calls,
    emit,
    setHandler: (fn: typeof customHandler) => {
      customHandler = fn;
    },
  };
}

describe('Chantier M4 — ActionMutex, Isolated-World Cache & TOP_BAR Exact Match (Unit)', () => {
  it('1. ActionMutex enforces strict FIFO order, unlocks on error, aborts queued callers, and cancels on close', async () => {
    const mutex = new ActionMutex();
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });

    const p1 = mutex.run(async () => {
      order.push('start-1');
      await firstGate;
      order.push('end-1');
      return 1;
    });
    const ac = new AbortController();
    const pAborted = mutex.run(async () => {
      order.push('should-not-run');
      return 0;
    }, [ac.signal]);
    const p2 = mutex.run(async () => {
      order.push('start-2-throw');
      throw new Error('boom');
    });
    const p3 = mutex.run(async () => {
      order.push('start-3');
      return 3;
    });

    // Abort pAborted while queued
    ac.abort('cancelled-in-queue');
    await assert.rejects(pAborted, { code: 'ABORTED' });

    releaseFirst();
    assert.equal(await p1, 1);
    await assert.rejects(p2, /boom/);
    assert.equal(await p3, 3);
    assert.deepEqual(order, ['start-1', 'end-1', 'start-2-throw', 'start-3']);

    // cancelAll rejects queued waiters on close
    let releaseHold!: () => void;
    const hold = new Promise<void>((r) => {
      releaseHold = r;
    });
    const pHold = mutex.run(async () => {
      await hold;
    });
    const pQueued = mutex.run(async () => 'never');
    mutex.cancelAll('CycladePage closed');
    await assert.rejects(pQueued, { code: 'ABORTED' });
    // Post-close calls MUST reject immediately even after prior holder finishes
    let postCloseRan = false;
    await assert.rejects(
      mutex.run(async () => {
        postCloseRan = true;
        return 'late';
      }),
      { code: 'ABORTED' },
    );
    releaseHold();
    await pHold;
    await assert.rejects(
      mutex.run(async () => {
        postCloseRan = true;
        return 'after-release';
      }),
      { code: 'ABORTED' },
    );
    assert.equal(postCloseRan, false);
  });

  it('2. CdpSession isolated-world cache hits, coalesces concurrent RPCs, prevents in-flight re-poisoning, and evicts on frameDetached', async () => {
    const mock = createMockTransport();
    const cdp = new CdpSession(mock.transport);
    cdp.attach();

    // Concurrent calls coalesce into a single Page.createIsolatedWorld RPC
    const [c1, c2] = await Promise.all([
      cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_MAIN'),
      cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_MAIN'),
    ]);
    assert.equal(c1, c2);
    assert.equal(mock.calls.filter((c) => c.method === 'Page.createIsolatedWorld').length, 1);
    const id1 = c1;

    // Separate child frame gets its own cached entry and evicts on Page.frameDetached
    const childId1 = await cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_CHILD');
    assert.notEqual(childId1, id1);
    assert.equal(await cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_CHILD'), childId1);
    mock.emit('Page.frameDetached', { frameId: 'F_CHILD' });
    assert.equal(cdp.hasCachedIsolatedWorld('cyclade-submit', 'F_CHILD'), false);
    const childIdDetached = await cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_CHILD');
    assert.notEqual(childIdDetached, childId1);

    // Runtime.executionContextDestroyed evicts ONLY that context
    mock.emit('Runtime.executionContextDestroyed', { executionContextId: childIdDetached });
    assert.equal(await cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_MAIN'), id1);
    const childId2 = await cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_CHILD');
    assert.notEqual(childId2, childIdDetached);

    // Page.frameNavigated on child frame evicts child frame only
    mock.emit('Page.frameNavigated', { frame: { id: 'F_CHILD', parentId: 'F_MAIN', url: 'https://example.com/sub' } });
    assert.equal(await cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_MAIN'), id1);
    const childId3 = await cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_CHILD');
    assert.notEqual(childId3, childId2);

    // Runtime.executionContextsCleared evicts all entries for main session
    mock.emit('Runtime.executionContextsCleared', {});
    const id3 = await cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_MAIN');
    assert.notEqual(id3, id1);

    // In-flight eviction race MUST NOT re-poison cache after navigation fires mid-RPC
    let releaseRpc!: (v: unknown) => void;
    mock.setHandler((method) => {
      if (method === 'Page.createIsolatedWorld') {
        return new Promise((r) => {
          releaseRpc = r;
        });
      }
      return undefined;
    });
    const inflightP = cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_RACE');
    mock.emit('Page.frameNavigated', { frame: { id: 'F_RACE', parentId: 'F_MAIN', url: 'https://example.com/v2' } });
    releaseRpc({ executionContextId: 777 });
    assert.equal(await inflightP, 777);
    assert.equal(cdp.hasCachedIsolatedWorld('cyclade-submit', 'F_RACE'), false, 'Evicted in-flight world must NOT poison cache');
    mock.setHandler(null);

    // OOPIF session entry evicted on Target.detachedFromTarget
    const oopif1 = await cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_OOPIF', 'S_OOPIF');
    assert.equal(await cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_OOPIF', 'S_OOPIF'), oopif1);
    mock.emit('Target.detachedFromTarget', { sessionId: 'S_OOPIF' });
    await assert.rejects(cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_OOPIF', 'S_OOPIF'), /closed\/detached/);

    cdp.detach();
  });

  it('3. verifyNativeSubmission retries ONCE on real Chromium "does not belong to the document" stale world, and fails closed on permanent failure', async () => {
    const mock = createMockTransport();
    const cdp = new CdpSession(mock.transport);
    cdp.attach();

    let resolveAttempts = 0;
    mock.setHandler((method) => {
      if (method === 'DOM.resolveNode') {
        resolveAttempts++;
        if (resolveAttempts === 1) {
          throw new Error('CDP DOM.resolveNode failed (-32000): Node with given id does not belong to the document');
        }
        return { object: { objectId: 'OBJ_FRESH' } };
      }
      if (method === 'Runtime.callFunctionOn') {
        return { result: { value: 0 } };
      }
      if (method === 'Runtime.releaseObject') return {};
      return undefined;
    });

    // Prime the cache with a stale context ID (101)
    const staleId = await cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_CHILD');
    const fakeNode = {
      idx: 0,
      atom: {
        backendId: 42,
        frameId: 'F_CHILD',
        isNativeButton: false,
        isNativeLink: false,
        isNativeInput: false,
      },
      guard: {},
    } as unknown as CycladeNode;

    await verifyNativeSubmission(cdp, fakeNode, 'click');
    assert.equal(resolveAttempts, 2, 'Should retry exactly once on stale context');
    const freshId = await cdp.getOrCreateIsolatedWorld('cyclade-submit', 'F_CHILD');
    assert.notEqual(freshId, staleId, 'Cache must now hold the refreshed isolated world');

    // Permanent failure must NOT loop — fail closed with SUBMISSION_CHANGED after 1 retry
    let failCount = 0;
    mock.setHandler((method) => {
      if (method === 'DOM.resolveNode') {
        failCount++;
        throw new Error('Cannot find context with specified id');
      }
      return undefined;
    });
    await assert.rejects(verifyNativeSubmission(cdp, fakeNode, 'click'), { code: 'SUBMISSION_CHANGED' });
    assert.equal(failCount, 2, 'At most 2 total attempts (initial + 1 retry)');

    cdp.detach();
  });

  it('4. resolveWorldNode removes asymmetric TOP_BAR -0.03 penalty on exact match while keeping fuzzy/CTA priorities', () => {
    const mkNode = (idx: number, opts: {
      text: string;
      region8: CycladeNode['region8'];
      role40: CycladeNode['role40'];
      isNativeLink?: boolean;
      isNativeButton?: boolean;
      y: number;
      zPlane?: number;
    }): CycladeNode =>
      ({
        idx,
        interactive: true,
        region8: opts.region8,
        role40: opts.role40,
        atom: {
          backendId: idx + 1,
          tag: opts.isNativeButton ? 'BUTTON' : 'A',
          texte: opts.text,
          placeholder: '',
          domName: '',
          roleAttr: '',
          isNativeLink: Boolean(opts.isNativeLink),
          isNativeButton: Boolean(opts.isNativeButton),
          isNativeInput: false,
          isNativeSelect: false,
          isNativeCheckRadio: false,
          isEditable: false,
          inViewport: true,
          occluded: false,
          opticallyInvisible: false,
          zPlane: opts.zPlane ?? 0,
          docRect: [10, opts.y, 100, 30],
          vpRect: [10, opts.y, 100, 30],
        },
      }) as unknown as CycladeNode;

    const fakeEngine = {} as Cyclade1OnnxEngine;

    // Exact match: TOP_BAR nav link ("Exhibitions") at y=20 MUST beat MAIN_STAGE link ("Exhibitions") at y=600
    const worldExact = {
      nodes: [
        mkNode(0, { text: 'Exhibitions', region8: 'TOP_BAR', role40: 'NAV_LINK', isNativeLink: true, y: 20 }),
        mkNode(1, { text: 'Exhibitions', region8: 'MAIN_STAGE', role40: 'NAV_LINK', isNativeLink: true, y: 600 }),
      ],
      labelOf: (i: number) => (i === 0 || i === 1 ? 'Exhibitions' : ''),
    } as unknown as CycladeWorld;
    const pickedExact = resolveWorldNode(fakeEngine, 'Exhibitions', worldExact);
    assert.equal(pickedExact?.idx, 0, 'Exact TOP_BAR match must win visual order without -0.03 penalty');

    // Exact match: PRIMARY_CTA button in OVERLAY/MAIN_STAGE STILL beats TOP_BAR link
    const worldCta = {
      nodes: [
        mkNode(0, { text: 'Sign in', region8: 'TOP_BAR', role40: 'NAV_LINK', isNativeLink: true, y: 20 }),
        mkNode(1, { text: 'Sign in', region8: 'MAIN_STAGE', role40: 'PRIMARY_CTA', isNativeButton: true, y: 400 }),
      ],
      labelOf: () => 'Sign in',
    } as unknown as CycladeWorld;
    assert.equal(resolveWorldNode(fakeEngine, 'Sign in', worldCta)?.idx, 1);

    // Fuzzy/partial match: MAIN_STAGE link STILL beats TOP_BAR nav link (keeps -0.03 on rawSc < 1.0)
    const worldFuzzy = {
      nodes: [
        mkNode(0, { text: 'Exhibitions archive', region8: 'TOP_BAR', role40: 'NAV_LINK', isNativeLink: true, y: 20 }),
        mkNode(1, { text: 'Exhibitions archive', region8: 'MAIN_STAGE', role40: 'NAV_LINK', isNativeLink: true, y: 400 }),
      ],
      labelOf: () => 'Exhibitions archive',
    } as unknown as CycladeWorld;
    assert.equal(resolveWorldNode(fakeEngine, 'Exhibitions', worldFuzzy)?.idx, 1);
  });
});

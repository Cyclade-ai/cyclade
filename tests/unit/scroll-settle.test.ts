import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import type { CdpSession } from '@cyclade/cdp-core';
import { settleAfterAction } from '../../packages/engine/src/hands/stabilizer';

// A throttled renderer can have a gap longer than the 95 ms quiet window
// between consecutive scroll events. Drive the real injected observer with a
// virtual clock so the regression test does not depend on host CPU speed.
async function simulateScroll(frameTimes: number[], scrollTimes: number[], budget: number) {
  let now = 0;
  let nextId = 0;
  let onScroll: (() => void) | undefined;
  let finishedAt = -1;
  const tasks = new Map<number, { at: number; run: () => void }>();
  const schedule = (at: number, run: () => void) => {
    tasks.set(++nextId, { at, run });
    return nextId;
  };
  const cancel = (id: number) => tasks.delete(id);
  for (const at of scrollTimes) schedule(at, () => onScroll?.());
  const cdp = {
    async send(_method: string, params: { expression: string }) {
      // Only execute the trusted observer emitted by the stabilizer.
      const result = runInNewContext(params.expression, {
        document: {
          documentElement: {},
          querySelectorAll: () => [],
          addEventListener(_name: string, cb: () => void) { onScroll = cb; },
          removeEventListener(_name: string, cb: () => void) {
            assert.equal(cb, onScroll);
            onScroll = undefined;
            finishedAt = now;
          },
        },
        MutationObserver: class { observe() {} disconnect() {} },
        requestAnimationFrame: (run: () => void) => schedule(frameTimes.find(t => t > now) ?? Infinity, run),
        cancelAnimationFrame: cancel,
        setTimeout: (run: () => void, delay: number) => schedule(now + delay, run),
        clearTimeout: cancel,
      });
      while (tasks.size) {
        const [id, task] = [...tasks].sort((a, b) => a[1].at - b[1].at)[0];
        if (!Number.isFinite(task.at)) break;
        tasks.delete(id);
        now = task.at;
        task.run();
      }
      return { result: { value: await result } };
    },
  };
  await settleAfterAction(cdp as unknown as CdpSession, { mode: 'action', predictedCausal: 'NAVIGATE', maxMs: budget });
  assert.equal(onScroll, undefined);
  assert.equal(tasks.size, 0);
  return finishedAt;
}

test('scrolling needs a rendered quiet frame even when frames are slower than the debounce', async () => {
  assert.equal(await simulateScroll([16, 200, 400, 600], [16, 200, 400], 1000), 600);
});

test('a suspended renderer cannot prolong scroll settling past the action budget', async () => {
  assert.equal(await simulateScroll([16], [16], 1200), 1200);
});

test('a stationary page needs no extra scroll frame', async () => {
  assert.equal(await simulateScroll([16], [], 1000), 140);
});

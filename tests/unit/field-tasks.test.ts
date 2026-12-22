import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as assert from 'node:assert/strict';
import type { CdpSession } from '@cyclade/cdp-core';
import { beginFieldTasks, FieldTaskQueue } from '../../packages/engine/src/browser/field-tasks';
import { settleAfterAction } from '../../packages/engine/src/hands/stabilizer';

test('only an already quiet fallback can tolerate a bounded late CDP reply', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  async function replay(late: number, outcome: string, due: number | null = null) {
    let active = 0, seq = 0, calls = 0;
    now = 0;
    const cdp = {
      navEpoch: 0,
      async send() {
        calls++;
        if (calls === 1) {
          now = 100;
          return { result: { value: { state: 'stable', first: 3, last: 6, gap: false, possible: false } } };
        }
        now = 1200 + late;
        if (outcome === 'request') seq++;
        if (outcome === 'inflight') active++;
        if (outcome === 'navigation') cdp.navEpoch++;
        if (outcome === 'lost') throw new Error('detached');
        return { result: { value: outcome === 'busy' ? 'busy' : 'stable' } };
      },
    };
    const result = await settleAfterAction(cdp as unknown as CdpSession, {
      mode: 'input', maxMs: 1200, getInflightRequests: () => active, getAppRequestSeq: () => seq,
      fieldGroup: {
        objectId: 'batch', waitForIdle: async () => true,
        tasks: { stop: async () => due, resume: async () => false },
      },
    });
    assert.ok(calls <= 2);
    return result;
  }
  for (const due of [null, 300]) {
    const result = await replay(78, 'quiet', due);
    assert.equal(result.networkSettled, true);
    assert.equal(result.observedRequestSeq, 0);
    assert.equal(result.domMutated, true);
  }
  for (const event of ['request', 'inflight', 'navigation', 'lost', 'busy']) {
    assert.equal((await replay(30, event)).networkSettled, false, event);
  }
  assert.equal((await replay(181, 'quiet')).networkSettled, false);
  assert.equal((await replay(10, 'quiet', 1090)).networkSettled, false);
  assert.equal((await replay(10, 'quiet', Infinity)).networkSettled, false);
});

const markers = { first: 3, last: 6, schedulerProbe: true };

test('a late quiet timer requires fresh frames and cannot revive an expired renderer check', async (t) => {
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  for (const mode of ['quiet', 'mutation', 'expired', 'timeout', 'paused']) {
    let calls = 0;
    time = 0;
    const cdp = {
      navEpoch: 0,
      async send(_: string, args: { functionDeclaration: string }) {
        if (++calls === 1) {
          time = 100;
          return { result: { value: { ...markers, state: 'stable', gap: false, possible: false } } };
        }
        assert.equal(calls, 2);
        const frames: Array<() => void> = [];
        const timers: Array<() => void> = [];
        let changed!: () => void;
        const invoke = runInNewContext('(' + args.functionDeclaration + ')', {
          performance: { now: () => time },
          document: { querySelectorAll: () => [] },
          MutationObserver: class {
            constructor(fn: (events: unknown[]) => void) { changed = () => fn([{ target: { id: 'editor' } }]); }
            observe() {}
            disconnect() {}
          },
          requestAnimationFrame: (fn: () => void) => frames.push(fn),
          cancelAnimationFrame() {},
          setTimeout: (fn: () => void) => timers.push(fn),
          clearTimeout() {},
        });
        const value = invoke.call({ moving: () => false });
        frames.shift()!();
        frames.shift()!();
        time = mode === 'paused' ? 1470 : 1220;
        if (mode === 'timeout') timers[0]();
        timers[1]();
        if (mode === 'timeout' || mode === 'paused') {
          assert.equal(frames.length, 0);
        } else {
          assert.equal(frames.length, 1);
          if (mode === 'mutation') changed();
          time = mode === 'expired' ? 1400 : 1270;
          frames.shift()!();
          frames.shift()!();
          if (mode === 'mutation') timers.at(-1)!();
        }
        return { result: { value: await value } };
      },
    };
    const result = await settleAfterAction(cdp as unknown as CdpSession, {
      mode: 'input', maxMs: 1200, fieldGroup: {
        objectId: 'batch', waitForIdle: async () => true,
        tasks: { stop: async () => null, resume: async () => false },
      },
    });
    assert.equal(result.networkSettled, mode === 'quiet', mode);
  }
});
const event = (name: string, ts: number, id: number, delay = 0, frame = 'main') => ({
  name,
  ts,
  args: {
    data: {
      frame,
      ...(name.startsWith('Timer')
        ? { timerId: id, timeout: delay, singleShot: true }
        : { taskId: id, delay }),
    },
  },
});
const marker = (ts: number, id: number) => [event('TimerInstall', ts, id), event('TimerRemove', ts + 1, id)];
const probe = [event('SchedulePostTaskCallback', 49000, 0, 1), event('AbortPostTaskCallback', 49001, 0)];
const ok = [...marker(0, 3), ...probe, ...marker(50000, 6)];

function fixture(queue = new FieldTaskQueue()) {
  let listen: ((name: string, params: Record<string, unknown>, session?: string) => void) | undefined;
  let detach: (() => void) | undefined;
  const state = {
    commands: [] as string[],
    events: ok,
    loss: false,
    unavailable: false,
    detach: () => detach?.(),
    clean: () => !listen && !detach,
    complete: () => listen?.('Tracing.tracingComplete', { dataLossOccurred: state.loss }),
  };
  const transport = {
    onMessage(cb: NonNullable<typeof listen>) {
      listen = cb;
      return () => {
        listen = undefined;
      };
    },
    onDetach(cb: () => void) {
      detach = cb;
      return () => {
        detach = undefined;
      };
    },
    sendCommand(method: string) {
      state.commands.push(method);
      if (state.unavailable) throw new Error('in use');
      if (method === 'Tracing.end') {
        listen?.('Tracing.dataCollected', { value: [event('TimerInstall', 3, 300, 9000)] }, 'other-session');
        listen?.('Tracing.dataCollected', { value: state.events });
        state.complete();
      }
      return Promise.resolve({});
    },
  };
  const cdp = { transport, getMainFrameId: () => 'main' } as unknown as CdpSession;
  queue.register(cdp);
  return { cdp, state };
}

test('track tasks across samples including task zero, cancellation and a long timer near expiry', async () => {
  const { cdp, state } = fixture();
  state.events = [
    ...marker(0, 3),
    event('SchedulePostTaskCallback', 1000, 0, 490, 'child'),
    event('TimerInstall', 1500, 9, 510),
    ...probe,
    ...marker(50000, 6),
  ];
  const trace = await beginFieldTasks(cdp);
  assert.ok(trace);
  assert.equal(await trace.stop(markers), 462);
  assert.ok(await trace.resume());
  state.events = [event('AbortPostTaskCallback', 450000, 0, 0, 'child'), ...marker(500000, 8)];
  assert.equal(await trace.stop({ first: 6, last: 8 }), 12);
  assert.ok(await trace.resume());
  state.events = [event('TimerFire', 512000, 9), ...marker(600000, 11)];
  assert.equal(await trace.stop({ first: 8, last: 11 }), 0);
  assert.ok(state.clean());
});

test('reject incomplete timing including missing scheduler markers, overflow or a lost transport', async () => {
  const { cdp, state } = fixture();
  for (const events of [
    [],
    [...marker(0, 3), ...marker(50000, 6)],
    Array(4097).fill(ok[0]),
    [...ok, event('TimerInstall', 100, 2, -1)],
  ]) {
    state.events = events;
    assert.equal(await (await beginFieldTasks(cdp))!.stop(markers), Infinity);
    assert.ok(state.clean());
  }
  state.loss = true;
  state.events = ok;
  assert.equal(await (await beginFieldTasks(cdp))!.stop(markers), Infinity);
  state.loss = false;
  for (const interrupt of [state.complete, state.detach]) {
    const trace = await beginFieldTasks(cdp);
    const count = state.commands.length;
    interrupt();
    assert.equal(await trace!.stop(markers), Infinity);
    assert.equal(state.commands.length, count);
    assert.ok(state.clean());
  }
  assert.equal(await (await beginFieldTasks(cdp))!.stop(markers), 0);
});

test('a busy recorder cannot end another trace or block subsequent edits', async () => {
  const queue = new FieldTaskQueue();
  const first = fixture(queue);
  const second = fixture(queue);
  first.state.unavailable = true;
  assert.equal(await (await beginFieldTasks(first.cdp))!.stop(markers), null);
  assert.deepEqual(first.state.commands, ['Tracing.start']);
  first.state.unavailable = false;
  const active = await beginFieldTasks(first.cdp);
  const queued = beginFieldTasks(second.cdp);
  assert.deepEqual(second.state.commands, []);
  assert.equal(await active!.stop(markers), 0);
  await active!.stop();
  assert.deepEqual(first.state.commands, ['Tracing.start', 'Tracing.start', 'Tracing.end']);
  const other = await queued;
  assert.equal(await active!.resume(), false);
  assert.equal(await other!.stop(markers), 0);
  assert.deepEqual(second.state.commands, ['Tracing.start', 'Tracing.end']);
  assert.ok(first.state.clean() && second.state.clean());
});

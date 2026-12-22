import type { CdpSession } from '@cyclade/cdp-core';

// Tracing is exclusive to a Chromium instance. Share a short FIFO only
// among pages launched in that instance, never among different browsers.
// A lost turn cannot leave a future edit queued after its caller returned.
const owners = new WeakMap<CdpSession, FieldTaskQueue>();

export class FieldTaskQueue {
  private busy = false;
  private readonly waiters = new Set<(ready: boolean) => void>();

  register(cdp: CdpSession) {
    owners.set(cdp, this);
  }

  async take(waitMs: number): Promise<boolean> {
    if (!this.busy) {
      this.busy = true;
      return true;
    }
    if (waitMs <= 0) return false;
    return new Promise((resolve) => {
      const wake = (ready: boolean) => {
        clearTimeout(deadline);
        this.waiters.delete(wake);
        resolve(ready);
      };
      const deadline = setTimeout(() => wake(false), waitMs);
      this.waiters.add(wake);
    });
  }

  release() {
    const next = this.waiters.values().next().value;
    if (next) next(true);
    else this.busy = false;
  }
}

export function recordsFieldTasks(cdp: CdpSession): boolean {
  return owners.has(cdp);
}

// Only the delay still outstanding at the last renderer marker crosses
// this boundary. Never store timeline records, URLs, source or call stacks.
type Event = {
  name?: string;
  ts?: number;
  args?: {
    data?: {
      frame?: string;
      taskId?: number;
      timerId?: number;
      delay?: number;
      timeout?: number;
      singleShot?: boolean;
    };
  };
};
type Markers = { first: number; last: number; schedulerProbe?: boolean };
type FinishFieldTasks = (markers?: Markers) => Promise<number | null>;

class TaskSample {
  private count = 0;
  private readonly timers = new Map<number, number>();
  private readonly pending = new Map<string, { due: number; delay: number }>();
  private readonly pulses = new Map<number, number>();
  private probeTime = -1;
  private firstTime?: number;
  private valid = true;

  constructor(private readonly frame: string) {}

  add(events: unknown) {
    if (!Array.isArray(events) || (this.count += events.length) > 4096) {
      this.valid = false;
      return;
    }
    for (const event of events as Event[]) {
      const name = event?.name;
      const task =
        name === 'SchedulePostTaskCallback' ||
        name === 'AbortPostTaskCallback' ||
        name === 'RunPostTaskCallback';
      if (!task && name !== 'TimerInstall' && name !== 'TimerRemove' && name !== 'TimerFire') continue;
      const d = event.args?.data;
      const id = task ? d?.taskId : d?.timerId;
      if (
        !d?.frame ||
        typeof id !== 'number' ||
        !Number.isSafeInteger(id) ||
        typeof event.ts !== 'number' ||
        !Number.isFinite(event.ts)
      ) {
        this.valid = false;
        return;
      }
      const key = d.frame + (task ? ':p' : ':t') + id;
      if (name !== 'TimerInstall' && name !== 'SchedulePostTaskCallback') {
        const prior = this.pending.get(key);
        if (prior && name === 'TimerFire' && prior.delay <= 40) {
          this.pulses.set(prior.delay, (this.pulses.get(prior.delay) ?? 0) + 1);
        }
        if (name === 'AbortPostTaskCallback' && prior?.delay === 1 && d.frame === this.frame) {
          this.probeTime = event.ts;
        }
        this.pending.delete(key);
        continue;
      }
      const delay = task ? d.delay : d.timeout;
      if (typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0) {
        this.valid = false;
        return;
      }
      if (!task && d.frame === this.frame) this.timers.set(id, event.ts);
      // Include the first tick of an interval, not every future tick.
      this.pending.set(key, { due: event.ts + delay * 1000, delay });
    }
  }

  remaining(markers?: Markers): number | null {
    if (!markers) return null;
    if (!this.valid || markers.first === markers.last) return Infinity;
    const start = this.timers.get(markers.first);
    const end = this.timers.get(markers.last);
    if (start === undefined || end === undefined || end < start) return Infinity;
    if (markers.schedulerProbe && (this.probeTime < start || this.probeTime > end)) return Infinity;
    this.firstTime ??= start;
    let delay = 0;
    for (const [key, task] of this.pending) {
      // Repeated short polling should not absorb the entire budget. Use
      // the requested period, never the time left on a long validation.
      if (end - this.firstTime >= 400000 && key.includes(':t') && (this.pulses.get(task.delay) ?? 0) >= 3)
        continue;
      delay = Math.max(delay, Math.ceil((task.due - end) / 1000), 1);
    }
    return delay;
  }
}

// Keep only timer identities and their deadlines across observation windows
// within a single edit. A second window can see a cancellation or a task
// enqueued by the first callback. It never waits behind a different page.
export async function beginFieldTasks(cdp: CdpSession) {
  const owner = owners.get(cdp);
  const frame = cdp.getMainFrameId();
  if (!owner || !frame) return undefined;
  const sample = new TaskSample(frame);
  let finish = await record(cdp, owner, sample, 850);
  return {
    stop: (markers?: Markers) => finish?.(markers) ?? Promise.resolve(null),
    async resume() {
      finish = await record(cdp, owner, sample, 0);
      return !!finish;
    },
  };
}
export type FieldTasks = Awaited<ReturnType<typeof beginFieldTasks>>;

async function record(
  cdp: CdpSession,
  owner: FieldTaskQueue,
  sample: TaskSample,
  wait: number,
): Promise<FinishFieldTasks | null> {
  if (!(await owner.take(wait))) return null;
  const transport = cdp.transport;
  // Only end our own successful start. In particular, never stop a trace
  // held by DevTools or by another target if Chromium rejected the start.
  let expired = false;
  let timeout: ReturnType<typeof setTimeout>;
  const end = async () => transport.sendCommand('Tracing.end');
  const start = Promise.resolve()
    .then(() =>
      transport.sendCommand('Tracing.start', {
        transferMode: 'ReportEvents',
        traceConfig: {
          includedCategories: ['devtools.timeline'],
          excludedCategories: ['*'],
          recordMode: 'recordUntilFull',
          traceBufferSizeInKb: 256,
        },
      }),
    )
    .then(
      () => {
        if (expired) void end().catch(() => {});
        return true;
      },
      () => false,
    );
  const ok = await Promise.race([
    start,
    new Promise<boolean>((resolve) => {
      timeout = setTimeout(() => {
        expired = true;
        resolve(false);
      }, 350);
    }),
  ]);
  clearTimeout(timeout!);
  if (!ok) {
    owner.release();
    return null;
  }
  let stop!: (valid: boolean) => void;
  let closed = false;
  const complete = new Promise<boolean>((resolve) => {
    stop = (valid) => {
      closed = true;
      resolve(valid);
    };
  });
  const unsubscribe = transport.onMessage((method, params, sessionId) => {
    if (sessionId) return;
    if (method === 'Tracing.dataCollected') sample.add(params.value);
    if (method === 'Tracing.tracingComplete') stop(!!finishing && params.dataLossOccurred === false);
  });
  const detached = transport.onDetach(() => stop(false));
  let finishing: Promise<number | null> | undefined;
  const close = async (markers?: Markers) => {
    clearTimeout(watchdog);
    const deadline = setTimeout(() => stop(false), 180);
    try {
      if (!closed) void end().catch(() => stop(false));
      return (await complete) ? sample.remaining(markers) : Infinity;
    } finally {
      clearTimeout(deadline);
      unsubscribe();
      detached();
      owner.release();
    }
  };
  const finish: FinishFieldTasks = (markers) => (finishing ??= Promise.resolve().then(() => close(markers)));
  const watchdog = setTimeout(() => {
    void finish();
  }, 1400);
  return finish;
}

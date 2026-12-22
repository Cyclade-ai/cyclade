import type { CycladeWorld } from '../brain/world';
import { redactTaintedText, type Cyclade1DView, type Project1DOptions } from '../lens/project1d';
import { inspectExpectation, readable, validateExpectation, type EvidenceChecks, type VisibleExpectation } from './evidence';
import { AbortError } from './errors';

export interface TextObservation {
  world: CycladeWorld;
  view1d: Cyclade1DView;
}

export interface UntilOptions {
  /** Visible text or simultaneous conditions to check after a successful gesture, without retrying it. */
  until?: string | VisibleExpectation;
  /** Listening budget after the initial view, default 4000 ms. */
  untilTimeoutMs?: number;
}

export interface TextWaitOptions extends Pick<Project1DOptions, 'focus' | 'maxChars'> {
  /** Time to listen after the initial view. A final audit may finish later. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** A just-returned action response can satisfy the condition without a second capture. */
  after?: TextObservation & { ok?: boolean };
  /** Optional pre-action snapshot for detecting text that was already present. */
  before?: CycladeWorld | null;
}

export interface TextWaitEvidence {
  status: 'visible' | 'already_visible' | 'timeout' | 'blocked';
  /** Additional full observations made during this wait. */
  reads: number;
  elapsedMs: number;
  /** Present for structured conditions, absent when access was blocked. */
  checks?: EvidenceChecks;
}

function normalize(s: string): string {
  return s.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase();
}

/** Validate before any gesture. Never interpolate the requested text into browser code or diagnostics. */
export function validateTextWait(text: string, timeoutMs = 4000): void {
  if (typeof text !== 'string' || text.length > 160 || !normalize(text)) {
    throw new TypeError('until requires 1–160 characters of visible text.');
  }
  validateDuration(timeoutMs);
}

export function validateUntil(condition: string | VisibleExpectation, timeoutMs = 4000): void {
  if (typeof condition === 'string') return validateTextWait(condition, timeoutMs);
  validateExpectation(condition);
  validateDuration(timeoutMs);
}

function validateDuration(timeoutMs: number): void {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 10_000) {
    throw new TypeError('Text wait duration must be an integer from 50 to 10000 ms.');
  }
}

/** Match a whole visible node, not page metadata, input values, hidden labels or generated hints. */
export function visibleTextNode(world: CycladeWorld, text: string, masked: ReadonlySet<number>, secrets: ReadonlySet<string>) {
  const expected = normalize(text);
  return world.nodes.find(node => {
    const a = node.atom;
    if (!readable(node, world, masked)) return false;
    return normalize(a.texte) === expected && redactTaintedText(a.texte, secrets) === a.texte;
  });
}

export function includesText(view: Cyclade1DView, text: string): boolean {
  return normalize(view.text).includes(normalize(text));
}

interface WaitSource {
  initial?: TextObservation;
  previous?: CycladeWorld | null;
  isCurrent: (world: CycladeWorld) => boolean;
  masked: ReadonlySet<number>;
  secrets: ReadonlySet<string>;
  check: () => void;
  observe: () => Promise<TextObservation>;
  changed: (ms: number) => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
}

/** DOM mutations only wake the reader. A visible result always needs a fresh perceptual audit. */
export async function awaitCondition(
  condition: string | VisibleExpectation, timeoutMs: number, signal: AbortSignal | undefined, source: WaitSource,
): Promise<TextObservation & { ok: boolean; until: TextWaitEvidence }> {
  const start = performance.now();
  const check = () => {
    if (signal?.aborted) throw new AbortError('Text wait aborted');
    source.check();
  };
  check();
  const satisfied = (c: EvidenceChecks) => !c.missing.length && !c.ambiguous.length;
  const inspect = (e: VisibleExpectation, world: CycladeWorld) =>
    inspectExpectation(e, world, source.masked, source.secrets);
  const prior = source.previous && (typeof condition === 'string'
    ? !!visibleTextNode(source.previous, condition, source.masked, source.secrets)
    : satisfied(inspect(condition, source.previous)));
  let checks: EvidenceChecks | undefined;
  let reads = source.initial ? 0 : 1;
  let current = source.initial ?? await source.observe();
  const deadline = performance.now() + timeoutMs;
  let lastRead = performance.now();
  let interval = 90;
  const finish = (status: TextWaitEvidence['status']) => ({
    world: current.world, view1d: current.view1d,
    ok: status === 'visible' || status === 'already_visible',
    until: { status, reads, elapsedMs: Math.round(performance.now() - start), ...(checks ? { checks } : {}) },
  });
  for (;;) {
    check();
    const { world } = current;
    checks = undefined;
    if (world.pageSignals?.antiBot?.blocked || (world.pageSignals?.httpStatus ?? 0) >= 400) return finish('blocked');
    let matched = false;
    if (typeof condition === 'string') {
      matched = !!visibleTextNode(world, condition, source.masked, source.secrets) &&
        includesText(current.view1d, condition);
    } else if (source.isCurrent(world)) {
      checks = inspect(condition, world);
      matched = satisfied(checks);
    }
    if (matched) return finish(prior ? 'already_visible' : 'visible');
    if (performance.now() >= deadline) return finish('timeout');

    // Short interruptible windows. Bound work on animated pages and periodically
    // cover transitions that don't generate an event in the main document.
    const wakeBy = Math.min(deadline, lastRead + 1200);
    while (performance.now() < wakeBy) {
      const t = performance.now();
      const slice = Math.max(1, Math.ceil(Math.min(180, wakeBy - t)));
      const moved = await source.changed(slice);
      check();
      if (moved) break;
      // A detached execution context can fail immediately. Do not busy-loop.
      if (performance.now() - t < slice / 2) await source.sleep(Math.ceil(slice / 2));
      check();
    }
    const delay = Math.min(deadline, lastRead + interval) - performance.now();
    if (delay > 0) await source.sleep(Math.ceil(delay));
    check();
    current = await source.observe();
    reads++;
    lastRead = performance.now();
    interval = Math.min(600, interval * 2);
  }
}

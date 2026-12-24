import { redactSensitiveString, redactSensitiveUrl } from '@cyclade/cdp-core';

/**
 * CYCLADE ENGINE — Typed Public Error Hierarchy.
 *
 * All errors thrown by `@cyclade/engine` extend `CycladeError` with a stable machine-readable `code`,
 * enabling external SaaS, QA, and multi-account builders to handle failures deterministically.
 */

export type CycladeErrorCode =
  | 'SSRF_BLOCKED'
  | 'NAVIGATION_FAILED'
  | 'TARGET_NOT_FOUND'
  | 'STALE_HANDLE'
  | 'AMBIGUOUS_TARGET'
  | 'ROW_MISSING'
  | 'ROW_AMBIGUOUS'
  | 'ROW_CHANGED'
  | 'ROW_PRECONDITION'
  | 'ROW_UNVERIFIED'
  | 'ROW_BUSY'
  | 'FIELDS_BUSY'
  | 'FIELD_CHANGED'
  | 'SUBMISSION_CHANGED'
  | 'COMMIT_GATE_BLOCKED'
  | 'ACTION_POLICY_BLOCKED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'BROWSER_CLOSED'
  | 'WEBMCP_ERROR'
  | 'INTERNAL_ERROR';

export class CycladeError extends Error {
  readonly code: CycladeErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: CycladeErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'CycladeError';
    this.code = code;
    if (details) this.details = details;
  }
}

export class SsrfBlockedError extends CycladeError {
  readonly url: string;
  readonly reason: string;

  constructor(url: string, reason: string) {
    // The message reaches the model: a page can redirect to an address that carries a token.
    const shown = redactSensitiveUrl(url);
    super('SSRF_BLOCKED', `SSRF guard blocked navigation to "${shown}": ${redactSensitiveString(reason)}`, { url: shown, reason: redactSensitiveString(reason) });
    this.name = 'SsrfBlockedError';
    this.url = url;
    this.reason = reason;
  }
}

export class NavigationError extends CycladeError {
  readonly url: string;

  constructor(url: string, reason: string) {
    const shown = redactSensitiveUrl(url);
    super('NAVIGATION_FAILED', `Navigation to "${shown}" failed: ${redactSensitiveString(reason)}`, { url: shown, reason: redactSensitiveString(reason) });
    this.name = 'NavigationError';
    this.url = url;
  }
}

export class TargetNotFoundError extends CycladeError {
  readonly target: string | number;

  constructor(target: string | number, detail?: string) {
    super(
      'TARGET_NOT_FOUND',
      `Target "${String(target)}" was not found${detail ? `: ${detail}` : ''}`,
      { target: String(target), ...(detail ? { detail } : {}) },
    );
    this.name = 'TargetNotFoundError';
    this.target = target;
  }
}

export class StaleHandleError extends CycladeError {
  readonly target: string | number;

  constructor(target: string | number, detail?: string) {
    super(
      'STALE_HANDLE',
      `Handle "${String(target)}" is stale${detail ? `: ${detail}` : ''}. Call observe() and use a handle from the latest view.`,
      { target: String(target), ...(detail ? { detail } : {}) },
    );
    this.name = 'StaleHandleError';
    this.target = target;
  }
}

export class AmbiguousTargetError extends CycladeError {
  readonly target: string | number;
  readonly candidates: Array<{ nodeIdx: number; label: string; region8: string; role40: string }>;

  constructor(
    target: string | number,
    candidates: Array<{ nodeIdx: number; label: string; region8: string; role40: string }>,
  ) {
    const preview = candidates
      .slice(0, 5)
      .map((c) => `@${c.nodeIdx} "${c.label}" [${c.region8}/${c.role40}]`)
      .join(', ');
    super(
      'AMBIGUOUS_TARGET',
      `Target "${String(target)}" matched ${candidates.length} elements (${preview}). Pass { region, role, nth } or a "@id".`,
      { target: String(target), candidateCount: candidates.length, candidates },
    );
    this.name = 'AmbiguousTargetError';
    this.target = target;
    this.candidates = candidates;
  }
}

export class TimeoutError extends CycladeError {
  readonly timeoutMs: number;

  constructor(operation: string, timeoutMs: number) {
    super('TIMEOUT', `${operation} timed out after ${timeoutMs}ms`, { operation, timeoutMs });
    this.name = 'TimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export class AbortError extends CycladeError {
  constructor(message = 'Action aborted by AbortSignal') {
    super('ABORTED', message);
    this.name = 'AbortError';
  }
}

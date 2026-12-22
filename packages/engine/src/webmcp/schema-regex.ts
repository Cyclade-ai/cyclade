/**
 * `.webmcp` v1 — Secret detection, origin/ID validation, and linear-time ReDoS automaton.
 *
 * `validateSafeDeclarativeRegex` is preserved verbatim from the audited ReDoS-immune automaton.
 */

import { FORBIDDEN_PROTO_KEYS } from '../security/redact';
import { trimCharLinear, trimTrailingCharLinear } from '../shared/text-norm';

export const FORBIDDEN_KEYS = new Set([
  'selector',
  'cssSelector',
  'css_selector',
  'xpath',
  'xPath',
  'script',
  'js',
  'javascript',
  'code',
  'eval',
  'fn',
  'handler',
  ...FORBIDDEN_PROTO_KEYS,
]);

export const FORBIDDEN_CODE_PATTERNS: RegExp[] = [
  /\bjavascript\s*:/i,
  /<\s*script\b/i,
  /\beval\s*\(/i,
  /\bnew\s+Function\s*\(/i,
  /\bdocument\.querySelector/i,
  /\bwindow\.location\s*=/i,
];

const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'openai/anthropic_api_key', re: /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/ },
  { name: 'stripe_secret_key', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/ },
  { name: 'stripe_webhook_secret', re: /\bwhsec_[A-Za-z0-9]{20,}\b/ },
  { name: 'github_token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { name: 'gitlab_token', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'npm_token', re: /\bnpm_[A-Za-z0-9]{30,}\b/ },
  { name: 'slack_token', re: /\bxox[baprs]-[A-Za-z0-9-]{14,}\b/ },
  { name: 'aws_access_key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'sendgrid_api_key', re: /\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/ },
  { name: 'bearer_jwt', re: /\bBearer\s+[A-Za-z0-9._-]{24,}\b/i },
  { name: 'jwt_raw', re: /\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/ },
  { name: 'private_key_pem', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'payment_card_pan', re: /\b(?:4\d{3}|5[1-5]\d{2}|3[47]\d{2})[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{3,4}\b/ },
];

const SECRET_FIELD_HINT_RE = /(?:password|mot[_\s-]?de[_\s-]?passe|passwd|secret|api[_\s-]?key|token|cvv|cvc|card[_\s-]?number|iban|ssn)/i;

export const SAFE_SITE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,80}$/;
export const WINDOWS_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
export const SAFE_PATCH_KEY_RE = /^[a-z0-9_]{1,48}:[a-zA-Z0-9_.-]{1,64}(?::(?:\d{1,3}|submit))?$/;
const MAX_DECLARATIVE_REGEX_REPEAT = 32;

export function detectLiteralSecret(value: string): string | null {
  if (!value) return null;
  // Strip legitimate `{{secret:...}}` / `{{input....}}` placeholders BEFORE scanning so co-locating
  // a placeholder with a literal secret (`"{{secret:ok}} sk-ant-..."`) can NEVER bypass detection!
  const stripped = value.replace(/\{\{\s*(?:secret|input)[.:][a-zA-Z0-9_.-]+\s*\}\}/g, ' ').trim();
  if (!stripped) return null;
  for (const pat of SECRET_PATTERNS) {
    if (pat.re.test(stripped)) return pat.name;
  }
  return null;
}

export function isSensitiveFieldLabel(label: string): boolean {
  return SECRET_FIELD_HINT_RE.test(label || '');
}

export function sanitizeSecretValue(value: string, fieldHint = ''): string {
  const hit = detectLiteralSecret(value);
  if (hit) {
    const alias = (fieldHint || hit).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_|_$/g, '') || 'secret';
    return `{{secret:${alias}}}`;
  }
  if (fieldHint && isSensitiveFieldLabel(fieldHint) && value.trim().length > 0 && !value.startsWith('{{')) {
    const alias = fieldHint.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_|_$/g, '') || 'credential';
    return `{{secret:${alias}}}`;
  }
  return value;
}

export function isValidSiteId(raw: unknown): boolean {
  return (
    typeof raw === 'string' &&
    SAFE_SITE_ID_RE.test(raw) &&
    !raw.includes('..') &&
    !raw.endsWith('.') &&
    !WINDOWS_RESERVED_DEVICE_RE.test(raw)
  );
}

/** Validates an exact HTTP(S) origin string (`http://erp:8080`, `https://intranet.corp.local`, `http://10.0.1.5:8080`, `http://[fd00::1]:8080`), rejecting credentials, paths, queries, fragments, backslashes, and invalid URLs. */
export function isValidOriginString(raw: unknown): boolean {
  if (typeof raw !== 'string' || !/^https?:\/\/[^/\s@?#\\]+$/i.test(raw) || raw.endsWith('/')) {
    return false;
  }
  try {
    const u = new URL(raw);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      Boolean(u.hostname) &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      u.pathname === '/'
    );
  } catch {
    return false;
  }
}

/** Nom canonique MCP 2026 (`c_<site>_<tool>`, max 64 chars `^[a-z0-9_]+$`). */
export function canonicalMcpToolName(siteId: string, toolName: string): string {
  const s = trimCharLinear(siteId.toLowerCase().replace(/[^a-z0-9]+/g, '_'), '_');
  const t = trimCharLinear(toolName.toLowerCase().replace(/[^a-z0-9]+/g, '_'), '_');
  const full = `c_${s}_${t}`;
  return full.length <= 64 ? full : trimTrailingCharLinear(full.slice(0, 64), '_');
}

/** Vérifie qu'une URL respecte strictement le confinement `origins[]` d'un site `.webmcp`. */
export function isUrlConfinedToOrigins(urlStr: string, origins: string[]): boolean {
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    return false;
  }
  const actual = u.origin.toLowerCase();
  return origins.some((o) => {
    try {
      return new URL(o).origin.toLowerCase() === actual;
    } catch {
      return o.toLowerCase() === actual;
    }
  });
}

/**
 * Strict linear-time validator for declarative regexes (`textPattern`, `hrefPattern`, `urlMatches`).
 * Guarantees bounded linear matching (ReDoS-immune):
 *   - max 128 chars, valid JS RegExp syntax;
 *   - zero lookarounds (`(?=`, `(?!`, `(?<=`, `(?<!`), zero named groups/backrefs (`(?<`, `\k`, `\1..\9`),
 *     zero hex/unicode/control/null escapes (`\x`, `\u`, `\c`, `\0`);
 *   - zero nested quantifiers (including `?` / `{0,1}` inside quantified groups) and zero quantified/optional alternations;
 *   - at most 1 non-optional alternation group per branch, ONLY when that branch has 0 variable/repeating quantifiers;
 *   - bounded `{m,n}` capped at `<= 32`, with `?` and variable `{m,n}` (`max > min`) counted against the per-branch budget (`<= 3`);
 *   - complementary char classes (`[\s\S]`, `[\d\D]`, `[\w\W]`, `[^]`) treated as wildcards (max 1 per branch);
 *   - tracks ALL active preceding quantifiers across nullable atoms (`*`, `?`, `{0,n}`): every pair must be
 *     provably disjoint (`\d+\s*`) or separated by a top-level mandatory literal character provably disjoint from both.
 */
export function validateSafeDeclarativeRegex(pattern: string): { valid: boolean; reason?: string } {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    return { valid: false, reason: 'regex pattern must be a non-empty string' };
  }
  if (pattern.length > 128) {
    return { valid: false, reason: `regex pattern length (${pattern.length}) exceeds max 128 chars` };
  }
  type AtomDesc =
    | { kind: 'none' }
    | { kind: 'dot' }
    | { kind: 'digit' }
    | { kind: 'space' }
    | { kind: 'word' }
    | { kind: 'literal'; ch: string }
    | { kind: 'charclass'; raw: string; re: RegExp | null }
    | { kind: 'group' };

  const SAFE_ESCAPED_PUNCT_RE = /^[-/\\^$*+?.()|[\]{}:,;=!@#%&~_`"'<> ]$/;

  const atomMatchesChar = (atom: AtomDesc, ch: string): boolean => {
    switch (atom.kind) {
      case 'none':
        return false;
      case 'dot':
      case 'group':
        return true;
      case 'digit':
        return ch >= '0' && ch <= '9';
      case 'space':
        return /\s/.test(ch);
      case 'word':
        return /\w/.test(ch);
      case 'literal':
        return atom.ch.toLowerCase() === ch.toLowerCase();
      case 'charclass':
        return atom.re ? atom.re.test(ch) : true;
    }
  };

  const atomsAreProvablyDisjoint = (a: AtomDesc, b: AtomDesc): boolean => {
    if (a.kind === 'none' || b.kind === 'none') return false;
    if (a.kind === 'dot' || b.kind === 'dot' || a.kind === 'group' || b.kind === 'group') return false;
    if ((a.kind === 'digit' && b.kind === 'space') || (a.kind === 'space' && b.kind === 'digit')) return true;
    if ((a.kind === 'word' && b.kind === 'space') || (a.kind === 'space' && b.kind === 'word')) return true;
    if (a.kind === 'literal' && b.kind === 'literal') return a.ch.toLowerCase() !== b.ch.toLowerCase();
    if (a.kind === 'literal') return !atomMatchesChar(b, a.ch);
    if (b.kind === 'literal') return !atomMatchesChar(a, b.ch);
    return false;
  };

  let inCharClass = false;
  let charClassStart = -1;
  let ccFlags = { s: false, S: false, d: false, D: false, w: false, W: false };
  let escaped = false;
  let alternations = 0;
  let prevWasQuant = false;
  let lastAtom: AtomDesc = { kind: 'none' };
  let activeQuants: Array<{ atom: AtomDesc; sepLiterals: string[] }> = [];
  let branchQuantCount = 0;
  let wildcardQuantCount = 0;
  let branchAltGroups = 0;
  const groupStack: Array<{ hasQuant: boolean; hasAlt: boolean }> = [];

  const pushMandatorySeparator = (litCh: string): void => {
    if (groupStack.length !== 0 || activeQuants.length === 0) return;
    for (const q of activeQuants) {
      q.sepLiterals.push(litCh);
    }
  };

  const registerVariableQuant = (): { valid: boolean; reason?: string } | null => {
    branchQuantCount++;
    if (branchQuantCount > 3) {
      return { valid: false, reason: 'too many variable/repeating quantifiers in one branch (max 3; ReDoS guard)' };
    }
    if (branchAltGroups > 0) {
      return {
        valid: false,
        reason: 'combining alternation groups with variable/repeating quantifiers in the same branch is forbidden (ReDoS guard)',
      };
    }
    if (lastAtom.kind === 'dot') {
      wildcardQuantCount++;
      if (wildcardQuantCount > 1) {
        return { valid: false, reason: 'multiple unbounded/variable wildcards (.* / .+ / [\\s\\S]*) are forbidden (ReDoS guard)' };
      }
    }
    // Check against EVERY active preceding quantifier in this branch (closes nullable-intervening attacks like `\w*\s*\w*Z`, `a+b*a+Z`)!
    for (const prev of activeQuants) {
      const pairDisjoint = atomsAreProvablyDisjoint(prev.atom, lastAtom);
      const hasDisjointLiteralSep = prev.sepLiterals.some(
        (sepCh) => !atomMatchesChar(prev.atom, sepCh) && !atomMatchesChar(lastAtom, sepCh),
      );
      if (!pairDisjoint && !hasDisjointLiteralSep) {
        return {
          valid: false,
          reason: 'adjacent or inadequately separated repeating/variable quantifiers are forbidden (ReDoS guard)',
        };
      }
    }
    activeQuants.push({ atom: lastAtom, sepLiterals: [] });
    return null;
  };

  const peekIsQuantifier = (idx: number): boolean => {
    const nxt = pattern[idx];
    return nxt === '*' || nxt === '+' || nxt === '?' || nxt === '{';
  };

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (escaped) {
      // Reject hex, unicode, control, null, backreference, and property escapes everywhere (inside & outside `[...]`)
      if (
        (ch >= '0' && ch <= '9') ||
        ch === 'x' ||
        ch === 'u' ||
        ch === 'c' ||
        ch === 'k' ||
        ch === 'p' ||
        ch === 'P'
      ) {
        return {
          valid: false,
          reason: 'hex, unicode, control, null, property, and backreference escapes are forbidden in declarative regex patterns',
        };
      }
      if (inCharClass) {
        if (ch === 's') ccFlags.s = true;
        else if (ch === 'S') ccFlags.S = true;
        else if (ch === 'd') ccFlags.d = true;
        else if (ch === 'D') ccFlags.D = true;
        else if (ch === 'w') ccFlags.w = true;
        else if (ch === 'W') ccFlags.W = true;
      } else {
        if (ch === 'd') lastAtom = { kind: 'digit' };
        else if (ch === 's') lastAtom = { kind: 'space' };
        else if (ch === 'w') lastAtom = { kind: 'word' };
        else if (ch === 'D' || ch === 'S' || ch === 'W') {
          let ccRe: RegExp | null = null;
          try { ccRe = new RegExp(`^\\${ch}$`, 'i'); } catch { ccRe = null; }
          lastAtom = { kind: 'charclass', raw: `\\${ch}`, re: ccRe };
        } else if (ch === 'b' || ch === 'B') {
          // zero-width assertion, keep separator state
        } else if (ch === 'n' || ch === 'r' || ch === 't' || ch === 'f' || ch === 'v') {
          const wsCh = ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch === 'f' ? '\f' : '\v';
          lastAtom = { kind: 'literal', ch: wsCh };
          if (!peekIsQuantifier(i + 1)) pushMandatorySeparator(wsCh);
        } else if (SAFE_ESCAPED_PUNCT_RE.test(ch)) {
          lastAtom = { kind: 'literal', ch };
          if (!peekIsQuantifier(i + 1)) pushMandatorySeparator(ch);
        } else {
          // Unknown/opaque escape: NEVER treat as a provably disjoint separator literal!
          lastAtom = { kind: 'group' };
        }
      }
      escaped = false;
      prevWasQuant = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false;
        const rawCc = pattern.slice(charClassStart, i + 1);
        const isUniversalCc =
          rawCc === '[^]' ||
          (ccFlags.s && ccFlags.S) ||
          (ccFlags.d && ccFlags.D) ||
          (ccFlags.w && ccFlags.W);
        if (isUniversalCc) {
          lastAtom = { kind: 'dot' };
        } else {
          let ccRe: RegExp | null = null;
          try { ccRe = new RegExp(`^${rawCc}$`, 'i'); } catch { ccRe = null; }
          lastAtom = { kind: 'charclass', raw: rawCc, re: ccRe };
        }
      }
      prevWasQuant = false;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      charClassStart = i;
      ccFlags = { s: false, S: false, d: false, D: false, w: false, W: false };
      prevWasQuant = false;
      continue;
    }
    if (ch === '(') {
      if (pattern[i + 1] === '?') {
        if (pattern.slice(i, i + 3) === '(?:') {
          // Advance past `?:` so `:` NEVER acts as a literal separator!
          i += 2;
        } else {
          return {
            valid: false,
            reason: 'lookarounds, named groups, and inline modifiers are forbidden in declarative regex patterns',
          };
        }
      }
      groupStack.push({ hasQuant: false, hasAlt: false });
      prevWasQuant = false;
      continue;
    }
    if (ch === ')') {
      const closed = groupStack.pop() ?? { hasQuant: false, hasAlt: false };
      lastAtom = { kind: 'group' };
      const next = pattern[i + 1];
      let nextIsAnyQuant = next === '+' || next === '*' || next === '?';
      let nextIsRepeatingQuant = next === '+' || next === '*';
      if (!nextIsAnyQuant && next === '{') {
        const closeB = pattern.indexOf('}', i + 2);
        if (closeB > i + 2) {
          const b = pattern.slice(i + 2, closeB);
          const m = /^(\d+)(?:,(\d*))?$/.exec(b);
          if (m) {
            const minR = Number(m[1]);
            const hasComma = b.includes(',');
            const maxR = m[2] ? Number(m[2]) : hasComma ? Infinity : minR;
            nextIsAnyQuant = hasComma ? maxR > minR || maxR > 1 : maxR > 1;
            if (maxR > 1) nextIsRepeatingQuant = true;
          }
        }
      }
      if (closed.hasQuant && nextIsRepeatingQuant) {
        return { valid: false, reason: 'nested quantifiers are forbidden in declarative regex patterns' };
      }
      if (closed.hasAlt) {
        if (nextIsAnyQuant) {
          return { valid: false, reason: 'quantified or optional alternation group is forbidden in declarative regex patterns' };
        }
        branchAltGroups++;
        if (branchAltGroups > 1) {
          return { valid: false, reason: 'at most 1 alternation group is allowed per branch (ReDoS guard)' };
        }
        if (branchQuantCount > 0) {
          return {
            valid: false,
            reason: 'combining alternation groups with variable/repeating quantifiers in the same branch is forbidden (ReDoS guard)',
          };
        }
      }
      if (groupStack.length > 0) {
        if (closed.hasQuant) groupStack[groupStack.length - 1].hasQuant = true;
        if (closed.hasAlt) groupStack[groupStack.length - 1].hasAlt = true;
      }
      prevWasQuant = false;
      continue;
    }
    if (ch === '|') {
      alternations++;
      if (alternations > 16) {
        return { valid: false, reason: 'too many alternation branches (max 16)' };
      }
      if (groupStack.length > 0) {
        groupStack[groupStack.length - 1].hasAlt = true;
      } else {
        // Only reset per-branch quantifier & alternation-group budgets at top-level alternation
        activeQuants = [];
        branchQuantCount = 0;
        wildcardQuantCount = 0;
        branchAltGroups = 0;
      }
      lastAtom = { kind: 'none' };
      prevWasQuant = false;
      continue;
    }
    if (ch === '+' || ch === '*' || ch === '{') {
      if (prevWasQuant) {
        return { valid: false, reason: 'consecutive quantifiers are forbidden in declarative regex patterns' };
      }
      if (ch === '{') {
        const closeBrace = pattern.indexOf('}', i + 1);
        if (closeBrace > i + 1) {
          const body = pattern.slice(i + 1, closeBrace);
          const m = /^(\d+)(?:,(\d*))?$/.exec(body);
          if (m) {
            const minR = Number(m[1]);
            const hasComma = body.includes(',');
            const hasUnboundedUpper = hasComma && !m[2];
            const maxR = m[2] ? Number(m[2]) : hasComma ? Infinity : minR;
            if (minR > MAX_DECLARATIVE_REGEX_REPEAT || (Number.isFinite(maxR) && maxR > MAX_DECLARATIVE_REGEX_REPEAT)) {
              return {
                valid: false,
                reason: `quantifier repetition bound exceeds max ${MAX_DECLARATIVE_REGEX_REPEAT} (ReDoS guard)`,
              };
            }
            if (Number.isFinite(maxR) && maxR < minR) {
              return { valid: false, reason: 'invalid quantifier bounds (max < min)' };
            }
            // Treat ANY variable `{m,n}` (`max > min`, including `{0,1}`!) as a variable quantifier
            const isVariableRange = hasUnboundedUpper || (hasComma && maxR > minR);
            if (isVariableRange) {
              const err = registerVariableQuant();
              if (err) return err;
            }
            if (groupStack.length > 0) groupStack[groupStack.length - 1].hasQuant = true;
            prevWasQuant = true;
            i = closeBrace;
            continue;
          }
        }
        prevWasQuant = false;
        continue;
      }
      const err = registerVariableQuant();
      if (err) return err;
      if (groupStack.length > 0) groupStack[groupStack.length - 1].hasQuant = true;
      prevWasQuant = true;
      continue;
    }
    if (ch === '?') {
      // Standalone `?` (not lazy modifier after `+`/`*`/`{...}`) counts as a variable quantifier (blocks `a?^25 a^25` & `([a-z]?[a-z]?)+$`)!
      if (!prevWasQuant) {
        const err = registerVariableQuant();
        if (err) return err;
        if (groupStack.length > 0) groupStack[groupStack.length - 1].hasQuant = true;
      }
      prevWasQuant = false;
      continue;
    }
    if (ch === '.') {
      lastAtom = { kind: 'dot' };
      prevWasQuant = false;
      continue;
    }
    if (ch === '^' || ch === '$') {
      prevWasQuant = false;
      continue;
    }
    lastAtom = { kind: 'literal', ch };
    // Only a top-level (non-group), mandatory (unquantified) literal can serve as a disjoint separator!
    if (!peekIsQuantifier(i + 1)) {
      pushMandatorySeparator(ch);
    }
    prevWasQuant = false;
  }

  try {
    new RegExp(pattern, 'i');
    return { valid: true };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : 'invalid regex syntax' };
  }
}

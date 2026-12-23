/**
 * `CycladeExpr` — Pure zero-trust expression micro-language (`docs/WEBMCP_SPEC.md`).
 *
 * 100% pure TypeScript: zero `eval`, zero `new Function`, zero I/O, zero prototype access (`__proto__`/`constructor`),
 * guaranteed sub-millisecond termination:
 *   - Safe field access: `input.threshold`, `steps.fetch.items`, `item.amount`, `[a, b]`
 *   - Comparisons & logic: `==`, `!=`, `<`, `<=`, `>`, `>=`, `&&`, `||`, `!`, `+`, `-`, `*`, `/`, `in`, `contains`
 *   - Pure functions: `count(xs)`, `sum(xs, field?)`, `min(xs, field?)`, `max(xs, field?)`, `coalesce(a, b, ...)`, `lower(s)`, `upper(s)`, `trim(s)`
 *   - Pipelines `|`: `filter(x => ...)`, `map(x => ...)`, `sortBy(x => ...)`, `take(n)`, `first()`, `unique(field?)`, `flatten()`
 */

import { FORBIDDEN_EXPR_PROTO_KEYS } from '../security/redact';

export type ExprScope = Record<string, unknown>;

export interface CycladeExprEvalOptions {
  /** Optional dynamic property/index access hook called with root-to-field path segments (used by flow DLP taint tracking). */
  onAccess?: (path: string[]) => void;
}

const FORBIDDEN_PROP = FORBIDDEN_EXPR_PROTO_KEYS;

const EU_CURRENCY_RE = /^(?:€|EUR|CHF|kr|z[lł]|PLN|SEK|NOK|DKK|CZK|HUF|RON)$/i;
const ANG_CURRENCY_RE = /^(?:\$|US\$|CA\$|AU\$|£|¥|USD|GBP|JPY|CAD|AUD)$/i;
const CURRENCY_TOKEN = '(?:€|£|¥|US\\$|CA\\$|AU\\$|\\$|EUR|USD|GBP|JPY|CAD|AUD|CHF|PLN|SEK|NOK|DKK|CZK|HUF|RON|z[lł]|kr)';
const UNIT_DENOM = '(?:\\/\\s*(?:L|l|kg|g|mg|kWh|kwh|m2|m²|m|cm|mm|unit[eé]?|pcs?|h|hr|jour|day|mois|month|an|year|mo|wk))';
const STRICT_LOCALIZED_NUMBER_RE = new RegExp(
  `^(?:` +
    `(?:(?<sign1>[-+\\u2212])\\s*)?(?<curPre>${CURRENCY_TOKEN})\\s*(?:(?<sign2>[-+\\u2212])\\s*)?` +
    `|(?<sign0>[-+\\u2212])\\s*` +
    `|` +
  `)` +
  `(?<num>\\d+(?:[\\s.,]\\d+)*)` +
  `(?:` +
    `\\s*(?<curPost>${CURRENCY_TOKEN})(?:\\s*(?<denom1>${UNIT_DENOM})|\\s+(?:TTC|HT))?` +
    `|\\s*(?<pct>%)` +
    `|\\s*(?<denom2>${UNIT_DENOM})` +
    `|` +
  `)$`,
  'i',
);

/**
 * Strictly anchored localized number & currency parser shared by `CycladeExpr` and `.webmcp` extraction.
 *
 * Rejects non-numbers (`null`, `undefined`, booleans, `""`), ISO dates (`"2026-12-22"`), ranges (`"10-20 €"`),
 * reference codes (`"Ref. 011"`), multi-number strings (`"0,50 g 3.00 €"`), and version strings (`"1.2.3"`).
 *
 * Deterministic single-separator 3-digit rule:
 * - `.` = thousands ONLY when integer part starts with `[1-9]` (1–3 digits) + European currency (`€|EUR|CHF|kr|zł`)
 *   WITHOUT a unit denominator (`/L|/kg|/g|/kWh|/m|/unit`) → `"1.200 €"` = `1200`, `"1.899 €/L"` = `1.899`, `"1.250"` = `1.25`, `"0.500 €"` = `0.5`.
 * - `,` = thousands ONLY when integer part starts with `[1-9]` (1–3 digits) + US/UK/JP currency (`$|£|¥|USD|GBP|JPY`)
 *   WITHOUT a unit denominator → `"$1,200"` = `1200`, `"1,250 €"` = `1.25`, `"0,500 $"` = `0.5`.
 */
export function parseStrictLocalizedNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? (Object.is(raw, -0) ? 0 : raw) : null;
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u00a0\u202f\u2009]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length > 64) return null;

  const m = STRICT_LOCALIZED_NUMBER_RE.exec(cleaned);
  if (!m?.groups) return null;
  const { sign0, sign1, sign2, curPre, curPost, num, denom1, denom2 } = m.groups;
  // Reject double signs or both leading & trailing currencies
  if (sign1 && sign2) return null;
  if (curPre && curPost) return null;

  const signStr = sign0 || sign1 || sign2 || '';
  const isNegative = signStr === '-' || signStr === '\u2212';
  const currency = (curPre || curPost || '').trim();
  const isEuCurrency = Boolean(currency && EU_CURRENCY_RE.test(currency));
  const isAngCurrency = Boolean(currency && ANG_CURRENCY_RE.test(currency));
  const hasUnitDenominator = Boolean(denom1 || denom2);

  let normalized = '';
  if (num.includes(' ')) {
    // Space-grouped thousands: `1 200`, `1 200,50`, `1 200.50` (first group must be [1-9]\d{0,2}, subsequent groups 3 digits)
    const sp = /^([1-9]\d{0,2}(?: \d{3})+)(?:([.,])(\d+))?$/.exec(num);
    if (!sp) return null;
    normalized = sp[1].replace(/ /g, '') + (sp[3] !== undefined ? `.${sp[3]}` : '');
  } else {
    const dotCount = (num.match(/\./g) || []).length;
    const commaCount = (num.match(/,/g) || []).length;
    if (dotCount === 0 && commaCount === 0) {
      if (!/^\d+$/.test(num)) return null;
      normalized = num;
    } else if (dotCount > 0 && commaCount > 0) {
      if (/^[1-9]\d{0,2}(?:,\d{3})+\.\d+$/.test(num)) {
        normalized = num.replace(/,/g, '');
      } else if (/^[1-9]\d{0,2}(?:\.\d{3})+,\d+$/.test(num)) {
        normalized = num.replace(/\./g, '').replace(',', '.');
      } else {
        return null;
      }
    } else if (dotCount >= 2) {
      if (!/^[1-9]\d{0,2}(?:\.\d{3}){2,}$/.test(num)) return null;
      normalized = num.replace(/\./g, '');
    } else if (commaCount >= 2) {
      if (!/^[1-9]\d{0,2}(?:,\d{3}){2,}$/.test(num)) return null;
      normalized = num.replace(/,/g, '');
    } else {
      // Single `.` or single `,`
      const sep = dotCount === 1 ? '.' : ',';
      const [intPart, fracPart] = num.split(sep);
      if (fracPart.length !== 3) {
        normalized = `${intPart}.${fracPart}`;
      } else {
        const validThousandsHead = /^[1-9]\d{0,2}$/.test(intPart);
        const isThousands =
          validThousandsHead &&
          !hasUnitDenominator &&
          ((sep === '.' && isEuCurrency) || (sep === ',' && isAngCurrency));
        normalized = isThousands ? `${intPart}${fracPart}` : `${intPart}.${fracPart}`;
      }
    }
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return null;
  const signed = isNegative ? -parsed : parsed;
  return Object.is(signed, -0) ? 0 : signed;
}

interface AccessTracker {
  onAccess: (path: string[]) => void;
  objPaths: WeakMap<object, string[][]>;
  trackObj: (obj: unknown, path: string[]) => void;
  getPaths: (obj: unknown) => string[][] | undefined;
}

function createAccessTracker(scope: ExprScope, onAccess?: (path: string[]) => void): AccessTracker | undefined {
  if (!onAccess) return undefined;
  const objPaths = new WeakMap<object, string[][]>();
  const trackObj = (obj: unknown, path: string[]) => {
    if (!obj || typeof obj !== 'object') return;
    let list = objPaths.get(obj);
    if (!list) {
      list = [];
      objPaths.set(obj, list);
    }
    const sig = path.join('\0');
    if (!list.some((p) => p.join('\0') === sig)) {
      if (list.length < 32) list.push(path);
    }
  };
  for (const [k, v] of Object.entries(scope)) {
    if (v && typeof v === 'object') trackObj(v, [k]);
  }
  return {
    onAccess,
    objPaths,
    trackObj,
    getPaths: (obj: unknown) => (obj && typeof obj === 'object' ? objPaths.get(obj) : undefined),
  };
}

function safeGet(obj: unknown, key: string, tracker?: AccessTracker): unknown {
  if (obj === null || obj === undefined || FORBIDDEN_PROP.has(key)) return undefined;
  let res: unknown = undefined;
  if (typeof obj === 'object' || typeof obj === 'string') {
    if (Array.isArray(obj) && /^\d+$/.test(key)) res = obj[Number(key)];
    else if (Object.prototype.hasOwnProperty.call(obj, key)) {
      res = (obj as Record<string, unknown>)[key];
    } else if (key === 'length' && (Array.isArray(obj) || typeof obj === 'string')) {
      res = obj.length;
    }
  }
  if (tracker && obj && typeof obj === 'object') {
    const parentPaths = tracker.getPaths(obj);
    if (parentPaths) {
      for (const pp of parentPaths) {
        const nextPath = [...pp, key];
        tracker.onAccess(nextPath);
        if (res && typeof res === 'object') tracker.trackObj(res, nextPath);
      }
    }
  }
  return res;
}

function splitTopLevel(src: string, sep: string): string[] {
  const parts: string[] = [];
  let depthParen = 0;
  let depthBrack = 0;
  let depthBrace = 0;
  let quote: string | null = null;
  let cur = '';

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < src.length) {
        cur += src[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen--;
    else if (ch === '[') depthBrack++;
    else if (ch === ']') depthBrack--;
    else if (ch === '{') depthBrace++;
    else if (ch === '}') depthBrace--;

    if (
      depthParen === 0 &&
      depthBrack === 0 &&
      depthBrace === 0 &&
      src.slice(i, i + sep.length) === sep
    ) {
      // Ne pas confondre `|` avec `||`, ni `>`/`<` avec `=>`/`>=`/`<=`
      if (sep === '|' && (src[i + 1] === '|' || src[i - 1] === '|')) {
        cur += ch;
        continue;
      }
      if (sep === '>' && (src[i - 1] === '=' || src[i + 1] === '=')) {
        cur += ch;
        continue;
      }
      if (sep === '<' && src[i + 1] === '=') {
        cur += ch;
        continue;
      }
      parts.push(cur.trim());
      cur = '';
      i += sep.length - 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim().length > 0) parts.push(cur.trim());
  return parts;
}

function parseLambda(argSrc: string): { param: string; body: string } | null {
  const trimmed = argSrc.trim();
  const arrowIdx = trimmed.indexOf('=>');
  if (arrowIdx <= 0) return null;
  const lhs = trimmed.slice(0, arrowIdx).trim();
  const rhs = trimmed.slice(arrowIdx + 2).trim();
  if (!rhs) return null;
  const m = /^\(?([a-zA-Z_][a-zA-Z0-9_]*)\)?$/.exec(lhs);
  if (!m) return null;
  return { param: m[1], body: rhs };
}

function splitBinaryArith(src: string, ops: readonly [string, string]): { op: string; lhs: string; rhs: string } | null {
  let depthParen = 0;
  let depthBrack = 0;
  let depthBrace = 0;
  let quote: string | null = null;
  let lastHit: { idx: number; op: string } | null = null;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen--;
    else if (ch === '[') depthBrack++;
    else if (ch === ']') depthBrack--;
    else if (ch === '{') depthBrace++;
    else if (ch === '}') depthBrace--;
    if (depthParen !== 0 || depthBrack !== 0 || depthBrace !== 0) continue;
    if (ch === ops[0] || ch === ops[1]) {
      // Skip unary +/- (at start or right after another operator / open bracket)
      const prevNonSpace = src.slice(0, i).trimEnd();
      if (!prevNonSpace || /[+\-*/(<>=!&|,]/.test(prevNonSpace[prevNonSpace.length - 1])) continue;
      lastHit = { idx: i, op: ch };
    }
  }
  if (!lastHit) return null;
  const lhs = src.slice(0, lastHit.idx).trim();
  const rhs = src.slice(lastHit.idx + 1).trim();
  if (!lhs || !rhs) return null;
  return { op: lastHit.op, lhs, rhs };
}

function findMatchingClose(src: string, openIdx: number): number {
  const open = src[openIdx];
  if (open !== '(' && open !== '[' && open !== '{') return -1;
  let dp = 0;
  let db = 0;
  let dc = 0;
  let quote: string | null = null;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') dp++;
    else if (ch === ')') dp--;
    else if (ch === '[') db++;
    else if (ch === ']') db--;
    else if (ch === '{') dc++;
    else if (ch === '}') dc--;
    if (dp < 0 || db < 0 || dc < 0) return -1;
    if (dp === 0 && db === 0 && dc === 0) return i;
  }
  return -1;
}

function evalPostfixTail(
  base: unknown,
  tail: string,
  scope: ExprScope,
  depth: number,
  tracker?: AccessTracker,
): { ok: true; value: unknown } | { ok: false } {
  let cur: unknown = base;
  let pos = 0;
  while (pos < tail.length) {
    const ch = tail[pos];
    if (ch === '.') {
      const m = /^[a-zA-Z0-9_]+/.exec(tail.slice(pos + 1));
      if (!m) return { ok: false };
      cur = safeGet(cur, m[0], tracker);
      pos += 1 + m[0].length;
    } else if (ch === '[') {
      const closeIdx = findMatchingClose(tail, pos);
      if (closeIdx < 0) return { ok: false };
      const idxExpr = tail.slice(pos + 1, closeIdx).trim();
      if (!idxExpr) return { ok: false };
      const idxVal = evalExprInternal(idxExpr, scope, depth + 1, tracker);
      cur = idxVal === null || idxVal === undefined ? undefined : safeGet(cur, String(idxVal), tracker);
      pos = closeIdx + 1;
    } else {
      return { ok: false };
    }
  }
  return { ok: true, value: cur };
}

function evalScalarExpr(raw: string, scope: ExprScope, depth: number, tracker?: AccessTracker): unknown {
  if (depth > 32) throw new Error('CycladeExpr: maximum expression depth exceeded');
  const s = raw.trim();
  if (!s) return undefined;

  // Opérateurs binaires par ordre croissant de précédence : ||, &&, == != <= >= < >, + -, * /
  const orParts = splitTopLevel(s, '||');
  if (orParts.length > 1) {
    let acc: unknown = false;
    for (const p of orParts) {
      acc = evalScalarExpr(p, scope, depth + 1, tracker);
      if (acc) return acc;
    }
    return acc;
  }

  const andParts = splitTopLevel(s, '&&');
  if (andParts.length > 1) {
    let acc: unknown = true;
    for (const p of andParts) {
      acc = evalScalarExpr(p, scope, depth + 1, tracker);
      if (!acc) return acc;
    }
    return acc;
  }

  for (const op of ['==', '!=', '<=', '>=', '<', '>'] as const) {
    const parts = splitTopLevel(s, op);
    if (parts.length === 2) {
      const a = evalScalarExpr(parts[0], scope, depth + 1, tracker);
      const b = evalScalarExpr(parts[1], scope, depth + 1, tracker);
      if (op === '==') return a === b || (a == null && b == null);
      if (op === '!=') return !(a === b || (a == null && b == null));
      const na = parseStrictLocalizedNumber(a);
      const nb = parseStrictLocalizedNumber(b);
      if (na === null || nb === null) return false;
      if (op === '<=') return na <= nb;
      if (op === '>=') return na >= nb;
      if (op === '<') return na < nb;
      if (op === '>') return na > nb;
    }
  }

  // Opérateurs ` contains ` et ` in `
  const containsParts = splitTopLevel(s, ' contains ');
  if (containsParts.length === 2) {
    const a = evalScalarExpr(containsParts[0], scope, depth + 1, tracker);
    const b = evalScalarExpr(containsParts[1], scope, depth + 1, tracker);
    if (Array.isArray(a)) return a.includes(b);
    return String(a ?? '').toLowerCase().includes(String(b ?? '').toLowerCase());
  }
  const inParts = splitTopLevel(s, ' in ');
  if (inParts.length === 2) {
    const a = evalScalarExpr(inParts[0], scope, depth + 1, tracker);
    const b = evalScalarExpr(inParts[1], scope, depth + 1, tracker);
    if (Array.isArray(b)) return b.includes(a);
    return String(b ?? '').includes(String(a ?? ''));
  }

  // Addition / subtraction / multiplication / division (supports both `a + b` and space-free `a+b`)
  const addSub = splitBinaryArith(s, ['+', '-']);
  if (addSub) {
    const lhs = evalScalarExpr(addSub.lhs, scope, depth + 1, tracker);
    const rhs = evalScalarExpr(addSub.rhs, scope, depth + 1, tracker);
    if (addSub.op === '+') {
      return typeof lhs === 'string' || typeof rhs === 'string'
        ? String(lhs ?? '') + String(rhs ?? '')
        : Number(lhs) + Number(rhs);
    }
    return Number(lhs) - Number(rhs);
  }
  const mulDiv = splitBinaryArith(s, ['*', '/']);
  if (mulDiv) {
    const lhs = Number(evalScalarExpr(mulDiv.lhs, scope, depth + 1, tracker));
    const rhs = Number(evalScalarExpr(mulDiv.rhs, scope, depth + 1, tracker));
    return mulDiv.op === '*' ? lhs * rhs : rhs === 0 ? 0 : lhs / rhs;
  }

  // Négation unaire `!expr`
  if (s.startsWith('!') && !s.startsWith('!=')) {
    return !evalScalarExpr(s.slice(1), scope, depth + 1, tracker);
  }

  // Littéraux
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null') return null;
  if (s === 'undefined') return undefined;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\(['"\\])/g, '$1');
  }

  // Expression parenthésée `(...)` avec chaînage postfixe optionnel (`.prop`, `[idx]`)
  if (s.startsWith('(')) {
    const closeIdx = findMatchingClose(s, 0);
    if (closeIdx > 0) {
      const baseVal = evalExprInternal(s.slice(1, closeIdx), scope, depth + 1, tracker);
      if (closeIdx === s.length - 1) return baseVal;
      const tail = s.slice(closeIdx + 1);
      if (tail.startsWith('.') || tail.startsWith('[')) {
        const post = evalPostfixTail(baseVal, tail, scope, depth + 1, tracker);
        if (post.ok) return post.value;
      }
    }
  }

  // Tableau littéral `[a, b, c]` avec chaînage postfixe optionnel
  if (s.startsWith('[')) {
    const closeIdx = findMatchingClose(s, 0);
    if (closeIdx > 0) {
      const inner = s.slice(1, closeIdx).trim();
      const arrVal = inner ? splitTopLevel(inner, ',').map((el) => evalExprInternal(el, scope, depth + 1, tracker)) : [];
      if (closeIdx === s.length - 1) return arrVal;
      const tail = s.slice(closeIdx + 1);
      if (tail.startsWith('.') || tail.startsWith('[')) {
        const post = evalPostfixTail(arrVal, tail, scope, depth + 1, tracker);
        if (post.ok) return post.value;
      }
    }
  }

  // Objet littéral `{ k: expr, ... }` avec chaînage postfixe optionnel
  if (s.startsWith('{')) {
    const closeIdx = findMatchingClose(s, 0);
    if (closeIdx > 0) {
      const inner = s.slice(1, closeIdx).trim();
      const out: Record<string, unknown> = {};
      if (inner) {
        for (const pair of splitTopLevel(inner, ',')) {
          let idx = -1;
          let pq: string | null = null;
          for (let pi = 0; pi < pair.length; pi++) {
            const ch = pair[pi];
            if (pq) {
              if (ch === '\\') pi++;
              else if (ch === pq) pq = null;
              continue;
            }
            if (ch === '"' || ch === "'") { pq = ch; continue; }
            if (ch === ':') { idx = pi; break; }
          }
          if (idx < 0) continue;
          const k = pair.slice(0, idx).trim().replace(/^['"]|['"]$/g, '');
          if (FORBIDDEN_PROP.has(k)) continue;
          out[k] = evalExprInternal(pair.slice(idx + 1), scope, depth + 1, tracker);
        }
      }
      if (closeIdx === s.length - 1) return out;
      const tail = s.slice(closeIdx + 1);
      if (tail.startsWith('.') || tail.startsWith('[')) {
        const post = evalPostfixTail(out, tail, scope, depth + 1, tracker);
        if (post.ok) return post.value;
      }
    }
  }

  // Appel de fonction pure `fn(arg1, arg2)` avec chaînage postfixe optionnel
  const fnHead = /^([a-zA-Z_][a-zA-Z0-9_]*)\(/.exec(s);
  if (fnHead) {
    const openIdx = fnHead[1].length;
    const closeIdx = findMatchingClose(s, openIdx);
    if (closeIdx > openIdx) {
      const fnName = fnHead[1];
      const argRaw = s.slice(openIdx + 1, closeIdx).trim();
      const argList = argRaw ? splitTopLevel(argRaw, ',') : [];
      const args = argList.map((a) => evalExprInternal(a, scope, depth + 1, tracker));
      const fnVal = callPureBuiltin(fnName, args, tracker);
      if (closeIdx === s.length - 1) return fnVal;
      const tail = s.slice(closeIdx + 1);
      if (tail.startsWith('.') || tail.startsWith('[')) {
        const post = evalPostfixTail(fnVal, tail, scope, depth + 1, tracker);
        if (post.ok) return post.value;
      }
    }
  }

  // Identifiant & chemin pointé/indexé `steps.collect.items[0].name` (prototype access blocked)
  const idHead = /^([a-zA-Z_][a-zA-Z0-9_]*)/.exec(s);
  if (idHead) {
    const rootName = idHead[1];
    const rest = s.slice(rootName.length);
    const rootVal = safeGet(scope, rootName);
    if (tracker) {
      tracker.onAccess([rootName]);
      if (rootVal && typeof rootVal === 'object') tracker.trackObj(rootVal, [rootName]);
    }
    if (rest.length === 0) {
      return rootVal;
    }
    if (rest.startsWith('.') || rest.startsWith('[')) {
      const post = evalPostfixTail(rootVal, rest, scope, depth + 1, tracker);
      if (post.ok) return post.value;
    }
  }

  throw new Error(`CycladeExpr: unsupported expression "${s.slice(0, 80)}"`);
}

function callPureBuiltin(name: string, args: unknown[], tracker?: AccessTracker): unknown {
  const toArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const extractNums = (xs: unknown[], field?: string): number[] =>
    xs
      .map((x) => (field && x && typeof x === 'object' ? safeGet(x, field, tracker) : x))
      .map((v) => parseStrictLocalizedNumber(v))
      .filter((n): n is number => n !== null);

  switch (name) {
    case 'num':
      return parseStrictLocalizedNumber(args[0]);
    case 'count':
      return toArr(args[0]).length;
    case 'sum': {
      const nums = extractNums(toArr(args[0]), typeof args[1] === 'string' ? args[1] : undefined);
      return nums.reduce((a, b) => a + b, 0);
    }
    case 'min': {
      const nums = extractNums(toArr(args[0]), typeof args[1] === 'string' ? args[1] : undefined);
      return nums.length ? Math.min(...nums) : null;
    }
    case 'max': {
      const nums = extractNums(toArr(args[0]), typeof args[1] === 'string' ? args[1] : undefined);
      return nums.length ? Math.max(...nums) : null;
    }
    case 'coalesce':
      return args.find((a) => a !== null && a !== undefined && a !== '') ?? null;
    case 'lower':
      return String(args[0] ?? '').toLowerCase();
    case 'upper':
      return String(args[0] ?? '').toUpperCase();
    case 'trim':
      return String(args[0] ?? '').trim();
    default:
      throw new Error(`CycladeExpr: unknown builtin function "${name}"`);
  }
}

function applyPipeStage(
  input: unknown,
  stageRaw: string,
  scope: ExprScope,
  depth: number,
  tracker?: AccessTracker,
): unknown {
  const m = /^([a-zA-Z_][a-zA-Z0-9_]*)\(([\s\S]*)\)$/.exec(stageRaw.trim());
  if (!m) throw new Error(`CycladeExpr: invalid pipeline stage "${stageRaw}"`);
  const op = m[1];
  const argSrc = m[2].trim();
  const arr = Array.isArray(input) ? input : input == null ? [] : [input];
  const inputPaths = tracker?.getPaths(input);
  const propagatePaths = (target: unknown) => {
    if (!tracker || !inputPaths || !target || typeof target !== 'object') return;
    for (const pp of inputPaths) tracker.trackObj(target, pp);
  };
  if (tracker && inputPaths) {
    for (const el of arr) propagatePaths(el);
  }

  if (op === 'filter') {
    const lam = parseLambda(argSrc);
    if (!lam) throw new Error(`CycladeExpr: filter() expects a lambda (x => ...)`);
    const res = arr.filter((el) => Boolean(evalExprInternal(lam.body, { ...scope, [lam.param]: el }, depth + 1, tracker)));
    propagatePaths(res);
    return res;
  }
  if (op === 'map') {
    const lam = parseLambda(argSrc);
    if (!lam) throw new Error(`CycladeExpr: map() expects a lambda (x => ...)`);
    return arr.map((el) => evalExprInternal(lam.body, { ...scope, [lam.param]: el }, depth + 1, tracker));
  }
  if (op === 'sortBy') {
    const lam = parseLambda(argSrc);
    if (!lam) throw new Error(`CycladeExpr: sortBy() expects a lambda (x => ...)`);
    const res = [...arr].sort((a, b) => {
      const va = evalExprInternal(lam.body, { ...scope, [lam.param]: a }, depth + 1, tracker);
      const vb = evalExprInternal(lam.body, { ...scope, [lam.param]: b }, depth + 1, tracker);
      const na = parseStrictLocalizedNumber(va);
      const nb = parseStrictLocalizedNumber(vb);
      if (na !== null && nb !== null) return na - nb;
      if (na !== null && nb === null) return -1;
      if (na === null && nb !== null) return 1;
      return String(va ?? '').localeCompare(String(vb ?? ''));
    });
    propagatePaths(res);
    return res;
  }
  if (op === 'take') {
    const n = Math.max(0, Number(evalScalarExpr(argSrc, scope, depth + 1, tracker)) || 0);
    const res = arr.slice(0, n);
    propagatePaths(res);
    return res;
  }
  if (op === 'first') {
    return arr[0] ?? null;
  }
  if (op === 'flatten') {
    const res = arr.flat(1);
    propagatePaths(res);
    return res;
  }
  if (op === 'unique') {
    const field = argSrc ? String(evalScalarExpr(argSrc, scope, depth + 1, tracker)) : '';
    const seen = new Set<string>();
    const out: unknown[] = [];
    for (const el of arr) {
      const k = JSON.stringify(field && el && typeof el === 'object' ? safeGet(el, field, tracker) : el);
      if (!seen.has(k)) { seen.add(k); out.push(el); }
    }
    propagatePaths(out);
    return out;
  }
  if (op === 'num') {
    return Array.isArray(input) ? input.map((el) => parseStrictLocalizedNumber(el)) : parseStrictLocalizedNumber(input);
  }
  if (op === 'count' || op === 'sum' || op === 'min' || op === 'max') {
    const extra = argSrc ? [evalScalarExpr(argSrc, scope, depth + 1, tracker)] : [];
    return callPureBuiltin(op, [arr, ...extra], tracker);
  }
  throw new Error(`CycladeExpr: unknown pipeline operator "${op}"`);
}

function evalExprInternal(expr: string, scope: ExprScope, depth: number, tracker?: AccessTracker): unknown {
  const stages = splitTopLevel(expr, '|');
  let val = evalScalarExpr(stages[0], scope, depth + 1, tracker);
  for (let i = 1; i < stages.length; i++) {
    val = applyPipeStage(val, stages[i], scope, depth + 1, tracker);
  }
  return val;
}

/** Evaluates a pure `CycladeExpr` against a scope (0 `eval`, 0 I/O, prototype-safe). */
export function evaluateCycladeExpr(expr: string, scope: ExprScope, opts?: CycladeExprEvalOptions): unknown {
  const tracker = createAccessTracker(scope, opts?.onAccess);
  return evalExprInternal(expr.trim(), scope, 0, tracker);
}

/** Interpolates `{{expr}}` templates in a string or preserves native type when the entire string is `{{expr}}`. */
export function interpolateCycladeExpr(template: unknown, scope: ExprScope, opts?: CycladeExprEvalOptions): unknown {
  if (typeof template !== 'string') return template;
  const trimmed = template.trim();
  if (trimmed.length > 4 && trimmed.startsWith('{{') && trimmed.endsWith('}}')) {
    const inner = trimmed.slice(2, -2);
    if (!inner.includes('{{') && !inner.includes('}}')) {
      return evaluateCycladeExpr(inner, scope, opts);
    }
  }
  let out = '';
  let idx = 0;
  while (idx < template.length) {
    const start = template.indexOf('{{', idx);
    if (start < 0) {
      out += template.slice(idx);
      break;
    }
    const end = template.indexOf('}}', start + 2);
    if (end < 0) {
      out += template.slice(idx);
      break;
    }
    out += template.slice(idx, start);
    const inner = template.slice(start + 2, end);
    const v = evaluateCycladeExpr(inner, scope, opts);
    out += v === null || v === undefined ? '' : String(v);
    idx = end + 2;
  }
  return out;
}

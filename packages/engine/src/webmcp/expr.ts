/**
 * `CycladeExpr` — Micro-langage d'expressions pures Zero-Trust (`docs/03-WEBMCP-SPEC-AND-COMPILER.md §4`).
 *
 * 100 % pur TypeScript, ZÉRO `eval`, ZÉRO `new Function`, ZÉRO I/O, ZÉRO accès prototype (`__proto__`/`constructor`),
 * terminaison garantie (< 1 ms) :
 *   - Accès sûr aux champs : `input.seuil`, `steps.fetch.items`, `item.montant`, `[a, b]`
 *   - Comparaisons & logique : `==`, `!=`, `<`, `<=`, `>`, `>=`, `&&`, `||`, `!`, `+`, `-`, `*`, `/`, `in`, `contains`
 *   - Fonctions pures : `count(xs)`, `sum(xs, field?)`, `min(xs, field?)`, `max(xs, field?)`, `coalesce(a, b, ...)`, `lower(s)`, `upper(s)`, `trim(s)`
 *   - Pipelines `|` : `filter(x => ...)`, `map(x => ...)`, `sortBy(x => ...)`, `take(n)`, `first()`, `unique(field?)`, `flatten()`
 */

export type ExprScope = Record<string, unknown>;

const FORBIDDEN_PROP = new Set(['__proto__', 'prototype', 'constructor', '__defineGetter__', '__defineSetter__']);

function safeGet(obj: unknown, key: string): unknown {
  if (obj === null || obj === undefined || FORBIDDEN_PROP.has(key)) return undefined;
  if (typeof obj === 'object' || typeof obj === 'string') {
    if (Array.isArray(obj) && /^\d+$/.test(key)) return obj[Number(key)];
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      return (obj as Record<string, unknown>)[key];
    }
    if (key === 'length' && (Array.isArray(obj) || typeof obj === 'string')) return obj.length;
  }
  return undefined;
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
      // Ne pas confondre `|` avec `||`
      if (sep === '|' && (src[i + 1] === '|' || src[i - 1] === '|')) {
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

function evalScalarExpr(raw: string, scope: ExprScope, depth: number): unknown {
  if (depth > 32) throw new Error('CycladeExpr: maximum expression depth exceeded');
  const s = raw.trim();
  if (!s) return undefined;

  // Enlève une paire de parenthèses englobantes exacte
  if (s.startsWith('(') && s.endsWith(')')) {
    let d = 0;
    let q: string | null = null;
    let wrapsAll = true;
    for (let i = 0; i < s.length - 1; i++) {
      const ch = s[i];
      if (q) { if (ch === '\\') i++; else if (ch === q) q = null; continue; }
      if (ch === '"' || ch === "'") { q = ch; continue; }
      if (ch === '(') d++;
      else if (ch === ')') { d--; if (d === 0) { wrapsAll = false; break; } }
    }
    if (wrapsAll) return evalExprInternal(s.slice(1, -1), scope, depth + 1);
  }

  // Opérateurs binaires par ordre croissant de précédence : ||, &&, == != <= >= < >, + -, * /
  const orParts = splitTopLevel(s, '||');
  if (orParts.length > 1) {
    let acc: unknown = false;
    for (const p of orParts) {
      acc = evalScalarExpr(p, scope, depth + 1);
      if (acc) return acc;
    }
    return acc;
  }

  const andParts = splitTopLevel(s, '&&');
  if (andParts.length > 1) {
    let acc: unknown = true;
    for (const p of andParts) {
      acc = evalScalarExpr(p, scope, depth + 1);
      if (!acc) return acc;
    }
    return acc;
  }

  for (const op of ['==', '!=', '<=', '>=', '<', '>'] as const) {
    const parts = splitTopLevel(s, op);
    if (parts.length === 2) {
      // Ne pas confondre `=>` avec `>=` ou `>`
      if ((op === '>' || op === '>=') && s.includes('=>')) continue;
      const a = evalScalarExpr(parts[0], scope, depth + 1);
      const b = evalScalarExpr(parts[1], scope, depth + 1);
      if (op === '==') return a === b || (a == null && b == null);
      if (op === '!=') return !(a === b || (a == null && b == null));
      if (op === '<=') return Number(a) <= Number(b);
      if (op === '>=') return Number(a) >= Number(b);
      if (op === '<') return Number(a) < Number(b);
      if (op === '>') return Number(a) > Number(b);
    }
  }

  // Opérateurs ` contains ` et ` in `
  const containsParts = splitTopLevel(s, ' contains ');
  if (containsParts.length === 2) {
    const a = evalScalarExpr(containsParts[0], scope, depth + 1);
    const b = evalScalarExpr(containsParts[1], scope, depth + 1);
    if (Array.isArray(a)) return a.includes(b);
    return String(a ?? '').toLowerCase().includes(String(b ?? '').toLowerCase());
  }
  const inParts = splitTopLevel(s, ' in ');
  if (inParts.length === 2) {
    const a = evalScalarExpr(inParts[0], scope, depth + 1);
    const b = evalScalarExpr(inParts[1], scope, depth + 1);
    if (Array.isArray(b)) return b.includes(a);
    return String(b ?? '').includes(String(a ?? ''));
  }

  // Addition / subtraction / multiplication / division (supports both `a + b` and space-free `a+b`)
  const addSub = splitBinaryArith(s, ['+', '-']);
  if (addSub) {
    const lhs = evalScalarExpr(addSub.lhs, scope, depth + 1);
    const rhs = evalScalarExpr(addSub.rhs, scope, depth + 1);
    if (addSub.op === '+') {
      return typeof lhs === 'string' || typeof rhs === 'string'
        ? String(lhs ?? '') + String(rhs ?? '')
        : Number(lhs) + Number(rhs);
    }
    return Number(lhs) - Number(rhs);
  }
  const mulDiv = splitBinaryArith(s, ['*', '/']);
  if (mulDiv) {
    const lhs = Number(evalScalarExpr(mulDiv.lhs, scope, depth + 1));
    const rhs = Number(evalScalarExpr(mulDiv.rhs, scope, depth + 1));
    return mulDiv.op === '*' ? lhs * rhs : rhs === 0 ? 0 : lhs / rhs;
  }

  // Négation unaire `!expr`
  if (s.startsWith('!') && !s.startsWith('!=')) {
    return !evalScalarExpr(s.slice(1), scope, depth + 1);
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

  // Tableau littéral `[a, b, c]`
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ',').map((el) => evalExprInternal(el, scope, depth + 1));
  }

  // Objet littéral `{ k: expr, ... }`
  if (s.startsWith('{') && s.endsWith('}')) {
    const inner = s.slice(1, -1).trim();
    const out: Record<string, unknown> = {};
    if (!inner) return out;
    for (const pair of splitTopLevel(inner, ',')) {
      const idx = pair.indexOf(':');
      if (idx < 0) continue;
      const k = pair.slice(0, idx).trim().replace(/^['"]|['"]$/g, '');
      if (FORBIDDEN_PROP.has(k)) continue;
      out[k] = evalExprInternal(pair.slice(idx + 1), scope, depth + 1);
    }
    return out;
  }

  // Appel de fonction pure `fn(arg1, arg2)`
  const fnMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\(([\s\S]*)\)$/.exec(s);
  if (fnMatch) {
    const fnName = fnMatch[1];
    const argList = fnMatch[2].trim() ? splitTopLevel(fnMatch[2], ',') : [];
    const args = argList.map((a) => evalExprInternal(a, scope, depth + 1));
    return callPureBuiltin(fnName, args);
  }

  // Chemin pointé `steps.collect.free.montant`
  if (/^[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)*$/.test(s)) {
    const segs = s.split('.');
    let cur: unknown = scope[segs[0]];
    for (let i = 1; i < segs.length; i++) {
      cur = safeGet(cur, segs[i]);
    }
    return cur;
  }

  throw new Error(`CycladeExpr: unsupported expression "${s.slice(0, 80)}"`);
}

function callPureBuiltin(name: string, args: unknown[]): unknown {
  const toArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const extractNums = (xs: unknown[], field?: string): number[] =>
    xs
      .map((x) => (field && x && typeof x === 'object' ? safeGet(x, field) : x))
      .map((v) => Number(v))
      .filter((n) => Number.isFinite(n));

  switch (name) {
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

function applyPipeStage(input: unknown, stageRaw: string, scope: ExprScope, depth: number): unknown {
  const m = /^([a-zA-Z_][a-zA-Z0-9_]*)\(([\s\S]*)\)$/.exec(stageRaw.trim());
  if (!m) throw new Error(`CycladeExpr: invalid pipeline stage "${stageRaw}"`);
  const op = m[1];
  const argSrc = m[2].trim();
  const arr = Array.isArray(input) ? input : input == null ? [] : [input];

  if (op === 'filter') {
    const lam = parseLambda(argSrc);
    if (!lam) throw new Error(`CycladeExpr: filter() expects a lambda (x => ...)`);
    return arr.filter((el) => Boolean(evalExprInternal(lam.body, { ...scope, [lam.param]: el }, depth + 1)));
  }
  if (op === 'map') {
    const lam = parseLambda(argSrc);
    if (!lam) throw new Error(`CycladeExpr: map() expects a lambda (x => ...)`);
    return arr.map((el) => evalExprInternal(lam.body, { ...scope, [lam.param]: el }, depth + 1));
  }
  if (op === 'sortBy') {
    const lam = parseLambda(argSrc);
    if (!lam) throw new Error(`CycladeExpr: sortBy() expects a lambda (x => ...)`);
    return [...arr].sort((a, b) => {
      const va = evalExprInternal(lam.body, { ...scope, [lam.param]: a }, depth + 1);
      const vb = evalExprInternal(lam.body, { ...scope, [lam.param]: b }, depth + 1);
      if (typeof va === 'number' && typeof vb === 'number') return va - vb;
      return String(va ?? '').localeCompare(String(vb ?? ''));
    });
  }
  if (op === 'take') {
    const n = Math.max(0, Number(evalScalarExpr(argSrc, scope, depth + 1)) || 0);
    return arr.slice(0, n);
  }
  if (op === 'first') {
    return arr[0] ?? null;
  }
  if (op === 'flatten') {
    return arr.flat(1);
  }
  if (op === 'unique') {
    const field = argSrc ? String(evalScalarExpr(argSrc, scope, depth + 1)) : '';
    const seen = new Set<string>();
    const out: unknown[] = [];
    for (const el of arr) {
      const k = JSON.stringify(field && el && typeof el === 'object' ? safeGet(el, field) : el);
      if (!seen.has(k)) { seen.add(k); out.push(el); }
    }
    return out;
  }
  if (op === 'count' || op === 'sum' || op === 'min' || op === 'max') {
    const extra = argSrc ? [evalScalarExpr(argSrc, scope, depth + 1)] : [];
    return callPureBuiltin(op, [arr, ...extra]);
  }
  throw new Error(`CycladeExpr: unknown pipeline operator "${op}"`);
}

function evalExprInternal(expr: string, scope: ExprScope, depth: number): unknown {
  const stages = splitTopLevel(expr, '|');
  let val = evalScalarExpr(stages[0], scope, depth + 1);
  for (let i = 1; i < stages.length; i++) {
    val = applyPipeStage(val, stages[i], scope, depth + 1);
  }
  return val;
}

/** Évalue une expression pure `CycladeExpr` sur un contexte donné (0 `eval`, 0 I/O). */
export function evaluateCycladeExpr(expr: string, scope: ExprScope): unknown {
  return evalExprInternal(expr.trim(), scope, 0);
}

/** Interpole les expressions `{{expr}}` dans une chaîne ou préserve le type si toute la chaîne est `{{expr}}`. */
export function interpolateCycladeExpr(template: unknown, scope: ExprScope): unknown {
  if (typeof template !== 'string') return template;
  const trimmed = template.trim();
  if (trimmed.length > 4 && trimmed.startsWith('{{') && trimmed.endsWith('}}')) {
    const inner = trimmed.slice(2, -2);
    if (!inner.includes('{{') && !inner.includes('}}')) {
      return evaluateCycladeExpr(inner, scope);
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
    const v = evaluateCycladeExpr(inner, scope);
    out += v === null || v === undefined ? '' : String(v);
    idx = end + 2;
  }
  return out;
}

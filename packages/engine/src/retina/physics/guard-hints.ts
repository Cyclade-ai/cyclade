import { createHash } from 'node:crypto';
import { normalizePunctuation, sanitizePerceptualText } from '../physics-types';
import type { DocFullState } from './doc-helpers';
import type { RawNodeInfo } from './raw-types';

const HIDDEN_GUARD_REASONS = new Set([
  'clip_hidden',
  'collapsed_box',
  'offscreen_pos',
  'low_opacity',
  'micro_font',
  'text_indent_offscreen',
  'transform_hidden',
  'filter_hidden',
  'mask_hidden',
  'content_visibility_hidden',
]);

function readRawDomSubtreeText(
  d: DocFullState,
  rootNi: number,
  maxNodes: number,
  onImgAlt?: (alt: string | undefined) => void,
): string {
  const { nodeType, nodeValue, strAt, tagOf, parseAttrs, orderedChildrenByParent } = d;
  const parts: string[] = [];
  const stack: number[] = [rootNi];
  let steps = 0;
  while (stack.length > 0 && steps < maxNodes) {
    const cur = stack.pop()!;
    steps++;
    if (nodeType[cur] === 3) {
      const tv = strAt(nodeValue[cur]).replace(/\s+/g, ' ').trim();
      if (tv) parts.push(tv);
      continue;
    }
    const ct = tagOf(cur);
    if (ct === 'SCRIPT' || ct === 'STYLE' || ct === 'NOSCRIPT' || ct === 'TEMPLATE') continue;
    if (onImgAlt && ct === 'IMG') {
      onImgAlt(parseAttrs(cur).alt);
      continue;
    }
    const ord = orderedChildrenByParent[cur];
    if (ord) {
      for (let oi = ord.length - 1; oi >= 0; oi--) stack.push(ord[oi]);
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Collects strictly internal accessible names for Commit Gate escalation & TOCTOU verification
 * BEFORE any Anti-IPI prose stripping (`isAriaProseAbuse`/`isTinyImgAltAbuse`) or glyph wipes.
 * NEVER exposed into `atom.texte`, `world.labelOf()`, `Cyclade-1D`, model tokens, or error text.
 */
export function collectElementGuardHints(
  d: DocFullState,
  ni: number,
  tag: string,
  inputType: string,
  attrs: Record<string, string>,
  selfHideReason: string | null,
): string[] | undefined {
  const { childrenByParent, tagOf, parseAttrs, perceptualHideReason } = d;
  let hints: string[] | undefined;
  const seen = new Set<string>();
  const push = (raw: string | undefined) => {
    if (!raw || (hints && hints.length >= 4)) return;
    const cleaned = sanitizePerceptualText(raw).clean.replace(/\s+/g, ' ').trim().slice(0, 256);
    if (!cleaned) return;
    const k = cleaned.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    (hints ??= []).push(cleaned);
  };

  push(attrs['aria-label']);
  if (tag === 'INPUT' && inputType === 'image') push(attrs.alt);
  else if (tag === 'IMG') push(attrs.alt);

  if (selfHideReason === 'text_indent_offscreen' || selfHideReason === 'micro_font') {
    push(readRawDomSubtreeText(d, ni, 16));
  }

  const q: Array<[number, number, boolean]> = [[ni, 0, tag === 'SVG']];
  let visited = 0;
  const srOnlyParts: string[] = [];
  while (q.length > 0 && visited < 32) {
    const [cur, depth, inSvg] = q.shift()!;
    visited++;
    if (depth >= 5) continue;
    for (const k of childrenByParent[cur] ?? []) {
      const kt = tagOf(k);
      if (kt === 'SCRIPT' || kt === 'STYLE' || kt === 'NOSCRIPT' || kt === 'TEMPLATE') continue;
      const nextInSvg = inSvg || kt === 'SVG';
      if (nextInSvg && kt === 'TITLE') {
        push(readRawDomSubtreeText(d, k, 16));
        continue;
      }
      if (kt === 'IMG') {
        const kAlt = parseAttrs(k).alt;
        if (kAlt) push(kAlt);
        continue;
      }
      if (!nextInSvg) {
        const hr = perceptualHideReason(k);
        if (hr && HIDDEN_GUARD_REASONS.has(hr)) {
          const hiddenTxt = readRawDomSubtreeText(d, k, 16);
          if (hiddenTxt) srOnlyParts.push(hiddenTxt);
          continue;
        }
      }
      if (depth + 1 < 5) q.push([k, depth + 1, nextInSvg]);
    }
  }
  if (srOnlyParts.length > 0) push(srOnlyParts.join(' '));
  push(attrs.title);
  return hints;
}

/**
 * C2 Commit Gate propagation: maps `<label for="btn-id">` and wrapping `<label><button>...</button></label>`
 * (including `display:none` / hidden button targets) so clicking a benign-looking label NEVER bypasses
 * the target button's Commit Gate or native POST / declared-write checks.
 */
export function buildLabelActionBinder(
  d: DocFullState,
  sensitiveButton: (ni: number) => number,
): ((r: RawNodeInfo) => void) | null {
  const { nodeName, nodeType, attrsArr, backendIds, childrenByParent, raws, tagOf, parentOf, parseAttrs, shadowScopeOf } = d;
  let hasAnyLabel = false;
  for (let ni = 0; ni < nodeName.length; ni++) {
    if (nodeType[ni] === 1 && tagOf(ni) === 'LABEL') {
      hasAnyLabel = true;
      break;
    }
  }
  if (!hasAnyLabel) return null;

  const firstElByScopeId = new Map<string, number>();
  const rawNiSet = new Set<number>();
  for (const r of raws) rawNiSet.add(r.ni);
  for (let ni = 0; ni < nodeName.length; ni++) {
    if (nodeType[ni] !== 1) continue;
    const attrs = attrsArr[ni];
    if (!Array.isArray(attrs) || !attrs.length) continue;
    const id = parseAttrs(ni).id;
    if (!id) continue;
    const sk = `${shadowScopeOf(ni)}:${id}`;
    if (!firstElByScopeId.has(sk)) firstElByScopeId.set(sk, ni);
  }

  const isActionLabelTarget = (ni: number): boolean => {
    const t = tagOf(ni);
    if (t === 'BUTTON') return true;
    if (t === 'INPUT') {
      const it = (parseAttrs(ni).type || '').toLowerCase();
      return it === 'submit' || it === 'button' || it === 'reset' || it === 'image';
    }
    return false;
  };
  const isHtmlLabelable = (ni: number): boolean => {
    const t = tagOf(ni);
    if (t === 'BUTTON' || t === 'METER' || t === 'OUTPUT' || t === 'PROGRESS' || t === 'SELECT' || t === 'TEXTAREA') return true;
    if (t === 'INPUT') return (parseAttrs(ni).type || '').toLowerCase() !== 'hidden';
    return false;
  };
  const findFirstLabelableDescendant = (rootNi: number): number | undefined => {
    const stack: number[] = [];
    const kids = childrenByParent[rootNi];
    if (kids) {
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
    let steps = 0;
    while (stack.length > 0 && steps < 24) {
      const cur = stack.pop()!;
      steps++;
      if (isHtmlLabelable(cur)) return cur;
      const ck = childrenByParent[cur];
      if (ck) {
        for (let i = ck.length - 1; i >= 0; i--) stack.push(ck[i]);
      }
    }
    return undefined;
  };
  const readHiddenControlHints = (ni: number): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (raw: string | undefined) => {
      if (!raw || out.length >= 4) return;
      const clean = sanitizePerceptualText(raw).clean.replace(/\s+/g, ' ').trim().slice(0, 256);
      if (!clean) return;
      const k = clean.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      out.push(clean);
    };
    const attrs = parseAttrs(ni);
    if (attrs['aria-labelledby']) {
      const scope = shadowScopeOf(ni);
      const refChunks: string[] = [];
      for (const id of new Set(attrs['aria-labelledby'].trim().split(/\s+/).filter(Boolean))) {
        const refNi = firstElByScopeId.get(`${scope}:${id}`);
        if (refNi !== undefined && refNi !== ni) {
          const rt = readRawDomSubtreeText(d, refNi, 24, add);
          if (rt) refChunks.push(rt);
        }
      }
      if (refChunks.length) add(refChunks.join(' '));
    }
    add(attrs['aria-label']);
    const t = tagOf(ni);
    if (t === 'INPUT') {
      const it = (attrs.type || '').toLowerCase();
      if (it === 'image') add(attrs.alt);
      else add(attrs.value);
    } else {
      const treeTxt = readRawDomSubtreeText(d, ni, 24, add);
      if (treeTxt) add(treeTxt);
    }
    add(attrs.title);
    return out;
  };
  const resolveLabelButtonNi = (labelNi: number): number | undefined => {
    const la = parseAttrs(labelNi);
    if (la.for !== undefined) {
      if (!la.for) return undefined;
      const target = firstElByScopeId.get(`${shadowScopeOf(labelNi)}:${la.for}`);
      return target !== undefined && isActionLabelTarget(target) ? target : undefined;
    }
    const desc = findFirstLabelableDescendant(labelNi);
    return desc !== undefined && isActionLabelTarget(desc) ? desc : undefined;
  };
  const bindTarget = (r: RawNodeInfo, targetNi: number): void => {
    const tSub = sensitiveButton(targetNi);
    if (tSub) r.sensitiveSubmission = (r.sensitiveSubmission ?? 0) | tSub;
    const tBid = backendIds[targetNi];
    if (typeof tBid === 'number' && tBid > 0) r.labelTargetBackendId = tBid;
    if (!rawNiSet.has(targetNi)) {
      const targetHints = readHiddenControlHints(targetNi);
      if (targetHints.length) {
        const merged = [...(r.guardNameHints ?? [])];
        for (const h of targetHints) {
          if (merged.length >= 4) break;
          if (!merged.some((e) => e.toLowerCase() === h.toLowerCase())) merged.push(h);
        }
        if (merged.length) r.guardNameHints = merged;
      }
    }
  };

  return (r: RawNodeInfo) => {
    if (r.tag === 'LABEL') {
      const targetNi = resolveLabelButtonNi(r.ni);
      if (targetNi !== undefined) bindTarget(r, targetNi);
      return;
    }
    if (
      !r.isSubmitButton &&
      r.tag !== 'BUTTON' &&
      r.tag !== 'INPUT' &&
      r.tag !== 'SELECT' &&
      r.tag !== 'TEXTAREA' &&
      r.tag !== 'A'
    ) {
      let up = parentOf(r.ni);
      for (let hop = 0; hop < 6 && up >= 0; hop++, up = parentOf(up)) {
        const ut = tagOf(up);
        if (ut === 'BUTTON' || ut === 'INPUT' || ut === 'SELECT' || ut === 'TEXTAREA' || ut === 'A') break;
        if (ut === 'LABEL') {
          const targetNi = resolveLabelButtonNi(up);
          if (targetNi !== undefined) bindTarget(r, targetNi);
          break;
        }
      }
    }
  };
}

/**
 * Resolves `aria-labelledby` (even pointing to `.sr-only` / offscreen / hidden DOM nodes) strictly
 * into internal `r.guardNameHints` for clickable controls (zero leakage into 1D).
 */
export function resolveLabelledByGuardHints(d: DocFullState): void {
  const { nodeType, raws, parseAttrs, shadowScopeOf } = d;
  const isClickableGuardTarget = (r: RawNodeInfo) =>
    Boolean(r.labelledByAttr && (r.isClickable || r.tag === 'BUTTON' || r.tag === 'A' || r.roleAttr === 'button' || r.roleAttr === 'link'));
  if (!raws.some(isClickableGuardTarget)) return;

  const scopeIdToNi = new Map<string, number>();
  for (let ni = 0; ni < nodeType.length; ni++) {
    if (nodeType[ni] !== 1) continue;
    const id = parseAttrs(ni).id?.trim();
    if (!id) continue;
    const key = `${shadowScopeOf(ni)}:${id}`;
    if (!scopeIdToNi.has(key)) scopeIdToNi.set(key, ni);
  }
  for (const r of raws) {
    if (!isClickableGuardTarget(r)) continue;
    const ids = [...new Set(r.labelledByAttr!.split(/\s+/).filter(Boolean))].slice(0, 6);
    const chunks: string[] = [];
    for (const id of ids) {
      const targetNi = scopeIdToNi.get(`${r.shadowScope}:${id}`);
      if (targetNi === undefined || targetNi === r.ni) continue;
      const txt = readRawDomSubtreeText(d, targetNi, 24).slice(0, 256);
      if (txt) chunks.push(txt);
    }
    const joined = sanitizePerceptualText(chunks.join(' ')).clean.replace(/\s+/g, ' ').trim().slice(0, 256);
    if (joined) {
      const existing = r.guardNameHints ?? [];
      if (!existing.some((h) => h.toLowerCase() === joined.toLowerCase())) {
        r.guardNameHints = [joined, ...existing].slice(0, 4);
      }
    }
  }
}

function readVisibleSubtreeTextForHash(d: DocFullState, rootNi: number, maxNodes: number): string {
  const { nodeType, nodeValue, strAt, tagOf, styleAt, orderedChildrenByParent } = d;
  const parts: string[] = [];
  const stack: number[] = [rootNi];
  let steps = 0;
  while (stack.length > 0 && steps < maxNodes) {
    const cur = stack.pop()!;
    steps++;
    if (nodeType[cur] === 3) {
      const tv = strAt(nodeValue[cur]).replace(/\s+/g, ' ').trim();
      if (tv) parts.push(tv);
      continue;
    }
    const ct = tagOf(cur);
    if (
      ct === 'SCRIPT' ||
      ct === 'STYLE' ||
      ct === 'NOSCRIPT' ||
      ct === 'TEMPLATE' ||
      ct === 'INPUT' ||
      ct === 'TEXTAREA' ||
      ct === 'SELECT'
    ) {
      continue;
    }
    if (cur !== rootNi) {
      const disp = styleAt(cur, 0);
      const vis = styleAt(cur, 1);
      if (disp === 'none' || vis === 'hidden' || vis === 'collapse') continue;
    }
    const ord = orderedChildrenByParent[cur];
    if (ord) {
      for (let oi = ord.length - 1; oi >= 0; oi--) stack.push(ord[oi]);
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function foldHandleTextForHash(raw: string): string {
  return normalizePunctuation(
    sanitizePerceptualText(raw).clean.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim(),
  );
}

/** Captures raw `aria-label`, `href` (with exact SHA-256 for >2048 chars), clipped text SHA-256, and effective `formaction` / `<form action>` on controls for live stale-handle verification. */
export function populateHandleIdentityAttrs(d: DocFullState): void {
  const { nodeType, raws, tagOf, parentOf, parseAttrs, shadowScopeOf } = d;
  let formByScopeId: Map<string, number> | null = null;
  const resolveFormById = (scope: number, id: string): number => {
    if (!formByScopeId) {
      formByScopeId = new Map();
      for (let ni = 0; ni < nodeType.length; ni++) {
        if (nodeType[ni] !== 1 || tagOf(ni) !== 'FORM') continue;
        const fid = parseAttrs(ni).id?.trim();
        if (!fid) continue;
        const k = `${shadowScopeOf(ni)}:${fid}`;
        if (!formByScopeId.has(k)) formByScopeId.set(k, ni);
      }
    }
    return formByScopeId.get(`${scope}:${id}`) ?? -1;
  };
  for (const r of raws) {
    const attrs = parseAttrs(r.ni);
    const al = (attrs['aria-label'] || '').replace(/\s+/g, ' ').trim();
    if (al) r.ariaLabelAttr = al.slice(0, 256);
    if (r.tag === 'A' && attrs.href !== undefined) {
      const fullHref = attrs.href.trim();
      r.rawHrefAttr = fullHref.slice(0, 2048);
      if (fullHref.length > 2048) {
        r.rawHrefHash = createHash('sha256').update(fullHref).digest('hex');
      }
    }
    if (r.isClipped && r.tag !== 'INPUT' && r.tag !== 'SELECT' && r.tag !== 'TEXTAREA') {
      const fullVis = readVisibleSubtreeTextForHash(d, r.ni, 48).slice(0, 2048);
      if (fullVis) {
        const folded = foldHandleTextForHash(fullVis);
        if (folded) {
          r.rawTextHash = createHash('sha256').update(folded).digest('hex');
        }
      }
    }
    if (r.isSubmitButton || r.tag === 'BUTTON' || (r.tag === 'INPUT' && (r.inputType === 'submit' || r.inputType === 'image'))) {
      if (attrs.formaction !== undefined) {
        r.formActionAttr = attrs.formaction.trim();
      } else {
        let formNi = attrs.form ? resolveFormById(r.shadowScope, attrs.form.trim()) : -1;
        if (formNi < 0) {
          for (let p = parentOf(r.ni), hop = 0; p >= 0 && hop < 24; p = parentOf(p), hop++) {
            if (tagOf(p) === 'FORM') {
              formNi = p;
              break;
            }
          }
        }
        if (formNi >= 0) {
          r.formActionAttr = (parseAttrs(formNi).action || '').trim();
        }
      }
    }
  }
}

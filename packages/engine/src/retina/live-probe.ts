/**
 * Lightweight zero-mutation live DOM probe and foveal crop priority sets.
 *
 * Lives in Retina (Layer 1) so `retina/capture.ts` never imports from `brain/`
 * (breaking the `retina → brain` layer inversion while preserving 100% bit-exact
 * `[160..191]` live features and W3C `[24..31]` edge signals).
 */

import { CONSTRAINTS } from '../shared/validation-constraints';
import type { ChampPhysique } from './physics-types';

export interface LiveDomElementProbeLite {
  idxKey: number;
  rect: [number, number, number, number];
  /** Same-origin iframe nesting depth (`0`/absent = top document, `1..3` = nested same-origin iframe). */
  frameDepth?: number;
  tag: string;
  inputType: string;
  domName: string;
  ariaLabel: string;
  liveValue: string;
  placeholder: string;
  formIdx: number;
  formAttr?: string;
  f32: number[];
  /** The native indeterminate property is absent from DOMSnapshot. Outside the model tensor. */
  indeterminate?: boolean;
  isSubmit: boolean;
  isInvalid: boolean;
  /** Native constraint code, independent of the model tensor. Never copy validationMessage. */
  constraint?: string;
  isDomDisabled: boolean;
  isVisuallyDisabled: boolean;
  isIconOnly: boolean;
  /** `true` si le texte du contrôle est optiquement invisible (`font-size < 6px`, `color`/`-webkit-text-fill-color` transparent, `opacity < 0.25`, contraste `< 1.8`). */
  isTextHidden?: boolean;
}

export interface LiveDomPageProbeLite {
  url: string;
  elements: LiveDomElementProbeLite[];
  /** Pairs of `idxKey` for W3C `<label for>` / `aria-labelledby`. */
  labelPairs: Array<[number, number]>;
  /** Pairs of `idxKey` for W3C `aria-errormessage` / invalid `aria-describedby`. */
  errorPairs: Array<[number, number]>;
}

/** Fast (< 4 ms) zero-mutation browser expression matching `ml/data-factory/src/live-physics.ts` features `[160..191]`. */
export const LIVE_DOM_PROBE_LITE_EXPR = `(() => {
  const clamp01 = (v) => (Number.isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : 0);
  // This palette is local to the current synchronous observation.
  const palette = new Map();
  // Computed values can retain a CSS Color 4 space. Convert uncommon
  // values with the browser's own sRGB conversion, off the document.
  let colorContext;
  const resolvedColor = (s) => {
    if (s.length > 128 || palette.size >= 256 || !/^(?:oklch|oklab|lch|lab|color)\\(/i.test(s)) return null;
    try {
      if (colorContext === undefined)
        colorContext = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
      if (!colorContext) return null;
      const ctx = colorContext;
      ctx.fillStyle = '#000000';
      ctx.fillStyle = s;
      const first = ctx.fillStyle;
      ctx.fillStyle = '#ffffff';
      ctx.fillStyle = s;
      if (ctx.fillStyle !== first) return null;
      ctx.globalCompositeOperation = 'copy';
      ctx.fillRect(0, 0, 1, 1);
      const pixel = ctx.getImageData(0, 0, 1, 1).data;
      return [pixel[0], pixel[1], pixel[2], pixel[3] / 255];
    } catch { colorContext = null; return null; }
  };
  const parseRgb = (s) => {
    if (!s || typeof s !== 'string') return null;
    const cached = palette.get(s);
    if (cached) return cached;
    const m = s.match(/rgba?\\(\\s*(\\d+(?:\\.\\d+)?)[,\\s]+(\\d+(?:\\.\\d+)?)[,\\s]+(\\d+(?:\\.\\d+)?)(?:[,\\s/]+(\\d+(?:\\.\\d+)?))?/i);
    const rgba = m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1] : resolvedColor(s);
    if (rgba && palette.size < 256 && s.length <= 128) palette.set(s, rgba);
    return rgba;
  };
  const relLum = (rgb) => {
    const lin = (c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  };
  const contrastRatio = (fg, bg) => {
    if (!fg || !bg) return 7;
    const l1 = relLum(fg), l2 = relLum(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const redScore = (rgb) => {
    if (!rgb || rgb[3] < 0.15) return 0;
    const diff = rgb[0] - Math.max(rgb[1], rgb[2]);
    return rgb[0] >= 150 && diff >= 45 ? clamp01((diff - 45) / 140) : 0;
  };
  const greenScore = (rgb) => {
    if (!rgb || rgb[3] < 0.15) return 0;
    const diff = rgb[1] - Math.max(rgb[0], rgb[2]);
    return rgb[1] >= 120 && diff >= 30 ? clamp01((diff - 30) / 120) : 0;
  };
  const sx = window.scrollX || 0, sy = window.scrollY || 0;
  const viewOf = (el) => (el && el.ownerDocument && el.ownerDocument.defaultView) || window;
  const rectOf = (el, ox, oy) => {
    try {
      const r = el.getBoundingClientRect();
      if (!r || r.width < 2 || r.height < 2) return null;
      return [Math.round(ox + r.left), Math.round(oy + r.top), Math.round(r.width), Math.round(r.height)];
    } catch { return null; }
  };
  const forms = Array.from(document.forms || []);
  const registerForm = (f) => {
    if (!f) return -1;
    let idx = forms.indexOf(f);
    if (idx < 0) { idx = forms.length; forms.push(f); }
    return idx;
  };
  const resolveFormOf = (el) => {
    const doc = (el && el.ownerDocument) || document;
    const fAttr = el.getAttribute && el.getAttribute('form');
    if (fAttr) {
      const rn = el.getRootNode ? el.getRootNode() : doc;
      const byRoot = rn && typeof rn.getElementById === 'function' ? rn.getElementById(fAttr) : null;
      const byDoc = byRoot || (doc.getElementById ? doc.getElementById(fAttr) : null);
      if (byDoc && byDoc.tagName === 'FORM') return byDoc;
    }
    return el.form || (el.closest ? el.closest('form') : null);
  };
  const formIndexOf = (el) => registerForm(resolveFormOf(el));
  const effectiveBg = (el) => {
    let cur = el;
    const v = viewOf(el);
    for (let d = 0; d < 8 && cur && cur.nodeType === 1; d++) {
      const bg = parseRgb(v.getComputedStyle(cur).backgroundColor);
      if (bg && bg[3] >= 0.4) return bg;
      cur = cur.parentElement;
    }
    return [255, 255, 255, 1];
  };
  const effectiveOpacity = (el) => {
    let op = 1, cur = el;
    const v = viewOf(el);
    for (let d = 0; d < 6 && cur && cur.nodeType === 1; d++) {
      const o = parseFloat(v.getComputedStyle(cur).opacity);
      if (Number.isFinite(o)) op *= o;
      cur = cur.parentElement;
    }
    return clamp01(op);
  };
  const elements = [];
  const elToKey = new WeakMap();
  const seen = new Set();
  const visitedDocs = [document];
  const isInteresting = (el, cs) => {
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'META' || tag === 'LINK' || tag === 'HEAD' || tag === 'HTML') return false;
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })) return false;
    const closedDet = el.closest && el.closest('details:not([open])');
    if (closedDet && !(el.closest && el.closest('summary'))) return false;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A' || tag === 'LABEL' || tag === 'SUMMARY' || tag === 'OPTION' || tag === 'TH' || tag === 'DT' || tag === 'DD') return true;
    if (tag === 'TD' && el.parentElement && el.parentElement.tagName === 'TR' && el.parentElement.children.length === 2 && el.parentElement.children[0].tagName === 'TH') return true;
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (role && /^(button|link|textbox|searchbox|combobox|listbox|checkbox|radio|switch|tab|slider|spinbutton|alert|status|dialog|alertdialog|menuitem|option|progressbar)$/.test(role)) return true;
    if (el.isContentEditable || el.hasAttribute('aria-invalid') || el.hasAttribute('aria-expanded') || el.hasAttribute('aria-checked') || el.hasAttribute('aria-selected')) return true;
    if (cs.cursor === 'pointer' && el.children.length <= 4) return true;
    if (el.childNodes.length > 3) return false;
    if (redScore(parseRgb(cs.color)) <= 0.35 &&
        !/error|invalid|alert|warn|status|kpi|total|price|tax|impot/i.test(String(el.className || '') + ' ' + String(el.id || ''))) return false;
    const txt = (el.innerText || el.textContent || '').trim();
    return txt.length >= 2 && txt.length <= 180;
  };
  const walkRoot = (root, ox, oy, depth) => {
    if (!root) return;
    const all = root.querySelectorAll('*');
    for (let i = 0; i < all.length && elements.length < 1500; i++) {
      const el = all[i];
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.shadowRoot) {
        visitedDocs.push(el.shadowRoot);
        walkRoot(el.shadowRoot, ox, oy, depth);
      }
      if (el.tagName === 'IFRAME' && depth < 3) {
        try {
          const idoc = el.contentDocument;
          if (idoc && idoc.body) {
            const ir = el.getBoundingClientRect();
            const ics = viewOf(el).getComputedStyle(el);
            if (ir && ir.width >= 6 && ir.height >= 6 && ics.display !== 'none' && ics.visibility !== 'hidden') {
              const oxChild = ox + ir.left + (parseFloat(ics.borderLeftWidth) || 0) + (parseFloat(ics.paddingLeft) || 0);
              const oyChild = oy + ir.top + (parseFloat(ics.borderTopWidth) || 0) + (parseFloat(ics.paddingTop) || 0);
              visitedDocs.push(idoc);
              walkRoot(idoc, oxChild, oyChild, depth + 1);
            }
          }
        } catch {}
      }
      const v = viewOf(el);
      const doc = el.ownerDocument || document;
      let cs;
      try { cs = v.getComputedStyle(el); } catch { continue; }
      if (!isInteresting(el, cs)) continue;
      const rect = rectOf(el, ox, oy);
      if (!rect) continue;
      const idxKey = elements.length;
      elToKey.set(el, idxKey);
      const tag = el.tagName;
      let proxyInput = null;
      if (tag === 'LABEL') {
        let cand = el.querySelector && el.querySelector('input[type="radio"], input[type="checkbox"]');
        if (!cand && el.htmlFor) {
          const rn = el.getRootNode ? el.getRootNode() : doc;
          const byId = (rn && typeof rn.getElementById === 'function' ? rn.getElementById(el.htmlFor) : null) || (doc.getElementById ? doc.getElementById(el.htmlFor) : null);
          if (byId && byId.tagName === 'INPUT' && (byId.type === 'radio' || byId.type === 'checkbox')) cand = byId;
        }
        if (cand) {
          try {
            const pcs = viewOf(cand).getComputedStyle(cand);
            const pr = cand.getBoundingClientRect();
            if (parseFloat(pcs.opacity || '1') <= 0.08 || pr.width <= 2 || pr.height <= 2 || pr.left < -200 || pcs.appearance === 'none') proxyInput = cand;
          } catch {}
        }
      }
      const inputType = tag === 'INPUT' ? String(el.type || 'text').toLowerCase() : (proxyInput ? String(proxyInput.type || 'checkbox').toLowerCase() : '');
      const isPwd = inputType === 'password';
      const isBtnInput = tag === 'INPUT' && (inputType === 'submit' || inputType === 'button' || inputType === 'reset' || inputType === 'image');
      const isCtrl = (tag === 'INPUT' && !isBtnInput) || tag === 'TEXTAREA' || tag === 'SELECT';
      const roleAttrEarly = String(el.getAttribute('role') || '').toLowerCase();
      let rawVal = '';
      // The label property resolves both explicit option labels and the
      // browser's fallback text. An empty caption must not expose the form value.
      if (tag === 'SELECT') rawVal = String(el.selectedOptions?.[0]?.label ?? '').trim();
      else if (tag === 'INPUT' && (inputType === 'checkbox' || inputType === 'radio')) rawVal = el.checked ? 'true' : 'false';
      else if (proxyInput) rawVal = proxyInput.checked ? 'true' : 'false';
      else if (isCtrl) rawVal = String(el.value || '');
      else if (roleAttrEarly === 'slider' || roleAttrEarly === 'spinbutton') rawVal = String(el.getAttribute('aria-valuetext') || el.getAttribute('aria-valuenow') || '');
      else if (el.isContentEditable) rawVal = String(el.innerText || '').trim();
      const liveValue = isPwd ? (rawVal ? '•••' : '') : rawVal.slice(0, 180);
      const placeholder = String(el.getAttribute('placeholder') || '').slice(0, 80);
      const hasVal = isCtrl ? (inputType === 'checkbox' || inputType === 'radio' ? (el.checked ? 1 : 0) : (rawVal.trim().length > 0 ? 1 : 0)) : (proxyInput ? (proxyInput.checked ? 1 : 0) : (el.isContentEditable && rawVal.length > 0 ? 1 : 0));
      const valLenNorm = clamp01(Math.log1p(rawVal.trim().length) / 6);
      const valDiffPh = hasVal && (!placeholder || rawVal.trim() !== placeholder.trim()) ? 1 : 0;
      const isDirty = isCtrl && inputType !== 'checkbox' && inputType !== 'radio' ? (String(el.value || '') !== String(el.defaultValue || '') ? 1 : 0) : (tag === 'INPUT' && (inputType === 'checkbox' || inputType === 'radio') ? (el.checked !== el.defaultChecked ? 1 : 0) : 0);
      const isFocused = doc.activeElement === el ? 1 : 0;
      const isRequired = (el.required || el.getAttribute('aria-required') === 'true') ? 1 : 0;
      const isReadOnly = (el.readOnly || el.getAttribute('aria-readonly') === 'true') ? 1 : 0;
      const isCE = el.isContentEditable ? 1 : 0;
      const hasValidity = Boolean(el.validity && typeof el.validity.valid === 'boolean');
      const vValid = hasValidity ? (el.validity.valid ? 1 : 0) : 0;
      const vMissing = hasValidity && el.validity.valueMissing ? 1 : 0;
      const vType = hasValidity && el.validity.typeMismatch ? 1 : 0;
      const vPattern = hasValidity && (el.validity.patternMismatch || el.validity.rangeOverflow || el.validity.rangeUnderflow || el.validity.tooShort || el.validity.tooLong || el.validity.customError) ? 1 : 0;
      const hasValMsg = Boolean(el.validationMessage && String(el.validationMessage).trim().length > 0) ? 1 : 0;
      const ariaInv = el.getAttribute('aria-invalid') === 'true' ? 1 : 0;
      const isDomDisabled = (Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true' || Boolean(el.closest && el.closest('fieldset[disabled]'))) ? 1 : 0;
      const effOp = effectiveOpacity(el);
      const peNone = cs.pointerEvents === 'none' ? 1 : 0;
      const curNotAllowed = cs.cursor === 'not-allowed' ? 1 : 0;
      const fgRgb = parseRgb(cs.color);
      const tfcStr = cs.webkitTextFillColor || '';
      const effFgRgb = tfcStr ? parseRgb(tfcStr) : fgRgb;
      const bgRgb = effectiveBg(el);
      const rawCr = effFgRgb ? contrastRatio(effFgRgb, bgRgb) : 0;
      const crNorm = clamp01(Math.min(rawCr, 21) / 21);
      const fsRaw = parseFloat(cs.fontSize);
      const fsPx = Number.isFinite(fsRaw) ? fsRaw : 14;
      const hasBgImgCss = Boolean(cs.backgroundImage && cs.backgroundImage !== 'none');
      const isTextHidden = (!isPwd && !!cs.webkitTextSecurity && cs.webkitTextSecurity !== 'none') ||
        (fsPx < 6) || (effOp < 0.25) || !effFgRgb || (effFgRgb[3] < 0.25) || (!hasBgImgCss && rawCr < 1.8);
      const bdrTop = parseRgb(cs.borderTopColor), bdrBot = parseRgb(cs.borderBottomColor);
      const bdrW = parseFloat(cs.borderTopWidth || '0') + parseFloat(cs.borderBottomWidth || '0');
      const bdrRed = bdrW > 0.4 ? Math.max(redScore(bdrTop), redScore(bdrBot)) : 0;
      const bdrGreen = bdrW > 0.4 ? Math.max(greenScore(bdrTop), greenScore(bdrBot)) : 0;
      const ownBg = parseRgb(cs.backgroundColor);
      const bgRed = redScore(ownBg), bgGreen = greenScore(ownBg), txtRed = redScore(fgRgb);
      const roleAttr = String(el.getAttribute('role') || '').toLowerCase();
      const isControlOrBtn = tag === 'BUTTON' || isCtrl || /^(button|tab|menuitem|checkbox|radio|switch|combobox|listbox|slider|spinbutton)$/.test(roleAttr);
      const isInputLike = isCtrl || /^(textbox|searchbox|combobox|listbox|spinbutton)$/.test(roleAttr) || el.isContentEditable;
      const isInteractive = isControlOrBtn || tag === 'A' || roleAttr === 'link' || cs.cursor === 'pointer';
      const visText = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      const hasSvgOrIcon = Boolean(el.querySelector && el.querySelector('svg, i[class*="icon" i], span[class*="icon" i]'));
      const hasSmallImg = Boolean(el.querySelector && Array.from(el.querySelectorAll('img')).some((im) => {
        const ir = im.getBoundingClientRect();
        return ir.width >= 10 && ir.height >= 10 && ir.width <= 64 && ir.height <= 64;
      }));
      const aspect = rect[2] / Math.max(1, rect[3]);
      const isIconOnly = (isInteractive && effOp > 0.08 && visText.length === 0 && rect[2] >= 12 && rect[3] >= 12 && rect[2] <= 96 && rect[3] <= 96 && aspect >= 0.35 && aspect <= 3.0 && (hasSvgOrIcon || hasSmallImg)) ? 1 : 0;
      const clsStr = typeof el.className === 'string' ? el.className : '';
      const hasDisabledClass = /(?:^|\\s)(?:disabled|is-disabled|btn-disabled|mui-disabled|ant-btn-disabled)(?=\\s|$)/i.test(clsStr);
      const isVisDisabled = (!isDomDisabled && isControlOrBtn && effOp > 0.05 && (peNone === 1 || curNotAllowed === 1 || hasDisabledClass || (effOp < (tag === 'BUTTON' && (isIconOnly || (!visText && cs.backgroundImage.includes('url('))) ? 0.39 : 0.55) && cs.cursor !== 'pointer' && !isInputLike))) ? 1 : 0;
      const hasSpinner = (el.getAttribute('aria-busy') === 'true' || Boolean(el.querySelector && el.querySelector('[role="progressbar"], [aria-busy="true"], [class*="spinner" i], [class*="loading" i]'))) ? 1 : 0;
      const isCheckedLive = (Boolean(el.checked) || Boolean(proxyInput && proxyInput.checked) || el.getAttribute('aria-checked') === 'true') ? 1 : 0;
      const isExpandedLive = (el.getAttribute('aria-expanded') === 'true' || (tag === 'DETAILS' && el.open)) ? 1 : 0;
      const isSelectedLive = (el.getAttribute('aria-selected') === 'true' || (el.getAttribute('aria-current') && el.getAttribute('aria-current') !== 'false')) ? 1 : 0;
      const inActiveModal = Boolean(el.closest && el.closest('[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]')) ? 1 : 0;
      const isTextOrNumField = isInputLike && inputType !== 'checkbox' && inputType !== 'radio' && tag !== 'SELECT';
      const userInvalid = typeof el.matches === 'function' && el.matches(':user-invalid');
      const constraint = isCtrl && hasValidity && !vValid && el.willValidate &&
        (userInvalid || ariaInv || (!vMissing && (hasVal || isDirty || el.validity.badInput)))
        ? ${JSON.stringify(CONSTRAINTS)}.find(k => el.validity[k])
        : undefined;
      const isInvalid = Boolean(isInputLike && (ariaInv || userInvalid || (hasValidity && !el.validity.valid && ((isTextOrNumField && !el.validity.valueMissing && rawVal.trim().length > 0) || (isDirty === 1 && !el.validity.valueMissing))) || /(?:^|\\s)(?:is-invalid|has-error|field-error|input-error)(?=\\s|$)/i.test(clsStr) || (isTextOrNumField && bdrRed > 0.72 && (hasVal === 1 || isDirty === 1))));
      const fIdx = formIndexOf(el);
      const formAttr = String(el.getAttribute('form') || '').slice(0, 64);
      const isSubmit = Boolean((tag === 'BUTTON' && (String(el.type || '').toLowerCase() === 'submit' || (!el.getAttribute('type') && (fIdx >= 0 || Boolean(formAttr))))) || (tag === 'INPUT' && inputType === 'submit'));
      elements.push({
        idxKey, rect, ...(depth > 0 ? { frameDepth: depth } : {}), tag, inputType,
        domName: String(el.getAttribute('name') || '').slice(0, 64),
        ariaLabel: String(el.getAttribute('aria-label') || el.getAttribute('title') || '').slice(0, 100),
        liveValue: isTextHidden ? '' : liveValue, placeholder: isTextHidden ? '' : placeholder, formIdx: fIdx, ...(formAttr ? { formAttr } : {}),
        f32: [hasVal, valLenNorm, valDiffPh, isDirty, isFocused, isRequired, isReadOnly, isCE, hasValidity ? 1 : 0, vValid, vMissing, vType, vPattern, hasValMsg, ariaInv, isDomDisabled, isVisDisabled, effOp, peNone, curNotAllowed, crNorm, bdrRed, bdrGreen, bgRed, bgGreen, txtRed, isIconOnly, hasSpinner, isCheckedLive, isExpandedLive, isSelectedLive, inActiveModal],
        isSubmit, isInvalid, isDomDisabled: isDomDisabled === 1, isVisuallyDisabled: isVisDisabled === 1, isIconOnly: isIconOnly === 1,
        ...(constraint ? { constraint } : {}),
        ...((el.indeterminate === true || proxyInput?.indeterminate === true) ? { indeterminate: true } : {}),
        ...(isTextHidden ? { isTextHidden: true } : {}),
      });
    }
  };
  walkRoot(document, sx, sy, 0);
  const labelPairs = [], errorPairs = [];
  const pushPair = (arr, sEl, dEl, max) => {
    if (!sEl || !dEl || sEl === dEl || arr.length >= max) return;
    const sk = elToKey.get(sEl), dk = elToKey.get(dEl);
    if (sk !== undefined && dk !== undefined && sk !== dk) arr.push([sk, dk]);
  };
  for (const vdoc of visitedDocs) {
    try {
      for (const lbl of vdoc.querySelectorAll('label')) {
        const f = lbl.getAttribute('for');
        const ctrl = f ? vdoc.getElementById(f) : lbl.querySelector('input:not([type="hidden"]), select, textarea');
        if (ctrl) pushPair(labelPairs, lbl, ctrl, 120);
      }
      for (const ctrl of vdoc.querySelectorAll('input, select, textarea, [role="textbox"], [role="combobox"], [role="checkbox"], [role="radio"]')) {
        const lby = ctrl.getAttribute('aria-labelledby');
        if (lby) for (const id of lby.trim().split(/\\s+/)) pushPair(labelPairs, vdoc.getElementById(id), ctrl, 120);
        const errId = ctrl.getAttribute('aria-errormessage');
        if (errId) for (const id of errId.trim().split(/\\s+/)) pushPair(errorPairs, vdoc.getElementById(id), ctrl, 60);
        const isInv = ctrl.getAttribute('aria-invalid') === 'true' || (ctrl.validity && !ctrl.validity.valid && ctrl.value !== '');
        const descId = ctrl.getAttribute('aria-describedby');
        if (descId && isInv) for (const id of descId.trim().split(/\\s+/)) pushPair(errorPairs, vdoc.getElementById(id), ctrl, 60);
      }
    } catch {}
  }
  return { url: String(location.href || ''), elements, labelPairs, errorPairs };
})()`;

function rectIoULite(a: [number, number, number, number], b: [number, number, number, number]): number {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const iw = Math.max(0, x2 - x1);
  const ih = Math.max(0, y2 - y1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union > 0 ? inter / union : 0;
}

/** Construit les 4 ensembles prioritaires `RepFoveal-32` depuis `liveProbe` pour ne jamais rater icônes/erreurs/désactivés. */
export function buildCropPrioritySetsFromProbe(
  champ: ChampPhysique,
  liveProbe: LiveDomPageProbeLite | null | undefined,
): {
  iconOnlySet: Set<number>;
  invalidSet: Set<number>;
  visDisabledSet: Set<number>;
  submitSet: Set<number>;
} {
  const iconOnlySet = new Set<number>();
  const invalidSet = new Set<number>();
  const visDisabledSet = new Set<number>();
  const submitSet = new Set<number>();
  const n = champ.atomes.length;
  // Amorcer depuis les propriétés physiques déjà extraites dans `ChampPhysique` (fonctionne même sans `liveProbe`)
  for (let i = 0; i < n; i++) {
    const a = champ.atomes[i];
    if (!a || a.occluded) continue;
    const isInter = Boolean(a.isClickable || a.isNativeButton || a.isNativeLink || a.roleAttr === 'button');
    const w = a.vpRect[2];
    const h = a.vpRect[3];
    const aspect = w / Math.max(1, h);
    if (isInter && !a.texte.trim() && w >= 12 && h >= 12 && w <= 96 && h <= 96 && aspect >= 0.35 && aspect <= 3.0) {
      iconOnlySet.add(i);
    }
    if (a.invalid) invalidSet.add(i);
    if (a.disabled || (isInter && a.optique.opacity > 0.05 && a.optique.opacity < 0.55)) visDisabledSet.add(i);
    if (a.isSubmitButton || a.inputType === 'submit') submitSet.add(i);
  }
  if (!liveProbe || liveProbe.elements.length === 0) {
    return { iconOnlySet, invalidSet, visDisabledSet, submitSet };
  }
  for (const el of liveProbe.elements) {
    if (!el.isIconOnly && !el.isInvalid && !el.isVisuallyDisabled && !el.isSubmit) continue;
    const elDepth = el.frameDepth ?? 0;
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < n; i++) {
      const a = champ.atomes[i];
      if (a.frameOrigin === 'cross-origin' || (a.frameDepth ?? 0) !== elDepth) continue;
      const iou = rectIoULite(a.docRect, el.rect);
      if (iou < 0.25) continue;
      const sc = iou + (a.tag.toUpperCase() === el.tag.toUpperCase() ? 0.3 : 0);
      if (sc > bestScore) {
        bestScore = sc;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      if (el.isIconOnly) iconOnlySet.add(bestIdx);
      if (el.isInvalid) invalidSet.add(bestIdx);
      if (el.isVisuallyDisabled) visDisabledSet.add(bestIdx);
      if (el.isSubmit) submitSet.add(bestIdx);
    }
  }
  return { iconOnlySet, invalidSet, visDisabledSet, submitSet };
}

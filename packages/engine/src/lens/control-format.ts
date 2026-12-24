import { redactSensitivePath } from '@cyclade/cdp-core';
import { unverifiedIconName } from './unverified-names';
import { isOneTimeCode } from '../labels';
import { isInformationalRegion } from '../brain/control-changes';
import {
  availableEnabler,
  isControlValueOpticallyVisible,
  type AntiBotSignal,
  type CycladeNode,
  type CycladeWorld,
} from '../brain/world';
import { sanitizePerceptualText } from '../retina/physics';
import {
  controlGroups,
  menuTriggers,
  paintedChevrons,
  paintedCrosses,
  paintedHeadings,
  pickerLabelBids,
  rowChecks,
  sensitiveEnter,
  sensitiveSubmissions,
  toolbarGlyphs,
  type ControlGroup,
} from '../retina/control-identity';
import { declaredWriteNames } from '../retina/form-action';
import { evaluateEffectiveCommitGuard, isLikelyCommitLabel, suggestedEnablers } from '../commit-gate';
import { defaultSubmitter, needsActionReview, needsResourceReview } from '../commit-gate/action-reviews';
import { needsDialogReview } from '../hands/dialog-review';
import { redactSecretsInString } from '../security/redact';

export interface Project1DOptions {
  /** Budget maximal de caractères pour le rendu 1D (défaut `12_000`). */
  maxChars?: number;
  /** Internal char reserve subtracted after `[1200, 28000]` clamping (e.g. for monotonic MCP handle width). */
  reserveChars?: number;
  /** Prefer this visible subject in a crowded view. Does not move keyboard focus or scroll. */
  focus?: string;
  /** Inclure aussi les nœuds hors viewport (défaut `false` : fidèle au viewport humain). */
  includeOffscreen?: boolean;
  /** Inclure les URLs cibles sur les liens principaux (défaut `false`). */
  includeUrls?: boolean;
  /** Valeurs secrètes souillées (`sensitive: true` / `{{secret:*}}`) à masquer systématiquement en `•••`. */
  taintedValues?: ReadonlySet<string>;
  /** Identifiants DOM `backendId` de champs sensibles à masquer même si `inputType` passe en `'text'`. */
  taintedBackendIds?: ReadonlySet<number>;
}

export interface Cyclade1DView {
  text: string;
  scene12: string;
  sceneConf: number;
  visibleNodes: number;
  totalNodes: number;
  interactiveCount: number;
  blockingOverlay: boolean;
  scrollPctStart: number;
  scrollPctEnd: number;
  screensBelow: number;
  screensAbove: number;
  tokenEstimate: number;
  /** Deterministic WAF / anti-bot challenge telemetry (never mutates `scene12`). */
  antiBot?: AntiBotSignal;
  /** Main-frame HTTP status observed for this page, if available. */
  httpStatus?: number;
  /** True when a consent-or-pay wall (accept or subscribe, no reject option) is detected. */
  consentWall?: boolean;
}

export type NumberHints = Map<string, { token: string; hint: string }>;

export interface SplicedProse {
  text: string;
  code?: boolean;
  /** Split before inserting inline action tokens so no excerpt can split a handle. */
  words?: string[];
}

export interface NodeRenderOptions {
  includeUrls?: boolean;
  compact?: boolean;
  inlineLabel?: string;
  context?: ReadonlyMap<number, string>;
  numberHints?: NumberHints;
  suppressDelta?: boolean;
  headerDeltaIds?: ReadonlySet<number>;
  taintedValues?: ReadonlySet<string>;
  taintedBackendIds?: ReadonlySet<number>;
}

export function commitMarker(flags?: number, reason?: string): string {
  if (reason === 'COMMIT_GATE(HOST_ACTION)') return '⚡COMMIT:HOST';
  if (reason === 'COMMIT_GATE(DIALOG_ACTION)') return '⚡COMMIT:DIALOG';
  const methods = flags && declaredWriteNames(flags);
  return methods ? `⚡COMMIT:${methods}` : '⚡COMMIT';
}

/** Scrubs all tainted secret values (raw & URI-encoded, incl. RFC 3986 strict & case-insensitive `%xx` hex) anywhere in rendered text/JSON output. */
export function redactTaintedText(text: string, taintedValues?: ReadonlySet<string>): string {
  if (!text || !taintedValues || taintedValues.size === 0) return text;
  return redactSecretsInString(text, taintedValues, { minLength: 4 });
}

export function cleanInline(s: string, maxLen = 800, secrets?: ReadonlySet<string>): string {
  const t = sanitizePerceptualText(redactTaintedText(String(s || ''), secrets))
    .clean.replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length <= maxLen) return t;
  const end = Math.max(0, maxLen - 1);
  const cut = end && /[\uD800-\uDBFF]/.test(t[end - 1]) ? end - 1 : end;
  return t.slice(0, cut).trimEnd() + '…';
}

const SAFE_NAV_QUERY_KEYS = new Set([
  'path', 'page', 'p', 'pg', 'q', 'query', 's', 'search', 'st', 'searchterm',
  'tab', 'view', 'sort', 'sort_by', 'order', 'category', 'cat', 'filter',
  'lang', 'hl', 'locale', 'id', 'journal', 'since', 'type', 'mode',
]);
const SENSITIVE_QUERY_KEY_RE =
  /(?:token|secret|pass|pwd|auth|key|sig|jwt|sess|sid|cred|cookie|code|nonce|state|email|mail|phone|ssn|card|iban|bearer|oauth)/i;

/** Assainit l'URL affichée en en-tête 1D : origine + chemin nettoyé ≤ 120 car., zéro query/fragment stéganographique. */
export function sanitizeDisplayUrl(rawUrl: string): string {
  const cleaned = sanitizePerceptualText(String(rawUrl || ''))
    .clean.replace(/[\x00-\x1f\x7f\r\n]+/g, '')
    .trim();
  if (!cleaned) return 'about:blank';
  try {
    const u = new URL(cleaned);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return `${u.protocol}//(redacted)`;
    }
    const base = `${u.origin}${redactSensitivePath(u.pathname || '/')}`.replace(/[\s]+/g, '');
    const safeParams: string[] = [];
    for (const [k, v] of u.searchParams.entries()) {
      const kl = k.toLowerCase();
      if (!SAFE_NAV_QUERY_KEYS.has(kl) || SENSITIVE_QUERY_KEY_RE.test(kl)) continue;
      const vc = v.trim();
      if (!vc || vc.length > 64 || /[\s"'<>`]/.test(vc) || /REDACTED/i.test(vc)) continue;
      if (/^[A-Za-z0-9+/_-]{32,}={0,2}$/.test(vc) && !vc.includes('/')) continue;
      safeParams.push(`${k}=${vc}`);
      if (safeParams.length >= 4) break;
    }
    const qs = safeParams.length > 0 ? `?${safeParams.join('&')}` : '';
    const rawHash = u.hash && u.hash.length > 1 ? u.hash.slice(1) : '';
    const safeHash =
      rawHash &&
      rawHash.length <= 40 &&
      /^[A-Za-z0-9/.,_:=+-]+$/.test(rawHash) &&
      !SENSITIVE_QUERY_KEY_RE.test(rawHash) &&
      !rawHash.includes('REDACTED')
        ? `#${rawHash}`
        : '';
    const full = `${base}${qs}${safeHash}`;
    return full.length <= 160 ? full : full.slice(0, 159) + '…';
  } catch {
    return cleanInline(cleaned, 120);
  }
}

export function normCmp(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s•·|()[\]]+/g, ' ')
    .trim();
}

function charBeforeCodePoint(s: string, pos: number): string {
  if (pos <= 0) return '';
  const lo = s.charCodeAt(pos - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && pos >= 2) {
    const hi = s.charCodeAt(pos - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return s.slice(pos - 2, pos);
  }
  return s[pos - 1];
}

function charAtCodePoint(s: string, pos: number): string {
  if (pos >= s.length) return '';
  const cp = s.codePointAt(pos);
  return cp !== undefined ? String.fromCodePoint(cp) : '';
}

/**
 * Checks whether `fullNorm.slice(0, visibleNormLen)` covers `labelNorm` on true Unicode code-point word
 * boundaries in the full untruncated `fullNorm` (including supplementary-plane letters), preventing both
 * substring hits (`"unpaid"` / `"𐐀paid"` vs `"paid"`) and false boundaries created mid-word by truncation
 * (`"PaidLater"` cut to `"Paid…"`).
 */
function coversLabelTextInPrefix(fullNorm: string, visibleNormLen: number, labelNorm: string): boolean {
  if (!fullNorm || !labelNorm || visibleNormLen < labelNorm.length) return false;
  const maxStart = Math.min(visibleNormLen, fullNorm.length) - labelNorm.length;
  let from = 0;
  while (from <= maxStart) {
    const idx = fullNorm.indexOf(labelNorm, from);
    if (idx < 0 || idx > maxStart) return false;
    const beforeChar = charBeforeCodePoint(fullNorm, idx);
    const afterChar = charAtCodePoint(fullNorm, idx + labelNorm.length);
    const beforeOk = !beforeChar || !/[\p{L}\p{N}]/u.test(beforeChar);
    const afterOk = !afterChar || !/[\p{L}\p{N}]/u.test(afterChar);
    if (beforeOk && afterOk) return true;
    from = idx + 1;
  }
  return false;
}

/**
 * Conservative rendered-label length limit matching `formatInteractiveToken` compact budgets
 * (`96` for `link`, `80` for all other interactive controls).
 */
export function renderedLabelMaxLen(nd: CycladeNode): number {
  return controlKindTag(nd) === 'link' ? 96 : 80;
}

/**
 * Checks whether the actually-rendered prefix of `rawFullLabel` (under `maxLen`, matching `cleanInline`)
 * covers `labelNorm` on true word boundaries in the untruncated cleaned text.
 */
export function coversRenderedLabelText(rawFullLabel: string, maxLen: number, labelNorm: string): boolean {
  if (!rawFullLabel || !labelNorm || maxLen <= 0) return false;
  const fullClean = cleanInline(rawFullLabel, Math.max(maxLen, rawFullLabel.length + 1));
  if (!fullClean) return false;
  const fullNorm = normCmp(fullClean);
  if (!fullNorm) return false;
  let visibleNormLen = fullNorm.length;
  if (fullClean.length > maxLen) {
    let cut = Math.max(1, maxLen - 1);
    if (cut < fullClean.length) {
      const prevCode = fullClean.charCodeAt(cut - 1);
      if (prevCode >= 0xd800 && prevCode <= 0xdbff) cut = Math.max(0, cut - 1);
    }
    const prefixNorm = normCmp(fullClean.slice(0, cut).trimEnd());
    if (!prefixNorm || !fullNorm.startsWith(prefixNorm)) return false;
    visibleNormLen = prefixNorm.length;
  }
  return coversLabelTextInPrefix(fullNorm, visibleNormLen, labelNorm);
}

export function quoteShort(s: string, maxLen = 96): string {
  return JSON.stringify(cleanInline(s, maxLen));
}

export function isDisclosureOrToggleButton(a: CycladeNode['atom']): boolean {
  return (
    a.tag === 'SUMMARY' ||
    (a.tag === 'BUTTON' && a.ariaPressed != null && (!a.roleAttr || a.roleAttr === 'button'))
  );
}

// A submitter can look like a file picker, checkbox or dropdown to the
// model. Keep the native action unless the page exposes a different control.
export function isPlainSubmitter(a: CycladeNode['atom']): boolean {
  return Boolean(
    a.isSubmitButton &&
      a.isNativeButton &&
      !a.isEditable &&
      (!a.roleAttr || a.roleAttr === 'button') &&
      (!a.hasPopup || a.hasPopup === 'false') &&
      !pickerLabelBids.has(a) &&
      !menuTriggers.has(a),
  );
}

export function isPlainNativeLink(a: CycladeNode['atom']): boolean {
  const ra = (a.roleAttr || '').toLowerCase();
  return (
    a.isNativeLink &&
    Boolean(a.href) &&
    (!ra || ra === 'link') &&
    (!a.hasPopup || a.hasPopup === 'false') &&
    !a.isDropdown &&
    a.checked === null
  );
}

export function isFormControl(nd: CycladeNode): boolean {
  const a = nd.atom;
  if (rowChecks.has(a)) return true;
  if (isDisclosureOrToggleButton(a) || isPlainSubmitter(a)) return false;
  const ra = (a.roleAttr || '').toLowerCase();
  return Boolean(
    a.isNativeInput ||
      a.isNativeSelect ||
      a.isNativeCheckRadio ||
      a.isEditable ||
      a.tag === 'TEXTAREA' ||
      pickerLabelBids.has(a) ||
      ra === 'combobox' ||
      ra === 'listbox' ||
      ra === 'textbox' ||
      ra === 'searchbox' ||
      ra === 'checkbox' ||
      ra === 'radio' ||
      ra === 'switch' ||
      ra === 'slider' ||
      ra === 'spinbutton' ||
      (nd.interactive &&
        !isPlainNativeLink(a) &&
        (nd.role40 === 'SELECT_DROPDOWN' ||
          nd.role40 === 'COMBOBOX_ASYNC' ||
          nd.role40 === 'CHECKBOX_SWITCH' ||
          nd.role40 === 'RADIO_OPTION' ||
          nd.role40 === 'RANGE_SLIDER' ||
          nd.role40 === 'STEPPER_CONTROL' ||
          nd.role40 === 'FILE_UPLOAD')),
  );
}

export function hasMeaningfulVisibleText(rawTxt: string): boolean {
  const txt = rawTxt.trim();
  return txt.length > 0 && !/^[\uE000-\uF8FF\uFE00-\uFE0F\u200B-\u200D\uFFF0-\uFFFF]+$/.test(txt);
}

export function isPureIconNode(nd: CycladeNode): boolean {
  const a = nd.atom;
  // An audited checkbox or radio may have only a painted square or ring.
  // It is an independent action even when the adjacent cell contains a link.
  if (a.isNativeCheckRadio) return false;
  const noText = !hasMeaningfulVisibleText(a.texte);
  return (
    a.tag === 'SVG' ||
    a.tag === 'IMG' ||
    a.tag === 'I' ||
    a.tag === 'SL-ICON' ||
    (noText && (nd.role40 === 'ICON_BUTTON' || Boolean(nd.iconConcept || nd.iconShapeMatch)))
  );
}

export function controlKindTag(nd: CycladeNode): string {
  const a = nd.atom;
  if (rowChecks.has(a)) return 'checkbox';
  if (toolbarGlyphs.has(a)) return 'icon';
  if (isDisclosureOrToggleButton(a)) return 'btn';
  if (isPlainSubmitter(a)) return isPureIconNode(nd) ? 'icon' : 'btn';
  const it = (a.inputType || '').toLowerCase();
  const ra = (a.roleAttr || '').toLowerCase();
  if (a.tag === 'SELECT') return 'select';
  // A listbox item and a tab can look identical. Preserve the explicit
  // affordance in the view without changing predictions or authorizations.
  if (ra === 'option' && !a.isNativeInput && !a.isEditable) return 'option';
  const plainLink = isPlainNativeLink(a);
  if (ra === 'combobox' || pickerLabelBids.has(a) || (nd.role40 === 'COMBOBOX_ASYNC' && !plainLink)) return 'combobox';
  if (it === 'checkbox' || ra === 'checkbox' || ra === 'switch') return 'checkbox';
  if (it === 'radio' || ra === 'radio') return 'radio';
  if (ra === 'spinbutton') return 'input';
  const isTextualNativeInput =
    a.isNativeInput &&
    it !== 'checkbox' &&
    it !== 'radio' &&
    it !== 'range' &&
    it !== 'file' &&
    it !== 'submit' &&
    it !== 'button' &&
    it !== 'image' &&
    it !== 'reset';
  if (it === 'range' || ra === 'slider' || (!isTextualNativeInput && !plainLink && nd.role40 === 'RANGE_SLIDER')) return 'slider';
  if (it === 'file' || (nd.role40 === 'FILE_UPLOAD' && !a.isNativeInput && !plainLink)) return 'file';
  if (it === 'search' || ra === 'searchbox' || (isFormControl(nd) && nd.role40 === 'SEARCH_INPUT')) return 'search';
  if (it === 'password' || (isFormControl(nd) && nd.role40 === 'PASSWORD_INPUT')) return 'password';
  if (it === 'date' || it === 'time' || it === 'datetime-local') return it;
  if (a.isEditable && !a.isNativeInput && a.tag !== 'TEXTAREA') return 'editor';
  if (a.tag === 'TEXTAREA') return 'textarea';
  if (isTextualNativeInput) return 'input';
  if (nd.role40 === 'SELECT_DROPDOWN' && !plainLink) return 'select';
  const canInferCheckRadio = (!a.isNativeButton && !a.isNativeLink) || a.checked !== null;
  if (nd.role40 === 'CHECKBOX_SWITCH' && canInferCheckRadio) return 'checkbox';
  if (nd.role40 === 'RADIO_OPTION' && canInferCheckRadio) return 'radio';
  // The − and + beside a number field are buttons, never a field to fill.
  if (a.tag === 'BUTTON' && !ra && nd.role40 === 'STEPPER_CONTROL') return hasMeaningfulVisibleText(a.texte) ? 'btn' : 'icon';
  if (isFormControl(nd)) return 'input';
  if (a.roleAttr === 'tab' || nd.role40 === 'TAB') return 'tab';
  if (!hasMeaningfulVisibleText(a.texte) && (nd.role40 === 'ICON_BUTTON' || nd.iconConcept || nd.iconShapeMatch)) return 'icon';
  // A CTA can look like a button while remaining a real navigation link.
  // Keep the native affordance without changing the model or the commit gate.
  if (a.isNativeLink && a.href && (!ra || ra === 'link') && !a.isEditable) return 'link';
  if (
    a.isNativeButton ||
    ra === 'button' ||
    ra === 'menuitem' ||
    ra === 'menuitemradio' ||
    ra === 'menuitemcheckbox' ||
    ra === 'treeitem' ||
    nd.role40 === 'PRIMARY_CTA' ||
    nd.role40 === 'COMMIT_CTA' ||
    nd.role40 === 'ACTION_BUTTON' ||
    nd.role40 === 'OBSTACLE_EXIT' ||
    nd.role40 === 'DISCLOSURE_TOGGLE'
  ) {
    return 'btn';
  }
  return 'link';
}

export function isMeaningfulDelta(nd: CycladeNode, world: CycladeWorld, suppressAllDelta: boolean): boolean {
  if (suppressAllDelta || !world.temporalMode || nd.delta8 === 'UNCHANGED' || nd.deltaConf < 0.50) return false;
  // Observed control changes are rendered once, ahead of the neural deltas in the header.
  if (
    world.controlChanges?.some((change) => change.nodeIdx === nd.idx) ||
    world.remountedControlChanges?.some((change) => change.nodeIdx === nd.idx)
  ) {
    return false;
  }
  if (nd.delta8 === 'ERROR_APPEARED' && (isInformationalRegion(nd) || (nd.validationChecked && !nd.guard.isInvalid))) {
    return false;
  }
  // Checked fields report a cleared error through controlChanges above.
  // A valid value alone cannot tell us whether the prior value was invalid.
  if (nd.delta8 === 'ERROR_CLEARED' && (nd.validationIssue || nd.validationChecked)) return false;
  // A checkbox can have a nonempty form value even while unchecked.
  // Reordering rows after a toggle must not turn it into a text edit.
  if (
    (nd.delta8 === 'FIELD_FILLED' || nd.delta8 === 'VALUE_REFORMATTED') &&
    (nd.atom.isNativeCheckRadio ||
      rowChecks.has(nd.atom) ||
      /^(?:checkbox|switch|radio|menuitemcheckbox|menuitemradio)$/.test(nd.atom.roleAttr || ''))
  ) {
    return false;
  }
  if (nd.delta8 === 'FIELD_FILLED') {
    const hasVal = Boolean(
      (nd.liveValue && nd.liveValue.trim()) ||
        (nd.atom.valeur && nd.atom.valeur.trim()) ||
        (nd.atom.isEditable && nd.atom.texte.trim()),
    );
    if (!hasVal) return false;
  }
  if (
    nd.delta8 === 'FIELD_FILLED' ||
    nd.delta8 === 'VALUE_REFORMATTED' ||
    nd.delta8 === 'STATE_UNLOCKED' ||
    nd.delta8 === 'STATE_LOCKED'
  ) {
    return isFormControl(nd) || nd.atom.isNativeButton;
  }
  return true;
}

/** Annotate repeated controls only when their visible groups differ. */
export function repeatedControlContext(
  ids: number[],
  world: CycladeWorld,
  opts: Project1DOptions,
): Map<number, string> {
  const headings = new Map<ControlGroup, CycladeNode | null>();
  const repeats = new Map<string, CycladeNode[]>();
  for (const id of ids) {
    const node = world.nodes[id];
    const a = node.atom;
    const group = controlGroups.get(a);
    if (!group || !a.inViewport || a.occluded || a.opticallyInvisible) continue;
    if (paintedHeadings.has(a) && group.legend === (a.tag === 'LEGEND')) {
      // Multiple visible headings in a single group are not a reliable label.
      headings.set(group, headings.has(group) ? null : node);
    } else if (node.interactive && a.tag !== 'LABEL') {
      const name = normCmp(world.labelOf(id));
      if (!name) continue;
      const list = repeats.get(name);
      if (list) list.push(node);
      else repeats.set(name, [node]);
    }
  }
  const context = new Map<number, string>();
  for (const list of repeats.values()) {
    if (list.length < 2) continue;
    const paths = list.map(({ atom }) => {
      const names: string[] = [];
      for (let group = controlGroups.get(atom); group && names.length < 3; group = group.parent) {
        const head = headings.get(group)?.atom;
        if (
          !head ||
          head.ariaLabelOnly ||
          head.zPlane !== atom.zPlane ||
          head.fixedRootId !== atom.fixedRootId ||
          head.inShadowDom !== atom.inShadowDom ||
          opts.taintedBackendIds?.has(head.backendId) ||
          head.texte.length > 48
        ) {
          continue;
        }
        const name = cleanInline(head.texte, 48, opts.taintedValues);
        if (name && !/[\[\]@|›•]/.test(name)) names.unshift(name);
      }
      return names.join(' › ');
    });
    if (new Set(paths.filter(Boolean)).size < 2) continue;
    paths.forEach((value, i) => {
      if (value) context.set(list[i].idx, value);
    });
  }
  return context;
}

// Retina caps these attributes at 24 characters. Never present a possibly
// truncated number, arbitrary attribute text or a non-finite value as a limit.
export function numericAttribute(value: string | undefined): string | undefined {
  return value &&
    value.length < 24 &&
    /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) &&
    Number.isFinite(Number(value))
    ? value
    : undefined;
}

export function formatInteractiveToken(
  nd: CycladeNode,
  world: CycladeWorld,
  opts: NodeRenderOptions = {},
): string {
  const a = nd.atom;
  const kind = controlKindTag(nd);
  // A plain number field can resemble a slider or a picker. Respect any
  // explicit competing role, popup or observed expansion.
  const inferred =
    (kind === 'slider' || (kind === 'combobox' && !a.numberList)) &&
    !pickerLabelBids.has(a) &&
    (!a.roleAttr || a.roleAttr === 'spinbutton') &&
    !a.isDropdown &&
    a.expanded == null &&
    (!a.hasPopup || a.hasPopup === 'false');
  const numeric =
    a.tag === 'INPUT' &&
    a.isNativeInput &&
    a.inputType === 'number' &&
    (kind === 'input' || (kind === 'combobox' && a.numberList) || inferred);
  const rawLbl =
    toolbarGlyphs.has(a) || (a.ariaLabelOnly && (a.hasBgImage || Boolean(a.imgSrc) || a.tag === 'IMG' || a.tag === 'VIDEO'))
      ? ''
      : (opts.inlineLabel ?? world.labelOf(nd.idx));
  const lbl = cleanInline(rawLbl, opts.compact ? 96 : 120, opts.taintedValues).replace(/\[@/g, '[ @');
  const flags: string[] = [];
  const context = opts.context?.get(nd.idx);
  if (context) flags.push(`in=${JSON.stringify(context)}`);
  if (menuTriggers.has(a)) flags.push('menu');

  if (a.frameOrigin === 'cross-origin') flags.push('oopif');
  else if (a.inShadowDom === 'closed') flags.push('closed-shadow');

  const isCheck = kind === 'checkbox' || kind === 'radio';
  const isDisabled = a.disabled || nd.guard.isDisabled;
  // The star communicates a declared constraint. Keep the model estimate in state12.
  const isRequired = a.required;
  const isInvalid = nd.guard.isInvalid;
  const isExpanded = a.expanded ?? nd.state12.expanded >= 0.60;
  const isCollapsed =
    !isExpanded &&
    !isFormControl(nd) &&
    !isCheck &&
    (a.expanded === false ||
      a.tag === 'SUMMARY' ||
      (nd.role40 === 'FILTER_GROUP' && (a.isNativeButton || a.roleAttr === 'button' || a.hasChevronCue || a.isToggle)) ||
      (nd.role40 === 'DISCLOSURE_TOGGLE' && (a.hasChevronCue || a.isToggle)));
  const isSelected =
    a.selected === true ||
    ((a.roleAttr === 'menuitemradio' || a.roleAttr === 'menuitemcheckbox') && a.checked === true) ||
    (kind !== 'option' &&
      (kind === 'tab' || nd.role40 === 'TAB' || nd.role40 === 'NAV_LINK' || nd.role40 === 'FILTER_OPTION') &&
      nd.state12.selected >= 0.72);

  if (a.indeterminate) {
    flags.push('mixed');
  } else if (isCheck) {
    const chk = a.checked === true || (a.checked !== false && nd.state12.checked >= 0.60);
    flags.push(chk ? 'checked' : 'unchecked');
  }
  if (isSelected && !isCheck && !a.indeterminate) flags.push('selected');
  if (isExpanded) flags.push('expanded');
  else if (isCollapsed) flags.push('collapsed');
  if (isDisabled) {
    const visUnl = suggestedEnablers(world, nd.idx).slice(0, 3);
    flags.push(visUnl.length ? `disabled ← ${visUnl.map((u) => `@${u}`).join(',')}` : 'disabled');
  }
  if (nd.state12.loading >= 0.65) flags.push('loading');

  const errIds = isInvalid ? (world.edges.errorsOf.get(nd.idx) ?? []) : [];
  const errTxt = errIds
    .map((ei) => {
      const en = world.nodes[ei]?.atom;
      if (!en || en.occluded || en.opticallyInvisible || (a.inViewport && !en.inViewport)) return '';
      return cleanInline(en.texte || '', 72, opts.taintedValues);
    })
    .find((t) => t.length > 0);
  if (errTxt) flags.push(`invalid:${JSON.stringify(errTxt)}`);
  else if (isInvalid) {
    flags.push(nd.validationIssue && nd.validationIssue !== 'ariaInvalid' ? `invalid:${nd.validationIssue}` : 'invalid');
  }

  const effGuard = evaluateEffectiveCommitGuard(world, nd);
  if (sensitiveEnter.has(a)) flags.push('Enter:' + commitMarker(sensitiveEnter.get(a)));
  else {
    const button = defaultSubmitter(world, nd);
    if (button && needsActionReview(button)) flags.push('Enter:⚡COMMIT:HOST');
    else if (button && needsDialogReview(world, button)) flags.push('Enter:⚡COMMIT:DIALOG');
    else if (button && needsResourceReview(button)) flags.push('Enter:⚡COMMIT');
  }
  if (effGuard.requiresConfirmation) {
    flags.push(
      effGuard.reason === 'UTILITY_HOST_REVIEW'
        ? '⚡COMMIT? utility · host approval required'
        : commitMarker(sensitiveSubmissions.get(a), effGuard.reason),
    );
  } else if (
    // Closing a consent prompt by agreeing is a decision, not a dismissal.
    /^(?:[×✕✖x]|close|dismiss|cancel|not now|maybe later|fermer|annuler|plus tard|cerrar|cancelar|schließen|abbrechen|chiudi|fechar|閉じる|关闭|關閉|닫기)[.!…]?$/iu.test(
      rawLbl.trim(),
    ) &&
    a.zPlane >= 1 &&
    !isFormControl(nd) &&
    !a.isNativeLink &&
    nd.iconConcept !== 'search' &&
    nd.iconConcept !== 'edit' &&
    ((nd.role40 === 'OBSTACLE_EXIT' && nd.roleConf >= 0.55) ||
      (nd.causal8 === 'DISMISS_OVERLAY' && nd.causalConf >= 0.60)) &&
    !isLikelyCommitLabel(rawLbl)
  ) {
    flags.push('✕DISMISS');
  } else if (nd.causal8 === 'OPEN_OVERLAY' && nd.causalConf >= 0.62 && !isFormControl(nd) && !isLikelyCommitLabel(rawLbl)) {
    flags.push('◫OPEN');
  }

  if (!opts.compact) {
    // Keep the model's edges available in the world. Only show predictions
    // that are compatible with the target's state in this observation.
    const en = (
      !effGuard.requiresConfirmation && availableEnabler(nd) ? (world.edges.enables.get(nd.idx) ?? []) : []
    )
      .filter((d) => {
        const target = world.nodes[d];
        return (
          d !== nd.idx &&
          target &&
          !target.atom.occluded &&
          !target.atom.opticallyInvisible &&
          (target.atom.disabled || target.guard.isDisabled)
        );
      })
      .slice(0, 2);
    if (en.length) flags.push(`→enables ${en.map((d) => `@${d}`).join(',')}`);
    const rev = (world.edges.reveals.get(nd.idx) ?? [])
      .filter((d) => {
        const target = world.nodes[d]?.atom;
        return d !== nd.idx && target && !target.occluded && !en.includes(d) && (target.opticallyInvisible || !target.inViewport);
      })
      .slice(0, 2);
    if (rev.length) flags.push(`→reveals ${rev.map((d) => `@${d}`).join(',')}`);
  }

  if (!opts.headerDeltaIds?.has(nd.idx) && isMeaningfulDelta(nd, world, Boolean(opts.suppressDelta))) {
    flags.push(`Δ ${nd.delta8}`);
  }

  let valPart = '';
  let valDuplicatesLbl = false;
  if (isFormControl(nd) && !isCheck && !a.isNativeCheckRadio) {
    const valueOpticallyAudited = !nd.valueOpticallyHidden && isControlValueOpticallyVisible(a);
    const rawVal =
      kind === 'slider' && !numeric && (a.ariaValuetext || a.ariaValuenow || nd.liveValue || a.valeur)
        ? a.ariaValuetext || a.ariaValuenow || nd.liveValue || a.valeur || ''
        : !valueOpticallyAudited
          ? ''
          : kind === 'editor' && !a.valeur
            ? a.texte.trim() !== lbl && a.texte.trim() !== (a.placeholder || '').trim()
              ? a.texte
              : ''
            : nd.liveValue || a.valeur || (pickerLabelBids.has(a) && !a.ariaLabelOnly ? a.texte : '');
    const isRichMulti = kind === 'textarea' || kind === 'editor';
    const maxValLen = isRichMulti ? 320 : a.isNativeSelect ? 200 : /^https?:\/\//i.test(rawVal.trim()) ? 180 : 96;
    const v = cleanInline(rawVal, maxValLen, opts.taintedValues);
    const isBtnInput = a.tag === 'INPUT' && /^(?:submit|button|reset|image)$/.test(a.inputType);
    if (v && !isBtnInput) {
      let isTainted =
        a.inputType === 'password' || isOneTimeCode(rawLbl, a.autocomplete) || Boolean(opts.taintedBackendIds?.has(a.backendId));
      if (!isTainted && opts.taintedValues && opts.taintedValues.size > 0) {
        const trimmedRaw = rawVal.trim();
        if (opts.taintedValues.has(trimmedRaw)) {
          isTainted = true;
        } else {
          for (const sec of opts.taintedValues) {
            if (sec.length >= 4 && trimmedRaw.includes(sec)) {
              isTainted = true;
              break;
            }
          }
        }
      }
      valPart = isTainted ? ' = "•••"' : ` = ${JSON.stringify(v)}`;
      if (isRichMulti && lbl && normCmp(lbl) === normCmp(rawVal)) {
        valDuplicatesLbl = true;
      }
    } else if (!v && !nd.valueOpticallyHidden && a.placeholder && cleanInline(a.placeholder, 48).toLowerCase() !== lbl.toLowerCase()) {
      valPart = ` ph=${JSON.stringify(cleanInline(a.placeholder, 40, opts.taintedValues))}`;
    }
    const min = numeric ? numericAttribute(a.minAttr) : a.minAttr;
    const max = numeric ? numericAttribute(a.maxAttr) : a.maxAttr;
    if (min !== undefined || max !== undefined) valPart += ` (${min ?? ''}..${max ?? ''})`;
  }

  let core: string;
  if (kind === 'icon') {
    // Keep an observed label distinct from a visual suggestion.
    const suggestion = toolbarGlyphs.has(a) ? paintedChevrons.get(a) : nd.iconConsistent ? nd.iconConcept : nd.iconShapeMatch;
    const iconName = lbl ? JSON.stringify(lbl) : suggestion ? '~' + suggestion : '?';
    if (!lbl && paintedCrosses.has(a)) flags.push('×');
    const hidden = lbl ? undefined : unverifiedIconName(nd);
    core = `@${nd.idx} icon:${iconName}${hidden ? ` unverified:${JSON.stringify(redactTaintedText(hidden, opts.taintedValues))}` : ''}`;
  } else if (kind === 'link') {
    const urlHint =
      opts.includeUrls && a.href && !a.href.startsWith('#') && !/^javascript:/i.test(a.href)
        ? ` -> ${cleanInline(a.href, 64, opts.taintedValues)}`
        : '';
    core = `@${nd.idx} ${lbl ? quoteShort(lbl, opts.compact ? 96 : 120) : 'link'}${urlHint}`;
  } else {
    const reqStar = isRequired && isFormControl(nd) ? '*' : '';
    const shownLbl = valDuplicatesLbl ? '' : lbl;
    core = `@${nd.idx} ${kind}${shownLbl ? ` ${quoteShort(shownLbl, opts.compact ? 80 : 96)}${reqStar}` : reqStar}${valPart}`;
  }

  const token = flags.length ? `[${core} | ${flags.join(' · ')}]` : `[${core}]`;
  if (numeric && opts.numberHints) {
    const hidden =
      isDisabled ||
      opts.taintedBackendIds?.has(a.backendId) ||
      isOneTimeCode(rawLbl, a.autocomplete) ||
      token.includes('•••');
    const step = a.stepAttr?.toLowerCase() === 'any' ? 'any' : numericAttribute(a.stepAttr);
    const suffix = step === 'any' || Number(step) > 0 ? ` step=${step}` : '';
    const hint = hidden ? '' : (flags.length ? ' · ' : ' | ') + 'type=number' + suffix + (a.numberList ? ' list' : '');
    // Keep the original kind for ranking and budgeting. Shortening it by a
    // single character during selection can displace an unrelated control.
    const displayed = inferred ? token.replace(`[@${nd.idx} ${kind}`, `[@${nd.idx} input`) : token;
    if (hint || inferred) opts.numberHints.set(token, { token: displayed, hint });
  }
  return token;
}

export function renderNodePiece(
  nd: CycladeNode,
  world: CycladeWorld,
  splicedProse: Map<number, SplicedProse>,
  opts: NodeRenderOptions = {},
): string {
  const a = nd.atom;
  if (nd.interactive) {
    return formatInteractiveToken(nd, world, opts);
  }
  const deltaTag =
    !opts.headerDeltaIds?.has(nd.idx) && isMeaningfulDelta(nd, world, Boolean(opts.suppressDelta))
      ? ` [Δ ${nd.delta8}]`
      : '';

  if (a.occluded || a.opticallyInvisible) return '';
  const code = splicedProse.get(nd.idx);
  if (code?.code) return '    ' + code.text;
  if (a.tag === 'IMG' || a.tag === 'VIDEO' || (nd.role40 === 'MEDIA_HERO_PHOTO' && Boolean(a.imgSrc) && !splicedProse.has(nd.idx))) {
    // Strict optical parity: never emit unrendered `<img>`, `<video>`, or CSS bg-image `aria-label` text into Cyclade-1D.
    if (a.tag === 'IMG' || a.tag === 'VIDEO' || a.ariaLabelOnly) return '';
    const rawAlt = sanitizePerceptualText(a.texte || '').clean.trim();
    const mediaTag = a.tag === 'VIDEO' ? 'video' : 'img';
    const mw = Math.min(a.docRect[2], a.vpRect[2] > 0 ? a.vpRect[2] : a.docRect[2]);
    const mh = Math.min(a.docRect[3], a.vpRect[3] > 0 ? a.vpRect[3] : a.docRect[3]);
    // Anti-IPI physique : une micro-image (`< 32×24 px`) ne peut jamais porter un paragraphe ou des sauts de ligne
    if (a.tag === 'IMG' && (mw < 32 || mh < 24) && (rawAlt.length > 48 || rawAlt.includes('\n'))) {
      return '';
    }
    if (rawAlt.includes('\n') && mw >= 140 && mh >= 48) {
      const altLines = rawAlt
        .split(/\r?\n/)
        .map((l) => cleanInline(l, 160, opts.taintedValues))
        .filter((l) => Boolean(l) && !/^(?:#{1,3}\s|\[@)/.test(l))
        .slice(0, 12);
      if (altLines.length >= 2) {
        return `[${mediaTag}:\n  ${altLines.join('\n  ')}]${deltaTag}`;
      }
    }
    const maxAltChars = mw < 64 || mh < 48 ? 64 : mw < 140 || mh < 64 ? 120 : 240;
    const alt = cleanInline(rawAlt, maxAltChars, opts.taintedValues).replace(/\[@/g, '[ @');
    if (alt.length >= 1 && !/^(?:logo|icon|avatar|banner|image|photo|thumbnail|spacer|bullet)$/i.test(alt)) {
      return `[${mediaTag}: ${alt}]${deltaTag}`;
    }
    return '';
  }

  if (a.ariaLabelOnly && (a.hasBgImage || Boolean(a.imgSrc) || a.tag === 'IMG' || a.tag === 'VIDEO')) return '';

  const txt =
    splicedProse.get(nd.idx)?.text ??
    cleanInline(a.texte, 800, opts.taintedValues).replace(/\[@/g, '[ @');
  if (!txt) return '';

  const isCodeToken =
    a.tag === 'CODE' ||
    a.tag === 'PRE' ||
    (txt.length <= 28 && /^[a-zA-Z_$@"'./[\]{}();:=<>+-]+$/.test(txt) && a.optique.redSalience < 0.35);
  const isRealAlert =
    !isCodeToken &&
    !isInformationalRegion(nd) &&
    (a.roleAttr === 'alert' ||
      (nd.role40 === 'ALERT_ERROR' &&
        nd.roleConf >= 0.58 &&
        // The first cell of a row can look like a message. It is one when it is written in red.
        !(a.tableCell && a.optique.redSalience < 0.25) &&
        !(txt.length > 220 && a.optique.redSalience < 0.25)));
  const dispTxt = a.optique.strikethrough && !splicedProse.has(nd.idx) ? `~~${txt}~~` : txt;
  if (isRealAlert) return `[!ALERT] ${dispTxt}${deltaTag}`;
  if (nd.role40 === 'HEADING_MAIN' || a.tag === 'H1') return `# ${dispTxt}${deltaTag}`;
  if (nd.role40 === 'HEADING_SECTION' || /^H[2-4]$/.test(a.tag)) return `## ${dispTxt}${deltaTag}`;
  if (a.frameOrigin === 'cross-origin') return `[oopif] ${dispTxt}${deltaTag}`;
  return `${dispTxt}${deltaTag}`;
}

export function isMeaningfulVisibleNode(nd: CycladeNode, world: CycladeWorld): boolean {
  const a = nd.atom;
  if (!a || a.occluded || a.opticallyInvisible || a.tag.startsWith('::')) return false;
  if (a.vpRect[2] < 2 || a.vpRect[3] < 2) return false;
  const txt = a.texte.trim();
  if (nd.interactive) {
    if (
      a.tag === 'IMG' &&
      !txt &&
      !nd.iconConcept &&
      !((a.href || a.isClickable) && (world.retina.champ.security?.pixelAuditedNodes ?? 0) > 0)
    ) {
      return false;
    }
    if (
      a.isNativeButton &&
      a.optique.ownBgAlpha < 0.05 &&
      !a.optique.hasBorder &&
      ((a.disabled && a.optique.fg[3] < 0.05) ||
        (nd.guard.isDisabledVisual && !nd.iconConcept && a.vpRect[2] <= 26))
    ) {
      return false;
    }
    if (a.isNativeLink && !a.isNativeButton && txt.length === 1 && /^[\s()[\]{},.;:·•|–—-]$/.test(txt)) return false;
    const lbl = world.labelOf(nd.idx);
    if (a.isNativeLink && !isFormControl(nd) && !lbl && !nd.iconConcept && !nd.iconShapeMatch) return false;
    return Boolean(isFormControl(nd) || lbl.length > 0 || nd.iconConcept || (a.vpRect[2] >= 14 && a.vpRect[3] >= 14));
  }
  if (!txt) return false;
  if (
    !a.preBlockId &&
    nd.role40 === 'NOISE' &&
    nd.roleConf >= 0.85 &&
    txt.length <= 2 &&
    !/[\p{L}\p{N}\-−+%$€£¥()]/u.test(txt) &&
    nd.delta8 === 'UNCHANGED'
  ) {
    return false;
  }
  return true;
}

/**
 * Post-`fitView` numeric hint patcher: preserves the exact budget invariant where changing
 * `slider -> input` before `fitView` could shift the char budget by 1 char and evict an unrelated control.
 */
export function applyNumberHints(
  text: string,
  numberHints: NumberHints,
  maxChars: number,
  taintedValues?: ReadonlySet<string>,
): string {
  let out = text;
  for (const [source, { token, hint }] of numberHints) {
    const at = out.indexOf(source);
    if (at < 0 || out.indexOf(source, at + 1) >= 0) continue;
    const remaining = maxChars - out.length + source.length - token.length;
    const shown = hint && hint.length <= remaining ? token.slice(0, -1) + hint + ']' : token;
    if (source !== shown) out = out.slice(0, at) + shown + out.slice(at + source.length);
  }
  if (numberHints.size && taintedValues?.size) out = redactTaintedText(out, taintedValues);
  return out;
}

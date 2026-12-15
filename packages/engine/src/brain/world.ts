/**
 * CYCLADE BRAIN — Couche 2 : Modèle du Monde Neural Pur (`CycladeWorld`).
 *
 * Expose DIRECTEMENT les 10 têtes natives de `Cyclade-1` sans aucune dégradation ni
 * traduction vers d'anciens schémas hérités. C'est l'unique source de vérité partagée
 * par `Cyclade-1D` (projection 2D→1D), `Hands` (actuation + Commit Gate), et `.webmcp`.
 */

import { sanitizePerceptualText, type AtomeVisuel, type PerceptualSecurityStats } from '../retina/physics';
import type { NativeWebMcpTool, RetinaFrame } from '../retina/capture';
import {
  CYCLADE1_CAUSAL8_NAMES,
  CYCLADE1_DELTA8_NAMES,
  CYCLADE1_REGION8_NAMES,
  CYCLADE1_ROLE40_NAMES,
  CYCLADE1_SCENE12_NAMES,
  buildCyclade1InputsFromGestalt,
  buildGuardEdgeIndex,
  evaluateCausalGuard,
  findBestAnchor128Match,
  findSimilarNodesByAnchor128,
  webTokenSimilarity,
  type Anchor128Match,
  type CausalGuardVerdict,
  type Cyclade1Causal8,
  type Cyclade1Delta8,
  type Cyclade1OnnxEngine,
  type Cyclade1Perception,
  type Cyclade1Region8,
  type Cyclade1Role40,
  type Cyclade1Scene12,
} from './cyclade1';

export interface CycladeNodeState12 {
  filled: number;
  dirty: number;
  valid: number;
  invalid: number;
  disabledDom: number;
  disabledVisual: number;
  selected: number;
  checked: number;
  expanded: number;
  focused: number;
  required: number;
  loading: number;
}

export interface CycladeNode {
  /** Handle stable `@idx` dans ce `CycladeWorld`. */
  idx: number;
  atom: AtomeVisuel;
  /** Tête 1 : rôle fin 40 classes Cyclade-1. */
  role40: Cyclade1Role40;
  roleConf: number;
  /** Tête 2 : région spatiale 2D 8 classes Cyclade-1. */
  region8: Cyclade1Region8;
  regionConf: number;
  /** Tête 3 : parent hiérarchique 2D prédit (`-1` = racine). */
  parent2d: number;
  /** Tête 4 : saillance d'ordre de lecture humain. */
  readingScore: number;
  /** Tête 5 : conséquence causale prédite en cas d'interaction. */
  causal8: Cyclade1Causal8;
  causalConf: number;
  /** Tête 6 : 12 états physiques/visuels live. */
  state12: CycladeNodeState12;
  /** Tête 7 : changement temporel `t-1 → t` (`CrossTimeMagno`). */
  delta8: Cyclade1Delta8;
  deltaConf: number;
  /** Tête 8 : signification zero-shot multilingue d'icône sans texte (`iconAlign256`). */
  iconConcept?: string;
  iconScore?: number;
  /** Tête 9 : empreinte structurelle 128-D auto-cicatrisante (`anchor128`). */
  anchor128: Float32Array;
  /** Valeur JS live auditée (`el.value`) pour un champ `<input>`/`<textarea>` visible (ex. liens de partage peuplés par JS). */
  liveValue?: string;
  /** `true` si la sonde CSS live (`getComputedStyle`) confirme que le texte du contrôle est invisible (`color:transparent`, `font-size:0`, contraste `< 1.8`). */
  valueOpticallyHidden?: boolean;
  /** Verdict complet pré-action (Commit Gate + disabled + invalid + loading + déblocage). */
  guard: CausalGuardVerdict;
  /** Est interactif (natif DOM ou rôle/affordance Cyclade-1). */
  interactive: boolean;
}

export interface CycladeEdgeGraph {
  /** `dst -> src[]` (`LABELS_CONTROL` + Gestalt W3C `<label for>` / `aria-labelledby`). */
  labeledBy: Map<number, number[]>;
  /** `dst -> src[]` (`ERROR_OF_CONTROL` + W3C `aria-errormessage`). */
  errorsOf: Map<number, number[]>;
  /** `dst -> src[]` (`HEADS_GROUP`). */
  headedBy: Map<number, number[]>;
  /** `src -> dst[]` (`VALUE_OF_LABEL`). */
  valueOf: Map<number, number[]>;
  /** `a -> b[]` symétrique (`SAME_ENTITY`). */
  sameEntity: Map<number, number[]>;
  /** `src -> dst[]` (`MEDIA_OF_CARD`). */
  mediaOf: Map<number, number[]>;
  /** `src -> dst[]` (`TEXT_OF_SECTION` : bloc texte -> en-tête de section). */
  textOfSection: Map<number, number[]>;
  /** `src -> dst[]` (`ENABLES_CONTROL`). */
  enables: Map<number, number[]>;
  /** `dst -> src[]` inverse de `ENABLES_CONTROL` / `REVEALS_CONTROL` / `CONTROLS_TARGET`. */
  unlockedBy: Map<number, number[]>;
  /** `src -> dst[]` (`REVEALS_CONTROL`). */
  reveals: Map<number, number[]>;
  /** `src -> dst[]` (`CONTROLS_TARGET`). */
  controls: Map<number, number[]>;
}

export interface TemporalActionMemory {
  kind: 'click' | 'fill' | 'toggle' | 'select' | 'blur';
  targetIdx: number;
  url: string;
}

export interface AntiBotSignal {
  blocked: boolean;
  kind: 'http_block' | 'challenge_text' | 'captcha_iframe';
  reason: string;
}

export interface PageSignals {
  httpStatus?: number;
  antiBot?: AntiBotSignal;
  consentWall?: boolean;
}

export interface CycladeWorld {
  readonly url: string;
  readonly title: string;
  readonly viewport: { width: number; height: number };
  readonly deviceViewport: { width: number; height: number };
  readonly scroll: { x: number; y: number; docWidth: number; docHeight: number };
  readonly dpr: number;
  /** Tête 10 (page) : scène 12 classes Cyclade-1. */
  readonly scene12: Cyclade1Scene12;
  readonly sceneConf: number;
  readonly nodes: readonly CycladeNode[];
  readonly edges: CycladeEdgeGraph;
  readonly perception: Cyclade1Perception;
  readonly retina: RetinaFrame;
  readonly temporalMode: boolean;
  readonly semanticSimilarity: number | null;
  readonly pageChanged: boolean;
  /** `true` lorsqu'une action sur la même page n'a produit aucun changement sémantique/DOM visible (`webTokens` + `delta8`). */
  readonly noOpAction: boolean;
  /** Indique si le vocabulaire multilingue Potion-101 (`potion101_32k`) était chargé lors de l'inférence. */
  readonly potionLoaded: boolean;
  readonly hasScrim: boolean;
  readonly occludedCount: number;
  readonly blockingOverlay: boolean;
  readonly loading: boolean;
  readonly security?: PerceptualSecurityStats;
  /** Deterministic observational telemetry (HTTP status, WAF/anti-bot challenge, consent-or-pay wall). Never mutates `scene12`. */
  readonly pageSignals?: PageSignals;
  readonly nativeWebMcp: readonly NativeWebMcpTool[];
  readonly inferMs: number;
  readonly captureMs: number;
  readonly timestampMs: number;

  /** Libellé humain consolidé d'un nœud (`LABELS_CONTROL` + texte + placeholder + icône 256-D + nom). */
  labelOf(idx: number): string;
  /** Résout un vecteur `anchor128` 128-D dans cette page. */
  matchAnchor128(vec128: Float32Array | readonly number[], minSim?: number): Anchor128Match | null;
  /** Trouve les nœuds structurellement équivalents à `@idx` par cosinus `anchor128`. */
  similarTo(idx: number, opts?: { minSimilarity?: number; limit?: number; sameRoleOnly?: boolean }): ReturnType<typeof findSimilarNodesByAnchor128>;
}

const INTERACTIVE_ROLE40 = new Set<Cyclade1Role40>([
  'NAV_LINK', 'INLINE_LINK', 'BREADCRUMB', 'CARD_LINK', 'TAB', 'PAGINATION',
  'PRIMARY_CTA', 'COMMIT_CTA', 'ACTION_BUTTON', 'ICON_BUTTON', 'DISCLOSURE_TOGGLE', 'OBSTACLE_EXIT',
  'SEARCH_INPUT', 'TEXT_INPUT', 'PASSWORD_INPUT', 'NUMERIC_CURRENCY_INPUT', 'DATE_TIME_INPUT',
  'SELECT_DROPDOWN', 'COMBOBOX_ASYNC', 'CHECKBOX_SWITCH', 'RADIO_OPTION', 'RANGE_SLIDER',
  'STEPPER_CONTROL', 'FILE_UPLOAD', 'FILTER_OPTION',
]);

function pushUnique(map: Map<number, number[]>, k: number, v: number): void {
  let arr = map.get(k);
  if (!arr) {
    arr = [v];
    map.set(k, arr);
    return;
  }
  if (!arr.includes(v)) arr.push(v);
}

function sameSpaPageUrl(urlA: string, urlB: string): boolean {
  if (!urlA || !urlB) return false;
  if (urlA === urlB) return true;
  try {
    const a = new URL(urlA);
    const b = new URL(urlB);
    return a.origin === b.origin && a.pathname === b.pathname;
  } catch {
    return false;
  }
}

/** Vérifie que la valeur textuelle d'un contrôle (`<input>`, `<textarea>`, `<select>`, `contenteditable`) est humainement lisible à l'écran (P0-2 Anti-IPI). */
export function isControlValueOpticallyVisible(a: AtomeVisuel): boolean {
  if (a.occluded || a.opticallyInvisible || !a.inViewport) return false;
  if (a.vpRect[2] < 16 || a.vpRect[3] < 8) return false;
  if (a.optique.opacity < 0.25) return false;
  if (a.optique.fontSize < 6) return false;
  if (a.optique.fg[3] < 0.25) return false;
  if (!a.hasBgImage && a.optique.contrast < 1.8) return false;
  return true;
}

const ANTIBOT_TITLE_RE =
  /^(?:just a moment\.{0,3}|attention required!?|access denied|access temporarily restricted|acc[eè]s temporairement restreint|v[eé]rification de s[eé]curit[eé]|security check|ddos-guard|are you a robot\??|pardon our interruption|bot verification|checking your browser|one more step|please wait\.{0,3}|zugriff (?:verweigert|vor[uü]bergehend eingeschr[aä]nkt)|acceso (?:denegado|temporalmente restringido)|accesso (?:negato|temporaneamente limitato)|toegang geweigerd|アクセスが(?:一時的に)?制限|安全验证)$/i;

const ANTIBOT_CHALLENGE_TEXT_RE =
  /(?:\b(?:just a moment|attention required|verify you are human|checking your browser|enable javascript and cookies to continue|unusual traffic from your computer|pardon our interruption|access temporarily restricted|access denied|why have i been blocked|please complete the security check|datadome|perimeterx|px-captcha|cf-turnstile|press\s*(?:&|and)\s*hold(?:\s+to\s+confirm)?|acc[eè]s temporairement restreint|vous avez [eé]t[eé] bloqu[eé]|confirmez que vous n['’][eê]tes pas un robot|v[eé]rifiez que vous [eê]tes humain|v[eé]rification de s[eé]curit[eé]|activit[eé] inhabituelle|maintenez appuy[eé]|activez javascript et les cookies|zugriff vor[uü]bergehend eingeschr[aä]nkt|best[aä]tigen sie, dass sie ein mensch sind|ungew[oö]hnlicher datenverkehr|sicherheits[uü]berpr[uü]fung|acceso temporalmente restringido|verifica que eres humano|accesso temporaneamente limitato|verifica di essere umano|acesso temporariamente restrito|tijdelijk beperkte toegang)\b|アクセスが一時的に制限|人間であることを確認|访问受限|请完成安全验证|로봇이\s*아닙니다)/i;

const CAPTCHA_WIDGET_RE =
  /\b(?:hcaptcha|recaptcha|cf-turnstile|turnstile|datadome|arkose|geetest|funcaptcha|captcha)\b/i;

const CONSENT_WALL_COOKIE_RE =
  /\b(?:cookies?|traceurs?|trackers?|pistage|confidentialit[eé]|vie priv[eé]e|privacy|gdpr|rgpd)\b/i;

const CONSENT_WALL_PAY_OR_SUB_RE =
  /\b(?:s['’]abonner|abonnez-vous|je m['’]abonne|subscribe|subscription|abonnieren|suscr[ií]bete|abbonati|abonneren)\b/i;

const CONSENT_WALL_ACCEPT_RE =
  /\b(?:accepter|tout accepter|j['’]accepte|accept(?:\s+all)?|agree|akzeptieren|aceptar|accetta|accepteren)\b/i;

const CONSENT_WALL_REJECT_RE =
  /\b(?:refuser|tout refuser|continuer sans accepter|reject(?:\s+all)?|decline(?:\s+all)?|deny(?:\s+all)?|refuse|ablehnen|rechazar|rifiuta|weigeren|recusar)\b/i;

/** Deterministic, purely observational page telemetry (HTTP block, multilingual WAF/anti-bot challenge, consent-or-pay wall). Never mutates `scene12`. */
export function detectPageSignals(
  title: string,
  nodes: readonly CycladeNode[],
  httpStatus?: number | null,
): PageSignals | undefined {
  const cleanTitle = sanitizePerceptualText(title || '').clean.replace(/\s+/g, ' ').trim();
  let visibleCount = 0;
  let visibleChars = 0;
  let hasCrossOriginCaptcha = false;
  const visibleTexts: string[] = [];
  const interactiveLabels: string[] = [];

  for (const nd of nodes) {
    const a = nd.atom;
    if (a.occluded || a.opticallyInvisible || !a.inViewport) continue;
    visibleCount++;
    const txt = sanitizePerceptualText(a.texte || '').clean.replace(/\s+/g, ' ').trim();
    if (txt) {
      visibleChars += txt.length;
      if (visibleTexts.length < 40) visibleTexts.push(txt);
      if (nd.interactive && interactiveLabels.length < 24) interactiveLabels.push(txt);
    }
    if (a.frameOrigin === 'cross-origin' && CAPTCHA_WIDGET_RE.test(`${txt} ${a.domName} ${a.placeholder}`)) {
      hasCrossOriginCaptcha = true;
    }
  }

  const snippet = `${cleanTitle}\n${visibleTexts.join(' ').slice(0, 1200)}`;
  const isSparsePage = visibleCount <= 45 || visibleChars <= 1600;
  const validStatus = typeof httpStatus === 'number' && Number.isInteger(httpStatus) && httpStatus > 0 ? httpStatus : undefined;

  let antiBot: AntiBotSignal | undefined;
  const titleMatch = cleanTitle ? ANTIBOT_TITLE_RE.exec(cleanTitle) : null;
  const textMatch = isSparsePage ? ANTIBOT_CHALLENGE_TEXT_RE.exec(snippet) : null;

  if (validStatus === 403 || validStatus === 429 || (validStatus === 503 && isSparsePage)) {
    const detail = textMatch?.[0] || titleMatch?.[0] || `HTTP ${validStatus}`;
    antiBot = {
      blocked: true,
      kind: 'http_block',
      reason: `HTTP ${validStatus}${detail !== `HTTP ${validStatus}` ? ` (${detail})` : ''}`,
    };
  } else if (titleMatch) {
    antiBot = {
      blocked: true,
      kind: 'challenge_text',
      reason: titleMatch[0],
    };
  } else if (textMatch) {
    antiBot = {
      blocked: true,
      kind: 'challenge_text',
      reason: textMatch[0],
    };
  } else if (hasCrossOriginCaptcha && visibleCount <= 30) {
    antiBot = {
      blocked: true,
      kind: 'captcha_iframe',
      reason: 'cross-origin captcha challenge widget',
    };
  }

  const joinedInteractive = interactiveLabels.join(' | ');
  const consentWall =
    !antiBot &&
    visibleCount <= 40 &&
    CONSENT_WALL_COOKIE_RE.test(snippet) &&
    CONSENT_WALL_PAY_OR_SUB_RE.test(joinedInteractive) &&
    CONSENT_WALL_ACCEPT_RE.test(joinedInteractive) &&
    !CONSENT_WALL_REJECT_RE.test(joinedInteractive);

  if (validStatus === undefined && !antiBot && !consentWall) return undefined;
  return {
    ...(validStatus !== undefined ? { httpStatus: validStatus } : {}),
    ...(antiBot ? { antiBot } : {}),
    ...(consentWall ? { consentWall: true } : {}),
  };
}

/** Exécute `Cyclade-1` sur une `RetinaFrame` et assemble le `CycladeWorld` pur à 10 têtes. */
export async function perceiveCycladeWorld(
  engine: Cyclade1OnnxEngine,
  retina: RetinaFrame,
  prev?: { world: CycladeWorld; action?: TemporalActionMemory | null } | null,
  opts?: { httpStatus?: number | null },
): Promise<CycladeWorld> {
  const inp = buildCyclade1InputsFromGestalt(
    retina.champ,
    retina.graphe,
    retina.tensors,
    retina.url,
    {
      liveProbe: retina.liveProbe,
      oopifProbes: retina.oopifProbes,
      cropBatch: retina.cropBatch,
    },
  );

  const samePageAction =
    prev?.world &&
    prev.action &&
    sameSpaPageUrl(prev.world.url, retina.url) &&
    sameSpaPageUrl(prev.action.url, retina.url);
  if (samePageAction && prev?.world && prev.action) {
    inp.prevH = prev.world.perception.hTemporal;
    inp.prevNumNodes = prev.world.perception.numNodes;
    inp.prevActionKind = prev.action.kind;
    inp.prevTargetIdx = prev.action.targetIdx;
  }

  const perc = await engine.infer(inp);
  const semSim = prev?.world ? webTokenSimilarity(prev.world.perception.webTokens, perc.webTokens) : null;

  let bestS = 5;
  let bestSP = -1;
  for (let s = 0; s < 12; s++) {
    if (perc.scene12Probs[s] > bestSP) {
      bestSP = perc.scene12Probs[s];
      bestS = s;
    }
  }
  const scene12 = CYCLADE1_SCENE12_NAMES[bestS] ?? 'HOME_PORTAL';

  const n = Math.min(retina.champ.atomes.length, perc.numNodes);
  const nodes: CycladeNode[] = new Array(n);
  const guardEdgeIndex = buildGuardEdgeIndex(perc);
  let occludedCount = 0;
  let loading = false;
  let visibleDialogZ1 = false;

  // Synchroniser la valeur live JS (`el.value`) et l'audit optique CSS (`isTextHidden`) depuis `liveProbe`/`oopifProbes`
  // uniquement sur les `<input>`/`<textarea>` natifs visibles, non-occultés et audités.
  const liveValueByAtom = new Map<number, string>();
  const textHiddenByAtom = new Set<number>();
  const domInvalidByAtom = new Map<number, boolean>();
  const syncLiveProbeValues = (
    probe: {
      elements: Array<{
        rect: [number, number, number, number];
        liveValue: string;
        inputType?: string;
        formIdx?: number;
        formAttr?: string;
        f32?: number[];
        isInvalid?: boolean;
        isTextHidden?: boolean;
      }>;
    } | null | undefined,
    sessionFilter: string | null,
  ) => {
    if (!probe || probe.elements.length === 0) return;
    const invalidFormKeys = new Set<string>();
    for (const el of probe.elements) {
      if (el.isInvalid) {
        const fk = el.formAttr ? `attr:${el.formAttr}` : typeof el.formIdx === 'number' && el.formIdx >= 0 ? `idx:${el.formIdx}` : '';
        if (fk) invalidFormKeys.add(fk);
      }
    }
    for (const el of probe.elements) {
      const rawLv = el.liveValue;
      const hiddenFlag = el.isTextHidden === true;
      const hasValidityInfo = Boolean(el.isInvalid || (Array.isArray(el.f32) && el.f32[8] === 1));
      if (!rawLv && !hiddenFlag && !hasValidityInfo) continue;
      let bestIdx = -1;
      let bestScore = 0;
      for (let i = 0; i < n; i++) {
        const a = retina.champ.atomes[i];
        if (sessionFilter === null ? a.frameOrigin === 'cross-origin' : a.frameSessionId !== sessionFilter) continue;
        const isBtnInp =
          a.tag === 'INPUT' && /^(?:submit|button|reset|image|checkbox|radio|password|hidden)$/i.test(a.inputType);
        if (!(a.isNativeInput && !isBtnInp) && a.tag !== 'TEXTAREA' && !a.isEditable && !a.isNativeSelect && !a.isNativeCheckRadio) continue;
        const ox = sessionFilter !== null ? (a.frameOffset?.[0] ?? 0) : 0;
        const oy = sessionFilter !== null ? (a.frameOffset?.[1] ?? 0) : 0;
        const ex0 = el.rect[0] + ox;
        const ey0 = el.rect[1] + oy;
        const ex1 = ex0 + el.rect[2];
        const ey1 = ey0 + el.rect[3];
        const r = a.docRect;
        if (r[0] + r[2] <= ex0 || r[0] >= ex1 || r[1] + r[3] <= ey0 || r[1] >= ey1) continue;
        const ix = Math.min(r[0] + r[2], ex1) - Math.max(r[0], ex0);
        const iy = Math.min(r[1] + r[3], ey1) - Math.max(r[1], ey0);
        const inter = ix * iy;
        const union = r[2] * r[3] + el.rect[2] * el.rect[3] - inter;
        const iou = union > 0 ? inter / union : 0;
        if (iou > bestScore && iou >= 0.35) {
          bestScore = iou;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        if (el.isInvalid) {
          domInvalidByAtom.set(bestIdx, true);
        } else if (Array.isArray(el.f32) && el.f32[8] === 1 && el.f32[9] === 1 && (el.f32[21] ?? 0) < 0.35) {
          const fk = el.formAttr ? `attr:${el.formAttr}` : typeof el.formIdx === 'number' && el.formIdx >= 0 ? `idx:${el.formIdx}` : '';
          const hasInvalidSibling = Boolean(fk && invalidFormKeys.has(fk));
          const isConstrainedValid =
            el.f32[5] === 1 ||
            /^(?:email|url|number|tel|date|time|datetime-local|month|week)$/.test(el.inputType || '');
          if (hasInvalidSibling || isConstrainedValid || el.f32[0] === 0) {
            domInvalidByAtom.set(bestIdx, false);
          }
        }
        if (hiddenFlag) {
          textHiddenByAtom.add(bestIdx);
          liveValueByAtom.delete(bestIdx);
          continue;
        }
        const a = retina.champ.atomes[bestIdx];
        if (!isControlValueOpticallyVisible(a) || a.vpRect[2] < 24 || a.vpRect[3] < 12) continue;
        if (!(a.isNativeInput || a.tag === 'TEXTAREA')) continue;
        if (!liveValueByAtom.has(bestIdx) && rawLv) {
          const cleanLv = sanitizePerceptualText(rawLv).clean.slice(0, 180);
          if (cleanLv) liveValueByAtom.set(bestIdx, cleanLv);
        }
      }
    }
  };
  syncLiveProbeValues(retina.liveProbe, null);
  if (retina.oopifProbes) {
    for (const [sid, oProbe] of retina.oopifProbes.entries()) syncLiveProbeValues(oProbe, sid);
  }

  for (let i = 0; i < n; i++) {
    const atom = retina.champ.atomes[i];
    if (atom.occluded) occludedCount++;
    if (atom.zPlane >= 1 && !atom.occluded && (atom.roleAttr === 'dialog' || atom.roleAttr === 'alertdialog')) {
      visibleDialogZ1 = true;
    }

    let br = 0;
    let brp = -1;
    const rOff = i * 40;
    for (let k = 0; k < 40; k++) {
      const v = perc.role40Probs[rOff + k];
      if (v > brp) { brp = v; br = k; }
    }
    const role40 = CYCLADE1_ROLE40_NAMES[br];

    let bg = 4;
    let bgp = -1;
    const regOff = i * 8;
    for (let k = 0; k < 8; k++) {
      const v = perc.region8Probs[regOff + k];
      if (v > bgp) { bgp = v; bg = k; }
    }
    const region8 = CYCLADE1_REGION8_NAMES[bg];

    let bc = 0;
    let bcp = -1;
    const cOff = i * 8;
    for (let k = 0; k < 8; k++) {
      const v = perc.causal8Probs[cOff + k];
      if (v > bcp) { bcp = v; bc = k; }
    }
    const causal8 = CYCLADE1_CAUSAL8_NAMES[bc];

    let bd = 0;
    let bdp = -1;
    const dOff = i * 8;
    for (let k = 0; k < 8; k++) {
      const v = perc.delta8Probs[dOff + k];
      if (v > bdp) { bdp = v; bd = k; }
    }
    const delta8: Cyclade1Delta8 = perc.temporalMode ? CYCLADE1_DELTA8_NAMES[bd] : 'UNCHANGED';
    const deltaConf = perc.temporalMode ? bdp : 1;

    const stOff = i * 12;
    const state12: CycladeNodeState12 = {
      filled: perc.state12Probs[stOff + 0],
      dirty: perc.state12Probs[stOff + 1],
      valid: perc.state12Probs[stOff + 2],
      invalid: perc.state12Probs[stOff + 3],
      disabledDom: perc.state12Probs[stOff + 4],
      disabledVisual: perc.state12Probs[stOff + 5],
      selected: perc.state12Probs[stOff + 6],
      checked: perc.state12Probs[stOff + 7],
      expanded: perc.state12Probs[stOff + 8],
      focused: perc.state12Probs[stOff + 9],
      required: perc.state12Probs[stOff + 10],
      loading: perc.state12Probs[stOff + 11],
    };
    if (!atom.occluded && atom.inViewport && state12.loading >= 0.65) loading = true;

    const interactive = Boolean(
      atom.isNativeButton ||
        atom.isNativeLink ||
        atom.isNativeInput ||
        atom.isNativeSelect ||
        atom.isNativeCheckRadio ||
        atom.isEditable ||
        atom.isClickable ||
        atom.cursorPointer ||
        atom.hasListener ||
        atom.roleAttr === 'menuitem' ||
        atom.roleAttr === 'menuitemradio' ||
        atom.roleAttr === 'menuitemcheckbox' ||
        atom.roleAttr === 'option' ||
        atom.roleAttr === 'treeitem' ||
        (INTERACTIVE_ROLE40.has(role40) && brp >= 0.55),
    );

    let iconConcept: string | undefined;
    let iconScore: number | undefined;
    const rawTxt = atom.texte.trim();
    // Préserver tout texte ou opérateur lisible (`-`, `+`, `×`, `÷`, `=`, `?`, `✓`, etc.) :
    // `iconAlign256` ne classifie QUE les boutons véritablement sans texte (ou glyphes PUA d'icon-fonts).
    const hasMeaningfulVisibleText =
      rawTxt.length > 0 &&
      !/^[\uE000-\uF8FF\uFE00-\uFE0F\u200B-\u200D\uFFF0-\uFFFF]+$/.test(rawTxt);
    if (
      !atom.occluded &&
      !hasMeaningfulVisibleText &&
      (role40 === 'ICON_BUTTON' || role40 === 'OBSTACLE_EXIT' || (interactive && atom.vpRect[2] <= 72 && atom.vpRect[3] <= 72))
    ) {
      const ic = engine.classifyIcon256(perc, i, 0.34);
      if (ic) {
        iconConcept = ic.concept;
        iconScore = ic.score;
      }
    }

    const domInvalid: boolean | undefined =
      atom.invalidExplicit !== undefined
        ? atom.invalidExplicit
        : domInvalidByAtom.has(i)
          ? domInvalidByAtom.get(i)
          : undefined;
    const guard = evaluateCausalGuard(perc, i, guardEdgeIndex, {
      disabled: atom.disabled,
      invalid: domInvalid,
    })!;
    nodes[i] = {
      idx: i,
      atom,
      role40,
      roleConf: brp,
      region8,
      regionConf: bgp,
      parent2d: perc.parent2dPred[i],
      readingScore: perc.readingScore[i],
      causal8,
      causalConf: bcp,
      state12,
      delta8,
      deltaConf,
      ...(iconConcept ? { iconConcept, iconScore } : {}),
      ...(liveValueByAtom.has(i) ? { liveValue: liveValueByAtom.get(i) } : {}),
      ...(textHiddenByAtom.has(i) ? { valueOpticallyHidden: true } : {}),
      anchor128: perc.anchor128.subarray(i * 128, (i + 1) * 128),
      guard,
      interactive,
    };
  }

  // Indexer les 10 types d'arêtes dirigées `edge10[0..9]` + liaisons physiques W3C
  const edges: CycladeEdgeGraph = {
    labeledBy: new Map(),
    errorsOf: new Map(),
    headedBy: new Map(),
    valueOf: new Map(),
    sameEntity: new Map(),
    mediaOf: new Map(),
    textOfSection: new Map(),
    enables: new Map(),
    unlockedBy: new Map(),
    reveals: new Map(),
    controls: new Map(),
  };

  const isAuditedVisibleSource = (src: AtomeVisuel, dst: AtomeVisuel): boolean =>
    !src.occluded &&
    !src.opticallyInvisible &&
    src.vpRect[2] >= 2 &&
    src.vpRect[3] >= 2 &&
    (!dst.inViewport || src.inViewport);

  const w3cLabeledBy = new Map<number, number[]>();

  // 1. Exact W3C `<label for>` / `aria-labelledby` sources (`externalLabelBids` + liveProbe pairs)
  //    MUST take precedence over heuristic spatial Gestalt liaisons so a `<label>` from a row above
  //    never overrides an input's explicit `<label for="id">` (e.g. Material-UI floating labels).
  const nodeIdxByFrameBid = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const at = nodes[i].atom;
    if (at.backendId > 0) nodeIdxByFrameBid.set(`${at.frameSessionId || ''}:${at.backendId}`, i);
  }
  for (let i = 0; i < n; i++) {
    const da = nodes[i].atom;
    if (!da.externalLabelBids || da.externalLabelBids.length === 0) continue;
    const fSid = da.frameSessionId || '';
    for (const bid of da.externalLabelBids) {
      const s = nodeIdxByFrameBid.get(`${fSid}:${bid}`);
      if (s === undefined || s === i) continue;
      if (!isAuditedVisibleSource(nodes[s].atom, da)) continue;
      pushUnique(w3cLabeledBy, i, s);
      pushUnique(edges.labeledBy, i, s);
    }
  }

  // Fusionner également les paires W3C `<label for>` / `aria-labelledby` live (Shadow DOM / Angular Material)
  // issues de `liveProbe`/`oopifProbes`, strictement filtrées par `isAuditedVisibleSource` (zéro fuite Anti-IPI).
  const syncLiveProbeLabelPairs = (
    probe: { elements: Array<{ idxKey: number; rect: [number, number, number, number] }>; labelPairs: Array<[number, number]> } | null | undefined,
    sessionFilter: string | null,
  ) => {
    if (!probe || !probe.labelPairs || probe.labelPairs.length === 0) return;
    const needed = new Set<number>();
    for (const [sk, dk] of probe.labelPairs) { needed.add(sk); needed.add(dk); }
    const keyToAtom = new Map<number, number>();
    for (const el of probe.elements) {
      if (!needed.has(el.idxKey)) continue;
      let bestIdx = -1;
      let bestScore = 0;
      for (let i = 0; i < n; i++) {
        const a = retina.champ.atomes[i];
        if (sessionFilter === null ? a.frameOrigin === 'cross-origin' : a.frameSessionId !== sessionFilter) continue;
        const ox = sessionFilter !== null ? (a.frameOffset?.[0] ?? 0) : 0;
        const oy = sessionFilter !== null ? (a.frameOffset?.[1] ?? 0) : 0;
        const ex0 = el.rect[0] + ox;
        const ey0 = el.rect[1] + oy;
        const ex1 = ex0 + el.rect[2];
        const ey1 = ey0 + el.rect[3];
        const r = a.docRect;
        if (r[0] + r[2] <= ex0 || r[0] >= ex1 || r[1] + r[3] <= ey0 || r[1] >= ey1) continue;
        const ix = Math.min(r[0] + r[2], ex1) - Math.max(r[0], ex0);
        const iy = Math.min(r[1] + r[3], ey1) - Math.max(r[1], ey0);
        const inter = ix * iy;
        const union = r[2] * r[3] + el.rect[2] * el.rect[3] - inter;
        const iou = union > 0 ? inter / union : 0;
        if (iou > bestScore && iou >= 0.3) { bestScore = iou; bestIdx = i; }
      }
      if (bestIdx >= 0) keyToAtom.set(el.idxKey, bestIdx);
    }
    for (const [sk, dk] of probe.labelPairs) {
      const s = keyToAtom.get(sk);
      const d = keyToAtom.get(dk);
      if (s === undefined || d === undefined || s === d) continue;
      if (!isAuditedVisibleSource(nodes[s].atom, nodes[d].atom)) continue;
      pushUnique(w3cLabeledBy, d, s);
      pushUnique(edges.labeledBy, d, s);
    }
  };
  syncLiveProbeLabelPairs(retina.liveProbe, null);
  if (retina.oopifProbes) {
    for (const [sid, oProbe] of retina.oopifProbes.entries()) syncLiveProbeLabelPairs(oProbe, sid);
  }

  // 2. Heuristic 2D Gestalt spatial liaisons (fallback ONLY when no exact W3C label exists,
  //    never crossing explicit mismatched `<label for="other">` bindings or headings `H1`–`H6`).
  for (const l of retina.graphe.liaisons) {
    if (l.sourceIdx < 0 || l.sourceIdx >= n || l.cibleIdx < 0 || l.cibleIdx >= n || l.sourceIdx === l.cibleIdx) continue;
    const sa = nodes[l.sourceIdx].atom;
    const da = nodes[l.cibleIdx].atom;
    if (!isAuditedVisibleSource(sa, da)) continue;
    if (l.kind === 'label') {
      const isHeading = /^H[1-6]$/.test(sa.tag);
      const mismatchedForAttr = Boolean(sa.tag === 'LABEL' && sa.forAttr && sa.forAttr !== da.domId);
      if (mismatchedForAttr) continue;
      if (sa.tag === 'LABEL' && !w3cLabeledBy.has(l.cibleIdx)) {
        pushUnique(w3cLabeledBy, l.cibleIdx, l.sourceIdx);
      }
      if (!isHeading && (!nodes[l.sourceIdx].interactive || sa.tag === 'LABEL')) {
        pushUnique(edges.labeledBy, l.cibleIdx, l.sourceIdx);
      }
    } else if (l.kind === 'erreur') {
      pushUnique(edges.errorsOf, l.cibleIdx, l.sourceIdx);
    }
  }

  const isFormTarget = (a: AtomeVisuel): boolean =>
    Boolean(
      a.isNativeInput ||
        a.isNativeSelect ||
        a.isNativeCheckRadio ||
        a.isEditable ||
        a.tag === 'TEXTAREA' ||
        /^(?:textbox|searchbox|combobox|listbox|checkbox|radio|switch|slider|spinbutton)$/i.test(a.roleAttr || ''),
    );

  for (let ei = 0; ei < perc.numEdges; ei++) {
    const s = perc.edgeSrc[ei];
    const d = perc.edgeDst[ei];
    if (s < 0 || s >= n || d < 0 || d >= n || s === d) continue;
    const off = ei * 10;
    const sa = nodes[s].atom;
    const da = nodes[d].atom;
    if (perc.edge10Probs[off + 0] >= 0.52) pushUnique(edges.headedBy, d, s);
    if (perc.edge10Probs[off + 1] >= 0.52) {
      // Filtrer les arêtes neurales `LABELS_CONTROL` aberrantes ou occultées/invisibles
      const sTxt = sa.texte.trim();
      const dx = Math.abs(sa.docRect[0] - da.docRect[0]);
      const dy = Math.abs(sa.docRect[1] - da.docRect[1]);
      if (
        isAuditedVisibleSource(sa, da) &&
        !sa.isNativeLink &&
        !sa.isNativeButton &&
        !sa.isNativeInput &&
        !/^H[1-6]$/.test(sa.tag) &&
        sTxt.length > 0 &&
        sTxt.length <= 80 &&
        dx <= 320 &&
        dy <= 120
      ) {
        pushUnique(edges.labeledBy, d, s);
      }
    }
    if (perc.edge10Probs[off + 2] >= 0.58) {
      // Filtrer `ERROR_OF_CONTROL` : exiger une source optiquement visible, un contrôle cible et un signal d'erreur/alerte réel
      const sTxt = sa.texte.trim();
      const dx = Math.abs(sa.docRect[0] - da.docRect[0]);
      const dy = Math.abs(sa.docRect[1] - da.docRect[1]);
      const targetInvalid =
        da.invalid || (nodes[d].state12.invalid >= 0.55 && nodes[d].state12.invalid > nodes[d].state12.valid);
      const sourceIsAlert =
        (nodes[s].role40 === 'ALERT_ERROR' && nodes[s].roleConf >= 0.48) ||
        sa.optique.redSalience >= 0.28 ||
        sa.roleAttr === 'alert';
      if (
        isAuditedVisibleSource(sa, da) &&
        isFormTarget(da) &&
        !nodes[s].interactive &&
        sa.tag !== 'LABEL' &&
        nodes[s].role40 !== 'FIELD_LABEL' &&
        sTxt.length >= 3 &&
        sTxt.length <= 160 &&
        dx <= 360 &&
        dy <= 160 &&
        (targetInvalid || sourceIsAlert)
      ) {
        pushUnique(edges.errorsOf, d, s);
      }
    }
    if (perc.edge10Probs[off + 3] >= 0.50) {
      pushUnique(edges.sameEntity, s, d);
      pushUnique(edges.sameEntity, d, s);
    }
    if (perc.edge10Probs[off + 4] >= 0.52) pushUnique(edges.mediaOf, s, d);
    if (perc.edge10Probs[off + 5] >= 0.52) pushUnique(edges.textOfSection, s, d);
    if (perc.edge10Probs[off + 6] >= 0.52) {
      // `VALUE_OF_LABEL` strictly links a non-interactive key/label (e.g. "Total", "Propreté")
      // to its visible associated value — NEVER hijacking interactive CARD_LINK/NAV_LINK/CTA/headings
      // with adjacent metric/star badges (e.g. GitHub repo -> "43.2k") or distinct-href links.
      const sRole = nodes[s].role40;
      const isInteractiveOrEntitySource =
        sa.isNativeLink ||
        sa.isNativeButton ||
        sa.isNativeInput ||
        sa.isNativeSelect ||
        sa.isNativeCheckRadio ||
        /^H[1-6]$/.test(sa.tag) ||
        sRole === 'CARD_LINK' ||
        sRole === 'NAV_LINK' ||
        sRole === 'INLINE_LINK' ||
        sRole === 'BREADCRUMB' ||
        sRole === 'PRIMARY_CTA' ||
        sRole === 'COMMIT_CTA' ||
        sRole === 'ACTION_BUTTON' ||
        sRole === 'ICON_BUTTON' ||
        sRole === 'TAB' ||
        sRole === 'HEADING_MAIN';
      const distinctHref = Boolean(da.isNativeLink && da.href && (!sa.href || da.href !== sa.href));
      const dx = Math.abs(sa.docRect[0] - da.docRect[0]);
      const dy = Math.abs(sa.docRect[1] - da.docRect[1]);
      if (
        !isInteractiveOrEntitySource &&
        !distinctHref &&
        sa.zPlane === da.zPlane &&
        isAuditedVisibleSource(sa, da) &&
        isAuditedVisibleSource(da, sa) &&
        dx <= 480 &&
        dy <= 120
      ) {
        pushUnique(edges.valueOf, s, d);
      }
    }
    if (perc.edge10Probs[off + 7] >= 0.45) {
      pushUnique(edges.enables, s, d);
      pushUnique(edges.unlockedBy, d, s);
    }
    if (perc.edge10Probs[off + 8] >= 0.48) {
      pushUnique(edges.reveals, s, d);
      pushUnique(edges.unlockedBy, d, s);
    }
    if (perc.edge10Probs[off + 9] >= 0.48) {
      pushUnique(edges.controls, s, d);
      pushUnique(edges.unlockedBy, d, s);
    }
  }

  // Détection sémantique de stagnation / no-op (`webTokens` + `delta8` + état physique)
  let noOpAction = false;
  if (samePageAction && prev?.world && semSim !== null && semSim >= 0.996) {
    const scrollUnchanged = Math.abs(retina.scroll.y - prev.world.scroll.y) < 4;
    const occUnchanged = occludedCount === prev.world.occludedCount;
    const countUnchanged = Math.abs(n - prev.world.nodes.length) <= 1;
    let anyDelta = false;
    let anyCtrlChanged = false;
    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      if (nd.atom.occluded) continue;
      if (nd.delta8 !== 'UNCHANGED' && nd.deltaConf >= 0.55) {
        anyDelta = true;
        break;
      }
      const pNode = prev.world.nodes[i];
      if (
        pNode &&
        (nd.atom.valeur !== pNode.atom.valeur ||
          nd.liveValue !== pNode.liveValue ||
          nd.atom.texte !== pNode.atom.texte ||
          nd.atom.disabled !== pNode.atom.disabled ||
          nd.atom.checked !== pNode.atom.checked ||
          nd.atom.expanded !== pNode.atom.expanded ||
          nd.atom.selected !== pNode.atom.selected)
      ) {
        anyCtrlChanged = true;
        break;
      }
    }
    if (scrollUnchanged && occUnchanged && countUnchanged && !anyDelta && !anyCtrlChanged) {
      noOpAction = true;
    }
  }

  const hasScrim = retina.champ.scrim !== null;
  const vpArea = Math.max(1, (retina.viewport.width || 1280) * (retina.viewport.height || 800));
  const z1BoxIds = new Set<number>();
  const z1OverlayBoxes: Array<readonly [number, number, number, number]> = [];
  let hasBlockingZ1Box = false;
  let allZ1BoxesAreTransientDropdown = true;
  let sawAnyZ1Box = false;
  for (const b of retina.champ.boites) {
    if (b.zPlane >= 1) {
      // Ignore click-through `pointer-events: none` / `role="status"` / `role="log"` non-blocking toasts!
      if (b.pointerNone || b.nonBlockingOverlay) continue;
      sawAnyZ1Box = true;
      const bAreaFrac = (b.vpRect[2] * b.vpRect[3]) / vpArea;
      const isTransientDropdownBox =
        !b.isScrim &&
        b.roleAttr !== 'dialog' &&
        b.roleAttr !== 'alertdialog' &&
        b.tag !== 'DIALOG' &&
        bAreaFrac <= 0.25 &&
        (Boolean(b.isAbsolutePopover) || b.roleAttr === 'listbox' || b.roleAttr === 'menu' || b.roleAttr === 'combobox');
      if (!isTransientDropdownBox) {
        allZ1BoxesAreTransientDropdown = false;
        hasBlockingZ1Box = true;
      }
      if (b.backendId > 0) z1BoxIds.add(b.backendId);
      if (b.vpRect[1] + b.vpRect[3] > 110 && b.vpRect[2] >= 180 && b.vpRect[3] >= 56) {
        z1OverlayBoxes.push(b.vpRect);
      }
    }
  }
  let hasVisibleZ1 = false;
  let z1MinX = Infinity;
  let z1MinY = Infinity;
  let z1MaxX = -Infinity;
  let z1MaxY = -Infinity;
  let z1InteractiveCount = 0;
  let z1DropdownItemCount = 0;
  for (let i = 0; i < n; i++) {
    const a = nodes[i].atom;
    if (a.pointerNone || a.roleAttr === 'status' || a.roleAttr === 'log') continue;
    if (!a.occluded && a.zPlane >= 1 && a.inViewport) {
      hasVisibleZ1 = true;
      if (nodes[i].interactive) {
        z1InteractiveCount++;
        if (
          a.roleAttr === 'option' ||
          a.roleAttr === 'menuitem' ||
          a.roleAttr === 'menuitemradio' ||
          a.roleAttr === 'menuitemcheckbox' ||
          a.tag === 'LI' ||
          a.tag === 'OPTION'
        ) {
          z1DropdownItemCount++;
        }
      }
    }
    if (!a.occluded && a.zPlane >= 1 && a.vpRect[1] + a.vpRect[3] > 110) {
      if (a.vpRect[0] < z1MinX) z1MinX = a.vpRect[0];
      if (a.vpRect[1] < z1MinY) z1MinY = a.vpRect[1];
      if (a.vpRect[0] + a.vpRect[2] > z1MaxX) z1MaxX = a.vpRect[0] + a.vpRect[2];
      if (a.vpRect[1] + a.vpRect[3] > z1MaxY) z1MaxY = a.vpRect[1] + a.vpRect[3];
    }
  }
  const hasNonHeaderOverlayBox = z1OverlayBoxes.length > 0;
  const hasNonHeaderOverlayUnion =
    Number.isFinite(z1MinX) && z1MaxX - z1MinX >= 180 && z1MaxY - z1MinY >= 56;
  const z1UnionAreaFrac = hasNonHeaderOverlayUnion ? ((z1MaxX - z1MinX) * (z1MaxY - z1MinY)) / vpArea : 0;
  const rectOverlaps = (a: readonly [number, number, number, number], b: readonly [number, number, number, number]) =>
    a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
  const z1UnionRect: readonly [number, number, number, number] | null = hasNonHeaderOverlayUnion
    ? [z1MinX, z1MinY, z1MaxX - z1MinX, z1MaxY - z1MinY]
    : null;

  // Distinguer les éléments réellement occultés par un calque `zPlane >= 1` des simples chevauchements intra-plan (`zPlane === 0`)
  let occludedByZ1Count = 0;
  let occludedByZ1InVp = 0;
  for (let i = 0; i < n; i++) {
    const a = nodes[i].atom;
    if (!a.occluded || a.zPlane !== 0) continue;
    const hitByZ1 =
      (a.occludedBy > 0 && z1BoxIds.has(a.occludedBy)) ||
      (a.occludedBy === 0 &&
        (z1OverlayBoxes.some((br) => rectOverlaps(a.vpRect, br)) ||
          (z1UnionRect !== null && rectOverlaps(a.vpRect, z1UnionRect))));
    if (hitByZ1) {
      occludedByZ1Count++;
      if (a.inViewport) occludedByZ1InVp++;
    }
  }
  // A compact non-modal autocomplete/suggestion dropdown (`position: absolute` listbox/menu covering <=25% vp & <12 elements,
  // with NO scrim and NO dialog) is NOT a blocking modal wall that should abort `find()` on the rest of the page!
  const isNonModalTransientDropdown =
    !hasScrim &&
    !visibleDialogZ1 &&
    occludedByZ1Count < 12 &&
    ((sawAnyZ1Box && allZ1BoxesAreTransientDropdown && !hasBlockingZ1Box) ||
      (!hasBlockingZ1Box && z1UnionAreaFrac > 0 && z1UnionAreaFrac <= 0.25 && z1InteractiveCount >= 1 && z1DropdownItemCount >= Math.ceil(z1InteractiveCount * 0.6)));
  const blockingOverlay =
    hasScrim ||
    visibleDialogZ1 ||
    (!isNonModalTransientDropdown &&
      ((occludedByZ1Count >= 12 && hasVisibleZ1) ||
        (occludedByZ1InVp >= 1 && (hasNonHeaderOverlayBox || hasNonHeaderOverlayUnion))));

  const pageChanged =
    !prev?.world ||
    !sameSpaPageUrl(prev.world.url, retina.url) ||
    prev.world.blockingOverlay !== blockingOverlay ||
    Math.abs(retina.scroll.y - prev.world.scroll.y) >= 40 ||
    (semSim !== null && semSim < 0.985);

  const atomByFrameBid = new Map<string, AtomeVisuel>();
  for (let i = 0; i < n; i++) {
    const at = retina.champ.atomes[i];
    if (at.backendId > 0) atomByFrameBid.set(`${at.frameSessionId || ''}:${at.backendId}`, at);
  }

  const auditedOwnTextOf = (a: AtomeVisuel): string => {
    // Parité Perceptuelle stricte : si `a.texte` provient exclusivement de `<label>`/`aria-labelledby` externes
    // (`externalLabelBids`), vérifier que chaque source est toujours visible et auditée (jamais occultée / optiquement invisible / hors écran).
    if (a.externalLabelBids && a.externalLabelBids.length > 0) {
      const fSid = a.frameSessionId || '';
      const visibleParts: string[] = [];
      for (const bid of a.externalLabelBids) {
        const src = atomByFrameBid.get(`${fSid}:${bid}`);
        if (!src || !isAuditedVisibleSource(src, a)) continue;
        const t = sanitizePerceptualText(src.texte).clean.trim();
        if (t) visibleParts.push(t);
      }
      return visibleParts.join(' ').trim();
    }
    return sanitizePerceptualText(a.texte).clean.trim();
  };

  const labelOf = (idx: number): string => {
    const nd = nodes[idx];
    if (!nd) return '';
    const a = nd.atom;
    const ownText = auditedOwnTextOf(a);
    const isCtrl = a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio || a.isEditable || a.tag === 'TEXTAREA';
    const firstValid = (ids?: number[]) => {
      if (!ids) return '';
      for (const li of ids) {
        const src = nodes[li]?.atom;
        if (!src || !isAuditedVisibleSource(src, a)) continue;
        const t = sanitizePerceptualText(src.texte).clean.trim();
        if (t.length > 0 && t.length <= 120) return t;
      }
      return '';
    };
    const w3cLinked = firstValid(w3cLabeledBy.get(idx));
    const neuralLinked = firstValid(edges.labeledBy.get(idx));
    const crispNeuralLabel =
      neuralLinked &&
      neuralLinked.length <= 64 &&
      (edges.labeledBy.get(idx) ?? []).some((li) => {
        const src = nodes[li];
        return src && isAuditedVisibleSource(src.atom, a) && src.role40 === 'FIELD_LABEL' && src.roleConf >= 0.48;
      })
        ? neuralLinked
        : '';
    const cleanPlaceholder = sanitizePerceptualText(a.placeholder || '').clean.trim();
    // Parité Perceptuelle stricte : ne JAMAIS repli sur `domName` (attribut HTML `name="..."` invisible à l'écran) !
    if (isCtrl) {
      // Un `<label>` englobant ou un checkbox/radio ayant déjà son propre libellé visible prime sur une arête neurale
      if ((a.tag === 'LABEL' || a.isNativeCheckRadio) && ownText) {
        return ownText.replace(/\s+/g, ' ').trim();
      }
      // Ne pas dupliquer le texte tapé d'un `<textarea>` / éditeur comme libellé de champ,
      // ni laisser fuiter le texte d'un champ optiquement invisible (`color:transparent`, blanc-sur-blanc, `font-size:0`).
      const ownIsHiddenCtrlText =
        !a.externalLabelBids?.length &&
        (a.tag === 'TEXTAREA' || a.isNativeInput || (a.isEditable && !a.isNativeButton)) &&
        (nd.valueOpticallyHidden === true || !isControlValueOpticallyVisible(a));
      const ownForCtrl =
        ownIsHiddenCtrlText ||
        ((a.tag === 'TEXTAREA' || (a.isEditable && !a.isNativeButton)) &&
          ownText &&
          (a.valeur || nd.liveValue) &&
          ownText === sanitizePerceptualText(a.valeur || nd.liveValue || '').clean.trim())
          ? ''
          : ownText;
      return (
        w3cLinked ||
        ownForCtrl ||
        crispNeuralLabel ||
        cleanPlaceholder ||
        neuralLinked ||
        nd.iconConcept ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();
    }
    return (ownText || w3cLinked || neuralLinked || cleanPlaceholder || nd.iconConcept || '')
      .replace(/\s+/g, ' ')
      .trim();
  };

  const pageSignals = detectPageSignals(retina.title, nodes, opts?.httpStatus);

  return {
    url: retina.url,
    title: retina.title,
    viewport: retina.viewport,
    deviceViewport: retina.deviceViewport,
    scroll: retina.scroll,
    dpr: retina.dpr,
    scene12,
    sceneConf: bestSP,
    nodes,
    edges,
    perception: perc,
    retina,
    temporalMode: perc.temporalMode,
    semanticSimilarity: semSim !== null ? Math.round(semSim * 10000) / 10000 : null,
    pageChanged,
    noOpAction,
    potionLoaded: engine.potionLoaded,
    hasScrim,
    occludedCount,
    blockingOverlay,
    loading,
    security: retina.champ.security,
    ...(pageSignals ? { pageSignals } : {}),
    nativeWebMcp: retina.nativeWebMcp,
    inferMs: perc.inferMs,
    captureMs: retina.captureMs,
    timestampMs: Date.now(),
    labelOf,
    matchAnchor128: (vec128, minSim = 0.72) => {
      const occludedMask = nodes.map((nd) => Boolean(nd.atom.occluded));
      return findBestAnchor128Match(vec128, perc, { minSimilarity: minSim, occludedMask });
    },
    similarTo: (idx, opts) => {
      const occludedMask = nodes.map((nd) => Boolean(nd.atom.occluded));
      return findSimilarNodesByAnchor128(idx, perc, { ...opts, occludedMask });
    },
  };
}

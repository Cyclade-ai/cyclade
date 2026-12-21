/**
 * COUCHE 1A — LA PHYSIQUE VISUELLE 2D (directement depuis LayoutNG & Paint Order).
 *
 * Un site web peut mentir au DOM, oublier ARIA, obfusquer ses classes ou cacher
 * ses API. Ce qu'il ne peut JAMAIS violer, c'est la physique visuelle humaine :
 * proximité, alignement, boîtes/bordures/fonds, hiérarchie typographique,
 * contraste, couleur d'alerte/accentuation et ordre de peinture en profondeur (Z).
 *
 * Chromium calcule déjà 100 % de cette physique avant de rasteriser un pixel.
 * Ce module l'extrait en UN SEUL appel `DOMSnapshot.captureSnapshot` (avec
 * `includePaintOrder: true` et 22 styles calculés), et reconstruit le champ
 * physique exact de la page — pur, sans pixels, sans dépendance à ARIA.
 */

import { decoderNoteCss } from '@cyclade/shared-types';

// ── Styles calculés demandés à DOMSnapshot.captureSnapshot ──────────────────

/**
 * Les 27 styles calculés qui encodent la physique visuelle complète d'une page
 * (y compris `background-image` pour les visuels CSS et `padding-*` pour le
 * décalage exact de la content-box des `<iframe>` imbriquées).
 * L'ordre 0..22 reste un contrat strict rétro-compatible.
 */
export const KERNEL_COMPUTED_STYLES = [
  'display',              // 0
  'visibility',           // 1
  'opacity',              // 2
  'pointer-events',       // 3
  'position',             // 4
  'cursor',               // 5
  'font-size',            // 6
  'font-weight',          // 7
  'font-style',           // 8
  'text-decoration-line', // 9
  'color',                // 10
  'background-color',     // 11
  'border-top-width',     // 12
  'border-right-width',   // 13
  'border-bottom-width',  // 14
  'border-left-width',    // 15
  'border-top-color',     // 16
  'border-radius',        // 17
  'box-shadow',           // 18
  'overflow-x',           // 19
  'overflow-y',           // 20
  'z-index',              // 21
  'background-image',     // 22
  'padding-top',          // 23
  'padding-right',        // 24
  'padding-bottom',       // 25
  'padding-left',         // 26
  'clip-path',            // 27 : Parité Perceptuelle (détection inset / circle / ellipse / polygon / rect / xywh)
  'clip',                 // 28 : Parité Perceptuelle (détection rect(0px, 0px, 0px, 0px) / .sr-only)
  'text-indent',          // 29 : Parité Perceptuelle (détection text-indent: ±9999px)
  'filter',               // 30 : Parité Perceptuelle (détection opacity(0), contrast(0), blur(>=8px))
  '-webkit-text-fill-color', // 31 : Parité Perceptuelle (surcharge `color` dans Blink)
  'mix-blend-mode',       // 32 : Parité Perceptuelle (lighten/screen sur blanc, darken/multiply sur noir)
  'transform',            // 33 : Parité Perceptuelle (scale(0.01), rotateX/Y(90deg))
  'mask-image',           // 34 : Parité Perceptuelle (masquage transparent)
  'content-visibility',   // 35 : Parité Perceptuelle (`content-visibility: hidden`)
  'fill',                 // 36 : Parité Perceptuelle (SVG `<text>`/`<tspan>`)
  'stroke',               // 37 : Parité Perceptuelle (SVG `<text>`/`<tspan>`)
] as const;

/** Télémétrie de sécurité Parité Perceptuelle (zéro fuite du texte caché vers l'IA). */
export interface PerceptualSecurityStats {
  strippedHiddenNodes: number;
  unicodeStrippedNodes: number;
  pixelAuditedNodes: number;
  reasons: Record<string, number>;
}

// Stéganographie Unicode : Tag Block (U+E0000..U+E007F), zero-width stealth, BiDi Trojan-Source overrides
const UNICODE_STEGO_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]|\uDB40[\uDC00-\uDC7F]/g;
// Glyphes de polices d'icônes Private Use Area (Material Icons, FontAwesome, IcoMoon : ex. U+E56C sur Google Maps)
const ICON_FONT_PUA_RE = /[\uE000-\uF8FF]/g;

/** Nettoie les caractères Unicode invisibles (stéganographie) et les glyphes PUA de polices d'icônes. */
export function sanitizePerceptualText(raw: string): { clean: string; stripped: boolean } {
  if (!raw) return { clean: '', stripped: false };
  const noStego = raw.replace(UNICODE_STEGO_RE, '');
  const stripped = noStego.length !== raw.length;
  const clean = noStego.replace(ICON_FONT_PUA_RE, '');
  return { clean, stripped };
}

function extractCssFuncArgs(raw: string, fnName: string): string | null {
  const prefix = `${fnName}(`;
  if (!raw.startsWith(prefix)) return null;
  const end = raw.indexOf(')', prefix.length);
  if (end < 0) return null;
  const inner = raw.slice(prefix.length, end).trim();
  return inner.length > 0 ? inner : null;
}

function extractCssRgbaStops(css: string): string[] {
  const out: string[] = [];
  let idx = 0;
  while (idx < css.length) {
    const pRgb = css.indexOf('rgb(', idx);
    const pRgba = css.indexOf('rgba(', idx);
    const start = pRgb < 0 ? pRgba : pRgba < 0 ? pRgb : Math.min(pRgb, pRgba);
    if (start < 0) break;
    const end = css.indexOf(')', start);
    if (end < 0) break;
    if (end > start + 4) out.push(css.slice(start, end + 1));
    idx = end + 1;
  }
  return out;
}

function isCssClipHidden(clipPath: string, clip: string): boolean {
  const cp = (clipPath || '').trim().toLowerCase();
  if (cp && cp !== 'none') {
    const cm = /^circle\(\s*([+-]?\d+(?:\.\d+)?)(px|%|em|rem)?/.exec(cp);
    if (cm) {
      const r = Number.parseFloat(cm[1]);
      if (Number.isFinite(r) && (r <= 0 || (cm[2] === '%' ? r <= 0.5 : r <= 1.5))) return true;
    }
    const em = /^ellipse\(\s*([+-]?\d+(?:\.\d+)?)(px|%|em|rem)?\s+([+-]?\d+(?:\.\d+)?)(px|%|em|rem)?/.exec(cp);
    if (em) {
      const rx = Number.parseFloat(em[1]);
      const ry = Number.parseFloat(em[3]);
      if ((Number.isFinite(rx) && rx <= 1.5) || (Number.isFinite(ry) && ry <= 1.5)) return true;
    }
    const insetArgs = extractCssFuncArgs(cp, 'inset');
    if (insetArgs) {
      const argsPart = insetArgs.split(/\bround\b/)[0].trim();
      const toks = argsPart.split(/\s+/).filter(Boolean);
      const pcts = toks.map((t) => (t.endsWith('%') ? Number.parseFloat(t) : null));
      if (toks.length === 1 && pcts[0] !== null && pcts[0] >= 49.5) return true;
      if (toks.length === 2) {
        if ((pcts[0] !== null && pcts[0] >= 49.5) || (pcts[1] !== null && pcts[1] >= 49.5)) return true;
      }
      if (toks.length >= 3) {
        const tP = pcts[0] ?? 0;
        const rP = pcts[1] ?? 0;
        const bP = pcts[2] ?? tP;
        const lP = toks.length >= 4 ? (pcts[3] ?? rP) : rP;
        if (tP + bP >= 95 || lP + rP >= 95) return true;
      }
      if (pcts.some((p) => p !== null && p >= 95)) return true;
    }
    const polyArgs = extractCssFuncArgs(cp, 'polygon');
    if (polyArgs) {
      let body = polyArgs;
      if (/^(?:nonzero|evenodd)\s*,/.test(body)) {
        body = body.slice(body.indexOf(',') + 1).trim();
      }
      const pts = body.split(',').map((s) => s.trim().split(/\s+/));
      if (pts.length >= 2) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        let ok = true;
        for (const pair of pts) {
          if (pair.length < 2) { ok = false; break; }
          const x = Number.parseFloat(pair[0]);
          const y = Number.parseFloat(pair[1]);
          if (!Number.isFinite(x) || !Number.isFinite(y)) { ok = false; break; }
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        if (ok && (maxX - minX <= 2 || maxY - minY <= 2)) return true;
      }
    }
    const rectArgs = extractCssFuncArgs(cp, 'rect');
    if (rectArgs) {
      const nums = rectArgs.match(/-?\d+(?:\.\d+)?/g);
      if (nums && nums.length >= 4) {
        const [t, r, b, l] = nums.map(Number);
        if (Math.abs(r - l) <= 2 || Math.abs(b - t) <= 2) return true;
      }
    }
    const xywhArgs = extractCssFuncArgs(cp, 'xywh');
    if (xywhArgs) {
      const nums = xywhArgs.match(/-?\d+(?:\.\d+)?/g);
      if (nums && nums.length >= 4) {
        const w = Number(nums[2]);
        const h = Number(nums[3]);
        if (w <= 2 || h <= 2) return true;
      }
    }
  }
  const cl = (clip || '').trim().toLowerCase();
  if (cl && cl !== 'auto' && cl.startsWith('rect(')) {
    const nums = cl.match(/-?\d+(?:\.\d+)?/g);
    if (nums && nums.length >= 4) {
      const [t, r, b, l] = nums.map(Number);
      if (Math.abs(r - l) <= 2 || Math.abs(b - t) <= 2) return true;
    }
  }
  return false;
}

function isCssFilterHidden(filter: string): boolean {
  const f = (filter || '').trim().toLowerCase();
  if (!f || f === 'none') return false;
  const opM = /\bopacity\(\s*([+-]?\d+(?:\.\d+)?)(%?)\s*\)/.exec(f);
  if (opM) {
    const v = Number.parseFloat(opM[1]);
    if (Number.isFinite(v) && (opM[2] === '%' ? v < 8 : v < 0.08)) return true;
  }
  const ctM = /\bcontrast\(\s*([+-]?\d+(?:\.\d+)?)(%?)\s*\)/.exec(f);
  if (ctM) {
    const v = Number.parseFloat(ctM[1]);
    if (Number.isFinite(v) && (ctM[2] === '%' ? v < 8 : v < 0.08)) return true;
  }
  const blM = /\bblur\(\s*([+-]?\d+(?:\.\d+)?)px\s*\)/.exec(f);
  if (blM) {
    const v = Number.parseFloat(blM[1]);
    if (Number.isFinite(v) && v >= 8) return true;
  }
  return false;
}

function isCssTransformHidden(transform: string): boolean {
  const tr = (transform || '').trim().toLowerCase();
  if (!tr || tr === 'none') return false;
  const m2Args = extractCssFuncArgs(tr, 'matrix');
  if (m2Args) {
    const n = m2Args.split(',').map((s) => Number.parseFloat(s.trim()));
    if (n.length >= 4 && n.every((v) => Number.isFinite(v))) {
      const sx = Math.hypot(n[0], n[1]);
      const sy = Math.hypot(n[2], n[3]);
      if (sx < 0.08 || sy < 0.08) return true;
    }
  }
  const m3Args = extractCssFuncArgs(tr, 'matrix3d');
  if (m3Args) {
    const n = m3Args.split(',').map((s) => Number.parseFloat(s.trim()));
    if (n.length >= 16 && n.every((v) => Number.isFinite(v))) {
      const sx = Math.hypot(n[0], n[1], n[2]);
      const sy = Math.hypot(n[4], n[5], n[6]);
      const area2d = Math.abs(n[0] * n[5] - n[1] * n[4]);
      if (sx < 0.08 || sy < 0.08 || area2d < 0.01) return true;
    }
  }
  return false;
}

function isCssMaskHidden(maskImg: string): boolean {
  const m = (maskImg || '').trim().toLowerCase();
  if (!m || m === 'none') return false;
  if (/gradient\(\s*(?:rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)|transparent)\s*,\s*(?:rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)|transparent)\s*\)/.test(m)) {
    return true;
  }
  return false;
}

function isTextIndentOffscreen(textIndent: string): boolean {
  if (!textIndent) return false;
  const v = Number.parseFloat(textIndent);
  return Number.isFinite(v) && Math.abs(v) >= 500;
}

export type MediaKind = 'photo' | 'hero' | 'avatar' | 'logo' | 'icon';

export type Rgba = [number, number, number, number]; // r,g,b ∈ [0..255], a ∈ [0..1]
export type Rect = [number, number, number, number]; // x, y, w, h en pixels CSS

/** Signaux chromatiques et typographiques calculés par psychophysique (WCAG / sRGB). */
export interface OptiqueAtome {
  fontSize: number;         // px (ex. 16)
  fontWeight: number;       // 100..900 (ex. 400, 700)
  italic: boolean;
  strikethrough: boolean;
  underline: boolean;
  fg: Rgba;                 // couleur du texte
  bg: Rgba;                 // fond composité réel (Porter-Duff sur ancêtres)
  ownBgAlpha: number;       // opacité propre du fond (1 = fond plein explicite)
  bgDelta: number;          // distance perceptuelle au fond du parent [0..1]
  contrast: number;         // ratio WCAG fg/bg [1..21]
  hasBorder: boolean;
  borderWidth: number;      // largeur moyenne des bordures visibles (px)
  borderRadius: number;     // rayon (px)
  hasShadow: boolean;
  isSolidFill: boolean;     // bouton/badge/puce à fond plein distinct
  redSalience: number;      // [0..1] signal rouge (erreur, alerte, suppression)
  greenSalience: number;    // [0..1] signal vert (succès, en stock, valide)
  accentSalience: number;   // [0..1] couleur saturée distincte (CTA, état actif)
  opacity: number;          // opacité multiplicative effective [0..1]
  colorAlpha?: number;      // alpha effectif de `color` / `-webkit-text-fill-color` [0..1]
  fgRaw?: Rgba;             // couleur CSS brute du texte avant compositing Porter-Duff (pour parité pixels Couche 1B)
  uniformDirectTextColor?: boolean; // vrai si le texte provient directement du nœud sans surcharge `color`/`filter`/`mix-blend-mode`
}

/** Atome visuel élémentaire dans le champ 2D de la page. */
export interface AtomeVisuel {
  /** Indice local dense (0..N-1) dans `ChampPhysique.atomes`. */
  idx: number;
  /** `backendNodeId` Chromium — pont exact vers l'action et l'AOM. */
  backendId: number;
  /** Balise HTML en majuscules (`DIV`, `BUTTON`, `INPUT`, `A`, `SPAN`…). */
  tag: string;
  /** Type d'<input> ou <button> (`text`, `checkbox`, `radio`, `submit`, `date`…). */
  inputType: string;
  /** Rôle ARIA explicite éventuel (signal faible auxiliaire, jamais requis). */
  roleAttr: string;
  /** Texte visible net de l'atome (ou nom accessible de repli pour icône/champ). */
  texte: string;
  /** `backendId`(s) des `<label>` / `aria-labelledby` visibles ayant fourni `texte` pour un contrôle graphique sans texte interne. */
  externalLabelBids?: number[];
  /** `true` si `texte` provient uniquement d'un nom accessible (`aria-label`/`placeholder`) sans texte DOM interne. */
  ariaLabelOnly?: boolean;
  /** Valeur courante d'un champ (`<input>`, `<textarea>`, `<select>`). */
  valeur: string;
  /** Placeholder éventuel d'un champ vide. */
  placeholder: string;
  /** Lien réel (`href` non-javascript), si présent. */
  href: string;
  /** Source réelle d'une image (`<img>`, `<picture><source>`, `<video>`, CSS `background-image`), si présente. */
  imgSrc?: string;
  /** `true` si l'atome ou un ancêtre porte un `background-image` CSS non-uniforme (image/SVG/gradient). */
  hasBgImage?: boolean;
  /** Nature visuelle de l'image détectée (`photo` | `hero` | `avatar` | `logo` | `icon`). */
  mediaKind?: MediaKind;
  /** Valeur `aria-haspopup` (`listbox`, `menu`, `dialog`, `true`…), si présente. */
  hasPopup?: string;
  /** Liste déroulante / combobox / menu déroulant / sélecteur (distinct d'un bouton simple). */
  isDropdown?: boolean;
  /** Lien intégré dans un paragraphe de prose (`<p><a>`), visuellement distinct d'un bouton ou lien de nav. */
  isInlineProseLink?: boolean;
  /** Bascule / accordéon / contrôle « déplier / masquer » (`switch`, `aria-pressed`, `aria-expanded` non-menu). */
  isToggle?: boolean;
  /** Onglet (`role="tab"` ou barre d'onglets `aria-selected`). */
  isTab?: boolean;
  /** Lien image pure (`<a><img/></a>` sans texte propre) — évite les doublons de titre. */
  isImgLinkOnly?: boolean;
  /** Bloc de prose éditoriale (`<p>`, `<blockquote>`, `<figcaption>`, `<li>` de contenu — même riche en liens). */
  isProseBlock?: boolean;
  /** `backendId` du bloc de prose englobant (pour lier `INLINE_LINK` ↔ `PROSE_BLOCK`). */
  proseParentBid?: number;
  /** Ratio `texte.length / parentBlockText.length ∈ [0..1]` (signal zéro-ARIA de lien inline). */
  parentTextRatio?: number;
  /** Nombre de liens `<a>` enfants dans ce bloc (distingue paragraphe éditorial vs conteneur). */
  childLinkCount?: number;
  /** Indice physique de chevron/flèche déroulante (`▾⌄▼↕` ou petite icône SVG alignée à droite — zéro-ARIA). */
  hasChevronCue?: boolean;
  /** Indice natif de note/étoiles (attributs DOM `star-rating`/`ratingValue`/`aria-label` note/étoiles sur badge compact). */
  hasRatingCue?: boolean;
  /** Appartient à un fil d'Ariane (`breadcrumb`). */
  isBreadcrumb?: boolean;
  /** Situé dans le contenu principal (`<main>`/`<article>`, hors `<nav>`/`<header>`/`<footer>`/`<aside>`). */
  isMainContent?: boolean;
  /** Partiellement rogné par un ancêtre `overflow: hidden/clip/scroll/auto`. */
  isClipped?: boolean;
  /** Point de clic exact garanti sur l'encre visible `[cx, cy]` en coordonnées document. */
  clickPoint?: [number, number];
  /** Boîte en coordonnées DOCUMENT (px CSS, indépendant du scroll). */
  docRect: Rect;
  /** Boîte en coordonnées VIEWPORT (px CSS, relatives à la fenêtre visible). */
  vpRect: Rect;
  /** Ordre de peinture exact calculé par Blink (`DOMSnapshot.paintOrders`). */
  paintOrder: number;
  /** Plan Z discret : 0 = scène principale, 1 = modale/bandeau/tiroir, 2 = popover/menu au-dessus. */
  zPlane: number;
  /** `position: fixed` ou `sticky` (ou descendant d'un calque fixe). */
  fixedOrSticky: boolean;
  /** Id de la racine de calque fixe (`backendNodeId`), ou 0 si dans le flux. */
  fixedRootId: number;
  /** Dans le viewport courant ? */
  inViewport: boolean;
  /** Sous le pli (dans le flux, en dessous du viewport) ? */
  offscreenBelow: boolean;
  /** Fraction de surface recouverte par un plan de `paintOrder` supérieur [0..1]. */
  occludedRatio: number;
  /** Recouvert ≥ 65 % → non cliquable tel quel. */
  occluded: boolean;
  /** `backendId` de l'occulteur principal si recouvert, sinon 0. */
  occludedBy: number;
  /** L'atome lui-même (ou son calque) occulte-t-il des éléments dessous ? */
  occludesOthers: boolean;
  /** Propriétés optiques & psychophysiques. */
  optique: OptiqueAtome;
  /** Signaux d'interactivité physique (Blink `isClickable`, curseur, balises natives, listeners). */
  cursorPointer: boolean;
  isClickable: boolean;
  hasListener: boolean;
  /** `true` si `pointer-events: none` (calque click-through, ex. toast non bloquant). */
  pointerNone?: boolean;
  isNativeInput: boolean;
  isNativeButton: boolean;
  isNativeLink: boolean;
  isNativeSelect: boolean;
  isNativeCheckRadio: boolean;
  isEditable: boolean;
  checked: boolean | null;
  selected: boolean;
  disabled: boolean;
  expanded: boolean | null;
  required: boolean;
  /** `true` si `aria-invalid="true"`; `false` si `aria-invalid="false"` explicite; `undefined` sinon. */
  invalidExplicit?: boolean;
  invalid: boolean;
  /** Indice du conteneur visuel (`BoiteVisuelle.idx`) le plus serré qui l'englobe, ou -1. */
  boiteParente: number;
  /** Nombre d'enfants DOM approximatif (distingue une feuille d'un conteneur). */
  childCount: number;
  /** Id d'affichage Cyclade (rempli lors de la fusion avec Session, 0 sinon). */
  displayId: number;
  /** Profondeur d'iframe (absent/0 = document principal, 1..3 = iframe imbriquée). */
  frameDepth?: number;
  /** Identifiant Blink de la frame propriétaire si dans une iframe. */
  frameId?: string;
  /** Session CDP si l'atome vit dans une iframe cross-origine (OOPIF), absent sinon. */
  frameSessionId?: string;
  /** Origine de la frame (`same-origin` | `cross-origin`), absent sur le document principal. */
  frameOrigin?: 'same-origin' | 'cross-origin';
  /** `backendNodeId` de l'élément `<iframe>` hôte dans sa frame parente. */
  frameOwnerBackendId?: number;
  /** Décalage document `[originX, originY]` de l'iframe (permet d'aligner la sonde live OOPIF au pixel près). */
  frameOffset?: [number, number];
  /** Présent si l'atome vit dans un Shadow DOM auteur (`open` | `closed`). */
  inShadowDom?: 'open' | 'closed';
  /** Présent si l'atome vit à l'intérieur d'un `<form>` ancêtre. */
  inForm?: boolean;
  /** Bouton de soumission de formulaire (`<input type="submit">` ou `<button>` dans `<form>` hors `type="button|reset"`). */
  isSubmitButton?: boolean;
  /** Présent si la vérification optique sur pixels réels a neutralisé un texte camouflé (contraste nul). */
  opticallyInvisible?: boolean;
  /** Métadonnées d'identité DOM natives pour ancres stables `@handle` et pilotes (0 appel CDP en plus). */
  domName?: string;
  domId?: string;
  forAttr?: string;
  testId?: string;
  autocomplete?: string;
  inputMode?: string;
  minAttr?: string;
  maxAttr?: string;
  stepAttr?: string;
  ariaValuetext?: string;
  ariaValuenow?: string;
  ariaPressed?: boolean | null;
}

/** Enceinte visuelle réelle (carte, panneau de filtres, modale, formulaire, bandeau). */
export interface BoiteVisuelle {
  idx: number;
  backendId: number;
  tag: string;
  docRect: Rect;
  vpRect: Rect;
  paintOrder: number;
  zPlane: number;
  fixedOrSticky: boolean;
  fixedRootId: number;
  bg: Rgba;
  bgDelta: number;
  hasBorder: boolean;
  hasShadow: boolean;
  borderRadius: number;
  scrollable: boolean;
  isScrim: boolean;
  /** Boîte `position: absolute` opaque avec ombre/bordure (candidate popover/datepicker flottant au-dessus du flux). */
  isAbsolutePopover?: boolean;
  /** `true` si `pointer-events: none` (jamais un occulteur cliquable / modale bloquante). */
  pointerNone?: boolean;
  /** Rôle ARIA explicite de la boîte (`dialog`, `listbox`, `menu`, `status`, `alert`, …). */
  roleAttr?: string;
  /** `true` pour un toast / live-region non bloquant (`pointer-events: none` ou `role="status"`/`"log"`). */
  nonBlockingOverlay?: boolean;
  /** Session CDP si l'enceinte vit dans un iframe cross-origine (OOPIF), sinon absent. */
  frameSessionId?: string;
  /** Indices des atomes géométriquement contenus dans cette enceinte (même plan Z). */
  atomes: number[];
}

/** Résumé complet du champ physique 2D d'une page à un instant t. */
export interface ChampPhysique {
  vw: number;
  vh: number;
  scrollX: number;
  scrollY: number;
  docWidth: number;
  docHeight: number;
  /** Fond moyen de la page (composité sur blanc par défaut). */
  pageBg: Rgba;
  /** Tous les atomes visuels perceptibles du document. */
  atomes: AtomeVisuel[];
  /** Enceintes visuelles (Gestalt closure : boîtes, cartes, panneaux, modales). */
  boites: BoiteVisuelle[];
  /** Voile / backdrop détecté devant la page (`rgba(0,0,0,0.4)` couvrant l'écran). */
  scrim: BoiteVisuelle | null;
  /** Plans Z présents (triés du plus haut au plus bas, ex. [2, 1, 0]). */
  plansZ: number[];
  /** Télémétrie multi-frames & Shadow DOM extraite en une passe. */
  framesStats?: {
    nbDocuments: number;
    nbIframesSameOrigin: number;
    nbIframesCrossOrigin: number;
    nbAtomesIframe: number;
    nbAtomesShadowOpen: number;
    nbAtomesShadowClosed: number;
  };
  /** Télémétrie sécurité Parité Perceptuelle Humain ↔ IA (nœuds cachés/camouflés neutralisés). */
  security?: PerceptualSecurityStats;
  /** Temps de calcul de l'extraction (ms). */
  dureeMs: number;
}

// ── Psychophysique des couleurs (sRGB / WCAG 2.1 / distance perceptuelle) ───

const BLANC: Rgba = [255, 255, 255, 1];
const NOIR: Rgba = [0, 0, 0, 1];

function parseCssChannel(tok: string, maxVal: number): number {
  const t = tok.trim();
  if (!t || t === 'none') return 0;
  if (t.endsWith('%')) return (Number.parseFloat(t) || 0) * 0.01 * maxVal;
  return Number.parseFloat(t) || 0;
}

function parseCssAlpha(tok: string | undefined): number {
  if (!tok) return 1;
  const t = tok.trim();
  if (!t || t === 'none') return 0;
  const v = t.endsWith('%') ? (Number.parseFloat(t) || 0) * 0.01 : Number.parseFloat(t);
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
}

function parseCssAngleDeg(tok: string): number {
  const t = tok.trim().toLowerCase();
  if (!t || t === 'none') return 0;
  const v = Number.parseFloat(t) || 0;
  if (t.endsWith('rad')) return (v * 180) / Math.PI;
  if (t.endsWith('turn')) return v * 360;
  if (t.endsWith('grad')) return v * 0.9;
  return v;
}

function linearToSrgb255(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  const enc = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(enc * 255)));
}

function oklabToSrgbRgba(L: number, a: number, b: number, alpha: number): Rgba {
  // Exact Björn Ottosson Oklab → LMS → linear sRGB → sRGB conversion (CSS Color Level 4)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  const rLin = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  return [linearToSrgb255(rLin), linearToSrgb255(gLin), linearToSrgb255(bLin), alpha];
}

function labD50ToSrgbRgba(L: number, a: number, b: number, alpha: number): Rgba {
  // CIE Lab (D50) → XYZ D50 → Bradford → XYZ D65 → linear sRGB → sRGB (CSS Color Level 4)
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;
  const eps = 216 / 24389;
  const kappa = 24389 / 27;
  const xr = fx * fx * fx > eps ? fx * fx * fx : (116 * fx - 16) / kappa;
  const yr = L > kappa * eps ? fy * fy * fy : L / kappa;
  const zr = fz * fz * fz > eps ? fz * fz * fz : (116 * fz - 16) / kappa;
  const X50 = xr * 0.96422;
  const Y50 = yr * 1.0;
  const Z50 = zr * 0.82521;
  // Bradford D50 → D65
  const X65 = 0.9555766 * X50 - 0.0230393 * Y50 + 0.0631636 * Z50;
  const Y65 = -0.0282895 * X50 + 1.0099416 * Y50 + 0.0210077 * Z50;
  const Z65 = 0.0122982 * X50 - 0.0204830 * Y50 + 1.3299098 * Z50;
  const rLin = 3.2404542 * X65 - 1.5371385 * Y65 - 0.4985314 * Z65;
  const gLin = -0.9692660 * X65 + 1.8760108 * Y65 + 0.0415560 * Z65;
  const bLin = 0.0556434 * X65 - 0.2040259 * Y65 + 1.0572252 * Z65;
  return [linearToSrgb255(rLin), linearToSrgb255(gLin), linearToSrgb255(bLin), alpha];
}

function splitCssColorArgs(inner: string, expectedComps = 3): { comps: string[]; alphaTok?: string } {
  const slashIdx = inner.indexOf('/');
  const main = (slashIdx >= 0 ? inner.slice(0, slashIdx) : inner).trim();
  const alphaTok = slashIdx >= 0 ? inner.slice(slashIdx + 1).trim() : undefined;
  const comps = main.includes(',')
    ? main.split(',').map((s) => s.trim()).filter(Boolean)
    : main.split(/\s+/).filter(Boolean);
  if (!alphaTok && comps.length >= expectedComps + 1) {
    return { comps: comps.slice(0, expectedComps), alphaTok: comps[expectedComps] };
  }
  return { comps, alphaTok };
}

/**
 * Parse TOUTE couleur CSS Color Level 4 moderne (`rgb/rgba`, `hsl/hsla`, `hwb`,
 * `oklch`, `oklab`, `lab`, `lch`, `color(srgb|srgb-linear|display-p3|...)`, `#hex`, `transparent`).
 * Retourne `null` si la syntaxe est inconnue/composite (ex. `color-mix(...)`) afin que
 * l'appelant ne confonde JAMAIS une couleur moderne opaque avec `transparent` (`alpha = 0`) !
 */
export function parseCssColorOrNull(raw: string): Rgba | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s || s === 'none') return null;
  if (s === 'transparent') return [0, 0, 0, 0];

  // #rgb / #rgba / #rrggbb / #rrggbbaa
  if (s.startsWith('#')) {
    const h = s.slice(1);
    if (h.length === 3 || h.length === 4) {
      const r = Number.parseInt(h[0] + h[0], 16);
      const g = Number.parseInt(h[1] + h[1], 16);
      const b = Number.parseInt(h[2] + h[2], 16);
      const a = h.length === 4 ? Number.parseInt(h[3] + h[3], 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b, a];
    } else if (h.length === 6 || h.length === 8) {
      const r = Number.parseInt(h.slice(0, 2), 16);
      const g = Number.parseInt(h.slice(2, 4), 16);
      const b = Number.parseInt(h.slice(4, 6), 16);
      const a = h.length === 8 ? Number.parseInt(h.slice(6, 8), 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b, a];
    }
    return null;
  }

  const fnMatch = /^([a-z0-9-]+)\((.+)\)$/i.exec(s);
  if (!fnMatch) return null;
  const fn = fnMatch[1];
  const inner = fnMatch[2].trim();

  if (fn === 'rgb' || fn === 'rgba') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const r = Math.max(0, Math.min(255, parseCssChannel(comps[0], 255)));
    const g = Math.max(0, Math.min(255, parseCssChannel(comps[1], 255)));
    const b = Math.max(0, Math.min(255, parseCssChannel(comps[2], 255)));
    return [r, g, b, parseCssAlpha(alphaTok)];
  }

  if (fn === 'oklch') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const L = Math.max(0, Math.min(1, parseCssChannel(comps[0], 1)));
    const C = Math.max(0, parseCssChannel(comps[1], 0.4));
    const H = (parseCssAngleDeg(comps[2]) * Math.PI) / 180;
    return oklabToSrgbRgba(L, C * Math.cos(H), C * Math.sin(H), parseCssAlpha(alphaTok));
  }

  if (fn === 'oklab') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const L = Math.max(0, Math.min(1, parseCssChannel(comps[0], 1)));
    const a = parseCssChannel(comps[1], 0.4);
    const b = parseCssChannel(comps[2], 0.4);
    return oklabToSrgbRgba(L, a, b, parseCssAlpha(alphaTok));
  }

  if (fn === 'lab') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const L = Math.max(0, Math.min(100, parseCssChannel(comps[0], 100)));
    const a = parseCssChannel(comps[1], 125);
    const b = parseCssChannel(comps[2], 125);
    return labD50ToSrgbRgba(L, a, b, parseCssAlpha(alphaTok));
  }

  if (fn === 'lch') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const L = Math.max(0, Math.min(100, parseCssChannel(comps[0], 100)));
    const C = Math.max(0, parseCssChannel(comps[1], 150));
    const H = (parseCssAngleDeg(comps[2]) * Math.PI) / 180;
    return labD50ToSrgbRgba(L, C * Math.cos(H), C * Math.sin(H), parseCssAlpha(alphaTok));
  }

  if (fn === 'hsl' || fn === 'hsla') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const h = ((parseCssAngleDeg(comps[0]) % 360) + 360) % 360;
    const sat = Math.max(0, Math.min(1, parseCssChannel(comps[1], 1)));
    const lig = Math.max(0, Math.min(1, parseCssChannel(comps[2], 1)));
    const c = (1 - Math.abs(2 * lig - 1)) * sat;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = lig - c / 2;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255), parseCssAlpha(alphaTok)];
  }

  if (fn === 'hwb') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const h = ((parseCssAngleDeg(comps[0]) % 360) + 360) % 360;
    let w = Math.max(0, Math.min(1, parseCssChannel(comps[1], 1)));
    let bk = Math.max(0, Math.min(1, parseCssChannel(comps[2], 1)));
    if (w + bk > 1) { const sum = w + bk; w /= sum; bk /= sum; }
    const x = 1 - Math.abs(((h / 60) % 2) - 1);
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = 1; g = x; }
    else if (h < 120) { r = x; g = 1; }
    else if (h < 180) { g = 1; b = x; }
    else if (h < 240) { g = x; b = 1; }
    else if (h < 300) { r = x; b = 1; }
    else { r = 1; b = x; }
    const f = 1 - w - bk;
    return [Math.round((r * f + w) * 255), Math.round((g * f + w) * 255), Math.round((b * f + w) * 255), parseCssAlpha(alphaTok)];
  }

  if (fn === 'color') {
    const { comps, alphaTok } = splitCssColorArgs(inner, 4);
    if (comps.length < 4) return null;
    const space = comps[0];
    const c1 = parseCssChannel(comps[1], 1);
    const c2 = parseCssChannel(comps[2], 1);
    const c3 = parseCssChannel(comps[3], 1);
    const a = parseCssAlpha(alphaTok);
    if (space === 'srgb' || space === 'display-p3' || space === 'a98-rgb' || space === 'prophoto-rgb' || space === 'rec2020') {
      if (space === 'display-p3') {
        const toLin = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
        const rP = toLin(c1), gP = toLin(c2), bP = toLin(c3);
        const rLin = 1.2249401 * rP - 0.2249404 * gP;
        const gLin = -0.0420569 * rP + 1.0420571 * gP;
        const bLin = -0.0196376 * rP - 0.0786361 * gP + 1.0982735 * bP;
        return [linearToSrgb255(rLin), linearToSrgb255(gLin), linearToSrgb255(bLin), a];
      }
      return [Math.max(0, Math.min(255, Math.round(c1 * 255))), Math.max(0, Math.min(255, Math.round(c2 * 255))), Math.max(0, Math.min(255, Math.round(c3 * 255))), a];
    }
    if (space === 'srgb-linear') {
      return [linearToSrgb255(c1), linearToSrgb255(c2), linearToSrgb255(c3), a];
    }
    return null;
  }

  return null;
}

/** Parse toute couleur CSS Color Level 4 (`rgb`, `oklch`, `oklab`, `lab`, `lch`, `hsl`, `hwb`, `color(srgb|display-p3)`, `#hex`) ou `transparent`. */
export function parseRgba(raw: string): Rgba {
  return parseCssColorOrNull(raw) ?? [0, 0, 0, 0];
}

/** Composition Porter-Duff `fg` sur `bg` opaque. */
export function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const a = fg[3];
  if (a >= 0.999) return [fg[0], fg[1], fg[2], 1];
  if (a <= 0.001) return [bg[0], bg[1], bg[2], bg[3]];
  const inv = 1 - a;
  const outA = a + bg[3] * inv;
  if (outA <= 0.001) return [0, 0, 0, 0];
  return [
    (fg[0] * a + bg[0] * bg[3] * inv) / outA,
    (fg[1] * a + bg[1] * bg[3] * inv) / outA,
    (fg[2] * a + bg[2] * bg[3] * inv) / outA,
    outA,
  ];
}

function srgbLinear(c255: number): number {
  const c = c255 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Luminance relative WCAG 2.1 ∈ [0, 1]. */
export function relativeLuminance(c: Rgba): number {
  return 0.2126 * srgbLinear(c[0]) + 0.7152 * srgbLinear(c[1]) + 0.0722 * srgbLinear(c[2]);
}

/** Ratio de contraste WCAG ∈ [1, 21]. */
export function contrastRatio(c1: Rgba, c2: Rgba): number {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/** Distance perceptuelle pondérée (redmean) normalisée ∈ [0, 1]. */
export function colorDelta(c1: Rgba, c2: Rgba): number {
  const rmean = (c1[0] + c2[0]) * 0.5;
  const dr = c1[0] - c2[0];
  const dg = c1[1] - c2[1];
  const db = c1[2] - c2[2];
  const dist = Math.sqrt((2 + rmean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rmean) / 256) * db * db);
  return Math.min(1, dist / 765);
}

/** Conversion RGB → HSV (h ∈ [0..360), s ∈ [0..1], v ∈ [0..1]). */
function rgbToHsv(c: Rgba): [number, number, number] {
  const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  const s = max === 0 ? 0 : d / max;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, s, max];
}

/** Signaux chromatiques purs (zéro mot, zéro langue) : rouge / vert / couleur d'accent. */
export function chromaticSignals(fg: Rgba, bg: Rgba, ownBgAlpha: number, borderColor: Rgba, hasBorder: boolean): {
  redSalience: number;
  greenSalience: number;
  accentSalience: number;
} {
  const score = (c: Rgba, weight: number) => {
    const [h, s, v] = rgbToHsv(c);
    if (s < 0.25 || v < 0.2) return { red: 0, green: 0, accent: 0 };
    const sat = Math.min(1, (s - 0.2) / 0.65) * Math.min(1, (v - 0.15) / 0.6) * weight;
    const isRed = h <= 20 || h >= 338;
    const isGreen = h >= 85 && h <= 165;
    return {
      red: isRed ? sat : 0,
      green: isGreen ? sat : 0,
      accent: sat,
    };
  };
  const sFg = score(fg, 0.9);
  const sBg = ownBgAlpha > 0.35 ? score(bg, ownBgAlpha) : { red: 0, green: 0, accent: 0 };
  const sBd = hasBorder && borderColor[3] > 0.35 ? score(borderColor, 0.85) : { red: 0, green: 0, accent: 0 };
  return {
    redSalience: Math.min(1, Math.max(sFg.red, sBg.red, sBd.red)),
    greenSalience: Math.min(1, Math.max(sFg.green, sBg.green, sBd.green)),
    accentSalience: Math.min(1, Math.max(sBg.accent, sBd.accent * 0.8, sFg.accent * 0.6)),
  };
}

// ── Utilitaires géométriques ────────────────────────────────────────────────

export function rectArea(r: Rect): number {
  return Math.max(0, r[2]) * Math.max(0, r[3]);
}

export function intersectionArea(a: Rect, b: Rect): number {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  return x2 > x1 && y2 > y1 ? (x2 - x1) * (y2 - y1) : 0;
}

export function intersectRect(a: Rect, b: Rect): Rect | null {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  return x2 > x1 && y2 > y1 ? [x1, y1, x2 - x1, y2 - y1] : null;
}

export function rectContains(outer: Rect, inner: Rect, tol = 4): boolean {
  return (
    inner[0] >= outer[0] - tol &&
    inner[1] >= outer[1] - tol &&
    inner[0] + inner[2] <= outer[0] + outer[2] + tol &&
    inner[1] + inner[3] <= outer[1] + outer[3] + tol
  );
}

// ── Parsing colonnaire DOMSnapshot → ChampPhysique ──────────────────────────

const NATIVE_INPUT_TAGS = new Set(['INPUT', 'TEXTAREA']);
const NATIVE_CHECK_TYPES = new Set(['checkbox', 'radio']);
const NATIVE_BTN_INPUT_TYPES = new Set(['submit', 'button', 'reset', 'image']);
const CARD_TOOLTIP_NOT_DROPDOWN_RE = /(?:note de l['’][ée]tablissement|partenaire pr[ée]f[ée]r[ée]|quartier pl[ée]biscit[ée]|sauvegarder .+ dans une liste|d[ée]tails de l['’][ée]valuation|star rating|preferred partner)/i;
const IGNORED_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'META', 'LINK', 'HEAD', 'TITLE', 'TEMPLATE', 'BR', 'HR', 'WBR', 'SOURCE', 'TRACK', 'PARAM', 'COL', 'COLGROUP']);
const INTERACTIVE_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY', 'OPTION', 'LABEL']);
const INLINE_WRAP_TAGS = new Set(['A', 'SPAN', 'EM', 'STRONG', 'B', 'I', 'MARK', 'SMALL', 'CODE', 'ABBR', 'CITE', 'TIME', 'Q']);
const INLINE_TEXT_TAGS = new Set([
  'A', 'SPAN', 'EM', 'STRONG', 'B', 'I', 'U', 'S', 'CODE', 'SUP', 'SUB', 'SMALL', 'MARK',
  'ABBR', 'CITE', 'TIME', 'DATA', 'KBD', 'SAMP', 'VAR', 'Q', 'DFN', 'BDI', 'BDO', 'WBR',
  'BR', 'MATH', 'MI', 'MO', 'MN', 'MS', 'MTEXT', 'MROW', 'MSUP', 'MSUB', 'MFRAC',
]);
const PROSE_BLOCK_TAGS = new Set(['P', 'DD', 'BLOCKQUOTE', 'FIGCAPTION']);
const PROSE_CELL_TAGS = new Set(['LI', 'TD', 'DIV', 'ARTICLE', 'SECTION']);
const PROSE_STOP_TAGS = new Set(['NAV', 'HEADER', 'FOOTER', 'ASIDE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BUTTON', 'FORM']);
const EDITORIAL_HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
const CHEVRON_GLYPH_RE = /[▾⌄▼↕⌵⏷]/;
const BG_IMAGE_TAGS = new Set(['DIV', 'A', 'FIGURE', 'SECTION', 'SPAN', 'LI', 'ARTICLE', 'HEADER']);
const CLICK_ATTRS = new Set(['onclick', 'onmousedown', 'onpointerdown', 'jsaction', 'ng-click', '@click', 'v-on:click', 'data-action', 'data-onclick']);
const SCROLL_VALUES = new Set(['auto', 'scroll']);

const IMG_PLACEHOLDER_RE = /^(?:data:image\/(?:gif|svg)|javascript:|about:blank)|(?:^|\/)(?:blank|spacer|pixel|transparent|placeholder|loading|spinner|1x1|clear)\.(?:gif|png|jpg|jpeg|webp|svg)(?:[?#]|$)/i;
const DROPDOWN_DISCLOSURE_RE = /^(?:tout\s+afficher|afficher\s+(?:plus|moins|\/|tout)|masquer|voir\s+(?:plus|moins|tout)|show\s+(?:more|less|all)|hide|expand|collapse|read\s+more|en\s+savoir\s+plus|d[ée]plier|replier|plus\s+d['’]options|moins\s+d['’]options)/i;
const DROPDOWN_CUE_RE = /(?:^trier par\b|^sort by\b|\b\d{1,3} adultes?[ ·,]|\b\d{1,3} adults?[ ·,]|\b\d{1,3} langues?\b|\b\d{1,3} languages?\b|\b(?:langue|language|devise|currency|voyageurs?|guests?|passagers?|passengers?|choisir une langue|select (?:language|currency))\b|[▾⌄▼↕])/i;
const DROPDOWN_TESTID_RE = /(?:dropdown|sorter|occupancy|guests|select|picker|menu-trigger|currency|language)/i;

function estUrlImagePlaceholder(u: string): boolean {
  const s = u.trim();
  if (!s || s.length > 900) return true;
  if (IMG_PLACEHOLDER_RE.test(s)) return true;
  if (/^data:image\/[^;]+;base64,/i.test(s) && s.length < 220) return true;
  return false;
}

/** Sélectionne la meilleure URL d'un attribut `srcset` (privilégie 400w..1200w ou 2x plutôt que le premier thumbnail minuscule). */
function choisirMeilleurSrcset(srcset: string): string {
  if (!srcset) return '';
  const entries: Array<{ url: string; score: number }> = [];
  // Découpage robuste tolérant les virgules dans les URLs CDN (ex. Cloudinary `w_400,q_auto`) :
  // sépare sur `,` suivi d'un espace et d'une nouvelle URL (`http`, `/`, `data:` ou chemin sans espace)
  const parts = srcset.split(/,\s+(?=(?:https?:\/\/|\/\/|\/|[^,\s]+\.(?:jpe?g|png|webp|avif|gif)))/i);
  for (const rawPart of parts) {
    const tokens = rawPart.trim().split(/\s+/);
    const url = (tokens[0] || '').trim();
    if (!url || estUrlImagePlaceholder(url)) continue;
    const desc = (tokens[1] || '').toLowerCase();
    let score = 500;
    if (desc.endsWith('w')) {
      const w = Number.parseInt(desc, 10) || 0;
      if (w >= 400 && w <= 1200) score = 1000 - Math.abs(w - 720) * 0.5;
      else if (w > 1200) score = 700 - Math.min(300, (w - 1200) * 0.1);
      else score = w;
    } else if (desc.endsWith('x')) {
      const d = Number.parseFloat(desc) || 1;
      score = d >= 1.5 && d <= 2.5 ? 920 : 600 + d * 100;
    }
    entries.push({ url, score });
  }
  if (!entries.length) return '';
  entries.sort((a, b) => b.score - a.score);
  return entries[0].url;
}

/** Extrait l'URL réelle d'un style CSS `background-image: url("...")` (rejette dégradés & SVG icônes). */
function extraireBgImageUrl(raw: string): string {
  if (!raw || raw === 'none') return '';
  const low = raw.toLowerCase();
  const start = low.indexOf('url(');
  if (start < 0) return '';
  const end = raw.indexOf(')', start + 4);
  if (end < 0) return '';
  let u = raw.slice(start + 4, end).trim();
  if ((u.startsWith('"') && u.endsWith('"')) || (u.startsWith("'") && u.endsWith("'"))) {
    u = u.slice(1, -1).trim();
  }
  if (!u || estUrlImagePlaceholder(u) || /\.svg(?:[?#]|$)/i.test(u)) return '';
  return u;
}

/** Classifie la nature visuelle réelle d'une image par ses dimensions, ratio, rayon et indices d'URL/alt. */
function classifierMediaKind(imgSrc: string, nameHint: string, rect: Rect, borderRadius: number): MediaKind {
  const w = rect[2];
  const h = rect[3];
  const minDim = Math.min(w, h);
  const maxDim = Math.max(w, h);
  const aspect = maxDim / Math.max(1, minDim);
  const urlAlt = `${imgSrc} ${nameHint}`.toLowerCase();
  const isSvg = /\.svg(?:[?#]|$)/i.test(imgSrc);

  if (w < 44 || h < 44) return 'icon';
  if (isSvg && (w < 140 || h < 100)) {
    return /\b(?:logo|brand|wordmark)\b/.test(urlAlt) || (rect[1] < 110 && aspect >= 1.8) ? 'logo' : 'icon';
  }
  if (/\b(?:icon|sprite|flag|chevron|arrow|spinner|emoji|favicon|badge[-_]?icon)\b/.test(urlAlt) && maxDim <= 96) {
    return 'icon';
  }
  if (/\b(?:logo|brand|wordmark)\b/.test(urlAlt) || (rect[1] < 110 && h <= 64 && aspect >= 2.0 && w <= 280)) {
    return 'logo';
  }
  if (
    (borderRadius >= minDim * 0.42 && w <= 110 && h <= 110 && aspect <= 1.25) ||
    (/\b(?:avatar|profile[-_]?pic|userpic|gravatar)\b/.test(urlAlt) && maxDim <= 140)
  ) {
    return 'avatar';
  }
  if ((w >= 380 && h >= 200) || (w >= 260 && h >= 240 && rect[1] < 900)) return 'hero';
  if (aspect > 5.0 && minDim < 60) return 'icon';
  return 'photo';
}

function rareBoolSet(rb: unknown): Set<number> {
  const out = new Set<number>();
  const idx = (rb as { index?: unknown[] } | undefined)?.index;
  if (Array.isArray(idx)) for (const x of idx) if (typeof x === 'number') out.add(x);
  return out;
}

function rareStringMap(rs: unknown, strings: string[]): Map<number, string> {
  const out = new Map<number, string>();
  const r = rs as { index?: unknown[]; value?: unknown[] } | undefined;
  if (!Array.isArray(r?.index) || !Array.isArray(r?.value)) return out;
  for (let i = 0; i < r.index.length && i < r.value.length; i++) {
    const ni = r.index[i];
    const vi = r.value[i];
    if (typeof ni === 'number' && typeof vi === 'number' && typeof strings[vi] === 'string') {
      out.set(ni, strings[vi]);
    }
  }
  return out;
}

function rareIntMap(ri: unknown): Map<number, number> {
  const out = new Map<number, number>();
  const r = ri as { index?: unknown[]; value?: unknown[] } | undefined;
  if (!Array.isArray(r?.index) || !Array.isArray(r?.value)) return out;
  for (let i = 0; i < r.index.length && i < r.value.length; i++) {
    const ni = r.index[i];
    const vi = r.value[i];
    if (typeof ni === 'number' && typeof vi === 'number') {
      out.set(ni, vi);
    }
  }
  return out;
}

function pxNum(s: string): number {
  if (!s) return 0;
  const v = Number.parseFloat(s);
  return Number.isFinite(v) ? v : 0;
}

function parseFontWeight(s: string): number {
  if (!s) return 400;
  if (s === 'bold' || s === 'bolder') return 700;
  if (s === 'lighter') return 300;
  if (s === 'normal') return 400;
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) ? Math.max(100, Math.min(900, n)) : 400;
}

/** Snapshot `DOMSnapshot.captureSnapshot` d'une iframe cross-origine (OOPIF) rattachée à son `<iframe>` hôte. */
export interface OopifSnapshotInput {
  sessionId: string;
  frameId: string;
  ownerBackendId: number;
  /** Session CDP portant l'élément `<iframe>` hôte (`null`/absent = document principal). */
  ownerSessionId?: string | null;
  snap: unknown;
  dpr?: number;
  url?: string;
}

export interface OptionsPhysique {
  vw?: number;
  vh?: number;
  dpr?: number;
  scrollX?: number;
  scrollY?: number;
  /** backendNodeIds connus comme portant un listener JS réel (`DOMDebugger` ou Fiber). */
  listenerBackendIds?: ReadonlySet<number>;
  /** Snapshots d'iframes cross-origine (OOPIF) à fusionner dans les coordonnées globales 2D. */
  oopifSnapshots?: readonly OopifSnapshotInput[];
  /** Plafond d'atomes retenus (protège contre les DOM géants de 20 000 nœuds). */
  maxAtomes?: number;
}

interface RawNodeInfo {
  ni: number;
  bid: number;
  tag: string;
  inputType: string;
  roleAttr: string;
  text: string;
  nameHint: string;
  valeur: string;
  placeholder: string;
  href: string;
  imgSrc: string;
  hasBgImage?: boolean;
  mediaKind?: MediaKind;
  hasPopup: string;
  isDropdown: boolean;
  isInlineProseLink: boolean;
  isToggle: boolean;
  isTab: boolean;
  isImgLinkOnly: boolean;
  isProseBlock: boolean;
  proseParentBid: number;
  parentTextRatio: number;
  childLinkCount: number;
  hasChevronCue: boolean;
  hasRatingCue: boolean;
  isBreadcrumb: boolean;
  isMainContent: boolean;
  isClipped: boolean;
  clickPoint: [number, number];
  forAttr: string;
  idAttr: string;
  clickAttr: boolean;
  editable: boolean;
  disabled: boolean;
  required: boolean;
  /** `true` si `aria-invalid="true"`; `false` si `aria-invalid="false"` explicite; `undefined` sinon. */
  invalidExplicit?: boolean;
  invalid: boolean;
  checked: boolean | null;
  selected: boolean;
  expanded: boolean | null;
  docRect: Rect;
  vpRect: Rect;
  paintOrder: number;
  stackingContext: boolean;
  fixedOrSticky: boolean;
  fixedRootId: number;
  position: string;
  cursorPointer: boolean;
  pointerNone: boolean;
  scrollable: boolean;
  optique: OptiqueAtome;
  isClickable: boolean;
  hasListener: boolean;
  parentIdx: number;
  childCount: number;
  frameUid: number;
  frameDepth: number;
  frameId: string;
  frameSessionId: string | null;
  frameOrigin: 'main' | 'same-origin' | 'cross-origin';
  frameOwnerBackendId: number;
  frameOriginX: number;
  frameOriginY: number;
  inShadowDom?: 'open' | 'closed';
  shadowScope: number;
  labelledByAttr?: string;
  externalLabelBids?: number[];
  inForm: boolean;
  isSubmitButton: boolean;
  domName?: string;
  testId?: string;
  autocomplete?: string;
  inputMode?: string;
  minAttr?: string;
  maxAttr?: string;
  stepAttr?: string;
  ariaValuetext?: string;
  ariaValuenow?: string;
  ariaPressed?: boolean | null;
}

interface FrameExtractCtx {
  depth: number;
  originX: number;
  originY: number;
  clipRect: Rect | null;
  hostOpacity: number;
  hostBg: Rgba;
  hostFixedRootId: number;
  hostPaintOrder: number;
  sessionId: string | null;
  frameOrigin: 'main' | 'same-origin' | 'cross-origin';
  ownerBackendId: number;
  dpr: number;
  frameUid: number;
}

/**
 * Extrait le champ physique 2D complet d'un résultat brut `DOMSnapshot.captureSnapshot`
 * (y compris récursivement les `<iframe>` same-origin via `contentDocumentIndex`, les
 * OOPIFs cross-origine via `opts.oopifSnapshots`, et le Shadow DOM ouvert & fermé via `shadowRootType`).
 * Pur et déterministe (zéro Electron, testable directement en Node).
 */
export function extraireChampPhysique(snap: unknown, opts: OptionsPhysique = {}): ChampPhysique {
  const t0 = Date.now();
  const vw = opts.vw ?? 1280;
  const vh = opts.vh ?? 800;
  const dpr = (opts.dpr && opts.dpr > 0) ? opts.dpr : 1;
  const scrollX = opts.scrollX ?? 0;
  const scrollY = opts.scrollY ?? 0;
  const maxAtomes = opts.maxAtomes ?? 512;
  const listeners = opts.listenerBackendIds;

  const s = snap as { strings?: unknown[]; documents?: unknown[] };
  const mainStrings: string[] = Array.isArray(s?.strings) ? s.strings.map((x) => (typeof x === 'string' ? x : '')) : [];
  const mainDocs = Array.isArray(s?.documents) ? s.documents : [];
  const doc0 = mainDocs[0] as Record<string, unknown> | undefined;

  if (!doc0) {
    return { vw, vh, scrollX, scrollY, docWidth: vw, docHeight: vh, pageBg: BLANC, atomes: [], boites: [], scrim: null, plansZ: [0], dureeMs: Date.now() - t0 };
  }

  const vpArea = Math.max(1, vw * vh);
  const boites: BoiteVisuelle[] = [];
  let scrim: BoiteVisuelle | null = null;
  const preCandidates: RawNodeInfo[] = [];
  let docWidth = vw;
  let docHeight = vh;
  let rootPageBg: Rgba = BLANC;
  let nextFrameUid = 1;
  let nbDocuments = 0;
  let nbIframesSameOrigin = 0;
  let nbIframesCrossOrigin = 0;
  const security: PerceptualSecurityStats = {
    strippedHiddenNodes: 0,
    unicodeStrippedNodes: 0,
    pixelAuditedNodes: 0,
    reasons: {},
  };
  const countedHiddenNodes = new Set<string>();
  const recordHidden = (docKeyLocal: string, niLocal: number, reason: string): void => {
    const k = `${docKeyLocal}:${niLocal}`;
    if (countedHiddenNodes.has(k)) return;
    countedHiddenNodes.add(k);
    security.strippedHiddenNodes += 1;
    security.reasons[reason] = (security.reasons[reason] ?? 0) + 1;
  };
  const recordUnicodeStrip = (docKeyLocal: string, niLocal: number): void => {
    const k = `u:${docKeyLocal}:${niLocal}`;
    if (countedHiddenNodes.has(k)) return;
    countedHiddenNodes.add(k);
    security.unicodeStrippedNodes += 1;
    security.reasons.unicode_stego = (security.reasons.unicode_stego ?? 0) + 1;
  };

  // Index des OOPIFs cross-origine par `(ownerSessionId, ownerBackendId)` pour greffe multi-niveaux en O(1)
  const oopifByOwner = new Map<string, OopifSnapshotInput>();
  if (Array.isArray(opts.oopifSnapshots)) {
    for (const o of opts.oopifSnapshots) {
      if (o && o.sessionId && o.ownerBackendId > 0 && o.snap) {
        oopifByOwner.set(`${o.ownerSessionId ?? ''}:${o.ownerBackendId}`, o);
      }
    }
  }
  const visitedDocs = new Set<string>();
  const visitedOopifs = new Set<string>();

  const extractDoc = (docsArr: unknown[], docIdx: number, strings: string[], ctx: FrameExtractCtx): void => {
    const docKey = `${ctx.sessionId ?? 'main'}:${docIdx}`;
    if (visitedDocs.has(docKey) || ctx.depth > 3) return;
    const doc = docsArr[docIdx] as Record<string, unknown> | undefined;
    if (!doc) return;
    visitedDocs.add(docKey);
    nbDocuments++;

    const strAt = (idx: unknown): string => (typeof idx === 'number' && idx >= 0 && idx < strings.length ? strings[idx] : '');
    const frameId = strAt(doc.frameId);
    const frameScrollX = ctx.depth > 0 ? (Number(doc.scrollOffsetX) || 0) / ctx.dpr : 0;
    const frameScrollY = ctx.depth > 0 ? (Number(doc.scrollOffsetY) || 0) / ctx.dpr : 0;
    const poScale = ctx.depth > 0 ? Math.pow(1e-4, ctx.depth) : 1;

    const nodes = (doc.nodes ?? {}) as {
      parentIndex?: unknown[];
      nodeType?: unknown[];
      nodeName?: unknown[];
      nodeValue?: unknown[];
      backendNodeId?: unknown[];
      attributes?: unknown[];
      inputValue?: unknown;
      inputChecked?: unknown;
      optionSelected?: unknown;
      isClickable?: unknown;
      contentDocumentIndex?: unknown;
      shadowRootType?: unknown;
    };
    const layout = (doc.layout ?? {}) as {
      nodeIndex?: unknown[];
      styles?: unknown[];
      bounds?: unknown[];
      text?: unknown[];
      stackingContexts?: unknown;
      paintOrders?: unknown[];
    };

    const parentIndex = Array.isArray(nodes.parentIndex) ? nodes.parentIndex : [];
    const nodeType = Array.isArray(nodes.nodeType) ? nodes.nodeType : [];
    const nodeName = Array.isArray(nodes.nodeName) ? nodes.nodeName : [];
    const nodeValue = Array.isArray(nodes.nodeValue) ? nodes.nodeValue : [];
    const backendIds = Array.isArray(nodes.backendNodeId) ? nodes.backendNodeId : [];
    const attrsArr = Array.isArray(nodes.attributes) ? nodes.attributes : [];

    const clickableSet = rareBoolSet(nodes.isClickable);
    const hasLiveInputChecked = nodes.inputChecked !== undefined && nodes.inputChecked !== null;
    const checkedSet = rareBoolSet(nodes.inputChecked);
    const selectedSet = rareBoolSet(nodes.optionSelected);
    const inputValues = rareStringMap(nodes.inputValue, strings);
    const contentDocByNi = rareIntMap(nodes.contentDocumentIndex);
    const shadowTypeRaw = rareStringMap(nodes.shadowRootType, strings);

    const lNodeIndex = Array.isArray(layout.nodeIndex) ? layout.nodeIndex : [];
    const lStyles = Array.isArray(layout.styles) ? layout.styles : [];
    const lBounds = Array.isArray(layout.bounds) ? layout.bounds : [];
    const lText = Array.isArray(layout.text) ? layout.text : [];
    const lPaintOrders = Array.isArray(layout.paintOrders) ? layout.paintOrders : [];
    const stackingSet = rareBoolSet(layout.stackingContexts);

    const tagOf = (ni: number): string => strAt(nodeName[ni]).toUpperCase();
    const parentOf = (ni: number): number => {
      const p = parentIndex[ni];
      return typeof p === 'number' && p >= 0 && p !== ni ? p : -1;
    };

    // Propagation O(N) du Shadow DOM auteur (`open` / `closed` ; ignore `user-agent`) + scope exact du ShadowRoot
    const shadowMemo = new Map<number, 'open' | 'closed' | ''>();
    const shadowScopeMemo = new Map<number, number>();
    const shadowOf = (ni: number): 'open' | 'closed' | '' => {
      const c = shadowMemo.get(ni);
      if (c !== undefined) return c;
      shadowMemo.set(ni, '');
      const own = shadowTypeRaw.get(ni);
      if (own === 'open' || own === 'closed') {
        shadowMemo.set(ni, own);
        return own;
      }
      if (own === 'user-agent') return '';
      const p = parentOf(ni);
      const res = p >= 0 ? shadowOf(p) : '';
      shadowMemo.set(ni, res);
      return res;
    };
    const shadowScopeOf = (ni: number): number => {
      const c = shadowScopeMemo.get(ni);
      if (c !== undefined) return c;
      shadowScopeMemo.set(ni, -1);
      const own = shadowTypeRaw.get(ni);
      if (own !== 'open' && own !== 'closed') return -1;
      // Dans DOMSnapshot, `shadowRootType` est porté par CHAQUE descendant du Shadow DOM ;
      // le vrai scope d'un composant est son hôte racine (premier ancêtre hors Shadow DOM).
      const p = parentOf(ni);
      if (p < 0) return -1;
      const pOwn = shadowTypeRaw.get(p);
      const res = pOwn === 'open' || pOwn === 'closed' ? shadowScopeOf(p) : p;
      shadowScopeMemo.set(ni, res);
      return res;
    };

    // Comptage des enfants directs par nœud DOM + index ni → premier boxIndex + union des rectangles
    const childCounts = new Int32Array(backendIds.length);
    const directTextByParent = new Map<number, string[]>();
    for (let ni = 0; ni < parentIndex.length; ni++) {
      const p = parentOf(ni);
      if (p >= 0 && p < childCounts.length) {
        const nt = nodeType[ni];
        if (nt === 1) {
          childCounts[p]++;
          const ct = tagOf(ni);
          const curArr = directTextByParent.get(p);
          if (curArr && curArr.length > 0 && (ct === 'BR' || !INLINE_TEXT_TAGS.has(ct))) {
            curArr.push(' ');
          }
        } else if (nt === 3) {
          const txt = strAt(nodeValue[ni]).replace(/\s+/g, ' ');
          if (txt.trim().length > 0) {
            let arr = directTextByParent.get(p);
            if (!arr) { arr = []; directTextByParent.set(p, arr); }
            arr.push(txt);
          } else if (txt === ' ') {
            const curArr = directTextByParent.get(p);
            if (curArr && curArr.length > 0) curArr.push(' ');
          }
        }
      }
    }

    // Index ni → layout box info en coordonnées DOCUMENT PRINCIPAL (décalage iframe + scroll enfant déjà appliqués !)
    const niToBox = new Map<number, number>();
    const niRect = new Map<number, Rect>();
    const niFrags = new Map<number, Rect[]>();
    const niPaint = new Map<number, number>();
    const niLayoutText = new Map<number, string>();
    const niStack = new Set<number>();

    // Auto-calibration DPR physique Blink :
    // - En mode headful Retina/HiDPI, Blink peut renvoyer `layout.bounds` en pixels physiques (`2560×1600` vs `1280×800`, ratio ≈ 2) ;
    // - En mode headless émulé (`Emulation.setDeviceMetricsOverride` mobile `dpr=2`), Blink renvoie `layout.bounds`
    //   en pixels CSS (`390×844` vs `vw=390, vh=844`, ratio ≈ 1) malgré `window.devicePixelRatio === 2` !
    // Le `#document` (`LayoutView`) porte exactement `[0, 0, vw * blinkScale, vh * blinkScale]` → auto-calibration exacte dans les 2 sens.
    let docDpr = ctx.dpr;
    if (ctx.depth === 0 && lBounds.length > 0 && lNodeIndex.length > 0) {
      const n0 = typeof lNodeIndex[0] === 'number' ? (lNodeIndex[0] as number) : -1;
      const b0 = lBounds[0];
      if (n0 >= 0 && tagOf(n0) === '#DOCUMENT' && Array.isArray(b0) && b0.length >= 4) {
        const bw = Number(b0[2]) || 0;
        const bh = Number(b0[3]) || 0;
        if (bw > 0 && bh > 0 && vw > 0 && vh > 0) {
          const rx = bw / vw;
          const ry = bh / vh;
          if (rx >= 0.85 && ry >= 0.85 && rx <= 4.0 && ry <= 4.0 && Math.abs(rx - ry) < 0.08) {
            docDpr = (rx + ry) * 0.5;
          }
        }
      }
    }

    for (let bi = 0; bi < lNodeIndex.length; bi++) {
      const ni = typeof lNodeIndex[bi] === 'number' ? (lNodeIndex[bi] as number) : -1;
      if (ni < 0) continue;
      if (!niToBox.has(ni)) niToBox.set(ni, bi);
      if (stackingSet.has(bi)) niStack.add(ni);
      const po = typeof lPaintOrders[bi] === 'number' ? (lPaintOrders[bi] as number) : bi;
      const prevPo = niPaint.get(ni);
      if (prevPo === undefined || po > prevPo) niPaint.set(ni, po);
      const lt = strAt(lText[bi]).replace(/\s+/g, ' ').trim();
      if (lt) {
        const prev = niLayoutText.get(ni);
        niLayoutText.set(ni, prev ? `${prev} ${lt}` : lt);
      }
      const bb = lBounds[bi];
      if (Array.isArray(bb) && bb.length >= 4) {
        const r: Rect = [
          ctx.originX + (Number(bb[0]) || 0) / docDpr - frameScrollX,
          ctx.originY + (Number(bb[1]) || 0) / docDpr - frameScrollY,
          (Number(bb[2]) || 0) / docDpr,
          (Number(bb[3]) || 0) / docDpr,
        ];
      if (r[2] > 0 && r[3] > 0) {
        let frags = niFrags.get(ni);
        if (!frags) { frags = []; niFrags.set(ni, frags); }
        frags.push(r);
      }
      const prev = niRect.get(ni);
      if (prev && prev[2] > 0 && prev[3] > 0 && r[2] > 0 && r[3] > 0) {
        const x1 = Math.min(prev[0], r[0]);
        const y1 = Math.min(prev[1], r[1]);
        const x2 = Math.max(prev[0] + prev[2], r[0] + r[2]);
        const y2 = Math.max(prev[1] + prev[3], r[1] + r[3]);
        niRect.set(ni, [x1, y1, x2 - x1, y2 - y1]);
      } else if (!prev || (r[2] > 0 && r[3] > 0)) {
        niRect.set(ni, r);
      }
    }
  }

  // O(N) amortized: marks every DOM ancestor that has at least one rendered non-pseudo element descendant
  // so dead `display:none` subtrees (0 rendered descendants) are skipped in O(1), while `display:contents`
  // layoutless wrappers hosting rendered interactive descendants are always traversed.
  const hasRenderedElemDescendant = new Set<number>();
  for (const rni of niToBox.keys()) {
    if (nodeType[rni] !== 1 || tagOf(rni).startsWith('::')) continue;
    let p = parentOf(rni);
    while (p >= 0 && !hasRenderedElemDescendant.has(p)) {
      hasRenderedElemDescendant.add(p);
      p = parentOf(p);
    }
  }

  const styleAt = (ni: number, si: number): string => {
    const bi = niToBox.get(ni);
    if (bi === undefined) return '';
    const st = lStyles[bi];
    if (!Array.isArray(st)) return '';
    return strAt(st[si]);
  };

  // Géométrie exacte pour les liens/spans inline cassés sur 2+ lignes (ex. Wikipedia « bassin qui / porte son nom ») :
  // Blink peut émettre plusieurs fragments sur le nœud OU sur ses enfants `#text`, ou fusionner le `LayoutInline`
  // en un rectangle englobant pleine largeur de paragraphe. On resserre sur le plus grand fragment mono-ligne réel.
  const textChildrenByParent = new Map<number, number[]>();
  for (let ni = 0; ni < parentIndex.length; ni++) {
    if (nodeType[ni] !== 3) continue;
    const p = parentOf(ni);
    if (p >= 0) {
      let arr = textChildrenByParent.get(p);
      if (!arr) { arr = []; textChildrenByParent.set(p, arr); }
      arr.push(ni);
    }
  }
  for (const [ni, union] of niRect) {
    if (nodeType[ni] !== 1 || !INLINE_WRAP_TAGS.has(tagOf(ni))) continue;
    // Seul un élément réellement `display: inline` de hauteur ≥ 1,9×fontSize et large (> 180 px)
    // peut être un lien/span cassé sur 2+ lignes de prose (jamais un bouton `inline-flex`/`block` paddé !).
    if (styleAt(ni, 0) !== 'inline') continue;
    const fs = pxNum(styleAt(ni, 6)) || 14;
    if (union[3] < fs * 1.9 || union[2] <= 180) continue;

    // Collecter d'abord les fragments propres, puis ceux des enfants #text si disponibles
    const ownFrags = niFrags.get(ni) ?? [];
    const childFrags: Rect[] = [];
    for (const tc of textChildrenByParent.get(ni) ?? []) {
      const cf = niFrags.get(tc);
      if (cf) childFrags.push(...cf);
    }
    const frags = ownFrags.length >= 2 ? ownFrags : childFrags.length >= 2 ? childFrags : [];
    if (frags.length >= 2) {
      let sumArea = 0;
      let bestFrag = frags[0];
      let bestArea = -1;
      for (const f of frags) {
        const a = rectArea(f);
        sumArea += a;
        if (a > bestArea) { bestArea = a; bestFrag = f; }
      }
      if (sumArea > 0 && rectArea(union) > sumArea * 2.2) {
        niRect.set(ni, bestFrag);
        continue;
      }
    }
    // Repli Blink LayoutInline mono-boîte : lien `display: inline` cassé sur 2+ lignes dont le rectangle union
    // traverse toute la largeur du paragraphe (ex. Wikipedia « bassin qui \n porte son nom »)
    if (tagOf(ni) === 'A') {
      const dtLen = (directTextByParent.get(ni) ?? []).join('').replace(/\s+/g, ' ').trim().length;
      if (dtLen >= 4 && union[3] >= fs * 2.05 && union[2] > Math.max(220, dtLen * fs * 0.72)) {
        const lineH = Math.min(union[3] * 0.55, Math.max(fs * 1.25, 18));
        const estW = Math.min(union[2] * 0.55, Math.max(64, dtLen * fs * 0.38));
        niRect.set(ni, [union[0], union[1] + union[3] - lineH, estW, lineH]);
      }
    }
  }

  // Propagations mémorisées le long de parentIndex : opacité effective, fond composité, calque fixe
  const opacityMemo = new Map<number, number>();
  const effOpacity = (ni: number): number => {
    const c = opacityMemo.get(ni);
    if (c !== undefined) return c;
    opacityMemo.set(ni, ctx.hostOpacity);
    const raw = styleAt(ni, 2);
    const own = raw === '' ? 1 : Number.isFinite(Number.parseFloat(raw)) ? Math.max(0, Math.min(1, Number.parseFloat(raw))) : 1;
    const p = parentOf(ni);
    const eff = p >= 0 ? own * effOpacity(p) : own * ctx.hostOpacity;
    opacityMemo.set(ni, eff);
    return eff;
  };

  const bgMemo = new Map<number, Rgba>();
  const effBg = (ni: number): Rgba => {
    const c = bgMemo.get(ni);
    if (c !== undefined) return c;
    bgMemo.set(ni, ctx.hostBg);
    const p = parentOf(ni);
    const pBg = p >= 0 ? effBg(p) : ctx.hostBg;
    let own = parseRgba(styleAt(ni, 11));
    if (own[3] < 0.05) {
      const bgImg = styleAt(ni, 22);
      if (bgImg && bgImg.includes('gradient(')) {
        const stops = extractCssRgbaStops(bgImg);
        if (stops.length >= 2) {
          const s0 = parseRgba(stops[0]);
          const s1 = parseRgba(stops[stops.length - 1]);
          if (s0[3] >= 0.7 && s1[3] >= 0.7 && colorDelta(s0, s1) < 0.12) {
            own = [
              Math.round((s0[0] + s1[0]) * 0.5),
              Math.round((s0[1] + s1[1]) * 0.5),
              Math.round((s0[2] + s1[2]) * 0.5),
              Math.min(s0[3], s1[3]),
            ];
          }
        }
      }
    }
    const comp = compositeOver(own, pBg);
    bgMemo.set(ni, comp);
    return comp;
  };

  const fixedMemo = new Map<number, number>();
  const fixedRootOf = (ni: number): number => {
    // Spécification CSS : dans un `<iframe>` (`ctx.depth > 0`), un `position: fixed` interne est confiné
    // au cadre de l'iframe (ex. lecteur YouTube/Vimeo embarqué dans le flux) — il ne devient un calque
    // flottant global (`fixedRootId > 0`) QUE si l'iframe hôte lui-même est fixe (`ctx.hostFixedRootId > 0`) !
    if (ctx.depth > 0) return ctx.hostFixedRootId;
    const c = fixedMemo.get(ni);
    if (c !== undefined) return c;
    fixedMemo.set(ni, 0);
    const p = parentOf(ni);
    const up = p >= 0 ? fixedRootOf(p) : 0;
    if (up) { fixedMemo.set(ni, up); return up; }
    const tag = tagOf(ni);
    const pos = styleAt(ni, 4);
    const bid = typeof backendIds[ni] === 'number' ? (backendIds[ni] as number) : 0;
    // Seul `position: fixed` crée un calque flottant hors flux ; `sticky` coule dans le Plan 0
    // (évite de promouvoir un sommaire Wikipedia ou un rail de filtres sticky en OVERLAY).
    const res = pos === 'fixed' && tag !== 'HTML' && tag !== 'BODY' && bid > 0 ? bid : 0;
    fixedMemo.set(ni, res);
    return res;
  };

  // Fond global du document (BODY puis HTML, composité sur `ctx.hostBg`)
  let pageBg: Rgba = ctx.hostBg;
  let docSurfaceBg: Rgba = [0, 0, 0, 0];
  for (let ni = 0; ni < nodeName.length; ni++) {
    const t = tagOf(ni);
    if (t === 'BODY' || t === 'HTML') {
      const own = parseRgba(styleAt(ni, 11));
      if (own[3] > docSurfaceBg[3]) docSurfaceBg = own;
      if (own[3] > 0.5) { pageBg = compositeOver(own, ctx.hostBg); if (t === 'BODY') break; }
    }
  }
  if (ctx.depth === 0) rootPageBg = pageBg;
  // Si un iframe flottant (`position: fixed`) porte un fond opaque ou un voile/scrim sur son propre BODY/HTML
  // (ex. Sourcepoint CMP `<iframe style="position:fixed; inset:0">` avec `body { background: rgba(0,0,0,0.5) }` ou `#fff`),
  // l'enregistrer comme enceinte visuelle / scrim juste SOUS ses enfants pour calculer exactement l'occlusion de la page derrière !
  if (ctx.depth > 0 && ctx.hostFixedRootId > 0 && ctx.clipRect && docSurfaceBg[3] >= 0.15) {
    const cRect = ctx.clipRect;
    const cVp: Rect = [cRect[0] - scrollX, cRect[1] - scrollY, cRect[2], cRect[3]];
    const coversVp = intersectionArea(cVp, [0, 0, vw, vh]) / vpArea;
    const isScrim = coversVp >= 0.45 && docSurfaceBg[3] <= 0.92;
    const compSurf = compositeOver(docSurfaceBg, ctx.hostBg);
    const bSurf: BoiteVisuelle = {
      idx: boites.length,
      backendId: ctx.ownerBackendId,
      tag: 'IFRAME',
      docRect: cRect,
      vpRect: cVp,
      paintOrder: ctx.hostPaintOrder + 0.5 * poScale,
      zPlane: 0,
      fixedOrSticky: true,
      fixedRootId: ctx.hostFixedRootId,
      bg: compSurf,
      bgDelta: colorDelta(compSurf, ctx.hostBg),
      hasBorder: false,
      hasShadow: false,
      borderRadius: 0,
      scrollable: false,
      isScrim,
      ...(ctx.sessionId ? { frameSessionId: ctx.sessionId } : {}),
      atomes: [],
    };
    boites.push(bSurf);
    if (isScrim && (!scrim || bSurf.paintOrder > scrim.paintOrder)) scrim = bSurf;
  }

  // Texte agrégé d'un sous-arbre EN ORDRE DOM EXACT (nœuds #text et éléments inline entrelacés :
  // garantit qu'un `<p>Les <a>applications</a> couvrent…</p>` conserve l'ordre exact de lecture humaine !)
  const textCache = new Map<number, string>();
  const childrenByParent = new Map<number, number[]>();
  const orderedChildrenByParent = new Map<number, number[]>();
  for (let ni = 0; ni < parentIndex.length; ni++) {
    const nt = nodeType[ni];
    if (nt !== 1 && nt !== 3) continue;
    const p = parentOf(ni);
    if (p >= 0) {
      let oArr = orderedChildrenByParent.get(p);
      if (!oArr) { oArr = []; orderedChildrenByParent.set(p, oArr); }
      oArr.push(ni);
      if (nt === 1) {
        let arr = childrenByParent.get(p);
        if (!arr) { arr = []; childrenByParent.set(p, arr); }
        arr.push(ni);
      }
    }
  }
  // Détection d'ancêtre portant un `background-image` non uniforme (diffère vers la vérif pixels réels Couche 2 ;
  // un `linear-gradient` quasi-uniforme dont les stops sont à Δ < 0.12 est déjà résolu dans `effBg` en Couche 1 !)
  const isUniformGradient = (bi: string): boolean => {
    if (!bi || !bi.includes('gradient(') || bi.includes('url(')) return false;
    const stops = extractCssRgbaStops(bi);
    if (stops.length < 2) return false;
    const s0 = parseRgba(stops[0]);
    if (s0[3] < 0.7) return false;
    for (let si = 1; si < stops.length; si++) {
      const sc = parseRgba(stops[si]);
      if (sc[3] < 0.7 || colorDelta(s0, sc) >= 0.12) return false;
    }
    return true;
  };
  const bgImgAncMemo = new Map<number, boolean>();
  const hasBgImageAncestor = (ni: number): boolean => {
    const c = bgImgAncMemo.get(ni);
    if (c !== undefined) return c;
    bgImgAncMemo.set(ni, false);
    const bi = styleAt(ni, 22);
    if (bi && bi !== 'none' && !isUniformGradient(bi)) { bgImgAncMemo.set(ni, true); return true; }
    const p = parentOf(ni);
    const res = p >= 0 ? hasBgImageAncestor(p) : false;
    bgImgAncMemo.set(ni, res);
    return res;
  };

  // Index des surfaces média visibles (`IMG`/`VIDEO`/`CANVAS` ≥ 48×48) pour ne pas rejeter en Couche 1A
  // un texte légitime superposé sur une photo/vidéo (ex. texte blanc sur `<picture><img>` dans un hero split) —
  // la Parité Perceptuelle Couche 1B (pixels RGB réels) reste souveraine pour tout texte sur média !
  const visibleMediaSurfaces: Array<{ ni: number; rect: Rect; po: number }> = [];
  for (let mi = 0; mi < nodeName.length; mi++) {
    if (nodeType[mi] !== 1) continue;
    const mt = tagOf(mi);
    if (mt !== 'IMG' && mt !== 'VIDEO' && mt !== 'CANVAS') continue;
    const mr = niRect.get(mi);
    if (!mr || mr[2] < 48 || mr[3] < 48) continue;
    const md = styleAt(mi, 0);
    const mv = styleAt(mi, 1);
    if (md === 'none' || mv === 'hidden' || mv === 'collapse') continue;
    if (effOpacity(mi) < 0.15) continue;
    visibleMediaSurfaces.push({ ni: mi, rect: mr, po: niPaint.get(mi) ?? 0 });
  }
  const overlapsVisibleMediaBehind = (ni: number, rLocal: Rect | undefined): boolean => {
    if (!rLocal || visibleMediaSurfaces.length === 0) return false;
    const aArea = rectArea(rLocal);
    if (aArea <= 0) return false;
    const myPo = niPaint.get(ni) ?? 0;
    for (let k = 0; k < visibleMediaSurfaces.length; k++) {
      const m = visibleMediaSurfaces[k];
      if (m.ni === ni || m.po > myPo) continue;
      if (intersectionArea(rLocal, m.rect) >= aArea * 0.4) return true;
    }
    return false;
  };

  // Propagation ancêtre des propriétés CSS non-héritées masquantes (`clip-path`, `clip`, `filter`, `transform`, `content-visibility`, `mask-image`)
  const ancHideMemo = new Map<number, string | null>();
  const ancestorVisualHideReason = (ni: number): string | null => {
    const c = ancHideMemo.get(ni);
    if (c !== undefined) return c;
    ancHideMemo.set(ni, null); // coupe-cycle
    let reason: string | null = null;
    if (styleAt(ni, 35) === 'hidden') reason = 'content_visibility_hidden';
    else if (isCssFilterHidden(styleAt(ni, 30))) reason = 'filter_hidden';
    else if (isCssClipHidden(styleAt(ni, 27), styleAt(ni, 28))) reason = 'clip_hidden';
    else if (isCssTransformHidden(styleAt(ni, 33))) reason = 'transform_hidden';
    else if (isCssMaskHidden(styleAt(ni, 34))) reason = 'mask_hidden';
    if (!reason) {
      const p = parentOf(ni);
      if (p >= 0 && tagOf(p) !== 'HTML') {
        reason = ancestorVisualHideReason(p);
      }
    }
    ancHideMemo.set(ni, reason);
    return reason;
  };

  // Parité Perceptuelle Couche 1A : détecte si le texte d'un nœud est invisible à l'œil humain
  const perceptualHideReason = (ni: number): string | null => {
    const disp = styleAt(ni, 0);
    const vis = styleAt(ni, 1);
    if (disp === 'none' || vis === 'hidden' || vis === 'collapse') return 'css_hidden';
    const opLocal = effOpacity(ni);
    if (opLocal < 0.18) return 'low_opacity';
    const ancReason = ancestorVisualHideReason(ni);
    if (ancReason) return ancReason;
    const rawFs = styleAt(ni, 6);
    if (rawFs) {
      const fs = pxNum(rawFs);
      if (fs < 6) return 'micro_font';
    }
    if (isTextIndentOffscreen(styleAt(ni, 29))) return 'text_indent_offscreen';
    const rLocal = niRect.get(ni);
    if (rLocal) {
      if (rLocal[0] + rLocal[2] <= -50 || rLocal[1] + rLocal[3] <= -50 || rLocal[0] >= Math.max(vw * 4, 4000)) {
        return 'offscreen_pos';
      }
      const oxL = styleAt(ni, 19);
      const oyL = styleAt(ni, 20);
      const isClipping = oxL === 'hidden' || oyL === 'hidden' || oxL === 'clip' || oyL === 'clip';
      if ((rLocal[2] <= 2 || rLocal[3] <= 2) && (isClipping || rLocal[2] <= 1 || rLocal[3] <= 1)) {
        return 'collapsed_box';
      }
    }
    const tLocal = tagOf(ni);
    const rawFill =
      tLocal === 'TEXT' || tLocal === 'TSPAN'
        ? styleAt(ni, 36) || styleAt(ni, 10)
        : styleAt(ni, 31) || styleAt(ni, 10);
    if (rawFill) {
      const fgR = parseCssColorOrNull(rawFill);
      if (fgR !== null) {
        if (fgR[3] < 0.20 || opLocal * fgR[3] < 0.20) return 'transparent_color';
        const bgC = effBg(ni);
        const blend = (styleAt(ni, 32) || '').trim().toLowerCase();
        if (blend && blend !== 'normal') {
          const bgLum = relativeLuminance(bgC);
          if ((blend === 'lighten' || blend === 'screen' || blend === 'color-dodge') && bgLum >= 0.9) {
            return 'blend_hidden';
          }
          if ((blend === 'darken' || blend === 'multiply' || blend === 'color-burn') && bgLum <= 0.05) {
            return 'blend_hidden';
          }
          if ((blend === 'difference' || blend === 'exclusion') && colorDelta(compositeOver(fgR, bgC), bgC) < 0.08) {
            return 'blend_hidden';
          }
        }
        if (!hasBgImageAncestor(ni)) {
          const fgC = compositeOver(fgR, bgC);
          if (contrastRatio(fgC, bgC) < 1.35 && colorDelta(fgC, bgC) < 0.08 && !overlapsVisibleMediaBehind(ni, rLocal)) {
            return 'low_contrast_css';
          }
        }
      }
    }
    return null;
  };

  const MAX_SUBTREE_DEPTH = 12;
  const subtreeText = (ni: number, depth = 0, insideVisibleInteractive = false): string => {
    if (depth > MAX_SUBTREE_DEPTH) return '';
    const cacheKey = insideVisibleInteractive ? ni : -(ni + 1);
    const cached = textCache.get(cacheKey);
    if (cached !== undefined) return cached;

    const hideReason = perceptualHideReason(ni);
    const allowShortSrOnly =
      insideVisibleInteractive &&
      depth > 0 &&
      (hideReason === 'clip_hidden' || hideReason === 'collapsed_box' || hideReason === 'offscreen_pos');

    if (hideReason && !allowShortSrOnly) {
      if (hideReason !== 'css_hidden') {
        // Ne comptabilise que les nœuds contenant réellement du texte caché (ignore les wrappers décoratifs vides)
        const hasOwnText = (directTextByParent.get(ni)?.length ?? 0) > 0;
        if (hasOwnText) recordHidden(docKey, ni, hideReason);
      }
      textCache.set(cacheKey, '');
      return '';
    }

    const parentDisp = styleAt(ni, 0);
    const parentIsFlexOrGrid = parentDisp.includes('flex') || parentDisp.includes('grid');
    type TextPiece = { raw: string; isInline: boolean; rect?: Rect; fontSize?: number };
    const pieces: TextPiece[] = [];
    const ordered = orderedChildrenByParent.get(ni);
    const elemKids = childrenByParent.get(ni);
    const t = tagOf(ni);
    const rSelf = niRect.get(ni);
    const selfVisibleInteractive =
      insideVisibleInteractive ||
      ((INTERACTIVE_TAGS.has(t) || t === 'BUTTON' || t === 'A') &&
        Boolean(rSelf && rSelf[2] >= 12 && rSelf[3] >= 12) &&
        effOpacity(ni) >= 0.15);
    const kidsAllInline =
      Boolean(elemKids && elemKids.length > 0 && elemKids.length <= 256) &&
      elemKids!.every((k) => {
        const kt = tagOf(k);
        return INLINE_TEXT_TAGS.has(kt) || kt.startsWith('MJX-');
      });
    const maxElemKids = kidsAllInline
      ? 256
      : (PROSE_BLOCK_TAGS.has(t) || EDITORIAL_HEADING_TAGS.has(t) || t === 'PRE' || t === 'CODE' ? 96 : 24);
    const walkElems = !elemKids || elemKids.length <= maxElemKids;
    let hitDepthCap = false;
    if (ordered) {
      for (const k of ordered) {
        if (nodeType[k] === 3) {
          const san = sanitizePerceptualText(strAt(nodeValue[k]));
          if (san.stripped) recordUnicodeStrip(docKey, ni);
          const raw = san.clean.replace(/\s+/g, ' ');
          if (raw) pieces.push({ raw, isInline: !parentIsFlexOrGrid });
        } else if (walkElems) {
          const ktTag = tagOf(k);
          if (ktTag === 'BR') {
            pieces.push({ raw: ' ', isInline: false });
            continue;
          }
          if (IGNORED_TAGS.has(ktTag)) {
            const kr = niRect.get(k);
            if (kr && kr[2] >= 4 && kr[3] >= 4) pieces.push({ raw: ' ', isInline: false });
            continue;
          }
          if (depth + 1 > MAX_SUBTREE_DEPTH) {
            hitDepthCap = true;
            continue;
          }
          const childDisp = styleAt(k, 0);
          const childIsInline =
            !parentIsFlexOrGrid &&
            (childDisp === 'inline' || (!childDisp && INLINE_TEXT_TAGS.has(ktTag)));
          const kt = subtreeText(k, depth + 1, selfVisibleInteractive);
          if (kt) {
            // Preserve whether child element's inner DOM starts/ends with whitespace
            const childOrdered = orderedChildrenByParent.get(k);
            let leadingSp = false;
            let trailingSp = false;
            if (childOrdered && childOrdered.length > 0) {
              const firstK = childOrdered[0];
              const lastK = childOrdered[childOrdered.length - 1];
              if (nodeType[firstK] === 3 && /^\s/.test(strAt(nodeValue[firstK]))) leadingSp = true;
              if (nodeType[lastK] === 3 && /\s$/.test(strAt(nodeValue[lastK]))) trailingSp = true;
            }
            const rawChild = `${leadingSp ? ' ' : ''}${kt}${trailingSp ? ' ' : ''}`;
            const childFs = pxNum(styleAt(k, 6));
            pieces.push({
              raw: rawChild,
              isInline: childIsInline,
              rect: niRect.get(k),
              ...(childFs > 0 ? { fontSize: childFs } : {}),
            });
          } else {
            const kr = niRect.get(k);
            if (kr && kr[2] >= 4 && kr[3] >= 4) pieces.push({ raw: ' ', isInline: false });
          }
        }
      }
    }
    let acc = '';
    let prevPiece: TextPiece | null = null;
    for (let pi = 0; pi < pieces.length; pi++) {
      const p = pieces[pi];
      if (!acc) {
        acc = p.raw;
        prevPiece = p;
        continue;
      }
      // Universal optical superscript-price decimal separator: when an integer whole-price span (`24`, 28px)
      // is immediately followed by a smaller raised 2-digit fractional span (`99`, 13px superscript) next to
      // a visible currency symbol (`€`/`$`/`£`/...) and the site hid the decimal glyph visually, restore `,`/`.`
      // purely from visible typography (zero reads of hidden DOM text, 100% Anti-IPI immune).
      const pTrim = p.raw.trim();
      let insertedSuperscriptSep = false;
      if (
        p.isInline &&
        prevPiece?.isInline &&
        prevPiece.rect &&
        p.rect &&
        prevPiece.fontSize &&
        p.fontSize &&
        /^\d{2}$/.test(pTrim) &&
        /\d$/.test(acc) &&
        !/\d[.,]\d{1,2}$/.test(acc) &&
        p.fontSize <= prevPiece.fontSize * 0.75 &&
        p.rect[1] + p.rect[3] <= prevPiece.rect[1] + prevPiece.rect[3] - Math.max(3, prevPiece.rect[3] * 0.18)
      ) {
        const dxSup = p.rect[0] - (prevPiece.rect[0] + prevPiece.rect[2]);
        if (dxSup >= -4 && dxSup <= 14) {
          const prefixCur = /([$€£¥₩₹])[\d\s.,]{0,24}\d$/.exec(acc.slice(-32))?.[1] ?? '';
          let nextNonEmpty = '';
          for (let pj = pi + 1; pj < pieces.length; pj++) {
            const nt = pieces[pj].raw.trim();
            if (nt) {
              nextNonEmpty = nt;
              break;
            }
          }
          const postfixCur = /^([$€£¥₩₹])/.exec(nextNonEmpty)?.[1] ?? '';
          const curSym = postfixCur || prefixCur;
          if (curSym) {
            const sep = curSym === '€' ? ',' : '.';
            acc += sep + pTrim;
            insertedSuperscriptSep = true;
          }
        }
      }
      if (insertedSuperscriptSep) {
        prevPiece = p;
        continue;
      }
      const alreadyHasSpace = /\s$/.test(acc) || /^\s/.test(p.raw);
      if (alreadyHasSpace) {
        acc += p.raw;
      } else if (!p.isInline || (prevPiece && !prevPiece.isInline)) {
        acc += ' ' + p.raw;
      } else if (prevPiece?.rect && p.rect) {
        const dx = p.rect[0] - (prevPiece.rect[0] + prevPiece.rect[2]);
        const dy = Math.abs(p.rect[1] - prevPiece.rect[1]);
        const minH = Math.min(prevPiece.rect[3], p.rect[3]);
        if (dx >= 3 || dy >= Math.max(6, minH * 0.6)) {
          acc += ' ' + p.raw;
        } else {
          acc += p.raw;
        }
      } else {
        // Adjacent inline text/span nodes with zero whitespace in the DOM (e.g. React `créateur{n>1?'s':''}`)
        acc += p.raw;
      }
      prevPiece = p;
    }
    // Linear O(N) whitespace + punctuation normalization (zero regex backtracking)
    const collapsed = acc.trim().split(/\s+/).join(' ');
    let normalized = '';
    for (let ci = 0; ci < collapsed.length && normalized.length < 2400; ci++) {
      const ch = collapsed[ci];
      if (ch === ' ') {
        const next = collapsed[ci + 1];
        const prev = normalized[normalized.length - 1];
        if (next === ',' || next === '.' || next === ';' || next === ':' || next === '!' || next === '?' || next === ')' || next === ']') {
          continue;
        }
        if (prev === '(' || prev === '[' || prev === '«') {
          continue;
        }
      }
      normalized += ch;
    }
    const res = normalized;

    // Exception accessibilité stricte : un `.sr-only` dans un bouton visible n'est autorisé QUE s'il est court (≤ 48 car., sans prose multi-phrases)
    if (allowShortSrOnly) {
      if (res.length > 48 || /[.!?]\s+\S/.test(res)) {
        if (res.length > 0) recordHidden(docKey, ni, 'sr_only_prose_hidden');
        textCache.set(cacheKey, '');
        return '';
      }
    }
    if (!hitDepthCap && depth <= 4) {
      textCache.set(cacheKey, res);
    }
    return res;
  };

  const parseAttrs = (ni: number) => {
    const raw = attrsArr[ni];
    const out: Record<string, string> = {};
    if (Array.isArray(raw)) {
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const k = strAt(raw[i]).toLowerCase();
        if (k) out[k] = strAt(raw[i + 1]);
      }
    }
    return out;
  };

  // Pré-calcul mémorisé des contextes ancêtres : <main>/<article>, breadcrumb, et rognage `overflow: hidden|clip`
  const mainCtxMemo = new Map<number, boolean>();
  const isInsideMainContent = (ni: number): boolean => {
    const c = mainCtxMemo.get(ni);
    if (c !== undefined) return c;
    mainCtxMemo.set(ni, false);
    const t = tagOf(ni);
    if (t === 'NAV' || t === 'HEADER' || t === 'FOOTER' || t === 'ASIDE') return false;
    if (t === 'MAIN' || t === 'ARTICLE') { mainCtxMemo.set(ni, true); return true; }
    const p = parentOf(ni);
    const res = p >= 0 ? isInsideMainContent(p) : false;
    mainCtxMemo.set(ni, res);
    return res;
  };

  const formCtxMemo = new Map<number, boolean>();
  const isInsideForm = (ni: number): boolean => {
    const c = formCtxMemo.get(ni);
    if (c !== undefined) return c;
    formCtxMemo.set(ni, false);
    const t = tagOf(ni);
    if (t === 'BODY' || t === 'HTML') return false;
    if (t === 'FORM') { formCtxMemo.set(ni, true); return true; }
    const p = parentOf(ni);
    const res = p >= 0 ? isInsideForm(p) : false;
    formCtxMemo.set(ni, res);
    return res;
  };

  const breadcrumbMemo = new Map<number, boolean>();
  const isInsideBreadcrumb = (ni: number): boolean => {
    const c = breadcrumbMemo.get(ni);
    if (c !== undefined) return c;
    breadcrumbMemo.set(ni, false);
    const a = parseAttrs(ni);
    const hint = `${a['aria-label'] || ''} ${a.class || ''} ${a.id || ''} ${a.itemprop || ''}`.toLowerCase();
    if (/breadcrumb|ariane/.test(hint)) { breadcrumbMemo.set(ni, true); return true; }
    const p = parentOf(ni);
    const res = p >= 0 ? isInsideBreadcrumb(p) : false;
    breadcrumbMemo.set(ni, res);
    return res;
  };

  // Vérifie si un élément est 100 % rogné hors d'un ancêtre `overflow: hidden|clip` (ou `auto|scroll` dans un calque fixe / iframe)
  const checkAncestorOverflowClip = (ni: number, rect: Rect, pos: string, clipScrollable: boolean): { hidden: boolean; clipped: boolean } => {
    if (pos === 'fixed') return { hidden: false, clipped: false };
    let cur = parentOf(ni);
    let sawContainingBlock = pos !== 'absolute';
    let clipped = false;
    const visited = new Set<number>();
    for (let d = 0; d < 64 && cur >= 0; d++) {
      if (visited.has(cur)) break;
      visited.add(cur);
      const ct = tagOf(cur);
      if (ct === 'BODY' || ct === 'HTML') break;
      const cPos = styleAt(cur, 4);
      if (!sawContainingBlock && cPos && cPos !== 'static') sawContainingBlock = true;
      if (sawContainingBlock) {
        const ox = styleAt(cur, 19);
        const oy = styleAt(cur, 20);
        const clipX = ox === 'hidden' || ox === 'clip' || (clipScrollable && (ox === 'auto' || ox === 'scroll'));
        const clipY = oy === 'hidden' || oy === 'clip' || (clipScrollable && (oy === 'auto' || oy === 'scroll'));
        if (clipX || clipY) {
          const cr = niRect.get(cur);
          if (cr) {
            if ((clipX && cr[2] <= 2) || (clipY && cr[3] <= 2)) return { hidden: true, clipped: true };
            if (cr[2] > 2 && cr[3] > 2) {
              const x1 = clipX ? Math.max(rect[0], cr[0]) : rect[0];
              const x2 = clipX ? Math.min(rect[0] + rect[2], cr[0] + cr[2]) : rect[0] + rect[2];
              const y1 = clipY ? Math.max(rect[1], cr[1]) : rect[1];
              const y2 = clipY ? Math.min(rect[1] + rect[3], cr[1] + cr[3]) : rect[1] + rect[3];
              const visW = Math.max(0, x2 - x1);
              const visH = Math.max(0, y2 - y1);
              if (visW < 1.5 || visH < 1.5) return { hidden: true, clipped: true };
              if (visW * visH < rectArea(rect) * 0.92) clipped = true;
            }
          }
        }
      }
      // Spécification CSS Positioning : un ancêtre `position: fixed` échappe à tout `overflow: hidden` situé AU-DESSUS de lui
      // (ex. modale consentement Google montée dans un conteneur hôte `height: 0; overflow: hidden`).
      if (cPos === 'fixed') break;
      cur = parentOf(cur);
    }
    return { hidden: false, clipped };
  };

  // Compte rapide des liens <a> enfants directs/proches d'un bloc éditorial + détection petite icône SVG chevron à droite (zéro-ARIA)
  const countChildLinks = (ni: number): number => {
    const kids = childrenByParent.get(ni);
    if (!kids) return 0;
    let cnt = 0;
    for (const k of kids) {
      if (tagOf(k) === 'A') cnt++;
      else {
        const gk = childrenByParent.get(k);
        if (gk && gk.length <= 6) {
          for (const g of gk) if (tagOf(g) === 'A') cnt++;
        }
      }
    }
    return cnt;
  };
  const hasRightSmallIconChild = (ni: number, rect: Rect): boolean => {
    if (rect[2] < 36 || rect[3] > 68) return false;
    const kids = childrenByParent.get(ni);
    if (!kids || kids.length === 0 || kids.length > 8) return false;
    const rightZone = rect[0] + rect[2] * 0.55;
    for (const k of kids) {
      const kt = tagOf(k);
      if (kt === 'SVG' || kt === 'I' || kt === 'SPAN') {
        const kr = niRect.get(k);
        if (kr && kr[2] >= 6 && kr[2] <= 24 && kr[3] >= 6 && kr[3] <= 24 && kr[0] >= rightZone) {
          if (kt === 'SVG' || !(directTextByParent.get(k)?.length)) return true;
        }
      }
    }
    return false;
  };

  // Passe 1 : collecter les cases/radios cachées (ex. left:-9999px) liées à un <label for="id">
  // + collecter les <source srcset> enfants de <picture> et les href d'ancêtres <a> pour les <img> cliquables.
  const hiddenInputsById = new Map<string, { bid: number; inputType: string; checked: boolean; disabled: boolean; required: boolean; nameHint: string; isDropdownHint: boolean }>();
  const hiddenInputByParent = new Map<number, { bid: number; inputType: string; checked: boolean; disabled: boolean; required: boolean; nameHint: string; isDropdownHint: boolean }>();

  // Index <picture> → meilleure URL <source srcset> + <video> → <source src> + <a> → href pour les <img> enfants
  const pictureSrcByNi = new Map<number, string>();
  const videoSrcByNi = new Map<number, string>();
  const anchorHrefByNi = new Map<number, string>();
  for (let ni = 0; ni < nodeName.length; ni++) {
    if (nodeType[ni] !== 1) continue;
    const t = tagOf(ni);
    if (t === 'SOURCE') {
      const p = parentOf(ni);
      if (p >= 0 && tagOf(p) === 'PICTURE' && !pictureSrcByNi.has(p)) {
        const a = parseAttrs(ni);
        const best = choisirMeilleurSrcset(a['data-srcset'] || a.srcset || '') || (a.src && !estUrlImagePlaceholder(a.src) ? a.src : '');
        if (best) pictureSrcByNi.set(p, best);
      } else if (p >= 0 && tagOf(p) === 'VIDEO' && !videoSrcByNi.has(p)) {
        const a = parseAttrs(ni);
        const vSrc = (a.src || a['data-src'] || '').trim();
        if (vSrc && !/^javascript:/i.test(vSrc) && !estUrlImagePlaceholder(vSrc)) {
          videoSrcByNi.set(p, vSrc.slice(0, 600));
        }
      }
    } else if (t === 'A') {
      const a = parseAttrs(ni);
      const hRaw = (a.href || '').trim();
      if (hRaw && !hRaw.startsWith('#') && !/^javascript:/i.test(hRaw)) {
        anchorHrefByNi.set(ni, hRaw.slice(0, 300));
      }
    }
  }

  const findAncestorAnchorHref = (ni: number): string => {
    let cur = parentOf(ni);
    for (let depth = 0; depth < 3 && cur >= 0; depth++) {
      const h = anchorHrefByNi.get(cur);
      if (h) return h;
      cur = parentOf(cur);
    }
    return '';
  };

  const raws: RawNodeInfo[] = [];
  const inlineRichTableCellNis = new Set<number>();
  const childFramesToWalk: Array<() => void> = [];

  for (let ni = 0; ni < nodeName.length; ni++) {
    if (nodeType[ni] !== 1) continue;
    const tag = tagOf(ni);
    if (!tag || IGNORED_TAGS.has(tag) || tag === 'HTML' || tag === 'BODY') continue;
    const bid = typeof backendIds[ni] === 'number' ? (backendIds[ni] as number) : 0;
    if (bid <= 0) continue;

    const attrs = parseAttrs(ni);
    const inputType = (attrs.type || '').toLowerCase();
    const rawDocRect = niRect.get(ni);
    const disp = styleAt(ni, 0);
    const vis = styleAt(ni, 1);
    const op = effOpacity(ni);
    const clsAttr = (attrs.class || '').toLowerCase();
    const hasPopup = (attrs['aria-haspopup'] || '').toLowerCase();
    const isDropdownCheckHack =
      tag === 'INPUT' &&
      NATIVE_CHECK_TYPES.has(inputType) &&
      (/dropdown|menu[-_]?toggle|popover|lang[-_]?switch/i.test(clsAttr) || Boolean(hasPopup));

    // Case/radio native cachée visuellement mais vivante pour un <label> ou portant son propre aria-label (ex. Booking/Radix/Tailwind opacity:0)
    const hiddenVisual = !rawDocRect || rawDocRect[2] < 2 || rawDocRect[3] < 2 || rawDocRect[0] + rawDocRect[2] <= -50 || rawDocRect[1] + rawDocRect[3] <= -50 || disp === 'none' || vis === 'hidden' || op < 0.02;
    const isProxyCheckWithLabel =
      tag === 'INPUT' &&
      NATIVE_CHECK_TYPES.has(inputType) &&
      disp !== 'none' &&
      Boolean(rawDocRect) &&
      rawDocRect![2] > 0 &&
      rawDocRect![3] > 0 &&
      rawDocRect![0] + rawDocRect![2] > -50 &&
      rawDocRect![1] + rawDocRect![3] > 0 &&
      Boolean((attrs['aria-label'] || attrs.title || '').trim());
    if (tag === 'INPUT' && NATIVE_CHECK_TYPES.has(inputType) && hiddenVisual && !isProxyCheckWithLabel) {
      const info = {
        bid,
        inputType,
        checked: hasLiveInputChecked ? checkedSet.has(ni) : (attrs.checked !== undefined || attrs['aria-checked'] === 'true'),
        disabled: attrs.disabled !== undefined || attrs['aria-disabled'] === 'true',
        required: attrs.required !== undefined || attrs['aria-required'] === 'true',
        nameHint: (attrs['aria-label'] || attrs.title || '').trim().slice(0, 120),
        isDropdownHint: isDropdownCheckHack,
      };
      if (attrs.id) hiddenInputsById.set(attrs.id, info);
      const p = parentOf(ni);
      if (p >= 0) hiddenInputByParent.set(p, info);
      continue;
    }

    const findVirtualEditorHostRect = (): Rect | null => {
      if (tag !== 'TEXTAREA' || disp === 'none' || vis === 'hidden' || vis === 'collapse') return null;
      if (attrs.disabled !== undefined || attrs['aria-hidden'] === 'true') return null;
      const p1 = parentOf(ni);
      const p1r = p1 >= 0 ? niRect.get(p1) : undefined;
      const p1ClipTiny =
        p1 >= 0 &&
        (styleAt(p1, 19) === 'hidden' || styleAt(p1, 20) === 'hidden' || styleAt(p1, 19) === 'clip' || styleAt(p1, 20) === 'clip') &&
        Boolean(p1r && (p1r[2] <= 6 || p1r[3] <= 6));
      let cur = p1;
      for (let d = 1; d <= 5 && cur >= 0; d++) {
        const ct = tagOf(cur);
        if (ct === 'BODY' || ct === 'HTML') break;
        const cr = niRect.get(cur);
        const cd = styleAt(cur, 0);
        const cv = styleAt(cur, 1);
        if (cr && cr[2] >= 120 && cr[3] >= 40 && rectArea(cr) < vpArea * 0.85 && cd !== 'none' && cv !== 'hidden' && effOpacity(cur) >= 0.2) {
          const cAttrs = parseAttrs(cur);
          const cCls = (cAttrs.class || '').toLowerCase();
          const cRole = (cAttrs.role || '').toLowerCase();
          const isEditorSemantic =
            /(?:codemirror|ace_editor|monaco-editor|cm-editor|code-editor|prism-editor|xterm)/i.test(cCls) ||
            cRole === 'textbox' ||
            /(?:ace_text-input|monaco-mouse-cursor-text)/i.test(clsAttr);
          const insideHost =
            Boolean(rawDocRect) &&
            rawDocRect![0] >= cr[0] - 24 &&
            rawDocRect![0] <= cr[0] + cr[2] + 24 &&
            rawDocRect![1] >= cr[1] - 24 &&
            rawDocRect![1] <= cr[1] + cr[3] + 24;
          const isStructuralFocusTrapHost =
            p1ClipTiny &&
            d >= 2 &&
            insideHost &&
            (pxNum(styleAt(cur, 12)) > 0 || pxNum(styleAt(cur, 15)) > 0 || parseRgba(styleAt(cur, 11))[3] >= 0.1 || (styleAt(cur, 18) && styleAt(cur, 18) !== 'none'));
          if (isEditorSemantic || isStructuralFocusTrapHost) {
            const cPos = styleAt(cur, 4);
            const cFixed = fixedRootOf(cur);
            if (!checkAncestorOverflowClip(cur, cr, cPos, cFixed > 0 || ctx.depth > 0).hidden) {
              return cr;
            }
          }
        }
        cur = parentOf(cur);
      }
      return null;
    };

    let virtualEditorRect: Rect | null = null;
    if ((hiddenVisual && !isProxyCheckWithLabel) || !rawDocRect) {
      virtualEditorRect = findVirtualEditorHostRect();
      if (!virtualEditorRect) {
        // Comptabiliser les nœuds texte cachés par opacité/hors-écran/boîte écrasée (hors display:none légitime)
        if (!isProxyCheckWithLabel && disp !== 'none' && vis !== 'hidden' && vis !== 'collapse') {
          const hasHiddenTxt = (directTextByParent.get(ni)?.length ?? 0) > 0;
          if (hasHiddenTxt) {
            const reason = op < 0.02 ? 'low_opacity' : rawDocRect && (rawDocRect[0] + rawDocRect[2] <= -50 || rawDocRect[1] + rawDocRect[3] <= -50) ? 'offscreen_pos' : 'collapsed_box';
            recordHidden(docKey, ni, reason);
          }
        }
        continue;
      }
    }
    // Parité Perceptuelle Couche 1A sur le nœud lui-même (clip-path, filter, transform, text-indent, font-size<4px, opacity<0.08, blanc-sur-blanc)
    const selfHideReason = !isProxyCheckWithLabel && !virtualEditorRect ? perceptualHideReason(ni) : null;
    const isHardVisualHide =
      selfHideReason === 'css_hidden' ||
      selfHideReason === 'low_opacity' ||
      selfHideReason === 'filter_hidden' ||
      selfHideReason === 'clip_hidden' ||
      selfHideReason === 'transform_hidden' ||
      selfHideReason === 'mask_hidden' ||
      selfHideReason === 'content_visibility_hidden' ||
      selfHideReason === 'collapsed_box' ||
      selfHideReason === 'offscreen_pos';
    const isInteractiveNativeNode =
      INTERACTIVE_TAGS.has(tag) ||
      (attrs.contenteditable !== undefined && attrs.contenteditable !== 'false') ||
      /^(?:button|link|textbox|searchbox|combobox|listbox|checkbox|radio|switch|slider|spinbutton)$/.test((attrs.role || '').toLowerCase());
    if (selfHideReason && (isHardVisualHide || !isInteractiveNativeNode)) {
      const hasTxt = (directTextByParent.get(ni)?.length ?? 0) > 0 || Boolean(niLayoutText.get(ni)) || tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA';
      if (hasTxt && selfHideReason !== 'css_hidden') {
        recordHidden(docKey, ni, selfHideReason);
      }
      if (isHardVisualHide) {
        continue;
      }
      // Si c'est un nœud purement textuel caché (pas une image, une vidéo visible ou un contrôle natif), l'écarter complètement !
      const isVideoTextOnlyHide =
        tag === 'VIDEO' &&
        (selfHideReason === 'low_contrast_css' || selfHideReason === 'transparent_color' || selfHideReason === 'micro_font');
      if (tag !== 'IMG' && !isVideoTextOnlyHide && !BG_IMAGE_TAGS.has(tag) && !extraireBgImageUrl(styleAt(ni, 22))) {
        continue;
      }
      if (hasTxt && tag !== 'IMG' && !extraireBgImageUrl(styleAt(ni, 22))) {
        continue;
      }
    }
    const position = styleAt(ni, 4);
    const fixedRootId = fixedRootOf(ni);
    let effectiveRawRect: Rect = virtualEditorRect ?? rawDocRect!;
    let clipInfo =
      isProxyCheckWithLabel || virtualEditorRect
        ? { hidden: false, clipped: false }
        : checkAncestorOverflowClip(ni, effectiveRawRect, position, fixedRootId > 0 || ctx.depth > 0);
    if (clipInfo.hidden && tag === 'TEXTAREA') {
      const rescuedRect = findVirtualEditorHostRect();
      if (rescuedRect) {
        effectiveRawRect = rescuedRect;
        clipInfo = { hidden: false, clipped: false };
      }
    }
    if (clipInfo.hidden) continue;

    // Rognage exact contre le viewport visible de l'iframe englobante (élimine les nœuds hors fenêtre d'iframe)
    let docRect: Rect = effectiveRawRect;
    let frameClipped = clipInfo.clipped;
    if (ctx.clipRect) {
      const visInter = intersectRect(effectiveRawRect, ctx.clipRect);
      if (!visInter || visInter[2] < 1.5 || visInter[3] < 1.5) continue;
      if (rectArea(visInter) < rectArea(effectiveRawRect) * 0.92) {
        frameClipped = true;
        docRect = visInter;
      }
    }

    if (ctx.depth === 0) {
      if (docRect[0] + docRect[2] > docWidth && docRect[0] + docRect[2] < 8000) docWidth = Math.ceil(docRect[0] + docRect[2]);
      if (docRect[1] + docRect[3] > docHeight && docRect[1] + docRect[3] < 250000) docHeight = Math.ceil(docRect[1] + docRect[3]);
    }

    const fixedOrSticky = fixedRootId > 0 || position === 'fixed' || position === 'sticky';
    const localPo = niPaint.get(ni) ?? 0;
    const globalPo = ctx.depth === 0 ? localPo : ctx.hostPaintOrder + (localPo + 1) * poScale;

    // Traversée récursive des `<iframe>` visibles (same-origin via `contentDocumentIndex` ET cross-origin OOPIF via `oopifSnapshots`)
    if (tag === 'IFRAME' && ctx.depth < 3) {
      const iBwT = pxNum(styleAt(ni, 12));
      const iBwR = pxNum(styleAt(ni, 13));
      const iBwB = pxNum(styleAt(ni, 14));
      const iBwL = pxNum(styleAt(ni, 15));
      const iPT = pxNum(styleAt(ni, 23));
      const iPR = pxNum(styleAt(ni, 24));
      const iPB = pxNum(styleAt(ni, 25));
      const iPL = pxNum(styleAt(ni, 26));
      const cX = effectiveRawRect[0] + iBwL + iPL;
      const cY = effectiveRawRect[1] + iBwT + iPT;
      const cW = Math.max(0, effectiveRawRect[2] - iBwL - iBwR - iPL - iPR);
      const cH = Math.max(0, effectiveRawRect[3] - iBwT - iBwB - iPT - iPB);
      const contentBox: Rect = [cX, cY, cW, cH];
      const nextClip = ctx.clipRect ? intersectRect(ctx.clipRect, contentBox) : contentBox;
      if (fixedRootId > 0 && nextClip && nextClip[2] >= 6 && nextClip[3] >= 6) {
        const iOwnBg = parseRgba(styleAt(ni, 11));
        const iBorderCol = parseRgba(styleAt(ni, 16));
        const iShadow = styleAt(ni, 18);
        const iHasBorder = (iBwT > 0 || iBwR > 0 || iBwB > 0 || iBwL > 0) && iBorderCol[3] > 0.08;
        const iHasShadow = Boolean(iShadow && iShadow !== 'none');
        if (iOwnBg[3] >= 0.6 || iHasShadow || iHasBorder) {
          const iVp: Rect = [effectiveRawRect[0] - scrollX, effectiveRawRect[1] - scrollY, effectiveRawRect[2], effectiveRawRect[3]];
          const iCompBg = effBg(ni);
          boites.push({
            idx: boites.length,
            backendId: bid,
            tag: 'IFRAME',
            docRect: effectiveRawRect,
            vpRect: iVp,
            paintOrder: globalPo,
            zPlane: 0,
            fixedOrSticky: true,
            fixedRootId,
            bg: iCompBg,
            bgDelta: iOwnBg[3] >= 0.6 ? Math.max(0.1, colorDelta(iCompBg, ctx.hostBg)) : 0,
            hasBorder: iHasBorder,
            hasShadow: iHasShadow,
            borderRadius: pxNum(styleAt(ni, 17)),
            scrollable: false,
            isScrim: false,
            ...(ctx.sessionId ? { frameSessionId: ctx.sessionId } : {}),
            atomes: [],
          });
        }
      }
      if (nextClip && nextClip[2] >= 6 && nextClip[3] >= 6) {
        const hostBgChild = effBg(ni);
        const childDocIdx = contentDocByNi.get(ni);
        const oopif = oopifByOwner.get(`${ctx.sessionId ?? ''}:${bid}`);
        if (childDocIdx !== undefined && childDocIdx !== docIdx && docsArr[childDocIdx]) {
          const childUid = nextFrameUid++;
          nbIframesSameOrigin++;
          childFramesToWalk.push(() =>
            extractDoc(docsArr, childDocIdx, strings, {
              depth: ctx.depth + 1,
              originX: cX,
              originY: cY,
              clipRect: nextClip,
              hostOpacity: op,
              hostBg: hostBgChild,
              hostFixedRootId: fixedRootId,
              hostPaintOrder: globalPo,
              sessionId: ctx.sessionId,
              frameOrigin: ctx.sessionId ? 'cross-origin' : 'same-origin',
              ownerBackendId: bid,
              dpr: docDpr,
              frameUid: childUid,
            }),
          );
        } else if (oopif && !visitedOopifs.has(oopif.sessionId)) {
          visitedOopifs.add(oopif.sessionId);
          const os = oopif.snap as { strings?: unknown[]; documents?: unknown[] };
          const oStrings: string[] = Array.isArray(os?.strings) ? os.strings.map((x) => (typeof x === 'string' ? x : '')) : [];
          const oDocs = Array.isArray(os?.documents) ? os.documents : [];
          if (oDocs[0]) {
            const childUid = nextFrameUid++;
            nbIframesCrossOrigin++;
            childFramesToWalk.push(() =>
              extractDoc(oDocs, 0, oStrings, {
                depth: ctx.depth + 1,
                originX: cX,
                originY: cY,
                clipRect: nextClip,
                hostOpacity: op,
                hostBg: hostBgChild,
                hostFixedRootId: fixedRootId,
                hostPaintOrder: globalPo,
                sessionId: oopif.sessionId,
                frameOrigin: 'cross-origin',
                ownerBackendId: bid,
                dpr: oopif.dpr && oopif.dpr > 0 ? oopif.dpr : docDpr,
                frameUid: childUid,
              }),
            );
          }
        }
      }
      continue;
    }

    // Blink `DOMSnapshot.captureSnapshot` renvoie TOUJOURS `bounds` en coordonnées DOCUMENT (y compris pour `position: fixed`,
    // qui inclut déjà `+scrollX`/`+scrollY`, vérifié empiriquement sur PubMed/Booking à scrollY=600) :
    // `vpRect` vaut donc toujours `docRect - scroll` !
    const vpRect: Rect = [docRect[0] - scrollX, docRect[1] - scrollY, docRect[2], docRect[3]];

    const pIdx = parentOf(ni);
    const parentBg = pIdx >= 0 ? effBg(pIdx) : pageBg;
    const ownBg = parseRgba(styleAt(ni, 11));
    const compBg = effBg(ni);
    const rawColorStr = styleAt(ni, 10);
    const textFillStr = styleAt(ni, 31);
    const fgRaw = parseRgba(rawColorStr);
    const textFillRgba = textFillStr ? parseRgba(textFillStr) : null;
    const effFgRgba = textFillRgba && textFillStr !== rawColorStr ? textFillRgba : fgRaw;
    const effectiveColorAlpha = rawColorStr || textFillStr ? effFgRgba[3] : 1;
    const fg = effectiveColorAlpha > 0.01 ? compositeOver(effFgRgba, compBg) : rawColorStr || textFillStr ? compBg : NOIR;

    const bwT = pxNum(styleAt(ni, 12));
    const bwR = pxNum(styleAt(ni, 13));
    const bwB = pxNum(styleAt(ni, 14));
    const bwL = pxNum(styleAt(ni, 15));
    const borderWidth = (bwT + bwR + bwB + bwL) / 4;
    const borderColor = parseRgba(styleAt(ni, 16));
    const hasBorder = (bwT > 0 || bwR > 0 || bwB > 0 || bwL > 0) && borderColor[3] > 0.08 && colorDelta(borderColor, parentBg) > 0.04;
    const borderRadius = pxNum(styleAt(ni, 17));
    const shadowRaw = styleAt(ni, 18);
    const hasShadow = Boolean(shadowRaw && shadowRaw !== 'none');
    const bgDelta = ownBg[3] > 0.05 ? colorDelta(compBg, parentBg) : 0;
    const contrast = contrastRatio(fg, compBg);
    const td = styleAt(ni, 9);
    const chroma = chromaticSignals(fg, compBg, ownBg[3], borderColor, hasBorder);
    const isSolidFill = ownBg[3] >= 0.7 && bgDelta >= 0.08 && docRect[2] <= vw * 0.65 && docRect[3] <= 120;
    const rawFsStr = styleAt(ni, 6);
    const parsedFontSize = rawFsStr ? pxNum(rawFsStr) : 14;

    const hasColorAlterEffect =
      (Boolean(styleAt(ni, 30)) && styleAt(ni, 30) !== 'none') ||
      (Boolean(styleAt(ni, 32)) && styleAt(ni, 32) !== 'normal');
    const optique: OptiqueAtome = {
      fontSize: parsedFontSize,
      fontWeight: parseFontWeight(styleAt(ni, 7)),
      italic: styleAt(ni, 8) === 'italic' || styleAt(ni, 8) === 'oblique',
      strikethrough: td.includes('line-through'),
      underline: td.includes('underline'),
      fg,
      bg: compBg,
      ownBgAlpha: ownBg[3],
      bgDelta,
      contrast,
      hasBorder,
      borderWidth,
      borderRadius,
      hasShadow,
      isSolidFill,
      redSalience: chroma.redSalience,
      greenSalience: chroma.greenSalience,
      accentSalience: chroma.accentSalience,
      opacity: op,
      colorAlpha: effectiveColorAlpha,
      fgRaw: effFgRgba,
      uniformDirectTextColor: !hasColorAlterEffect && (childrenByParent.get(ni)?.length ?? 0) === 0,
    };

    const clickAttr = Object.keys(attrs).some((k) => CLICK_ATTRS.has(k) || k.startsWith('data-action') || k.startsWith('@click'));
    const editable = attrs.contenteditable !== undefined && attrs.contenteditable !== 'false';
    const roleAttr = (attrs.role || '').toLowerCase();
    const cssNote = (!attrs['aria-label'] && !attrs.title && !attrs.alt)
      ? decoderNoteCss(attrs.class || '', attrs['data-rating'] || attrs['data-score'] || attrs['data-stars'] || attrs['data-star-rating'])
      : '';
    const rawNameHint = (attrs['aria-label'] || attrs.placeholder || attrs['data-placeholder'] || attrs.title || attrs.alt || cssNote || '').trim();
    const sanHint = sanitizePerceptualText(rawNameHint);
    if (sanHint.stripped) recordUnicodeStrip(docKey, ni);
    // Vidéo HTML5 visible avec source média réelle (`src`/`poster`/`<source>`) et description `aria-label` (ex. Apple Music `<video role="img" aria-label="...">`)
    // Anti-IPI : un `<video>` vide (sans source), invisible (`op < 0.2`) ou miniature (`< 64×64`) reste bloqué en `hidden_aria_prose`,
    // et la Couche 1B RGB vérifie en outre que la surface vidéo rendue n'est pas un rectangle vierge uniforme (`pixel_blank_media`).
    const videoSrc =
      tag === 'VIDEO'
        ? (attrs.src || attrs['data-src'] || videoSrcByNi.get(ni) || '').trim()
        : '';
    const isValidVideoMedia =
      tag === 'VIDEO' &&
      Boolean(videoSrc) &&
      !/^javascript:/i.test(videoSrc) &&
      !estUrlImagePlaceholder(videoSrc) &&
      docRect[2] >= 64 &&
      docRect[3] >= 64 &&
      op >= 0.2 &&
      sanHint.clean.trim().length >= 2;
    // Neutralise l'abus d'`aria-label`, `title` ou `data-placeholder` fleuve sur un élément non-interactif (vecteur prompt injection caché)
    const isInteractiveRole = /^(button|link|textbox|searchbox|combobox|listbox|option|checkbox|radio|switch|tab|slider|spinbutton|menuitem|menuitemcheckbox|menuitemradio|treeitem|gridcell)$/.test(roleAttr);
    const isTinyImgAltAbuse =
      tag === 'IMG' &&
      (docRect[2] < 32 || docRect[3] < 32) &&
      (sanHint.clean.length > 48 || /[\r\n]/.test(sanHint.clean) || /[.!?]\s+\S/.test(sanHint.clean));
    const isAriaProseAbuse =
      isTinyImgAltAbuse ||
      (editable &&
        Boolean(attrs['aria-label'] || attrs.title || attrs['data-placeholder']) &&
        (sanHint.clean.length > 64 || /[\r\n]/.test(sanHint.clean) || /[.!?]\s+\S/.test(sanHint.clean))) ||
      (!INTERACTIVE_TAGS.has(tag) &&
        !isInteractiveRole &&
        tag !== 'IMG' &&
        tag !== 'SVG' &&
        !isValidVideoMedia &&
        Boolean(attrs['aria-label'] || attrs.title || attrs['data-placeholder']) &&
        (sanHint.clean.length > 64 || /[.!?]\s+\S/.test(sanHint.clean)));
    if (isAriaProseAbuse) recordHidden(docKey, ni, 'hidden_aria_prose');
    const nameHintLimit = tag === 'IMG' ? (docRect[2] >= 48 && docRect[3] >= 48 ? 400 : 40) : 400;
    const cleanedHint = tag === 'IMG' ? sanHint.clean.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim() : sanHint.clean;
    const nameHint = isAriaProseAbuse ? '' : cleanedHint.slice(0, nameHintLimit);
    const hrefRaw = (attrs.href || '').trim();
    let href = hrefRaw && !hrefRaw.startsWith('#') && !/^javascript:/i.test(hrefRaw) ? hrefRaw.slice(0, 300) : '';

    // Vision Image intelligente : lazy-load (data-src/data-lazy-src/data-original) > meilleur srcset > <picture><source> > src > CSS background-image
    let imgSrc = '';
    if (tag === 'IMG') {
      const picFallback = pIdx >= 0 && tagOf(pIdx) === 'PICTURE' ? (pictureSrcByNi.get(pIdx) ?? '') : '';
      const rawCands = [
        attrs['data-src'],
        attrs['data-lazy-src'],
        attrs['data-original'],
        attrs['data-url'],
        choisirMeilleurSrcset(attrs['data-srcset'] || ''),
        choisirMeilleurSrcset(attrs.srcset || ''),
        picFallback,
        attrs.src,
      ];
      for (const c of rawCands) {
        if (c && !estUrlImagePlaceholder(c)) {
          imgSrc = c.trim().slice(0, 600);
          break;
        }
      }
      if (!imgSrc && attrs.src && !/^javascript:/i.test(attrs.src) && !/^data:image\/gif/i.test(attrs.src) && attrs.src.length < 600) {
        imgSrc = attrs.src.trim();
      }
      // Si l'<img> est dans un <a href="...">, hériter du href pour appariement carte↔photo exact à 100 %
      if (!href) {
        const ancHref = findAncestorAnchorHref(ni);
        if (ancHref) href = ancHref;
      }
    } else if (isValidVideoMedia) {
      imgSrc = videoSrc.slice(0, 600);
    } else if (BG_IMAGE_TAGS.has(tag) && docRect[2] >= 56 && docRect[3] >= 56 && docRect[2] < vw * 0.96) {
      const bgUrl = extraireBgImageUrl(styleAt(ni, 22));
      if (bgUrl) imgSrc = bgUrl.slice(0, 600);
    }
    const mediaKind: MediaKind | undefined = imgSrc ? classifierMediaKind(imgSrc, nameHint, docRect, borderRadius) : undefined;

    const isBtnInput = tag === 'INPUT' && NATIVE_BTN_INPUT_TYPES.has(inputType);
    let rawVal = (inputValues.get(ni) ?? attrs.value ?? '').slice(0, 200);
    // Pour `<select>`, DOMSnapshot ne remplit pas `inputValue` : on lit l'option réellement sélectionnée (`selectedSet`).
    if (tag === 'SELECT' && !rawVal) {
      let firstOptTxt = '';
      const pickOpt = (curNi: number): string => {
        for (const k of childrenByParent.get(curNi) ?? []) {
          const kt = tagOf(k);
          if (kt === 'OPTION') {
            const ka = parseAttrs(k);
            const lbl = (subtreeText(k) || ka.label || ka.value || '').trim();
            if (!firstOptTxt && lbl) firstOptTxt = lbl;
            if (selectedSet.has(k) || ka.selected !== undefined) return lbl;
          } else if (kt === 'OPTGROUP') {
            const sub = pickOpt(k);
            if (sub) return sub;
          }
        }
        return '';
      };
      rawVal = (pickOpt(ni) || firstOptTxt).slice(0, 200);
    } else if (tag === 'TEXTAREA' && !rawVal) {
      rawVal = subtreeText(ni).slice(0, 200);
    } else if ((roleAttr === 'slider' || roleAttr === 'spinbutton') && !rawVal) {
      rawVal = (attrs['aria-valuetext'] || attrs['aria-valuenow'] || '').slice(0, 200);
    }
    const sanVal = sanitizePerceptualText(rawVal);
    if (sanVal.stripped) recordUnicodeStrip(docKey, ni);
    // Layer 1A optical Anti-IPI guard on `<input>` / `<textarea>` text values (white-on-white, color:transparent, font-size:0px, etc.)
    const isTextValueControl =
      (tag === 'INPUT' && !isBtnInput && !NATIVE_CHECK_TYPES.has(inputType) && inputType !== 'range' && inputType !== 'color' && inputType !== 'file' && inputType !== 'hidden' && inputType !== 'password') ||
      tag === 'TEXTAREA';
    const isInputValOpticallyHidden =
      isTextValueControl &&
      sanVal.clean.trim().length > 0 &&
      (Boolean(selfHideReason) ||
        parsedFontSize < 6 ||
        effectiveColorAlpha < 0.20 ||
        op * effectiveColorAlpha < 0.20 ||
        (!hasBgImageAncestor(ni) && contrast < 1.65));
    if (isInputValOpticallyHidden) recordHidden(docKey, ni, 'hidden_input_value');
    const valeur = isBtnInput || isInputValOpticallyHidden ? '' : sanVal.clean.slice(0, 200);
    const rawPh = (attrs.placeholder || attrs['data-placeholder'] || attrs['aria-placeholder'] || '').trim();
    const sanPh = sanitizePerceptualText(rawPh);
    if (sanPh.stripped) recordUnicodeStrip(docKey, ni);
    const placeholder = sanPh.clean.replace(/[\r\n]+/g, ' ').slice(0, 80);

    const rawDirectTxt = (directTextByParent.get(ni) ?? []).join('').replace(/\s+/g, ' ').trim();
    const sanDirect = sanitizePerceptualText(rawDirectTxt);
    if (sanDirect.stripped) recordUnicodeStrip(docKey, ni);
    const directTxt = selfHideReason ? '' : sanDirect.clean;
    const isInteractiveTag =
      INTERACTIVE_TAGS.has(tag) ||
      roleAttr === 'button' ||
      roleAttr === 'link' ||
      roleAttr === 'checkbox' ||
      roleAttr === 'radio' ||
      roleAttr === 'option' ||
      roleAttr === 'tab' ||
      roleAttr === 'menuitem' ||
      roleAttr === 'menuitemradio' ||
      roleAttr === 'menuitemcheckbox' ||
      roleAttr === 'treeitem';
    const isEditorialTag = PROSE_BLOCK_TAGS.has(tag) || EDITORIAL_HEADING_TAGS.has(tag);
    // Cellule de tableau HTML riche en balises inline purement typographiques (`<code>`, `<strong>`, `<a>` lien de prose…) :
    // n'agrège STRICTEMENT que les fragments réellement rendus et optiquement visibles (anti-IPI `display:none`/`opacity:0`),
    // en ignorant les pseudo-éléments CSS (`::BEFORE`/`::AFTER`) et en rejetant les blocs CSS (`display:block|flex|grid`)
    // ainsi que les widgets interactifs (`role="button"`, `onclick`, `cursor:pointer`).
    const isInteractiveInlineWidget = (k: number, kt: string): boolean => {
      const ka = parseAttrs(k);
      const kRole = (ka.role || '').toLowerCase();
      if (ka.contenteditable !== undefined && ka.contenteditable !== 'false') return true;
      const kHasClickAttr = Object.keys(ka).some(
        (ak) => CLICK_ATTRS.has(ak) || ak.startsWith('data-action') || ak.startsWith('@click'),
      );
      const kBid = Number(backendIds[k] ?? 0);
      const kHasListener = (ctx.depth === 0 && kBid > 0 && Boolean(listeners?.has(kBid))) || kHasClickAttr;
      if (kt === 'A') {
        if (kRole && kRole !== 'link') return true;
        if (kHasListener) return true;
        const kHref = (ka.href || '').trim();
        if (!kHref || kHref.startsWith('#') || /^javascript:/i.test(kHref)) return true;
        const kBg = parseRgba(styleAt(k, 11));
        if (styleAt(k, 0) === 'inline-block' && kBg[3] >= 0.7) return true;
        return false;
      }
      if (/^(?:button|link|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option|combobox|textbox|searchbox|slider|spinbutton)$/.test(kRole)) {
        return true;
      }
      if (kHasListener || clickableSet.has(k) || styleAt(k, 5) === 'pointer') return true;
      return false;
    };
    const isInlineOnlySubtree = (rootNi: number, maxDepth = 3): boolean => {
      const kids = childrenByParent.get(rootNi);
      if (!kids || kids.length === 0) return true;
      if (maxDepth <= 0) return false;
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i];
        const kt = tagOf(k);
        if (kt.startsWith('::')) continue;
        // Un enfant sans boîte de layout (`display:none`) sera ignoré par la collecte visible, pas de rejet du parent sain
        if (!niToBox.has(k)) continue;
        if (!INLINE_TEXT_TAGS.has(kt)) return false;
        const kDisp = styleAt(k, 0);
        if (kDisp && kDisp !== 'inline' && kDisp !== 'inline-block' && kDisp !== 'contents') return false;
        if (isInteractiveInlineWidget(k, kt)) return false;
        if (!isInlineOnlySubtree(k, maxDepth - 1)) return false;
      }
      return true;
    };
    const isTextNodeGeometryVisible = (textNi: number, rootPos: string, rootClipScrollable: boolean): boolean => {
      if (!niToBox.has(textNi)) return true;
      const frags = niFrags.get(textNi);
      if (!frags || frags.length === 0) return false;
      for (let fi = 0; fi < frags.length; fi++) {
        const fr = frags[fi];
        if (fr[2] <= 0 || fr[3] <= 0) continue;
        if (checkAncestorOverflowClip(textNi, fr, rootPos, rootClipScrollable).hidden) continue;
        if (ctx.clipRect) {
          const visInter = intersectRect(fr, ctx.clipRect);
          if (!visInter || visInter[2] < 1.5 || visInter[3] < 1.5) continue;
        }
        return true;
      }
      return false;
    };
    const collectVisibleDirectText = (rootNi: number): string => {
      if (!niToBox.has(rootNi) || perceptualHideReason(rootNi)) return '';
      const rBox = niRect.get(rootNi);
      if (!rBox || rBox[2] <= 0 || rBox[3] <= 0) return '';
      const rootPos = styleAt(rootNi, 4);
      const rootClipScrollable = fixedRootOf(rootNi) > 0 || ctx.depth > 0;
      const ordered = orderedChildrenByParent.get(rootNi);
      if (!ordered || ordered.length === 0) return '';
      const parts: string[] = [];
      for (let i = 0; i < ordered.length; i++) {
        const k = ordered[i];
        if (nodeType[k] !== 3) continue;
        const san = sanitizePerceptualText(strAt(nodeValue[k]));
        if (san.stripped) recordUnicodeStrip(docKey, rootNi);
        const raw = san.clean.replace(/\s+/g, ' ');
        if (raw && (raw.trim().length === 0 || isTextNodeGeometryVisible(k, rootPos, rootClipScrollable))) {
          parts.push(raw);
        }
      }
      return parts.join('').replace(/\s+/g, ' ').trim();
    };
    const collectVisibleInlineCellText = (rootNi: number, depth = 0): string => {
      if (depth > 4) return '';
      if (!niToBox.has(rootNi)) return '';
      const hideR = perceptualHideReason(rootNi);
      if (hideR) {
        if (hideR !== 'css_hidden' && (directTextByParent.get(rootNi)?.length ?? 0) > 0) {
          recordHidden(docKey, rootNi, hideR);
        }
        return '';
      }
      const rBox = niRect.get(rootNi);
      if (!rBox || rBox[2] <= 0 || rBox[3] <= 0) return '';
      const rootPos = styleAt(rootNi, 4);
      const rootFixed = fixedRootOf(rootNi);
      const rootClipScrollable = rootFixed > 0 || ctx.depth > 0;
      if (depth > 0) {
        if (checkAncestorOverflowClip(rootNi, rBox, rootPos, rootClipScrollable).hidden) return '';
        if (ctx.clipRect) {
          const visInter = intersectRect(rBox, ctx.clipRect);
          if (!visInter || visInter[2] < 1.5 || visInter[3] < 1.5) return '';
        }
      }
      const ordered = orderedChildrenByParent.get(rootNi);
      if (!ordered || ordered.length === 0) return '';
      const parts: string[] = [];
      for (let i = 0; i < ordered.length; i++) {
        const k = ordered[i];
        if (nodeType[k] === 3) {
          const san = sanitizePerceptualText(strAt(nodeValue[k]));
          if (san.stripped) recordUnicodeStrip(docKey, rootNi);
          const raw = san.clean.replace(/\s+/g, ' ');
          if (raw && (raw.trim().length === 0 || isTextNodeGeometryVisible(k, rootPos, rootClipScrollable))) {
            parts.push(raw);
          }
        } else if (nodeType[k] === 1) {
          const kt = tagOf(k);
          if (kt.startsWith('::')) continue;
          if (kt === 'BR') {
            parts.push(' ');
            continue;
          }
          if (IGNORED_TAGS.has(kt)) continue;
          // Anti-IPI strict : un descendant absent du layout Blink (`display:none`) n'est JAMAIS lu !
          if (!niToBox.has(k)) continue;
          const sub = collectVisibleInlineCellText(k, depth + 1);
          if (sub) parts.push(sub);
        }
      }
      const joined = parts.join('');
      return depth === 0 ? joined.replace(/\s+/g, ' ').trim() : joined;
    };
    const hasInteractiveSubtreeWidget = (rootNi: number, maxDepth = 12, budget = { left: 64 }): boolean => {
      if (!hasRenderedElemDescendant.has(rootNi)) return false;
      const kids = childrenByParent.get(rootNi);
      if (!kids || kids.length === 0) return false;
      // Fail-closed whenever depth or visit budget cannot finish scanning all rendered descendants
      if (maxDepth <= 0 || budget.left <= 0) return true;
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i];
        const kt = tagOf(k);
        if (kt.startsWith('::') || IGNORED_TAGS.has(kt)) continue;
        // Skip entire `display:none` subtrees (no box AND no rendered descendants) in O(1) without spending budget,
        // while still descending through `display:contents` wrappers that host rendered descendants.
        const kHasBox = niToBox.has(k);
        const kHasRenderedKids = hasRenderedElemDescendant.has(k);
        if (!kHasBox && !kHasRenderedKids) continue;
        if (budget.left <= 0) return true;
        budget.left--;
        if (kHasBox && ((INTERACTIVE_TAGS.has(kt) && kt !== 'A') || isInteractiveInlineWidget(k, kt))) {
          return true;
        }
        if (kHasRenderedKids && hasInteractiveSubtreeWidget(k, maxDepth - 1, budget)) return true;
      }
      return false;
    };
    const cellHasInteractiveWidget = (tag === 'TD' || tag === 'TH') && hasInteractiveSubtreeWidget(ni);
    const nonPseudoDirectElemCount = (childrenByParent.get(ni) ?? []).filter((k) => !tagOf(k).startsWith('::')).length;
    const isInlineRichTableCell =
      (tag === 'TD' || tag === 'TH') &&
      !selfHideReason &&
      !cellHasInteractiveWidget &&
      docRect[3] <= 260 &&
      rectArea(docRect) < vpArea * 0.45 &&
      nonPseudoDirectElemCount <= 32 &&
      isInlineOnlySubtree(ni);
    if (isInlineRichTableCell) inlineRichTableCellNis.add(ni);
    const isTableCellWithInteractiveWidget = cellHasInteractiveWidget;
    const rawLayoutTxt = selfHideReason ? '' : (niLayoutText.get(ni) || '');
    const sanLayout = sanitizePerceptualText(rawLayoutTxt);
    if (sanLayout.stripped) recordUnicodeStrip(docKey, ni);
    // For native `<select>`, NEVER concatenate every `<option>` via `subtreeText(ni)` into `atom.texte`!
    // The active selected option is already extracted into `valeur`, and its accessible label lives in `<label>` / `aria-label`.
    // For inline-rich `<td>`/`<th>`, `collectVisibleInlineCellText(ni)` is authoritative and NEVER falls back to
    // unclipped `directTxt` / `sanLayout.clean`; for cells containing interactive widgets, emit only geometry-checked direct text.
    const rawText =
      tag === 'SELECT'
        ? ''
        : isInlineRichTableCell
          ? collectVisibleInlineCellText(ni)
          : isTableCellWithInteractiveWidget
            ? collectVisibleDirectText(ni)
            : (isInteractiveTag || isEditorialTag || childCounts[ni] <= 3
                ? (subtreeText(ni) || directTxt)
                : directTxt) ||
              sanLayout.clean ||
              (isBtnInput ? rawVal.trim() : '');
    // Si la classe CSS porte une note explicite (ex. `<p class="star-rating Four">`), ne pas la masquer par des glyphes icône PUA sans chiffre !
    const text = (cssNote && !/\d/.test(rawText)) ? cssNote : rawText;

    const checked = tag === 'INPUT' && NATIVE_CHECK_TYPES.has(inputType)
      ? (hasLiveInputChecked ? checkedSet.has(ni) : (attrs.checked !== undefined || attrs['aria-checked'] === 'true'))
      : (roleAttr === 'checkbox' || roleAttr === 'radio' || roleAttr === 'switch' || roleAttr === 'menuitemcheckbox' || roleAttr === 'menuitemradio')
        ? (attrs['aria-checked'] === 'true')
        : null;
    const dataState = (attrs['data-state'] || '').toLowerCase();
    const selected =
      selectedSet.has(ni) ||
      attrs['aria-selected'] === 'true' ||
      attrs['aria-current'] === 'true' ||
      attrs['aria-current'] === 'page' ||
      attrs['aria-current'] === 'step' ||
      attrs['aria-current'] === 'location' ||
      attrs['aria-pressed'] === 'true' ||
      ((tag === 'BUTTON' || roleAttr === 'button') && attrs['aria-checked'] === 'true') ||
      dataState === 'on' ||
      dataState === 'active' ||
      dataState === 'checked' ||
      dataState === 'selected' ||
      attrs['data-active'] === 'true' ||
      attrs['data-selected'] === 'true' ||
      attrs['data-pressed'] === 'true' ||
      attrs['data-checked'] === 'true';
    const expanded = attrs['aria-expanded'] === 'true' ? true : attrs['aria-expanded'] === 'false' ? false : null;
    const disabled = attrs.disabled !== undefined || attrs['aria-disabled'] === 'true';
    const required = attrs.required !== undefined || attrs['aria-required'] === 'true';
    const invalid = attrs['aria-invalid'] === 'true';
    const invalidExplicit =
      attrs['aria-invalid'] === 'true'
        ? true
        : attrs['aria-invalid'] === 'false'
          ? false
          : undefined;

    const cursorPointer = styleAt(ni, 5) === 'pointer';
    const pointerNone = styleAt(ni, 3) === 'none';
    const ox = styleAt(ni, 19), oy = styleAt(ni, 20);
    const scrollable = SCROLL_VALUES.has(ox) || SCROLL_VALUES.has(oy);
    const hasListener = (ctx.depth === 0 && Boolean(listeners?.has(bid))) || clickAttr;
    const isClickable =
      clickableSet.has(ni) ||
      hasListener ||
      cursorPointer ||
      INTERACTIVE_TAGS.has(tag) ||
      roleAttr === 'button' ||
      roleAttr === 'link' ||
      roleAttr === 'option' ||
      roleAttr === 'checkbox' ||
      roleAttr === 'radio' ||
      roleAttr === 'tab' ||
      roleAttr === 'slider' ||
      roleAttr === 'switch' ||
      roleAttr === 'spinbutton' ||
      roleAttr === 'menuitem' ||
      roleAttr === 'menuitemradio' ||
      roleAttr === 'menuitemcheckbox' ||
      roleAttr === 'treeitem';

    // Détection fine des sous-types physiques (lien-texte dans prose vs nav, dropdown vs bouton, bascule, onglet, lien-image pur)
    const lblComb = (text || nameHint).trim();
    const isTab = roleAttr === 'tab' || (attrs['aria-selected'] !== undefined && tag !== 'SELECT' && tag !== 'OPTION' && roleAttr !== 'option');

    const isBtnLike = tag === 'BUTTON' || roleAttr === 'button' || (tag === 'A' && roleAttr === 'button');
    const testId = (attrs['data-testid'] || attrs['data-test'] || '').toLowerCase();
    const isCardTooltipBadge = CARD_TOOLTIP_NOT_DROPDOWN_RE.test(lblComb) || (roleAttr === 'img' && !lblComb);
    // Un conteneur <div>/<span> vide et non-cliquable portant `role="combobox"` (ex. wrapper autour d'un <input> sur Unsplash)
    // n'est PAS lui-même un contrôle dropdown actionnable !
    const isEmptyWrapperDiv = (tag === 'DIV' || tag === 'SPAN') && !lblComb && !editable && !cursorPointer && !hasListener && !clickableSet.has(ni);
    let isDropdown = false;
    if (
      !isCardTooltipBadge &&
      !isEmptyWrapperDiv &&
      (tag === 'SELECT' ||
        roleAttr === 'combobox' ||
        roleAttr === 'listbox' ||
        hasPopup === 'listbox' ||
        hasPopup === 'menu' ||
        hasPopup === 'true' ||
        hasPopup === 'grid' ||
        hasPopup === 'tree' ||
        isDropdownCheckHack ||
        (tag === 'LABEL' && /dropdown[-_]?label|menu[-_]?toggle/i.test(clsAttr)))
    ) {
      isDropdown = true;
    } else if (!isCardTooltipBadge && isBtnLike && expanded !== null) {
      if (!DROPDOWN_DISCLOSURE_RE.test(lblComb)) {
        if (docRect[1] < 240 || DROPDOWN_CUE_RE.test(lblComb) || DROPDOWN_TESTID_RE.test(testId) || Boolean(hasPopup)) {
          isDropdown = true;
        }
      }
    } else if (!isCardTooltipBadge && isBtnLike && (DROPDOWN_TESTID_RE.test(testId) || DROPDOWN_CUE_RE.test(lblComb))) {
      if (!DROPDOWN_DISCLOSURE_RE.test(lblComb)) isDropdown = true;
    }

    const isToggle =
      !isDropdown &&
      (roleAttr === 'switch' ||
        attrs['aria-pressed'] !== undefined ||
        (expanded !== null && (isBtnLike || tag === 'SUMMARY')));

    // Lien inline dans un paragraphe de prose (`<p><a>`) : jamais un bouton solide/bordé, ni dans <nav>/<header>/<footer>
    let isInlineProseLink = false;
    let proseParentBid = 0;
    let parentTextRatio = 1;
    if (
      tag === 'A' &&
      Boolean(href) &&
      !isDropdown &&
      !isTab &&
      !optique.isSolidFill &&
      !optique.hasBorder &&
      !optique.hasShadow &&
      text.length >= 1 &&
      docRect[3] <= Math.max(46, optique.fontSize * 2.8)
    ) {
      let cur = pIdx;
      let proseBlock = -1;
      let hitStop = false;
      for (let d = 0; d < 4 && cur >= 0; d++) {
        const pt = tagOf(cur);
        if (PROSE_STOP_TAGS.has(pt)) { hitStop = true; break; }
        if (proseBlock < 0 && (PROSE_BLOCK_TAGS.has(pt) || PROSE_CELL_TAGS.has(pt))) {
          proseBlock = cur;
        }
        cur = parentOf(cur);
      }
      // Vérifier aussi jusqu'à 4 niveaux au-dessus du bloc qu'on n'est pas dans NAV/HEADER/FOOTER
      if (!hitStop && proseBlock >= 0) {
        let anc = parentOf(proseBlock);
        for (let d = 0; d < 5 && anc >= 0; d++) {
          const at = tagOf(anc);
          if (at === 'NAV' || at === 'HEADER' || at === 'FOOTER') { hitStop = true; break; }
          anc = parentOf(anc);
        }
      }
      if (!hitStop && proseBlock >= 0) {
        const blockTag = tagOf(proseBlock);
        const blockTxt = subtreeText(proseBlock);
        const minSurround = PROSE_BLOCK_TAGS.has(blockTag) ? 24 : 44;
        if (blockTxt.length > 0) parentTextRatio = Math.min(1, text.length / blockTxt.length);
        if (blockTxt.length >= text.length + minSurround && text.length < blockTxt.length * 0.65) {
          isInlineProseLink = true;
          const pBid = typeof backendIds[proseBlock] === 'number' ? (backendIds[proseBlock] as number) : 0;
          if (pBid > 0) proseParentBid = pBid;
        }
      }
    }

    // Lien image pure (`<a><img/></a>` sans texte propre)
    let isImgLinkOnly = false;
    if (tag === 'A' && !text) {
      const kids = childrenByParent.get(ni);
      if (kids && kids.some((k) => tagOf(k) === 'IMG' || tagOf(k) === 'PICTURE')) {
        isImgLinkOnly = true;
      }
    }

    // Bloc de prose éditoriale (`<p>`, `<blockquote>`, `<figcaption>`, ou `<li>`/`<dd>` de prose hors nav/header/footer)
    const childLinkCount = (PROSE_BLOCK_TAGS.has(tag) || EDITORIAL_HEADING_TAGS.has(tag) || tag === 'LI' || tag === 'DD')
      ? countChildLinks(ni)
      : 0;
    const isMainContent = isInsideMainContent(ni);
    const isBreadcrumb = tag === 'A' && isInsideBreadcrumb(ni);
    const isProseBlock =
      !isInteractiveTag &&
      !isDropdown &&
      !isToggle &&
      text.length >= 28 &&
      (PROSE_BLOCK_TAGS.has(tag) || ((tag === 'LI' || tag === 'DD') && text.length >= 60 && (isMainContent || directTxt.length >= 20))) &&
      !isInsideBreadcrumb(ni);
    const hasChevronCue =
      (isClickable || isBtnLike || tag === 'SELECT' || roleAttr === 'combobox') &&
      (CHEVRON_GLYPH_RE.test(lblComb) || hasRightSmallIconChild(ni, docRect));
    const hasRatingCue =
      !optique.strikethrough &&
      docRect[2] <= 260 &&
      docRect[3] <= 56 &&
      (childCounts[ni] ?? 0) <= 5 &&
      (
        Boolean(cssNote) ||
        Boolean(attrs['data-rating'] || attrs['data-score'] || attrs['data-stars'] || attrs['data-star-rating']) ||
        attrs.itemprop === 'ratingValue' ||
        attrs.itemprop === 'ratingCount' ||
        /(?:star[-_]?rating|review[-_]?score|rating[-_]?stars?|imdb[-_]?rating|aggregateRating|ratingValue|rating[-_]?badge|rating[-_]?value|rating[-_]?count|review[-_]?count|out\s+of\s+(?:5|10)|sur\s+(?:5|10)|\b\d(?:[.,]\d)?\s*(?:stars?|[ée]toiles?|sterne|estrellas))/i.test(
          `${clsAttr} ${testId} ${nameHint}`
        )
      );
    const clickPoint: [number, number] = [
      Math.round((docRect[0] + docRect[2] * 0.5) * 10) / 10,
      Math.round((docRect[1] + docRect[3] * 0.5) * 10) / 10,
    ];

    raws.push({
      ni,
      bid,
      tag,
      inputType,
      roleAttr,
      text: text.slice(0, 2400),
      nameHint,
      valeur,
      placeholder,
      href,
      imgSrc,
      ...(hasBgImageAncestor(ni) ? { hasBgImage: true } : {}),
      ...(mediaKind ? { mediaKind } : {}),
      hasPopup,
      isDropdown,
      isInlineProseLink,
      isToggle,
      isTab,
      isImgLinkOnly,
      isProseBlock,
      proseParentBid,
      parentTextRatio,
      childLinkCount,
      hasChevronCue,
      hasRatingCue,
      isBreadcrumb,
      isMainContent,
      isClipped: frameClipped,
      clickPoint,
      forAttr: attrs.for || '',
      idAttr: attrs.id || '',
      ...(attrs['aria-labelledby'] ? { labelledByAttr: attrs['aria-labelledby'].trim().slice(0, 120) } : {}),
      ...(attrs.name ? { domName: attrs.name.trim().slice(0, 64) } : {}),
      ...(testId ? { testId: testId.slice(0, 64) } : {}),
      ...(attrs.autocomplete ? { autocomplete: attrs.autocomplete.trim().slice(0, 40) } : {}),
      ...(attrs.inputmode ? { inputMode: attrs.inputmode.trim().slice(0, 24) } : {}),
      ...(attrs.min ?? attrs['aria-valuemin'] ? { minAttr: String(attrs.min ?? attrs['aria-valuemin']).trim().slice(0, 24) } : {}),
      ...(attrs.max ?? attrs['aria-valuemax'] ? { maxAttr: String(attrs.max ?? attrs['aria-valuemax']).trim().slice(0, 24) } : {}),
      ...(attrs.step ? { stepAttr: attrs.step.trim().slice(0, 24) } : {}),
      ...(attrs['aria-valuetext'] ? { ariaValuetext: attrs['aria-valuetext'].trim().slice(0, 64) } : {}),
      ...(attrs['aria-valuenow'] ? { ariaValuenow: attrs['aria-valuenow'].trim().slice(0, 24) } : {}),
      ...(attrs['aria-pressed'] === 'true' ? { ariaPressed: true } : attrs['aria-pressed'] === 'false' ? { ariaPressed: false } : {}),
      clickAttr,
      editable,
      disabled,
      required,
      invalid,
      ...(invalidExplicit !== undefined ? { invalidExplicit } : {}),
      checked,
      selected,
      expanded,
      docRect,
      vpRect,
      paintOrder: globalPo,
      stackingContext: niStack.has(ni),
      fixedOrSticky,
      fixedRootId,
      position,
      cursorPointer,
      pointerNone,
      scrollable,
      optique,
      isClickable,
      hasListener,
      parentIdx: pIdx,
      childCount: childCounts[ni] ?? 0,
      frameUid: ctx.frameUid,
      frameDepth: ctx.depth,
      frameId,
      frameSessionId: ctx.sessionId,
      frameOrigin: ctx.frameOrigin,
      frameOwnerBackendId: ctx.ownerBackendId,
      frameOriginX: ctx.originX,
      frameOriginY: ctx.originY,
      ...(shadowOf(ni) ? { inShadowDom: shadowOf(ni) as 'open' | 'closed' } : {}),
      shadowScope: shadowScopeOf(ni),
      inForm: isInsideForm(ni) || Boolean(attrs.form && attrs.form.trim()),
      isSubmitButton:
        (tag === 'INPUT' && (inputType === 'submit' || inputType === 'image')) ||
        (tag === 'BUTTON' &&
          (inputType === 'submit' ||
            ((isInsideForm(ni) || Boolean(attrs.form && attrs.form.trim())) && inputType !== 'button' && inputType !== 'reset'))),
    });
  }

  // Raccorder les <label> visibles à leur <input type="checkbox|radio"> caché
  // ET propager le texte des <label for="id">, <label> englobants ET `aria-labelledby` (W3C, isolé par ShadowRoot !)
  // aux contrôles visibles sans `aria-label` explicite (ex. Web Components Lit/Shoelace/WebAwesome/Radix/MUI).
  const labelTextByFor = new Map<string, { text: string; bid: number }>();
  const labelTextByNi = new Map<number, { text: string; bid: number }>();
  const textByScopeId = new Map<string, { text: string; bid: number }>();
  for (const r of raws) {
    const rtxt = (r.text || r.nameHint || '').trim().slice(0, 120);
    if (r.idAttr && rtxt) {
      const sk = `${r.shadowScope}:${r.idAttr}`;
      if (!textByScopeId.has(sk)) textByScopeId.set(sk, { text: rtxt, bid: r.bid });
    }
    if (r.tag === 'LABEL') {
      const bound = (r.forAttr && hiddenInputsById.get(r.forAttr)) || hiddenInputByParent.get(r.ni);
      if (bound) {
        r.inputType = bound.inputType;
        r.checked = bound.checked;
        r.disabled = r.disabled || bound.disabled;
        r.required = r.required || bound.required;
        if (bound.isDropdownHint) r.isDropdown = true;
        if (!r.nameHint && bound.nameHint) r.nameHint = bound.nameHint;
        r.isClickable = true;
      }
      if (rtxt) {
        const fk = `${r.shadowScope}:${r.forAttr}`;
        if (r.forAttr && !labelTextByFor.has(fk)) labelTextByFor.set(fk, { text: rtxt, bid: r.bid });
        if (r.forAttr && !labelTextByFor.has(`-1:${r.forAttr}`)) labelTextByFor.set(`-1:${r.forAttr}`, { text: rtxt, bid: r.bid });
        labelTextByNi.set(r.ni, { text: rtxt, bid: r.bid });
      }
    }
  }
  const LABELLED_ROLES = new Set(['combobox', 'textbox', 'searchbox', 'listbox', 'slider', 'switch', 'checkbox', 'radio', 'spinbutton', 'button']);
  for (const r of raws) {
    const isLabelTarget =
      r.tag === 'INPUT' || r.tag === 'SELECT' || r.tag === 'TEXTAREA' || r.tag === 'BUTTON' || LABELLED_ROLES.has(r.roleAttr);
    if (isLabelTarget && !r.text && (!r.nameHint || r.nameHint === r.placeholder)) {
      let resolved = '';
      const resolvedBids: number[] = [];
      if (r.labelledByAttr) {
        const parts: string[] = [];
        for (const tid of r.labelledByAttr.split(/\s+/)) {
          if (!tid) continue;
          let hit: { text: string; bid: number } | undefined;
          let sc = r.shadowScope;
          for (let hop = 0; hop < 6 && sc >= 0 && !hit; hop++) {
            hit = textByScopeId.get(`${sc}:${tid}`);
            if (!hit) {
              const p = parentOf(sc);
              sc = p >= 0 ? shadowScopeOf(p) : -1;
            }
          }
          if (!hit) hit = textByScopeId.get(`-1:${tid}`);
          if (hit && !parts.includes(hit.text)) {
            parts.push(hit.text);
            if (hit.bid > 0) resolvedBids.push(hit.bid);
          }
        }
        if (parts.length > 0) resolved = parts.join(' ').slice(0, 120);
      }
      if (!resolved && r.idAttr) {
        const hit = labelTextByFor.get(`${r.shadowScope}:${r.idAttr}`) ?? labelTextByFor.get(`-1:${r.idAttr}`);
        if (hit) {
          resolved = hit.text;
          if (hit.bid > 0) resolvedBids.push(hit.bid);
        }
      }
      if (!resolved && r.parentIdx >= 0) {
        const hit = labelTextByNi.get(r.parentIdx);
        if (hit) {
          resolved = hit.text;
          if (hit.bid > 0) resolvedBids.push(hit.bid);
        }
      }
      if (resolved) {
        r.nameHint = resolved;
        if (resolvedBids.length > 0) r.externalLabelBids = resolvedBids;
      }
    }
  }

  // ── Extraction des Enceintes Visuelles (Boîtes Gestalt) + détection Scrim ──
  for (const r of raws) {
    // Exclure les pseudo-éléments CSS (`::BEFORE`, `::AFTER`, `::MARKER`) : un voile décoratif de hero `::AFTER`
    // en `position: absolute` ne doit JAMAIS devenir le `scrim` global et polluer le Plan Z !
    if (r.tag.startsWith('::')) continue;
    const area = rectArea(r.docRect);
    if (area < 900) continue; // trop petit pour être une enceinte
    const isVisualBox = r.optique.hasBorder || r.optique.hasShadow || r.optique.bgDelta >= 0.055 || r.scrollable || r.roleAttr === 'dialog' || r.tag === 'DIALOG' || r.tag === 'FORM' || r.tag === 'FIELDSET';
    // Scrim / voile de fond :
    //   - `position: fixed|sticky` couvrant ≥ 45 % du viewport, semi-transparent (`0.15..0.92`) et ≤ 4 enfants ;
    //   - OU `position: absolute` plein-cadre (commençant près du haut `vy <= 40` et couvrant ≥ 72 % du viewport).
    const coversVp = intersectionArea(r.vpRect, [0, 0, vw, vh]) / vpArea;
    const effBgAlpha = r.optique.ownBgAlpha * r.optique.opacity;
    const isScrim =
      effBgAlpha >= 0.15 &&
      effBgAlpha <= 0.92 &&
      r.childCount <= 4 &&
      ((r.fixedOrSticky && coversVp >= 0.45) || (r.position === 'absolute' && coversVp >= 0.72 && r.vpRect[1] <= 40));
    if (!isVisualBox && !isScrim) continue;
    // Éviter le wrapper pleine-page non-scrim
    if (!isScrim && r.docRect[2] >= vw * 0.98 && r.docRect[3] >= docHeight * 0.92 && !r.fixedOrSticky) continue;
    const b: BoiteVisuelle = {
      idx: boites.length,
      backendId: r.bid,
      tag: r.tag,
      docRect: r.docRect,
      vpRect: r.vpRect,
      paintOrder: r.paintOrder,
      zPlane: 0,
      fixedOrSticky: r.fixedOrSticky,
      fixedRootId: r.fixedRootId,
      bg: r.optique.bg,
      bgDelta: r.optique.bgDelta,
      hasBorder: r.optique.hasBorder,
      hasShadow: r.optique.hasShadow,
      borderRadius: r.optique.borderRadius,
      scrollable: r.scrollable,
      isScrim,
      ...(r.pointerNone ? { pointerNone: true } : {}),
      ...(r.roleAttr ? { roleAttr: r.roleAttr } : {}),
      ...(r.pointerNone || r.roleAttr === 'status' || r.roleAttr === 'log' ? { nonBlockingOverlay: true } : {}),
      ...(!isScrim &&
      !r.fixedOrSticky &&
      r.position === 'absolute' &&
      effBgAlpha >= 0.85 &&
      (r.optique.hasShadow || r.optique.hasBorder) &&
      rectArea(r.vpRect) >= 8000 &&
      rectArea(r.vpRect) <= vpArea * 0.85 &&
      r.tag !== 'BODY' &&
      r.tag !== 'MAIN' &&
      r.tag !== 'HEADER' &&
      r.tag !== 'NAV' &&
      r.tag !== 'FOOTER'
        ? { isAbsolutePopover: true }
        : {}),
      ...(ctx.sessionId ? { frameSessionId: ctx.sessionId } : {}),
      atomes: [],
    };
    boites.push(b);
    if (isScrim && (!scrim || b.paintOrder > scrim.paintOrder)) scrim = b;
  }

  // ── Sélection des Atomes Visuels (dédupliquer les wrappers muets, garder chaque unité perceptive + vraies images) ──
  const rawByNi = new Map<number, RawNodeInfo>(raws.map((r) => [r.ni, r]));
  const rawImgByParent = new Map<number, RawNodeInfo>();
  for (const r of raws) {
    if (r.tag === 'IMG' && r.imgSrc) {
      let cur = r.parentIdx;
      for (let d = 0; d < 2 && cur >= 0; d++) {
        if (!rawImgByParent.has(cur)) rawImgByParent.set(cur, r);
        cur = parentOf(cur);
      }
    }
  }

  // Un atome est retenu s'il est :
  //  - un contrôle natif ou cliquable feuille / semi-feuille ;
  //  - une vraie image / photo / hero / avatar / logo visible (`isMediaImage`) ;
  //  - ou un porteur de texte direct (feuille textuelle, titre, prix, message d'erreur, compteur) ;
  //  - et non un simple conteneur qui ne fait que répéter exactement le texte de son unique enfant interactif.
  for (const r of raws) {
    if (r.pointerNone && !r.text && !r.nameHint && !r.imgSrc) continue;
    const hasCssBgUrl = (ni: number): boolean => {
      const bi = styleAt(ni, 22);
      return Boolean(bi && bi !== 'none' && bi.includes('url('));
    };
    const hasVisualIconGraphic = (ni: number): boolean => {
      if (hasCssBgUrl(ni)) return true;
      const kids = childrenByParent.get(ni);
      if (!kids || kids.length === 0 || kids.length > 4) return false;
      for (const k of kids) {
        const kt = tagOf(k);
        if (kt === 'SVG') return true;
        if (kt === 'IMG') {
          const kr = niRect.get(k);
          if (kr && kr[2] >= 12 && kr[3] >= 12) return true;
        }
        if (kt === 'SPAN' || kt === 'I' || kt === 'DIV') {
          if (hasCssBgUrl(k)) return true;
          const gk = childrenByParent.get(k);
          if (gk && gk.length <= 2 && gk.some((g) => tagOf(g) === 'SVG' || hasCssBgUrl(g))) return true;
        }
      }
      return false;
    };

    const isNativeControl = NATIVE_INPUT_TAGS.has(r.tag) || r.tag === 'SELECT' || r.tag === 'BUTTON' || r.tag === 'A' || r.tag === 'SUMMARY' || (r.tag === 'LABEL' && NATIVE_CHECK_TYPES.has(r.inputType));
    const isRoleControl =
      r.roleAttr === 'button' ||
      r.roleAttr === 'link' ||
      r.roleAttr === 'checkbox' ||
      r.roleAttr === 'radio' ||
      r.roleAttr === 'switch' ||
      r.roleAttr === 'option' ||
      r.roleAttr === 'tab' ||
      r.roleAttr === 'combobox' ||
      r.roleAttr === 'slider' ||
      r.roleAttr === 'textbox' ||
      r.roleAttr === 'searchbox' ||
      r.roleAttr === 'menuitem' ||
      r.roleAttr === 'menuitemradio' ||
      r.roleAttr === 'menuitemcheckbox' ||
      r.roleAttr === 'treeitem';
    const hasDirectText = (directTextByParent.get(r.ni)?.length ?? 0) > 0;
    const isEditableControl = r.editable && r.docRect[2] >= 24 && r.docRect[3] >= 16 && rectArea(r.docRect) < vpArea * 0.65;
    const isZeroTextIconBtn =
      (isNativeControl || isRoleControl || r.hasListener || r.cursorPointer) &&
      r.docRect[2] >= 14 && r.docRect[2] <= 96 && r.docRect[3] >= 14 && r.docRect[3] <= 96 &&
      (hasVisualIconGraphic(r.ni) ||
        ((r.tag === 'BUTTON' || r.roleAttr === 'button' || (r.tag === 'A' && (r.hasListener || r.cursorPointer))) &&
          r.docRect[2] >= 20 &&
          r.docRect[3] >= 20 &&
          (r.optique.isSolidFill || r.optique.hasBorder)));
    const isVisualPillSwitch =
      (r.hasListener || r.cursorPointer) &&
      r.childCount <= 2 &&
      r.docRect[2] >= 16 && r.docRect[2] <= 76 && r.docRect[3] >= 14 && r.docRect[3] <= 44 &&
      (r.optique.isSolidFill || r.optique.hasBorder) &&
      r.optique.borderRadius >= 6;
    const isCustomClickable = (r.hasListener || r.cursorPointer) && r.childCount <= 4 && (r.text.length > 0 || r.nameHint.length > 0) && rectArea(r.docRect) < vpArea * 0.45;
    const isLeafText = hasDirectText && r.text.length > 0 && r.childCount <= 3;
    const isRichTableCell = inlineRichTableCellNis.has(r.ni) && r.text.length > 0;
    const isLabelWithText = r.tag === 'LABEL' && r.text.length > 0 && r.childCount <= 4;
    const isEditorialBlock = (r.isProseBlock && r.text.length >= 28) || (EDITORIAL_HEADING_TAGS.has(r.tag) && r.text.length >= 2);
    const isSemanticMetric = r.hasRatingCue || (r.nameHint.length > 0 && /★|⭐|\/5|\/10|étoiles?|stars?/i.test(r.nameHint));
    const isMediaImage = Boolean(r.imgSrc) && r.docRect[2] >= 48 && r.docRect[3] >= 48 && r.mediaKind !== 'icon';
    // Préserver aussi les images informatives compactes (formules mathématiques Wolfram/LaTeX, badges, schémas avec `alt` explicite — y compris `data:image/*` inline)
    const isInformativeImg =
      r.tag === 'IMG' &&
      r.docRect[2] >= 16 &&
      r.docRect[3] >= 12 &&
      r.optique.opacity >= 0.15 &&
      r.nameHint.trim().length >= 1 &&
      !/^(?:logo|icon|avatar|spinner|loading|spacer|pixel|bullet|arrow|chevron|close|menu|search)$/i.test(r.nameHint.trim());
    const isIconBtn =
      (isNativeControl || isRoleControl) &&
      (r.nameHint.length > 0 ||
        r.text.length > 0 ||
        r.isDropdown ||
        r.tag === 'INPUT' ||
        r.tag === 'SELECT' ||
        r.tag === 'TEXTAREA' ||
        r.roleAttr === 'slider' ||
        r.roleAttr === 'switch' ||
        r.roleAttr === 'checkbox' ||
        r.roleAttr === 'radio' ||
        r.roleAttr === 'spinbutton' ||
        r.roleAttr === 'combobox');

    // Exclure les pseudo-éléments CSS (`::BEFORE`, `::AFTER`, `::MARKER`) : aucun contrôle DOM réel, polluent graphe & hit-test
    if (r.tag.startsWith('::')) continue;

    if (!isIconBtn && !isCustomClickable && !isEditableControl && !isZeroTextIconBtn && !isVisualPillSwitch && !isLeafText && !isRichTableCell && !isLabelWithText && !isEditorialBlock && !isSemanticMetric && !isMediaImage && !isInformativeImg) continue;

    // Éviter le doublon d'un <a> image-seule quand son enfant <img> porte déjà le href et l'imgSrc
    if (r.isImgLinkOnly && rawImgByParent.has(r.ni)) continue;

    // Éviter le doublon d'un <span>/<i> interne à l'intérieur d'un <button>/<a> déjà retenu (texte identique ou icône vide)
    if (!isNativeControl && !isRoleControl && !r.hasListener && !isMediaImage && r.parentIdx >= 0) {
      const p = rawByNi.get(r.parentIdx);
      if (
        p &&
        (INTERACTIVE_TAGS.has(p.tag) || p.roleAttr === 'button' || p.roleAttr === 'link') &&
        ((p.text === r.text && r.text.length > 0) || (!r.text && !r.nameHint && !p.text))
      ) {
        continue;
      }
    }
    preCandidates.push(r);
  }

  for (const walkChild of childFramesToWalk) walkChild();
  };

  extractDoc(mainDocs, 0, mainStrings, {
    depth: 0,
    originX: 0,
    originY: 0,
    clipRect: null,
    hostOpacity: 1,
    hostBg: BLANC,
    hostFixedRootId: 0,
    hostPaintOrder: 0,
    sessionId: null,
    frameOrigin: 'main',
    ownerBackendId: 0,
    dpr,
    frameUid: 0,
  });
  const pageBg = rootPageBg;

  // Déduplication des wrappers imbriqués de texte strictement identique au même endroit (±16 px)
  // (ex. Booking 4× « Petit-déjeuner compris » sur <div>/<label>/<span>) — garde le contrôle le plus natif et le plus serré,
  // sans jamais éliminer une <img> ou fusionner un <input type="checkbox"> avec un élément éloigné.
  const controlSpecRank = (r: RawNodeInfo): number => {
    if (r.tag === 'INPUT' || r.tag === 'SELECT' || r.tag === 'TEXTAREA') return 10;
    if (r.tag === 'BUTTON') return 9;
    if (r.tag === 'A' && r.href) return 8;
    if (r.tag === 'LABEL' && NATIVE_CHECK_TYPES.has(r.inputType)) return 7;
    if (r.isDropdown) return 7;
    if (/^(?:checkbox|radio|switch|combobox|button|link|tab|slider|option|menuitem|menuitemradio|menuitemcheckbox|treeitem)$/.test(r.roleAttr)) return 6;
    if (r.isClickable) return 4;
    return 1;
  };
  const atomCandidates: RawNodeInfo[] = [];
  const seenByNormText = new Map<string, number[]>();
  for (const r of preCandidates) {
    if (r.tag === 'IMG' || (r.imgSrc && !r.text)) {
      atomCandidates.push(r);
      continue;
    }
    const normTxt = (r.text || r.nameHint).replace(/\s+/g, ' ').trim().toLowerCase();
    if (normTxt.length < 2) {
      atomCandidates.push(r);
      continue;
    }
    const bucket = seenByNormText.get(normTxt);
    let merged = false;
    if (bucket) {
      for (let bi = 0; bi < bucket.length; bi++) {
        const outIdx = bucket[bi];
        const prev = atomCandidates[outIdx];
        if (!prev || prev.tag === 'IMG' || prev.fixedRootId !== r.fixedRootId || prev.frameUid !== r.frameUid) continue;
        // Never dedupe away a visible `<label>` / `aria-labelledby` source into the very control that
        // references it via `externalLabelBids` (e.g. Material-UI floating labels overlapping `<input>`),
        // so the label undergoes full zPlane/Layer 1B optical auditing and `world.labelOf()` surfaces it cleanly.
        if (
          (prev.externalLabelBids && prev.externalLabelBids.includes(r.bid)) ||
          (r.externalLabelBids && r.externalLabelBids.includes(prev.bid))
        ) {
          continue;
        }
        const nearXY = Math.abs(prev.docRect[0] - r.docRect[0]) <= 18 && Math.abs(prev.docRect[1] - r.docRect[1]) <= 18;
        const nested = rectContains(prev.docRect, r.docRect, 6) || rectContains(r.docRect, prev.docRect, 6);
        if (!nearXY && !nested) continue;
        // Deux wrappers du même texte superposés : garder le plus spécifique (ou le plus serré à spécificité égale)
        const rankPrev = controlSpecRank(prev);
        const rankCur = controlSpecRank(r);
        const curWins = rankCur > rankPrev || (rankCur === rankPrev && rectArea(r.docRect) < rectArea(prev.docRect));
        if (curWins) {
          // Préserver les attributs utiles (checked, dropdown, rating, valeur) du perdant si le gagnant ne les a pas
          if (prev.isDropdown && !r.isDropdown) r.isDropdown = true;
          if (prev.hasRatingCue && !r.hasRatingCue) r.hasRatingCue = true;
          if (prev.checked !== null && r.checked === null) r.checked = prev.checked;
          if (prev.valeur && !r.valeur) r.valeur = prev.valeur;
          atomCandidates[outIdx] = r;
        } else {
          if (r.isDropdown && !prev.isDropdown) prev.isDropdown = true;
          if (r.hasRatingCue && !prev.hasRatingCue) prev.hasRatingCue = true;
          if (r.checked !== null && prev.checked === null) prev.checked = r.checked;
          if (r.valeur && !prev.valeur) prev.valeur = r.valeur;
        }
        merged = true;
        break;
      }
    }
    if (!merged) {
      const idxOut = atomCandidates.length;
      atomCandidates.push(r);
      if (bucket) bucket.push(idxOut);
      else seenByNormText.set(normTxt, [idxOut]);
    }
  }

  // Échantillonnage STRATIFIÉ PLEIN-DOCUMENT (Palier 2 — zéro « trou de serrure ») :
  // Plus aucun bandeau d'en-tête ou rail de 350 cases de filtres ne peut affamer la grille
  // centrale, les prix sous le pli, les photos produits ou la barre de pagination à y=5000 px !
  let selectedRaws = atomCandidates;
  if (atomCandidates.length > maxAtomes) {
    const PRICE_CUR_RE = /(?:€|\$|£|¥|\bCHF\b|\bEUR\b|\bUSD\b)/;
    const COUNTER_RE = /\b\d[\d\s\u00a0.,]*\s*(?:results?|r[ée]sultats?|products?|produits?|items?|annonces?|offres?|articles?|[ée]tablissements?|h[ôo]tels?|logements?|livres?|books?)\b/i;
    const PAG_HREF_RE = /(?:[?&](?:page|p|pg|offset|start|paged)=\d+|\/(?:page|pages|seite|pagina)[/_-]\d+)/i;
    const PAG_TEXT_RE = /^(?:suivant|pr[ée]c[ée]dent|next|previous|page\s+\d+|afficher\s+plus|voir\s+plus|load\s+more|show\s+more|\d{1,3})$/i;
    const HEADER_CUTOFF = Math.min(180, vh * 0.25);

    const isFormOrFilter = (r: RawNodeInfo): boolean =>
      NATIVE_INPUT_TAGS.has(r.tag) ||
      r.tag === 'SELECT' ||
      r.isDropdown ||
      r.isToggle ||
      (r.frameDepth > 0 && (r.tag === 'BUTTON' || r.tag === 'A' || r.isClickable)) ||
      (r.tag === 'LABEL' && NATIVE_CHECK_TYPES.has(r.inputType)) ||
      /^(?:checkbox|radio|switch|slider|combobox)$/i.test(r.roleAttr);

    const isOverlayOrAlert = (r: RawNodeInfo): boolean =>
      (r.fixedOrSticky && rectArea(r.docRect) < vpArea * 0.85) ||
      r.roleAttr === 'dialog' ||
      r.roleAttr === 'alertdialog' ||
      r.roleAttr === 'alert' ||
      r.optique.redSalience >= 0.45;

    const isPaginationOrCta = (r: RawNodeInfo): boolean => {
      if (!r.isClickable) return false;
      const t = (r.text || r.nameHint).trim();
      if (r.href && PAG_HREF_RE.test(r.href)) return true;
      if (r.docRect[1] >= HEADER_CUTOFF && t.length > 0 && t.length <= 32 && PAG_TEXT_RE.test(t)) return true;
      if ((r.tag === 'BUTTON' || r.roleAttr === 'button') && (r.optique.isSolidFill || r.isDropdown) && t.length > 0 && t.length <= 42) return true;
      return false;
    };

    const isKeyMedia = (r: RawNodeInfo): boolean =>
      Boolean(r.imgSrc) && (r.mediaKind === 'hero' || r.mediaKind === 'photo') && r.docRect[2] >= 60 && r.docRect[3] >= 60;

    const scoreBase = (r: RawNodeInfo): number => {
      let sc = 0;
      const t = (r.text || r.nameHint).trim();
      const inVp = r.vpRect[1] + r.vpRect[3] > 0 && r.vpRect[1] < vh && r.vpRect[0] + r.vpRect[2] > 0 && r.vpRect[0] < vw;
      if (inVp) sc += 1.5;
      if (r.isClickable) sc += 2.0;
      if (r.frameDepth > 0 && (r.isClickable || r.editable || NATIVE_INPUT_TAGS.has(r.tag) || r.tag === 'SELECT')) sc += 4.0;
      if (r.isDropdown) sc += 3.5;
      if (r.isToggle) sc += 2.4;
      if (r.editable || r.tag === 'INPUT' || r.tag === 'SELECT' || r.tag === 'TEXTAREA') sc += 3.0;
      if (r.optique.fontSize >= 17 || r.optique.fontWeight >= 600) sc += 1.8;
      if (r.optique.redSalience > 0.4 || r.optique.isSolidFill) sc += 1.8;
      if (t && PRICE_CUR_RE.test(t) && t.length <= 64) sc += 4.2;
      if (t && COUNTER_RE.test(t) && t.length <= 80) sc += 4.5;
      if (r.tag === 'H1' || r.tag === 'H2' || r.tag === 'H3') sc += 3.2;
      if (r.mediaKind === 'hero') sc += 4.0;
      else if (r.mediaKind === 'photo') sc += 2.6 + Math.min(1.5, Math.sqrt(rectArea(r.docRect)) / 220);
      // Légère prime à la scène principale centrale (évite que le rail gauche écrase les cartes)
      if (r.docRect[0] >= vw * 0.16 || r.docRect[2] >= vw * 0.45) sc += 1.2;
      return sc;
    };

    const picked = new Set<RawNodeInfo>();
    const takeFrom = (pool: RawNodeInfo[], limit: number) => {
      if (limit <= 0 || picked.size >= maxAtomes) return;
      const rem = pool.filter((r) => !picked.has(r));
      rem.sort((a, b) => scoreBase(b) - scoreBase(a));
      const cap = Math.min(limit, maxAtomes - picked.size, rem.length);
      for (let i = 0; i < cap; i++) picked.add(rem[i]);
    };

    // Strate 1 : Calques flottants / modales / alertes (jusqu'à 13 %)
    takeFrom(atomCandidates.filter(isOverlayOrAlert), Math.round(maxAtomes * 0.13));
    // Strate 1B : Viewport actif en priorité absolue (jusqu'à 35 % — garantit qu'après un scroll profond
    // sur une page de 2 500+ nœuds, AUCUN contrôle/label/texte visible à l'écran n'est évincé !)
    {
      const inVpNow = atomCandidates.filter(
        (r) =>
          !picked.has(r) &&
          r.vpRect[1] + r.vpRect[3] > 0 &&
          r.vpRect[1] < vh &&
          r.vpRect[0] + r.vpRect[2] > 0 &&
          r.vpRect[0] < vw,
      );
      takeFrom(inVpNow, Math.round(maxAtomes * 0.35));
    }
    // Strate 2 : Pagination, CTA solides & dropdowns sur TOUT le document (jusqu'à 10 %)
    takeFrom(atomCandidates.filter(isPaginationOrCta), Math.round(maxAtomes * 0.10));
    // Strate 2B : Vraies photos & visuels hero stratifiés sur tout le document (jusqu'à 10 % — garantit les images de cartes/articles)
    {
      const mediaLimit = Math.round(maxAtomes * 0.10);
      const medias = atomCandidates.filter((r) => !picked.has(r) && isKeyMedia(r));
      if (medias.length <= mediaLimit) {
        for (const r of medias) if (picked.size < maxAtomes) picked.add(r);
      } else {
        const bands = 4;
        const hSpan = Math.max(docHeight, vh, 1);
        const perBand = Math.max(1, Math.floor(mediaLimit / bands));
        for (let b = 0; b < bands; b++) {
          const y0 = (b * hSpan) / bands;
          const y1 = ((b + 1) * hSpan) / bands;
          takeFrom(medias.filter((r) => r.docRect[1] >= y0 && (b === bands - 1 ? r.docRect[1] <= y1 + 100 : r.docRect[1] < y1)), perBand);
        }
      }
    }
    // Strate 2C : Blocs de prose éditoriale & Titres H1–H6 stratifiés sur le document (jusqu'à 12 % — garantit la densité d'article même avec 15 liens/paragraphe !)
    {
      const proseLimit = Math.round(maxAtomes * 0.12);
      const proses = atomCandidates.filter((r) => !picked.has(r) && (r.isProseBlock || EDITORIAL_HEADING_TAGS.has(r.tag)));
      if (proses.length <= proseLimit) {
        for (const r of proses) if (picked.size < maxAtomes) picked.add(r);
      } else {
        const bands = 4;
        const hSpan = Math.max(docHeight, vh, 1);
        const perBand = Math.max(1, Math.floor(proseLimit / bands));
        for (let b = 0; b < bands; b++) {
          const y0 = (b * hSpan) / bands;
          const y1 = ((b + 1) * hSpan) / bands;
          takeFrom(proses.filter((r) => r.docRect[1] >= y0 && (b === bands - 1 ? r.docRect[1] <= y1 + 100 : r.docRect[1] < y1)), perBand);
        }
      }
    }
    // Strate 3 : Bandeau d'en-tête / recherche plafonné pour éviter le spam méga-menu (jusqu'à 10 %)
    takeFrom(atomCandidates.filter((r) => r.docRect[1] < HEADER_CUTOFF), Math.round(maxAtomes * 0.10));
    // Strate 4 : Contrôles natifs de formulaires, listes déroulantes & filtres sur tout le document, plafonné (jusqu'à 17 %)
    // On stratifie verticalement aussi les filtres pour garder le haut ET le bas d'une longue colonne filtres.
    {
      const formLimit = Math.round(maxAtomes * 0.17);
      const forms = atomCandidates.filter((r) => !picked.has(r) && isFormOrFilter(r));
      if (forms.length <= formLimit) {
        for (const r of forms) if (picked.size < maxAtomes) picked.add(r);
      } else {
        const bands = 4;
        const hSpan = Math.max(docHeight, vh, 1);
        const perBand = Math.max(1, Math.floor(formLimit / bands));
        for (let b = 0; b < bands; b++) {
          const y0 = (b * hSpan) / bands;
          const y1 = ((b + 1) * hSpan) / bands;
          takeFrom(forms.filter((r) => r.docRect[1] >= y0 && (b === bands - 1 ? r.docRect[1] <= y1 + 100 : r.docRect[1] < y1)), perBand);
        }
      }
    }
    // Strate 5 : Contenu & cartes de la scène principale stratifiés sur TOUTES les bandes verticales (0..docHeight)
    const remainingBudget = maxAtomes - picked.size;
    if (remainingBudget > 0) {
      const rest = atomCandidates.filter((r) => !picked.has(r));
      const hSpan = Math.max(docHeight, vh, 1);
      const nBands = Math.min(8, Math.max(2, Math.ceil(hSpan / Math.max(vh, 650))));
      const perBand = Math.max(1, Math.floor(remainingBudget / nBands));
      for (let b = 0; b < nBands; b++) {
        const y0 = (b * hSpan) / nBands;
        const y1 = ((b + 1) * hSpan) / nBands;
        takeFrom(rest.filter((r) => r.docRect[1] >= y0 && (b === nBands - 1 ? r.docRect[1] <= y1 + 200 : r.docRect[1] < y1)), perBand);
      }
      // Redistribuer tout reliquat vers les meilleurs candidats restants du document entier
      if (picked.size < maxAtomes) {
        takeFrom(rest, maxAtomes - picked.size);
      }
    }

    selectedRaws = [...picked].sort((a, b) => (a.docRect[1] - b.docRect[1]) || (a.docRect[0] - b.docRect[0]));
  }

  // ── Construction des AtomeVisuel ──
  const atomes: AtomeVisuel[] = selectedRaws.map((r, idx) => {
    const inViewport = r.vpRect[0] + r.vpRect[2] > 0 && r.vpRect[1] + r.vpRect[3] > 0 && r.vpRect[0] < vw && r.vpRect[1] < vh;
    const offscreenBelow = !inViewport && r.vpRect[1] >= vh;
    return {
      idx,
      backendId: r.bid,
      tag: r.tag,
      inputType: r.inputType,
      roleAttr: r.roleAttr,
      texte: (r.text || r.nameHint).trim().slice(0, 2400),
      ...(r.externalLabelBids && !r.text ? { externalLabelBids: r.externalLabelBids } : {}),
      ...(!r.text && r.nameHint ? { ariaLabelOnly: true } : {}),
      valeur: r.inputType === 'password' && r.valeur ? '•••' : r.valeur,
      placeholder: r.placeholder,
      href: r.href,
      ...(r.imgSrc ? { imgSrc: r.imgSrc } : {}),
      ...(r.hasBgImage ? { hasBgImage: true } : {}),
      ...(r.mediaKind ? { mediaKind: r.mediaKind } : {}),
      ...(r.hasPopup ? { hasPopup: r.hasPopup } : {}),
      ...(r.isDropdown ? { isDropdown: true } : {}),
      ...(r.isInlineProseLink ? { isInlineProseLink: true } : {}),
      ...(r.isToggle ? { isToggle: true } : {}),
      ...(r.isTab ? { isTab: true } : {}),
      ...(r.isImgLinkOnly ? { isImgLinkOnly: true } : {}),
      ...(r.isProseBlock ? { isProseBlock: true } : {}),
      ...(r.proseParentBid > 0 ? { proseParentBid: r.proseParentBid } : {}),
      ...(r.parentTextRatio < 1 ? { parentTextRatio: r.parentTextRatio } : {}),
      ...(r.childLinkCount > 0 ? { childLinkCount: r.childLinkCount } : {}),
      ...(r.hasChevronCue ? { hasChevronCue: true } : {}),
      ...(r.hasRatingCue ? { hasRatingCue: true } : {}),
      ...(r.isBreadcrumb ? { isBreadcrumb: true } : {}),
      ...(r.isMainContent ? { isMainContent: true } : {}),
      ...(r.isClipped ? { isClipped: true } : {}),
      clickPoint: r.clickPoint,
      docRect: r.docRect,
      vpRect: r.vpRect,
      paintOrder: r.paintOrder,
      zPlane: 0,
      fixedOrSticky: r.fixedOrSticky,
      fixedRootId: r.fixedRootId,
      inViewport,
      offscreenBelow,
      occludedRatio: 0,
      occluded: false,
      occludedBy: 0,
      occludesOthers: false,
      optique: r.optique,
      cursorPointer: r.cursorPointer,
      isClickable: r.isClickable,
      hasListener: r.hasListener,
      ...(r.pointerNone ? { pointerNone: true } : {}),
      isNativeInput: NATIVE_INPUT_TAGS.has(r.tag) && !NATIVE_CHECK_TYPES.has(r.inputType) && !NATIVE_BTN_INPUT_TYPES.has(r.inputType),
      isNativeButton: r.tag === 'BUTTON' || (r.tag === 'INPUT' && NATIVE_BTN_INPUT_TYPES.has(r.inputType)),
      isNativeLink: r.tag === 'A' && Boolean(r.href || r.isClickable),
      isNativeSelect: r.tag === 'SELECT',
      isNativeCheckRadio: (r.tag === 'INPUT' || r.tag === 'LABEL') && NATIVE_CHECK_TYPES.has(r.inputType) && !r.isDropdown,
      isEditable: r.editable || (NATIVE_INPUT_TAGS.has(r.tag) && !NATIVE_CHECK_TYPES.has(r.inputType) && !NATIVE_BTN_INPUT_TYPES.has(r.inputType) && r.inputType !== 'hidden'),
      checked: r.isDropdown ? null : r.checked,
      selected: r.selected,
      disabled: r.disabled,
      expanded: r.expanded,
      required: r.required,
      invalid: r.invalid,
      ...(r.invalidExplicit !== undefined ? { invalidExplicit: r.invalidExplicit } : {}),
      boiteParente: -1,
      childCount: r.childCount,
      displayId: 0,
      ...(r.frameDepth > 0
        ? {
            frameDepth: r.frameDepth,
            ...(r.frameId ? { frameId: r.frameId } : {}),
            ...(r.frameSessionId ? { frameSessionId: r.frameSessionId } : {}),
            frameOrigin: r.frameOrigin === 'cross-origin' ? 'cross-origin' : 'same-origin',
            ...(r.frameOwnerBackendId > 0 ? { frameOwnerBackendId: r.frameOwnerBackendId } : {}),
            frameOffset: [r.frameOriginX, r.frameOriginY] as [number, number],
          }
        : {}),
      ...(r.inShadowDom ? { inShadowDom: r.inShadowDom } : {}),
      ...(r.inForm ? { inForm: true } : {}),
      ...(r.isSubmitButton ? { isSubmitButton: true } : {}),
      ...(r.domName ? { domName: r.domName } : {}),
      ...(r.idAttr ? { domId: r.idAttr.trim().slice(0, 80) } : {}),
      ...(r.forAttr ? { forAttr: r.forAttr.trim().slice(0, 80) } : {}),
      ...(r.testId ? { testId: r.testId } : {}),
      ...(r.autocomplete ? { autocomplete: r.autocomplete } : {}),
      ...(r.inputMode ? { inputMode: r.inputMode } : {}),
      ...(r.minAttr ? { minAttr: r.minAttr } : {}),
      ...(r.maxAttr ? { maxAttr: r.maxAttr } : {}),
      ...(r.stepAttr ? { stepAttr: r.stepAttr } : {}),
      ...(r.ariaValuetext ? { ariaValuetext: r.ariaValuetext } : {}),
      ...(r.ariaValuenow ? { ariaValuenow: r.ariaValuenow } : {}),
      ...(r.ariaPressed !== undefined ? { ariaPressed: r.ariaPressed } : {}),
    };
  });

  // ── Décomposition en Plans Z réels (Plan 0 = scène, Plan 1 = modale/bandeau/tiroir, Plan 2 = popover/menu) ──
  decomposerPlansZ(atomes, boites, scrim, vw, vh);

  // Index des atomes `pointer-events: none` pour éviter qu'une image décorative transparente n'occlut la page
  const pointerNoneAtomIdx = new Set<number>();
  for (let i = 0; i < selectedRaws.length; i++) {
    if (selectedRaws[i].pointerNone) pointerNoneAtomIdx.add(i);
  }

  // ── Occlusion 2D en masse par Paint Order exact (O(N · K_occluders)) ──
  calculerOcclusion2D(atomes, boites, scrim, security, pointerNoneAtomIdx);

  // ── Rattachement de chaque atome à son enceinte visuelle la plus serrée (même plan Z) ──
  // Tri des boîtes par surface croissante : la première qui contient l'atome est la plus serrée.
  const boitesParAire = [...boites].filter((b) => !b.isScrim).sort((a, b) => rectArea(a.docRect) - rectArea(b.docRect));
  for (const a of atomes) {
    const aArea = rectArea(a.docRect);
    for (const b of boitesParAire) {
      if (b.zPlane !== a.zPlane) continue;
      if ((b.frameSessionId ?? '') !== (a.frameSessionId ?? '')) continue;
      if (rectArea(b.docRect) <= aArea * 1.05) continue;
      if (rectContains(b.docRect, a.docRect, 4)) {
        a.boiteParente = b.idx;
        b.atomes.push(a.idx);
        break;
      }
    }
  }

  // ── Détection Gestalt des pilules/filtres actifs purement visuels (sans aria-pressed/data-state) ──
  detecterPilulesFiltresActives(atomes);

  const plansSet = new Set<number>([0]);
  let nbAtomesIframe = 0;
  let nbAtomesShadowOpen = 0;
  let nbAtomesShadowClosed = 0;
  for (const a of atomes) {
    plansSet.add(a.zPlane);
    if ((a.frameDepth ?? 0) > 0) nbAtomesIframe++;
    if (a.inShadowDom === 'open') nbAtomesShadowOpen++;
    else if (a.inShadowDom === 'closed') nbAtomesShadowClosed++;
  }
  const plansZ = [...plansSet].sort((a, b) => b - a);

  return {
    vw,
    vh,
    scrollX,
    scrollY,
    docWidth,
    docHeight,
    pageBg,
    atomes,
    boites,
    scrim,
    plansZ,
    framesStats: {
      nbDocuments,
      nbIframesSameOrigin,
      nbIframesCrossOrigin,
      nbAtomesIframe,
      nbAtomesShadowOpen,
      nbAtomesShadowClosed,
    },
    security,
    dureeMs: Date.now() - t0,
  };
}

/**
 * Sépare la page en plans Z discrets :
 *  - Plan 0 : le document principal (et barres d'en-tête/pied qui ne bloquent pas)
 *  - Plan 1 : calques posés DEVANT la page (modale, bandeau cookies, tiroir filtres, dialog)
 *  - Plan 2 : popovers / menus déroulants / autocomplétions posés AU-DESSUS d'un Plan 1 ou flottants compacts à très haut paintOrder
 */
function decomposerPlansZ(atomes: AtomeVisuel[], boites: BoiteVisuelle[], scrim: BoiteVisuelle | null, vw: number, vh: number): void {
  const vpArea = Math.max(1, vw * vh);
  const scrimPo = scrim ? scrim.paintOrder : -1;

  // Regrouper les atomes par fixedRootId pour distinguer une coque plein-écran d'un vrai calque flottant
  const byFixedRoot = new Map<number, AtomeVisuel[]>();
  for (const a of atomes) {
    if (a.fixedRootId > 0) {
      let arr = byFixedRoot.get(a.fixedRootId);
      if (!arr) { arr = []; byFixedRoot.set(a.fixedRootId, arr); }
      arr.push(a);
    }
  }

  // Un calque fixe est une « coque d'application » (reste en Plan 0) s'il porte > 65 % de tous les atomes
  // (jamais appliqué à un iframe `position: fixed` comme une CMP Sourcepoint/Didomi posée sur une page légère).
  const floatingFixedRoots = new Set<number>();
  for (const [rootId, members] of byFixedRoot) {
    const allInIframe = members.every((m) => (m.frameDepth ?? 0) > 0);
    if (!allInIframe && atomes.length > 0 && members.length / atomes.length > 0.65) continue;
    // Calculer la boîte englobante du calque fixe
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    let maxPo = 0;
    for (const m of members) {
      x1 = Math.min(x1, m.vpRect[0]);
      y1 = Math.min(y1, m.vpRect[1]);
      x2 = Math.max(x2, m.vpRect[0] + m.vpRect[2]);
      y2 = Math.max(y2, m.vpRect[1] + m.vpRect[3]);
      if (m.paintOrder > maxPo) maxPo = m.paintOrder;
    }
    const h = Math.max(0, y2 - y1);
    const w = Math.max(0, x2 - x1);
    const fracVp = (w * h) / vpArea;
    // Un tiroir mobile replié hors-écran (`left: -280px` / `translateX(-100%)` / hors viewport) n'est PAS un overlay visible !
    const isOffscreenDrawer = x2 <= 2 || x1 >= vw - 2 || y2 <= 2 || y1 >= vh - 2;
    // Une barre de nav collée tout en haut, un rail latéral de navigation/TOC permanent sur desktop,
    // une minuscule pastille de coin (< 1,5 % du viewport) OU un rail fixe situé DERRIÈRE un scrim actif
    // (`maxPo < scrimPo`) reste en Plan 0 (évite qu'un sidebar `position: fixed` n'écrase `MAIN_STAGE` en OVERLAY !).
    const behindScrim = scrimPo >= 0 && maxPo < scrimPo;
    const aboveActiveScrim = scrimPo >= 0 && maxPo > scrimPo;
    const isThinTopHeader = y1 <= 8 && h <= 88 && w >= vw * 0.55 && !aboveActiveScrim;
    const isTinyCornerBadge = fracVp < 0.015 && members.length <= 2 && !aboveActiveScrim;
    const hasDialogMember = members.some((m) => m.tag === 'DIALOG' || m.roleAttr === 'dialog' || m.roleAttr === 'alertdialog');
    const isDockedLeftRail = x1 <= 40 && x2 <= vw * 0.32 && w <= vw * 0.28;
    const isDockedRightRail = x2 >= vw - 40 && x1 >= vw * 0.68 && w <= vw * 0.28;
    const isDockedSideRail =
      !allInIframe &&
      !aboveActiveScrim &&
      !hasDialogMember &&
      vw >= 900 &&
      h >= vh * 0.35 &&
      (isDockedLeftRail || isDockedRightRail);
    // Non-blocking fixed toast / live notification (`pointer-events: none` or compact non-interactive `role="status"`/`"log"`/`"alert"`):
    // must NEVER be promoted as an opaque blocking overlay that occludes underlying controls!
    const allPointerNone = members.length > 0 && members.every((m) => Boolean(m.pointerNone));
    const hasLiveToastRole = members.some((m) => m.roleAttr === 'status' || m.roleAttr === 'log' || (m.roleAttr === 'alert' && Boolean(m.pointerNone)));
    const hasInteractiveCtrl = members.some((m) => m.isNativeButton || m.isNativeLink || m.isNativeInput || m.isNativeSelect || m.isClickable);
    const isNonBlockingToast =
      !aboveActiveScrim &&
      !hasDialogMember &&
      (allPointerNone || (hasLiveToastRole && !hasInteractiveCtrl && fracVp < 0.16));
    if (!isOffscreenDrawer && !isThinTopHeader && !isTinyCornerBadge && !behindScrim && !isDockedSideRail && !isNonBlockingToast) {
      floatingFixedRoots.add(rootId);
    }
  }

  // Boîtes dialog / popover explicites (y compris `position: absolute` opaques avec ombre/bordure peintes AU-DESSUS d'atomes du flux,
  // ex. datepickers Booking / Google Flights / Airbnb, autocomplétions, menus Radix/MUI)
  const modalBoxes: BoiteVisuelle[] = [];
  for (const b of boites) {
    if (b.isScrim) { b.zPlane = 1; continue; }
    const aboveScrim = scrimPo >= 0 && b.paintOrder > scrimPo;
    let overlapsBehindFlow = false;
    if (b.isAbsolutePopover && !aboveScrim) {
      let coveredBehind = 0;
      for (const a of atomes) {
        if (a.paintOrder >= b.paintOrder || a.fixedRootId > 0) continue;
        const aArea = rectArea(a.vpRect);
        if (aArea <= 0) continue;
        if (intersectionArea(b.vpRect, a.vpRect) >= Math.min(120, aArea * 0.5)) {
          coveredBehind++;
          if (coveredBehind >= 2) { overlapsBehindFlow = true; break; }
        }
      }
    }
    const isFloatingBox =
      (b.fixedRootId > 0 && floatingFixedRoots.has(b.fixedRootId)) ||
      b.tag === 'DIALOG' ||
      aboveScrim ||
      overlapsBehindFlow;
    if (isFloatingBox) {
      b.zPlane = 1;
      modalBoxes.push(b);
    }
  }

  // Affecter Plan 1 aux atomes des calques flottants ou au-dessus du scrim ou dans une boîte modale
  for (const a of atomes) {
    const aboveScrim = scrimPo >= 0 && a.paintOrder > scrimPo;
    if ((a.fixedRootId > 0 && floatingFixedRoots.has(a.fixedRootId)) || aboveScrim) {
      a.zPlane = 1;
      continue;
    }
    for (const mb of modalBoxes) {
      if (a.paintOrder >= mb.paintOrder && rectContains(mb.vpRect, a.vpRect, 4)) {
        a.zPlane = 1;
        break;
      }
    }
  }

  // Détection Plan 2 : boîte flottante compacte (dropdown/popover/listbox, ≤ 35 % du viewport, ombre ou bordure, paintOrder > un autre calque Plan 1)
  // Un bouton/titre/barre interne appartenant au MÊME `fixedRootId` et inclus dans sa modale parente reste sur Plan 1 !
  const NON_POPOVER_TAGS = new Set(['BUTTON', 'A', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P', 'SPAN', 'LABEL', 'INPUT', 'SELECT', 'TEXTAREA']);
  const maxPlan1Po = atomes.reduce((m, a) => (a.zPlane === 1 ? Math.max(m, a.paintOrder) : m), -1);
  for (const b of boites) {
    if (b.isScrim || NON_POPOVER_TAGS.has(b.tag)) continue;
    const areaFrac = rectArea(b.vpRect) / vpArea;
    if (areaFrac > 0.01 && areaFrac <= 0.35 && (b.hasShadow || b.hasBorder) && b.zPlane === 1 && maxPlan1Po > 0) {
      // Vérifie si cette boîte recouvre une AUTRE boîte Plan 1 (hors simple enfant interne du même calque fixe)
      const coversPlan1 = modalBoxes.some(
        (other) =>
          other !== b &&
          b.paintOrder > other.paintOrder &&
          !(b.fixedRootId > 0 && b.fixedRootId === other.fixedRootId && rectContains(other.vpRect, b.vpRect, 6)) &&
          intersectionArea(b.vpRect, other.vpRect) > rectArea(b.vpRect) * 0.25,
      );
      if (coversPlan1) {
        b.zPlane = 2;
        for (const a of atomes) {
          if (a.zPlane === 1 && a.paintOrder >= b.paintOrder && rectContains(b.vpRect, a.vpRect, 4)) {
            a.zPlane = 2;
          }
        }
      }
    }
  }
}

/**
 * Calcule la fraction d'occlusion 2D de chaque atome à partir de l'ordre de peinture exact Blink.
 * Un occulteur est une enceinte visuelle (Plan Z ≥ 1 ou scrim ou boîte opaque à paintOrder supérieur)
 * qui recouvre géométriquement un atome de plan inférieur ou de paintOrder strictement inférieur.
 */
function calculerOcclusion2D(
  atomes: AtomeVisuel[],
  boites: BoiteVisuelle[],
  scrim: BoiteVisuelle | null,
  security?: PerceptualSecurityStats,
  pointerNoneAtomIdx?: ReadonlySet<number>,
): void {
  // Candidats occulteurs : scrim + boîtes visuelles opaques de Plan Z >= 1 (modales, bandeaux, tiroirs, popovers)
  const occluders: BoiteVisuelle[] = [];
  if (scrim) occluders.push(scrim);
  for (const b of boites) {
    if (b.isScrim) continue;
    // A `pointer-events: none` or non-blocking status/log toast box is click-through and NEVER occludes controls beneath it.
    if (b.pointerNone || b.nonBlockingOverlay) continue;
    if (b.zPlane >= 1 && (b.bg[3] >= 0.6 || b.bgDelta >= 0.04 || b.hasBorder || b.hasShadow) && rectArea(b.vpRect) >= 1600) {
      occluders.push(b);
    }
  }

  // Candidats occulteurs opaques intra-plan (Plan 0 : carte/div/image opaque peinte AU-DESSUS d'un nœud texte caché dessous).
  // Une `<img>` décorative `pointer-events: none` ou `.svg` (souvent semi-transparente/ajourée) est exclue ici :
  // la Parité Perceptuelle Couche 1B (pixels RGB réels) reste souveraine si elle masquait réellement du texte !
  const samePlaneOpaqueCovers: AtomeVisuel[] = [];
  for (const a of atomes) {
    if (a.zPlane !== 0) continue;
    const isSolidImgCover =
      a.tag === 'IMG' &&
      a.optique.opacity >= 0.85 &&
      !pointerNoneAtomIdx?.has(a.idx) &&
      !(a.imgSrc && /\.svg(?:[?#]|$)/i.test(a.imgSrc));
    const isOpaquePaint = a.optique.ownBgAlpha * a.optique.opacity >= 0.85 || isSolidImgCover;
    if (isOpaquePaint && rectArea(a.vpRect) >= 600) {
      samePlaneOpaqueCovers.push(a);
    }
  }

  if (occluders.length === 0 && samePlaneOpaqueCovers.length === 0) return;

  const occluderHitBox = new Set<number>();
  const occluderHitKeys = new Set<string>();
  const occluderFixedRoots = new Set<number>();
  for (const a of atomes) {
    const aArea = rectArea(a.vpRect);
    if (aArea <= 0) continue;
    let bestRatio = 0;
    let bestOcc: BoiteVisuelle | null = null;
    for (const occ of occluders) {
      // A scrim wrapper must never occlude its own descendant dialog rendered after it in the same fixed root
      if (occ.isScrim && a.fixedRootId > 0 && a.fixedRootId === occ.fixedRootId && a.paintOrder >= occ.paintOrder) continue;
      // Un occulteur ne recouvre que ce qui est DESSOUS (plan Z strictement inférieur, ou même plan avec paintOrder strictement inférieur et autre calque fixe)
      if (occ.zPlane < a.zPlane) continue;
      if (occ.zPlane === a.zPlane) {
        if (occ.isScrim) {
          if (a.paintOrder >= occ.paintOrder) continue;
        } else {
          if (a.fixedRootId > 0 && a.fixedRootId === occ.fixedRootId) continue;
          if (a.paintOrder >= occ.paintOrder) continue;
        }
      }
      const inter = intersectionArea(a.vpRect, occ.vpRect);
      if (inter <= 0) continue;
      const ratio = inter / aArea;
      if (ratio > bestRatio) {
        bestRatio = ratio;
        bestOcc = occ;
      }
    }
    if (bestRatio > 0.05) {
      a.occludedRatio = Math.min(1, bestRatio);
      if (bestRatio >= 0.65 && bestOcc) {
        a.occluded = true;
        a.occludedBy = bestOcc.backendId;
        occluderHitBox.add(bestOcc.idx);
        occluderHitKeys.add(`${bestOcc.frameSessionId ?? ''}:${bestOcc.backendId}`);
        if (bestOcc.fixedRootId > 0) occluderFixedRoots.add(bestOcc.fixedRootId);
      }
    }

    // Parité Perceptuelle intra-plan : si un élément opaque peint APRÈS `a` (paintOrder strictement supérieur)
    // recouvre ≥ 85 % de la boîte de `a` avec un texte différent, `a` est physiquement caché derrière !
    if (!a.occluded && a.zPlane === 0 && samePlaneOpaqueCovers.length > 0) {
      const targetIsInteractive = Boolean(
        a.isNativeButton || a.isNativeLink || a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio || a.isClickable,
      );
      for (const top of samePlaneOpaqueCovers) {
        if (top.idx === a.idx || top.backendId === a.backendId) continue;
        if (top.paintOrder <= a.paintOrder) continue;
        if ((top.frameSessionId ?? '') !== (a.frameSessionId ?? '')) continue;
        // A click-through `pointer-events: none` or `role="status"`/`"log"` toast must never occlude interactive controls beneath it
        // (while non-interactive hidden text remains protected by same-plane occlusion + Layer 1B RGB Anti-IPI).
        if (targetIsInteractive && (pointerNoneAtomIdx?.has(top.idx) || top.roleAttr === 'status' || top.roleAttr === 'log')) continue;
        const inter = intersectionArea(a.vpRect, top.vpRect);
        if (inter <= 0) continue;
        const ratio = inter / aArea;
        if (ratio >= 0.85) {
          // Ne jamais marquer un parent interactif comme occlus par son propre enfant portant le même texte,
          // ni un lien/bouton (`<a href>`) comme occlus par sa propre `<img>` enfant (même `href`) :
          // la Parité Perceptuelle Couche 1B vérifie ensuite sur les pixels RGB réels que le texte superposé est lisible !
          if (a.texte && top.texte && (top.texte === a.texte || a.texte.includes(top.texte))) continue;
          if (top.tag === 'IMG' && (a.isNativeLink || a.isNativeButton) && a.href && top.href === a.href) continue;
          a.occludedRatio = Math.max(a.occludedRatio, Math.min(1, ratio));
          a.occluded = true;
          a.occludedBy = top.backendId;
          if (security && a.texte.trim().length > 0) {
            security.strippedHiddenNodes += 1;
            security.reasons.occluded_z_cover = (security.reasons.occluded_z_cover ?? 0) + 1;
          }
          break;
        }
      }
    }
  }

  // Marquer les atomes appartenant aux calques qui occultent réellement le dessous
  if (occluderHitBox.size > 0) {
    for (const a of atomes) {
      if (
        a.zPlane >= 1 &&
        (occluderHitKeys.has(`${a.frameSessionId ?? ''}:${a.backendId}`) ||
          (a.fixedRootId > 0 && occluderFixedRoots.has(a.fixedRootId)) ||
          (scrim && occluderHitBox.has(scrim.idx) && a.paintOrder > scrim.paintOrder))
      ) {
        a.occludesOthers = true;
      }
    }
  }

  // Anti-IPI : un contrôle dont le libellé provient d'un `<label>` / `aria-labelledby` externe occlus
  // (ex. `<label for="x">` caché derrière une bannière opaque) ne doit JAMAIS hériter de ce texte caché !
  const occludedBids = new Set<number>();
  for (const a of atomes) {
    if (a.occluded || a.opticallyInvisible) occludedBids.add(a.backendId);
  }
  if (occludedBids.size > 0) {
    for (const a of atomes) {
      if (!a.externalLabelBids || a.externalLabelBids.length === 0 || !a.texte) continue;
      if (a.externalLabelBids.some((bid) => occludedBids.has(bid))) {
        a.texte = '';
        if (security) {
          security.strippedHiddenNodes += 1;
          security.reasons.occluded_external_label = (security.reasons.occluded_external_label ?? 0) + 1;
        }
      }
    }
  }
}

const NON_FILTER_PILL_CTA_RE =
  /^(?:search|rechercher|suchen|buscar|submit|valider|confirmer|confirm|envoyer|send|apply|appliquer|reset|effacer|clear|sign\s*(?:in|up)|log\s*(?:in|out)|connexion|inscription|s['’]inscrire|get\s+started|book(?:\s+now)?|r[ée]server|buy(?:\s+now)?|acheter|pay|payer|donate|donner|spenden|close|fermer|cancel|annuler|next|suivant|previous|pr[ée]c[ée]dent|show\s+more|voir\s+plus)$/i;

function relLumRgba(c: readonly [number, number, number, number]): number {
  const lin = (v: number) => {
    const s = Math.max(0, Math.min(255, v)) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
}

function rgbDist(a: readonly [number, number, number, number], b: readonly [number, number, number, number]): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Détection Gestalt purement visuelle des pilules/boutons de filtre actifs (sans `aria-pressed` ni `data-state`) :
 * dans une rangée homogène de ≥ 3 boutons pilules frères, si une majorité (> 50 %) partage un style inactif identique
 * et qu'une minorité stricte présente un fond rempli contrasté/inversé, marque ces pilules comme `selected = true`.
 */
function detecterPilulesFiltresActives(atomes: AtomeVisuel[]): void {
  const candidates = atomes.filter((a) => {
    if (a.occluded || a.opticallyInvisible || a.zPlane !== 0) return false;
    if (a.disabled || a.isDropdown || a.isSubmitButton || a.isNativeLink) return false;
    if (!(a.tag === 'BUTTON' || a.roleAttr === 'button')) return false;
    const [, y, w, h] = a.docRect;
    if (y < 64 || w < 28 || w > 340 || h < 20 || h > 54) return false;
    const txt = a.texte.trim();
    if (txt.length < 2 || txt.length > 48) return false;
    if (NON_FILTER_PILL_CTA_RE.test(txt)) return false;
    return true;
  });
  if (candidates.length < 3) return;

  // Regrouper par (frame, rangée Y proche) puis segmenter en barres horizontales contiguës (écart ≤ 48 px)
  const byFrame = new Map<string, AtomeVisuel[]>();
  for (const c of candidates) {
    const k = `${c.frameDepth ?? 0}:${c.frameSessionId ?? ''}:${c.frameId ?? ''}`;
    let arr = byFrame.get(k);
    if (!arr) { arr = []; byFrame.set(k, arr); }
    arr.push(c);
  }

  for (const arr of byFrame.values()) {
    arr.sort((a, b) => (a.docRect[1] - b.docRect[1]) || (a.docRect[0] - b.docRect[0]));
    const rows: AtomeVisuel[][] = [];
    for (const c of arr) {
      const cy = c.docRect[1] + c.docRect[3] * 0.5;
      const row = rows.find((r) => {
        const rcy = r[0].docRect[1] + r[0].docRect[3] * 0.5;
        return Math.abs(cy - rcy) <= 12;
      });
      if (row) row.push(c);
      else rows.push([c]);
    }

    for (const row of rows) {
      if (row.length < 3) continue;
      row.sort((a, b) => a.docRect[0] - b.docRect[0]);
      // Découper en groupes contigus de pilules (gap horizontal ≤ 48 px et hauteurs similaires)
      const clusters: AtomeVisuel[][] = [[row[0]]];
      for (let i = 1; i < row.length; i++) {
        const cur = row[i];
        const grp = clusters[clusters.length - 1];
        const prev = grp[grp.length - 1];
        const gap = cur.docRect[0] - (prev.docRect[0] + prev.docRect[2]);
        const minH = Math.min(prev.docRect[3], cur.docRect[3]);
        const maxH = Math.max(prev.docRect[3], cur.docRect[3]);
        if (gap >= -4 && gap <= 48 && maxH / Math.max(1, minH) <= 1.35) {
          grp.push(cur);
        } else {
          clusters.push([cur]);
        }
      }

      const evaluateCluster = (cl: AtomeVisuel[]) => {
        if (cl.length < 3) return;
        // Si la barre/liste porte déjà une vérité DOM/ARIA explicite, ne pas superposer d'heuristique visuelle
        if (cl.some((p) => p.selected || p.checked === true)) return;

        type StyleFeat = { atom: AtomeVisuel; bg: readonly [number, number, number, number]; bgAlpha: number; bgL: number; fgL: number };
        const feats: StyleFeat[] = cl.map((atom) => {
          const ownA = atom.optique.ownBgAlpha;
          const bg = atom.optique.bg;
          return { atom, bg, bgAlpha: ownA, bgL: relLumRgba(bg), fgL: relLumRgba(atom.optique.fg) };
        });

        // Trouver le style majoritaire (style inactif de référence du groupe de filtres)
        let bestMaj: StyleFeat[] = [];
        for (const seed of feats) {
          const same = feats.filter(
            (f) =>
              Math.abs(f.bgAlpha - seed.bgAlpha) <= 0.25 &&
              Math.abs(f.bgL - seed.bgL) <= 0.08 &&
              Math.abs(f.fgL - seed.fgL) <= 0.14 &&
              rgbDist(f.bg, seed.bg) <= 30,
          );
          if (same.length > bestMaj.length) bestMaj = same;
        }
        if (bestMaj.length < 2 || bestMaj.length <= cl.length * 0.5) return;

        const majSet = new Set(bestMaj.map((f) => f.atom.idx));
        const majBg: [number, number, number, number] = [
          bestMaj.reduce((s, f) => s + f.bg[0], 0) / bestMaj.length,
          bestMaj.reduce((s, f) => s + f.bg[1], 0) / bestMaj.length,
          bestMaj.reduce((s, f) => s + f.bg[2], 0) / bestMaj.length,
          1,
        ];
        const majAlpha = bestMaj.reduce((s, f) => s + f.bgAlpha, 0) / bestMaj.length;
        const majBgL = bestMaj.reduce((s, f) => s + f.bgL, 0) / bestMaj.length;
        const majFgL = bestMaj.reduce((s, f) => s + f.fgL, 0) / bestMaj.length;

        for (const f of feats) {
          if (majSet.has(f.atom.idx)) continue;
          const lumDiff = Math.abs(f.bgL - majBgL);
          const colorDiff = rgbDist(f.bg, majBg);
          const polarityFlip = (f.bgL - f.fgL) * (majBgL - majFgL) < -0.10;
          const filledVisualShift =
            f.bgAlpha >= 0.45 && (lumDiff >= 0.22 || colorDiff >= 60 || polarityFlip);
          // Modern Tailwind/Radix subtle active highlight: transparent inactive majority (`ownBgAlpha < 0.05`)
          // vs explicit tinted active button (`ownBgAlpha >= 0.45` with real RGB tint shift `>= 8`)!
          const subtleTintShift =
            majAlpha < 0.05 && f.bgAlpha >= 0.45 && (colorDiff >= 8 || lumDiff >= 0.025);
          const borderAccentShift =
            !filledVisualShift &&
            !subtleTintShift &&
            f.atom.optique.hasBorder &&
            (colorDiff >= 45 || Math.abs(f.fgL - majFgL) >= 0.25);
          if (filledVisualShift || subtleTintShift || borderAccentShift) {
            f.atom.selected = true;
            f.atom.isToggle = true;
          }
        }
      };

      for (const cl of clusters) evaluateCluster(cl);
    }

    // 2) Piles verticales homogènes de boutons filtres (ex. sidebar gauche `Mode de tournage` / `Statut de contact`)
    const byCol: AtomeVisuel[][] = [];
    for (const c of arr) {
      const col = byCol.find(
        (g) => Math.abs(g[0].docRect[0] - c.docRect[0]) <= 10 && Math.abs(g[0].docRect[2] - c.docRect[2]) <= 16,
      );
      if (col) col.push(c);
      else byCol.push([c]);
    }
    for (const col of byCol) {
      if (col.length < 3) continue;
      col.sort((a, b) => a.docRect[1] - b.docRect[1]);
      const vStacks: AtomeVisuel[][] = [[col[0]]];
      for (let i = 1; i < col.length; i++) {
        const cur = col[i];
        const grp = vStacks[vStacks.length - 1];
        const prev = grp[grp.length - 1];
        const gapY = cur.docRect[1] - (prev.docRect[1] + prev.docRect[3]);
        const sameBox = prev.boiteParente === cur.boiteParente;
        const dh = Math.abs(prev.docRect[3] - cur.docRect[3]);
        if (sameBox && gapY >= -2 && gapY <= 16 && dh <= 8) {
          grp.push(cur);
        } else {
          vStacks.push([cur]);
        }
      }
      for (const st of vStacks) {
        if (st.length < 3 || st.some((p) => p.selected || p.checked === true)) continue;
        type VFeat = { atom: AtomeVisuel; bg: readonly [number, number, number, number]; bgAlpha: number; bgL: number; fgL: number };
        const feats: VFeat[] = st.map((atom) => ({
          atom,
          bg: atom.optique.bg,
          bgAlpha: atom.optique.ownBgAlpha,
          bgL: relLumRgba(atom.optique.bg),
          fgL: relLumRgba(atom.optique.fg),
        }));
        let bestMaj: VFeat[] = [];
        for (const seed of feats) {
          const same = feats.filter(
            (f) =>
              Math.abs(f.bgAlpha - seed.bgAlpha) <= 0.25 &&
              Math.abs(f.bgL - seed.bgL) <= 0.08 &&
              rgbDist(f.bg, seed.bg) <= 24,
          );
          if (same.length > bestMaj.length) bestMaj = same;
        }
        if (bestMaj.length < 2 || bestMaj.length <= st.length * 0.5) continue;
        const majSet = new Set(bestMaj.map((f) => f.atom.idx));
        const majBg: [number, number, number, number] = [
          bestMaj.reduce((s, f) => s + f.bg[0], 0) / bestMaj.length,
          bestMaj.reduce((s, f) => s + f.bg[1], 0) / bestMaj.length,
          bestMaj.reduce((s, f) => s + f.bg[2], 0) / bestMaj.length,
          1,
        ];
        const majAlpha = bestMaj.reduce((s, f) => s + f.bgAlpha, 0) / bestMaj.length;
        const majBgL = bestMaj.reduce((s, f) => s + f.bgL, 0) / bestMaj.length;
        const majFgL = bestMaj.reduce((s, f) => s + f.fgL, 0) / bestMaj.length;
        for (const f of feats) {
          if (majSet.has(f.atom.idx)) continue;
          const lumDiff = Math.abs(f.bgL - majBgL);
          const colorDiff = rgbDist(f.bg, majBg);
          const polarityFlip = (f.bgL - f.fgL) * (majBgL - majFgL) < -0.10;
          const subtleTint = majAlpha < 0.05 && f.bgAlpha >= 0.45 && (colorDiff >= 8 || lumDiff >= 0.025);
          const strongFill = f.bgAlpha >= 0.45 && (lumDiff >= 0.22 || colorDiff >= 60 || polarityFlip);
          if (subtleTint || strongFill) {
            f.atom.selected = true;
            f.atom.isToggle = true;
          }
        }
      }
    }
  }
}

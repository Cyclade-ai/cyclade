/**
 * Leaf type contracts and pure perceptual text primitives for Retina Layer 1A (`physics`).
 *
 * Strictly zero internal imports so every Retina/Brain/Lens/Commit-Gate module can depend on
 * `AtomeVisuel`, `BoiteVisuelle`, `ChampPhysique`, `KERNEL_COMPUTED_STYLES`, and
 * `sanitizePerceptualText` without creating import cycles.
 */

// ── Styles calculés demandés à DOMSnapshot.captureSnapshot ──────────────────

/**
 * Les styles calculés qui encodent la physique visuelle complète d'une page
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
  'contain',              // 38–45 : blocs conteneurs des descendants absolus ou fixes
  'will-change',
  'perspective',
  'backdrop-filter',
  'translate',
  'rotate',
  'scale',
  'transform-style',
  '-webkit-text-security', // 46 : custom masked text inputs and prose
  'background-size',       // 47 : a zero-sized gradient paints no background
] as const;

/** Télémétrie de sécurité Parité Perceptuelle (zéro fuite du texte caché vers l'IA). */
export interface PerceptualSecurityStats {
  strippedHiddenNodes: number;
  unicodeStrippedNodes: number;
  pixelAuditedNodes: number;
  lowOpacityBelowFold?: number;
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

/** Apply the same punctuation spacing to observed text and host review labels. */
export function normalizePunctuation(collapsed: string): string {
  if (!collapsed.includes(' ')) return collapsed.slice(0, 2400);
  let normalized = '';
  for (let i = 0; i < collapsed.length && normalized.length < 2400; i++) {
    const ch = collapsed[i];
    if (ch === ' ') {
      const next = collapsed[i + 1];
      const prev = normalized[normalized.length - 1];
      if (
        next === ',' ||
        next === '.' ||
        next === ';' ||
        next === ':' ||
        next === '!' ||
        next === '?' ||
        next === ')' ||
        next === ']' ||
        prev === '(' ||
        prev === '[' ||
        prev === '«'
      ) {
        continue;
      }
    }
    normalized += ch;
  }
  return normalized;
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

/** Local to one snapshot document. No text or action target is inferred from this hint. */
export interface TableCellGeometry {
  table: number;
  row: number;
  cell: number;
  x: number;
  width: number;
  y: number;
  columnHeader: boolean;
  /** Some glyphs in this cell were clipped by CSS. A remaining value may be partial. */
  clippedText?: true;
  /** Bottom edge in document coordinates, including sticky THEAD/TR ancestors. */
  stickyHeaderBottom?: number;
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
  /** Cellule physique contenant l'atome, y compris les liens et commandes imbriqués. */
  tableCell?: TableCellGeometry;
  /** Nearest preformatted block for highlighted, leaf-level text fragments. */
  preBlockId?: number;
  preLineId?: number;
  /** Texte visible net de l'atome (ou nom accessible de repli pour icône/champ). */
  texte: string;
  /** `backendId`(s) des `<label>` / `aria-labelledby` visibles ayant fourni `texte` pour un contrôle graphique sans texte interne. */
  externalLabelBids?: number[];
  /** aria-errormessage references in the same document and shadow root. */
  externalErrorBids?: number[];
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
  /** Le nœud porte lui-même des mots, pas seulement ses blocs et ses contrôles enfants. */
  ownWords?: boolean;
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
  /** Masqué hors de la zone visible d'un ancêtre `overflow: auto|scroll|overlay` ou `clip-path: inset()` (Anti-IPI). */
  scrollClippedOut?: boolean;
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
  /** Partial selection, independent of the checkbox's underlying boolean. */
  indeterminate?: boolean;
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
  textMasked?: boolean;
  inputMode?: string;
  minAttr?: string;
  maxAttr?: string;
  stepAttr?: string;
  /** A number input declares a suggestion list. No option values or identifiers. */
  numberList?: boolean;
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
  /** Boîte effectivement peinte dans le viewport après rognage ancêtres `overflow` / `clip-path: inset()`. */
  paintClipVpRect?: Rect;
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

/** Fenêtre visuelle active (`window.visualViewport`) en coordonnées CSS relatives au layout viewport. */
export interface VisualViewportRect {
  offsetLeft: number;
  offsetTop: number;
  width: number;
  height: number;
  scale: number;
}

/** Résumé complet du champ physique 2D d'une page à un instant t. */
export interface ChampPhysique {
  vw: number;
  vh: number;
  /** Fenêtre visuelle effectivement capturée par `Page.captureScreenshot` (égale au layout viewport sur desktop standard). */
  visualViewport?: VisualViewportRect;
  scrollX: number;
  scrollY: number;
  docWidth: number;
  docHeight: number;
  /** Fond moyen de la page (composité sur blanc par défaut). */
  pageBg: Rgba;
  /** Tous les atomes visuels perceptibles du document. */
  atomes: AtomeVisuel[];
  /** Sampling omitted a main-frame table candidate inside the viewport. */
  incompleteVisibleTable?: true;
  /** Main-frame table IDs whose visible viewport cells were partially omitted by the atom budget. */
  incompleteVisibleTables?: ReadonlySet<number>;
  /** Subset of `incompleteVisibleTables` that also lost one or more visible column header cells. */
  incompleteVisibleTableHeaders?: ReadonlySet<number>;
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
  /** Fenêtre visuelle active (`window.visualViewport`) lorsque distincte du layout viewport (mobile overflow/zoom). */
  visualViewport?: VisualViewportRect;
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

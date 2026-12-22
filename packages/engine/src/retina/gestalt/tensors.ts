import { rectArea } from "../physics/css-optics";
import {
  EDGE_FEAT_DIM,
  NODE_FEAT_DIM,
  PHYSICS_FEAT_DIM,
  TEXT_EMBED_DIM,
  TypeArete,
  type GrapheGestalt,
  type TenseursGraphe,
} from "../gestalt-types";
import { clamp, cxOf, cyOf } from "./cards";

const UNIT_OR_CURRENCY_RE = /[€$£¥₹%°★☆µΩ]|(?:\b(?:km|cm|mm|kg|m²|m2|kWh|V|mV|µF|pF|nF|Hz|MHz|GHz|GB|Go|Mo|To)\b)/;

/**
 * Mini-embedding textuel multilingue déterministe en 32 dims (projection signée de bi/tri-grammes
 * Unicode + jetons courts, 0 vocabulaire fixe, fonctionne sur Latin/Arabe/CJK/Cyrillique en < 0,3 ms).
 * Permet au Nerf Optique d'apprendre directement les régularités sémantiques courtes sans aucune regex.
 */
export function miniEmbeddingTexte(texte: string, out: Float32Array, offset: number): void {
  const norm = texte
    .slice(0, 96)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return;

  const s = `^${norm}$`;
  const len = s.length;
  // Bi-grammes & tri-grammes de caractères (FNV-1a 32 bits → seau [0..31] + signe ±1)
  for (let i = 0; i + 1 < len; i++) {
    const c0 = s.charCodeAt(i);
    const c1 = s.charCodeAt(i + 1);
    let h2 = 0x811c9dc5;
    h2 = Math.imul(h2 ^ c0, 0x01000193);
    h2 = Math.imul(h2 ^ c1, 0x01000193);
    const b2 = (h2 >>> 1) & 31;
    out[offset + b2] += (h2 & 1) ? 1 : -1;

    if (i + 2 < len) {
      const c2 = s.charCodeAt(i + 2);
      const h3 = Math.imul(h2 ^ c2, 0x01000193);
      const b3 = (h3 >>> 1) & 31;
      out[offset + b3] += (h3 & 1) ? 1.2 : -1.2;
    }
  }
  // Mots entiers courts (fort signal pour « refuser », « suivant », « results », « × », « 50v » — tous les alphabets majeurs)
  const words = norm.split(/[^a-z0-9\u0370-\u03ff\u0400-\u04ff\u0590-\u05ff\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u1100-\u11ff\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af€$£¥₹%°★×✕]+/);
  for (let w = 0; w < words.length && w < 8; w++) {
    const tok = words[w];
    if (!tok) continue;
    let hw = 0x9e3779b1;
    for (let k = 0; k < tok.length; k++) hw = Math.imul(hw ^ tok.charCodeAt(k), 0x01000193);
    const bw = (hw >>> 1) & 31;
    out[offset + bw] += (hw & 1) ? 1.6 : -1.6;
  }

  // Normalisation L2
  let sq = 0;
  for (let d = 0; d < TEXT_EMBED_DIM; d++) {
    const v = out[offset + d];
    sq += v * v;
  }
  if (sq > 1e-8) {
    const inv = 1 / Math.sqrt(sq);
    for (let d = 0; d < TEXT_EMBED_DIM; d++) out[offset + d] *= inv;
  }
}

/**
 * Convertit un `GrapheGestalt` en tenseurs plats `Float32Array` prêts pour le
 * Nerf Optique (exactement identique en collecte d'entraînement et en production).
 */
export function extraireTenseursGraphe(g: GrapheGestalt): TenseursGraphe {
  const { champ, aretes, repeatCount } = g;
  const { atomes, vw, vh } = champ;
  const N = atomes.length;
  const E = aretes.length;

  const nodeFeatures = new Float32Array(N * NODE_FEAT_DIM);
  const invVw = 1 / Math.max(1, vw);
  const invVh = 1 / Math.max(1, vh);
  const invVpArea = 1 / Math.max(1, vw * vh);
  const invDocH = 1 / Math.max(vh, champ.docHeight || vh);

  // Statistiques globales de page en O(N) (100 % agnostiques à la langue et au framework) :
  // taille de police médiane, densité de colonne/ligne, unicité textuelle intra-colonne, mode sombre.
  let medianFont = 14;
  let darkMode = 0;
  const colSigCounts = new Map<string, number>();
  const colTextCounts = new Map<string, number>();
  const rowCounts = new Map<string, number>();
  if (N > 0) {
    const fonts = atomes.map((a) => a.optique.fontSize).sort((a, b) => a - b);
    medianFont = Math.max(10, fonts[fonts.length >> 1] || 14);
    let darkVotes = 0;
    let totalVotes = 0;
    for (const a of atomes) {
      if (a.zPlane === 0 && a.optique.ownBgAlpha > 0.5) {
        totalVotes++;
        const bg = a.optique.bg;
        const lum = (0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2]) / 255;
        if (lum < 0.28) darkVotes++;
      }
      const cSig = `${a.zPlane}:${Math.round(a.docRect[0] / 18)}:${Math.round(a.optique.fontSize / 2)}:${a.tag}`;
      colSigCounts.set(cSig, (colSigCounts.get(cSig) ?? 0) + 1);
      const tNorm = a.texte.trim().toLowerCase().slice(0, 48);
      if (tNorm) {
        const ctKey = `${cSig}|${tNorm}`;
        colTextCounts.set(ctKey, (colTextCounts.get(ctKey) ?? 0) + 1);
      }
      const rSig = `${a.zPlane}:${Math.round(cyOf(a.docRect) / 14)}`;
      rowCounts.set(rSig, (rowCounts.get(rSig) ?? 0) + 1);
    }
    if (totalVotes >= 3 && darkVotes / totalVotes >= 0.55) darkMode = 1;
  }

  const SYMBOL_ONLY_RE = /^[‹›«»×✕✖+−–—→←↑↓▾▸▶◀•·…✓✔★☆]+$/u;
  const RATING_VISUAL_RE = /(?:[★☆⭐🌟]{1,}|\b\d(?:[.,]\d{1,2})?\s*(?:\/|sur|out\s+of|von|de)\s*(?:5|10|100)\b|\b\d(?:[.,]\d)?\s*(?:étoiles?|stars?|sterne|estrellas|stelle)\b|\(\s*\d[\d\s.,]*\s*(?:avis|reviews?|notes?|ratings?)\s*\)|\b\d[.,]\d\s*\(\d[\d.,kK]*\)|\b\d[\d.,]*\s*(?:avis|reviews?|ratings?)\b)/i;
  const PRICE_VISUAL_RE = /(?:(?:€|\$|£|¥|CHF|EUR|USD|CAD|AUD|₹|₽|₩)\s*\d[\d\s\u00a0.,]*|\d[\d\s\u00a0.,]*\s*(?:€|\$|£|¥|CHF|EUR|USD|CAD|AUD|₹|₽|₩))/i;
  const AD_VISUAL_RE = /\b(?:sponsored|sponsoris[ée]|publicit[ée]|advertisement|promoted|promu|promo\s+code|code\s+promo|you\s+may\s+also\s+like|vous\s+aimerez\s+aussi|recommended\s+for\s+you|recommand[ée]\s+pour\s+vous|frequently\s+bought|similar\s+items|produits\s+similaires|annonce)\b/i;
  const OVERLAY_CUE_RE = /\b(?:menu|filtres?|filters?|trier|sort(?:\s+by)?|langue|language|devise|currency|panier|cart|compte|account|param[èe]tres|settings|partager|share|plus\s+d['’]options|more\s+options|cat[ée]gories|categories|all\s+filters|tous\s+les\s+filtres|select\s+|choisir\s+|dropdown|region|country|pays|actions|options)\b/i;
  const DISCLOSURE_CUE_RE = /\b(?:show\s+more|show\s+less|voir\s+plus|voir\s+moins|afficher\s+plus|read\s+more|expand|collapse|d[ée]plier|replier|faq|details?|d[ée]tails?|plus\s+d['’]infos?)\b/i;
  // Invariants structurels plein-document [96..103] (zéro sur-apprentissage de site)
  const PAG_HREF_FEAT_RE = /(?:[?&](?:page|p|pg|pagenum|page_?num|page_?number|current_?page|offset|start|from|skip|paged)=\d+|\/(?:page|pages|seite|pagina|pag)[/_-]\d+)/i;
  const CAROUSEL_FEAT_RE = /\b(?:usp|slide|slides|carousel|carrousel|banner|banni[èe]re|promo|announcement|ticker|hero|gallery|galerie|photo|photos|image|images|thumbnail|swatch|story|stories|diapositive|month|mois|year|ann[ée]e)\b/i;
  const COUNT_NOUN_FEAT_RE = /\b(?:results?|r[ée]sultats?|products?|produits?|items?|articles?|annonces?|offres?|[ée]tablissements?|h[ôo]tels?|logements?|propri[ée]t[ée]s?|properties|livres?|books?|matches|hits|repositor\w*|packages?|crates?|projects?|mods?|apps?|plugins?|extensions?|games?|jeux|recettes?|recipes?|mod[èe]les?|models?|questions?|datasets?|papers?|films?|movies?|videos?|photos?|images?|shots?|tracks?|albums?|courses?|formations?|jobs?|emplois?|entries|records?|found|trouv[ée]s?|treffer|ergebnisse|resultados|risultati)\b/i;
  const LEGAL_POLICY_LINK_RE = /\b(?:cookie\s*policy|privacy\s*policy|politique\s+(?:de\s+confidentialit[ée]|relative\s+aux\s+cookies|des?\s+cookies)|mentions?\s+l[ée]gales?|conditions?\s+(?:g[ée]n[ée]rales?|d['’]utilisation)|terms\s+of\s+(?:use|service)|legal\s+notice|datenschutz|impressum|partners?|partenaires?|learn\s+more|en\s+savoir\s+plus)\b/i;
  const BARE_ARROW_FEAT_RE = /^[‹›«»→←><]$/;
  const HEADER_BAND_Y = Math.min(180, vh * 0.25);
  const docH = Math.max(vh, champ.docHeight || vh);
  const hasCardsGrid = g.cartes.length >= 2;
  let minCardY = Infinity;
  let maxCardY = 0;
  const cardMemberSet = new Set<number>();
  const cardTitleSet = new Set<number>();
  const cardPriceSet = new Set<number>();
  const cardActionSet = new Set<number>();
  const cardImageSet = new Set<number>();
  if (hasCardsGrid) {
    for (const c of g.cartes) {
      if (c.rect[1] < minCardY) minCardY = c.rect[1];
      if (c.rect[1] + c.rect[3] > maxCardY) maxCardY = c.rect[1] + c.rect[3];
      for (const ai of c.atomes) cardMemberSet.add(ai);
      if (c.titreIdx >= 0) { cardMemberSet.add(c.titreIdx); cardTitleSet.add(c.titreIdx); }
      if (c.prixIdx >= 0) { cardMemberSet.add(c.prixIdx); cardPriceSet.add(c.prixIdx); }
      if (c.actionIdx != null && c.actionIdx >= 0) { cardMemberSet.add(c.actionIdx); cardActionSet.add(c.actionIdx); }
      if (c.imageIdx != null && c.imageIdx >= 0) { cardMemberSet.add(c.imageIdx); cardImageSet.add(c.imageIdx); }
    }
  }
  const filterHeaderSet = new Set<number>();
  const filterOptionSet = new Set<number>();
  for (const fg of g.groupes) {
    if (fg.genre !== 'filtres') continue;
    if (fg.headerIdx >= 0) filterHeaderSet.add(fg.headerIdx);
    for (const oi of fg.membres) filterOptionSet.add(oi);
  }
  const labelSourceSet = new Set<number>();
  const errorSourceSet = new Set<number>();
  for (const l of g.liaisons) {
    if (l.kind === 'label') labelSourceSet.add(l.sourceIdx);
    else if (l.kind === 'erreur') errorSourceSet.add(l.sourceIdx);
  }
  let tableCellCount = 0;
  let mainFormCtrlCount = 0;
  let hasVisiblePassword = 0;
  let mediaHeroCount = 0;
  let proseBlockCount = 0;
  for (const a of atomes) {
    if (a.zPlane === 0 && !a.occluded) {
      if (a.tag === 'TH' || a.tag === 'TD' || a.tag === 'TR') tableCellCount++;
      if ((a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio || a.isEditable) && a.inputType !== 'search' && a.roleAttr !== 'searchbox' && a.docRect[1] >= HEADER_BAND_Y) {
        mainFormCtrlCount++;
      }
      if (a.inputType === 'password' && !a.disabled) hasVisiblePassword = 1;
      if (Boolean(a.imgSrc) && (a.mediaKind === 'hero' || a.mediaKind === 'photo') && a.docRect[2] * a.docRect[3] >= 2500) mediaHeroCount++;
      if (a.isProseBlock) proseBlockCount++;
    }
  }
  const invN = 1 / Math.max(1, N);
  const pageTableCellFrac = clamp(tableCellCount * invN * 2.5, 0, 1);
  const pageFormCtrlFrac = clamp(mainFormCtrlCount * invN * 8, 0, 1);
  const pageMediaHeroFrac = clamp(mediaHeroCount * invN * 4, 0, 1);
  const pageProseFrac = clamp(proseBlockCount * invN * 3, 0, 1);
  const pageCardCountNorm = clamp(g.cartes.length / 12, 0, 1);
  let denseTableRows = 0;
  for (const [, rCnt] of rowCounts) if (rCnt >= 3) denseTableRows++;
  // Bande verticale de numéros de page (1, 2, 3…) pour distinguer flèche de pagination vs flèche de carrousel
  const numericPageYs: number[] = [];
  for (const a of atomes) {
    if (a.zPlane === 0 && a.isClickable && /^\d{1,3}$/.test(a.texte.trim())) {
      numericPageYs.push(a.docRect[1]);
    }
  }

  for (let i = 0; i < N; i++) {
    const a = atomes[i];
    const o = i * NODE_FEAT_DIM;
    const dr = a.docRect;
    const vr = a.vpRect;
    const cx = cxOf(vr);
    const cy = cyOf(vr);
    const area = rectArea(dr);
    const txt = a.texte;
    const len = txt.length;
    let digits = 0;
    for (let k = 0; k < len; k++) {
      const c = txt.charCodeAt(k);
      if (c >= 48 && c <= 57) digits++;
    }
    const words = len > 0 ? txt.split(/\s+/).length : 0;

    // [0..10] Géométrie 2D
    nodeFeatures[o + 0] = clamp(cx * invVw, 0, 2);
    nodeFeatures[o + 1] = clamp(cy * invVh, -1, 5);
    nodeFeatures[o + 2] = clamp(Math.log1p(Math.max(0, dr[1])) / 10, 0, 1.5);
    nodeFeatures[o + 3] = clamp(dr[2] * invVw, 0, 1);
    nodeFeatures[o + 4] = clamp(dr[3] * invVh, 0, 1);
    nodeFeatures[o + 5] = clamp(Math.log2((dr[2] + 1) / (dr[3] + 1)) / 4, -1, 1);
    nodeFeatures[o + 6] = Math.min(1, Math.sqrt(area * invVpArea));
    nodeFeatures[o + 7] = a.inViewport ? 1 : 0;
    nodeFeatures[o + 8] = a.offscreenBelow ? 1 : 0;
    nodeFeatures[o + 9] = Math.min(1, Math.abs(cx * invVw - 0.5) * 2);
    nodeFeatures[o + 10] = (vr[0] * invVw < 0.28 && dr[2] * invVw < 0.35) ? 1 : 0;

    // [11..27] Physique visuelle & psychophysique
    nodeFeatures[o + 11] = clamp((a.optique.fontSize - 10) / 28, 0, 1);
    nodeFeatures[o + 12] = clamp((a.optique.fontWeight - 100) / 800, 0, 1);
    nodeFeatures[o + 13] = a.optique.italic ? 1 : 0;
    nodeFeatures[o + 14] = a.optique.strikethrough ? 1 : 0;
    nodeFeatures[o + 15] = a.optique.underline ? 1 : 0;
    nodeFeatures[o + 16] = clamp(Math.log2(Math.max(1, a.optique.contrast)) / 4.4, 0, 1);
    nodeFeatures[o + 17] = a.optique.bgDelta;
    nodeFeatures[o + 18] = a.optique.ownBgAlpha;
    nodeFeatures[o + 19] = a.optique.hasBorder ? 1 : 0;
    nodeFeatures[o + 20] = a.optique.hasShadow ? 1 : 0;
    nodeFeatures[o + 21] = a.optique.isSolidFill ? 1 : 0;
    nodeFeatures[o + 22] = Math.min(1, a.optique.borderRadius / 24);
    nodeFeatures[o + 23] = a.optique.redSalience;
    nodeFeatures[o + 24] = a.optique.greenSalience;
    nodeFeatures[o + 25] = a.optique.accentSalience;
    nodeFeatures[o + 26] = clamp(a.zPlane / 2, 0, 1);
    nodeFeatures[o + 27] = a.fixedOrSticky ? 1 : 0;

    // [28..39] Occlusion & interactivité physique
    nodeFeatures[o + 28] = a.occludedRatio;
    nodeFeatures[o + 29] = a.occludesOthers ? 1 : 0;
    nodeFeatures[o + 30] = a.cursorPointer ? 1 : 0;
    nodeFeatures[o + 31] = a.isClickable ? 1 : 0;
    nodeFeatures[o + 32] = a.hasListener ? 1 : 0;
    nodeFeatures[o + 33] = a.isNativeInput ? 1 : 0;
    nodeFeatures[o + 34] = a.isNativeButton ? 1 : 0;
    nodeFeatures[o + 35] = a.isNativeLink ? 1 : 0;
    nodeFeatures[o + 36] = a.isNativeSelect ? 1 : 0;
    nodeFeatures[o + 37] = a.isNativeCheckRadio ? 1 : 0;
    nodeFeatures[o + 38] = (a.inputType === 'search' || a.roleAttr === 'searchbox') ? 1 : (a.isEditable && !a.isNativeInput ? 0.5 : 0);
    nodeFeatures[o + 39] = (a.checked === true || a.selected) ? 1 : 0;

    // [40..47] Forme du texte & contexte local
    nodeFeatures[o + 40] = Math.min(1, Math.log1p(len) / 5.5);
    nodeFeatures[o + 41] = len > 0 ? digits / len : 0;
    nodeFeatures[o + 42] = UNIT_OR_CURRENCY_RE.test(txt) ? 1 : 0;
    nodeFeatures[o + 43] = Math.min(1, words / 12);
    nodeFeatures[o + 44] = Math.min(1, (repeatCount[i] ?? 0) / 8);
    nodeFeatures[o + 45] = a.boiteParente >= 0 ? 1 : 0;
    nodeFeatures[o + 46] = a.disabled ? 1 : (a.invalid ? -1 : (a.required ? 0.5 : 0));
    nodeFeatures[o + 47] = a.expanded === true ? 1 : (a.expanded === false ? -1 : 0);

    // [48..63] Invariants informationnels & globaux de page (v4 — 0 regex langue)
    const cSig = `${a.zPlane}:${Math.round(dr[0] / 18)}:${Math.round(a.optique.fontSize / 2)}:${a.tag}`;
    const colCnt = colSigCounts.get(cSig) ?? 1;
    const tNorm = txt.trim().toLowerCase().slice(0, 48);
    const dupCnt = tNorm ? (colTextCounts.get(`${cSig}|${tNorm}`) ?? 1) : 1;
    const rSig = `${a.zPlane}:${Math.round(cyOf(dr) / 14)}`;
    const rowCnt = rowCounts.get(rSig) ?? 1;

    nodeFeatures[o + 48] = clamp((a.optique.fontSize / medianFont) / 2.5, 0, 1);
    nodeFeatures[o + 49] = clamp(dr[1] * invDocH, 0, 1);
    nodeFeatures[o + 50] = (vr[0] * invVw > 0.65 && dr[2] * invVw < 0.42) ? 1 : 0;
    nodeFeatures[o + 51] = colCnt >= 2 ? clamp(1 - (dupCnt - 1) / Math.max(1, colCnt - 1), 0, 1) : 0.5;
    nodeFeatures[o + 52] = Math.min(1, colCnt / 10);
    nodeFeatures[o + 53] = Math.min(1, rowCnt / 8);
    nodeFeatures[o + 54] = (len > 0 && len <= 4 && SYMBOL_ONLY_RE.test(txt.trim())) ? 1 : 0;
    nodeFeatures[o + 55] = (a.hasRatingCue || RATING_VISUAL_RE.test(txt)) ? 1 : 0;
    nodeFeatures[o + 56] = /^H[1-6]$/.test(a.tag) ? 1 : 0;
    nodeFeatures[o + 57] = (a.tag === 'LABEL' || a.tag === 'LEGEND' || a.tag === 'FIELDSET' || a.tag === 'FORM' || a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio) ? 1 : 0;
    nodeFeatures[o + 58] = (a.tag === 'TH' || a.tag === 'TD' || a.tag === 'TR') ? 1 : 0;
    nodeFeatures[o + 59] = (a.tag === 'LI' || a.tag === 'DT' || a.tag === 'DD') ? 1 : 0;
    nodeFeatures[o + 60] = a.href ? 1 : 0;
    nodeFeatures[o + 61] = (a.placeholder || a.valeur) ? 1 : 0;
    nodeFeatures[o + 62] = darkMode;
    nodeFeatures[o + 63] = (dr[2] >= 10 && dr[2] <= 42 && dr[3] >= 10 && dr[3] <= 42 && a.optique.borderRadius >= Math.min(dr[2], dr[3]) * 0.35 && (a.isClickable || a.cursorPointer || a.roleAttr === 'slider')) ? 1 : 0;

    // [64..95] Mini-embedding textuel multilingue + jetons subword (texte visible + placeholder/indice court)
    const embedSrc = txt || a.placeholder || a.roleAttr || '';
    if (embedSrc) {
      miniEmbeddingTexte(embedSrc, nodeFeatures, o + PHYSICS_FEAT_DIM);
    }

    // [96..103] Structure plein-document (bandeaux, cartes, pagination)
    const trimmed = txt.trim();
    const isBareArrow = BARE_ARROW_FEAT_RE.test(trimmed);
    const nearNumericPager = isBareArrow && numericPageYs.some((py) => Math.abs(py - dr[1]) <= 60);
    const hasYearOrLongId =
      /(?:^|\b)(?:19|20)\d{2}(?:\b|$)/.test(trimmed) ||
      /\b\d{3}[\s\u00a0]?\d{3}[\s\u00a0]?\d{3}(?:[\s\u00a0]?\d{5})?\b/.test(trimmed);

    nodeFeatures[o + 96] = dr[1] < HEADER_BAND_Y ? 1 : 0;
    nodeFeatures[o + 97] = (docH > vh * 1.15 && dr[1] > docH * 0.84) ? 1 : 0;
    nodeFeatures[o + 98] = (hasCardsGrid && dr[1] < minCardY) ? 1 : 0;
    nodeFeatures[o + 99] = cardMemberSet.has(i) ? 1 : 0;
    nodeFeatures[o + 100] = (hasCardsGrid && dr[1] >= maxCardY - 40) ? 1 : 0;
    nodeFeatures[o + 101] = (a.href && !cardMemberSet.has(i) && PAG_HREF_FEAT_RE.test(a.href)) ? 1 : 0;
    nodeFeatures[o + 102] = (CAROUSEL_FEAT_RE.test(trimmed) || (isBareArrow && !nearNumericPager)) ? 1 : 0;
    nodeFeatures[o + 103] = (hasYearOrLongId && !COUNT_NOUN_FEAT_RE.test(trimmed)) ? 1 : 0;

    // [104..111] Vision Image multimodale (multimodal)
    const hasImg = Boolean(a.imgSrc);
    nodeFeatures[o + 104] = hasImg ? 1 : 0;
    nodeFeatures[o + 105] = hasImg ? clamp(Math.log1p(Math.max(0, dr[2])) / 7, 0, 1) : 0;
    nodeFeatures[o + 106] = hasImg ? clamp(Math.log1p(Math.max(0, dr[3])) / 7, 0, 1) : 0;
    nodeFeatures[o + 107] = hasImg ? clamp(Math.log2((dr[2] + 1) / (dr[3] + 1)) / 3, -1, 1) : 0;
    nodeFeatures[o + 108] = (a.mediaKind === 'hero' || a.mediaKind === 'photo') ? 1 : 0;
    nodeFeatures[o + 109] = a.mediaKind === 'avatar' ? 1 : 0;
    nodeFeatures[o + 110] = (a.mediaKind === 'logo' || a.mediaKind === 'icon') ? 1 : 0;
    nodeFeatures[o + 111] = (hasImg && a.tag !== 'IMG') ? 1 : 0;

    // [112..119] Micro-Typographie, Prose & Contenu Principal (multimodal)
    nodeFeatures[o + 112] = a.isProseBlock ? 1 : 0;
    nodeFeatures[o + 113] = clamp((a.childLinkCount ?? 0) / 8, 0, 1);
    nodeFeatures[o + 114] = a.parentTextRatio ?? 1;
    nodeFeatures[o + 115] = a.isInlineProseLink ? 1 : 0;
    nodeFeatures[o + 116] = a.isMainContent ? 1 : 0;
    nodeFeatures[o + 117] = clamp(dr[3] / Math.max(12, a.optique.fontSize * 1.35) / 6, 0, 1);
    nodeFeatures[o + 118] = a.isBreadcrumb ? 1 : 0;
    nodeFeatures[o + 119] = a.isImgLinkOnly ? 1 : 0;

    // [120..127] Affordance Fine Zéro-ARIA (Dropdown / Toggle / Tab / Card / Clip — multimodal)
    nodeFeatures[o + 120] = a.hasChevronCue ? 1 : 0;
    nodeFeatures[o + 121] = a.hasPopup ? 1 : 0;
    nodeFeatures[o + 122] = a.isDropdown ? 1 : 0;
    nodeFeatures[o + 123] = a.isToggle ? 1 : 0;
    nodeFeatures[o + 124] = a.isTab ? 1 : 0;
    nodeFeatures[o + 125] = cardImageSet.has(i) ? 1 : 0;
    nodeFeatures[o + 126] = cardTitleSet.has(i) ? 1 : 0;
    nodeFeatures[o + 127] = a.isClipped ? 1 : 0;

    // [128..143] Signaux Gestalt 2D, Formes sémantiques & Affordance Causale (100 % observables en prod — multimodal)
    const rSigSelf = `${a.zPlane}:${Math.round(cyOf(dr) / 14)}`;
    const rSibCount = rowCounts.get(rSigSelf) ?? 1;
    nodeFeatures[o + 128] = filterHeaderSet.has(i) ? 1 : 0;
    nodeFeatures[o + 129] = filterOptionSet.has(i) ? 1 : 0;
    nodeFeatures[o + 130] = cardPriceSet.has(i) ? 1 : 0;
    nodeFeatures[o + 131] = cardActionSet.has(i) ? 1 : 0;
    nodeFeatures[o + 132] = (a.hasRatingCue || (!a.optique.strikethrough && RATING_VISUAL_RE.test(trimmed) && trimmed.length <= 60)) ? 1 : 0;
    nodeFeatures[o + 133] = (!a.optique.strikethrough && PRICE_VISUAL_RE.test(trimmed) && trimmed.length <= 45) ? 1 : 0;
    nodeFeatures[o + 134] = (!a.isClickable && !cardMemberSet.has(i) && trimmed.length <= 80 && /\d/.test(trimmed) && COUNT_NOUN_FEAT_RE.test(trimmed)) ? 1 : 0;
    nodeFeatures[o + 135] = (errorSourceSet.has(i) || a.roleAttr === 'alert' || a.roleAttr === 'status' || (a.optique.redSalience > 0.45 && !a.isClickable && !a.isEditable && trimmed.length >= 4 && trimmed.length <= 160)) ? 1 : 0;
    nodeFeatures[o + 136] = (a.href && /^https?:|^\//.test(a.href) && !a.href.startsWith('#')) ? 1 : 0;
    nodeFeatures[o + 137] = (a.inputType === 'submit' || (a.isNativeButton && a.optique.isSolidFill && a.zPlane === 0)) ? 1 : 0;
    nodeFeatures[o + 138] = a.inputType === 'password' ? 1 : 0;
    nodeFeatures[o + 139] = AD_VISUAL_RE.test(trimmed) ? 1 : 0;
    nodeFeatures[o + 140] = (denseTableRows >= 6 && rSibCount >= 3 && a.zPlane === 0) ? 1 : 0;
    nodeFeatures[o + 141] = (a.isClickable && (!a.href || a.href.startsWith('#')) && (Boolean(a.isDropdown || a.hasPopup || a.hasChevronCue) || OVERLAY_CUE_RE.test(trimmed))) ? 1 : 0;
    nodeFeatures[o + 142] = (a.tag === 'SUMMARY' || Boolean(a.isToggle) || (a.expanded !== null && !a.hasPopup) || (a.isClickable && DISCLOSURE_CUE_RE.test(trimmed))) ? 1 : 0;
    nodeFeatures[o + 143] = (cardMemberSet.has(i) && g.cartes.length >= 3) ? 1 : 0;

    // [144..159] Multi-frames (Limite #1), Shadow DOM, Form/Label/Error & Densités Scène Globales (multi-frame)
    nodeFeatures[o + 144] = (a.frameDepth ?? 0) > 0 ? 1 : 0;
    nodeFeatures[o + 145] = a.frameOrigin === 'cross-origin' ? 1 : 0;
    nodeFeatures[o + 146] = a.inShadowDom === 'open' ? 1 : 0;
    nodeFeatures[o + 147] = a.inShadowDom === 'closed' ? 1 : 0;
    nodeFeatures[o + 148] = (a.tag === 'LABEL' || a.tag === 'LEGEND') ? 1 : 0;
    nodeFeatures[o + 149] = (a.isSubmitButton || a.inputType === 'submit') ? 1 : 0;
    nodeFeatures[o + 150] = labelSourceSet.has(i) ? 1 : 0;
    nodeFeatures[o + 151] = errorSourceSet.has(i) ? 1 : 0;
    nodeFeatures[o + 152] = pageTableCellFrac;
    nodeFeatures[o + 153] = pageFormCtrlFrac;
    nodeFeatures[o + 154] = hasVisiblePassword;
    nodeFeatures[o + 155] = pageMediaHeroFrac;
    nodeFeatures[o + 156] = pageProseFrac;
    nodeFeatures[o + 157] = pageCardCountNorm;
    nodeFeatures[o + 158] = (a.tag === 'A' && !a.isNativeButton && !a.optique.isSolidFill && LEGAL_POLICY_LINK_RE.test(trimmed)) ? 1 : 0;
    nodeFeatures[o + 159] = a.inForm ? 1 : 0;
  }

  const edgeSrc = new Int32Array(E);
  const edgeDst = new Int32Array(E);
  const edgeFeatures = new Float32Array(E * EDGE_FEAT_DIM);
  for (let e = 0; e < E; e++) {
    const ar = aretes[e];
    edgeSrc[e] = ar.src;
    edgeDst[e] = ar.dst;
    const o = e * EDGE_FEAT_DIM;
    // Préserve le préfixe [0..19] 100 % bit-identique à Cyclade-1 v1 ; les 2 nouveaux types d'arêtes vivent en [20..21]
    if (ar.type < 10) edgeFeatures[o + ar.type] = 1;
    else if (ar.type === TypeArete.MEDIA_OF_ENTITY) edgeFeatures[o + 20] = 1;
    else if (ar.type === TypeArete.IN_PROSE_BLOCK) edgeFeatures[o + 21] = 1;
    edgeFeatures[o + 10] = ar.dx;
    edgeFeatures[o + 11] = ar.dy;
    // [12..19] Invariants visuels-géométriques d'arête (v5 — 0 DOM, 0 ARIA, 0 regex langue)
    const sa = atomes[ar.src];
    const da = atomes[ar.dst];
    if (sa && da) {
      const sr = sa.docRect;
      const dr2 = da.docRect;
      edgeFeatures[o + 12] = Math.min(1, Math.hypot(ar.dx, ar.dy));
      edgeFeatures[o + 13] = (sa.boiteParente >= 0 && sa.boiteParente === da.boiteParente) ? 1 : 0;
      edgeFeatures[o + 14] = sa.zPlane === da.zPlane ? 1 : 0;
      edgeFeatures[o + 15] = Math.abs(sr[0] - dr2[0]) <= 12 ? 1 : 0;
      edgeFeatures[o + 16] = Math.abs(cyOf(sr) - cyOf(dr2)) <= 12 ? 1 : 0;
      edgeFeatures[o + 17] = clamp((sa.optique.fontSize - da.optique.fontSize) / 14, -1, 1);
      edgeFeatures[o + 18] = clamp((sa.optique.fontWeight - da.optique.fontWeight) / 500, -1, 1);
      edgeFeatures[o + 19] = clamp(Math.log2((sr[2] + 4) / (dr2[2] + 4)) / 3, -1, 1);
      // [22..23] Arêtes multimodales multimodal (prose & média)
      edgeFeatures[o + 22] = (sa.isProseBlock || da.isProseBlock) ? 1 : 0;
      edgeFeatures[o + 23] = (Boolean(sa.imgSrc) || Boolean(da.imgSrc)) ? 1 : 0;
    }
  }

  return { numNodes: N, numEdges: E, nodeFeatures, edgeSrc, edgeDst, edgeFeatures };
}

/**
 * COUCHE 1B — RECONSTRUCTION GESTALT 2D & EXTRACTION DE GRAPHE SPATIAL.
 *
 * Prend le `ChampPhysique` brut (physique LayoutNG + Paint Order) et jette la
 * hiérarchie DOM pour reconstruire la page telle qu'un cortex visuel humain
 * (V1→V4) la perçoit :
 *   1. Graphe Spatial Directionnel 2D G = (V, E) : voisins cardinaux (N/S/E/O),
 *      alignements de lignes et colonnes, enceintes visuelles, répétitions, plans Z.
 *   2. Segmentation en Régions 2D par XY-Cut récursif (rivières de blanc réelles) :
 *      barre haute, rail gauche (filtres), scène centrale, rail droit, pied, modales.
 *   3. Groupements Gestalt purs : titres de colonnes de filtres sans ARIA (ex. Digi-Key),
 *      liaisons visuelles label↔champ et erreur-rouge↔champ, grilles de cartes visuelles.
 *   4. Tenseurs normalisés (160 dims/nœud, 24 dims/arête) — SOURCE UNIQUE partagée
 *      entre l'entraînement PyTorch et l'inférence locale `Cyclade-1` (`cyclade1.ts`).
 *
 * Pur, zéro Electron, < 8 ms sur 600 atomes.
 */

import {
  type AtomeVisuel,
  type BoiteVisuelle,
  type ChampPhysique,
  type Rect,
  intersectionArea,
  rectArea,
  rectContains,
} from './physics';

// ── Types du Graphe Spatial 2D ──────────────────────────────────────────────

/** 64 physique 2D + 32 mini-embedding + 8 structure plein-doc + 40 structure/entités + 16 multi-frames/Shadow/scène = 160 dims. */
export const PHYSICS_FEAT_DIM = 64;
export const TEXT_EMBED_DIM = 32;
export const DOC_STRUCT_FEAT_DIM = 8;
export const LAYOUT_EXTRA_FEAT_DIM = 40;
export const CONTEXT_EXTRA_FEAT_DIM = 16;
export const NODE_FEAT_DIM = PHYSICS_FEAT_DIM + TEXT_EMBED_DIM + DOC_STRUCT_FEAT_DIM + LAYOUT_EXTRA_FEAT_DIM + CONTEXT_EXTRA_FEAT_DIM;
export const EDGE_FEAT_DIM = 24;

/** Table d'embeddings subword multilingue (4 096 × 32, 0 vocabulaire externe). */
export const SUBWORD_VOCAB_SIZE = 4096;
export const SUBWORD_EMBED_DIM = 32;
export const SUBWORD_SLOTS = 12;

export enum TypeArete {
  NORTH = 0,
  SOUTH = 1,
  WEST = 2,
  EAST = 3,
  SAME_ROW = 4,
  SAME_COL = 5,
  SAME_BOX = 6,
  VISUAL_HEAD = 7,
  REPEATS = 8,
  Z_COVERS = 9,
  MEDIA_OF_ENTITY = 10,
  IN_PROSE_BLOCK = 11,
}

export interface AreteSpatiale {
  src: number;        // indice dans ChampPhysique.atomes
  dst: number;        // indice dans ChampPhysique.atomes
  type: TypeArete;
  /** Distance horizontale normalisée (cx_dst - cx_src) / vw, bornée [-1, 1]. */
  dx: number;
  /** Distance verticale normalisée (cy_dst - cy_src) / vh, bornée [-1, 1]. */
  dy: number;
}

export type RoleRegion2D =
  | 'OVERLAY'
  | 'POPOVER'
  | 'TOP_BAR'
  | 'LEFT_RAIL'
  | 'MAIN_STAGE'
  | 'RIGHT_RAIL'
  | 'BOTTOM_BAR'
  | 'PANEL';

export interface Region2D {
  id: number;
  zPlane: number;
  role: RoleRegion2D;
  rect: Rect;         // boîte englobante en coordonnées document
  vpRect: Rect;       // boîte en coordonnées viewport
  atomes: number[];   // indices dans ChampPhysique.atomes
  /** Nombre d'atomes interactifs dans cette région. */
  interactifs: number;
  /** Titre visuel le plus saillant de la région, s'il existe. */
  titre: string;
}

/** Groupe visuel Gestalt (ex. un titre de filtre qui coiffe une pile d'options sans ARIA). */
export interface GroupeGestalt {
  headerIdx: number;   // indice de l'atome titre (-1 si implicite)
  titre: string;
  membres: number[];   // indices des atomes membres (options, champs, liens)
  rect: Rect;
  zPlane: number;
  genre: 'filtres' | 'formulaire' | 'navigation' | 'section';
}

/** Liaison visuelle pure label ↔ contrôle ou erreur ↔ contrôle. */
export interface LiaisonVisuelle {
  sourceIdx: number;   // texte (label ou erreur rouge)
  cibleIdx: number;    // contrôle (input, select, checkbox, radio, bouton)
  kind: 'label' | 'erreur';
  score: number;       // [0..1] confiance géométrique/chromatique
}

/** Carte visuelle répétée (produit, annonce, trajet, hôtel, résultat). */
export interface CarteVisuelle {
  boiteIdx: number;    // indice dans ChampPhysique.boites (-1 si regroupement sans boîte)
  rect: Rect;
  atomes: number[];
  titreIdx: number;    // atome titre / lien principal (-1 si absent)
  prixIdx: number;     // atome prix courant non barré (-1 si absent)
  ancienPrixIdx: number; // atome prix barré (-1 si absent)
  actionIdx: number;   // bouton d'action principal de la carte (-1 si absent)
  /** Indice de l'image photo/hero appariée 1-à-1 à cette carte (-1 si absente). */
  imageIdx?: number;
  /** URL source de l'image vérifiée appariée à cette carte (`''` si absente). */
  imgSrc?: string;
  href: string;
}

export interface GrapheGestalt {
  champ: ChampPhysique;
  aretes: AreteSpatiale[];
  regions: Region2D[];
  groupes: GroupeGestalt[];
  liaisons: LiaisonVisuelle[];
  cartes: CarteVisuelle[];
  /** Nombre d'instances répétées auquel appartient chaque atome (0 si unique). */
  repeatCount: Int16Array;
  dureeMs: number;
}

/** Tenseurs plats prêts pour le Nerf Optique (PyTorch OU inférence TS locale). */
export interface TenseursGraphe {
  numNodes: number;
  numEdges: number;
  /** [numNodes * 96] (64 physique visuelle + 32 mini-embedding texte) */
  nodeFeatures: Float32Array;
  /** [numNodes * 12] indices subword multilingues uint16 dans [0..4095] (0 = PAD). */
  nodeTokens?: Uint16Array;
  /** [numEdges] indices sources */
  edgeSrc: Int32Array;
  /** [numEdges] indices cibles */
  edgeDst: Int32Array;
  /** [numEdges * 20] */
  edgeFeatures: Float32Array;
}

// ── Helpers géométriques ────────────────────────────────────────────────────

const cxOf = (r: Rect): number => r[0] + r[2] * 0.5;
const cyOf = (r: Rect): number => r[1] + r[3] * 0.5;
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

function xOverlap(a: Rect, b: Rect): number {
  return Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
}

function yOverlap(a: Rect, b: Rect): number {
  return Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
}

function unionRects(rects: Rect[]): Rect {
  if (rects.length === 0) return [0, 0, 0, 0];
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const r of rects) {
    if (r[0] < x1) x1 = r[0];
    if (r[1] < y1) y1 = r[1];
    if (r[0] + r[2] > x2) x2 = r[0] + r[2];
    if (r[1] + r[3] > y2) y2 = r[1] + r[3];
  }
  return [x1, y1, Math.max(0, x2 - x1), Math.max(0, y2 - y1)];
}

// ── Détection de cartes visuelles répétées (2D pure) ────────────────────────

function detecterCartesVisuelles(
  champ: ChampPhysique,
  regions: Region2D[],
): { cartes: CarteVisuelle[]; repeatCount: Int16Array } {
  const { atomes, boites, vw } = champ;
  const repeatCount = new Int16Array(atomes.length);
  const cartes: CarteVisuelle[] = [];

  // Index des régions chrome (barre haute, pied de page, rail latéral) pour éviter les faux positifs
  const regionRoleByAtom = new Map<number, RoleRegion2D>();
  for (const reg of regions) {
    for (const ai of reg.atomes) regionRoleByAtom.set(ai, reg.role);
  }
  const hasMainStage = regions.some((r) => r.zPlane === 0 && (r.role === 'MAIN_STAGE' || r.role === 'PANEL'));

  // 1. Grouper les enceintes visuelles de Plan 0 par largeur similaire (±10 px) et taille de carte raisonnable.
  // Sur panneau étroit (ex. 518 px affichant un document bureau 1024-1280 px), borner par `max(vw*0.98, docWidth*0.94)`
  // afin de ne jamais rejeter les vraies cartes en liste horizontale (Booking, Leboncoin, Indeed, Amazon) !
  const maxCardW = Math.max(vw * 0.98, champ.docWidth * 0.94);
  const byWidth = new Map<number, BoiteVisuelle[]>();
  for (const b of boites) {
    if (b.isScrim || b.zPlane !== 0) continue;
    if (b.atomes.length < 2) continue;
    const w = b.docRect[2], h = b.docRect[3];
    if (w < 110 || h < 48 || h > 950 || w > maxCardW) continue;
    // Ignorer les boîtes purement dans la barre haute (y < 80) ou le pied de page
    const firstRole = regionRoleByAtom.get(b.atomes[0]);
    if (hasMainStage && ((firstRole === 'TOP_BAR' && b.docRect[1] < 80) || firstRole === 'BOTTOM_BAR')) continue;
    const bucket = Math.round(w / 10) * 10;
    let arr = byWidth.get(bucket);
    if (!arr) { arr = []; byWidth.set(bucket, arr); }
    arr.push(b);
  }

  // Filtrer les boîtes imbriquées dans une autre boîte du même groupe (garder la plus externe de chaque carte)
  const chosenBoxes: BoiteVisuelle[] = [];
  let bestGroupScore = 0;
  let bestGroup: BoiteVisuelle[] = [];

  for (const [, grp] of byWidth) {
    if (grp.length < 2) continue;
    // Garder uniquement les boîtes non-imbriquées mutuellement et alignées en colonnes régulières
    const nonNested = grp.filter((b) => !grp.some((o) => o !== b && rectArea(o.docRect) > rectArea(b.docRect) * 1.15 && rectContains(o.docRect, b.docRect, 4)));
    if (nonNested.length < 2) continue;
    // Pour exactement 2 boîtes (résultats filtrés très précis), exiger un alignement strict + lien + prix dans les 2 boîtes
    if (nonNested.length === 2) {
      const [b0, b1] = nonNested;
      const aligned = Math.abs(b0.docRect[0] - b1.docRect[0]) <= 12 || Math.abs(b0.docRect[1] - b1.docRect[1]) <= 12;
      const sameW = Math.abs(b0.docRect[2] - b1.docRect[2]) <= 8;
      const bothHaveLinkAndPrice = nonNested.every(
        (b) =>
          b.atomes.some((ai) => Boolean(atomes[ai]?.href)) &&
          b.atomes.some((ai) => /(?:€|\$|£|¥|CHF|EUR|USD|\b\d[\d\s.,]*\s*(?:€|\$|£)\b)/.test(atomes[ai]?.texte ?? '')),
      );
      if (!aligned || !sameW || !bothHaveLinkAndPrice) continue;
    }
    // Exclure une éventuelle boîte parasite (ex. barre "Trier par" avec <select>, bandeau disclaimer
    // "En savoir plus" sans prix ni photo dans une grille de cartes à prix, ou rail gauche isolé)
    const withLinks = nonNested.filter((b) => b.atomes.some((ai) => Boolean(atomes[ai]?.href)));
    const priceBoxRe = /(?:€|\$|£|¥|CHF|EUR|USD|\b\d[\d\s.,]*\s*(?:€|\$|£)\b)/;
    const withPriceCount = nonNested.filter((b) => b.atomes.some((ai) => priceBoxRe.test(atomes[ai]?.texte ?? ''))).length;
    const mostlyPriced = withPriceCount >= 4 && withPriceCount >= nonNested.length * 0.65;
    const cleaned = withLinks.length >= 3 && withLinks.length >= nonNested.length * 0.7
      ? nonNested.filter((b) => {
          const hasLink = b.atomes.some((ai) => Boolean(atomes[ai]?.href));
          const hasSelect = b.atomes.some((ai) => atomes[ai]?.isNativeSelect);
          const role = regionRoleByAtom.get(b.atomes[0]);
          if (hasSelect && !hasLink) return false;
          if (hasMainStage && role === 'LEFT_RAIL' && nonNested.some((o) => regionRoleByAtom.get(o.atomes[0]) === 'MAIN_STAGE')) return false;
          // Si ≥ 65 % des cartes ont un prix, exclure un encart texte/disclaimer sans prix ni photo dont les seuls liens sont inline prose (« En savoir plus »)
          if (mostlyPriced) {
            const hasPrice = b.atomes.some((ai) => priceBoxRe.test(atomes[ai]?.texte ?? ''));
            const hasPhoto = b.atomes.some((ai) => Boolean(atomes[ai]?.imgSrc) && atomes[ai]?.mediaKind !== 'icon');
            const onlyInlineLinks = b.atomes.filter((ai) => Boolean(atomes[ai]?.href)).every((ai) => Boolean(atomes[ai]?.isInlineProseLink));
            if (!hasPrice && !hasPhoto && onlyInlineLinks) return false;
          }
          return hasLink;
        })
      : nonNested;
    if (cleaned.length < 2) continue;

    // Exclure les clusters de groupes de filtres (<fieldset> ou boîtes pleines de cases/radios sans liens entités),
    // les lignes de formulaires (<input>/<select>), les tableaux de données HTML (<tr>/<td> sans photo/prix),
    // les illustrations éditoriales (<figure> sans prix) et les blocs purement statiques non-cliquables.
    const filterBoxCount = cleaned.filter((b) => {
      if (b.tag === 'FIELDSET') return true;
      const checks = b.atomes.filter((ai) => atomes[ai]?.isNativeCheckRadio).length;
      const links = b.atomes.filter((ai) => Boolean(atomes[ai]?.href)).length;
      return checks >= 2 && links === 0;
    }).length;
    if (filterBoxCount >= Math.ceil(cleaned.length * 0.5)) continue;

    const formBoxCount = cleaned.filter((b) =>
      b.atomes.some((ai) => {
        const at = atomes[ai];
        return Boolean(at && (at.isEditable || at.isNativeSelect || (at.isNativeInput && !at.isNativeCheckRadio)));
      }),
    ).length;
    if (formBoxCount >= Math.ceil(cleaned.length * 0.35)) continue;

    const withPhotoCount = cleaned.filter((b) =>
      b.atomes.some((ai) => Boolean(atomes[ai]?.imgSrc) && atomes[ai]?.mediaKind !== 'icon' && atomes[ai]?.mediaKind !== 'logo'),
    ).length;
    const figureBoxCount = cleaned.filter((b) => b.tag === 'FIGURE').length;
    if (figureBoxCount >= Math.ceil(cleaned.length * 0.6) && withPriceCount === 0) continue;

    const tableRowBoxCount = cleaned.filter((b) => {
      if (b.tag === 'TR' || b.tag === 'THEAD' || b.tag === 'TBODY' || b.tag === 'TABLE') return true;
      const tdCnt = b.atomes.filter((ai) => atomes[ai]?.tag === 'TD' || atomes[ai]?.tag === 'TH').length;
      return tdCnt >= Math.max(2, Math.ceil(b.atomes.length * 0.5));
    }).length;
    if (tableRowBoxCount >= Math.ceil(cleaned.length * 0.5) && withPhotoCount === 0) continue;

    const clickableBoxCount = cleaned.filter((b) => b.atomes.some((ai) => Boolean(atomes[ai]?.isClickable))).length;
    if (clickableBoxCount < Math.ceil(cleaned.length * 0.4)) continue;

    // Exclure les bandeaux/encarts éditoriaux d'article (« Article détaillé : … », figures/légendes sur Wikipedia) :
    // sur un article riche en prose (≥ 6 paragraphes `isProseBlock`), des boîtes pauvres sans prix ni bouton CTA ne sont pas un catalogue !
    const proseBlocksOnPage = atomes.filter((a) => a.zPlane === 0 && a.isProseBlock && a.texte.length >= 60).length;
    const avgBoxAtomsCheck = cleaned.reduce((s, b) => s + b.atomes.length, 0) / cleaned.length;
    const withBtnCount = cleaned.filter((b) => b.atomes.some((ai) => atomes[ai]?.isNativeButton || atomes[ai]?.optique.isSolidFill)).length;
    if (proseBlocksOnPage >= 6 && withPriceCount === 0 && withBtnCount === 0 && (avgBoxAtomsCheck <= 3.0 || cleaned.every((b) => b.atomes.some((ai) => atomes[ai]?.tag === 'FIGCAPTION')))) {
      continue;
    }

    // Colonnes distinctes (x arrondi à 14 px)
    const cols: number[] = [];
    for (const b of cleaned) if (!cols.some((c) => Math.abs(c - b.docRect[0]) <= 14)) cols.push(b.docRect[0]);
    const sameRow = cleaned.every((b) => Math.abs(b.docRect[1] - cleaned[0].docRect[1]) <= 18);
    if (cols.length >= cleaned.length && !sameRow) continue;

    // Richesse : nombre de cartes × moyenne d'atomes textuels/liens
    // Un carrousel horizontal en bas de page (`sameRow && minY > 1400`, ex. « Choses à faire / Produits sponsorisés »)
    // est pénalisé pour ne jamais détrôner la grille/liste principale en haut de scène.
    const avgAtoms = cleaned.reduce((s, b) => s + b.atomes.length, 0) / cleaned.length;
    const hasLinks = cleaned.filter((b) => b.atomes.some((ai) => Boolean(atomes[ai]?.href))).length;
    const minY = cleaned.reduce((m, b) => Math.min(m, b.docRect[1]), Infinity);
    const isBottomCarousel = sameRow && minY > 1400;
    const score = cleaned.length * (1 + Math.min(4, avgAtoms * 0.4)) * (0.5 + hasLinks / cleaned.length) * (isBottomCarousel ? 0.35 : 1);
    if (score > bestGroupScore) {
      bestGroupScore = score;
      bestGroup = cleaned;
    }
  }

  if (bestGroup.length >= 2) {
    // Ordre de lecture humain : ligne (y par bande de 24 px) puis colonne (x)
    const sorted = [...bestGroup].sort((a, b) => {
      if (Math.abs(a.docRect[1] - b.docRect[1]) > 24) return a.docRect[1] - b.docRect[1];
      return a.docRect[0] - b.docRect[0];
    });
    chosenBoxes.push(...sorted);
  }

  const CURRENCY_RE = /(?:€|\$|£|¥|\b(?:CHF|EUR|USD)\b)/;

  // Loi universelle d'entropie inter-cartes (agnostique à la langue) :
  // un texte strictement identique dans ≥ 45 % des cartes (ex. "Lire la décision complète", "Voir", "Add to basket")
  // est mathématiquement une ACTION générique, JAMAIS le titre d'entité !
  const boilerplateTexts = new Set<string>();
  if (chosenBoxes.length >= 3) {
    const textCardFreq = new Map<string, number>();
    for (const b of chosenBoxes) {
      const seenInCard = new Set<string>();
      for (const ai of b.atomes) {
        const key = (atomes[ai]?.texte ?? '').trim().toLowerCase();
        if (!key || seenInCard.has(key)) continue;
        seenInCard.add(key);
        textCardFreq.set(key, (textCardFreq.get(key) ?? 0) + 1);
      }
    }
    const minRepeat = Math.max(3, Math.ceil(chosenBoxes.length * 0.45));
    for (const [k, cnt] of textCardFreq) {
      if (cnt >= minRepeat) boilerplateTexts.add(k);
    }
  }

  for (const b of chosenBoxes) {
    const members = b.atomes;
    for (const ai of members) repeatCount[ai] = Math.max(repeatCount[ai], chosenBoxes.length);

    let titreIdx = -1;
    let bestTitleScore = -1;
    let prixIdx = -1;
    let bestPriceScore = -1;
    let ancienPrixIdx = -1;
    let actionIdx = -1;
    let href = '';

    for (const ai of members) {
      const a = atomes[ai];
      if (!a) continue;
      if (!href && a.href) href = a.href;
      // Une <img> ou un lien-image pur ne doit jamais voler le titre, le prix ou le bouton CTA de la carte
      if (a.tag === 'IMG' || a.isImgLinkOnly) continue;
      const keyLower = a.texte.trim().toLowerCase();
      const isBoilerplate = boilerplateTexts.has(keyLower);

      // Prix courant vs prix barré (exige au moins un chiffre : un « € » nu sur Amazon n'est pas un prix complet ;
      // pénalise les prix secondaires — mensualités, livraison, remise, reprise — pour toujours élire le prix principal)
      if (CURRENCY_RE.test(a.texte) && /\d/.test(a.texte) && a.texte.length <= 56) {
        if (a.optique.strikethrough) {
          if (ancienPrixIdx < 0) ancienPrixIdx = ai;
        } else {
          const estSecondaire = /(?:\/\s*(?:mois|mo|month|semaine|week|jour|day)|par\s+mois|per\s+month|mensualit|sans\s+frais|\b\d+\s*[x×]\b|livraison|frais\s+de\s+port|shipping|remise|[ée]conomis|save\s+|cashback|offert|reprise|trade[\s-]?in)/i.test(a.texte);
          const ps = a.optique.fontSize * (a.optique.fontWeight >= 600 ? 1.3 : 1) * (estSecondaire ? 0.35 : 1);
          if (ps > bestPriceScore) { bestPriceScore = ps; prixIdx = ai; }
        }
      }

      // Titre : texte unique (non-boilerplate) portant de vraies lettres (jamais un fragment de prix splitté « 49 , » ou une note « 4.6 671 »)
      const hasAlphaTitle = /[a-zA-ZÀ-ÿ\u0100-\u024F\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\u0600-\u06FF]{2,}/.test(a.texte);
      if (!isBoilerplate && hasAlphaTitle && a.texte.length >= 3 && !a.optique.strikethrough && !(CURRENCY_RE.test(a.texte) && a.texte.length <= 16)) {
        const relY = (a.docRect[1] - b.docRect[1]) / Math.max(1, b.docRect[3]);
        const ts =
          a.optique.fontSize * (a.optique.fontWeight >= 600 ? 1.35 : 1) +
          (a.isNativeLink ? 4 : 0) +
          (/^H[1-6]$/.test(a.tag) ? 7 : 0) +
          (relY < 0.35 ? 3 : 0) -
          (a.isNativeButton ? 10 : 0);
        if (ts > bestTitleScore) { bestTitleScore = ts; titreIdx = ai; }
      }

      // Action principale dans la carte (bouton solide, bouton natif, ou lien CTA boilerplate)
      if (((a.isNativeButton || a.optique.isSolidFill) && a.isClickable) || (isBoilerplate && a.isClickable)) {
        if (actionIdx < 0) actionIdx = ai;
      }
    }

    // Si aucun texte non-image n'a de vraies lettres (ex. carte Amazon sponsorisée dont le titre visuel
    // est dans `alt` de l'<img> et le texte visible est un prix splitté « 49 , »), utiliser l'alt de la photo !
    if (titreIdx < 0) {
      for (const ai of members) {
        const a = atomes[ai];
        if (!a || !a.texte || a.texte.length < 6) continue;
        if (/[a-zA-ZÀ-ÿ\u0100-\u024F\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\u0600-\u06FF]{3,}/.test(a.texte)) {
          titreIdx = ai;
          break;
        }
      }
    }

    // Si le titre trouvé a son propre href, le préférer au premier lien générique
    if (titreIdx >= 0 && atomes[titreIdx]?.href) href = atomes[titreIdx].href;

    cartes.push({
      boiteIdx: b.idx,
      rect: b.docRect,
      atomes: members,
      titreIdx,
      prixIdx,
      ancienPrixIdx,
      actionIdx,
      href,
    });
  }

  // 2. Repli sans bordure par treillis 2D de prix (ex. books.toscrape.com, grilles e-commerce minimalistes)
  if (cartes.length < 3) {
    const alreadyInCard = new Set<number>();
    for (const c of cartes) for (const ai of c.atomes) alreadyInCard.add(ai);
    const priceAtoms = atomes.filter(
      (a) => a.zPlane === 0 && !alreadyInCard.has(a.idx) && !a.optique.strikethrough && a.texte.length <= 28 && CURRENCY_RE.test(a.texte),
    );
    if (priceAtoms.length >= 3) {
      const colsP: number[] = [];
      for (const p of priceAtoms) if (!colsP.some((c) => Math.abs(c - p.docRect[0]) <= 24)) colsP.push(p.docRect[0]);
      const sameRowP = priceAtoms.every((p) => Math.abs(p.docRect[1] - priceAtoms[0].docRect[1]) <= 24);
      if (colsP.length < priceAtoms.length || sameRowP) {
        const sortedPrices = [...priceAtoms].sort((a, b) =>
          Math.abs(a.docRect[1] - b.docRect[1]) > 24 ? a.docRect[1] - b.docRect[1] : a.docRect[0] - b.docRect[0],
        );
        const usedTitles = new Set<number>();
        const rawCards: Array<{ titleIdx: number; priceIdx: number; actionIdx: number; core: number[] }> = [];
        for (const p of sortedPrices) {
          const pr = p.docRect;
          let bestTitle = -1;
          let bestDist = Infinity;
          for (const cand of atomes) {
            if (cand.idx === p.idx || cand.zPlane !== 0 || usedTitles.has(cand.idx)) continue;
            if (cand.tag === 'IMG' || cand.isImgLinkOnly || cand.tag === 'H1') continue;
            if (!cand.texte || cand.texte.length < 3 || CURRENCY_RE.test(cand.texte)) continue;
            if (!/[a-zA-ZÀ-ÿ\u0100-\u024F\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\u0600-\u06FF]{2,}/.test(cand.texte)) continue;
            if (!cand.isNativeLink && cand.optique.fontWeight < 600 && !cand.tag.startsWith('H')) continue;
            const cr = cand.docRect;
            const dy = pr[1] - (cr[1] + cr[3]);
            const dx = Math.abs(cxOf(cr) - cxOf(pr));
            if (dy >= -10 && dy <= 150 && dx <= 150) {
              const dist = Math.max(0, dy) + dx * 0.8;
              if (dist < bestDist) { bestDist = dist; bestTitle = cand.idx; }
            }
          }
          if (bestTitle < 0) continue;
          usedTitles.add(bestTitle);
          let actionIdx = -1;
          for (const cand of atomes) {
            if (cand.zPlane !== 0 || (!cand.isNativeButton && !cand.optique.isSolidFill) || !cand.isClickable) continue;
            const cr = cand.docRect;
            const dy = cr[1] - (pr[1] + pr[3]);
            if (dy >= -4 && dy <= 90 && Math.abs(cxOf(cr) - cxOf(pr)) <= 120) { actionIdx = cand.idx; break; }
          }
          const members = [bestTitle, p.idx, ...(actionIdx >= 0 ? [actionIdx] : [])];
          rawCards.push({ titleIdx: bestTitle, priceIdx: p.idx, actionIdx, core: members });
        }

        // Garde anti-tableau financier / calculateur (ex. Calculator.net « Monthly | Total | $2,195.57 ») :
        // un vrai treillis e-commerce sans bordure a ≥ 55 % de titres cliquables (liens vers fiches) ou de boutons CTA !
        const linkedOrActionCards = rawCards.filter((rc) => atomes[rc.titleIdx]?.isNativeLink || rc.actionIdx >= 0).length;
        const formInputsOnPage = atomes.filter((a) => a.zPlane === 0 && (a.isEditable || a.isNativeSelect || a.isNativeInput)).length;
        const isStaticFinancialTable =
          rawCards.length === 0 ||
          linkedOrActionCards < Math.ceil(rawCards.length * 0.55) ||
          (formInputsOnPage >= 4 && linkedOrActionCards < Math.ceil(rawCards.length * 0.8));

        // Attacher les atomes satellites de chaque carte sans bordure (notes ★, stock, badges, sous-titres)
        // par Voronoï 2D au plus proche noyau, sans jamais déborder sur une carte voisine.
        if (!isStaticFinancialTable) {
        const claimed = new Set<number>();
        for (const rc of rawCards) for (const mi of rc.core) claimed.add(mi);
        const cardBounds = rawCards.map((rc) => unionRects(rc.core.map((mi) => atomes[mi].docRect)));
        for (const cand of atomes) {
          if (cand.zPlane !== 0 || claimed.has(cand.idx) || cand.tag === 'IMG' || !cand.texte || cand.texte.length > 96) continue;
          if (cand.isNativeButton) continue;
          const cr = cand.docRect;
          if (cr[2] > 280 || cr[3] > 120) continue;
          const ccx = cxOf(cr);
          const ccy = cr[1] + cr[3] / 2;
          let bestCard = -1;
          let bestDist = Infinity;
          for (let ci = 0; ci < rawCards.length; ci++) {
            const b = cardBounds[ci];
            const titleR = atomes[rawCards[ci].titleIdx].docRect;
            // Bande verticale : jusqu'à 72 px au-dessus du titre (ex. <p class="star-rating">) et 24 px sous le bas
            const topY = Math.min(b[1], titleR[1]) - 72;
            const botY = b[1] + b[3] + 24;
            const leftX = b[0] - 44;
            const rightX = b[0] + b[2] + 44;
            if (ccx < leftX || ccx > rightX || ccy < topY || ccy > botY) continue;
            // Ne rattacher un lien satellite au-dessus du titre que s'il s'agit d'une note / avis (évite la barre nav)
            if (cand.isNativeLink && ccy < titleR[1] && !/★|⭐|\/5|\/10|étoile|star|avis|review|comment/i.test(cand.texte)) continue;
            const bcx = b[0] + b[2] / 2;
            const bcy = b[1] + b[3] / 2;
            const dist = Math.hypot(ccx - bcx, (ccy - bcy) * 0.7);
            if (dist < bestDist) { bestDist = dist; bestCard = ci; }
          }
          if (bestCard >= 0) {
            rawCards[bestCard].core.push(cand.idx);
            claimed.add(cand.idx);
          }
        }

        for (const rc of rawCards) {
          const tA = atomes[rc.titleIdx];
          for (const mi of rc.core) repeatCount[mi] = Math.max(repeatCount[mi], sortedPrices.length);
          cartes.push({
            boiteIdx: -1,
            rect: unionRects(rc.core.map((mi) => atomes[mi].docRect)),
            atomes: rc.core,
            titreIdx: rc.titleIdx,
            prixIdx: rc.priceIdx,
            ancienPrixIdx: -1,
            actionIdx: rc.actionIdx,
            href: tA.href,
          });
        }
        }
      }
    }
  }

  // 3. Repli universel : Treillis Éditorial de Voronoï 2D (sans bordure ET sans prix :
  // annuaires d'entreprises, PubMed, arXiv, Hacker News, dépôts de code, décisions de justice, offres d'emploi).
  // Loi physique : ≥ 4 ancres de titres de même signature typographique et colonne X, espacées d'au moins 36 px
  // avec des métadonnées intercalées dans chaque bande verticale de Voronoï (ce qui élimine les menus et sommaires).
  if (cartes.length < 3) {
    const titleBuckets = new Map<string, AtomeVisuel[]>();
    const textFreqAll = new Map<string, number>();
    for (const a of atomes) {
      const k = a.texte.trim().toLowerCase();
      if (k) textFreqAll.set(k, (textFreqAll.get(k) ?? 0) + 1);
    }

    for (const a of atomes) {
      if (a.zPlane !== 0 || a.occluded) continue;
      if (a.tag === 'IMG' || a.isImgLinkOnly || a.isInlineProseLink) continue;
      if (a.texte.length < 10 || a.texte.length > 220) continue;
      if (a.isNativeInput || a.isNativeSelect || a.isNativeButton || a.isNativeCheckRadio) continue;
      const regRole = regionRoleByAtom.get(a.idx);
      if (hasMainStage && (regRole === 'LEFT_RAIL' || regRole === 'RIGHT_RAIL')) continue;
      if (hasMainStage && regRole === 'TOP_BAR' && a.docRect[1] < 85) continue;
      // Doit être un lien réel (hors ancre interne #section) OU un titre H2–H4/gras proéminent
      const hrefTrim = (a.href || '').trim().toLowerCase();
      const isRealLink =
        a.isNativeLink &&
        Boolean(hrefTrim) &&
        !hrefTrim.startsWith('#') &&
        !hrefTrim.startsWith('javascript:') &&
        !hrefTrim.startsWith('data:') &&
        !hrefTrim.startsWith('vbscript:');
      const isHeading = /^H[2-4]$/.test(a.tag) || (a.optique.fontWeight >= 600 && a.optique.fontSize >= 15);
      if (!isRealLink && !isHeading) continue;
      // Exclure les textes génériques répétés identiques ("PDF", "Read more", "Cite", "Share")
      if ((textFreqAll.get(a.texte.trim().toLowerCase()) ?? 0) >= 3) continue;

      const xBucket = Math.round(a.docRect[0] / 28);
      const sizeBucket = Math.round(a.optique.fontSize / 2);
      const boldBucket = a.optique.fontWeight >= 600 ? 1 : 0;
      const kindBucket = isRealLink ? 'A' : 'H';
      const sig = `${xBucket}:${sizeBucket}:${boldBucket}:${kindBucket}`;
      let arr = titleBuckets.get(sig);
      if (!arr) { arr = []; titleBuckets.set(sig, arr); }
      arr.push(a);
    }

    let bestEditorial: { anchors: AtomeVisuel[]; bands: number[][]; score: number } | null = null;
    for (const [, rawAnchors] of titleBuckets) {
      if (rawAnchors.length < 4) continue;
      const sorted = [...rawAnchors].sort((a, b) => a.docRect[1] - b.docRect[1]);
      // Dédupliquer sur la même ligne (±14 px) en gardant le texte le plus long
      const anchors: AtomeVisuel[] = [];
      for (const a of sorted) {
        const prev = anchors[anchors.length - 1];
        if (prev && Math.abs(a.docRect[1] - prev.docRect[1]) <= 14) {
          if (a.texte.length > prev.texte.length) anchors[anchors.length - 1] = a;
        } else {
          anchors.push(a);
        }
      }
      if (anchors.length < 4) continue;

      // Calculer le pas vertical médian entre ancres consécutives
      const dys: number[] = [];
      for (let k = 1; k < anchors.length; k++) dys.push(anchors[k].docRect[1] - anchors[k - 1].docRect[1]);
      dys.sort((a, b) => a - b);
      const medianDy = dys[Math.floor(dys.length / 2)];
      // Un sommaire ou menu vertical serré a medianDy < 34 px
      if (medianDy < 34 || medianDy > 650) continue;

      const anchorIds = new Set(anchors.map((a) => a.idx));
      const xAnchor = anchors[0].docRect[0];
      const maxX = Math.min(vw, xAnchor + Math.max(420, vw * 0.72));

      // Partition de Voronoï verticale : chaque ancre possède les métadonnées dans sa bande [y_i - 6, y_{i+1} - 4)
      const bands: number[][] = [];
      let bandsWithMeta = 0;
      let totalMeta = 0;
      for (let k = 0; k < anchors.length; k++) {
        const anc = anchors[k];
        const yTop = anc.docRect[1] - 6;
        const yBot = k + 1 < anchors.length
          ? Math.min(anchors[k + 1].docRect[1] - 4, anc.docRect[1] + medianDy * 1.45)
          : anc.docRect[1] + medianDy * 1.15;
        const members: number[] = [anc.idx];
        for (const m of atomes) {
          if (m.idx === anc.idx || m.zPlane !== 0 || anchorIds.has(m.idx)) continue;
          const mr = m.docRect;
          if (mr[1] < yTop || mr[1] >= yBot) continue;
          if (mr[0] < xAnchor - 48 || mr[0] > maxX) continue;
          members.push(m.idx);
          if (members.length >= 14) break;
        }
        if (members.length >= 2) {
          bandsWithMeta++;
          totalMeta += members.length - 1;
        }
        bands.push(members);
      }

      // Loi anti-menu : au moins 60 % des entités doivent posséder au moins une métadonnée (auteur, date, SIREN, points, extrait…)
      if (bandsWithMeta < anchors.length * 0.6) continue;
      // Loi anti-tableau de données multi-colonnes (ex. Worldometers : `<td>Pays</td><td>117,724,470</td><td>1.52%</td>…`) :
      // si ≥ 60 % des lignes alignent ≥ 3 cellules numériques/tabulaires sur la MÊME ligne horizontale (|dy| ≤ 12 px)
      // OU si ≥ 45 % des métadonnées sont des cellules HTML `<td>`/`<th>`, c'est un `DASHBOARD_TABLE`, pas un catalogue de cartes !
      const TABULAR_NUM_RE = /^[-+−–]?\d[\d\s\u00a0.,%kKmMbB/]*$/;
      let tabularBands = 0;
      let tdMetaCount = 0;
      let totalMetaSeen = 0;
      for (let k = 0; k < anchors.length; k++) {
        const anc = anchors[k];
        const members = bands[k];
        let sameRowNums = 0;
        let belowText = 0;
        for (let mi = 1; mi < members.length; mi++) {
          const m = atomes[members[mi]];
          if (!m) continue;
          totalMetaSeen++;
          if (m.tag === 'TD' || m.tag === 'TH') tdMetaCount++;
          const sameLine = Math.abs(m.docRect[1] - anc.docRect[1]) <= 12;
          if (sameLine && (m.tag === 'TD' || m.tag === 'TH' || TABULAR_NUM_RE.test(m.texte.trim()))) sameRowNums++;
          else if (m.docRect[1] > anc.docRect[1] + 12 && m.texte.length >= 16) belowText++;
        }
        if (sameRowNums >= 3 && belowText === 0) tabularBands++;
      }
      if (tabularBands >= Math.ceil(anchors.length * 0.6)) continue;
      if (totalMetaSeen >= 4 && tdMetaCount >= totalMetaSeen * 0.45) continue;
      // Sur un formulaire / calculateur (≥ 4 champs de saisie) ou un article riche en prose (≥ 6 paragraphes),
      // ne jamais transformer des sous-titres statiques (`<h3>Loan amount</h3>`, `<h3>Réseaux de neurones</h3>`) en cartes !
      const formInputsPass3 = atomes.filter((a) => a.zPlane === 0 && (a.isEditable || a.isNativeSelect || a.isNativeInput)).length;
      const proseBlocksPass3 = atomes.filter((a) => a.zPlane === 0 && a.isProseBlock && a.texte.length >= 60).length;
      if ((formInputsPass3 >= 4 || proseBlocksPass3 >= 6) && !anchors[0].isNativeLink) continue;
      const avgMeta = totalMeta / anchors.length;
      const linkBonus = anchors[0].isNativeLink ? 1.3 : 1.0;
      const sizeBonus = Math.min(1.6, anchors[0].optique.fontSize / 14);
      const score = anchors.length * (1 + Math.min(4, avgMeta * 0.55)) * linkBonus * sizeBonus;
      if (!bestEditorial || score > bestEditorial.score) {
        bestEditorial = { anchors, bands, score };
      }
    }

    if (bestEditorial) {
      for (let k = 0; k < bestEditorial.anchors.length; k++) {
        const anc = bestEditorial.anchors[k];
        const members = bestEditorial.bands[k];
        for (const mi of members) repeatCount[mi] = Math.max(repeatCount[mi], bestEditorial.anchors.length);
        let href = anc.href;
        if (!href) {
          const linked = members.find((mi) => Boolean(atomes[mi]?.href));
          if (linked !== undefined) href = atomes[linked].href;
        }
        cartes.push({
          boiteIdx: -1,
          rect: unionRects(members.map((mi) => atomes[mi].docRect)),
          atomes: members,
          titreIdx: anc.idx,
          prixIdx: -1,
          ancienPrixIdx: -1,
          actionIdx: -1,
          href,
        });
      }
    }
  }

  // Compter aussi les répétitions d'atomes alignés verticalement de même largeur/style (ex. listes sans bordure de boîte)
  const colBuckets = new Map<string, number[]>();
  for (const a of atomes) {
    if (repeatCount[a.idx] > 0) continue;
    const key = `${a.zPlane}:${Math.round(a.docRect[0] / 12)}:${Math.round(a.optique.fontSize / 2)}:${a.tag}`;
    let arr = colBuckets.get(key);
    if (!arr) { arr = []; colBuckets.set(key, arr); }
    arr.push(a.idx);
  }
  for (const [, ids] of colBuckets) {
    if (ids.length >= 4) {
      for (const id of ids) repeatCount[id] = Math.max(repeatCount[id], Math.min(30, ids.length));
    }
  }

  // Appariement 1-à-1 exact carte ↔ photo/hero (3 passes : href identique > intérieur strict > Voronoï adjacent haut/gauche)
  if (cartes.length > 0) {
    apparierImagesAuxCartes(champ, cartes, repeatCount);
  }

  return { cartes, repeatCount };
}

/**
 * Apparie chaque carte visuelle 1-à-1 avec sa VRAIE photo/illustration (`photo` ou `hero`, jamais icône/logo/avatar) :
 *  - Passe 1 : correspondance exacte de `href` (certitude 100 % même sur grilles sans bordure comme books.toscrape.com) ;
 *  - Passe 2 : photo contenue strictement à l'intérieur de `c.rect` (cartes à bordures type Booking/Amazon) ;
 *  - Passe 3 : photo directement AU-DESSUS ou À GAUCHE par Voronoï 2D (sans jamais traverser une carte voisine).
 */
function apparierImagesAuxCartes(champ: ChampPhysique, cartes: CarteVisuelle[], repeatCount: Int16Array): void {
  const { atomes } = champ;
  const photos = atomes.filter(
    (a) =>
      a.zPlane === 0 &&
      !a.occluded &&
      Boolean(a.imgSrc) &&
      a.mediaKind !== 'icon' &&
      a.mediaKind !== 'logo' &&
      a.mediaKind !== 'avatar' &&
      a.docRect[2] >= 52 &&
      a.docRect[3] >= 52,
  );
  if (photos.length === 0) return;

  const normHref = (u: string): string => {
    if (!u) return '';
    let s = u.trim();
    const low = s.toLowerCase();
    if (low.startsWith('http://') || low.startsWith('https://')) {
      const protoEnd = s.indexOf('://') + 3;
      const slash = s.indexOf('/', protoEnd);
      s = slash >= 0 ? s.slice(slash) : '';
    }
    const hash = s.indexOf('#');
    if (hash >= 0) s = s.slice(0, hash);
    while (s.endsWith('/')) s = s.slice(0, -1);
    return s.toLowerCase();
  };

  const usedImg = new Set<number>();
  const attacher = (c: CarteVisuelle, img: AtomeVisuel, expandRect: boolean) => {
    c.imageIdx = img.idx;
    c.imgSrc = img.imgSrc ?? '';
    usedImg.add(img.idx);
    if (!c.atomes.includes(img.idx)) c.atomes.push(img.idx);
    repeatCount[img.idx] = Math.max(repeatCount[img.idx], cartes.length);
    if (expandRect) c.rect = unionRects([c.rect, img.docRect]);
  };

  // Passe 1 : correspondance exacte du href normalisé (1-à-1 garanti)
  const photoByHref = new Map<string, AtomeVisuel[]>();
  for (const ph of photos) {
    const kh = normHref(ph.href);
    if (!kh) continue;
    let arr = photoByHref.get(kh);
    if (!arr) { arr = []; photoByHref.set(kh, arr); }
    arr.push(ph);
  }
  for (const c of cartes) {
    if (c.imgSrc) continue;
    const ch = normHref(c.href);
    if (!ch) continue;
    const cands = photoByHref.get(ch);
    if (!cands) continue;
    const ccx = cxOf(c.rect);
    const ccy = cyOf(c.rect);
    const maxDist = Math.max(c.rect[2], c.rect[3]) * 2.5 + 320;
    let best: AtomeVisuel | null = null;
    let bestDist = maxDist;
    for (const ph of cands) {
      if (usedImg.has(ph.idx)) continue;
      const d = Math.hypot(cxOf(ph.docRect) - ccx, cyOf(ph.docRect) - ccy);
      if (d < bestDist) { bestDist = d; best = ph; }
    }
    if (best) attacher(c, best, !rectContains(c.rect, best.docRect, 6));
  }

  // Passe 2 : photo strictement contenue dans la boîte `c.rect` (la plus grande aire gagne)
  for (const c of cartes) {
    if (c.imgSrc) continue;
    let best: AtomeVisuel | null = null;
    let bestArea = 0;
    for (const ph of photos) {
      if (usedImg.has(ph.idx)) continue;
      const pcx = cxOf(ph.docRect);
      const pcy = cyOf(ph.docRect);
      if (
        pcx >= c.rect[0] - 8 &&
        pcx <= c.rect[0] + c.rect[2] + 8 &&
        pcy >= c.rect[1] - 8 &&
        pcy <= c.rect[1] + c.rect[3] + 8
      ) {
        const area = rectArea(ph.docRect);
        if (area > bestArea) { bestArea = area; best = ph; }
      }
    }
    if (best) attacher(c, best, false);
  }

  // Passe 3 : photo directement AU-DESSUS ou À GAUCHE par Voronoï global 2D (grilles sans bordure ni href sur <img>)
  const pairs: Array<{ ci: number; ph: AtomeVisuel; dist: number }> = [];
  for (let ci = 0; ci < cartes.length; ci++) {
    const c = cartes[ci];
    if (c.imgSrc) continue;
    const cr = c.rect;
    for (const ph of photos) {
      if (usedImg.has(ph.idx)) continue;
      const pr = ph.docRect;
      const minW = Math.max(1, Math.min(pr[2], cr[2]));
      const minH = Math.max(1, Math.min(pr[3], cr[3]));
      const xo = xOverlap(pr, cr);
      const yo = yOverlap(pr, cr);

      // Au-dessus de la carte
      const gapAbove = cr[1] - (pr[1] + pr[3]);
      const isAbove = gapAbove >= -28 && gapAbove <= Math.max(160, cr[3] * 1.25) && xo >= minW * 0.4;
      // À gauche de la carte
      const gapLeft = cr[0] - (pr[0] + pr[2]);
      const isLeft = gapLeft >= -28 && gapLeft <= Math.max(160, cr[2] * 0.65) && yo >= minH * 0.4;
      if (!isAbove && !isLeft) continue;

      // Interdire qu'une AUTRE carte se trouve entre l'image et la carte candidate
      const between = cartes.some((other, oi) => {
        if (oi === ci) return false;
        const or = other.rect;
        if (isAbove) {
          return xOverlap(or, pr) > minW * 0.3 && or[1] >= pr[1] + pr[3] - 6 && or[1] + or[3] <= cr[1] + 6;
        }
        return yOverlap(or, pr) > minH * 0.3 && or[0] >= pr[0] + pr[2] - 6 && or[0] + or[2] <= cr[0] + 6;
      });
      if (between) continue;

      const dist = isAbove
        ? Math.max(0, gapAbove) + Math.abs(cxOf(pr) - cxOf(cr)) * 0.6
        : Math.max(0, gapLeft) + Math.abs(cyOf(pr) - cyOf(cr)) * 0.6;
      pairs.push({ ci, ph, dist });
    }
  }
  pairs.sort((a, b) => a.dist - b.dist);
  for (const { ci, ph } of pairs) {
    const c = cartes[ci];
    if (c.imgSrc || usedImg.has(ph.idx)) continue;
    attacher(c, ph, true);
  }
}

// ── Construction des arêtes spatiales 2D (grille spatiale rapide) ───────────

function construireAretes(champ: ChampPhysique, cartes: CarteVisuelle[]): AreteSpatiale[] {
  const { atomes, vw, vh } = champ;
  const n = atomes.length;
  const aretes: AreteSpatiale[] = [];
  const seen = new Set<number>();
  const addEdge = (src: number, dst: number, type: TypeArete) => {
    if (src === dst || src < 0 || dst < 0 || src >= n || dst >= n) return;
    // Clé unique (src, dst, type)
    const key = (src * 1024 + dst) * 16 + type;
    if (seen.has(key)) return;
    seen.add(key);
    const a = atomes[src], b = atomes[dst];
    const dx = clamp((cxOf(b.docRect) - cxOf(a.docRect)) / Math.max(1, vw), -1, 1);
    const dy = clamp((cyOf(b.docRect) - cyOf(a.docRect)) / Math.max(1, vh), -1, 1);
    aretes.push({ src, dst, type, dx, dy });
  };

  // Grouper les indices par Plan Z
  const byPlane = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const z = atomes[i].zPlane;
    let arr = byPlane.get(z);
    if (!arr) { arr = []; byPlane.set(z, arr); }
    arr.push(i);
  }

  // 1. Voisins cardinaux (N / S / E / O) + alignements ligne/colonne sur chaque Plan Z
  for (const [, ids] of byPlane) {
    const m = ids.length;
    for (let ii = 0; ii < m; ii++) {
      const i = ids[ii];
      const a = atomes[i];
      const ra = a.docRect;
      const cxa = cxOf(ra), cya = cyOf(ra);

      let bestN = -1, distN = Infinity;
      let bestS = -1, distS = Infinity;
      let bestW = -1, distW = Infinity;
      let bestE = -1, distE = Infinity;
      let rowAdded = 0;
      let colAdded = 0;

      for (let jj = 0; jj < m; jj++) {
        if (ii === jj) continue;
        const j = ids[jj];
        const b = atomes[j];
        const rb = b.docRect;
        const cxb = cxOf(rb), cyb = cyOf(rb);

        const ddx = cxb - cxa;
        const ddy = cyb - cya;
        const absDx = Math.abs(ddx);
        const absDy = Math.abs(ddy);

        // Bornes de portée spatiale (évite les connexions absurdes à 4000 px)
        if (absDy > 380 && absDx > 600) continue;

        const xo = xOverlap(ra, rb);
        const yo = yOverlap(ra, rb);
        const leftAligned = Math.abs(ra[0] - rb[0]) <= 14 || Math.abs(cxa - cxb) <= 18;
        const rowAligned = yo > 0 || absDy <= Math.max(10, 0.45 * Math.min(ra[3], rb[3]));

        // Nord / Sud (alignement horizontal ou recouvrement X)
        if (ddy < -2 && (xo > 0 || leftAligned) && absDy <= 240) {
          const score = absDy + absDx * 0.35;
          if (score < distN) { distN = score; bestN = j; }
        } else if (ddy > 2 && (xo > 0 || leftAligned) && absDy <= 240) {
          const score = absDy + absDx * 0.35;
          if (score < distS) { distS = score; bestS = j; }
        }

        // Ouest / Est (alignement vertical)
        if (ddx < -2 && rowAligned && absDx <= 360) {
          const score = absDx + absDy * 0.5;
          if (score < distW) { distW = score; bestW = j; }
        } else if (ddx > 2 && rowAligned && absDx <= 360) {
          const score = absDx + absDy * 0.5;
          if (score < distE) { distE = score; bestE = j; }
        }

        // Même ligne (proximité horizontale)
        if (rowAligned && absDx <= 260 && rowAdded < 3) {
          addEdge(i, j, TypeArete.SAME_ROW);
          rowAdded++;
        }
        // Même colonne (aligné à gauche ou centré, proximité verticale)
        if (leftAligned && absDy > 4 && absDy <= 120 && colAdded < 3) {
          addEdge(i, j, TypeArete.SAME_COL);
          colAdded++;
        }
      }

      if (bestN >= 0) addEdge(i, bestN, TypeArete.NORTH);
      if (bestS >= 0) addEdge(i, bestS, TypeArete.SOUTH);
      if (bestW >= 0) addEdge(i, bestW, TypeArete.WEST);
      if (bestE >= 0) addEdge(i, bestE, TypeArete.EAST);
    }
  }

  // 2. Arêtes SAME_BOX : frères dans la même enceinte visuelle serrée (borné pour éviter O(k^2))
  for (const b of champ.boites) {
    if (b.isScrim || b.atomes.length < 2 || b.atomes.length > 24) continue;
    const members = b.atomes;
    // Connecter chaque atome au premier (souvent l'en-tête de la boîte) et à son voisin direct
    const head = members[0];
    for (let k = 1; k < members.length; k++) {
      addEdge(head, members[k], TypeArete.SAME_BOX);
      addEdge(members[k], head, TypeArete.SAME_BOX);
      if (k > 1) {
        addEdge(members[k - 1], members[k], TypeArete.SAME_BOX);
        addEdge(members[k], members[k - 1], TypeArete.SAME_BOX);
      }
    }
  }

  // 3. Arêtes REPEATS : lier les slots équivalents entre cartes consécutives
  for (let c = 1; c < cartes.length; c++) {
    const prev = cartes[c - 1], cur = cartes[c];
    if (prev.titreIdx >= 0 && cur.titreIdx >= 0) {
      addEdge(prev.titreIdx, cur.titreIdx, TypeArete.REPEATS);
      addEdge(cur.titreIdx, prev.titreIdx, TypeArete.REPEATS);
    }
    if (prev.prixIdx >= 0 && cur.prixIdx >= 0) {
      addEdge(prev.prixIdx, cur.prixIdx, TypeArete.REPEATS);
      addEdge(cur.prixIdx, prev.prixIdx, TypeArete.REPEATS);
    }
  }

  // 4. Arêtes Z_COVERS : liens entre atomes d'un plan supérieur et atomes recouverts dessous
  // Clé composite `(frameSessionId, backendId)` pour zéro collision inter-processus avec les OOPIFs !
  const byBackend = new Map<string, number>();
  for (const a of atomes) byBackend.set(`${a.frameSessionId ?? ''}:${a.backendId}`, a.idx);
  const plane1Top = atomes.filter((a) => a.zPlane >= 1 && a.isClickable).slice(0, 4);
  for (const a of atomes) {
    if (!a.occluded) continue;
    const occIdx = byBackend.get(`${a.frameSessionId ?? ''}:${a.occludedBy}`) ?? byBackend.get(`:${a.occludedBy}`);
    if (occIdx !== undefined) {
      addEdge(occIdx, a.idx, TypeArete.Z_COVERS);
    } else if (plane1Top.length > 0) {
      addEdge(plane1Top[0].idx, a.idx, TypeArete.Z_COVERS);
    }
  }

  // 5. Arêtes MEDIA_OF_ENTITY (multimodal) : relie bidirectionnellement chaque photo appariée à son titre/carte
  for (const c of cartes) {
    if (c.imageIdx !== undefined && c.imageIdx >= 0 && c.titreIdx >= 0 && c.imageIdx !== c.titreIdx) {
      addEdge(c.imageIdx, c.titreIdx, TypeArete.MEDIA_OF_ENTITY);
      addEdge(c.titreIdx, c.imageIdx, TypeArete.MEDIA_OF_ENTITY);
    }
  }

  // 6. Arêtes IN_PROSE_BLOCK (multimodal) : relie chaque lien inline `<a>` à son bloc de prose `<p>` englobant
  for (const a of atomes) {
    if (a.proseParentBid && a.proseParentBid > 0) {
      const pIdx = byBackend.get(`${a.frameSessionId ?? ''}:${a.proseParentBid}`);
      if (pIdx !== undefined && pIdx !== a.idx) {
        addEdge(a.idx, pIdx, TypeArete.IN_PROSE_BLOCK);
        addEdge(pIdx, a.idx, TypeArete.IN_PROSE_BLOCK);
      }
    }
  }

  return aretes;
}

// ── Segmentation 2D récursive (XY-Cut sur rivières de blanc réelles) ────────

interface SplitCluster {
  ids: number[];
  rect: Rect;
}

function findBestCut(ids: number[], atomes: AtomeVisuel[], axis: 'x' | 'y', minGap: number): { pos: number; gap: number } | null {
  if (ids.length < 4) return null;
  // Intervalles projetés sur l'axe choisi
  const intervals: Array<[number, number]> = ids.map((i) => {
    const r = atomes[i].docRect;
    return axis === 'x' ? [r[0], r[0] + r[2]] : [r[1], r[1] + r[3]];
  });
  intervals.sort((a, b) => a[0] - b[0]);

  let maxEnd = intervals[0][1];
  let bestPos = -1;
  let bestGap = 0;

  for (let k = 1; k < intervals.length; k++) {
    const [s, e] = intervals[k];
    if (s > maxEnd + minGap) {
      const gap = s - maxEnd;
      // S'assurer que les deux côtés gardent au moins 2 atomes
      const leftCount = k;
      const rightCount = intervals.length - k;
      if (leftCount >= 2 && rightCount >= 2 && gap > bestGap) {
        bestGap = gap;
        bestPos = (maxEnd + s) * 0.5;
      }
    }
    if (e > maxEnd) maxEnd = e;
  }
  return bestPos >= 0 ? { pos: bestPos, gap: bestGap } : null;
}

function xyCutRecursive(ids: number[], atomes: AtomeVisuel[], depth: number, maxDepth: number): SplitCluster[] {
  const rect = unionRects(ids.map((i) => atomes[i].docRect));
  if (depth >= maxDepth || ids.length < 6) return [{ ids, rect }];

  const cutY = findBestCut(ids, atomes, 'y', 22);
  const cutX = findBestCut(ids, atomes, 'x', 20);
  if (!cutY && !cutX) return [{ ids, rect }];

  // À profondeur 0, une coupure horizontale nette en haut de page sépare toujours la barre haute du corps
  // avant toute coupe verticale (évite qu'un écart entre 2 colonnes coupe le header en deux).
  const isHeaderBandCut = depth === 0 && cutY !== null && cutY.pos <= 160 && cutY.gap >= 24;
  const useX = !isHeaderBandCut && cutX && (!cutY || cutX.gap > cutY.gap * (depth === 0 ? 1.15 : 0.9));
  const cut = useX ? cutX! : cutY!;
  const left: number[] = [];
  const right: number[] = [];
  for (const i of ids) {
    const r = atomes[i].docRect;
    const c = useX ? cxOf(r) : cyOf(r);
    if (c < cut.pos) left.push(i);
    else right.push(i);
  }
  if (left.length < 2 || right.length < 2) return [{ ids, rect }];
  return [
    ...xyCutRecursive(left, atomes, depth + 1, maxDepth),
    ...xyCutRecursive(right, atomes, depth + 1, maxDepth),
  ];
}

function segmenterRegions2D(champ: ChampPhysique): Region2D[] {
  const { atomes, vw, vh, scrollX, scrollY, docHeight, plansZ } = champ;
  const regions: Region2D[] = [];

  const titleOf = (ids: number[]): string => {
    let best = '';
    let bestScore = -1;
    for (const i of ids) {
      const a = atomes[i];
      if (!a.texte) continue;
      const sc = a.optique.fontSize * (a.optique.fontWeight >= 600 ? 1.3 : 1) + (a.tag.startsWith('H') ? 8 : 0) - Math.min(8, a.texte.length / 20);
      if (sc > bestScore) { bestScore = sc; best = a.texte.slice(0, 70); }
    }
    return best;
  };

  for (const z of plansZ) {
    const ids = atomes.filter((a) => a.zPlane === z).map((a) => a.idx);
    if (ids.length === 0) continue;

    if (z >= 1) {
      // Sur les plans flottants, séparer par composantes de calque fixe ou boîtes séparées
      const byRoot = new Map<number, number[]>();
      for (const i of ids) {
        const key = atomes[i].fixedRootId || (z * 10000);
        let arr = byRoot.get(key);
        if (!arr) { arr = []; byRoot.set(key, arr); }
        arr.push(i);
      }
      for (const [, sub] of byRoot) {
        const rect = unionRects(sub.map((i) => atomes[i].docRect));
        const vpRect = unionRects(sub.map((i) => atomes[i].vpRect));
        regions.push({
          id: regions.length,
          zPlane: z,
          role: z >= 2 ? 'POPOVER' : 'OVERLAY',
          rect,
          vpRect,
          atomes: sub,
          interactifs: sub.filter((i) => atomes[i].isClickable || atomes[i].isEditable).length,
          titre: titleOf(sub),
        });
      }
      continue;
    }

    // Plan 0 : XY-Cut récursif (profondeur max 3 → jusqu'à ~6-8 grandes régions propres)
    const clusters = xyCutRecursive(ids, atomes, 0, 3);
    for (const cl of clusters) {
      const r = cl.rect;
      const vpR: Rect = [r[0] - scrollX, r[1] - scrollY, r[2], r[3]];
      let role: RoleRegion2D = 'PANEL';
      if (r[1] <= 60 && r[3] <= 150 && r[2] >= vw * 0.35) role = 'TOP_BAR';
      else if (r[1] >= Math.max(vh * 0.75, docHeight - 360) && r[3] <= 340 && r[2] >= vw * 0.45) role = 'BOTTOM_BAR';
      else if (r[0] <= vw * 0.15 && r[2] <= vw * 0.36 && r[3] >= 55) role = 'LEFT_RAIL';
      else if (r[0] >= vw * 0.62 && r[2] <= vw * 0.38 && r[3] >= 55) role = 'RIGHT_RAIL';
      else if (r[2] >= vw * 0.4 || cl.ids.length >= ids.length * 0.35) role = 'MAIN_STAGE';

      regions.push({
        id: regions.length,
        zPlane: 0,
        role,
        rect: r,
        vpRect: vpR,
        atomes: cl.ids,
        interactifs: cl.ids.filter((i) => atomes[i].isClickable || atomes[i].isEditable).length,
        titre: titleOf(cl.ids),
      });
    }
  }

  return regions;
}

// ── Groupements Gestalt 2D (groupes de filtres sans ARIA, labels, erreurs) ──

function detecterGroupesEtLiaisons(
  champ: ChampPhysique,
  aretes: AreteSpatiale[],
  cartes: CarteVisuelle[],
  regions: Region2D[],
): {
  groupes: GroupeGestalt[];
  liaisons: LiaisonVisuelle[];
} {
  const { atomes } = champ;
  const liaisons: LiaisonVisuelle[] = [];
  const groupes: GroupeGestalt[] = [];

  const inCard = new Set<number>();
  for (const c of cartes) for (const ai of c.atomes) inCard.add(ai);
  const regionRoleByAtom = new Map<number, RoleRegion2D>();
  for (const reg of regions) for (const ai of reg.atomes) regionRoleByAtom.set(ai, reg.role);

  const PRICE_OR_NUM_RE = /^(?:[€$£¥]\s*)?\d[\d\s.,]*(?:\s*[€$£¥%])?$/;
  const COOKIE_CONSENT_RE = /(?:cookie|consent|confidentialit[ée]|privacy|vie priv[ée]e|traceurs)/i;

  // Index rapide des arêtes sortantes par nœud
  const outBySrc = new Map<number, AreteSpatiale[]>();
  for (const e of aretes) {
    let arr = outBySrc.get(e.src);
    if (!arr) { arr = []; outBySrc.set(e.src, arr); }
    arr.push(e);
  }

  // 1. Liaisons visuelles LABEL ↔ CONTRÔLE et ERREUR-ROUGE ↔ CONTRÔLE
  for (const a of atomes) {
    const isControl = a.isNativeInput || a.isNativeSelect || a.isEditable || a.isNativeCheckRadio || a.roleAttr === 'combobox' || a.roleAttr === 'slider' || a.roleAttr === 'spinbutton';
    if (!isControl) continue;

    // Chercher le meilleur label : pour une case/radio, à l'Est en priorité (`<input type="radio"> CDI`), puis Ouest ;
    // pour un champ texte/select, au Nord ou à l'Ouest dans le même Plan Z (jamais un <h1>–<h6> comme libellé d'un radio).
    let bestLabel = -1;
    let bestScore = 0;
    for (const b of atomes) {
      if (b.idx === a.idx || b.zPlane !== a.zPlane) continue;
      if (!b.texte || b.texte.length > 90) continue;
      if (b.isNativeInput || b.isNativeSelect || b.isNativeButton || b.isNativeCheckRadio) continue;
      if (PRICE_OR_NUM_RE.test(b.texte.trim())) continue;
      if (a.isNativeCheckRadio && /^H[1-6]$/.test(b.tag)) continue;
      const regA = regionRoleByAtom.get(a.idx);
      const regB = regionRoleByAtom.get(b.idx);
      if (regA && regB && regA !== regB) continue;
      const ra = a.docRect, rb = b.docRect;
      const yo = yOverlap(ra, rb);
      const sameRow = yo > 0 || Math.abs(cyOf(ra) - cyOf(rb)) <= 16;

      // Label englobant (`<label><input type="radio"> CDI</label>`) : priorité absolue !
      if (a.isNativeCheckRadio && b.tag === 'LABEL' && rectContains(rb, ra, 6)) {
        const sc = 1.5;
        if (sc > bestScore) { bestScore = sc; bestLabel = b.idx; }
        continue;
      }
      // Label à l'Est (prioritaire pour checkbox/radio : `[o] CDI`, distance ≤ 140 px)
      if (a.isNativeCheckRadio && sameRow) {
        const gapE = rb[0] - (ra[0] + ra[2]);
        if (gapE >= -24 && gapE <= 140) {
          const sc = (1 - Math.max(0, gapE) / 160) * (b.tag === 'LABEL' ? 1.35 : 1.2);
          if (sc > bestScore) { bestScore = sc; bestLabel = b.idx; }
        }
      }
      // Label à l'Ouest (même ligne, à gauche, distance ≤ 180 px — sans traverser la frontière de deux boîtes distinctes éloignées)
      const gapW = ra[0] - (rb[0] + rb[2]);
      const crossDistinctBoxes = a.boiteParente >= 0 && b.boiteParente >= 0 && a.boiteParente !== b.boiteParente && gapW > 36;
      if (gapW >= -6 && gapW <= 180 && sameRow && !crossDistinctBoxes) {
        const sc = (1 - Math.max(0, gapW) / 200) * (b.tag === 'LABEL' ? 1.15 : 0.95);
        if (sc > bestScore) { bestScore = sc; bestLabel = b.idx; }
      }
      // Label au Nord (champs texte/select uniquement — jamais un titre au-dessus d'un radio)
      if (!a.isNativeCheckRadio) {
        const gapN = ra[1] - (rb[1] + rb[3]);
        if (gapN >= -4 && gapN <= 40 && Math.abs(ra[0] - rb[0]) <= 28) {
          const sc = (1 - Math.max(0, gapN) / 48) * (b.tag === 'LABEL' ? 1.15 : 0.92);
          if (sc > bestScore) { bestScore = sc; bestLabel = b.idx; }
        }
      }
    }
    if (bestLabel >= 0 && bestScore >= 0.35) {
      liaisons.push({ sourceIdx: bestLabel, cibleIdx: a.idx, kind: 'label', score: Math.min(1, bestScore) });
    }

    // Erreur rouge ou alerte ARIA au Sud ou à l'Est du contrôle (distance ≤ 64 px)
    // Jamais un bouton CTA/lien/champ rouge (ex. bouton « Pay $49 Now » ou « S'abonner ») !
    for (const b of atomes) {
      if (b.idx === a.idx || b.zPlane !== a.zPlane) continue;
      if ((b.frameSessionId ?? '') !== (a.frameSessionId ?? '')) continue;
      if (b.isNativeButton || b.isSubmitButton || b.isNativeInput || b.isNativeSelect || b.isNativeCheckRadio || b.isNativeLink || b.isEditable) continue;
      const isErrVis = b.optique.redSalience >= 0.42 || b.roleAttr === 'alert' || (b.roleAttr === 'status' && b.optique.redSalience >= 0.25);
      if (!isErrVis || !b.texte || b.texte.length > 180) continue;
      const ra = a.docRect, rb = b.docRect;
      const gapS = rb[1] - (ra[1] + ra[3]);
      const alignedX = Math.abs(ra[0] - rb[0]) <= 48 || xOverlap(ra, rb) > 0;
      if (gapS >= -4 && gapS <= 64 && alignedX) {
        liaisons.push({ sourceIdx: b.idx, cibleIdx: a.idx, kind: 'erreur', score: Math.min(1, 0.5 + b.optique.redSalience * 0.5) });
      }
    }
  }

  // 2. Groupes Gestalt : un texte saillant (gras/titre/en-tête de boîte) qui coiffe une colonne ou un bloc d'options cliquables.
  // Loi Gestalt de la Région Commune (Palmer, 1992) : on traite les en-têtes les plus SPÉCIFIQUES d'abord
  // (dans la plus petite enceinte visuelle, puis de bas en haut) — un grand <h1> hors boîte ne peut JAMAIS
  // voler les options qui vivent à l'intérieur d'une enceinte visuelle fermée (`boiteParente`).
  const headersCandidats = atomes
    .filter((h) => {
      if (!h.texte || h.texte.length < 2 || h.texte.length > 56) return false;
      if (inCard.has(h.idx)) return false;
      if (h.isNativeInput || h.isNativeSelect || h.isNativeCheckRadio) return false;
      // Exclure prix, nombres nus, phrases se terminant par un point, et spans de mise en relief inline (ex. <b>mot</b> dans un titre)
      if (PRICE_OR_NUM_RE.test(h.texte.trim()) || /\.\s*$/.test(h.texte.trim())) return false;
      if (/^(?:B|STRONG|EM|MARK|I)$/.test(h.tag) && h.boiteParente < 0) return false;
      const topOfBox = h.boiteParente >= 0 && champ.boites[h.boiteParente]?.atomes[0] === h.idx;
      // Un vrai en-tête visuel se distingue du corps (16 px poids 400 par défaut dans Chromium) :
      // gras (≥ 600), ou grande taille (≥ 18 px), ou balise de titre, ou premier élément en tête de sa boîte.
      return h.optique.fontWeight >= 600 || h.optique.fontSize >= 18 || /^H[1-6]$|^LEGEND$|^DT$|^TH$|^SUMMARY$/.test(h.tag) || (topOfBox && !h.isClickable);
    })
    .sort((a, b) => {
      const aBox = a.boiteParente >= 0 ? rectArea(champ.boites[a.boiteParente].docRect) : Infinity;
      const bBox = b.boiteParente >= 0 ? rectArea(champ.boites[b.boiteParente].docRect) : Infinity;
      if (aBox !== bBox) return aBox - bBox; // plus petite enceinte visuelle d'abord
      // Dans la même enceinte (ou hors boîte), le titre est en HAUT (top → bottom), gras prioritaire
      if (a.boiteParente === b.boiteParente) return (a.docRect[1] - b.docRect[1]) || (b.optique.fontWeight - a.optique.fontWeight);
      return b.docRect[1] - a.docRect[1];
    });

  const usedMembers = new Set<number>();
  for (const h of headersCandidats) {
    // Chercher les atomes interactifs / options alignés directement en dessous de `h` (même boîte ou même colonne libre)
    const hr = h.docRect;
    const candidates: AtomeVisuel[] = [];
    for (const m of atomes) {
      if (m.idx === h.idx || m.zPlane !== h.zPlane || usedMembers.has(m.idx)) continue;
      const mr = m.docRect;
      const dy = mr[1] - (hr[1] + hr[3]);
      if (dy < -2 || dy > 340) continue;
      const sameBox = h.boiteParente >= 0 && m.boiteParente === h.boiteParente;
      // Frontière de Région Commune : un en-tête hors d'une boîte fermée ne traverse pas sa bordure !
      if (!sameBox && m.boiteParente >= 0) continue;
      if (h.boiteParente >= 0 && !sameBox) continue;
      const sameCol = Math.abs(mr[0] - hr[0]) <= 28 || (mr[0] >= hr[0] - 12 && mr[0] <= hr[0] + Math.max(hr[2], 180));
      if (!sameBox && !sameCol) continue;
      // Un membre d'un groupe d'options ou formulaire est un contrôle OU un texte court cliquable/sélectionnable (même un <div> nu!)
      // Un bouton plein de soumission/navigation (« Étape suivante », « Calculer », « Valider ») n'est pas une option du groupe.
      if (
        m.isNativeButton &&
        m.optique.isSolidFill &&
        !m.isNativeCheckRadio &&
        /(?:suivant|continuer|calculer|valider|envoyer|commencer|appliquer|next|continue|submit|calculate|apply|payer|commander)/i.test(m.texte)
      ) continue;
      const isOptionLike =
        m.isNativeCheckRadio ||
        m.isNativeInput ||
        m.isNativeSelect ||
        m.isClickable ||
        m.cursorPointer ||
        m.hasListener ||
        m.roleAttr === 'option' ||
        m.roleAttr === 'checkbox' ||
        m.roleAttr === 'radio' ||
        m.roleAttr === 'tab';
      if (isOptionLike) candidates.push(m);
    }

    if (candidates.length < 2) continue;
    // Trier verticalement et couper dès qu'un grand écart (> 44 px) ou un autre en-tête de même niveau apparaît
    candidates.sort((a, b) => (a.docRect[1] - b.docRect[1]) || (a.docRect[0] - b.docRect[0]));
    const membres: number[] = [];
    let prevBottom = hr[1] + hr[3];
    for (const c of candidates) {
      const gap = c.docRect[1] - prevBottom;
      if (membres.length > 0 && gap > 48) break;
      // Ne pas avaler un autre en-tête de même taille/graisse
      if (membres.length >= 2 && c.optique.fontSize >= h.optique.fontSize && c.optique.fontWeight >= h.optique.fontWeight && !c.isNativeCheckRadio && !c.isNativeInput) break;
      membres.push(c.idx);
      prevBottom = Math.max(prevBottom, c.docRect[1] + c.docRect[3]);
    }
    if (membres.length < 2) continue;

    // Enrichir le graphe avec des arêtes VISUAL_HEAD (h → chaque membre)
    for (const mi of membres) {
      usedMembers.add(mi);
      const b = atomes[mi];
      aretes.push({
        src: h.idx,
        dst: mi,
        type: TypeArete.VISUAL_HEAD,
        dx: clamp((cxOf(b.docRect) - cxOf(hr)) / Math.max(1, champ.vw), -1, 1),
        dy: clamp((cyOf(b.docRect) - cyOf(hr)) / Math.max(1, champ.vh), -1, 1),
      });
    }

    // Classer le genre du groupe purement par composition structurelle et contexte spatial
    const nbInputs = membres.filter((i) => atomes[i].isNativeInput || atomes[i].isNativeSelect || atomes[i].isEditable).length;
    const nbChecks = membres.filter((i) => atomes[i].isNativeCheckRadio || atomes[i].roleAttr === 'option' || atomes[i].roleAttr === 'checkbox' || atomes[i].roleAttr === 'radio').length;
    const nbLinks = membres.filter((i) => atomes[i].isNativeLink).length;
    const nbInteractiveNonLink = membres.filter((i) => !atomes[i].isNativeLink && (atomes[i].isNativeCheckRadio || atomes[i].isNativeButton || atomes[i].cursorPointer || atomes[i].hasListener || atomes[i].isClickable || atomes[i].roleAttr === 'option' || atomes[i].roleAttr === 'checkbox' || atomes[i].roleAttr === 'radio')).length;
    const nbAnchorLinks = membres.filter((i) => atomes[i].isNativeLink && (atomes[i].href.startsWith('#') || /#[^/?]+$/.test(atomes[i].href))).length;
    const regRole = regionRoleByAtom.get(h.idx);
    const isConsentBanner = h.zPlane >= 1 && (COOKIE_CONSENT_RE.test(h.texte) || membres.some((i) => COOKIE_CONSENT_RE.test(atomes[i].texte)));
    const isChromeNav = regRole === 'TOP_BAR' || regRole === 'BOTTOM_BAR' || nbAnchorLinks >= membres.length * 0.5;
    const isTableCol = h.tag === 'TH' || h.tag === 'TD';
    const genre: GroupeGestalt['genre'] =
      isConsentBanner ? 'section'
        : isChromeNav ? 'navigation'
          : nbInputs >= 2 ? 'formulaire'
            : nbChecks >= 2 || (!isTableCol && nbInteractiveNonLink >= 2 && nbInteractiveNonLink >= membres.length * 0.6 && nbLinks < membres.length * 0.45 && membres.every((i) => atomes[i].texte.length <= 42)) ? 'filtres'
              : nbLinks >= membres.length * 0.5 ? 'navigation'
                : 'section';

    groupes.push({
      headerIdx: h.idx,
      titre: h.texte.slice(0, 64),
      membres,
      rect: unionRects([hr, ...membres.map((i) => atomes[i].docRect)]),
      zPlane: h.zPlane,
      genre,
    });
  }

  return { groupes, liaisons };
}

/**
 * Point d'entrée principal de la Couche 1B : transforme un `ChampPhysique` en
 * `GrapheGestalt` complet (arêtes spatiales 2D, régions XY-Cut, groupes Gestalt,
 * liaisons label/erreur et cartes visuelles).
 */
export function construireGrapheGestalt(champ: ChampPhysique): GrapheGestalt {
  const t0 = Date.now();
  const regions = segmenterRegions2D(champ);
  const { cartes, repeatCount } = detecterCartesVisuelles(champ, regions);
  const aretes = construireAretes(champ, cartes);
  const { groupes, liaisons } = detecterGroupesEtLiaisons(champ, aretes, cartes, regions);
  // Garantir que CHAQUE paire label/erreur ↔ contrôle détectée possède bien une arête dans le graphe spatial
  // (évite les arêtes manquantes pour `LABELS_CONTROL` et `ERROR_OF_CONTROL` lorsqu'un badge voisin vole `bestN/bestS`).
  if (liaisons.length > 0) {
    const existingPairs = new Set<string>();
    for (const ar of aretes) existingPairs.add(`${ar.src}:${ar.dst}`);
    const invW = 1 / Math.max(1, champ.vw);
    const invH = 1 / Math.max(1, champ.vh);
    for (const l of liaisons) {
      const pk = `${l.sourceIdx}:${l.cibleIdx}`;
      if (existingPairs.has(pk)) continue;
      const sa = champ.atomes[l.sourceIdx];
      const da = champ.atomes[l.cibleIdx];
      if (!sa || !da) continue;
      existingPairs.add(pk);
      const dxPx = cxOf(da.docRect) - cxOf(sa.docRect);
      const dyPx = cyOf(da.docRect) - cyOf(sa.docRect);
      const t = Math.abs(dyPx) >= Math.abs(dxPx)
        ? (dyPx >= 0 ? TypeArete.SOUTH : TypeArete.NORTH)
        : (dxPx >= 0 ? TypeArete.EAST : TypeArete.WEST);
      aretes.push({ src: l.sourceIdx, dst: l.cibleIdx, type: t, dx: clamp(dxPx * invW, -2, 2), dy: clamp(dyPx * invH, -2, 2) });
    }
  }
  // Dédupliquer strictement les paires orientées (src, dst) en conservant le type d'arête le plus informatif
  // (Bug #3 : élimine les doublons HEADS_GROUP / LABELS_CONTROL / SAME_COL sur une même paire (s, d)).
  const edgePriority = (t: TypeArete): number => {
    switch (t) {
      case TypeArete.VISUAL_HEAD: return 10;
      case TypeArete.MEDIA_OF_ENTITY: return 9;
      case TypeArete.IN_PROSE_BLOCK: return 8;
      case TypeArete.Z_COVERS: return 7;
      case TypeArete.REPEATS: return 6;
      case TypeArete.SAME_BOX: return 5;
      case TypeArete.NORTH:
      case TypeArete.SOUTH:
      case TypeArete.WEST:
      case TypeArete.EAST: return 4;
      case TypeArete.SAME_ROW:
      case TypeArete.SAME_COL: return 2;
      default: return 1;
    }
  };
  const dedupedAretes: AreteSpatiale[] = [];
  const pairToIdx = new Map<string, number>();
  for (const ar of aretes) {
    if (ar.src === ar.dst) continue;
    const pk = `${ar.src}:${ar.dst}`;
    const prevIdx = pairToIdx.get(pk);
    if (prevIdx === undefined) {
      pairToIdx.set(pk, dedupedAretes.length);
      dedupedAretes.push(ar);
    } else if (edgePriority(ar.type) > edgePriority(dedupedAretes[prevIdx].type)) {
      dedupedAretes[prevIdx] = ar;
    }
  }
  return {
    champ,
    aretes: dedupedAretes,
    regions,
    groupes,
    liaisons,
    cartes,
    repeatCount,
    dureeMs: Date.now() - t0,
  };
}

// ── Extraction des Tenseurs 80-dim (48 physique + 32 mini-embedding texte) / 12-dim ───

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

const SW_WORD_SPLIT_RE = /[^a-z0-9\u0370-\u03ff\u0400-\u04ff\u0590-\u05ff\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u1100-\u11ff\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af€$£¥₹%°★☆×✕]+/;
const SW_CJK_RE = /[\u0e00-\u0e7f\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/;
const SW_RANGE_RE = /\d[\d.,]*\s*[-–—]\s*\d/;
const SW_BIG_NUM_RE = /(?:\d{1,3}(?:[\s.,\u00a0\u202f]\d{3})+|\d{4,})/;
const SW_DEC_RE = /\d+[.,]\d+|\d+\s*\/\s*\d+/;
const SW_CUR_RE = /[€$£¥₹%]/;
const SW_STAR_RE = /[★☆⭐]/;
const SW_PAREN_CNT_RE = /\(\s*\d[\d\s.,]*\s*\)/;
const SW_DIGITS_ONLY_RE = /^\d+$/;

function fnvSubwordBucket(s: string, seed: number): number {
  let h = seed >>> 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    h = Math.imul(h ^ cp, 0x01000193) >>> 0;
  }
  return (h % (SUBWORD_VOCAB_SIZE - 1)) + 1;
}

/**
 * Extracteur de jetons subword multilingues déterministe (100 % bit-identique TS ↔ Python).
 * Produit jusqu'à `SUBWORD_SLOTS = 12` identifiants uint16 uniques dans `[1..4095]` (`0 = PAD`) :
 *   1. Formes numériques/structurelles universelles (`#RNG#`, `#BIG#`, `#DEC#`, `#CUR#`, `#STR#`, `#CNT#`, `#COL#`, `#QST#`)
 *   2. Mots normalisés non-numériques (jusqu'à 5)
 *   3. Sous-mots de caractères (2/1-grammes CJK/Hangul/Kana/Thaï ; 4/3-grammes avec frontières `<mot>` pour scripts alphabétiques)
 */
export function extraireTokensSubword(texte: string, out: Uint16Array, offset: number): number {
  for (let k = 0; k < SUBWORD_SLOTS; k++) out[offset + k] = 0;
  if (!texte) return 0;
  const norm = texte
    .slice(0, 96)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return 0;

  let count = 0;
  const push = (bucket: number): void => {
    if (count >= SUBWORD_SLOTS || bucket <= 0) return;
    for (let k = 0; k < count; k++) if (out[offset + k] === bucket) return;
    out[offset + count++] = bucket;
  };

  // 1. Marqueurs de forme structurels (max 3 pour réserver ≥ 9 slots aux mots/subwords)
  let shapes = 0;
  const pushShape = (tag: string): void => {
    if (shapes >= 3) return;
    push(fnvSubwordBucket(tag, 0x811c9dc5));
    shapes++;
  };
  if (SW_RANGE_RE.test(norm)) pushShape('#RNG#');
  if (SW_BIG_NUM_RE.test(norm)) pushShape('#BIG#');
  if (SW_DEC_RE.test(norm)) pushShape('#DEC#');
  if (SW_CUR_RE.test(norm)) pushShape('#CUR#');
  if (SW_STAR_RE.test(norm)) pushShape('#STR#');
  if (SW_PAREN_CNT_RE.test(norm)) pushShape('#CNT#');
  if (norm.endsWith(':')) pushShape('#COL#');
  if (norm.endsWith('?')) pushShape('#QST#');

  // 2. Mots complets non-numériques (prioritaires pour les mots-clés UI de toutes langues)
  const rawWords = norm.split(SW_WORD_SPLIT_RE).filter((w) => w.length > 0);
  const lexWords: string[] = [];
  for (const w of rawWords) {
    if (SW_DIGITS_ONLY_RE.test(w)) continue;
    lexWords.push(w);
    if (lexWords.length <= 5) push(fnvSubwordBucket(w, 0x9e3779b1));
  }
  if (lexWords.length === 0 && rawWords.length > 0) {
    // Atome purement numérique (ex. numéro de page "2" ou année "2027")
    const d0 = rawWords[0];
    push(fnvSubwordBucket(d0.length >= 4 ? '#D4#' : `#D${d0.length}#`, 0x811c9dc5));
  }

  // 3. Sous-mots multilingues (remplit jusqu'à SUBWORD_SLOTS = 12)
  for (let wi = 0; wi < lexWords.length && wi < 6 && count < SUBWORD_SLOTS; wi++) {
    const w = lexWords[wi];
    const chars = Array.from(w);
    if (SW_CJK_RE.test(w)) {
      for (let i = 0; i + 1 < chars.length && count < SUBWORD_SLOTS; i++) {
        push(fnvSubwordBucket(chars[i] + chars[i + 1], 0x811c9dc5));
      }
      for (let i = 0; i < chars.length && count < SUBWORD_SLOTS; i++) {
        push(fnvSubwordBucket(chars[i], 0x811c9dc5));
      }
    } else if (chars.length >= 3) {
      const wrapped = ['<', ...chars, '>'];
      for (let i = 0; i + 4 <= wrapped.length && count < SUBWORD_SLOTS; i++) {
        push(fnvSubwordBucket(wrapped[i] + wrapped[i + 1] + wrapped[i + 2] + wrapped[i + 3], 0x811c9dc5));
      }
      for (let i = 0; i + 3 <= wrapped.length && count < SUBWORD_SLOTS; i++) {
        push(fnvSubwordBucket(wrapped[i] + wrapped[i + 1] + wrapped[i + 2], 0x811c9dc5));
      }
    }
  }

  return count;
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
  const nodeTokens = new Uint16Array(N * SUBWORD_SLOTS);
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
      extraireTokensSubword(embedSrc, nodeTokens, i * SUBWORD_SLOTS);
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

  return { numNodes: N, numEdges: E, nodeFeatures, nodeTokens, edgeSrc, edgeDst, edgeFeatures };
}

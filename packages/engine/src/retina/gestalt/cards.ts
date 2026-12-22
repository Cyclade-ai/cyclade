import {
  type AtomeVisuel,
  type BoiteVisuelle,
  type ChampPhysique,
  type Rect,
} from "../physics-types";
import { intersectionArea, rectArea, rectContains } from "../physics/css-optics";
import type { CarteVisuelle, Region2D, RoleRegion2D } from "../gestalt-types";

export const cxOf = (r: Rect): number => r[0] + r[2] * 0.5;
export const cyOf = (r: Rect): number => r[1] + r[3] * 0.5;
export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export function xOverlap(a: Rect, b: Rect): number {
  return Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
}

export function yOverlap(a: Rect, b: Rect): number {
  return Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
}

export function unionRects(rects: Rect[]): Rect {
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

export function detecterCartesVisuelles(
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


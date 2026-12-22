import { prepareSpatialReuse, VERTICAL_REACH } from "../spatial-reuse";
import type { AtomeVisuel, ChampPhysique, Rect } from "../physics-types";
import { rectArea, rectContains } from "../physics/css-optics";
import {
  TypeArete,
  type AreteSpatiale,
  type CarteVisuelle,
  type GrapheGestalt,
  type GroupeGestalt,
  type LiaisonVisuelle,
  type Region2D,
  type RoleRegion2D,
} from "../gestalt-types";
import { clamp, cxOf, cyOf, detecterCartesVisuelles, unionRects, xOverlap, yOverlap } from "./cards";

function construireAretes(
  champ: ChampPhysique, cartes: CarteVisuelle[], spatial: ReturnType<typeof prepareSpatialReuse>,
): AreteSpatiale[] {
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
      const start = aretes.length;
      if (spatial?.restore(i, addEdge)) {
        spatial.save(i, aretes, start);
        continue;
      }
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
        if (ddy < -2 && (xo > 0 || leftAligned) && absDy <= VERTICAL_REACH) {
          const score = absDy + absDx * 0.35;
          if (score < distN) { distN = score; bestN = j; }
        } else if (ddy > 2 && (xo > 0 || leftAligned) && absDy <= VERTICAL_REACH) {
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
      spatial?.save(i, aretes, start);
    }
  }

  // 2. Arêtes SAME_BOX : frères dans la même enceinte visuelle serrée (borné pour éviter O(k^2))
  // Jusqu'à 24 atomes : hub + chaîne adjacente ; de 25 à 48 atomes : hub-seul (tête <-> membre, O(k) strict)
  for (const b of champ.boites) {
    if (b.isScrim || b.atomes.length < 2 || b.atomes.length > 48) continue;
    const members = b.atomes;
    const head = members[0];
    const includeChain = members.length <= 24;
    for (let k = 1; k < members.length; k++) {
      addEdge(head, members[k], TypeArete.SAME_BOX);
      addEdge(members[k], head, TypeArete.SAME_BOX);
      if (includeChain && k > 1) {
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
export function construireGrapheGestalt(champ: ChampPhysique, previous?: GrapheGestalt | null): GrapheGestalt {
  const t0 = Date.now();
  const regions = segmenterRegions2D(champ);
  const { cartes, repeatCount } = detecterCartesVisuelles(champ, regions);
  const spatial = prepareSpatialReuse(champ.atomes, previous);
  const aretes = construireAretes(champ, cartes, spatial);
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
  const graph: GrapheGestalt = {
    champ,
    aretes: dedupedAretes,
    regions,
    groupes,
    liaisons,
    cartes,
    repeatCount,
    dureeMs: Date.now() - t0,
  };
  spatial?.finish(graph);
  return graph;
}

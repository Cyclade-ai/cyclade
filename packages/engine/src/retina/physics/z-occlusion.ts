import { paintClipVpRects } from "../control-identity";
import type { AtomeVisuel, BoiteVisuelle, PerceptualSecurityStats, Rect } from "../physics-types";
import { intersectionArea, rectArea, rectContains } from "./css-optics";

function effectiveAtomVpRect(a: AtomeVisuel): Rect {
  const clipped = paintClipVpRects.get(a);
  return clipped ? [clipped[0], clipped[1], clipped[2], clipped[3]] : a.vpRect;
}

function effectiveBoxVpRect(b: BoiteVisuelle): Rect {
  return b.paintClipVpRect ?? b.vpRect;
}

/**
 * Sépare la page en plans Z discrets :
 *  - Plan 0 : le document principal (et barres d'en-tête/pied qui ne bloquent pas)
 *  - Plan 1 : calques posés DEVANT la page (modale, bandeau cookies, tiroir filtres, dialog)
 *  - Plan 2 : popovers / menus déroulants / autocomplétions posés AU-DESSUS d'un Plan 1 ou flottants compacts à très haut paintOrder
 */
export function decomposerPlansZ(atomes: AtomeVisuel[], boites: BoiteVisuelle[], scrim: BoiteVisuelle | null, vw: number, vh: number): void {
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
    const hasDialogMember = members.some((m) => m.tag === 'DIALOG' || m.roleAttr === 'dialog' || m.roleAttr === 'alertdialog');
    const hasCookieBarProse = members.some(
      (m) =>
        m.texte &&
        /\b(?:cookies?|consent|consentement|datenschutz|privacidad|gdpr|rgpd|accept\s+all|tout\s+accepter|alle\s+akzeptieren)\b/i.test(
          m.texte,
        ),
    );
    const isThinTopHeader =
      !allInIframe &&
      !aboveActiveScrim &&
      !hasDialogMember &&
      !hasCookieBarProse &&
      y1 <= 72 &&
      y2 <= 164 &&
      h <= 148 &&
      w >= vw * 0.55;
    const isTinyCornerBadge = fracVp < 0.015 && members.length <= 2 && !aboveActiveScrim;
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
      const bVis = effectiveBoxVpRect(b);
      if (rectArea(bVis) >= 1600) {
        let coveredBehind = 0;
        for (const a of atomes) {
          if (a.scrollClippedOut || a.paintOrder >= b.paintOrder || a.fixedRootId > 0) continue;
          const aVis = effectiveAtomVpRect(a);
          const aArea = rectArea(aVis);
          if (aArea <= 0) continue;
          if (intersectionArea(bVis, aVis) >= Math.min(120, aArea * 0.5)) {
            coveredBehind++;
            if (coveredBehind >= 2) { overlapsBehindFlow = true; break; }
          }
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
export function calculerOcclusion2D(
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
    if (b.zPlane >= 1 && (b.bg[3] >= 0.6 || b.bgDelta >= 0.04 || b.hasBorder || b.hasShadow) && rectArea(effectiveBoxVpRect(b)) >= 1600) {
      occluders.push(b);
    }
  }

  // Candidats occulteurs opaques intra-plan (Plan 0 : carte/div/image opaque peinte AU-DESSUS d'un nœud texte caché dessous).
  // Utilise la boîte réellement peinte (`paintClipVpRect`) afin qu'une slide de carrousel rognée (`overflow: auto|hidden`)
  // n'occulte JAMAIS hors de son conteneur, tout en préservant l'occlusion réelle dans sa zone peinte (zéro skip `!a.isClipped`).
  const samePlaneOpaqueCovers: Array<{ atom: AtomeVisuel; visRect: Rect }> = [];
  for (const a of atomes) {
    if (a.zPlane !== 0 || a.scrollClippedOut) continue;
    const isSolidImgCover =
      a.tag === 'IMG' &&
      a.optique.opacity >= 0.85 &&
      a.roleAttr !== 'presentation' &&
      a.roleAttr !== 'none' &&
      !pointerNoneAtomIdx?.has(a.idx) &&
      !(a.imgSrc && /\.svg(?:[?#]|$)/i.test(a.imgSrc));
    const isOpaquePaint = a.optique.ownBgAlpha * a.optique.opacity >= 0.85 || isSolidImgCover;
    if (!isOpaquePaint) continue;
    const visRect = effectiveAtomVpRect(a);
    if (rectArea(visRect) >= 600) {
      samePlaneOpaqueCovers.push({ atom: a, visRect });
    }
  }

  if (occluders.length === 0 && samePlaneOpaqueCovers.length === 0) return;

  const occluderHitBox = new Set<number>();
  const occluderHitKeys = new Set<string>();
  const occluderFixedRoots = new Set<number>();
  for (const a of atomes) {
    if (a.scrollClippedOut) continue;
    const aVis = effectiveAtomVpRect(a);
    const aArea = rectArea(aVis);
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
      const inter = intersectionArea(aVis, effectiveBoxVpRect(occ));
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
    // recouvre ≥ 85 % de la boîte peinte de `a` avec un texte différent, `a` est physiquement caché derrière !
    if (!a.occluded && a.zPlane === 0 && samePlaneOpaqueCovers.length > 0) {
      const targetIsInteractive = Boolean(
        a.isNativeButton || a.isNativeLink || a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio || a.isClickable,
      );
      for (const { atom: top, visRect: topVis } of samePlaneOpaqueCovers) {
        if (top.idx === a.idx || top.backendId === a.backendId) continue;
        if (top.paintOrder <= a.paintOrder) continue;
        if ((top.frameSessionId ?? '') !== (a.frameSessionId ?? '')) continue;
        // A click-through `pointer-events: none` or `role="status"`/`"log"` toast must never occlude interactive controls beneath it
        // (while non-interactive hidden text remains protected by same-plane occlusion + Layer 1B RGB Anti-IPI).
        if (targetIsInteractive && (pointerNoneAtomIdx?.has(top.idx) || top.roleAttr === 'status' || top.roleAttr === 'log')) continue;
        const inter = intersectionArea(aVis, topVis);
        if (inter <= 0) continue;
        const ratio = inter / aArea;
        if (ratio >= 0.85) {
          // Ne jamais marquer un parent interactif comme occlus par son propre enfant portant le même texte,
          // ni un lien/bouton (`<a href>`) comme occlus par sa propre `<img>` enfant (même `href`) :
          // la Parité Perceptuelle Couche 1B vérifie ensuite sur les pixels RGB réels que le texte superposé est lisible !
          if (a.texte && top.texte && (top.texte === a.texte || a.texte.includes(top.texte))) continue;
          if (
            top.tag === 'IMG' &&
            (a.isNativeLink || a.isNativeButton) &&
            (a.optique.opacity >= 0.85 ||
              (a.href && top.href === a.href) ||
              (a.boiteParente >= 0 && top.boiteParente === a.boiteParente))
          ) {
            continue;
          }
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
    if (a.occluded || a.opticallyInvisible || a.scrollClippedOut) occludedBids.add(a.backendId);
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
export function detecterPilulesFiltresActives(atomes: AtomeVisuel[]): void {
  const candidates = atomes.filter((a) => {
    if (a.occluded || a.opticallyInvisible || a.zPlane !== 0) return false;
    if (a.disabled || a.isDropdown || a.isSubmitButton || a.isNativeLink) return false;
    if (!(a.tag === 'BUTTON' || a.roleAttr === 'button')) return false;
    const [, y, w, h] = a.docRect;
    if (y < 64 || w < 28 || w > 340 || h < 20 || h > 54) return false;
    const txt = a.texte.trim();
    if (txt.length < 2 || txt.length > 48) return false;
    // A destructive or file action can be the only colored button on a
    // toolbar. Keep any explicit state, but don't infer a filter from color.
    if (NON_FILTER_PILL_CTA_RE.test(txt) || /^(?:delete|duplicate|unzip)[?!.。]*$/i.test(txt)) return false;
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


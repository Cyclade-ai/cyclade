import type { CycladeNode, CycladeWorld } from '../brain/world';
import { evaluateEffectiveCommitGuard } from '../commit-gate';
import { cellLinkRuns } from '../retina/rendered-text';
import { sensitiveSubmissions, separateCards } from '../retina/control-identity';
import { inOverlay, tableScope } from './visibleTables';
import {
  cleanInline,
  commitMarker,
  coversRenderedLabelText,
  isFormControl,
  isPureIconNode,
  normCmp,
  renderedLabelMaxLen,
  type SplicedProse,
} from './control-format';

export interface GeometricFusionResult {
  absorbed: Set<number>;
  /** Texte de prose enrichi avec les liens `[@id texte]` épissés inline. */
  splicedProseText: Map<number, SplicedProse>;
}

export function rectEncloses(
  outer: readonly [number, number, number, number],
  inner: readonly [number, number, number, number],
  tol = 4,
): boolean {
  return (
    inner[0] >= outer[0] - tol &&
    inner[1] >= outer[1] - tol &&
    inner[0] + inner[2] <= outer[0] + outer[2] + tol &&
    inner[1] + inner[3] <= outer[1] + outer[3] + tol
  );
}

export function areaOf(r: readonly [number, number, number, number]): number {
  return Math.max(0, r[2]) * Math.max(0, r[3]);
}

export function isCompactCardBox(world: CycladeWorld, box: number): boolean {
  const bounds = world.retina.champ.boites[box]?.vpRect;
  return !!bounds && bounds[2] <= world.viewport.width * 0.72 && bounds[3] <= world.viewport.height * 0.85;
}

export function isDomTableNode(nd: CycladeNode): boolean {
  const tag = nd.atom.tag;
  const ra = (nd.atom.roleAttr || '').toLowerCase();
  return (
    tag === 'TH' ||
    tag === 'TD' ||
    ra === 'columnheader' ||
    ra === 'rowheader' ||
    ra === 'cell' ||
    ra === 'gridcell'
  );
}

export function isExplicitTableNode(nd: CycladeNode): boolean {
  return (
    isDomTableNode(nd) ||
    nd.role40 === 'TABLE_HEADER' ||
    nd.role40 === 'TABLE_CELL'
  );
}

// A layout wrapper can repeat the text of an entire nested table. Its box
// enclosing a header does not make the header redundant. Compare cell IDs
// only inside their own document, including when a frame is hosted out of process.
export function sameFusionScope(a: CycladeNode['atom'], b: CycladeNode['atom']): boolean {
  if (a.zPlane !== b.zPlane) return false;
  const left = a.tableCell;
  const right = b.tableCell;
  if (!left || !right) return !left && !right;
  return (
    left.cell === right.cell &&
    left.table === right.table &&
    a.frameId === b.frameId &&
    a.frameSessionId === b.frameSessionId &&
    a.frameOwnerBackendId === b.frameOwnerBackendId
  );
}

/**
 * Conserve une association locale et univoque produit ↔ prix avant que les régions ou
 * l'alignement des prix ne séparent les fiches d'une grille.
 */
export function productPairs(ids: number[], world: CycladeWorld): Map<number, number> | undefined {
  if (!ids.some((i) => world.nodes[i].role40 === 'PRICE_VALUE')) return;
  const prices: CycladeNode[] = [];
  const titles: CycladeNode[] = [];
  for (const id of ids) {
    const n = world.nodes[id];
    if (n.role40 !== 'CARD_LINK' && n.role40 !== 'PRICE_VALUE') continue;
    const a = n.atom;
    if (
      a.tableCell ||
      a.preBlockId ||
      isExplicitTableNode(n) ||
      !a.inViewport ||
      inOverlay(n) ||
      a.fixedOrSticky ||
      a.isEditable ||
      a.isNativeButton ||
      a.isClipped
    ) {
      continue;
    }
    if (n.role40 === 'CARD_LINK') {
      if (n.interactive && a.href && a.isNativeLink && !a.isImgLinkOnly && n.roleConf >= 0.7) titles.push(n);
    } else if (
      !n.interactive &&
      !a.optique.strikethrough &&
      /\d/.test(a.texte) &&
      /\p{Sc}|\b(?:USD|CAD|EUR|GBP|CHF|AUD|JPY|INR)\b/iu.test(a.texte)
    ) {
      prices.push(n);
    }
  }
  if (!prices.length || !titles.length) return;
  const cards = new Map<number, number>();
  for (const c of world.retina.graphe.cartes) {
    if (c.prixIdx >= 0 && c.titreIdx >= 0) cards.set(c.prixIdx, c.titreIdx);
  }

  const proposals = new Map<number, CycladeNode[]>();
  for (const p of prices) {
    const [px, py, pw, ph] = p.atom.docRect;
    let owner: CycladeNode | undefined;
    for (const t of titles) {
      const [x, y, w, h] = t.atom.docRect;
      const gap = py - y - h;
      if (
        py < y ||
        gap < -Math.max(52, ph * 2) ||
        gap > 150 ||
        Math.min(x + w, px + pw) - Math.max(x, px) < Math.min(pw, w) * 0.75 ||
        tableScope(t) !== tableScope(p) ||
        separateCards(world.nodes, t.idx, p.idx)
      ) {
        continue;
      }
      if (owner) {
        owner = undefined;
        break;
      }
      owner = t;
    }
    if (!owner) continue;
    const list = proposals.get(owner.idx);
    if (list) list.push(p);
    else proposals.set(owner.idx, [p]);
  }

  const pairs = new Map<number, number>();
  for (const [id, matches] of proposals) {
    if (matches.length !== 1) continue;
    const t = world.nodes[id];
    const p = matches[0];
    const left = t.atom.boiteParente;
    const right = p.atom.boiteParente;
    if (left >= 0 && right >= 0 && left !== right && isCompactCardBox(world, left) && isCompactCardBox(world, right)) continue;
    const [x, y, w, h] = t.atom.docRect;
    const [px, py, pw, ph] = p.atom.docRect;
    if (cards.get(p.idx) !== id && p.parent2d !== id) {
      const inside = px >= x - 2 && px + pw <= x + w + 2 && py + ph <= y + h + 2;
      if (p.parent2d >= 0 || py - y - h > 48 || (!inside && p.roleConf < 0.8)) continue;
      const repeated = titles.some((s) => {
        if (s.atom.href === t.atom.href || tableScope(s) !== tableScope(t)) return false;
        const [sx, sy, sw] = s.atom.docRect;
        const other = proposals.get(s.idx);
        return (
          other?.length === 1 &&
          Math.abs(y - sy) <= 24 &&
          Math.abs(sw - w) <= 24 &&
          (sx + sw <= x || x + w <= sx) &&
          Math.abs(other[0].atom.docRect[1] - py) <= 48
        );
      });
      if (!repeated) continue;
    }
    pairs.set(id, p.idx);
    pairs.set(p.idx, id);
  }
  return pairs.size ? pairs : undefined;
}

/** Loi 1 (Absorption Enceinte Interactive 2D) & Loi 2 (Épissure Inline Prose ↔ Liens). */
export function apply2DEnclosureAndProseFusion(
  inViewIds: number[],
  world: CycladeWorld,
  pairs?: ReadonlyMap<number, number>,
  secrets?: ReadonlySet<string>,
): GeometricFusionResult {
  const absorbed = new Set<number>();
  const splicedProseText = new Map<number, SplicedProse>();

  const byAreaDesc = [...inViewIds].sort(
    (a, b) => areaOf(world.nodes[b].atom.docRect) - areaOf(world.nodes[a].atom.docRect),
  );

  const isSemanticActionEl = (a: CycladeNode['atom']): boolean => {
    const ra = (a.roleAttr || '').toLowerCase();
    return Boolean(
      a.isNativeLink ||
        a.isNativeButton ||
        a.tag === 'LABEL' ||
        a.tag === 'SUMMARY' ||
        ra === 'button' ||
        ra === 'link' ||
        ra === 'tab' ||
        ra === 'menuitem' ||
        ra === 'menuitemradio' ||
        ra === 'menuitemcheckbox' ||
        ra === 'treeitem' ||
        ra === 'option',
    );
  };

  // An icon link or icon button does something. It never decorates the text.
  const isOwnAction = (a: CycladeNode['atom']): boolean =>
    a.isNativeButton || a.isNativeLink || a.roleAttr === 'button' || a.roleAttr === 'link';

  // LOI 1-pre : Atomicité des contrôles interactifs & dissolution des conteneurs structurels.
  const isContainerRole = (ra: string): boolean =>
    /^(?:dialog|alertdialog|listbox|menu|menubar|combobox|radiogroup|group|region|navigation|main|search|list)$/i.test(ra);
  // A wrapper may only go away if other nodes show all of its text. Otherwise
  // "Do not pay online: keep the <a>receipt</a>" would lose its sentence.
  const hasTextOfItsOwn = (p: CycladeNode): boolean => {
    // The words of a child that is off screen or in a closed panel are not its own.
    if (!p.atom.ownWords) return false;
    let rest = normCmp(p.atom.texte);
    if (!/[\p{L}\p{N}]/u.test(rest)) return false;
    const within = world.nodes
      .filter((c) =>
        c.idx !== p.idx &&
        c.atom.zPlane === p.atom.zPlane &&
        areaOf(c.atom.docRect) <= areaOf(p.atom.docRect) * 1.02 &&
        rectEncloses(p.atom.docRect, c.atom.docRect, 6));
    // A box that repeats the cells of a table is not a sentence. Its other words are the rows out of view.
    if (!p.atom.tableCell && within.filter((c) => c.atom.tableCell && c.atom.texte && rest.includes(normCmp(c.atom.texte))).length >= 2) return false;
    const inner = within
      .map((c) => normCmp(c.atom.texte))
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    for (const text of inner) {
      const at = rest.indexOf(text);
      if (at >= 0) rest = rest.slice(0, at) + '\n' + rest.slice(at + text.length);
    }
    // "n.s. = " folds to single letters.
    return (rest.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 2;
  };
  const preservedWrapperLabelIds = new Set<number>();
  for (const pid of byAreaDesc) {
    if (absorbed.has(pid)) continue;
    const p = world.nodes[pid];
    const pa = p.atom;
    if (isFormControl(p)) continue;
    const pra = (pa.roleAttr || '').toLowerCase();
    const isWrapperTag =
      pa.tag === 'DIV' ||
      pa.tag === 'SECTION' ||
      pa.tag === 'ARTICLE' ||
      pa.tag === 'LI' ||
      pa.tag === 'FORM' ||
      pa.tag === 'UL' ||
      pa.tag === 'OL' ||
      pa.tag === 'NAV' ||
      pa.tag === 'MAIN' ||
      pa.tag === 'DIALOG' ||
      pa.tag === 'ASIDE' ||
      pa.tag === 'HEADER' ||
      pa.tag === 'FOOTER' ||
      // <sticky-header> or a <span> menu with one click listener for all its links.
      (p.interactive && (pa.tag.includes('-') || pa.tag === 'SPAN'));
    const isSemanticEl = isSemanticActionEl(pa);
    if (!isWrapperTag && !isContainerRole(pra) && !isSemanticEl) continue;
    const pRect = pa.docRect;
    const pArea = areaOf(pRect);
    const isProseListCandidate =
      (pa.tag === 'LI' || pra === 'listitem') &&
      !p.interactive &&
      !isSemanticEl &&
      !isContainerRole(pra) &&
      p.role40 !== 'NOISE';
    let formChildCount = 0;
    let realChildCount = 0;
    let nonLinkControlCount = 0;
    const enclosedFormIds: number[] = [];
    const enclosedLinkIds: number[] = [];
    for (const cid of inViewIds) {
      if (cid === pid || absorbed.has(cid)) continue;
      const c = world.nodes[cid];
      if (c.atom.zPlane !== pa.zPlane) continue;
      const cIsForm = isFormControl(c);
      const cIsSem = isSemanticActionEl(c.atom);
      if (!cIsForm && !cIsSem) continue;
      if (pa.isNativeLink && c.atom.tag === 'LABEL' && c.atom.forAttr && c.atom.ariaLabelOnly) continue;
      if (areaOf(c.atom.docRect) <= pArea * 1.02 && rectEncloses(pRect, c.atom.docRect, 6)) {
        if (cIsForm) {
          formChildCount++;
          enclosedFormIds.push(cid);
          nonLinkControlCount++;
        } else if (c.atom.isNativeLink && !c.atom.isNativeButton) {
          enclosedLinkIds.push(cid);
        } else {
          nonLinkControlCount++;
        }
        realChildCount++;
        if (
          (isSemanticEl && formChildCount >= 1 && pa.tag !== 'LABEL') ||
          (!isProseListCandidate && realChildCount >= 2) ||
          (isProseListCandidate && nonLinkControlCount >= 1 && realChildCount >= 2)
        ) {
          break;
        }
      }
    }
    const keepInlineProseListItem =
      isProseListCandidate &&
      formChildCount === 0 &&
      nonLinkControlCount === 0 &&
      enclosedLinkIds.length >= 2 &&
      (() => {
        const rawText = cleanInline(pa.texte, Math.max(4000, pa.texte.length), secrets)
          .replace(/\s+/g, ' ')
          .trim();
        if (rawText.length < 24) return false;
        let residual = rawText;
        for (const lid of enclosedLinkIds) {
          const rawLbl = world.labelOf(lid);
          const lt = cleanInline(rawLbl, Math.max(4000, rawLbl.length), secrets).replace(/\s+/g, ' ').trim();
          if (lt.length >= 2) {
            const idx = residual.indexOf(lt);
            if (idx >= 0) residual = residual.slice(0, idx) + ' ' + residual.slice(idx + lt.length);
          }
        }
        return residual.replace(/[\s•·|,.;:!?/\\-]+/g, '').length >= 12;
      })();
    if (isSemanticEl) {
      // Un nœud portant `role="button"` ou `<button>`/`<a>` qui englobe un `<input>`/`<select>` OU ≥ 2 contrôles
      // interactifs distincts (ex. DocSearch-Container 1280×800 `role="button"`) est un conteneur composite → dissoudre !
      // Exception Parité Perceptuelle : un `<label>` englobant géométriquement UN seul contrôle de formulaire (aucun
      // autre contrôle enfant) dont le libellé rendu (ex. `aria-label="Toggle Todo"` ou `"Unpaid"` vs `"Paid"`) ne
      // couvre PAS son texte visible par frontière de mots ne doit jamais être supprimé silencieusement.
      const labelHasUncoveredVisibleText =
        pa.tag === 'LABEL' &&
        formChildCount === 1 &&
        realChildCount === 1 &&
        (() => {
          const pNorm = normCmp(pa.texte);
          if (!pNorm) return false;
          const fid = enclosedFormIds[0];
          const fNode = world.nodes[fid];
          return !coversRenderedLabelText(world.labelOf(fid), renderedLabelMaxLen(fNode), pNorm);
        })();
      if (labelHasUncoveredVisibleText) {
        preservedWrapperLabelIds.add(pid);
      } else if (formChildCount >= 1 || realChildCount >= 2) {
        absorbed.add(pid);
      }
    } else if (
      !keepInlineProseListItem &&
      !hasTextOfItsOwn(p) &&
      ((p.role40 === 'NOISE' && realChildCount >= 1) ||
        (p.interactive && realChildCount >= 1) ||
        realChildCount >= 2 ||
        (isContainerRole(pra) && realChildCount >= 1))
    ) {
      absorbed.add(pid);
    } else if (p.interactive && !isContainerRole(pra) &&
               (realChildCount >= 2 || (realChildCount === 1 && !pa.cursorPointer && !pa.hasListener && !pa.isClickable))) {
      // A clickable card or sentence with several controls is not one action, and neither is "Home / Cart" with one link.
      // Kept as a control, it would swallow them. Keep only its words.
      p.interactive = false;
    }
  }

  for (const pid of byAreaDesc) {
    if (absorbed.has(pid)) continue;
    const p = world.nodes[pid];
    const pa = p.atom;
    const isCheckRadioParent = Boolean(
      pa.isNativeCheckRadio || p.role40 === 'RADIO_OPTION' || p.role40 === 'CHECKBOX_SWITCH',
    );
    if (!p.interactive || (isFormControl(p) && !isCheckRadioParent)) continue;
    const pra = (pa.roleAttr || '').toLowerCase();
    if (!isCheckRadioParent && !isSemanticActionEl(pa) && (p.role40 === 'NOISE' || isContainerRole(pra))) continue;
    const pRect = pa.docRect;
    const pArea = areaOf(pRect);
    const pNorm = normCmp(world.labelOf(pid));
    if (!pNorm) continue;

    for (const cid of inViewIds) {
      if (cid === pid || absorbed.has(cid)) continue;
      const c = world.nodes[cid];
      const ca = c.atom;
      if (!sameFusionScope(pa, ca)) continue;
      if (ca.preBlockId) continue;
      if (isFormControl(c)) continue;
      if (isCheckRadioParent) {
        if (isSemanticActionEl(ca) || ca.isNativeLink || ca.isNativeButton || c.role40 === 'ICON_BUTTON') continue;
        const cRect = ca.docRect;
        if (areaOf(cRect) > pArea * 1.02 || !rectEncloses(pRect, cRect, 4)) continue;
        const cNorm = normCmp(ca.texte);
        if (cNorm.length === 0 || pNorm.includes(cNorm)) absorbed.add(cid);
        continue;
      }
      if (!isSemanticActionEl(pa) && isSemanticActionEl(ca)) continue;
      if (!pa.isNativeButton && !pa.isNativeLink && (ca.isNativeButton || ca.isNativeLink)) continue;
      if (!pa.isNativeButton && !pa.isNativeLink && !pa.cursorPointer && c.interactive && ca.cursorPointer) continue;
      if (ca.isNativeLink && pa.isNativeLink && ca.href && pa.href && ca.href !== pa.href) continue;
      if (ca.isNativeButton && pa.isNativeLink) continue;

      const cRect = ca.docRect;
      const cArea = areaOf(cRect);
      if (cArea > pArea * 1.02) continue;
      if (!rectEncloses(pRect, cRect, 5)) continue;

      const cNorm = normCmp(c.atom.texte);
      const isDecorIcon = isPureIconNode(c) && cArea <= pArea * 0.6;
      const textCovered =
        cNorm.length > 0 &&
        (preservedWrapperLabelIds.has(pid)
          ? coversRenderedLabelText(world.labelOf(pid), renderedLabelMaxLen(p), cNorm)
          : pNorm.includes(cNorm));
      const emptyChild = cNorm.length === 0;
      const isUncoveredTime = ca.tag === 'TIME' && cNorm.length >= 2 && !textCovered;
      const isUncoveredRichMediaAlt =
        (ca.tag === 'IMG' || ca.tag === 'VIDEO') &&
        cRect[2] >= 64 &&
        cRect[3] >= 64 &&
        cNorm.length >= 4 &&
        !textCovered &&
        !/^(?:logo|icon|avatar|banner|image|photo|thumbnail|spacer|bullet)$/i.test(ca.texte.trim());
      const isUncoveredOverlayBadge =
        !c.interactive &&
        !textCovered &&
        cNorm.length >= 2 &&
        ca.texte.trim().length <= 28 &&
        (c.role40 === 'PRICE_VALUE' ||
          c.role40 === 'RATING_BADGE' ||
          c.role40 === 'METRIC_VALUE' ||
          /\p{Sc}|\b(?:free|gratuit|sold\s+out|out\s+of\s+stock)\b|^\s*[-−]\d{1,2}\s*%/iu.test(ca.texte));
      if (isUncoveredTime || isUncoveredRichMediaAlt || isUncoveredOverlayBadge || (pairs?.get(cid) === pid && !textCovered)) {
        continue;
      }
      // Un `<label>` préservé uniquement parce qu'il englobe un contrôle de formulaire au libellé distinct
      // ne doit jamais absorber un nœud de prose indépendant dont le texte n'est pas couvert par le label.
      if (preservedWrapperLabelIds.has(pid) && !isDecorIcon && !textCovered && !emptyChild) continue;
      // A link laid over a card is named after one of its texts: the others stay readable.
      if (isDecorIcon || textCovered || emptyChild || (!c.interactive && !pa.externalLabelBids?.length)) {
        absorbed.add(cid);
      }
    }
  }

  // LOI 1b : Absorption des icônes purement décoratives collées à côté d'un lien/item de menu
  for (const cid of inViewIds) {
    if (absorbed.has(cid)) continue;
    const c = world.nodes[cid];
    if (!isPureIconNode(c)) continue;
    const ca = c.atom;
    if (ca.isNativeButton || c.role40 === 'OBSTACLE_EXIT' || c.causal8 === 'DISMISS_OVERLAY') continue;
    const ownAction = isOwnAction(ca);
    if (ca.texte.trim().length >= 3) continue;
    const cr = ca.docRect;
    if (cr[2] > 28 || cr[3] > 28) continue;
    const ccy = cr[1] + cr[3] * 0.5;
    const adjacentToLabeledItem = inViewIds.some((oid) => {
      if (oid === cid || absorbed.has(oid)) return false;
      const o = world.nodes[oid];
      if (!o.interactive || isPureIconNode(o)) return false;
      // Next to a name that leads elsewhere, an icon is another action.
      if (ownAction && (!ca.href || ca.href !== o.atom.href)) return false;
      if (!sameFusionScope(ca, o.atom)) return false;
      if (world.labelOf(oid).length < 2) return false;
      const or = o.atom.docRect;
      const ocy = or[1] + or[3] * 0.5;
      if (Math.abs(ocy - ccy) > Math.max(14, or[3] * 0.6)) return false;
      const hGap = Math.max(cr[0] - (or[0] + or[2]), or[0] - (cr[0] + cr[2]));
      return hGap >= -6 && hGap <= 18;
    });
    if (adjacentToLabeledItem) absorbed.add(cid);
  }

  // LOI 1c : Déduplication d'enceinte non-interactive + fragments de prix redondants
  for (const pid of byAreaDesc) {
    if (absorbed.has(pid)) continue;
    const p = world.nodes[pid];
    const pa = p.atom;
    if (pa.preBlockId) continue;
    const pNorm = normCmp(p.interactive ? world.labelOf(pid) : pa.texte);
    if (!pNorm) continue;
    const pRect = pa.docRect;
    const pArea = areaOf(pRect);

    for (const cid of inViewIds) {
      if (cid === pid || absorbed.has(cid)) continue;
      const c = world.nodes[cid];
      if (pairs?.has(cid) || c.atom.preBlockId || !sameFusionScope(pa, c.atom)) continue;
      if (isFormControl(c)) continue;
      const cRect = c.atom.docRect;
      const cNorm = normCmp(c.atom.texte);
      const enclosed = areaOf(cRect) <= pArea * 1.05 && rectEncloses(pRect, cRect, 8);
      const inlineSpanOverlap =
        pa.isNativeLink &&
        !c.atom.isNativeButton &&
        !c.atom.isNativeLink &&
        pRect[3] <= 26 &&
        cRect[0] >= pRect[0] - 4 &&
        cRect[0] + cRect[2] <= pRect[0] + pRect[2] + 6 &&
        cRect[1] + cRect[3] >= pRect[1] - 4 &&
        cRect[1] <= pRect[1] + pRect[3] + 4 &&
        cNorm.length > 0 &&
        cNorm.length <= pNorm.length &&
        pNorm.includes(cNorm);

      if (!enclosed && !inlineSpanOverlap) continue;
      const isPriceFrag =
        p.interactive &&
        c.interactive &&
        cNorm.length > 0 &&
        (cNorm.length <= 6 || inlineSpanOverlap) &&
        cNorm.length <= pNorm.length &&
        pNorm.includes(cNorm) &&
        !c.atom.isNativeButton;
      if ((!p.interactive && !c.interactive && (cNorm.length === 0 || pNorm.includes(cNorm))) || isPriceFrag || inlineSpanOverlap) {
        absorbed.add(cid);
      }
    }
  }

  // LOI 1-post : Déduplication d'une image-lien `<a><img alt="Titre"></a>` adjacente ou chevauchante
  // avec le lien texte natif `<a href="...">Titre</a>` de la même carte (même `href` exact + même libellé).
  const linksByHref = new Map<string, number[]>();
  for (const id of inViewIds) {
    if (absorbed.has(id)) continue;
    const nd = world.nodes[id];
    const a = nd.atom;
    if (nd.interactive && a.tag === 'A' && a.isNativeLink && a.href && a.href.length < 300) {
      const list = linksByHref.get(a.href);
      if (list) list.push(id);
      else linksByHref.set(a.href, [id]);
    }
  }
  for (const imgId of inViewIds) {
    if (absorbed.has(imgId)) continue;
    const imgNode = world.nodes[imgId];
    const ia = imgNode.atom;
    // Skip 300-char Retina-truncated hrefs (distinct URLs may share a prefix) and IMGs with their own click listener (e.g., lightbox).
    if (!imgNode.interactive || ia.tag !== 'IMG' || !ia.href || ia.href.length >= 300 || ia.isNativeButton || ia.hasListener) continue;
    const peerIds = linksByHref.get(ia.href);
    if (!peerIds) continue;
    const iNorm = normCmp(world.labelOf(imgId));
    if (iNorm.length < 12) continue;
    const [ix, iy, iw, ih] = ia.docRect;
    const imgGuard = evaluateEffectiveCommitGuard(world, imgNode);
    for (const lid of peerIds) {
      if (lid === imgId || absorbed.has(lid)) continue;
      const lNode = world.nodes[lid];
      if (!sameFusionScope(ia, lNode.atom)) continue;
      const lNorm = normCmp(world.labelOf(lid));
      if (lNorm.length < 12) continue;
      if (iNorm !== lNorm && !lNorm.includes(iNorm) && !iNorm.includes(lNorm)) continue;
      const [lx, ly, lw, lh] = lNode.atom.docRect;
      const xOverlap = Math.min(ix + iw, lx + lw) - Math.max(ix, lx);
      const yOverlap = Math.min(iy + ih, ly + lh) - Math.max(iy, ly);
      const xGap = Math.max(0, Math.max(ix, lx) - Math.min(ix + iw, lx + lw));
      const yGap = Math.max(0, Math.max(iy, ly) - Math.min(iy + ih, ly + lh));
      const stacked = xOverlap >= Math.max(1, Math.min(iw, lw)) * 0.2 && yGap <= 48;
      const sideBySide = yOverlap >= Math.max(1, Math.min(ih, lh)) * 0.2 && xGap <= 48;
      if (!stacked && !sideBySide) continue;
      // Fail-closed on Commit Gate: never collapse a linked IMG when either peer requires confirmation
      // (preserves distinct sensitive-form, dialog-action, or destructive confirmation handles).
      if (imgGuard.requiresConfirmation || evaluateEffectiveCommitGuard(world, lNode).requiresConfirmation) {
        continue;
      }
      absorbed.add(imgId);
      break;
    }
  }

  // LOI 2 : Épissure Inline des liens `<a>` géométriquement inclus dans un bloc de prose `<p>` / `<li>`
  const LOI2_MAX_PROSE_LEN = 950;
  const LOI2_MAX_LINK_MATCH_LEN = 240;
  for (const pid of byAreaDesc) {
    if (absorbed.has(pid)) continue;
    const p = world.nodes[pid];
    if (p.interactive) continue;
    const pa = p.atom;
    // Resolve inline link spans on untruncated cleaned prose BEFORE applying the 950-char cap
    // so links crossing offset 950 are never split into a truncated prose copy + standalone line.
    const fullProse = cleanInline(pa.texte, Math.max(4000, pa.texte.length), secrets)
      .replace(/[\uE000\uE001]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (fullProse.length < 24) continue;
    if (pa.tag === 'TD' && pa.tableCell && cellLinkRuns.has(pa.tableCell)) continue;
    const pRect = pa.docRect;

    const innerLinks: Array<{ node: CycladeNode; label: string }> = [];
    const oversizedLinks: Array<{ node: CycladeNode; label: string }> = [];
    const innerStaticIds: Array<{ id: number; text: string }> = [];
    for (const lid of inViewIds) {
      if (lid === pid || absorbed.has(lid)) continue;
      const l = world.nodes[lid];
      if (pairs?.has(lid) || !sameFusionScope(pa, l.atom)) continue;
      if (!rectEncloses(pRect, l.atom.docRect, 12)) continue;
      if (l.interactive && !isFormControl(l)) {
        // Match against untruncated cleaned link text (up to LOI2_MAX_LINK_MATCH_LEN) so long
        // headlines/labels (>80 chars) splice inline instead of failing `includes()` on a synthetic
        // trailing `…` and being emitted twice alongside the parent prose/table cell.
        const rawLbl = world.labelOf(lid);
        const lt = cleanInline(rawLbl, Math.max(LOI2_MAX_PROSE_LEN, rawLbl.length), secrets)
          .replace(/[\uE000\uE001]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (lt.length >= 2 && fullProse.includes(lt)) {
          if (lt.length <= LOI2_MAX_LINK_MATCH_LEN) {
            innerLinks.push({ node: l, label: lt });
          } else {
            oversizedLinks.push({ node: l, label: lt });
          }
        } else if (
          (isPureIconNode(l) ||
            (!isSemanticActionEl(l.atom) &&
              !l.atom.isNativeLink &&
              !l.atom.href &&
              !l.atom.hasListener &&
              l.atom.cursorPointer &&
              !l.atom.optique.isSolidFill &&
              !l.atom.optique.hasBorder &&
              !l.atom.optique.hasShadow &&
              lt.length === 1 &&
              /^[\[\](){}<>.,:;·•|/]$/.test(lt) &&
              fullProse.includes(lt))) &&
          !isOwnAction(l.atom)
        ) {
          absorbed.add(lid);
        }
      } else if (!l.interactive) {
        const st = cleanInline(l.atom.texte, 200, secrets).replace(/[\uE000\uE001]/g, ' ').replace(/\s+/g, ' ').trim();
        if (st && fullProse.includes(st)) innerStaticIds.push({ id: lid, text: st });
      }
    }

    // Match against immutable `fullProse` with non-overlapping spans so numeric labels (e.g. "10")
    // can never collide with synthetic placeholder indices, and disambiguate repeated phrases
    // using proportional glyph-width visual offsets inside `pRect`.
    const [px, py, pw, ph] = pRect;
    const visualWidth = (str: string): number => {
      let w = 0;
      for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        const code = str.charCodeAt(i);
        if (ch === ' ') w += 0.4;
        else if (/[ilIj1|!.,:;'\`]/.test(ch)) w += 0.35;
        else if (/[tfjr()[\]{}]/.test(ch)) w += 0.55;
        else if (/[mwMWGOQDHNUЖШЩЮФ@%]/.test(ch)) w += 1.35;
        else if (code >= 0x2e80) w += 1.8;
        else w += 1.0;
      }
      return w;
    };
    const totalVisualWidth = Math.max(1, visualWidth(fullProse));
    const estimateExpectedVisualPos = (
      lRect: readonly [number, number, number, number],
      labelVisualW: number,
    ): number => {
      const [lx, ly, lw, lh] = lRect;
      const lineH = Math.max(12, lh);
      const lines = Math.max(1, Math.round(ph / lineH));
      const row =
        lines <= 1
          ? 0
          : Math.max(0, Math.min(lines - 1, Math.floor((ly + lh * 0.5 - py) / (ph / lines))));
      const xFrac = Math.max(0, Math.min(1, (lx + lw * 0.5 - px) / Math.max(1, pw)));
      if (lines <= 1) {
        if (lw >= 8) {
          return Math.max(0, Math.min(totalVisualWidth, (lx + lw * 0.5 - px) * (labelVisualW / lw)));
        }
        return xFrac * totalVisualWidth;
      }
      const singleLineLink = lh <= (ph / lines) * 1.35 && lw >= 8 && lw <= pw;
      const unitsPerLine = singleLineLink
        ? Math.max(totalVisualWidth / lines, Math.min(totalVisualWidth, (labelVisualW / lw) * pw))
        : totalVisualWidth / lines;
      return Math.min(totalVisualWidth, (row + xFrac) * unitsPerLine);
    };

    const matchedSpans: Array<{ start: number; end: number; node: CycladeNode; label: string }> = [];
    const overlapsOccupied = (start: number, end: number): boolean =>
      matchedSpans.some((s) => start < s.end && end > s.start);

    const pickOccurrence = (l: CycladeNode, lt: string, checkOverlap: boolean): number => {
      const candidates: number[] = [];
      let from = 0;
      while (from <= fullProse.length - lt.length) {
        const pos = fullProse.indexOf(lt, from);
        if (pos < 0) break;
        if (!checkOverlap || !overlapsOccupied(pos, pos + lt.length)) candidates.push(pos);
        from = pos + 1;
      }
      if (candidates.length === 0) return -1;
      if (candidates.length === 1) return candidates[0];
      const labelVisualW = Math.max(0.5, visualWidth(lt));
      const [lx, , lw, lh] = l.atom.docRect;
      const lines = Math.max(1, Math.round(ph / Math.max(12, lh)));
      if (lines <= 1 && lw >= 8) {
        // Fit both monospace and proportional advance models in pixel space.
        // If both models agree, or only one model fits closely while the other is clearly ruled out,
        // select that occurrence; if both models fit yet disagree (genuinely ambiguous without font
        // metrics), decline to splice rather than risk attaching the handle to plain text.
        const actualCenterX = lx + lw * 0.5 - px;
        const propPxPerUnit = lw / labelVisualW;
        const monoPxPerChar = lw / lt.length;
        let propBest = { pos: candidates[0], err: Infinity };
        let monoBest = { pos: candidates[0], err: Infinity };
        for (const pos of candidates) {
          const propX = (visualWidth(fullProse.slice(0, pos)) + labelVisualW * 0.5) * propPxPerUnit;
          const monoX = (pos + lt.length * 0.5) * monoPxPerChar;
          const propErr = Math.abs(propX - actualCenterX);
          const monoErr = Math.abs(monoX - actualCenterX);
          if (propErr < propBest.err) propBest = { pos, err: propErr };
          if (monoErr < monoBest.err) monoBest = { pos, err: monoErr };
        }
        const maxAgreeErr = Math.max(lw * 0.75, 24);
        if (propBest.pos === monoBest.pos && Math.min(propBest.err, monoBest.err) <= maxAgreeErr) {
          return propBest.pos;
        }
        if (propBest.err <= lw * 0.6 && monoBest.err >= lw * 1.25) return propBest.pos;
        if (monoBest.err <= lw * 0.6 && propBest.err >= lw * 1.25) return monoBest.pos;
        return -1;
      }
      const expectedVisual = estimateExpectedVisualPos(l.atom.docRect, labelVisualW);
      let chosen = candidates[0];
      let bestDist = Infinity;
      for (const pos of candidates) {
        const occVisualCenter = visualWidth(fullProse.slice(0, pos)) + labelVisualW * 0.5;
        const dist = Math.abs(occVisualCenter - expectedVisual);
        if (dist < bestDist) {
          bestDist = dist;
          chosen = pos;
        }
      }
      return chosen;
    };

    if (innerLinks.length > 0) {
      innerLinks.sort((a, b) => b.label.length - a.label.length);
      for (const { node: l, label: lt } of innerLinks) {
        const chosen = pickOccurrence(l, lt, true);
        if (chosen >= 0) {
          matchedSpans.push({ start: chosen, end: chosen + lt.length, node: l, label: lt });
        }
      }
    }

    const oversizedLinkSpans: Array<{ start: number; end: number }> = [];
    for (const { node: l, label: lt } of oversizedLinks) {
      const chosen = pickOccurrence(l, lt, false);
      if (chosen >= 0) {
        oversizedLinkSpans.push({ start: chosen, end: chosen + lt.length });
      }
    }

    // If a leading oversized (>240c) link covers the start of a >800c paragraph, skip that duplicated
    // prefix uniformly (even when additional short links appear in the tail) so the standalone oversized
    // link is never also emitted inside the spliced paragraph.
    const leadOversized =
      fullProse.length > 800
        ? oversizedLinkSpans.find((s) => s.start === 0 && s.end > 799)
        : undefined;
    let startOffset = 0;
    if (leadOversized) {
      startOffset = leadOversized.end;
      while (startOffset < fullProse.length && fullProse[startOffset] === ' ') startOffset++;
    }

    let cutLimit = fullProse.length;
    let truncated = false;
    const effectiveMaxEnd = startOffset + LOI2_MAX_PROSE_LEN;
    if (fullProse.length > effectiveMaxEnd) {
      cutLimit = effectiveMaxEnd - 1;
      for (const s of matchedSpans) {
        if (s.start >= startOffset && s.start < cutLimit && s.end > cutLimit) {
          cutLimit = Math.min(cutLimit, s.start);
        }
      }
      for (const s of oversizedLinkSpans) {
        if (s.start > startOffset && s.start < cutLimit && s.end > cutLimit) {
          cutLimit = Math.min(cutLimit, s.start);
        }
      }
      if (cutLimit > startOffset && /[\uD800-\uDBFF]/.test(fullProse[cutLimit - 1])) cutLimit--;
      truncated = true;
    }

    const sliceBase = fullProse.slice(startOffset, cutLimit);
    const keptProse = truncated ? sliceBase.trimEnd() + '…' : sliceBase.trim();
    for (const st of innerStaticIds) {
      if (keptProse.includes(st.text)) absorbed.add(st.id);
    }

    const activeSpans = matchedSpans
      .filter((s) => s.start >= startOffset && s.end <= cutLimit)
      .sort((a, b) => a.start - b.start);

    if (activeSpans.length > 0) {
      const slots: string[] = [];
      let work = '';
      let cursor = startOffset;
      for (const s of activeSpans) {
        work += fullProse.slice(cursor, s.start).replace(/\[@/g, '[ @');
        const guard = evaluateEffectiveCommitGuard(world, s.node);
        const extra = guard.requiresConfirmation
          ? ' ' + commitMarker(sensitiveSubmissions.get(s.node.atom), guard.reason)
          : '';
        const state = s.node.atom.disabled ? ' | disabled' : '';
        const slotIdx = slots.length;
        // Neutralize `[@` spoofing first, then convert `[`/`]` to `(`/`)` so inline handles stay balanced.
        const safeSlotLabel = s.label.replace(/\[@/g, '[ @').replace(/\[/g, '(').replace(/\]/g, ')');
        slots.push(`[@${s.node.idx} ${safeSlotLabel}${state}${extra}]`);
        work += `\uE000${slotIdx}\uE001`;
        cursor = s.end;
        absorbed.add(s.node.idx);
      }
      const tail = fullProse.slice(cursor, cutLimit).replace(/\[@/g, '[ @');
      work += truncated ? tail.trimEnd() + '…' : tail;
      const expand = (str: string) => str.replace(/\uE000(\d+)\uE001/g, (_, k) => slots[Number(k)] ?? '');
      const text = expand(work);
      splicedProseText.set(pid, { text, words: text.length > 180 ? work.split(' ').map(expand) : undefined });
    } else if (leadOversized) {
      if (keptProse) splicedProseText.set(pid, { text: keptProse.replace(/\[@/g, '[ @') });
      else absorbed.add(pid);
    } else if (oversizedLinkSpans.length > 0 && fullProse.length > 800) {
      // Un-spliced prose falls back to `cleanInline(a.texte, 800)` in `control-format.ts`.
      // Step back before any interior oversized link straddling offset 799 so it is never cut in half AND emitted standalone.
      let renderCut = 799;
      for (const s of oversizedLinkSpans) {
        if (s.start > 0 && s.start < renderCut && s.end > renderCut) {
          renderCut = Math.min(renderCut, s.start);
        }
      }
      if (renderCut < 799) {
        if (renderCut > 0 && /[\uD800-\uDBFF]/.test(fullProse[renderCut - 1])) renderCut--;
        splicedProseText.set(pid, { text: fullProse.slice(0, renderCut).trimEnd().replace(/\[@/g, '[ @') + '…' });
      }
    } else if (truncated && cutLimit < LOI2_MAX_PROSE_LEN - 1) {
      splicedProseText.set(pid, { text: keptProse.replace(/\[@/g, '[ @') });
    }
  }

  return { absorbed, splicedProseText };
}

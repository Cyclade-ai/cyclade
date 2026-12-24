import type { CycladeNode, CycladeWorld } from '../brain/world';
import { cardDestination, enclosingLinks, toolbarGlyphs } from '../retina/control-identity';
import type { ViewLine } from './selection';
import { inOverlay, tableScope, type VisibleTable } from './visibleTables';
import {
  cleanInline,
  controlKindTag,
  isFormControl,
  normCmp,
  renderNodePiece,
  type NodeRenderOptions,
  type SplicedProse,
} from './control-format';
import { isCompactCardBox, isExplicitTableNode } from './fusion';
import { detect2DTables, renderTableToLines, type DetectedTable } from './tables';

const SHORT_METRIC_VALUE_RE =
  /^\s*[+-]?\d+(?:[.,]\d+)?(?:\s*(?:\/\s*\d+|%|€|\$|£|¥|km|m|kg|ms|s|★|☆|pts?))?\s*$/i;

const MAP_PIN_PRICE_TEXT_RE =
  /^(?:[€£$¥₹]\s*\d[\d,.\s]*\+?(?:\s*\/(?:mo|night|wk))?|\d[\d,.\s]*\+?\s*[€£$¥₹])$/i;

export function isShortMetricValueNode(nd: CycladeNode): boolean {
  if (nd.interactive) return false;
  const txt = nd.atom.texte.trim();
  if (!txt || txt.length > 18) return false;
  return (
    SHORT_METRIC_VALUE_RE.test(txt) ||
    ((nd.role40 === 'RATING_BADGE' || nd.role40 === 'METRIC_VALUE' || nd.role40 === 'PRICE_VALUE') && /\d/.test(txt))
  );
}

function isInteriorKeyValueSplit(cutPos: number, ids: number[], nodes: readonly CycladeNode[]): boolean {
  const rectOf = (i: number) => nodes[i].atom.docRect;
  const rows: Array<{ cy: number; leftMostRight: number; leftNode: number; rightMostLeft: number; rightNode: number }> = [];
  for (const i of ids) {
    const r = rectOf(i);
    const cx = r[0] + r[2] * 0.5;
    const cy = r[1] + r[3] * 0.5;
    let row = rows.find((rw) => Math.abs(rw.cy - cy) <= 12);
    if (!row) {
      row = { cy, leftMostRight: -Infinity, leftNode: -1, rightMostLeft: Infinity, rightNode: -1 };
      rows.push(row);
    }
    if (cx < cutPos) {
      if (r[0] + r[2] > row.leftMostRight) {
        row.leftMostRight = r[0] + r[2];
        row.leftNode = i;
      }
    } else if (r[0] < row.rightMostLeft) {
      row.rightMostLeft = r[0];
      row.rightNode = i;
    }
  }
  const straddling = rows.filter((rw) => rw.leftNode >= 0 && rw.rightNode >= 0);
  if (straddling.length < 2) return false;

  let kvPairs = 0;
  let sharedBoxPairs = 0;
  for (const rw of straddling) {
    const ln = nodes[rw.leftNode];
    const rn = nodes[rw.rightNode];
    if (isShortMetricValueNode(rn) && !isShortMetricValueNode(ln)) kvPairs++;
    if (ln.atom.boiteParente >= 0 && ln.atom.boiteParente === rn.atom.boiteParente) sharedBoxPairs++;
  }
  return (
    (kvPairs >= 2 && kvPairs / straddling.length >= 0.6) ||
    (sharedBoxPairs >= 2 && sharedBoxPairs / straddling.length >= 0.6)
  );
}

/** Ordre de lecture 2D → 1D par XY-Cut récursif + Pelage de bandes pleine largeur. */
export function xyCut2DTo1D(ids: number[], nodes: readonly CycladeNode[], depth = 0): number[] {
  if (ids.length <= 1 || depth > 14) return ids;
  const rectOf = (i: number) => nodes[i].atom.docRect;
  const sortReading = (arr: number[]) =>
    [...arr].sort((a, b) => {
      const ra = rectOf(a);
      const rb = rectOf(b);
      const ay = ra[1] + ra[3] * 0.5;
      const by = rb[1] + rb[3] * 0.5;
      if (Math.abs(ay - by) > 10) return ay - by;
      if (Math.abs(ra[0] - rb[0]) > 14) return ra[0] - rb[0];
      const rDiff = nodes[b].readingScore - nodes[a].readingScore;
      if (Math.abs(rDiff) > 0.15) return rDiff;
      return ra[0] - rb[0];
    });

  const findGaps = (sub: number[], axis: 'x' | 'y', minGap: number): Array<{ pos: number; gap: number }> => {
    const ivs = sub
      .map((i) => {
        const r = rectOf(i);
        return axis === 'x' ? ([r[0], r[0] + r[2]] as const) : ([r[1], r[1] + r[3]] as const);
      })
      .sort((a, b) => a[0] - b[0]);
    const gaps: Array<{ pos: number; gap: number }> = [];
    let maxEnd = ivs[0][1];
    for (let k = 1; k < ivs.length; k++) {
      const [s, e] = ivs[k];
      if (s - maxEnd >= minGap) gaps.push({ pos: (maxEnd + s) * 0.5, gap: s - maxEnd });
      if (e > maxEnd) maxEnd = e;
    }
    return gaps;
  };

  const bestGap = (sub: number[], axis: 'x' | 'y', minGap: number) => {
    const raw = findGaps(sub, axis, minGap);
    if (!raw.length) return null;
    const g = axis === 'x' ? raw.filter((cand) => !isInteriorKeyValueSplit(cand.pos, sub, nodes)) : raw;
    if (!g.length) return null;
    return g.reduce((a, b) => (b.gap > a.gap ? b : a));
  };

  const cutX = bestGap(ids, 'x', 6);
  const gapsY = findGaps(ids, 'y', 2);
  const cutY = gapsY.length ? gapsY.reduce((a, b) => (b.gap > a.gap ? b : a)) : null;

  let minX = Infinity;
  let maxX = -Infinity;
  for (const i of ids) {
    const r = rectOf(i);
    if (r[0] < minX) minX = r[0];
    if (r[0] + r[2] > maxX) maxX = r[0] + r[2];
  }
  const blockW = Math.max(1, maxX - minX);
  const isSpanning = (i: number) => rectOf(i)[2] >= blockW * 0.52;

  let useX = false;
  let cut: { pos: number; gap: number } | null = null;
  if (cutX && !cutY) {
    useX = true;
    cut = cutX;
  } else if (!cutX && !cutY) {
    const spanningAbove = ids.filter((i) => isSpanning(i));
    if (spanningAbove.length > 0 && spanningAbove.length < ids.length) {
      let bestTopPeel: number | null = null;
      for (const sId of spanningAbove) {
        const sBot = rectOf(sId)[1] + rectOf(sId)[3];
        const below = ids.filter((i) => rectOf(i)[1] + rectOf(i)[3] * 0.5 >= sBot - 4 && !spanningAbove.includes(i));
        if (below.length >= 4 && bestGap(below, 'x', 6) !== null) {
          if (bestTopPeel === null || sBot > bestTopPeel) bestTopPeel = sBot;
        }
      }
      if (bestTopPeel !== null) {
        const top = ids.filter(
          (i) => rectOf(i)[1] + rectOf(i)[3] * 0.5 < bestTopPeel! - 4 || (isSpanning(i) && rectOf(i)[1] + rectOf(i)[3] <= bestTopPeel! + 2),
        );
        const bot = ids.filter((i) => !top.includes(i));
        if (top.length && bot.length) {
          return [...xyCut2DTo1D(top, nodes, depth + 1), ...xyCut2DTo1D(bot, nodes, depth + 1)];
        }
      }
    }
    return sortReading(ids);
  } else if (cutX && cutY) {
    const strongGapsY = gapsY.filter((g) => g.gap >= 12);
    let isStackedHorizontalRecords = false;
    if (strongGapsY.length >= 1 && cutX.gap < 320) {
      const bounds = [-Infinity, ...strongGapsY.map((g) => g.pos), Infinity];
      const bands: Array<{ h: number; count: number; spansCutX: boolean }> = [];
      for (let b = 0; b < bounds.length - 1; b++) {
        const bIds = ids.filter((i) => {
          const cy = rectOf(i)[1] + rectOf(i)[3] * 0.5;
          return cy >= bounds[b] && cy < bounds[b + 1];
        });
        if (bIds.length < 3) continue;
        const bMinY = Math.min(...bIds.map((i) => rectOf(i)[1]));
        const bMaxY = Math.max(...bIds.map((i) => rectOf(i)[1] + rectOf(i)[3]));
        const hasL = bIds.some((i) => rectOf(i)[0] + rectOf(i)[2] * 0.5 < cutX.pos);
        const hasR = bIds.some((i) => rectOf(i)[0] + rectOf(i)[2] * 0.5 >= cutX.pos);
        bands.push({ h: bMaxY - bMinY, count: bIds.length, spansCutX: hasL && hasR });
      }
      const spanningBands = bands.filter((b) => b.spansCutX && b.h >= 46);
      if (spanningBands.length >= 2) {
        const hs = spanningBands.map((b) => b.h);
        const minH = Math.min(...hs);
        const maxH = Math.max(...hs);
        if (minH >= 46 && maxH / Math.max(1, minH) <= 2.6) {
          isStackedHorizontalRecords = true;
        }
      }
    }

    const leftX = ids.filter((i) => rectOf(i)[0] + rectOf(i)[2] * 0.5 < cutX.pos);
    const rightX = ids.filter((i) => rectOf(i)[0] + rectOf(i)[2] * 0.5 >= cutX.pos);
    const spanY = (arr: number[]) =>
      arr.length >= 2
        ? Math.max(...arr.map((i) => rectOf(i)[1] + rectOf(i)[3])) - Math.min(...arr.map((i) => rectOf(i)[1]))
        : 0;
    const spanX = (arr: number[]) =>
      arr.length >= 1
        ? Math.max(...arr.map((i) => rectOf(i)[0] + rectOf(i)[2])) - Math.min(...arr.map((i) => rectOf(i)[0]))
        : 0;
    const countDistinctRows = (arr: number[]) => {
      const ys = arr.map((i) => rectOf(i)[1] + rectOf(i)[3] * 0.5).sort((a, b) => a - b);
      let rows = 0;
      let prev = -9999;
      for (const y of ys) {
        if (y - prev > 14) {
          rows++;
          prev = y;
        }
      }
      return rows;
    };
    const leftRows = countDistinctRows(leftX);
    const rightRows = countDistinctRows(rightX);
    const isShortPairedRows =
      !isStackedHorizontalRecords &&
      leftRows <= 3 &&
      rightRows <= 3 &&
      Math.max(spanY(leftX), spanY(rightX)) < 110 &&
      leftX.some((l) =>
        rightX.some((r) => Math.abs(rectOf(l)[1] + rectOf(l)[3] * 0.5 - (rectOf(r)[1] + rectOf(r)[3] * 0.5)) <= 12),
      );

    const leftW = spanX(leftX);
    const rightW = spanX(rightX);
    const leftPairedCount = leftX.filter((l) => {
      const ly = rectOf(l)[1] + rectOf(l)[3] * 0.5;
      return rightX.some((r) => Math.abs(rectOf(r)[1] + rectOf(r)[3] * 0.5 - ly) <= 14);
    }).length;
    const isLeadingGutterCol =
      leftW < 80 ||
      rightW < 80 ||
      (leftW < Math.min(120, blockW * 0.18) && leftRows >= 3 && leftPairedCount >= Math.ceil(leftX.length * 0.5));
    const isMultiRowColumns =
      !isStackedHorizontalRecords &&
      !isShortPairedRows &&
      !isLeadingGutterCol &&
      leftX.length >= 2 &&
      rightX.length >= 2 &&
      spanY(leftX) >= 95 &&
      spanY(rightX) >= 95;
    const isMajorHorizontalBreak = cutY.gap >= 56 && cutY.gap > cutX.gap * 2.2;
    const isTallTwoColumnLayout =
      !isStackedHorizontalRecords &&
      !isShortPairedRows &&
      !isLeadingGutterCol &&
      spanY(leftX) >= 110 &&
      spanY(rightX) >= 110 &&
      leftW >= 80 &&
      rightW >= 80 &&
      cutX.gap >= cutY.gap * 1.25 &&
      cutX.gap >= 24;

    if ((isMultiRowColumns && cutX.gap >= 6 && !isMajorHorizontalBreak) || isTallTwoColumnLayout) {
      useX = true;
      cut = cutX;
    } else {
      useX = false;
      cut = cutY;
    }
  } else {
    let bestPeel: { pos: number; gap: number; score: number } | null = null;
    for (const g of gapsY) {
      const above: number[] = [];
      const below: number[] = [];
      for (const i of ids) {
        const r = rectOf(i);
        if (r[1] + r[3] * 0.5 < g.pos) above.push(i);
        else below.push(i);
      }
      if (!above.length || !below.length) continue;
      const aboveSpan = above.every(isSpanning);
      const belowSpan = below.every(isSpanning);
      const unlocksX =
        (above.length >= 2 && bestGap(above, 'x', 6) !== null) ||
        (below.length >= 2 && bestGap(below, 'x', 6) !== null);
      if (unlocksX || (aboveSpan && !belowSpan) || (belowSpan && !aboveSpan)) {
        const sc = (unlocksX ? 2000 : 1000) + g.gap;
        if (!bestPeel || sc > bestPeel.score) bestPeel = { pos: g.pos, gap: g.gap, score: sc };
      }
    }
    useX = false;
    cut = bestPeel ? { pos: bestPeel.pos, gap: bestPeel.gap } : (cutY ?? gapsY[0]);
  }

  if (!cut) return sortReading(ids);
  const left: number[] = [];
  const right: number[] = [];
  for (const i of ids) {
    const r = rectOf(i);
    const c = useX ? r[0] + r[2] * 0.5 : r[1] + r[3] * 0.5;
    if (c < cut.pos) left.push(i);
    else right.push(i);
  }
  if (!left.length || !right.length) return sortReading(ids);
  return [...xyCut2DTo1D(left, nodes, depth + 1), ...xyCut2DTo1D(right, nodes, depth + 1)];
}

/**
 * Structural node-level map price-pin detector (replaces brittle post-format string regex):
 * Identifies dense interactive map price markers (e.g. 40+ `"$3,800+"` pins on Airbnb/Booking/Maps)
 * strictly from node semantics (`interactive`, `controlKindTag === 'btn'`, price-pin label/role)
 * while preserving the first 4 clickable pins and every full listing card.
 */
function isStructuralMapPricePinNode(nd: CycladeNode, world: CycladeWorld): boolean {
  if (!nd.interactive || isFormControl(nd)) return false;
  if (nd.atom.inForm || nd.atom.isSubmitButton || nd.atom.selected) return false;
  if (controlKindTag(nd) !== 'btn') return false;
  const lbl = cleanInline(world.labelOf(nd.idx), 48);
  return Boolean(lbl && MAP_PIN_PRICE_TEXT_RE.test(lbl));
}

export function collapseStructuralMapPins(
  lines: ViewLine[],
  world: CycladeWorld,
  focus: string,
): ViewLine[] {
  if (focus) return lines;
  const isPinLine = (line: ViewLine): boolean =>
    !line.table && line.ids.length > 0 && line.ids.every((id) => isStructuralMapPricePinNode(world.nodes[id], world));
  const pinCount = lines.filter(isPinLine).length;
  if (pinCount < 8) return lines;

  const out: ViewLine[] = [];
  let kept = 0;
  let omitted = 0;
  for (const line of lines) {
    if (isPinLine(line)) {
      if (kept < 4) {
        out.push(line);
        kept++;
      } else {
        omitted++;
      }
    } else {
      out.push(line);
    }
  }
  if (omitted > 0) {
    out.push({ text: `[+${omitted} map price pins omitted]`, ids: [] });
  }
  return out;
}

/** Unified card grouping combining linked card containers, compact CSS card boxes, `v6_pure` borderless neural cards, and verified product pairs. */
function groupCardsInRegion(
  cardCandidates: number[],
  world: CycladeWorld,
  pairs?: ReadonlyMap<number, number>,
): Map<number, number[]> {
  const nonTableSet = new Set(cardCandidates);
  const nodeToCardMembers = new Map<number, number[]>();
  const sortCardMembers = (members: number[]) =>
    members.sort((a, bb) => {
      const ra = world.nodes[a].atom.docRect;
      const rb = world.nodes[bb].atom.docRect;
      if (Math.abs(ra[1] - rb[1]) > 10) return ra[1] - rb[1];
      if (Math.abs(ra[0] - rb[0]) > 12) return ra[0] - rb[0];
      return world.nodes[bb].readingScore - world.nodes[a].readingScore;
    });

  // 1. Linked multi-card containers (`enclosingLinks`)
  const linked = new Map<number, number[]>();
  const firstInBox = new Map<number, number>();
  const shared = new Set<number>();
  for (const id of cardCandidates) {
    const link = enclosingLinks.get(world.nodes[id].atom);
    if (!link || !nonTableSet.has(link.anchor) || cardDestination(world.nodes, id) === undefined) continue;
    const box = world.nodes[link.anchor].atom.boiteParente;
    const first = firstInBox.get(box);
    if (first === undefined) firstInBox.set(box, link.destination);
    else if (first !== link.destination) shared.add(box);
    const members = linked.get(link.anchor);
    if (members) members.push(id);
    else linked.set(link.anchor, [id]);
  }
  for (const [anchor, members] of linked) {
    if (!shared.has(world.nodes[anchor].atom.boiteParente) || members.length > 22 || members.some((id) => isFormControl(world.nodes[id]))) {
      continue;
    }
    sortCardMembers(members);
    for (const id of members) nodeToCardMembers.set(id, members);
  }

  // 2. Physical compact CSS card boxes (`boiteParente`)
  const cardByBox = new Map<number, number[]>();
  for (const id of cardCandidates) {
    if (nodeToCardMembers.has(id)) continue;
    const b = world.nodes[id].atom.boiteParente;
    if (b >= 0) {
      let arr = cardByBox.get(b);
      if (!arr) {
        arr = [];
        cardByBox.set(b, arr);
      }
      arr.push(id);
    }
  }
  for (const [b, members] of cardByBox.entries()) {
    if (members.length < 2 || members.length > 22 || !isCompactCardBox(world, b)) continue;
    if (members.filter((m) => isFormControl(world.nodes[m])).length >= 3) continue;
    const hasEntitySignal = members.some((m) => {
      const r = world.nodes[m].role40;
      return r === 'CARD_LINK' || r === 'PRICE_VALUE' || r === 'RATING_BADGE' || r === 'METRIC_VALUE';
    });
    if (hasEntitySignal && members.some((m) => world.nodes[m].interactive)) {
      sortCardMembers(members);
      for (const m of members) nodeToCardMembers.set(m, members);
    }
  }

  // 3. Borderless neural cards via Cyclade-1 (`parent2d` + `mediaOf` + `sameEntity`) with card-boundary law
  const cardBoundaryRoots = cardCandidates.filter((cid) => {
    const cn = world.nodes[cid];
    return cn.role40 === 'CARD_LINK' || cn.role40 === 'HEADING_SECTION' || /^H[2-4]$/.test(cn.atom.tag);
  });
  const xOverlap = (a: readonly [number, number, number, number], b: readonly [number, number, number, number]) =>
    Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]) > -24;
  const strictXOverlap = (a: readonly [number, number, number, number], b: readonly [number, number, number, number]) =>
    Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]) > 0;

  const canJoinBorderlessGroup = (rootId: number, memberId: number): boolean => {
    if (rootId === memberId) return true;
    const rNode = world.nodes[rootId];
    const mNode = world.nodes[memberId];
    if (rNode.atom.zPlane !== mNode.atom.zPlane) return false;
    const rr = rNode.atom.docRect;
    const mr = mNode.atom.docRect;
    const rCy = rr[1] + rr[3] * 0.5;
    const mCy = mr[1] + mr[3] * 0.5;
    const yLo = Math.min(rCy, mCy);
    const yHi = Math.max(rCy, mCy);
    for (const otherId of cardBoundaryRoots) {
      if (otherId === rootId || otherId === memberId) continue;
      const oNode = world.nodes[otherId];
      if (oNode.atom.zPlane !== rNode.atom.zPlane) continue;
      const or = oNode.atom.docRect;
      const oCy = or[1] + or[3] * 0.5;
      if (oCy > yLo + 6 && oCy < yHi - 6 && (xOverlap(rr, or) || xOverlap(mr, or))) return false;
      const sameRowBandTol = Math.max(10, Math.min(or[3], mr[3]) * 0.65);
      if (Math.abs(mCy - rCy) > sameRowBandTol && Math.abs(oCy - rCy) > sameRowBandTol && Math.abs(oCy - mCy) <= sameRowBandTol && xOverlap(rr, or)) {
        return false;
      }
    }
    const rootIsMedia = rNode.role40 === 'MEDIA_HERO_PHOTO' || rNode.atom.tag === 'IMG';
    const memberIsMedia = mNode.role40 === 'MEDIA_HERO_PHOTO' || mNode.atom.tag === 'IMG';
    if (!rootIsMedia && !memberIsMedia && mr[1] + mr[3] <= rr[1] - 1) {
      const hasPrecedingRootAboveMember = cardBoundaryRoots.some((otherId) => {
        if (otherId === rootId || otherId === memberId) return false;
        const or = world.nodes[otherId].atom.docRect;
        return or[1] + or[3] <= mr[1] + 6 && mr[1] - (or[1] + or[3]) <= 48 && xOverlap(rr, or);
      });
      if (hasPrecedingRootAboveMember) return false;
    }
    if (!strictXOverlap(rr, mr)) {
      const belongsToSiblingColumnRoot = cardBoundaryRoots.some((otherId) => {
        if (otherId === rootId || otherId === memberId) return false;
        const oNode = world.nodes[otherId];
        if (oNode.atom.zPlane !== rNode.atom.zPlane) return false;
        const or = oNode.atom.docRect;
        const oCy = or[1] + or[3] * 0.5;
        return (
          !strictXOverlap(rr, or) &&
          strictXOverlap(mr, or) &&
          Math.abs(oCy - rCy) <= Math.max(48, rr[3] + or[3]) &&
          Math.abs(mCy - oCy) <= Math.abs(mCy - rCy) + 48
        );
      });
      if (belongsToSiblingColumnRoot) return false;
    }
    return true;
  };

  const neuralGroups = new Map<number, Set<number>>();
  const addToNeuralGroup = (rootId: number, memberId: number) => {
    if (!nonTableSet.has(rootId) || !nonTableSet.has(memberId)) return;
    if (nodeToCardMembers.has(rootId) || nodeToCardMembers.has(memberId)) return;
    if (!canJoinBorderlessGroup(rootId, memberId)) return;
    let set = neuralGroups.get(rootId);
    if (!set) {
      set = new Set([rootId]);
      neuralGroups.set(rootId, set);
    }
    set.add(memberId);
  };
  for (const id of cardCandidates) {
    if (nodeToCardMembers.has(id)) continue;
    const nd = world.nodes[id];
    const p2d = nd.parent2d;
    if (p2d >= 0 && p2d !== id && nonTableSet.has(p2d) && world.nodes[p2d].atom.zPlane === nd.atom.zPlane) {
      const pNode = world.nodes[p2d];
      const pRole = pNode.role40;
      const isCompactCardHeading =
        pRole === 'HEADING_SECTION' &&
        pNode.atom.docRect[2] <= world.viewport.width * 0.52 &&
        (nd.role40 === 'CARD_LINK' ||
          nd.role40 === 'PRICE_VALUE' ||
          nd.role40 === 'RATING_BADGE' ||
          nd.role40 === 'METRIC_VALUE' ||
          nd.role40 === 'MEDIA_HERO_PHOTO' ||
          nd.role40 === 'PRIMARY_CTA' ||
          nd.role40 === 'ACTION_BUTTON' ||
          nd.role40 === 'INLINE_LINK');
      if (
        pRole === 'CARD_LINK' ||
        pRole === 'MEDIA_HERO_PHOTO' ||
        pRole === 'PRICE_VALUE' ||
        pRole === 'RATING_BADGE' ||
        isCompactCardHeading
      ) {
        addToNeuralGroup(p2d, id);
      }
    }
    for (const cardDst of world.edges.mediaOf.get(id) ?? []) {
      if (cardDst !== id && nonTableSet.has(cardDst) && world.nodes[cardDst].atom.zPlane === nd.atom.zPlane) {
        addToNeuralGroup(cardDst, id);
      }
    }
  }
  for (const [rootId, set] of neuralGroups.entries()) {
    for (const peer of world.edges.sameEntity.get(rootId) ?? []) {
      if (
        nonTableSet.has(peer) &&
        !nodeToCardMembers.has(peer) &&
        world.nodes[peer].atom.zPlane === world.nodes[rootId].atom.zPlane &&
        canJoinBorderlessGroup(rootId, peer)
      ) {
        set.add(peer);
      }
    }
    const members = [...set].filter((m) => !nodeToCardMembers.has(m));
    if (members.length < 2 || members.length > 10) continue;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let hasMainHeadOrEditor = false;
    for (const m of members) {
      const mn = world.nodes[m];
      if (mn.role40 === 'HEADING_MAIN' || mn.atom.tag === 'H1' || mn.atom.tag === 'TEXTAREA') {
        hasMainHeadOrEditor = true;
        break;
      }
      const r = mn.atom.docRect;
      if (r[0] < minX) minX = r[0];
      if (r[1] < minY) minY = r[1];
      if (r[0] + r[2] > maxX) maxX = r[0] + r[2];
      if (r[1] + r[3] > maxY) maxY = r[1] + r[3];
    }
    if (hasMainHeadOrEditor) continue;
    if (maxX - minX > world.viewport.width * 0.72 || maxY - minY > world.viewport.height * 0.55) continue;
    const hasEntitySignal = members.some((m) => {
      const r = world.nodes[m].role40;
      return r === 'CARD_LINK' || r === 'PRICE_VALUE' || r === 'RATING_BADGE' || r === 'METRIC_VALUE' || r === 'MEDIA_HERO_PHOTO';
    });
    if (hasEntitySignal && members.some((m) => world.nodes[m].interactive)) {
      sortCardMembers(members);
      for (const m of members) nodeToCardMembers.set(m, members);
    }
  }

  // 4. Explicit product ↔ price pairs
  if (pairs) {
    for (const [id, price] of pairs) {
      if (world.nodes[id].role40 !== 'CARD_LINK') continue;
      const group = nodeToCardMembers.get(id);
      if (group?.some((i) => i !== id && (world.nodes[i].role40 === 'CARD_LINK' || world.nodes[i].role40 === 'PRICE_VALUE'))) {
        group.splice(group.indexOf(id), 1);
        nodeToCardMembers.delete(id);
      }
      const members = nodeToCardMembers.get(id) ?? [id];
      members.push(price);
      nodeToCardMembers.set(id, members);
      nodeToCardMembers.set(price, members);
    }
  }

  return nodeToCardMembers;
}

export interface FlowRenderOptions extends NodeRenderOptions {
  visibleTables?: ReadonlyMap<number, VisibleTable>;
  pairs?: ReadonlyMap<number, number>;
}

const isNamelessIcon = ({ interactive, atom: { texte, docRect } }: CycladeNode): boolean =>
  interactive && !texte.trim() && docRect[2] <= 64 && docRect[3] <= 64;

/** Whether `row` is one line of text whose box holds the icon, as in a cart. */
function isRowOf(row: CycladeNode, icon: CycladeNode): boolean {
  const [x, y, w, h] = row.atom.docRect;
  const [ix, iy, iw, ih] = icon.atom.docRect;
  return !row.interactive && row.atom.texte.trim() !== '' && h <= 72 && row.atom.zPlane === icon.atom.zPlane &&
    ix > x + 8 && ix + iw <= x + w + 4 && Math.abs(iy + ih / 2 - y - h / 2) <= 12;
}

export function renderFlowRegion(
  nodeIds: number[],
  world: CycladeWorld,
  consumed: Set<number>,
  splicedProse: Map<number, SplicedProse>,
  opts: FlowRenderOptions,
): ViewLine[] {
  const active = nodeIds.filter((i) => !consumed.has(i));
  if (!active.length) return [];

  const tables = new Set<DetectedTable | VisibleTable>();
  const candidates = new Map<string, number[]>();
  for (const id of active) {
    const table = opts.visibleTables?.get(id);
    if (table) {
      tables.add(table);
      continue;
    }
    if (world.nodes[id].atom.preBlockId || opts.pairs?.has(id)) continue;
    const scope = tableScope(world.nodes[id]);
    const group = candidates.get(scope);
    if (group) group.push(id);
    else candidates.set(scope, [id]);
  }
  const tabularIds = new Set<number>();
  for (const group of candidates.values()) {
    for (const table of detect2DTables(group, world)) {
      tables.add(table);
      for (const id of table.nodeIds) tabularIds.add(id);
    }
  }

  const panels = new Map<string, number[]>();
  const codeAt = new Map<number, number[]>();
  const nonTableIds = active.filter((i) => {
    if (opts.visibleTables?.has(i) || tabularIds.has(i)) return false;
    const n = world.nodes[i];
    const a = n.atom;
    if (!a.preBlockId || n.interactive || a.tableCell) return true;
    const key = JSON.stringify([a.frameSessionId, a.frameId, a.preBlockId]);
    const group = panels.get(key);
    if (group) {
      group.push(i);
      return false;
    }
    const panel = [i];
    panels.set(key, panel);
    codeAt.set(i, panel);
    return true;
  });
  const orderedNonTable = xyCut2DTo1D(nonTableIds, world.nodes);

  type RenderItem = { kind: 'node'; id: number; y: number } | { kind: 'table'; table: DetectedTable | VisibleTable; y: number };
  const items: RenderItem[] = orderedNonTable.map((id) => ({
    kind: 'node',
    id,
    y: world.nodes[id].atom.docRect[1],
  }));
  for (const table of [...tables].sort((a, b) => a.minY - b.minY)) {
    const pos = items.findIndex((it) => it.y > table.minY + 4);
    const entry: RenderItem = { kind: 'table', table, y: table.minY };
    if (pos < 0) items.push(entry);
    else items.splice(pos, 0, entry);
  }

  const cardCandidates =
    codeAt.size || opts.pairs
      ? orderedNonTable.filter((id) => !codeAt.has(id) && !(opts.pairs?.has(id) && world.nodes[id].role40 === 'PRICE_VALUE'))
      : orderedNonTable;
  const nodeToCardMembers = groupCardsInRegion(cardCandidates, world, opts.pairs);

  const lines: ViewLine[] = [];
  const used = new Set<number>();
  let inlineLine: string[] = [];
  let inlineGaps: number[] = [];
  let inlineIds: number[] = [];
  let inlineY = -9999;
  let inlineRight = -9999;
  let inlineEndedWithKvMetric = false;
  let inlineStartedWithKvMetric = false;
  let inlineRow: CycladeNode | undefined;

  const flushInline = () => {
    if (!inlineLine.length) return;
    let joined = '';
    for (let i = 0; i < inlineLine.length; i++) {
      const part = inlineLine[i];
      if (!part) continue;
      const gap = inlineGaps[i] ?? 99;
      const tightNumericJoin =
        joined.length > 0 &&
        gap <= 3 &&
        ((/[0-9.,\-−+(]$/.test(joined) && /^[0-9.,%)]/.test(part)) || (joined.endsWith('(') && /^[\-−+0-9]/.test(part)));
      if (joined && (part.startsWith(',') || part.startsWith('.') || tightNumericJoin)) joined += part;
      else joined = joined ? `${joined} ${part}` : part;
    }
    joined = joined.trim();
    if (joined) {
      const node = inlineIds.length === 1 ? world.nodes[inlineIds[0]] : undefined;
      const line: ViewLine = { text: joined, ids: inlineIds };
      if (node && !node.interactive && (node.atom.tag === 'P' || node.atom.tag === 'LI') && node.role40 === 'PROSE_BLOCK' && joined.length > 180) {
        const prose = splicedProse.get(node.idx);
        if (prose && joined === prose.text) line.words = prose.words;
        else if (!prose && joined === cleanInline(node.atom.texte, 800, opts.taintedValues)) line.words = joined.split(' ');
      }
      lines.push(line);
    }
    inlineIds = [];
    inlineLine = [];
    inlineGaps = [];
    inlineY = -9999;
    inlineRight = -9999;
    inlineEndedWithKvMetric = false;
    inlineStartedWithKvMetric = false;
  };

  for (const it of items) {
    if (it.kind === 'table') {
      flushInline();
      renderTableToLines(it.table, lines, world, splicedProse, opts);
      continue;
    }

    const id = it.id;
    if (used.has(id)) continue;
    const nd = world.nodes[id];
    const panel = codeAt.get(id);
    if (panel) {
      flushInline();
      panel.sort((a, b) => {
        const x = world.nodes[a].atom.docRect;
        const y = world.nodes[b].atom.docRect;
        return x[1] - y[1] || x[0] - y[0];
      });
      for (const m of panel) {
        const a = world.nodes[m].atom;
        const run = splicedProse.get(m);
        const text = run?.code ? run.text : cleanInline(a.texte, 800, opts.taintedValues).replace(/\[@/g, '[ @');
        if (text) {
          lines.push({
            text: (a.frameOrigin === 'cross-origin' ? '[oopif] ' : '    ') + (a.optique.strikethrough ? '~~' + text + '~~' : text),
            ids: [m],
          });
        }
      }
      continue;
    }

    const cardMembers = nodeToCardMembers.get(id);
    if (cardMembers) {
      flushInline();
      const parts: string[] = [];
      const partIds: number[] = [];
      const seenNorm: string[] = [];
      for (const m of cardMembers) {
        if (used.has(m)) continue;
        used.add(m);
        const mNode = world.nodes[m];
        if (!mNode.interactive && /^[•●○◦]$/.test(mNode.atom.texte.trim())) continue;
        const mNorm = normCmp(mNode.interactive ? world.labelOf(m) : mNode.atom.texte);
        if (!mNode.interactive && mNorm && seenNorm.some((s) => s.includes(mNorm))) continue;
        const piece = renderNodePiece(mNode, world, splicedProse, { ...opts, compact: true });
        if (piece) {
          parts.push(piece);
          partIds.push(m);
          if (mNorm) seenNorm.push(mNorm);
        }
      }
      if (parts.length) lines.push({ text: `- ${parts.join(' · ')}`, ids: partIds });
      continue;
    }

    used.add(id);
    const piece = renderNodePiece(nd, world, splicedProse, opts);
    if (!piece) continue;

    const isBlockHead =
      nd.atom.preBlockId || piece.startsWith('# ') || piece.startsWith('## ') || piece.startsWith('[!ALERT]') || piece.startsWith('[img:');
    if (isBlockHead) {
      flushInline();
      lines.push({ text: piece, ids: [id] });
      continue;
    }

    const r = nd.atom.docRect;
    const cy = r[1] + r[3] * 0.5;
    const curIsShortMetric = isShortMetricValueNode(nd);
    const isKvMetricTail = curIsShortMetric && inlineLine.length === 1 && !inlineStartedWithKvMetric && !inlineEndedWithKvMetric;
    const maxInlineGap = isKvMetricTail ? 420 : inlineStartedWithKvMetric && !curIsShortMetric ? 14 : 52;
    const sameHorizLine =
      inlineLine.length > 0 &&
      !inlineEndedWithKvMetric &&
      Math.abs(cy - inlineY) <= 12 &&
      r[0] >= inlineRight - 16 &&
      r[0] - inlineRight <= maxInlineGap &&
      !isFormControl(nd);

    if (inlineRow && inlineIds.length && !inlineEndedWithKvMetric && isNamelessIcon(nd) && isRowOf(inlineRow, nd)) {
      inlineGaps.push(99);
      inlineLine.push(piece);
      inlineIds.push(id);
      continue;
    }
    if (!sameHorizLine) inlineRow = nd;
    if (sameHorizLine) {
      inlineGaps.push(r[0] - inlineRight);
      inlineLine.push(piece);
      inlineIds.push(id);
      if (isKvMetricTail && r[0] - inlineRight > 36) inlineEndedWithKvMetric = true;
      inlineRight = Math.max(inlineRight, r[0] + r[2]);
    } else {
      flushInline();
      inlineGaps.push(99);
      inlineLine.push(piece);
      inlineIds.push(id);
      inlineY = cy;
      inlineRight = r[0] + r[2];
      inlineStartedWithKvMetric = curIsShortMetric;
    }
  }
  flushInline();
  return lines;
}

export interface MacroRegions {
  overlayIds: number[];
  topBarIds: number[];
  leftRailIds: number[];
  mainIds: number[];
  rightRailIds: number[];
  footerIds: number[];
}

function detectVerticalRailRiver(
  side: 'left' | 'right',
  candIds: number[],
  world: CycladeWorld,
  vw: number,
): { cutX: number; startY: number } | null {
  if (vw < 900) return null;
  const baseNodes = candIds.filter((id) => {
    const a = world.nodes[id].atom;
    return a.zPlane === 0 && a.vpRect[1] >= 64 && a.vpRect[2] < vw * 0.65;
  });
  if (baseNodes.length < 8) return null;

  let best: { cutX: number; startY: number; score: number } | null = null;
  const vetoedRowLockedGaps: Array<{ x0: number; x1: number; minY: number; maxY: number }> = [];
  const vetoedRailSplits: Array<{ x0: number; x1: number; startY: number }> = [];
  for (const startY of [64, 150, 225, 290]) {
    const sub = baseNodes.filter((id) => world.nodes[id].atom.vpRect[1] >= startY);
    if (sub.length < 8) continue;

    const xIvs = sub
      .map((id) => {
        const r = world.nodes[id].atom.vpRect;
        return { id, x0: r[0], x1: r[0] + r[2], y0: r[1], y1: r[1] + r[3] };
      })
      .sort((a, b) => a.x0 - b.x0);

    let maxEnd = xIvs[0].x1;
    for (let k = 1; k < xIvs.length; k++) {
      const cur = xIvs[k];
      const gap = cur.x0 - maxEnd;
      const cutX = (maxEnd + cur.x0) * 0.5;
      const inZone = side === 'left' ? cutX >= 140 && cutX <= vw * 0.40 : cutX >= vw * 0.64 && cutX <= vw - 140;

      if (gap >= 14 && inZone) {
        const leftSide = xIvs.filter((it) => it.x1 <= cutX + 2);
        const rightSide = xIvs.filter((it) => it.x0 >= cutX - 2);
        const railSide = side === 'left' ? leftSide : rightSide;
        const mainSide = side === 'left' ? rightSide : leftSide;
        if (railSide.length >= 4 && mainSide.length >= 4) {
          const spanY = (arr: typeof xIvs) => Math.max(...arr.map((it) => it.y1)) - Math.min(...arr.map((it) => it.y0));
          const spanX = (arr: typeof xIvs) => Math.max(...arr.map((it) => it.x1)) - Math.min(...arr.map((it) => it.x0));
          const railH = spanY(railSide);
          const mainH = spanY(mainSide);
          const railW = spanX(railSide);
          const mainW = spanX(mainSide);

          const leftBoxCounts = new Map<number, number>();
          const rightBoxCounts = new Map<number, number>();
          for (const it of leftSide) {
            const b = world.nodes[it.id].atom.boiteParente;
            if (b >= 0) leftBoxCounts.set(b, (leftBoxCounts.get(b) ?? 0) + 1);
          }
          for (const it of rightSide) {
            const b = world.nodes[it.id].atom.boiteParente;
            if (b >= 0) rightBoxCounts.set(b, (rightBoxCounts.get(b) ?? 0) + 1);
          }
          let cutsSharedContainerBox = false;
          let sharedCompactRowBoxes = 0;
          for (const [b, lCnt] of leftBoxCounts.entries()) {
            const rCnt = rightBoxCounts.get(b) ?? 0;
            if (rCnt < 1) continue;
            const box = world.retina.champ.boites[b];
            if (!box) continue;
            if (lCnt >= 2 && rCnt >= 2 && box.vpRect[2] < vw * 0.88) {
              cutsSharedContainerBox = true;
              break;
            }
            // Multiple compact horizontal row containers (`h <= 140px`) spanning across `cutX`
            // indicate a row-structured table/list (even when the table spans >= 88% of viewport width
            // or column 0 contains only a single row-key node).
            if (box.vpRect[3] > 0 && box.vpRect[3] <= 140) {
              sharedCompactRowBoxes++;
              if (sharedCompactRowBoxes >= 2) {
                cutsSharedContainerBox = true;
                break;
              }
            }
          }
          const railTabularCount = railSide.filter((it) => {
            const nd = world.nodes[it.id];
            return (
              isExplicitTableNode(nd) ||
              Boolean(nd.atom.tableCell) ||
              nd.role40 === 'METRIC_VALUE'
            );
          }).length;
          const targetRegion = side === 'left' ? 'LEFT_RAIL' : 'RIGHT_RAIL';
          const railModelVotes = railSide.filter((it) => {
            const nd = world.nodes[it.id];
            return nd.region8 === targetRegion && nd.regionConf >= 0.52;
          }).length;
          const railMainStageVotes = railSide.filter(
            (it) => world.nodes[it.id].region8 === 'MAIN_STAGE',
          ).length;
          const modelVetoesRightRail =
            side === 'right' && railModelVotes === 0 && railMainStageVotes >= railSide.length * 0.70;

          const clusterDistinctYs = (arr: typeof xIvs): number[] => {
            const cys = arr.map((it) => (it.y0 + it.y1) * 0.5).sort((a, b) => a - b);
            const outY: number[] = [];
            for (const y of cys) if (!outY.length || y - outY[outY.length - 1] > 10) outY.push(y);
            return outY;
          };
          const clusterRows = (arr: typeof xIvs): Array<typeof xIvs> => {
            const sorted = [...arr].sort((a, b) => (a.y0 + a.y1) * 0.5 - (b.y0 + b.y1) * 0.5);
            const rows: Array<{ items: typeof xIvs; anchorCy: number; maxY: number }> = [];
            for (const it of sorted) {
              const cy = (it.y0 + it.y1) * 0.5;
              const last = rows[rows.length - 1];
              if (!last || (cy - last.anchorCy > 10 && it.y0 >= last.maxY - 2)) {
                rows.push({ items: [it], anchorCy: cy, maxY: it.y1 });
              } else {
                last.items.push(it);
                if (it.y1 > last.maxY) last.maxY = it.y1;
              }
            }
            return rows.map((r) => r.items);
          };
          let isRowLockedTableColumn = false;
          if (railModelVotes < railSide.length * 0.35) {
            const railRows = clusterRows(railSide);
            const mainYs = clusterDistinctYs(mainSide);
            const matchedRowList = railRows.filter((row) =>
              row.some((r) => {
                const rcy = (r.y0 + r.y1) * 0.5;
                return mainSide.some((m) => Math.abs((m.y0 + m.y1) * 0.5 - rcy) <= 5);
              }),
            );
            const matchedRows = matchedRowList.length;
            const railMinY = Math.min(...railSide.map((it) => it.y0));
            const continuesVetoedTable = vetoedRowLockedGaps.some(
              (vg) =>
                Math.min(cur.x0, vg.x1) - Math.max(maxEnd, vg.x0) >= 14 &&
                (railMinY <= vg.maxY || (matchedRows >= 2 && matchedRows === railRows.length)),
            );
            if (continuesVetoedTable) {
              isRowLockedTableColumn = true;
            } else {
              const minRows = railRows.length === 3 && railModelVotes === 0 ? 3 : 4;
              if (
                railRows.length >= minRows &&
                mainYs.length >= minRows &&
                matchedRows >= minRows &&
                (minRows === 3 ? matchedRows === 3 : matchedRows / railRows.length >= 0.65)
              ) {
                isRowLockedTableColumn = true;
                const matchedRowItems = matchedRowList.flatMap((row) =>
                  row.flatMap((r) => {
                    const rcy = (r.y0 + r.y1) * 0.5;
                    return [r, ...mainSide.filter((m) => Math.abs((m.y0 + m.y1) * 0.5 - rcy) <= 5)];
                  }),
                );
                const matchedMinY = Math.min(...matchedRowItems.map((it) => it.y0));
                const matchedMaxY = Math.max(...matchedRowItems.map((it) => it.y1));
                vetoedRowLockedGaps.push({ x0: maxEnd, x1: cur.x0, minY: matchedMinY, maxY: matchedMaxY });
              }
            }
          }
          const isMainDataSplit =
            cutsSharedContainerBox ||
            isRowLockedTableColumn ||
            modelVetoesRightRail ||
            (railTabularCount >= railSide.length * 0.25 && railModelVotes < railSide.length * 0.15);
          if (isMainDataSplit) {
            vetoedRailSplits.push({ x0: maxEnd, x1: cur.x0, startY });
          }

          let isCardGridColumn = false;
          if (side === 'right') {
            const mainHasExplicitTable = mainSide.filter((it) => isExplicitTableNode(world.nodes[it.id])).length >= 6;
            const railHasExplicitTable = railSide.filter((it) => isExplicitTableNode(world.nodes[it.id])).length >= 2;
            const mainYs = clusterDistinctYs(mainSide);
            const railYs = clusterDistinctYs(railSide);
            const mainCompactRowCount = mainYs.filter((my) => {
              const inRow = mainSide.filter((it) => Math.abs((it.y0 + it.y1) * 0.5 - my) <= 6);
              return inRow.length >= 3 && inRow.every((it) => it.y1 - it.y0 <= 32);
            }).length;
            const railMatchedMainRows = railYs.filter((ry) => mainYs.some((my) => Math.abs(my - ry) <= 5)).length;
            const railIsSidebarNextToTable =
              (mainHasExplicitTable && !railHasExplicitTable) ||
              (mainCompactRowCount >= 5 && (railYs.length === 0 || railMatchedMainRows / railYs.length < 0.45));
            if (!railIsSidebarNextToTable) {
              const mSorted = [...mainSide].sort((a, b) => a.x0 - b.x0);
              let mEnd = mSorted[0]?.x1 ?? 0;
              let internalCols = 0;
              for (let j = 1; j < mSorted.length; j++) {
                if (mSorted[j].x0 - mEnd >= 6) internalCols++;
                if (mSorted[j].x1 > mEnd) mEnd = mSorted[j].x1;
              }
              if (internalCols >= 2 && railW >= 180) isCardGridColumn = true;
            }
          }
          if (!isMainDataSplit && !isCardGridColumn && railH >= 130 && mainH >= 130 && railW < mainW * 0.68) {
            const score = gap * 2 + Math.min(railSide.length, 30) * 3 - startY * 0.12;
            if (!best || score > best.score) best = { cutX, startY, score };
          }
        }
      }
      if (cur.x1 > maxEnd) maxEnd = cur.x1;
    }
  }
  if (!best) return null;
  let maxCrossingBottom = 64;
  let maxSharedBoxBottom = 64;
  const aboveLeftBoxes = new Map<number, number>();
  const aboveRightBoxes = new Map<number, number>();
  for (const id of candIds) {
    const a = world.nodes[id].atom;
    if (a.zPlane !== 0) continue;
    const [x0, y0, w0, h0] = a.vpRect;
    const b = a.boiteParente;
    if (b >= 0) {
      const box = world.retina.champ.boites[b];
      if (box && box.vpRect[1] + box.vpRect[3] >= 64 && box.vpRect[1] < best.startY) {
        if (x0 + w0 <= best.cutX + 2) aboveLeftBoxes.set(b, (aboveLeftBoxes.get(b) ?? 0) + 1);
        else if (x0 >= best.cutX - 2) aboveRightBoxes.set(b, (aboveRightBoxes.get(b) ?? 0) + 1);
      }
    }
    if (y0 < 64) continue;
    if (x0 < best.cutX - 4 && x0 + w0 > best.cutX + 4 && y0 < best.startY) {
      maxCrossingBottom = Math.max(maxCrossingBottom, y0 + h0);
    }
  }
  for (const [b, lCnt] of aboveLeftBoxes.entries()) {
    const rCnt = aboveRightBoxes.get(b) ?? 0;
    if (rCnt < 1) continue;
    const box = world.retina.champ.boites[b];
    if (!box) continue;
    const isSharedRowOrCard =
      (box.vpRect[3] > 0 && box.vpRect[3] <= 140) ||
      (lCnt >= 2 && rCnt >= 2 && box.vpRect[2] < vw * 0.88);
    if (isSharedRowOrCard) {
      const boxBottom = box.vpRect[1] + box.vpRect[3];
      maxCrossingBottom = Math.max(maxCrossingBottom, boxBottom);
      maxSharedBoxBottom = Math.max(maxSharedBoxBottom, boxBottom);
    }
  }
  for (const vg of vetoedRowLockedGaps) {
    // Never let `startY` sit above an upper vetoed row-locked table on `best`'s rail side
    // (whether the lower gutter overlaps `vg` or sits disjointly past both columns of the upper table).
    const tableCapturedByRail = side === 'left' ? vg.x0 <= best.cutX : vg.x1 >= best.cutX;
    if (!tableCapturedByRail) continue;
    const isUpperTable =
      vg.maxY < best.startY ||
      candIds.filter((id) => {
        const a = world.nodes[id].atom;
        if (a.zPlane !== 0) return false;
        const [x0, y0, w0, h0] = a.vpRect;
        if (y0 < 64 || y0 + h0 > vg.minY + 4) return false;
        return side === 'left' ? x0 + w0 <= best.cutX + 2 : x0 >= best.cutX - 2;
      }).length < 4;
    if (isUpperTable) {
      maxCrossingBottom = Math.max(maxCrossingBottom, vg.maxY);
      maxSharedBoxBottom = Math.max(maxSharedBoxBottom, vg.maxY);
    }
  }
  const wasCutVetoedAbove = vetoedRailSplits.some(
    (vs) => vs.startY < best.startY && best.cutX >= vs.x0 - 2 && best.cutX <= vs.x1 + 2,
  );
  if (wasCutVetoedAbove) {
    for (const id of candIds) {
      const a = world.nodes[id].atom;
      if (a.zPlane !== 0) continue;
      const [x0, y0, w0, h0] = a.vpRect;
      if (y0 < 64 || y0 >= best.startY) continue;
      const onRailSide = side === 'left' ? x0 + w0 <= best.cutX + 2 : x0 >= best.cutX - 2;
      if (onRailSide) {
        maxCrossingBottom = Math.max(maxCrossingBottom, y0 + h0);
        maxSharedBoxBottom = Math.max(maxSharedBoxBottom, y0 + h0);
      }
    }
  }
  const loweredStartY = Math.min(best.startY, maxCrossingBottom + 2);
  const startY = maxSharedBoxBottom > 64 ? Math.max(loweredStartY, maxSharedBoxBottom + 8) : loweredStartY;
  if (startY > best.startY) {
    let railRem = 0;
    let mainRem = 0;
    for (const id of baseNodes) {
      const [x0, y0, w0] = world.nodes[id].atom.vpRect;
      if (y0 < startY) continue;
      if (side === 'left' ? x0 + w0 <= best.cutX + 2 : x0 >= best.cutX - 2) railRem++;
      else if (side === 'left' ? x0 >= best.cutX - 2 : x0 + w0 <= best.cutX + 2) mainRem++;
    }
    if (railRem < 4 || mainRem < 4) return null;
  }
  return { cutX: best.cutX, startY };
}

/** Loi 3 : Cohérence Spatiale des Macro-Régions (Cyclade-1 `region8` + rivières verticales 2D). */
export function partitionMacroRegions(
  inViewIds: number[],
  world: CycladeWorld,
  visibleTables: ReadonlyMap<number, VisibleTable>,
  pairs: ReadonlyMap<number, number> | undefined,
  vw: number,
  scrollY: number,
): MacroRegions {
  const overlayIds: number[] = [];
  const topBarIds: number[] = [];
  const leftRailIds: number[] = [];
  const mainIds: number[] = [];
  const rightRailIds: number[] = [];
  const footerIds: number[] = [];

  let leftRiver = detectVerticalRailRiver('left', inViewIds, world, vw);
  let rightRiver = detectVerticalRailRiver('right', inViewIds, world, vw);

  let symmetric3ColStartY: number | null = null;
  if (leftRiver && rightRiver && Math.abs(leftRiver.startY - rightRiver.startY) <= 72) {
    const wL = leftRiver.cutX;
    const wM = rightRiver.cutX - leftRiver.cutX;
    const wR = vw - rightRiver.cutX;
    if (wL >= 200 && wM >= 200 && wR >= 200 && Math.max(wL, wM, wR) / Math.min(wL, wM, wR) <= 1.48) {
      const startMin = Math.min(leftRiver.startY, rightRiver.startY) - 8;
      const lNodes = inViewIds.filter((id) => {
        const a = world.nodes[id].atom;
        return a.zPlane === 0 && a.vpRect[1] >= startMin && a.vpRect[0] + a.vpRect[2] <= leftRiver!.cutX + 2;
      });
      const mNodes = inViewIds.filter((id) => {
        const a = world.nodes[id].atom;
        return a.zPlane === 0 && a.vpRect[1] >= startMin && a.vpRect[0] >= leftRiver!.cutX - 2 && a.vpRect[0] + a.vpRect[2] <= rightRiver!.cutX + 2;
      });
      const rNodes = inViewIds.filter((id) => {
        const a = world.nodes[id].atom;
        return a.zPlane === 0 && a.vpRect[1] >= startMin && a.vpRect[0] >= rightRiver!.cutX - 2;
      });
      const lVotes = lNodes.filter((id) => world.nodes[id].region8 === 'LEFT_RAIL').length;
      const rVotes = rNodes.filter((id) => world.nodes[id].region8 === 'RIGHT_RAIL').length;
      const distinctYs = (ids: number[]) => {
        const ys = ids.map((id) => Math.round(world.nodes[id].atom.vpRect[1])).sort((a, b) => a - b);
        const outY: number[] = [];
        for (const y of ys) if (!outY.length || y - outY[outY.length - 1] > 18) outY.push(y);
        return outY;
      };
      const lYs = distinctYs(lNodes);
      const mYs = distinctYs(mNodes);
      const rYs = distinctYs(rNodes);
      const triAlignedRows = lYs.filter(
        (ly) => mYs.some((my) => Math.abs(my - ly) <= 14) && rYs.some((ry) => Math.abs(ry - ly) <= 14),
      ).length;
      if (triAlignedRows >= 2 || (lVotes < lNodes.length * 0.55 && rVotes < rNodes.length * 0.55)) {
        symmetric3ColStartY = startMin;
        leftRiver = null;
        rightRiver = null;
      }
    }
  }

  const horizTabStripYs: number[] = [];
  const tabNodes = inViewIds.filter((id) => {
    const nd = world.nodes[id];
    return nd.atom.zPlane === 0 && (nd.atom.roleAttr === 'tab' || nd.role40 === 'TAB');
  });
  for (const id of tabNodes) {
    const cy = world.nodes[id].atom.vpRect[1] + world.nodes[id].atom.vpRect[3] * 0.5;
    const row = tabNodes.filter((o) => Math.abs(world.nodes[o].atom.vpRect[1] + world.nodes[o].atom.vpRect[3] * 0.5 - cy) <= 14);
    if (row.length >= 3) {
      const minX = Math.min(...row.map((o) => world.nodes[o].atom.vpRect[0]));
      const maxX = Math.max(...row.map((o) => world.nodes[o].atom.vpRect[0] + world.nodes[o].atom.vpRect[2]));
      if (maxX - minX >= vw * 0.45 && !horizTabStripYs.some((y) => Math.abs(y - cy) <= 16)) {
        horizTabStripYs.push(cy);
      }
    }
  }
  const onHorizTabStrip = (vy: number, vhh: number) => horizTabStripYs.some((ty) => Math.abs(ty - (vy + vhh * 0.5)) <= 16);

  for (const id of inViewIds) {
    const nd = world.nodes[id];
    const [vx, vy, vww, vhh] = nd.atom.vpRect;
    if (inOverlay(nd)) {
      overlayIds.push(id);
    } else if (
      visibleTables.has(id) ||
      nd.atom.preBlockId ||
      pairs?.has(id) ||
      onHorizTabStrip(vy, vhh) ||
      (symmetric3ColStartY !== null && vy >= symmetric3ColStartY)
    ) {
      mainIds.push(id);
    } else if (
      nd.region8 === 'TOP_BAR' ||
      (toolbarGlyphs.has(nd.atom) && vy >= 0 && vy + vhh <= 58) ||
      (scrollY < 40 &&
        vy >= -4 &&
        vy + vhh <= 58 &&
        vhh <= 54 &&
        nd.role40 !== 'HEADING_MAIN' &&
        nd.role40 !== 'TABLE_CELL' &&
        nd.role40 !== 'TABLE_HEADER' &&
        nd.role40 !== 'ALERT_ERROR' &&
        nd.role40 !== 'RESULT_COUNTER' &&
        nd.role40 !== 'CARD_LINK' &&
        nd.atom.tag !== 'TD' &&
        nd.atom.tag !== 'TH' &&
        !(
          nd.regionConf >= 0.55 &&
          (nd.region8 === 'MAIN_STAGE' ||
            nd.region8 === 'LEFT_RAIL' ||
            nd.region8 === 'RIGHT_RAIL' ||
            nd.region8 === 'BOTTOM_BAR')
        ))
    ) {
      topBarIds.push(id);
    } else if (
      vw >= 900 &&
      ((nd.region8 === 'LEFT_RAIL' && nd.regionConf >= 0.52) ||
        (leftRiver &&
          !(nd.region8 === 'BOTTOM_BAR' && nd.regionConf >= 0.55) &&
          vy >= leftRiver.startY - 8 &&
          vx + vww <= leftRiver.cutX + 2 &&
          vww < vw * 0.42))
    ) {
      leftRailIds.push(id);
    } else if (
      vw >= 900 &&
      ((nd.region8 === 'RIGHT_RAIL' && nd.regionConf >= 0.52) ||
        (rightRiver &&
          !(nd.region8 === 'BOTTOM_BAR' && nd.regionConf >= 0.55) &&
          vy >= rightRiver.startY - 8 &&
          vx >= rightRiver.cutX - 2 &&
          vww < vw * 0.36))
    ) {
      rightRailIds.push(id);
    } else if (nd.region8 === 'BOTTOM_BAR') {
      footerIds.push(id);
    } else {
      mainIds.push(id);
    }
  }

  // The first line of a list can look like a bar. Its nameless icon would then stay alone in the
  // main part, above the next line, and read as the button of that one.
  const lone = mainIds.filter((id) => isNamelessIcon(world.nodes[id]));
  for (let i = topBarIds.length - 1; i >= 0 && lone.length; i--) {
    const row = topBarIds[i];
    if (lone.some((id) => isRowOf(world.nodes[row], world.nodes[id]))) mainIds.push(...topBarIds.splice(i, 1));
  }

  return { overlayIds, topBarIds, leftRailIds, mainIds, rightRailIds, footerIds };
}

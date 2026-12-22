import type { ChampPhysique } from '../retina/physics-types';
import type { LiveDomElementProbeLite, LiveDomPageProbeLite } from '../retina/live-probe';

type Match = { index: number; score: number };

/**
 * Match a probe strictly inside the document hierarchy that produced it.
 * Both the main probe and OOPIF probes walk shadow roots and same-origin child
 * iframes (tagging `frameDepth` relative to the probed document root).
 * Label edges require a physical overlap. Model inputs also allow the historical
 * near-centre fallback for controls with different visual and native boxes.
 */
export function probeCandidate(
  champ: ChampPhysique,
  el: LiveDomElementProbeLite,
  session: string | null,
  minOverlap = 0,
  oopifBase?: { minDepth: number; originX: number; originY: number },
): Match | null {
  const [x, y, w, h] = el.rect;
  const tag = el.tag.toUpperCase();
  let index = -1;
  let score = 0;
  const elDepth = el.frameDepth ?? 0;
  const targetDepth = session === null ? elDepth : (oopifBase ? oopifBase.minDepth + elDepth : -1);
  for (let i = 0; i < champ.atomes.length; i++) {
    const a = champ.atomes[i];
    if (session === null) {
      if (a.frameOrigin === 'cross-origin' || (a.frameDepth ?? 0) !== elDepth) continue;
    } else {
      if (a.frameSessionId !== session) continue;
      if (targetDepth >= 0 && (a.frameDepth ?? 0) !== targetDepth) continue;
    }
    // For OOPIFs with same-origin sub-iframes, `el.rect` already includes child-iframe
    // offset relative to the OOPIF root — add ONLY the OOPIF root's origin (never double-add!).
    const left = x + (session === null ? 0 : (oopifBase ? oopifBase.originX : (a.frameOffset?.[0] ?? 0)));
    const top = y + (session === null ? 0 : (oopifBase ? oopifBase.originY : (a.frameOffset?.[1] ?? 0)));
    const r = a.docRect;
    if (r[1] > top + h + 20 || r[1] + r[3] < top - 20 || r[0] > left + w + 20 || r[0] + r[2] < left - 20) continue;
    const iw = Math.min(r[0] + r[2], left + w) - Math.max(r[0], left);
    const ih = Math.min(r[1] + r[3], top + h) - Math.max(r[1], top);
    const intersection = iw > 0 && ih > 0 ? iw * ih : 0;
    const union = r[2] * r[3] + w * h - intersection;
    const overlap = union > 0 ? intersection / union : 0;
    if (overlap < minOverlap) continue;
    let rank = overlap;
    if (overlap < 0.25) {
      const dx = r[0] + r[2] * 0.5 - (left + w * 0.5);
      const dy = r[1] + r[3] * 0.5 - (top + h * 0.5);
      const d2 = dx * dx + dy * dy;
      if (d2 > 400) continue;
      rank = Math.max(0, 0.35 - Math.sqrt(d2) / 60);
    }
    const sameTag = a.tag.toUpperCase() === tag;
    if (sameTag) rank += 0.35;
    if (el.domName && a.domName === el.domName) rank += 0.25;
    if (el.inputType && a.inputType === el.inputType) rank += 0.15;
    // The browser rounds probe rectangles to CSS pixels. Prefer an exact native
    // control over its wrapper even when the latter has a higher raw IoU.
    if (sameTag && Math.abs(r[0] - left) <= 1 && Math.abs(r[1] - top) <= 1 &&
        Math.abs(r[2] - w) <= 1 && Math.abs(r[3] - h) <= 1 &&
        (!el.inputType || !a.inputType || el.inputType === a.inputType)) rank += 2;
    if (rank < 0.45 && !minOverlap) continue;
    if (rank > score) {
      index = i;
      score = rank;
    } else if (rank === score) {
      index = -1;
    }
  }
  return index < 0 ? null : { index, score };
}

/** A node may be the best match for both a wrapper and its child. Resolve
 * ownership before mapping label/error edges. Ties keep the snapshot state. */
export function alignProbes(
  champ: ChampPhysique,
  main?: LiveDomPageProbeLite | null,
  frames?: Map<string, LiveDomPageProbeLite> | null,
) {
  const matchedProbe = new Array<LiveDomElementProbeLite | null>(champ.atomes.length).fill(null);
  const probeKeyToAtom = new Map<number, number>();
  const oopifProbeKeyToAtom = new Map<string, Map<number, number>>();
  const oopifBases = new Map<string, { minDepth: number; originX: number; originY: number }>();
  if (!main?.elements.length && !frames?.size) return { matchedProbe, probeKeyToAtom, oopifProbeKeyToAtom, oopifBases };
  const scores = new Float64Array(matchedProbe.length);
  if (frames && frames.size > 0) {
    for (let i = 0; i < champ.atomes.length; i++) {
      const a = champ.atomes[i];
      const sid = a.frameSessionId;
      if (!sid) continue;
      const d = a.frameDepth ?? 1;
      const cur = oopifBases.get(sid);
      if (!cur || d < cur.minDepth) {
        oopifBases.set(sid, { minDepth: d, originX: a.frameOffset?.[0] ?? 0, originY: a.frameOffset?.[1] ?? 0 });
      }
    }
  }
  const assign = (probe: LiveDomPageProbeLite, session: string | null) => {
    const base = session !== null ? oopifBases.get(session) : undefined;
    for (const el of probe.elements) {
      const match = probeCandidate(champ, el, session, 0, base);
      if (!match) continue;
      const { index, score } = match;
      if (score > scores[index]) {
        scores[index] = score;
        matchedProbe[index] = el;
      } else if (score === scores[index]) {
        matchedProbe[index] = null;
      }
    }
  };
  if (main) assign(main, null);
  if (frames) {
    for (const [sid, probe] of frames) {
      if (!probe?.elements.length) continue;
      oopifProbeKeyToAtom.set(sid, new Map());
      assign(probe, sid);
    }
  }
  for (let i = 0; i < matchedProbe.length; i++) {
    const el = matchedProbe[i];
    if (!el) continue;
    const sid = champ.atomes[i].frameSessionId;
    const keys = sid === undefined ? probeKeyToAtom : oopifProbeKeyToAtom.get(sid);
    keys?.set(el.idxKey, i);
  }
  return { matchedProbe, probeKeyToAtom, oopifProbeKeyToAtom, oopifBases };
}

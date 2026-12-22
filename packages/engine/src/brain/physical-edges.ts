/**
 * Pure Physical Cross-zPlane & SPA-Aware Candidate Edge Augmentation (100% Label-Free).
 *
 * Bit-exact mirror of `ml/train/physical_edges.py`.
 * Uses ONLY verified physical/geometric indices from `nodeFeatures192 [N * 192]` (`gestalt.ts:1825-1984`)
 * and existing capture edges `(edgeSrc, edgeDst, edgeFeatures32 [E * 32])` — ZERO labels.
 */

const NODE_DIM = 192;
const EDGE_DIM = 32;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Deterministic round-half-up top-K identical to Python `np.floor(dists * 100000.0 + 0.5)`. */
function sortedTopK(dists: number[], indices: number[], k: number): number[] {
  const m = indices.length;
  if (m === 0 || k <= 0) return [];
  const order = new Array<number>(m);
  const q = new Array<number>(m);
  for (let i = 0; i < m; i++) {
    order[i] = i;
    q[i] = Math.floor(dists[i] * 100000 + 0.5);
  }
  order.sort((a, b) => q[a] - q[b] || indices[a] - indices[b]);
  const take = Math.min(k, m);
  const out = new Array<number>(take);
  for (let i = 0; i < take; i++) out[i] = indices[order[i]];
  return out;
}

export function augmentPhysicalCandidateEdges(
  numNodes: number,
  nodeFeatures192: Float32Array,
  edgeSrc: Int32Array,
  edgeDst: Int32Array,
  edgeFeatures32: Float32Array,
): { edgeSrc: Int32Array; edgeDst: Int32Array; edgeFeatures32: Float32Array } {
  const n = numNodes;
  const eBase = edgeSrc.length;
  if (n < 2) {
    return { edgeSrc, edgeDst, edgeFeatures32 };
  }

  const stride = n;
  const edgeSet = new Set<number>();
  for (let i = 0; i < eBase; i++) {
    const s = edgeSrc[i];
    const d = edgeDst[i];
    if (s >= 0 && s < n && d >= 0 && d < n && s !== d) {
      edgeSet.add(s * stride + d);
    }
  }

  // Hybrid linear-Y geometry matching Global2DRoPEAttn & Python bit-for-bit
  const cx = new Float64Array(n);
  const f1 = new Float64Array(n);
  const yLin = new Float64Array(n);
  const unclamped = new Uint8Array(n);
  const zpl = new Float32Array(n);
  const isClk = new Uint8Array(n);
  const isInput = new Uint8Array(n);
  const isBtn = new Uint8Array(n);
  const isLink = new Uint8Array(n);
  const isCtrl = new Uint8Array(n);
  const isStrongCtrl = new Uint8Array(n);
  const isDisabled = new Uint8Array(n);
  const isActionBtn = new Uint8Array(n);
  const isRed = new Uint8Array(n);
  const isTextLike = new Uint8Array(n);
  const isErrTarget = new Uint8Array(n);
  const inModal = new Uint8Array(n);
  const isSubmit = new Uint8Array(n);
  const isInvalid = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const o = i * NODE_DIM;
    cx[i] = nodeFeatures192[o];
    const f1v = nodeFeatures192[o + 1];
    f1[i] = f1v;
    const f2v = nodeFeatures192[o + 2];
    yLin[i] = (Math.exp(clamp(f2v * 10.0, 0.0, 10.5)) - 1.0) / 900.0;
    unclamped[i] = f1v > -0.99 && f1v < 4.99 ? 1 : 0;
    zpl[i] = nodeFeatures192[o + 26];

    const solid = nodeFeatures192[o + 21] > 0.5;
    const clk = nodeFeatures192[o + 31] > 0.5;
    const inp =
      nodeFeatures192[o + 33] > 0.5 ||
      nodeFeatures192[o + 36] > 0.5 ||
      nodeFeatures192[o + 37] > 0.5 ||
      nodeFeatures192[o + 167] > 0.5;
    const btn = nodeFeatures192[o + 34] > 0.5;
    const lnk = nodeFeatures192[o + 35] > 0.5;
    const dis = nodeFeatures192[o + 175] > 0.5 || nodeFeatures192[o + 176] > 0.5;
    const sub = nodeFeatures192[o + 149] > 0.5;
    const inv = nodeFeatures192[o + 174] > 0.5;
    const tab = nodeFeatures192[o + 124] > 0.5;
    const act = btn || sub || dis || (clk && solid && !lnk && !inp);
    const ctrl = clk || inp || btn || lnk;
    const strong =
      inp ||
      btn ||
      sub ||
      dis ||
      nodeFeatures192[o + 121] > 0.5 ||
      nodeFeatures192[o + 122] > 0.5 ||
      nodeFeatures192[o + 123] > 0.5 ||
      tab ||
      nodeFeatures192[o + 141] > 0.5 ||
      nodeFeatures192[o + 142] > 0.5;
    const red =
      nodeFeatures192[o + 135] > 0.5 ||
      nodeFeatures192[o + 185] > 0.35 ||
      nodeFeatures192[o + 181] > 0.35 ||
      nodeFeatures192[o + 183] > 0.35;

    isClk[i] = clk ? 1 : 0;
    isInput[i] = inp ? 1 : 0;
    isBtn[i] = btn ? 1 : 0;
    isLink[i] = lnk ? 1 : 0;
    isCtrl[i] = ctrl ? 1 : 0;
    isStrongCtrl[i] = strong ? 1 : 0;
    isDisabled[i] = dis ? 1 : 0;
    isActionBtn[i] = act ? 1 : 0;
    isRed[i] = red ? 1 : 0;
    isTextLike[i] = !btn && !inp && !lnk ? 1 : 0;
    isErrTarget[i] = strong ? 1 : 0;
    inModal[i] = nodeFeatures192[o + 191] > 0.5 ? 1 : 0;
    isSubmit[i] = sub ? 1 : 0;
    isInvalid[i] = inv ? 1 : 0;
  }

  const dxOf = (s: number, d: number) => cx[d] - cx[s];
  const dyOf = (s: number, d: number) => (unclamped[s] && unclamped[d] ? f1[d] - f1[s] : yLin[d] - yLin[s]);
  const distOf = (s: number, d: number) => (s === d ? 999.0 : Math.hypot(dxOf(s, d), dyOf(s, d)));

  // Union-find on existing sameForm edges (`ef[24] > 0.5`)
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (let i = 0; i < eBase; i++) {
    if (edgeFeatures32[i * EDGE_DIM + 24] > 0.5) {
      const s = edgeSrc[i];
      const d = edgeDst[i];
      if (s >= 0 && s < n && d >= 0 && d < n) {
        const rs = find(s);
        const rd = find(d);
        if (rs !== rd) {
          if (rs < rd) parent[rd] = rs;
          else parent[rs] = rd;
        }
      }
    }
  }
  const formRoot = new Int32Array(n);
  const formGroups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    formRoot[i] = r;
    let grp = formGroups.get(r);
    if (!grp) {
      grp = [];
      formGroups.set(r, grp);
    }
    grp.push(i);
  }

  const addSrc: number[] = [];
  const addDst: number[] = [];
  const addEf: number[] = [];

  const addEdge = (s: number, d: number, forceSameForm = false) => {
    if (s === d) return;
    const pk = s * stride + d;
    if (edgeSet.has(pk)) return;
    edgeSet.add(pk);
    const dx = dxOf(s, d);
    const dy = dyOf(s, d);
    const dist = Math.hypot(dx, dy);
    const sameZ = Math.abs(zpl[s] - zpl[d]) < 0.05 ? 1 : 0;
    const sameF = forceSameForm || (formRoot[s] === formRoot[d] && (formGroups.get(formRoot[s])?.length ?? 0) >= 2);

    addSrc.push(s);
    addDst.push(d);
    const base = addEf.length;
    for (let k = 0; k < EDGE_DIM; k++) addEf.push(0);
    addEf[base + 10] = clamp(dx, -1.0, 1.0);
    addEf[base + 11] = clamp(dy, -1.0, 1.0);
    addEf[base + 12] = Math.min(1.0, dist);
    addEf[base + 14] = sameZ;
    addEf[base + 15] = Math.abs(dx) < 0.02 ? 1 : 0;
    addEf[base + 16] = Math.abs(dy) < 0.02 ? 1 : 0;
    addEf[base + 24] = sameF ? 1 : 0;
    addEf[base + 25] = inModal[s] && inModal[d] && sameZ > 0.5 ? 1 : 0;
    addEf[base + 28] = isDisabled[d];
    addEf[base + 29] = isInput[s];
    addEf[base + 30] = isSubmit[d];
    addEf[base + 31] = isInvalid[d];
  };

  // Rule 0: sameForm closure (sorted by rootId for exact Python parity)
  const formRootsSorted = Array.from(formGroups.keys()).sort((a, b) => a - b);
  for (const rootId of formRootsSorted) {
    const mems = formGroups.get(rootId)!;
    if (mems.length < 2 || mems.length > 64) continue;
    const fBtns: number[] = [];
    for (const m of mems) if (isActionBtn[m]) fBtns.push(m);
    if (fBtns.length === 0) continue;
    for (const s of mems) {
      if (!isCtrl[s]) continue;
      const dists: number[] = [];
      const idxs: number[] = [];
      for (const b of fBtns) {
        if (b === s) continue;
        dists.push(distOf(s, b));
        idxs.push(b);
      }
      for (const b of sortedTopK(dists, idxs, 4)) {
        addEdge(s, b, true);
        addEdge(b, s, true);
      }
    }
  }

  const ctrlIds: number[] = [];
  const nonLinkCtrlIds: number[] = [];
  const btnIds: number[] = [];
  const textLikeIds: number[] = [];
  const errTargetIds: number[] = [];
  const redIds: number[] = [];
  const zLow: number[] = [];
  const zHigh: number[] = [];
  for (let i = 0; i < n; i++) {
    if (isCtrl[i]) {
      ctrlIds.push(i);
      if (!isLink[i]) nonLinkCtrlIds.push(i);
    }
    if (isActionBtn[i]) btnIds.push(i);
    if (isTextLike[i]) textLikeIds.push(i);
    if (isErrTarget[i]) errTargetIds.push(i);
    if (isRed[i] && redIds.length < 30) redIds.push(i);
    if (zpl[i] < 0.05) zLow.push(i);
    else zHigh.push(i);
  }

  // Rule 1: SPA action-button reach (non-link controls -> <= 6 nearest action/disabled buttons, dist <= 0.85)
  if (btnIds.length > 0) {
    for (const s of nonLinkCtrlIds) {
      const dists: number[] = [];
      const idxs: number[] = [];
      for (const b of btnIds) {
        if (b === s) continue;
        const dd = distOf(s, b);
        if (dd <= 0.85) {
          dists.push(dd);
          idxs.push(b);
        }
      }
      for (const b of sortedTopK(dists, idxs, 6)) addEdge(s, b);
    }
  }

  // Rule 2: Local causal fanout (incl. revealed non-ctrl div/li/span!)
  for (const s of ctrlIds) {
    let kLim: number;
    let rLim: number;
    if (isStrongCtrl[s]) {
      kLim = 12;
      rLim = 0.45;
    } else if (!isLink[s]) {
      kLim = 6;
      rLim = 0.35;
    } else {
      kLim = 1;
      rLim = 0.22;
    }
    const dists: number[] = [];
    const idxs: number[] = [];
    for (let d = 0; d < n; d++) {
      if (d === s) continue;
      const dd = distOf(s, d);
      if (dd <= rLim) {
        dists.push(dd);
        idxs.push(d);
      }
    }
    for (const d of sortedTopK(dists, idxs, kLim)) addEdge(s, d);
  }

  // Rule 3: Cross-zPlane popover / dropdown / sticky-toolbar bridge (<= 6, dist <= 0.60)
  if (zLow.length > 0 && zHigh.length > 0) {
    for (const [srcGrp, dstGrp] of [
      [zLow, zHigh],
      [zHigh, zLow],
    ] as const) {
      for (const s of srcGrp) {
        if (!(isStrongCtrl[s] || (isClk[s] && !isLink[s]))) continue;
        const dists: number[] = [];
        const idxs: number[] = [];
        for (const d of dstGrp) {
          const dd = distOf(s, d);
          if (dd <= 0.60) {
            dists.push(dd);
            idxs.push(d);
          }
        }
        for (const d of sortedTopK(dists, idxs, 6)) {
          addEdge(s, d);
          addEdge(d, s);
        }
      }
    }
  }

  // Rule 4: Alert / nearby text -> form controls & interactive triggers (ERROR_OF_CONTROL)
  if (textLikeIds.length > 0) {
    for (const c of errTargetIds) {
      const dists: number[] = [];
      const idxs: number[] = [];
      for (const nc of textLikeIds) {
        if (nc === c) continue;
        const dd = distOf(c, nc);
        if (dd <= 0.26) {
          dists.push(dd);
          idxs.push(nc);
        }
      }
      for (const nc of sortedTopK(dists, idxs, 6)) addEdge(nc, c);
    }
  }
  if (errTargetIds.length > 0) {
    for (const r of redIds) {
      const dists: number[] = [];
      const idxs: number[] = [];
      for (const c of errTargetIds) {
        if (c === r) continue;
        const dd = distOf(r, c);
        if (dd <= 0.70) {
          dists.push(dd);
          idxs.push(c);
        }
      }
      for (const c of sortedTopK(dists, idxs, 4)) addEdge(r, c);
    }
  }

  const nAdd = addSrc.length;
  if (nAdd === 0) {
    return { edgeSrc, edgeDst, edgeFeatures32 };
  }

  const outSrc = new Int32Array(eBase + nAdd);
  const outDst = new Int32Array(eBase + nAdd);
  const outEf = new Float32Array((eBase + nAdd) * EDGE_DIM);
  outSrc.set(edgeSrc, 0);
  outDst.set(edgeDst, 0);
  if (eBase > 0) outEf.set(edgeFeatures32.subarray(0, eBase * EDGE_DIM), 0);
  for (let i = 0; i < nAdd; i++) {
    outSrc[eBase + i] = addSrc[i];
    outDst[eBase + i] = addDst[i];
  }
  outEf.set(addEf, eBase * EDGE_DIM);
  return { edgeSrc: outSrc, edgeDst: outDst, edgeFeatures32: outEf };
}

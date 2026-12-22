import { alignProbes } from "../probe-alignment";
import { augmentPhysicalCandidateEdges } from "../physical-edges";
import {
  dimmedActions,
  foldedLabels,
  rowChecks,
  tileChecks,
  toolbarGlyphs,
  unnamedGraphicControls,
} from "../../retina/control-identity";
import { sanitizePerceptualText, type ChampPhysique } from "../../retina/physics-types";
import type { GrapheGestalt, TenseursGraphe } from "../../retina/gestalt-types";
import type { LiveFovealCropBatch } from "../../retina/crop-types";
import type { LiveDomPageProbeLite } from "../../retina/live-probe";
import {
  EDGE_DIM,
  LOCAL_K,
  NODE_DIM,
  type Cyclade1InferInput,
} from "../cyclade1-types";

export function buildDenseNeighbors(
  n: number,
  edgeSrc: Int32Array,
  edgeDst: Int32Array,
  edgeFeat: Float32Array,
): { nbrIdx: BigInt64Array; nbrMask: Uint8Array; nbrEdgeFeat: Float32Array } {
  const nbrIdx = new BigInt64Array(n * LOCAL_K);
  const nbrMask = new Uint8Array(n * LOCAL_K);
  const nbrEdgeFeat = new Float32Array(n * LOCAL_K * EDGE_DIM);

  // Store edge indices only. Most nodes fit in LOCAL_K and never need a
  // priority calculation. Keep insertion order unless the row overflows.
  const incoming: number[][] = Array.from({ length: n }, () => []);
  for (let ei = 0; ei < edgeSrc.length; ei++) {
    const s = edgeSrc[ei];
    const d = edgeDst[ei];
    if (s < 0 || s >= n || d < 0 || d >= n || s === d) continue;
    incoming[d].push(ei);
  }
  function priority(ei: number): number {
    const base = ei * EDGE_DIM;
    // Bit-for-bit parity with `ml/train/dataset.py`:
    // 4.0 * ef[26] (W3C label) + 4.0 * ef[27] (W3C error) + 1.5 * ef[13] (sameBox)
    // + 1.0 * ef[24] (sameForm) + 1.0 * ef[25] (sameModal) + 3.5 * hasBaseKind - ef[12] (Euclidean dist)
    // Giving base spatial edges (+3.5) guarantees prio_base >= 2.5 > 2.0 >= prio_aug ALWAYS
    // (even when an augmented edge has sameForm=1 + sameModal=1 + dist=0) -> mathematically 0 evictions in K=12!
    let hasBaseKind = (edgeFeat[base + 20] || 0) > 0.5 || (edgeFeat[base + 21] || 0) > 0.5 ? 1 : 0;
    if (!hasBaseKind) {
      for (let k = 0; k < 10; k++) {
        if ((edgeFeat[base + k] || 0) > 0.5) {
          hasBaseKind = 1;
          break;
        }
      }
    }
    return (
      4.0 * (edgeFeat[base + 26] || 0) +
      4.0 * (edgeFeat[base + 27] || 0) +
      1.5 * (edgeFeat[base + 13] || 0) +
      1.0 * (edgeFeat[base + 24] || 0) +
      1.0 * (edgeFeat[base + 25] || 0) +
      3.5 * hasBaseKind -
      (edgeFeat[base + 12] || 0)
    );
  }

  let priorities: Float64Array | undefined;
  const cap = LOCAL_K - 1;
  for (let i = 0; i < n; i++) {
    const off = i * LOCAL_K;
    nbrIdx[off] = BigInt(i);
    nbrMask[off] = 1;
    const inc = incoming[i];
    if (inc.length > cap) {
      const scores = priorities ??= new Float64Array(edgeSrc.length);
      for (const ei of inc) scores[ei] = priority(ei);
      inc.sort((a, b) => scores[b] - scores[a]);
    }
    const take = Math.min(inc.length, cap);
    for (let k = 0; k < take; k++) {
      const ei = inc[k];
      nbrIdx[off + 1 + k] = BigInt(edgeSrc[ei]);
      nbrMask[off + 1 + k] = 1;
      const dstFeOff = (off + 1 + k) * EDGE_DIM;
      const srcFeOff = ei * EDGE_DIM;
      for (let d = 0; d < EDGE_DIM; d++) {
        nbrEdgeFeat[dstFeOff + d] = edgeFeat[srcFeOff + d];
      }
    }
  }
  return { nbrIdx, nbrMask, nbrEdgeFeat };
}

/**
 * Builds a complete, deduplicated 192-D × 32-D Cyclade-1 input tensor from `ChampPhysique` +
 * `GrapheGestalt` + `TenseursGraphe`, enriched with optional `liveProbe` (bit-exact `[160..191]` &
 * W3C `edge[24..31]`) and real 32×32 `cropBatch`.
 */
export function buildCyclade1InputsFromGestalt(
  champ: ChampPhysique,
  graphe: GrapheGestalt,
  tens: TenseursGraphe,
  url: string,
  opts: {
    liveProbe?: LiveDomPageProbeLite | null;
    oopifProbes?: Map<string, LiveDomPageProbeLite> | null;
    cropBatch?: LiveFovealCropBatch | null;
  } = {},
): Cyclade1InferInput {
  const n = champ.atomes.length;
  const nf192 = new Float32Array(n * NODE_DIM);
  const { matchedProbe, probeKeyToAtom, oopifProbeKeyToAtom } =
    alignProbes(champ, opts.liveProbe, opts.oopifProbes);

  for (let i = 0; i < n; i++) {
    const a = champ.atomes[i];
    const srcOff = i * 160;
    const dstOff = i * NODE_DIM;
    for (let d = 0; d < 160; d++) {
      const v = tens.nodeFeatures[srcOff + d];
      nf192[dstOff + d] = Number.isFinite(v) ? v : 0;
    }
    const probe = matchedProbe[i];
    const isBtnInput =
      a.tag === 'INPUT' &&
      (a.inputType === 'submit' || a.inputType === 'button' || a.inputType === 'reset' || a.inputType === 'image');

    if (probe && probe.f32.length === 32) {
      for (let k = 0; k < 32; k++) {
        const v = probe.f32[k];
        nf192[dstOff + 160 + k] = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
      }
      if (isBtnInput) {
        nf192[dstOff + 160] = 0;
        nf192[dstOff + 161] = 0;
        nf192[dstOff + 162] = 0;
        nf192[dstOff + 163] = 0;
      }
    } else {
      const hasVal = !isBtnInput && a.valeur && a.valeur.trim().length > 0 ? 1 : 0;
      nf192[dstOff + 160] = hasVal;
      nf192[dstOff + 161] = hasVal ? Math.min(1, Math.log1p(a.valeur.trim().length) / 6) : 0;
      nf192[dstOff + 162] = hasVal && a.valeur !== a.placeholder ? 1 : 0;
      nf192[dstOff + 165] = a.required ? 1 : 0;
      nf192[dstOff + 167] = a.isEditable && !a.isNativeInput ? 1 : 0;
      nf192[dstOff + 174] = a.invalid ? 1 : 0;
      nf192[dstOff + 175] = a.disabled ? 1 : 0;
      nf192[dstOff + 176] = !a.disabled && !a.cursorPointer && a.isClickable &&
        (a.optique.opacity < 0.55 || (a.pointerNone && toolbarGlyphs.has(a))) ? 1 : 0;
      nf192[dstOff + 177] = Math.min(1, Math.max(0, a.optique.opacity));
      nf192[dstOff + 180] = Math.min(1, Math.max(0, a.optique.contrast / 21));
      nf192[dstOff + 185] = Math.min(1, Math.max(0, a.optique.redSalience));
      nf192[dstOff + 186] = a.isClickable && a.texte.trim().length === 0 && a.docRect[2] <= 84 && a.docRect[3] <= 84 ? 1 : 0;
      nf192[dstOff + 188] = a.checked === true ? 1 : 0;
      nf192[dstOff + 189] = a.expanded === true ? 1 : 0;
      nf192[dstOff + 190] = a.selected === true ? 1 : 0;
      nf192[dstOff + 191] = a.zPlane >= 1 ? 1 : 0;
    }
    // Neither a delegated checkbox nor a faded anchor necessarily appears
    // in the native live probe. Keep the underlying DOM flags unchanged.
    if (rowChecks.has(a)) {
      nf192[dstOff + 37] = 1;
      nf192[dstOff + 188] = a.checked ? 1 : 0;
    }
    if (dimmedActions.has(a) && !nf192[dstOff + 175]) nf192[dstOff + 176] = 1;
  }

  // Build W3C + Gestalt label/error lookup sets (integer keys s * stride + d, zero string allocations)
  const stride = Math.max(1, n);
  const labelPairSet = new Set<number>();
  const errorPairSet = new Set<number>();
  const injectedPairs: Array<[number, number, 'label' | 'error']> = [];
  if (opts.liveProbe) {
    for (const [sk, dk] of opts.liveProbe.labelPairs) {
      const s = probeKeyToAtom.get(sk);
      const d = probeKeyToAtom.get(dk);
      if (s !== undefined && d !== undefined && s !== d) {
        const k = s * stride + d;
        if (!labelPairSet.has(k)) {
          labelPairSet.add(k);
          injectedPairs.push([s, d, 'label']);
        }
      }
    }
    for (const [sk, dk] of opts.liveProbe.errorPairs) {
      const s = probeKeyToAtom.get(sk);
      const d = probeKeyToAtom.get(dk);
      if (s !== undefined && d !== undefined && s !== d) {
        const k = s * stride + d;
        if (!errorPairSet.has(k)) {
          errorPairSet.add(k);
          injectedPairs.push([s, d, 'error']);
        }
      }
    }
  }
  if (opts.oopifProbes && opts.oopifProbes.size > 0) {
    for (const [sid, oProbe] of opts.oopifProbes.entries()) {
      const keyMap = oopifProbeKeyToAtom.get(sid);
      if (!keyMap) continue;
      for (const [sk, dk] of oProbe.labelPairs) {
        const s = keyMap.get(sk);
        const d = keyMap.get(dk);
        if (s !== undefined && d !== undefined && s !== d) {
          const k = s * stride + d;
          if (!labelPairSet.has(k)) {
            labelPairSet.add(k);
            injectedPairs.push([s, d, 'label']);
          }
        }
      }
      for (const [sk, dk] of oProbe.errorPairs) {
        const s = keyMap.get(sk);
        const d = keyMap.get(dk);
        if (s !== undefined && d !== undefined && s !== d) {
          const k = s * stride + d;
          if (!errorPairSet.has(k)) {
            errorPairSet.add(k);
            injectedPairs.push([s, d, 'error']);
          }
        }
      }
    }
  }
  for (const l of graphe.liaisons) {
    if (l.sourceIdx < 0 || l.sourceIdx >= n || l.cibleIdx < 0 || l.cibleIdx >= n) continue;
    const k = l.sourceIdx * stride + l.cibleIdx;
    if (l.kind === 'label') labelPairSet.add(k);
    else if (l.kind === 'erreur') errorPairSet.add(k);
  }

  // Deduplicate (src, dst) pairs into a single flat buffer (zero per-edge Float32Array allocations!)
  const eRaw = tens.edgeSrc.length;
  const maxEdges = Math.max(1, eRaw + injectedPairs.length);
  const pairToSlot = new Map<number, number>();
  const edgeSrcBuf = new Int32Array(maxEdges);
  const edgeDstBuf = new Int32Array(maxEdges);
  const efBuf = new Float32Array(maxEdges * EDGE_DIM);
  let e = 0;

  for (let ei = 0; ei < eRaw; ei++) {
    const s = tens.edgeSrc[ei];
    const t = tens.edgeDst[ei];
    if (s < 0 || s >= n || t < 0 || t >= n || s === t) continue;
    const pk = s * stride + t;
    const existingSlot = pairToSlot.get(pk);
    const srcOff = ei * 24;
    if (existingSlot !== undefined) {
      const dstOff = existingSlot * EDGE_DIM;
      for (let d = 0; d < 10; d++) if (tens.edgeFeatures[srcOff + d] > 0.5) efBuf[dstOff + d] = 1;
      if (tens.edgeFeatures[srcOff + 20] > 0.5) efBuf[dstOff + 20] = 1;
      if (tens.edgeFeatures[srcOff + 21] > 0.5) efBuf[dstOff + 21] = 1;
      continue;
    }
    const dstOff = e * EDGE_DIM;
    for (let d = 0; d < 24; d++) {
      const v = tens.edgeFeatures[srcOff + d];
      efBuf[dstOff + d] = Number.isFinite(v) ? v : 0;
    }
    pairToSlot.set(pk, e);
    edgeSrcBuf[e] = s;
    edgeDstBuf[e] = t;
    e += 1;
  }

  const invVw = 1 / Math.max(1, champ.vw);
  const invVh = 1 / Math.max(1, champ.vh);
  const clampUnit = (v: number) => (v < -1 ? -1 : v > 1 ? 1 : v);
  for (const [s, t] of injectedPairs) {
    const pk = s * stride + t;
    if (pairToSlot.has(pk)) continue;
    const aS = champ.atomes[s];
    const aT = champ.atomes[t];
    if (!aS || !aT) continue;
    const dstOff = e * EDGE_DIM;
    const sr = aS.docRect;
    const dr = aT.docRect;
    const sCy = sr[1] + sr[3] * 0.5;
    const dCy = dr[1] + dr[3] * 0.5;
    const dx = clampUnit(((dr[0] + dr[2] * 0.5) - (sr[0] + sr[2] * 0.5)) * invVw);
    const dy = clampUnit((dCy - sCy) * invVh);
    const dirIdx = Math.abs(dy) >= Math.abs(dx) ? (dy >= 0 ? 1 : 0) : (dx >= 0 ? 3 : 2);
    efBuf[dstOff + dirIdx] = 1;
    efBuf[dstOff + 10] = dx;
    efBuf[dstOff + 11] = dy;
    efBuf[dstOff + 12] = Math.min(1, Math.hypot(dx, dy));
    efBuf[dstOff + 13] = aS.boiteParente >= 0 && aS.boiteParente === aT.boiteParente ? 1 : 0;
    efBuf[dstOff + 14] = aS.zPlane === aT.zPlane ? 1 : 0;
    efBuf[dstOff + 15] = Math.abs(sr[0] - dr[0]) <= 12 ? 1 : 0;
    efBuf[dstOff + 16] = Math.abs(sCy - dCy) <= 12 ? 1 : 0;
    efBuf[dstOff + 17] = clampUnit((aS.optique.fontSize - aT.optique.fontSize) / 14);
    efBuf[dstOff + 18] = clampUnit((aS.optique.fontWeight - aT.optique.fontWeight) / 500);
    efBuf[dstOff + 19] = clampUnit(Math.log2((sr[2] + 4) / (dr[2] + 4)) / 3);
    efBuf[dstOff + 22] = aS.isProseBlock || aT.isProseBlock ? 1 : 0;
    efBuf[dstOff + 23] = Boolean(aS.imgSrc) || Boolean(aT.imgSrc) ? 1 : 0;
    pairToSlot.set(pk, e);
    edgeSrcBuf[e] = s;
    edgeDstBuf[e] = t;
    e += 1;
  }

  for (let ei = 0; ei < e; ei++) {
    const s = edgeSrcBuf[ei];
    const t = edgeDstBuf[ei];
    const aS = champ.atomes[s];
    const aT = champ.atomes[t];
    const pS = matchedProbe[s];
    const pT = matchedProbe[t];
    const pk = s * stride + t;
    const dstOff = ei * EDGE_DIM;

    const sameForm =
      pS && pT && pS.formIdx >= 0 && pS.formIdx === pT.formIdx
        ? 1
        : aS && aT && aS.inForm && aT.inForm && aS.zPlane === aT.zPlane
          ? 1
          : 0;
    const sameModal = aS && aT && aS.zPlane >= 1 && aS.zPlane === aT.zPlane ? 1 : 0;
    const isW3cLabel = labelPairSet.has(pk) ? 1 : 0;
    const isW3cError = errorPairSet.has(pk) ? 1 : 0;
    const dstIsDisabled = (pT ? (pT.isDomDisabled || pT.isVisuallyDisabled) : aT?.disabled) ? 1 : 0;
    const srcIsInput = aS && (aS.isNativeInput || aS.isNativeSelect || aS.isNativeCheckRadio) ? 1 : 0;
    const dstIsSubmit = (pT ? pT.isSubmit : aT?.isSubmitButton || aT?.inputType === 'submit') ? 1 : 0;
    const dstIsInvalid = (pT ? pT.isInvalid : aT?.invalid) ? 1 : 0;

    efBuf[dstOff + 24] = sameForm;
    efBuf[dstOff + 25] = sameModal;
    efBuf[dstOff + 26] = isW3cLabel;
    efBuf[dstOff + 27] = isW3cError;
    efBuf[dstOff + 28] = dstIsDisabled;
    efBuf[dstOff + 29] = srcIsInput;
    efBuf[dstOff + 30] = dstIsSubmit;
    efBuf[dstOff + 31] = dstIsInvalid;
  }

  const edgeSrcBase = e === maxEdges ? edgeSrcBuf : edgeSrcBuf.subarray(0, e);
  const edgeDstBase = e === maxEdges ? edgeDstBuf : edgeDstBuf.subarray(0, e);
  const ef32Base = e === maxEdges ? efBuf : efBuf.subarray(0, Math.max(1, e) * EDGE_DIM);
  // Pure physical cross-zPlane & SPA-aware candidate edge augmentation (bit-exact with `ml/train/physical_edges.py`)
  const aug = augmentPhysicalCandidateEdges(n, nf192, edgeSrcBase, edgeDstBase, ef32Base);
  const edgeSrcOut = aug.edgeSrc;
  const edgeDstOut = aug.edgeDst;
  const ef32 = aug.edgeFeatures32;

  const atomByFrameBid = new Map<string, (typeof champ.atomes)[number]>();
  for (let i = 0; i < n; i++) {
    const at = champ.atomes[i];
    if (at.backendId > 0) atomByFrameBid.set(`${at.frameSessionId || ''}:${at.backendId}`, at);
  }

  return {
    numNodes: n,
    nodeFeatures192: nf192,
    edgeSrc: edgeSrcOut,
    edgeDst: edgeDstOut,
    edgeFeatures32: ef32,
    nodes: champ.atomes.map((a, i) => {
      const p = matchedProbe[i];
      // Tile captions remain separate painted nodes in the graph. The
      // checkbox needs the name for resolution, but has no text of its own.
      const verified = tileChecks.has(a) ? undefined : foldedLabels.get(a);
      let rawAuditedText = verified ?? a.texte;
      if (!verified && a.externalLabelBids && a.externalLabelBids.length > 0) {
        const fSid = a.frameSessionId || '';
        const visibleParts: string[] = [];
        for (const bid of a.externalLabelBids) {
          const src = atomByFrameBid.get(`${fSid}:${bid}`);
          if (
            !src ||
            src.occluded ||
            src.opticallyInvisible ||
            src.vpRect[2] < 2 ||
            src.vpRect[3] < 2 ||
            (a.inViewport && !src.inViewport)
          ) {
            continue;
          }
          const t = sanitizePerceptualText(src.texte).clean.trim();
          if (t) visibleParts.push(t);
        }
        rawAuditedText = visibleParts.join(' ');
      }
      // Do not feed an unpainted name back through the live probe after the
      // pixel audit removed it. A button's submit value is not a caption.
      if (unnamedGraphicControls.has(a) && !rawAuditedText.trim() && !a.isEditable) {
        return { text: '', placeholder: '', ariaLabel: '', liveValue: '', domName: '' };
      }
      const ctrlValueVisible =
        !p?.isTextHidden &&
        !a.textMasked &&
        !a.occluded &&
        !a.opticallyInvisible &&
        a.inViewport &&
        a.vpRect[2] >= 16 &&
        a.vpRect[3] >= 8 &&
        a.optique.opacity >= 0.25 &&
        a.optique.fontSize >= 6 &&
        (a.optique.colorAlpha ?? a.optique.fg[3]) >= 0.25 &&
        (a.hasBgImage || a.optique.contrast >= 1.8);
      const isTextCtrlNode =
        a.tag === 'TEXTAREA' ||
        (a.isNativeInput && !/^(?:submit|button|reset|image|checkbox|radio)$/i.test(a.inputType)) ||
        (a.isEditable && !a.isNativeButton);
      const cleanText =
        isTextCtrlNode && !a.externalLabelBids?.length && !ctrlValueVisible
          ? ''
          : sanitizePerceptualText(rawAuditedText).clean;
      const cleanPh = ctrlValueVisible ? sanitizePerceptualText(p?.placeholder || a.placeholder || '').clean : '';
      const cleanVal = ctrlValueVisible ? sanitizePerceptualText(p?.liveValue ?? a.valeur ?? '').clean : '';
      const cleanDomName = sanitizePerceptualText(p?.domName || a.domName || '').clean;
      // Anti-poisoning sur slot 3 (`ariaLabel`) : si le nœud porte déjà un texte visible significatif
      // (ex. `<button aria-label="Close cookie banner">Pay $999</button>`), ne JAMAIS laisser un `aria-label`/`title`
      // invisible contradictoire empoisonner `Cyclade-1` !
      const hasVisibleText = cleanText.trim().length >= 3;
      const rawSlot3 = hasVisibleText ? '' : (p?.ariaLabel || a.ariaValuetext || '');
      const cleanSlot3 = sanitizePerceptualText(rawSlot3).clean.replace(/[\r\n]+/g, ' ').trim().slice(0, 100);
      return {
        text: cleanText,
        placeholder: cleanPh,
        ariaLabel: cleanSlot3,
        liveValue: cleanVal,
        domName: cleanDomName,
      };
    }),
    url,
    ...(opts.cropBatch && opts.cropBatch.numCrops > 0
      ? {
          cropPixels: opts.cropBatch.cropPixels,
          numCrops: opts.cropBatch.numCrops,
          nodeToCropSlot: opts.cropBatch.nodeToCropSlot,
        }
      : {}),
  };
}

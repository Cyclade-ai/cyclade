import type {
  Cyclade1InferInput,
  Cyclade1Perception,
} from './cyclade1-types';
import type { Cyclade1OnnxEngine } from './cyclade1/engine';
import { cosineVec } from './cyclade1/similarity-guard';
import type { CycladeNode } from './world-types';
import { iconShapes, supportedShape, type IconShape } from '../retina/icon-shape';

// Similarities are not probabilities. Require two sources of support for
// a suggestion. No combination confirms the effect of clicking a button.
const MIN_SUPPORT = 0.45;
const MIN_SHAPE_SUPPORT = 0.34;
type Vote = ReturnType<Cyclade1OnnxEngine['classifyIcon256']>;
interface Evidence {
  vote: Vote;
  embedding: Float32Array;
}
const checked = new WeakMap<Cyclade1Perception, ReadonlyMap<number, Evidence>>();

/** Recheck a translated query against the same crops that supplied its name.
 * The runner-up can come from either polarity. Keep only the selected crop
 * vectors, never the second graph or its temporal state. */
export function alternateIconMatch(
  engine: Cyclade1OnnxEngine,
  perception: Cyclade1Perception,
  query: string,
  target: CycladeNode,
  eligible: Set<CycladeNode>,
  primary: readonly { idx: number; score: number }[],
): boolean {
  const support = checked.get(perception);
  const name = target.iconShapeMatch ?? target.iconConcept;
  if (!support || !name || support.get(target.idx)?.vote?.concept !== name) return false;
  const vector = engine.encodeText256(query);
  if (!vector) return false;
  let score = -1;
  let competitor = primary.find((hit) => hit.idx !== target.idx)?.score ?? -1;
  for (const n of eligible) {
    const item = support.get(n.idx);
    if (!item || item.embedding.length !== 256) continue;
    const similarity = cosineVec(vector, 0, item.embedding, 0, 256);
    if (n === target) score = similarity;
    else competitor = Math.max(competitor, similarity);
  }
  return score >= 0.36 && score - competitor > 0.04;
}

function distinct(shape?: IconShape | null): shape is IconShape {
  // A lens isolated from a circular background requires both neural votes.
  return !!shape && !shape.isolatedLens && shape.score >= 0.94 && shape.margin >= 0.06;
}

function supportsPrimary(shape: IconShape | null | undefined, concept?: string): boolean {
  // An unavailable comparison (e.g. a wide control) can still use both
  // neural votes. A blank interior or a conflicting outline vetoes them.
  return (
    shape === undefined ||
    (!!shape && shape.concept === concept && supportedShape(shape))
  );
}

function combine(n: CycladeNode, other: Vote, shape?: IconShape | null) {
  if (shape === null) return;
  const primary = (n.iconScore ?? 0) >= MIN_SUPPORT ? n.iconConcept : undefined;
  if (primary && primary === other?.concept && other.score >= MIN_SUPPORT) {
    if (supportsPrimary(shape, primary)) {
      n.iconConsistent = true;
      if (shape && shape.concept === primary && supportedShape(shape)) n.iconShapeMatch = shape.concept;
    }
    return;
  }
  const confirmedStroke = !!shape?.crossedStrokes && supportedShape(shape) &&
    primary === shape.concept && (n.iconScore ?? 0) >= 0.55 && (other?.score ?? 0) < MIN_SUPPORT;
  if (!shape || (!confirmedStroke && !distinct(shape))) return;
  // A strong disagreement or a possible destructive action vetoes recovery.
  const opposes = (concept?: string, score = 0) =>
    concept !== shape.concept && (score >= 0.55 || concept === 'delete');
  if (opposes(n.iconConcept, n.iconScore) || opposes(other?.concept, other?.score)) return;
  if (
    (n.iconConcept === shape.concept && (n.iconScore ?? 0) >= MIN_SHAPE_SUPPORT) ||
    other?.concept === shape.concept
  )
    n.iconShapeMatch = shape.concept;
}

/** Verify the suggestions as a batch, never once per icon. The second pass is
 * advisory only. Its role, causal, temporal and guard predictions are discarded. */
export async function checkIconSuggestions(
  engine: Cyclade1OnnxEngine,
  input: Cyclade1InferInput,
  perception: Cyclade1Perception,
  previous: Cyclade1Perception | null,
  nodes: CycladeNode[],
  labelOf: (idx: number) => string,
): Promise<number> {
  const { cropPixels, nodeToCropSlot } = input;
  if (!cropPixels || !nodeToCropSlot) return 0;
  const shapes = iconShapes.get(cropPixels);
  const shapeAt = (idx: number) => shapes?.[nodeToCropSlot[idx] - 1];
  const candidates = nodes.filter(
    ({ atom: a, interactive, idx, iconScore, iconConcept }) =>
      interactive &&
      a.inViewport &&
      !a.occluded &&
      !a.opticallyInvisible &&
      !a.pointerNone &&
      !a.isEditable &&
      !a.isNativeInput &&
      !a.isNativeSelect &&
      !a.isNativeCheckRadio &&
      !/^(?:checkbox|radio|switch|slider|spinbutton|combobox|listbox|textbox|searchbox)$/.test(a.roleAttr) &&
      (a.isNativeButton ||
        a.isNativeLink ||
        a.isClickable ||
        a.cursorPointer ||
        a.hasListener ||
        /^(?:button|link|menuitem|menuitemcheckbox|menuitemradio|tab|option|treeitem)$/.test(a.roleAttr)) &&
      a.docRect[2] >= 10 &&
      a.docRect[3] >= 10 &&
      a.docRect[2] <= 128 &&
      a.docRect[3] <= 128 &&
      nodeToCropSlot[idx] > 0 &&
      (distinct(shapeAt(idx)) ||
        ((iconScore ?? 0) >= MIN_SUPPORT && supportsPrimary(shapeAt(idx), iconConcept))) &&
      !labelOf(idx),
  );
  if (!candidates.length) return 0;
  const apply = (support: ReadonlyMap<number, Evidence>) => {
    checked.set(perception, support);
    for (const n of candidates) {
      combine(n, support.get(n.idx)?.vote ?? null, shapeAt(n.idx));
    }
  };
  // Only the engine can certify identical model inputs. Never reuse a flag
  // taken from mutable public nodes or based on a URL or a visual hash.
  const prior = perception.reused && previous ? checked.get(previous) : undefined;
  if (prior && prior.size === candidates.length && candidates.every((n) => prior.has(n.idx))) {
    apply(prior);
    return 0;
  }
  const mirrored = cropPixels.slice();
  const stride = 3 * 32 * 32;
  for (const { idx } of candidates) {
    const start = (nodeToCropSlot[idx] - 1) * stride;
    if (start + stride > mirrored.length) return 0;
    for (let j = start; j < start + stride; j++) mirrored[j] = 1 - cropPixels[j];
  }
  // Omit temporal CrossTimeMagno state (`prevH`) on the advisory polarity pass:
  // `iconAlign256` is strictly invariant to `prevH` (maxDiff = 0), so dropping it
  // avoids redundant cross-attention compute on post-action observations.
  const alternate = await engine.infer({
    ...input,
    cropPixels: mirrored,
    prevH: undefined,
    prevNumNodes: undefined,
    prevActionKind: undefined,
    prevTargetIdx: undefined,
  });
  const support = new Map<number, Evidence>();
  for (const { idx } of candidates) {
    const vote = engine.classifyIcon256(alternate, idx, MIN_SHAPE_SUPPORT);
    support.set(idx, { vote, embedding: alternate.iconAlign256.slice(idx * 256, (idx + 1) * 256) });
  }
  apply(support);
  return alternate.inferMs;
}

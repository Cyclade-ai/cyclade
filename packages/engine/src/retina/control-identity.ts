import { createHash } from 'node:crypto';
import type { AtomeVisuel, ChampPhysique } from './physics-types';
import {
  atomFieldView,
  atomFlagView,
  frameFieldView,
  type ButtonCaption,
  type ControlGroup,
  type ShadowLabelRequest,
} from './evidence-store';

export type { ButtonCaption, ControlGroup, ShadowLabelRequest } from './evidence-store';

// Internal evidence views backed by the consolidated 2-WeakMap `evidence-store.ts`.
// Never expose DOM identifiers in the 1D view or in MCP. An anchor cannot authorize
// an action or satisfy a WebMCP postcondition.
export const remountAnchors = atomFieldView('remountAnchor');
export const pageNavigation = atomFlagView('pageNavigation');
export const enclosingLinks = atomFieldView('enclosingLink');

type LinkNode = { atom: AtomeVisuel; role40: string; interactive: boolean };
export function cardDestination(nodes: readonly LinkNode[], id: number): number | undefined {
  const member = nodes[id]?.atom;
  const link = member && enclosingLinks.get(member);
  if (!link || member.occluded || member.opticallyInvisible) return;
  const root = nodes[link.anchor];
  if (
    root?.role40 !== 'CARD_LINK' ||
    !root.interactive ||
    root.atom.occluded ||
    root.atom.opticallyInvisible ||
    root.atom.zPlane !== member.zPlane ||
    root.atom.fixedRootId !== member.fixedRootId
  ) {
    return;
  }
  return link.destination;
}

export function separateCards(nodes: readonly LinkNode[], a: number, b: number): boolean {
  const left = cardDestination(nodes, a);
  if (left === undefined) return false;
  const right = cardDestination(nodes, b);
  return right !== undefined && left !== right;
}

export const controlGroups = atomFieldView('controlGroup');
export const paintedHeadings = atomFlagView('paintedHeadings');
export const dialogQuestions = atomFieldView('dialogQuestion');
export const menuTriggers = atomFlagView('menuTriggers');
export const unnamedGraphicControls = atomFlagView('unnamedGraphicControls');
export const isolatedSprites = atomFlagView('isolatedSprites');
export const foreignTextOverlapControls = atomFlagView('foreignTextOverlap');
export const buttonGlyphs = atomFieldView('buttonGlyph');
export const toolbarGlyphs = atomFieldView('toolbarGlyph');
export const paintedChevrons = atomFieldView('paintedChevron');
export const symbolActions = atomFlagView('symbolActions');
export const dimmedActions = atomFlagView('dimmedActions');
export const rowChecks = atomFlagView('rowChecks');

function recognizeRowChecks(marks: AtomeVisuel[]): void {
  // Only repeated, disjoint rows with their own surrounding boxes. A single
  // symbol, heading, or run of decorative text cannot establish a column.
  marks.sort((a, b) => a.vpRect[0] - b.vpRect[0] || a.vpRect[1] - b.vpRect[1]);
  for (let first = 0; first < marks.length; ) {
    const base = marks[first];
    const [x, , w, h] = base.vpRect;
    let end = first + 1;
    while (end < marks.length && marks[end].vpRect[0] - x <= 2) end++;
    const column = marks.slice(first, end);
    first = end;
    if (column.length < 3 || new Set(column.map((a) => a.boiteParente)).size !== column.length) continue;
    column.sort((a, b) => a.vpRect[1] - b.vpRect[1]);
    if (
      !column.every(
        (a, i) =>
          a.frameId === base.frameId &&
          a.zPlane === base.zPlane &&
          Math.abs(a.vpRect[2] - w) <= 2 &&
          Math.abs(a.vpRect[3] - h) <= 2 &&
          (!i || a.vpRect[1] >= column[i - 1].vpRect[1] + column[i - 1].vpRect[3]),
      )
    ) {
      continue;
    }
    for (const a of column) {
      rowChecks.add(a);
      a.checked = a.texte === '☑';
    }
  }
}

export const tileChecks = atomFieldView('tileCheck');
export const tileCaptions = atomFlagView('tileCaptions');
export const tileWrappers = atomFieldView('tileWrapper');
export const paintedCrosses = atomFlagView('paintedCrosses');
export const checkTitles = atomFieldView('checkTitle');
export const choiceNames = atomFieldView('choiceName');
export const pendingButtonCaptions = atomFieldView('pendingButtonCaption');
export const pendingShadowLabels = atomFieldView('pendingShadowLabel');
export const pickerLabelBids = atomFieldView('pickerLabelBids');
export const pickerOwners = atomFieldView('pickerOwner');
export const singleTextTool = atomFlagView('singleTextTool');
export const hiddenInputValues = atomFlagView('hiddenInputValues');
export const sensitiveSubmissions = atomFieldView('sensitiveSubmission');
export const sensitiveEnter = atomFieldView('sensitiveEnter');
export const defaultSubmitterIds = atomFieldView('defaultSubmitterId');
export const guardNameHints = atomFieldView('guardNameHints');
export const formActionAttrs = atomFieldView('formActionAttr');
export const ariaLabelAttrs = atomFieldView('ariaLabelAttr');
export const rawHrefAttrs = atomFieldView('rawHrefAttr');
export const rawHrefHashes = atomFieldView('rawHrefHash');
export const rawTextHashes = atomFieldView('rawTextHash');
export const rowContexts = atomFieldView('rowContext');
export const manualLinks = atomFlagView('manualLink');
export const inlineInLink = atomFlagView('inlineInLink');
export const domTexts = atomFieldView('domText');
export const cssWords = atomFieldView('cssWords');
export const fieldLabels = atomFieldView('fieldLabel');

/**
 * Opaque SHA-256 identity fingerprint over internal handle-binding attributes (`rawHref`,
 * `rawHrefHash`, `ariaLabel`, `formAction`, `rawTextHash`) so MCP handle registries detect
 * in-place fragment/label/formaction/clipped-text mutations during unchanged-view sync
 * without ever exposing raw unrendered attributes.
 */
export function atomHandleIdentityFingerprint(atom: AtomeVisuel | undefined | null): string {
  if (!atom) return '';
  const rh = rawHrefAttrs.get(atom) ?? '';
  const rhh = rawHrefHashes.get(atom) ?? '';
  const al = ariaLabelAttrs.get(atom) ?? '';
  const fa = formActionAttrs.get(atom) ?? '';
  const rth = rawTextHashes.get(atom) ?? '';
  // Raw row text: a control recycled for another record needs a new handle.
  const row = rowContexts.get(atom)?.identity.join('\n') ?? '';
  if (!rh && !rhh && !al && !fa && !rth && !row) return '';
  return createHash('sha256')
    .update(`${rh}\0${rhh}\0${al}\0${fa}\0${rth}\0${row}`)
    .digest('hex')
    .slice(0, 32);
}
export const labelTargetIds = atomFieldView('labelTargetBackendId');
export const paintClipVpRects = atomFieldView('paintClipVpRect');

// A missing atom is not evidence that a control was hidden. Keep only the
// backend ID and a fixed kind code, for the lifetime of the captured frame.
const inputKinds = [
  '',
  'text',
  'search',
  'email',
  'tel',
  'url',
  'password',
  'number',
  'date',
  'month',
  'week',
  'time',
  'datetime-local',
  'range',
  'color',
  'file',
  'checkbox',
  'radio',
];
export function nativeFieldKind(tag: string, type: string): number {
  if (tag === 'TEXTAREA') return inputKinds.length;
  if (tag === 'SELECT') return inputKinds.length + 1;
  return tag === 'INPUT' ? inputKinds.indexOf(type) : -1;
}
export const unrenderedFields = frameFieldView('unrenderedFields');

// A label is audited as a separate surface. A simple, uniquely bound label
// and its native field then describe one target for inference and actions.
export const simpleLabelTargets = atomFlagView('simpleLabelTargets');
export const foldedLabels = atomFieldView('foldedLabel');

export function foldVerifiedLabels(champ: ChampPhysique, verified: WeakSet<AtomeVisuel>): void {
  const nodes = champ.atomes;
  const marks: AtomeVisuel[] = [];
  let tiles: Map<number, AtomeVisuel> | undefined;
  const removed = new Set<number>();
  let hasLabels = false;
  for (const a of nodes) {
    if (a.tag === 'LABEL') hasLabels = true;
    if (
      (a.texte === '☐' || a.texte === '☑') &&
      verified.has(a) &&
      (a.tag === 'DIV' || a.tag === 'SPAN') &&
      !a.roleAttr &&
      !a.childCount &&
      !a.ariaLabelOnly &&
      !a.externalLabelBids &&
      !a.isEditable &&
      !a.preBlockId &&
      !a.frameDepth &&
      !a.inShadowDom &&
      a.inViewport &&
      !a.occluded &&
      !a.opticallyInvisible &&
      a.boiteParente >= 0 &&
      a.cursorPointer &&
      a.isClickable &&
      !a.pointerNone &&
      a.checked == null &&
      !a.indeterminate &&
      !a.disabled &&
      a.ariaPressed == null &&
      a.vpRect[2] >= 10 &&
      a.vpRect[3] >= 10 &&
      a.vpRect[2] <= 40 &&
      a.vpRect[3] <= 40
    ) {
      marks.push(a);
    }
    if (
      tileCaptions.has(a) &&
      verified.has(a) &&
      a.inViewport &&
      !a.occluded &&
      !a.opticallyInvisible &&
      !a.ariaLabelOnly &&
      !a.isClipped &&
      a.texte.trim()
    ) {
      (tiles ??= new Map()).set(a.backendId, a);
    }
  }
  if (marks.length >= 3) recognizeRowChecks(marks);
  if (tiles) {
    const wrappers = new Map<number, AtomeVisuel>();
    for (const a of nodes) {
      if (
        a.isClickable &&
        a.texte &&
        a.inViewport &&
        !a.occluded &&
        !a.opticallyInvisible &&
        !a.isClipped &&
        !a.ariaLabelOnly &&
        !a.frameDepth &&
        !a.inShadowDom
      ) {
        wrappers.set(a.backendId, a);
      }
    }
    for (const field of nodes) {
      const bid = tileChecks.get(field);
      if (!bid || !field.inViewport || field.occluded || field.opticallyInvisible || field.pointerNone) continue;
      const title = tiles.get(bid);
      if (title && title.frameId === field.frameId && title.zPlane === field.zPlane) {
        foldedLabels.set(field, title.texte);
        // The entire tile can become clickable on selection. Preserve its
        // target, and count the exact same painted text only once.
        const wrapper = wrappers.get(tileWrappers.get(title) ?? -1);
        if (
          wrapper &&
          wrapper.frameId === title.frameId &&
          wrapper.zPlane === title.zPlane &&
          wrapper.texte === title.texte &&
          !title.hasListener &&
          !title.roleAttr
        ) {
          tileChecks.set(field, wrapper.backendId);
          tileCaptions.add(wrapper);
          removed.add(title.idx);
        }
      }
    }
  }
  if (!hasLabels && !removed.size) return;
  const labels = new Map<number, AtomeVisuel>();
  const shared = new Set<number>();
  const seen = new Set<number>();
  for (const a of nodes) {
    if (a.frameDepth || a.frameSessionId || a.inShadowDom) continue;
    if (
      a.tag === 'LABEL' &&
      a.backendId > 0 &&
      verified.has(a) &&
      a.inViewport &&
      !a.occluded &&
      !a.opticallyInvisible &&
      !a.ariaLabelOnly &&
      a.texte &&
      !a.hasListener &&
      !a.roleAttr &&
      !a.isEditable &&
      !a.isNativeCheckRadio &&
      a.childCount === (a.forAttr ? 0 : 1)
    ) {
      labels.set(a.backendId, a);
    }
    for (const bid of a.externalLabelBids ?? []) {
      if (seen.has(bid)) shared.add(bid);
      seen.add(bid);
    }
    for (const bid of a.externalErrorBids ?? []) shared.add(bid);
  }
  if (!labels.size && !removed.size) return;
  for (const field of nodes) {
    if (
      !simpleLabelTargets.has(field) ||
      !(field.isNativeInput || field.isNativeCheckRadio) ||
      field.frameDepth ||
      field.frameSessionId ||
      field.inShadowDom ||
      field.externalLabelBids?.length !== 1 ||
      !field.inViewport ||
      field.occluded ||
      field.opticallyInvisible ||
      field.pointerNone ||
      field.optique.opacity < 0.5 ||
      !field.ariaLabelOnly
    ) {
      continue;
    }
    const bid = field.externalLabelBids[0];
    const label = labels.get(bid);
    if (
      !label ||
      shared.has(bid) ||
      label.frameId !== field.frameId ||
      label.zPlane !== field.zPlane ||
      label.texte !== field.texte ||
      (label.forAttr && label.forAttr !== field.domId)
    ) {
      continue;
    }
    // Keep distinct layout cues. Use the same spatial neighbourhood as Retina
    // uses for ordinary duplicate text, including a label wrapping a checkbox.
    const [x, y, w, h] = field.vpRect;
    const [lx, ly, lw, lh] = label.vpRect;
    const adjacent = Math.abs(x - lx) <= 18 && Math.abs(y - ly) <= 18;
    const wrapped = x >= lx && y >= ly && x + w <= lx + lw && y + h <= ly + lh;
    // For a verified, explicit label stacked flush on its own input, the
    // distance between the top edges is the line height, not a visual gap.
    const stacked =
      !!label.forAttr &&
      !field.isNativeCheckRadio &&
      Math.abs(x - lx) <= 1 &&
      lh > 0 &&
      lh <= h &&
      Math.abs(y - (ly + lh)) <= 1;
    if (!adjacent && !wrapped && !stacked) continue;
    foldedLabels.set(field, label.texte);
    removed.add(label.idx);
  }
  if (!removed.size) return;
  const order = new Int32Array(nodes.length).fill(-1);
  champ.atomes = nodes.filter((a) => !removed.has(a.idx));
  champ.atomes.forEach((a, idx) => {
    order[a.idx] = idx;
    a.idx = idx;
  });
  for (const a of champ.atomes) {
    const link = enclosingLinks.get(a);
    if (!link) continue;
    const nextAnchor = link.anchor >= 0 && link.anchor < order.length ? order[link.anchor] : -1;
    if (nextAnchor >= 0) enclosingLinks.set(a, { anchor: nextAnchor, destination: link.destination });
    else enclosingLinks.delete(a);
  }
  for (const box of champ.boites) {
    box.atomes = box.atomes.map((idx) => order[idx]).filter((idx) => idx >= 0);
  }
}

/** Check the whole snapshot, including hidden nodes and nodes outside the atom budget. */
export function duplicateIds(attributes: unknown[], strings: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const list of attributes) {
    if (!Array.isArray(list)) continue;
    for (let i = 0; i + 1 < list.length; i += 2) {
      if (strings[list[i]] !== 'id') continue;
      const id = strings[list[i + 1]];
      if (!id) continue;
      if (seen.has(id)) duplicates.add(id);
      seen.add(id);
    }
  }
  return duplicates;
}

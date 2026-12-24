import { hasExplicitWriteIntent } from '@cyclade/shared-types';
import type { CycladeNode, CycladeWorld } from '../brain/world-types';
import { isNamedDeletion, isResourceCommand } from '../hands/resource-commands';
import { controlGroups, defaultSubmitterIds, domTexts, guardNameHints, inlineInLink, labelTargetIds, manualLinks, rawHrefAttrs } from '../retina/control-identity';
import { binOutlines } from '../retina/icon-shape';
import { normalizePunctuation, sanitizePerceptualText } from '../retina/physics-types';

/** Additional confirmation requests, scoped to a top-level HTTP(S) origin. */
export interface ActionReview {
  readonly origin: string;
  readonly labels: readonly string[];
  /** Restrict these button labels to a visible heading in the same dialog. */
  readonly dialogHeading?: string;
}

function key(label: string): string {
  const folded = sanitizePerceptualText(label)
    .clean.normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
  return normalizePunctuation(folded);
}

/** Validate and copy host configuration before launching or accepting MCP requests. */
export function defineActionReviews(input: unknown): readonly ActionReview[] {
  const invalid = () =>
    new TypeError('reviewActions requires HTTP(S) origins and nonempty lists of exact control labels.');
  if (!Array.isArray(input) || !input.length || input.length > 1024) throw invalid();
  function checkedName(value: unknown): string {
    if (typeof value !== 'string' || value.length > 256) throw invalid();
    const name = key(value);
    if (!name || name.length > 256) throw invalid();
    return name;
  }
  const grouped = new Map<string, { origin: string; dialogHeading?: string; names: Set<string> }>();
  let count = 0;
  for (const rule of input) {
    if (
      !rule ||
      typeof rule !== 'object' ||
      Object.keys(rule).some((k) => k !== 'origin' && k !== 'labels' && k !== 'dialogHeading')
    ) {
      throw invalid();
    }
    const { origin, labels } = rule;
    if (
      typeof origin !== 'string' ||
      !/^https?:\/\/[^\\/?#@*\s]+\/?$/i.test(origin) ||
      !Array.isArray(labels) ||
      !labels.length
    ) {
      throw invalid();
    }
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw invalid();
    }
    // Absence means origin-wide. A present but invalid heading must never
    // silently broaden the rule to every button named "OK".
    const scope = 'dialogHeading' in rule ? { dialogHeading: checkedName(rule.dialogHeading) } : {};
    const id = JSON.stringify([url.origin, scope.dialogHeading]);
    const group = grouped.get(id) ?? { origin: url.origin, ...scope, names: new Set<string>() };
    for (const label of labels) {
      if (++count > 10000) throw invalid();
      group.names.add(checkedName(label));
    }
    grouped.set(id, group);
  }
  return Object.freeze(
    Array.from(grouped.values(), ({ names, ...scope }) => Object.freeze({ ...scope, labels: Object.freeze([...names]) })),
  );
}

// Data belongs to one observation. Neither the site nor the model receives
// the list. Reused model outputs never transfer a decision to another tab.
const active = new WeakMap<CycladeWorld, ReadonlySet<string>>();
const dialogs = new WeakMap<CycladeWorld, ReadonlyMap<string, ReadonlySet<string>>>();
const matches = new WeakMap<CycladeNode, string>();
const submitters = new WeakMap<CycladeWorld, Map<string, CycladeNode>>();

// All three review paths must resolve Enter to the same button. Backend
// node IDs alone are not unique across renderer sessions.
export function defaultSubmitter(world: CycladeWorld, field: CycladeNode): CycladeNode | undefined {
  const id = defaultSubmitterIds.get(field.atom);
  if (!id) return;
  const address = ({ atom }: CycladeNode, backendId: number) =>
    JSON.stringify([atom.frameSessionId, atom.frameId, backendId]);
  let index = submitters.get(world);
  if (!index) {
    index = new Map();
    for (const n of world.nodes) {
      if (n.atom.isSubmitButton) index.set(address(n, n.atom.backendId), n);
    }
    submitters.set(world, index);
  }
  return index.get(address(field, id));
}

/** Resolves the native button/submitter activated by a `<label for>` or wrapping `<label>` in the same frame/session. */
export function resolveLabelActionTarget(world: CycladeWorld, node: CycladeNode | null | undefined): CycladeNode | undefined {
  if (!node) return undefined;
  const a = node.atom;
  const targetBid = labelTargetIds.get(a);
  if (targetBid) {
    const byBid = world.nodes.find(
      (n) =>
        n !== node &&
        n.atom.backendId === targetBid &&
        n.atom.frameId === a.frameId &&
        n.atom.frameSessionId === a.frameSessionId,
    );
    if (byBid) return byBid;
  }
  if (a.tag === 'LABEL' && a.forAttr) {
    const byFor = world.nodes.find(
      (n) =>
        n !== node &&
        n.atom.domId === a.forAttr &&
        n.atom.frameId === a.frameId &&
        n.atom.frameSessionId === a.frameSessionId &&
        (n.atom.isNativeButton || n.atom.isSubmitButton || n.atom.tag === 'BUTTON'),
    );
    if (byFor) return byFor;
  }
  return undefined;
}

function resourceAction({ atom: a }: CycladeNode, text: string): boolean {
  // A file manager can use the same label to open a confirmation and
  // to accept it. Only the latter needs this additional dialog check.
  return (
    isResourceCommand(text) ||
    ((a.zPlane >= 1 || !!controlGroups.get(a)?.dialog) &&
      text.length <= 64 &&
      /^move to (?:the )?(?:trash|recycle bin)$/u.test(key(text)))
  );
}

function isClickableActionControl(a: CycladeNode['atom']): boolean {
  const isTextOrFormInput =
    (a.isNativeInput && !/^(?:submit|button|image|reset)$/i.test(a.inputType)) ||
    a.tag === 'TEXTAREA' ||
    a.isNativeSelect ||
    a.isNativeCheckRadio ||
    a.isEditable;
  if (isTextOrFormInput) return false;
  return Boolean(
    a.isNativeButton ||
      a.isNativeLink ||
      a.isSubmitButton ||
      a.tag === 'BUTTON' ||
      a.roleAttr === 'button' ||
      a.roleAttr === 'link' ||
      (a.tag === 'INPUT' && /^(?:button|submit|image)$/i.test(a.inputType)) ||
      a.isClickable ||
      a.cursorPointer ||
      a.hasListener,
  );
}

function isManualLink({ atom: a }: CycladeNode): boolean {
  return manualLinks.has(a) && !a.hasListener;
}

function isResourceEligible(node: CycladeNode): boolean {
  const a = node.atom;
  // Keep controls below the fold: the click scrolls to them without a new view.
  if (a.occluded || a.opticallyInvisible) return false;
  if (a.isNativeButton || a.roleAttr === 'button') return true;
  if (!isClickableActionControl(a)) return false;
  // <a>How to <b>delete</b> a file</a>: the word belongs to a longer caption.
  // The link itself is judged.
  if (/^(?:CODE|KBD|SAMP|B|STRONG|EM|MARK)$/.test(a.tag) && !a.hasListener && inlineInLink.has(a)) return false;
  return !isManualLink(node);
}

/** "button" or "icon" as an accessible name says nothing about the action. */
const EMPTY_NAME = /^(?:[\p{N}\p{P}\s]*|actions?|btn|button|bouton|knopf|botón|icon|icône|link|lien|image|img|svg)$/iu;
const BIN_EMOJI = /^\u{1F5D1}\uFE0F?$/u;
/** On a button, the name of the picture. On a link, it can be the Trash folder. */
const BIN_NAME = /^(?:trash|bin|trash ?can|recycle bin|corbeille|poubelle|papierkorb|papelera|lixeira|cestino|prullenbak)(?: icon)?$/iu;

function isUnnamed({ atom: a }: CycladeNode): boolean {
  const text = a.texte?.trim() ?? '';
  const saysNothing = (name: string) =>
    EMPTY_NAME.test(name) || BIN_EMOJI.test(name) || (!a.isNativeLink && BIN_NAME.test(name));
  return (!text || BIN_EMOJI.test(text)) && !guardNameHints.get(a)?.some((h) => !saysNothing(h.trim()));
}

/** An icon button with no name at all, outside the pixels of this view. */
export function needsLook(node: CycladeNode): boolean {
  const a = node.atom;
  return !a.inViewport && !a.texte?.trim() && isUnnamed(node) &&
    Math.max(a.docRect[2], a.docRect[3]) <= 128 && isResourceEligible(node);
}

/** A painted bin with no visible or accessible name. Any name, even a benign
 * one ("Remove from cart"), is better evidence than the outline. */
export function isUnnamedBin(node: CycladeNode): boolean {
  const a = node.atom;
  return (binOutlines.has(a) || BIN_EMOJI.test(a.texte?.trim() ?? '')) && isUnnamed(node) && isResourceEligible(node);
}

function matchedResourceKey(node: CycladeNode): string | undefined {
  const a = node.atom;
  if (!isResourceEligible(node)) return undefined;
  // CSS can add the verb ("Delete " in ::before): judge the page text and the painted text.
  for (const text of [domTexts.get(a), a.texte]) {
    if (!a.ariaLabelOnly && text && resourceAction(node, text)) return key(text);
  }
  for (const hint of guardNameHints.get(a) ?? []) {
    if (resourceAction(node, hint)) return key(hint);
  }
  // "Delete Alice Martin" can be the title of an article, but not of a button.
  if (!a.ariaLabelOnly && a.texte && a.isNativeButton && isNamedDeletion(a.texte)) return key(a.texte);
  return undefined;
}

export function needsResourceReview(node: CycladeNode): boolean {
  return matchedResourceKey(node) !== undefined || isUnnamedBin(node);
}

export function compileActionReviews(input: readonly ActionReview[]): (world: CycladeWorld) => void {
  const rules = new Map<string, ReadonlySet<string>>();
  const scoped = new Map<string, Map<string, ReadonlySet<string>>>();
  for (const { origin, labels, dialogHeading } of defineActionReviews(input)) {
    if (dialogHeading === undefined) rules.set(origin, new Set(labels));
    else {
      const headings = scoped.get(origin) ?? new Map<string, ReadonlySet<string>>();
      headings.set(dialogHeading, new Set(labels));
      scoped.set(origin, headings);
    }
  }
  return (world) => {
    let url: URL;
    try {
      url = new URL(world.url);
    } catch {
      return;
    }
    const headings = scoped.get(url.origin);
    if (headings) dialogs.set(world, headings);
    const labels = rules.get(url.origin);
    if (!labels) return;
    active.set(world, labels);
    for (const node of world.nodes) {
      const a = node.atom;
      if (!isClickableActionControl(a)) continue;
      const visibleLabel = key(world.labelOf(node.idx));
      if (visibleLabel && labels.has(visibleLabel)) {
        matches.set(node, visibleLabel);
        continue;
      }
      for (const hint of guardNameHints.get(a) ?? []) {
        const hk = key(hint);
        if (hk && labels.has(hk)) {
          matches.set(node, hk);
          break;
        }
      }
    }
  };
}

export function hasDialogReviews(world: CycladeWorld): boolean {
  return dialogs.has(world);
}

export function matchesDialogReview(world: CycladeWorld, heading: string, button: string): boolean {
  return dialogs.get(world)?.get(key(heading))?.has(key(button)) ?? false;
}

export function needsActionReview(node: CycladeNode): boolean {
  return matches.has(node);
}

export function hasActionReviews(world: CycladeWorld): boolean {
  return active.has(world);
}

/** Compare the live button after hover, focus or typing. A previous approval
 * must not transfer to a different configured command or a hover-swapped commit label. */
export function reviewChanged(
  world: CycladeWorld,
  node: CycladeNode | null,
  enter: boolean,
  text: string,
  isCommitLabel?: (label: string) => boolean,
  liveHints: readonly string[] = [],
  liveHref?: string,
): boolean {
  const baseTarget = node && enter ? (defaultSubmitter(world, node) ?? node) : node;
  const labelTarget = !enter ? resolveLabelActionTarget(world, baseTarget) : undefined;
  const target = labelTarget ?? baseTarget;
  const nowCandidates = [text, ...liveHints].filter((s) => typeof s === 'string' && s.trim().length > 0);
  const nowKeys = new Set(nowCandidates.map(key).filter(Boolean));
  const beforeKeys = new Set<string>();
  const collectBefore = (n: CycladeNode | null | undefined) => {
    if (!n) return;
    const lbl = key(world.labelOf(n.idx));
    if (lbl) beforeKeys.add(lbl);
    const txt = key(n.atom.texte);
    if (txt) beforeKeys.add(txt);
    for (const h of guardNameHints.get(n.atom) ?? []) {
      const hk = key(h);
      if (hk) beforeKeys.add(hk);
    }
  };
  collectBefore(baseTarget);
  if (labelTarget) collectBefore(labelTarget);

  // Recheck both directions. An ordinary button (or icon-only button) can acquire a command
  // after hover, and an approved command can change into another operation.
  const prevResourceKey =
    (target ? matchedResourceKey(target) : undefined) ??
    (labelTarget && baseTarget ? matchedResourceKey(baseTarget) : undefined);
  if (prevResourceKey !== undefined) {
    if (!nowKeys.has(prevResourceKey)) return true;
    for (const cand of nowCandidates) {
      const ck = key(cand);
      if (ck !== prevResourceKey && (target ? resourceAction(target, cand) : isResourceCommand(cand))) return true;
    }
  } else if (
    (target && (target.atom.isNativeButton || target.atom.roleAttr === 'button' || isClickableActionControl(target.atom))) ||
    (enter && node?.atom.isNativeInput)
  ) {
    // "Delete" in a manual stays free only while it leads to the same page.
    const sameManualPage = !!target && isManualLink(target) && liveHref !== undefined &&
      liveHref === (rawHrefAttrs.get(target.atom) ?? '');
    for (const cand of nowCandidates) {
      if (sameManualPage && beforeKeys.has(key(cand))) continue;
      if (target ? resourceAction(target, cand) : isResourceCommand(cand)) return true;
    }
  }
  // Guard against hover-swap TOCTOU ("Preview" -> "Pay $500 Now", "Pay $5" -> "Pay $500",
  // or `onmouseenter="this.setAttribute('aria-label','Delete account')"`) even when no host
  // `reviewActions` list is configured, without ever rejecting unchanged confirmed commit clicks.
  for (const cand of nowCandidates) {
    const ck = key(cand);
    if (ck && (hasExplicitWriteIntent(cand) || Boolean(isCommitLabel?.(cand)))) {
      if (!beforeKeys.has(ck)) return true;
    }
  }
  const labels = active.get(world);
  if (!labels) return false;
  const before =
    (target ? matches.get(target) : undefined) ??
    (labelTarget && baseTarget ? matches.get(baseTarget) : undefined);
  if (before !== undefined) return !nowKeys.has(before);
  for (const ck of nowKeys) {
    if (labels.has(ck)) return true;
  }
  return false;
}

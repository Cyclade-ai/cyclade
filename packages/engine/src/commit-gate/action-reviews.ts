import { hasExplicitWriteIntent } from '@cyclade/shared-types';
import type { CycladeNode, CycladeWorld } from '../brain/world-types';
import { isResourceCommand } from '../hands/resource-commands';
import { controlGroups, defaultSubmitterIds } from '../retina/control-identity';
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

export function needsResourceReview(node: CycladeNode): boolean {
  const a = node.atom;
  return (
    (a.isNativeButton || a.roleAttr === 'button') &&
    a.inViewport &&
    !a.occluded &&
    !a.opticallyInvisible &&
    !a.ariaLabelOnly &&
    resourceAction(node, a.texte)
  );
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
      if (
        !(
          a.isNativeButton ||
          a.isNativeLink ||
          a.isSubmitButton ||
          a.tag === 'BUTTON' ||
          a.roleAttr === 'button' ||
          a.roleAttr === 'link' ||
          (a.tag === 'INPUT' && a.inputType === 'button')
        )
      ) {
        continue;
      }
      const label = key(world.labelOf(node.idx));
      if (!labels.has(label)) continue;
      matches.set(node, label);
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
): boolean {
  const target = node && enter ? (defaultSubmitter(world, node) ?? node) : node;
  const now = key(text);
  // Recheck both directions. An ordinary button can acquire a command
  // after hover, and an approved command can change into another operation.
  if (target && needsResourceReview(target)) {
    if (key(target.atom.texte) !== now) return true;
  } else if (
    (target?.atom.isNativeButton ||
      target?.atom.roleAttr === 'button' ||
      (enter && node?.atom.isNativeInput)) &&
    (target ? resourceAction(target, text) : isResourceCommand(text))
  ) {
    return true;
  }
  // Guard against hover-swap TOCTOU ("Preview" -> "Pay $500 Now", or "Pay $5" -> "Pay $500")
  // even when no host `reviewActions` list is configured, without ever rejecting unchanged
  // confirmed commit clicks (`now === beforeLabel || now === beforeAtom`).
  if (now && (hasExplicitWriteIntent(text) || Boolean(isCommitLabel?.(text)))) {
    const beforeLabel = target ? key(world.labelOf(target.idx)) : '';
    const beforeAtom = target ? key(target.atom.texte) : '';
    if (now !== beforeLabel && now !== beforeAtom) return true;
  }
  const labels = active.get(world);
  if (!labels) return false;
  const before = target ? matches.get(target) : undefined;
  return before !== undefined ? now !== before : labels.has(now);
}

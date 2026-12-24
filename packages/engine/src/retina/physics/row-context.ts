import { normalizePunctuation, sanitizePerceptualText } from '../physics-types';
import type { DocFullState } from './doc-helpers';

/**
 * What identifies the list row, table row, card or dialog that holds a
 * control. Lists often recycle a button for another record: same element,
 * label and link, but "Alice" became "Bruno". Internal evidence for `@handle`
 * checks only. It includes unpainted text, so never put it in a view, a prompt
 * or an error.
 */
export interface RowContext {
  /** DOM levels between the control and its row. */
  readonly depth: number;
  /** Folded texts that must still be in the row: its name, references and dates. */
  readonly identity: readonly string[];
}

interface RowText {
  ni: number;
  text: string;
  /** Inside a link, heading or strong text: usually the name of the record. */
  strong: boolean;
}

/** Text that is not page prose, or that the user edits. */
export const ROW_SKIPPED_TAGS = ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SELECT', 'TEXTAREA', 'SVG'] as const;
const SKIPPED = new Set<string>(ROW_SKIPPED_TAGS);
const RECORD_TAGS = new Set(['LI', 'TR']);
const RECORD_ROLES = /^(?:row|listitem|option|treeitem)$/;
const BLOCK_TAGS = new Set(['ARTICLE', 'DIALOG']);
const BLOCK_ROLES = /^(?:article|dialog|alertdialog)$/;
const GROUP_TAGS = /^(?:DIV|SECTION|DL|FIELDSET|A|SPAN|[A-Z][A-Z0-9]*-[A-Z0-9-]*)$/;
const NAME_TAGS = /^(?:A|H[1-6]|B|STRONG|TH)$/;
const MAX_LEVELS = 8;
// Beyond this a "row" is a page section. Its text says little about one control.
const MAX_TEXTS = 40;
const MAX_SIBLINGS = 60;

export const foldRowText = (s: string): string =>
  normalizePunctuation(sanitizePerceptualText(s).clean.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim());

// Numbers that move while the record stays the same: relative times, prices,
// rates, sizes and counters ("12 likes").
const VOLATILE =
  /\p{N}\s*%|[$€£¥₩₹₽]|(?<!\p{L})(?:ago|il y a|vor|hace|fa|назад)(?!\p{L})|^(?:just |right )?now$|^(?:loading|chargement|laden|lädt|cargando|caricamento|carregando)(?!\p{L})|[分秒時时日天]前|^\S*\s?\.\.\.$|^[+\-–]?\p{N}[\p{N}.,'’ ]*(?:\s?\p{L}+\.?)?$|\p{N}:\p{N}{2}:\p{N}{2}|^(?:à l'instant|gerade eben|たった今|刚刚|방금)$/u;
const SLOT = /^\p{N}{1,2}[:h]\p{N}{2}(?:\s?[ap]\.?m\.?)?$/u;
const REFERENCE = /^(?:\p{L}{1,6}[-_ ]?)?(?:#|n°|nº|no\.|nr\.)\s?\p{N}+$|^\p{Lu}{1,6}[-_ ]?\p{N}{2,}[\p{N}\p{L}_-]*$|^\p{N}{4,}$/u;
const CONTACT = /^[^\s@]+@[^\s@]+\.\p{L}{2,}$|^(?:\+|0)[\p{N} ().-]{8,}$/u;
const MONTHS = new Set(
  ['en', 'fr', 'de', 'es', 'it', 'pt', 'nl', 'pl', 'ru', 'tr'].flatMap((locale) =>
    (['long', 'short'] as const).flatMap((month) => {
      const format = new Intl.DateTimeFormat(locale, { month, day: 'numeric', timeZone: 'UTC' });
      return Array.from({ length: 12 }, (_, m) =>
        foldRowText(format.formatToParts(Date.UTC(2024, m, 1)).find((p) => p.type === 'month')!.value).replace(/\.$/, ''));
    })).filter((name) => /^\p{L}{3,}$/u.test(name)),
);

function isDate(text: string): boolean {
  if (text.length > 40 || !/\p{N}/u.test(text) || VOLATILE.test(text)) return false;
  return /^\p{N}{1,4}[./-]\p{N}{1,2}[./-]\p{N}{1,4}$/u.test(text) || /^\p{N}{1,4}年|\p{N}月/u.test(text) ||
    (text.match(/\p{L}+/gu) ?? []).some((word) => MONTHS.has(word));
}

const isName = (text: string) => !VOLATILE.test(text) && !CONTACT.test(text) && /\p{L}/u.test(text);

/** The label of a field: its first words. Hints and counters may follow. */
export function labelIdentity(units: readonly string[]): string[] {
  const name = units.map(foldRowText).find(isName);
  return name ? [name] : [];
}

export function populateRowContext(d: DocFullState): void {
  const {
    nodeType, nodeValue, strAt, tagOf, parentOf, parseAttrs, childrenByParent, orderedChildrenByParent,
    shadowOf, shadowScopeOf, raws,
  } = d;
  const textCache = new Map<number, RowText[] | null>();
  const kindCache = new Map<number, 'record' | 'block' | 'group' | ''>();
  const repeatCache = new Map<number, Map<string, number>>();

  const isButton = (ni: number) => tagOf(ni) === 'BUTTON' || parseAttrs(ni).role === 'button';
  const textsOf = (row: number): RowText[] | null => {
    const known = textCache.get(row);
    if (known !== undefined) return known;
    const scope = shadowScopeOf(row);
    const shadow = shadowOf(row);
    const found: RowText[] = [];
    const stack: { ni: number; strong: boolean }[] = [{ ni: row, strong: false }];
    while (stack.length && found.length <= MAX_TEXTS) {
      const { ni, strong } = stack.pop()!;
      if (nodeType[ni] === 3) {
        const text = strAt(nodeValue[ni]).replace(/\s+/gu, ' ').trim();
        if (text) found.push({ ni, text: text.slice(0, 160), strong });
        continue;
      }
      if (nodeType[ni] !== 1 || SKIPPED.has(tagOf(ni))) continue;
      // The caption of another button ("Follow") is a state, not a name.
      if (ni !== row && (isButton(ni) || /^(?:|true|plaintext-only)$/.test(parseAttrs(ni).contenteditable ?? 'no'))) continue;
      const kids = orderedChildrenByParent[ni];
      const inner = strong || NAME_TAGS.test(tagOf(ni)) || parseAttrs(ni).role === 'heading';
      if (kids) for (let k = kids.length - 1; k >= 0; k--) {
        if (shadowScopeOf(kids[k]) === scope && shadowOf(kids[k]) === shadow) stack.push({ ni: kids[k], strong: inner });
      }
    }
    const result = found.length > MAX_TEXTS ? null : found;
    textCache.set(row, result);
    return result;
  };

  const signature = (ni: number) => `${tagOf(ni)}.${(parseAttrs(ni).class || '').trim().split(/\s+/, 1)[0]}`;
  const peerCache = new Map<number, Map<string, number[]>>();
  const peersOf = (ni: number): number[] => {
    const parent = parentOf(ni);
    let groups = peerCache.get(parent);
    if (!groups) {
      groups = new Map();
      for (const k of childrenByParent[parent] ?? []) {
        const own = signature(k);
        const group = groups.get(own);
        if (group) group.push(k);
        else groups.set(own, [k]);
      }
      peerCache.set(parent, groups);
    }
    return groups.get(signature(ni)) ?? [];
  };
  const kindOf = (ni: number) => {
    const known = kindCache.get(ni);
    if (known !== undefined) return known;
    const tag = tagOf(ni);
    const role = (parseAttrs(ni).role || '').toLowerCase();
    let kind: 'record' | 'block' | 'group' | '' = '';
    if (RECORD_TAGS.has(tag) || RECORD_ROLES.test(role)) kind = 'record';
    else if (BLOCK_TAGS.has(tag) || BLOCK_ROLES.test(role)) kind = 'block';
    else if (GROUP_TAGS.test(tag)) {
      // Two plain <section>s are parts of a page, not records.
      const peers = peersOf(ni).length;
      if (peers >= 3 || (peers === 2 && (tag.includes('-') || !signature(ni).endsWith('.')))) kind = 'group';
    }
    kindCache.set(ni, kind);
    return kind;
  };

  /** How many neighbouring rows show each text. "Paid" repeats, "Alice" does not. */
  const repeatsAround = (row: number) => {
    const parent = parentOf(row);
    let counts = repeatCache.get(parent);
    if (!counts) {
      counts = new Map();
      for (const peer of peersOf(row).slice(0, MAX_SIBLINGS)) {
        for (const text of new Set((textsOf(peer) ?? []).map((t) => foldRowText(t.text)))) {
          counts.set(text, (counts.get(text) ?? 0) + 1);
        }
      }
      repeatCache.set(parent, counts);
    }
    return counts;
  };

  const within = (ni: number, root: number) => {
    for (let hop = 0; ni >= 0 && hop < 64; hop++, ni = parentOf(ni)) if (ni === root) return true;
    return false;
  };

  const identityOf = (row: number, self: number): string[] => {
    const texts = textsOf(row);
    if (!texts) return [];
    const repeats = repeatsAround(row);
    const units = texts
      .filter((t) => !within(t.ni, self))
      .map((t) => ({ raw: t.text, text: foldRowText(t.text), strong: t.strong }))
      .filter((t) => t.text);
    const unique = units.filter((t) => (repeats.get(t.text) ?? 0) < 2);
    let names = unique.filter((t) => isName(t.text));
    // Two records can share a name ("Alice"), many share a status ("Paid").
    if (!names.length) names = units.filter((t) => t.strong && isName(t.text) && repeats.get(t.text) === 2);
    const name = names.find((t) => t.strong) ?? names[0] ?? unique.find((t) => SLOT.test(t.text));
    const others = unique.filter((t) => REFERENCE.test(t.raw) || CONTACT.test(t.text) || isDate(t.text));
    return [...new Set([...(name ? [name.text] : []), ...others.map((t) => t.text)])].slice(0, 4);
  };

  const contextOf = (ni: number): RowContext | undefined => {
    const self = nodeType[ni] === 3 ? parentOf(ni) : ni;
    let nearest: RowContext | undefined;
    ni = parentOf(self);
    for (let depth = 1; depth <= MAX_LEVELS && ni >= 0; depth++, ni = parentOf(ni)) {
      if (nodeType[ni] !== 1 || tagOf(ni) === 'BODY') break;
      // Page scripts cannot read a closed tree back when the action runs.
      if (shadowOf(ni) === 'closed') continue;
      const kind = kindOf(ni);
      if (!kind || (nearest && kind !== 'record')) continue;
      const identity = identityOf(ni, self);
      if (!identity.length) continue;
      nearest = { depth, identity };
      // A cell is often one of several equal boxes. The record around it wins.
      if (kind === 'record') break;
    }
    return nearest;
  };

  // Every element can receive a click, an image inside a card included.
  for (const r of raws) r.rowContext = contextOf(r.ni);

  // A field shows no text of its own: its label says which one it is.
  const fields = raws.filter((r) => /^(?:INPUT|SELECT|TEXTAREA)$/.test(r.tag) && shadowOf(r.ni) !== 'closed');
  if (!fields.length) return;
  const byId = new Map<string, number>();
  const labelsFor = new Map<string, number[]>();
  for (let ni = 0; ni < nodeType.length; ni++) {
    if (nodeType[ni] !== 1) continue;
    const { id, for: target } = parseAttrs(ni);
    const scope = shadowScopeOf(ni);
    const own = `${scope}:${id}`;
    // Nested shadow trees share a scope here: -1 marks an ID that is not unique.
    if (id) byId.set(own, byId.has(own) ? -1 : ni);
    if (target && tagOf(ni) === 'LABEL') {
      const key = `${scope}:${target}`;
      const list = labelsFor.get(key);
      if (list) list.push(ni);
      else labelsFor.set(key, [ni]);
    }
  }
  for (const r of fields) {
    const attrs = parseAttrs(r.ni);
    const scope = shadowScopeOf(r.ni);
    const ids = (attrs['aria-labelledby'] || '').trim().split(/\s+/).filter(Boolean);
    let sources = ids.map((id) => byId.get(`${scope}:${id}`) ?? -1);
    if (!ids.length) {
      sources = attrs.id && byId.get(`${scope}:${attrs.id}`) === r.ni ? [...(labelsFor.get(`${scope}:${attrs.id}`) ?? [])] : [];
      for (let ni = parentOf(r.ni), hop = 0; ni >= 0 && hop < 24; hop++, ni = parentOf(ni)) {
        if (tagOf(ni) !== 'LABEL') continue;
        if (!parseAttrs(ni).for && !sources.includes(ni)) sources.push(ni);
        break;
      }
    }
    if (!sources.length || sources.includes(-1)) continue;
    const identity = labelIdentity(sources.flatMap((ni) => textsOf(ni)?.map((t) => t.text) ?? []));
    if (identity.length) r.fieldLabel = identity;
  }
}

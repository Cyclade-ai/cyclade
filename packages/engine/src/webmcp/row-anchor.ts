import type { CycladeNode, CycladeWorld } from '../brain/world';
import { normalizeLabel } from '../labels';
import { inOverlay, tableScope } from '../lens/visibleTables';
import { detectLiteralSecret, type SemanticAnchorRelativeTo } from './schema';

/** Local to one snapshot. Neither browser ids nor cell geometry belong in a saved workflow. */
export function physicalRow(node: CycladeNode): string | undefined {
  const cell = node.atom.tableCell;
  if (cell && !cell.columnHeader) return tableScope(node) + ':' + cell.row;
}

function visible(world: CycladeWorld, node: CycladeNode): boolean {
  const a = node.atom;
  if (
    !a.inViewport ||
    a.occluded ||
    a.opticallyInvisible ||
    a.tag.startsWith('::') ||
    (world.blockingOverlay && !inOverlay(node))
  )
    return false;
  const [x, y, w, h] = a.vpRect;
  return w >= 2 && h >= 2 && x + w > 0 && y + h > 0 && x < world.viewport.width && y < world.viewport.height;
}

/** Never use a field value, accessibility fallback or button caption as proof of record identity. */
function cellText(world: CycladeWorld, node: CycladeNode): string {
  const a = node.atom;
  if (
    !a.tableCell ||
    !a.texte ||
    a.ariaLabelOnly ||
    a.externalLabelBids?.length ||
    a.isEditable ||
    a.isNativeInput ||
    a.isNativeButton ||
    a.isNativeSelect ||
    a.isNativeCheckRadio ||
    /^(INPUT|SELECT|BUTTON|TEXTAREA|IMG|OPTION)$/.test(a.tag) ||
    /^(textbox|searchbox|combobox|button|switch|checkbox|radio|spinbutton|slider)$/.test(a.roleAttr) ||
    !visible(world, node)
  )
    return '';
  return a.texte.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

const idColumn = /^(id|ticket|référence|reference|ref\.?|sku|n°|number|code)$/i;

/** Corroboration for an indexed native checkbox only. A link opening a
 * record is never eligible for a general SAME_ROW lookup via cellText. */
export function linkedRecordTitle(world: CycladeWorld, target: CycladeNode): string | undefined {
  const a = target.atom;
  const row = physicalRow(target);
  if (!row || !a.isNativeCheckRadio || a.inputType !== 'checkbox' || a.tag !== 'LABEL' ||
      a.texte.trim() || world.labelOf(target.idx).trim() || a.placeholder || a.domName || !visible(world, target)) return;
  const table = tableScope(target);
  const headings = world.nodes.filter(n => n.atom.tableCell?.columnHeader && tableScope(n) === table &&
    /^(name|nom|nombre|nome|naam|名称|名前|이름)$/iu.test(cellText(world, n)));
  if (headings.length !== 1) return;
  const x = headings[0].atom.tableCell!.x;
  const names = world.nodes.filter(n => physicalRow(n) === row && visible(world, n) &&
    n.atom.tableCell!.cell !== a.tableCell!.cell && Math.abs(n.atom.tableCell!.x - x) <= 2 &&
    n.atom.tag === 'A' && n.atom.isNativeLink && !n.atom.ariaLabelOnly && !n.atom.externalLabelBids?.length);
  if (names.length !== 1) return;
  const title = names[0].atom.texte.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (title.length < 2 || title.length > 100 || /[{}|]/.test(title) || detectLiteralSecret(title)) return;
  return title;
}

const isReference = (text: string) =>
  text.length <= 64 &&
  /\p{N}/u.test(text) &&
  /\p{L}/u.test(text) &&
  /^[\p{L}\p{M}\p{N}]+(?:[-_./#][\p{L}\p{M}\p{N}]+)*$/u.test(text);

interface CellText {
  cell: number;
  text: string;
  header?: string;
  hasHeaders: boolean;
}

function indexRows(world: CycladeWorld, onlyRow?: string): Map<string, CellText[]> {
  const headers = new Map<string, { x: number; text: string }[]>();
  const rows = new Map<string, CellText[]>();
  for (const node of world.nodes) {
    const cell = node.atom.tableCell;
    if (!cell?.columnHeader || !visible(world, node)) continue;
    const table = tableScope(node);
    const list = headers.get(table) ?? [];
    list.push({ x: cell.x, text: cellText(world, node) });
    headers.set(table, list);
  }
  for (const node of world.nodes) {
    const row = physicalRow(node);
    if (!row || (onlyRow && row !== onlyRow)) continue;
    const text = cellText(world, node);
    if (!text) continue;
    const cell = node.atom.tableCell!;
    const headings = headers.get(tableScope(node));
    const columns = headings?.filter((h) => Math.abs(h.x - cell.x) <= 2);
    const header = columns?.length === 1 ? columns[0].text : undefined;
    const cells = rows.get(row) ?? [];
    cells.push({ cell: cell.cell, text, header, hasHeaders: !!headings });
    rows.set(row, cells);
  }
  return rows;
}

/** Prefer a short record reference. Plain numbers require a clearly identified column. */
export function learnRow(
  world: CycladeWorld,
  target: CycladeNode,
  secrets?: ReadonlySet<string>,
): SemanticAnchorRelativeTo | undefined {
  const row = physicalRow(target);
  if (!row || !visible(world, target)) return;
  const sensitive = (s: string) =>
    detectLiteralSecret(s) || (secrets?.size && [...secrets].some((v) => v && s.includes(v)));
  const cells = indexRows(world, row).get(row) ?? [];
  const choices = cells.filter(
    ({ cell, text, header }) =>
      cell !== target.atom.tableCell!.cell &&
      (isReference(text) || (header && idColumn.test(header) && /^\d{1,15}$/.test(text))) &&
      !sensitive(text),
  );
  const named = choices.filter((c) => c.header && idColumn.test(c.header));
  const pool = named.length ? named : choices;
  if (pool.length !== 1) return;
  const { text, header } = pool[0];
  const column = header && header.length <= 64 && !/[{}]/.test(header) && !sensitive(header) ? header : undefined;
  const ref = { relation: 'SAME_ROW', containsText: text, ...(column ? { column } : {}) } as const;
  // An interval such as "1h" has the shape of an alphanumeric reference.
  // On recording only, prefer the checkbox's own visible row caption when
  // the interval repeats. Never reinterpret an existing trace or an ID column.
  if (!named.length && column && /^\d+(?:ms|s|m|min|h|d|w)$/i.test(text) &&
      target.atom.isNativeCheckRadio && target.atom.inputType === 'checkbox' && !target.atom.texte.trim()) {
    const caption = normalizeLabel(world.labelOf(target.idx));
    const titles = cells.filter(c => c.cell !== target.atom.tableCell!.cell &&
      c.text.length >= 3 && c.text.length <= 100 && !/[{}|]/.test(c.text) &&
      normalizeLabel(c.text) === caption && !sensitive(c.text));
    if (titles.length === 1) {
      const current = locateRow(world, ref);
      if ('error' in current && current.error === 'row_ambiguous') {
        const title = { relation: 'SAME_ROW', containsText: titles[0].text } as const;
        const proposed = locateRow(world, title);
        if ('matches' in proposed && proposed.matches(target.idx)) return title;
      }
    }
  }
  return ref;
}

export type RowMatch = { matches: (idx: number) => boolean } | { error: 'row_missing' | 'row_ambiguous' };

/** A row constraint is a hard precondition, even with relaxed score/margin or preferFirstMatch. */
export function locateRow(world: CycladeWorld, spec: SemanticAnchorRelativeTo): RowMatch {
  const key = normalizeLabel(spec.containsDynamic ?? spec.containsText ?? '');
  const column = normalizeLabel(spec.column ?? '');
  if (!key || (spec.containsText !== undefined && spec.containsDynamic !== undefined))
    return { error: 'row_missing' };
  let match: string | undefined;
  for (const [row, cells] of indexRows(world)) {
    const found = cells.some((c) => {
      if (normalizeLabel(c.text) !== key) return false;
      if (!column) return true;
      if (c.hasHeaders) return normalizeLabel(c.header ?? '') === column;
      // Responsive tables can hide all headings. Only an unambiguous reference survives.
      return isReference(c.text) && cells.filter((other) => isReference(other.text)).length === 1;
    });
    if (!found) continue;
    if (match) return { error: 'row_ambiguous' };
    match = row;
  }
  if (!match) return { error: 'row_missing' };
  return { matches: (idx) => physicalRow(world.nodes[idx]) === match && visible(world, world.nodes[idx]) };
}

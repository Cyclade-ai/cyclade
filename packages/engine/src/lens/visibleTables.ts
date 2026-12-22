import type { CycladeNode, CycladeWorld } from '../brain/world';
import { isInOverlay } from '../shared/regions';

export interface VisibleTable {
  minY: number;
  left: number;
  right: number;
  captionId?: number;
  stacked?: boolean;
  /** Rows → physical columns → visible node ids. Empty slots have no inferred text. */
  grid: number[][][];
  header: boolean;
}

export function inOverlay(node: CycladeNode): boolean {
  return isInOverlay(node);
}

/** Snapshot indices are local to one document. Never align cells across frames or layers. */
function layerScope(node: CycladeNode): string {
  const a = node.atom;
  const layer = inOverlay(node) ? `${a.zPlane}:${Math.max(0, a.fixedRootId)}` : '';
  return `${a.frameSessionId ?? ''}:${a.frameId ?? ''}:${a.frameOwnerBackendId ?? 0}:${layer}`;
}

export function tableScope(node: CycladeNode): string {
  const a = node.atom;
  if (!a.tableCell && !a.frameId && !a.frameSessionId && !a.frameOwnerBackendId && !inOverlay(node)) return '';
  return `${layerScope(node)}:${node.atom.tableCell?.table ?? ''}`;
}

interface Cell {
  ids: number[];
  x: number;
  y: number;
  header: boolean;
}

/**
 * Keep a two-level heading with its data when the text budget drops rows.
 * Only combine plain titles whose visible cell edges tile the parent span.
 * The evidence and action APIs always use the original physical cells.
 */
export function groupedHeadings(
  table: VisibleTable, rows: string[][], world: CycladeWorld,
): string[] | undefined {
  if (!table.header || table.stacked || table.grid.length < 3) return;
  const [upper, lower, body] = table.grid;
  const hint = (id: number) => world.nodes[id].atom.tableCell!;
  if (!lower.every(ids => ids.every(id => hint(id).columnHeader)) ||
      !body.some(ids => ids.some(id => !hint(id).columnHeader))) return;
  const result = rows[0].slice();
  let groups = 0;
  for (let i = 0; i < lower.length;) {
    if (!lower[i].length) { i++; continue; }
    if (upper[i].length !== 1 || !rows[0][i] || world.nodes[upper[i][0]].interactive) return;
    const parent = hint(upper[i][0]);
    const end = parent.x + parent.width;
    let edge = parent.x, j = i;
    while (j < lower.length && (j === i || !upper[j].length) && lower[j].length) {
      if (lower[j].length !== 1 || !rows[1][j] || world.nodes[lower[j][0]].interactive) return;
      const child = hint(lower[j][0]);
      if (child.y <= parent.y || Math.abs(child.x - edge) > 2 || child.width <= 2) return;
      edge = child.x + child.width;
      if (edge > end + 2) return;
      result[j] = rows[0][i] + ' / ' + rows[1][j];
      j++;
    }
    if (j - i < 2 || Math.abs(edge - end) > 2) return;
    groups++;
    i = j;
  }
  return groups ? result : undefined;
}

function reconstruct(ids: number[], world: CycladeWorld): VisibleTable | undefined {
  const rows = new Map<number, Map<number, Cell>>();
  let minY = Infinity, left = Infinity, right = -Infinity;
  for (const id of ids) {
    const atom = world.nodes[id].atom;
    const hint = atom.tableCell!;
    let row = rows.get(hint.row);
    if (!row) {
      row = new Map();
      rows.set(hint.row, row);
    }
    let cell = row.get(hint.cell);
    if (!cell) {
      cell = { ids: [], x: hint.x, y: hint.y, header: hint.columnHeader };
      row.set(hint.cell, cell);
    }
    cell.ids.push(id);
    minY = Math.min(minY, hint.y);
    left = Math.min(left, hint.x);
    right = Math.max(right, hint.x + hint.width);
  }
  if (rows.size < 2) return;

  // Use cell edges, not text or button positions. Never allocate from page-supplied
  // aria-colindex/colspan. A CSS reflow can stack several cells at the same X.
  const ordered = [...rows.values()].map(row => {
    const cells = [...row.values()].sort((a, b) => a.x - b.x);
    return { cells, y: Math.min(...cells.map(c => c.y)) };
  }).sort((a, b) => a.y - b.y);
  // A row partly underneath a sticky header can start above it in document
  // coordinates. Keep the one painted header ahead of its records. Never
  // promote a mid-table section or guess among several header bands.
  const pinned = ordered.filter(r => r.cells.every(c => c.header &&
    world.nodes[c.ids[0]].atom.tableCell?.stickyHeaderBottom !== undefined));
  if (pinned.length === 1 && pinned[0] !== ordered[0] &&
      ordered.every(r => r === pinned[0] || !r.cells.some(c => c.header))) {
    const head = pinned[0];
    const firstRow = world.nodes[ordered[0].cells[0].ids[0]].atom.tableCell!;
    if (world.nodes[head.cells[0].ids[0]].atom.tableCell!.row < firstRow.row) {
      ordered.splice(ordered.indexOf(head), 1);
      ordered.unshift(head);
    }
  }
  const starts: number[] = [];
  for (const x of ordered.flatMap(r => r.cells.map(c => c.x)).sort((a, b) => a - b)) {
    if (!starts.length || x - starts[starts.length - 1] > 2) starts.push(x);
    if (starts.length > 32) return;
  }
  const header = ordered[0].cells.every(c => c.header);
  const wrapped = ordered.filter(({ cells }) => cells.some((c, i) =>
    i > 0 && c.x - cells[i - 1].x <= 2 && Math.abs(c.y - cells[i - 1].y) > 2));
  if (wrapped.length >= 2 && ordered.every(r => r.cells.length <= 32)) {
    // A logical record remains one line. Avoid inventing column offsets when
    // CSS stacks the cells or when some of those cells are empty.
    const grid = ordered.map(({ cells }) => cells
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .map(c => c.ids));
    return { minY, left, right, grid, header, stacked: true };
  }
  if (starts.length < 2) return;

  const support = starts.map(() => 0);
  const grid: number[][][] = [];
  for (const row of ordered) {
    const slots = starts.map((): number[] => []);
    for (const cell of row.cells) {
      const col = starts.findIndex(x => Math.abs(x - cell.x) <= 2);
      if (col < 0 || slots[col].length) return;
      support[col]++;
      slots[col] = cell.ids;
    }
    grid.push(slots);
  }
  if (support.filter(count => count >= 2).length < 2) return;
  return { minY, left, right, grid, header };
}

/** Run after visibility, fusion and label filtering, before predicting separate side rails. */
export function indexVisibleTables(
  ids: number[], world: CycladeWorld, consumed: ReadonlySet<number>,
): Map<number, VisibleTable> {
  const groups = new Map<string, number[]>();
  for (const id of ids) {
    const node = world.nodes[id];
    if (!node.atom.tableCell || consumed.has(id)) continue;
    const scope = tableScope(node);
    const group = groups.get(scope);
    if (group) group.push(id);
    else groups.set(scope, [id]);
  }
  const byId = new Map<number, VisibleTable>();
  const byLayer = new Map<string, VisibleTable[]>();
  for (const group of groups.values()) {
    const table = reconstruct(group, world);
    if (!table) continue;
    for (const id of group) byId.set(id, table);
    const layer = layerScope(world.nodes[group[0]]);
    const peers = byLayer.get(layer);
    if (peers) peers.push(table);
    else byLayer.set(layer, [table]);
  }
  if (!byId.size) return byId;

  // If two sections sit side by side, XY-Cut can emit both titles before the
  // first table. Only bind a local title that fits fully over exactly one table.
  for (const id of ids) {
    const node = world.nodes[id];
    const a = node.atom;
    if (a.tableCell || node.interactive || consumed.has(id) ||
        !(a.tag === 'CAPTION' || /^H[1-6]$/.test(a.tag) || a.roleAttr === 'heading')) continue;
    const peers = byLayer.get(layerScope(node));
    if (!peers || peers.length < 2) continue;
    const [x, y, w, h] = a.docRect;
    const matches = peers.filter(t => x >= t.left - 4 && x + w <= t.right + 4 &&
      t.minY - (y + h) >= -2 && t.minY - (y + h) <= 48);
    if (matches.length !== 1) continue;
    const table = matches[0];
    if (table.captionId !== undefined) {
      const prev = world.nodes[table.captionId].atom.docRect;
      if (prev[1] + prev[3] >= y + h) continue;
      byId.delete(table.captionId);
    }
    table.captionId = id;
    byId.set(id, table);
  }
  return byId;
}

import type { CycladeNode, CycladeWorld } from '../brain/world';
import { redactTaintedText } from '../lens/project1d';
import { indexVisibleTables, inOverlay, type VisibleTable } from '../lens/visibleTables';
import { matchesCaption, renderKinds, type RenderKind } from '../retina/rendered-text';
import { modalScope } from '../retina/modal-scope';

/** Both columns are named by their visible headers. Only one visible record may match the key. */
export interface CellExpectation {
  key: string;
  row: string;
  column: string;
  value: string;
}

/** Project visible values from a single table, in the caller's row and column order. */
export interface CellQuery {
  key: string;
  rows: readonly string[];
  columns: readonly string[];
}

export type CellReadHint =
  | 'header_offscreen'
  | 'multi_node_cell'
  | 'duplicate_leaf_column'
  | 'table_atom_cap'
  | 'multiple_rows'
  | 'no_visible_table';

export type CellReadResult =
  | { ok: true; values: string[][] }
  | { ok: false; reason: 'ambiguous' | 'missing' | 'blocked' | 'unstable'; hint?: CellReadHint };

/** Click only in the expected initial state and verify a distinct result on the same record. */
export interface RowChangeTarget extends CellExpectation {
  change: readonly [column: string, before: string, after: string];
  /** Optionally open this exact HTTP(S) page before checking the record. */
  open?: string;
  /** Optional visible message required alongside the new cell value. */
  text?: string;
}

export interface RowChange {
  open?: string;
  before: CellExpectation;
  after: VisibleExpectation;
}

/** All supplied conditions must hold in the same main-frame observation. */
export interface VisibleExpectation {
  url?: string;
  text?: string;
  cells?: readonly CellExpectation[];
  /** One exact painted caption or styled text run. No selectors or field values. */
  rendered?: { kind: RenderKind; text: string };
}

export type EvidenceField = 'url' | 'text' | 'rendered' | `cells[${number}]`;
export interface EvidenceChecks {
  /** These are condition names, never values from the page. */
  missing: EvidenceField[];
  ambiguous: EvidenceField[];
}

function clean(s: string): string {
  return s.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

function validText(s: unknown): s is string {
  return typeof s === 'string' && s.length <= 160 && !!clean(s);
}

function record(value: unknown, keys: string[]): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) && Object.keys(value).every((key) => keys.includes(key))
  );
}

/** Take a bounded copy before opening a page. Normalize the same way as cell checks. */
export function parseCellQuery(query: CellQuery): CellQuery {
  const axis = (values: readonly string[]) => {
    if (!Array.isArray(values) || !values.length || values.length > 8) {
      throw new TypeError('Expected 1–8 rows and 1–8 columns.');
    }
    const copy = Array.from(values, value => {
      if (!validText(value)) throw new TypeError('Expected a nonempty label up to 160 characters.');
      return clean(value);
    });
    if (new Set(copy).size !== copy.length) throw new TypeError('Use distinct rows and distinct columns.');
    return copy;
  };
  if (!record(query, ['key', 'rows', 'columns']) || !validText(query.key)) {
    throw new TypeError('Expected a table key, rows and columns.');
  }
  const key = clean(query.key), rows = axis(query.rows), columns = axis(query.columns);
  if (columns.includes(key) || rows.length * columns.length > 16) {
    throw new TypeError('Select up to 16 values outside the key column.');
  }
  return { key, rows, columns };
}

export function validateExpectation(e: VisibleExpectation): void {
  if (!record(e, ['url', 'text', 'cells', 'rendered']) || !Object.keys(e).length) {
    throw new TypeError('until expects visible text or a nonempty object with url, text, rendered or cells.');
  }
  if ('url' in e) {
    const s = e.url;
    if (
      typeof s !== 'string' ||
      s.length > 2048 ||
      !/^https?:\/\/[^/]/i.test(s) ||
      /[?#\\\s\u0000-\u001f]/u.test(s) ||
      s.split('/')[2].includes('@') ||
      !URL.canParse(s)
    ) {
      throw new TypeError('until.url requires an HTTP(S) address without credentials, query or fragment.');
    }
  }
  if ('text' in e && !validText(e.text)) throw new TypeError('until.text requires 1–160 characters.');
  if ('rendered' in e) {
    const r = e.rendered;
    if (!r || !record(r, ['kind', 'text']) || !renderKinds.includes(r.kind) || !validText(r.text)) {
      throw new TypeError('until.rendered requires a supported kind and 1–160 characters of text.');
    }
  }
  if ('cells' in e) {
    if (!Array.isArray(e.cells) || !e.cells.length || e.cells.length > 8) {
      throw new TypeError('until.cells requires 1–8 cell checks.');
    }
    for (const cell of e.cells) {
      if (
        !record(cell, ['key', 'row', 'column', 'value']) ||
        !validText(cell.key) ||
        !validText(cell.row) ||
        !validText(cell.column) ||
        !validText(cell.value) ||
        clean(cell.key) === clean(cell.column)
      ) {
        throw new TypeError(
          'Each cell needs key, row, column and value (1–160 characters), with distinct headers.',
        );
      }
    }
  }
}

/** Copy the request before the first await. Unknown fields must never turn a guarded click into a plain one. */
export function parseCellTarget(target: CellExpectation | RowChangeTarget): {
  cell: CellExpectation;
  change?: RowChange;
} {
  if (!target || !('change' in target)) {
    validateExpectation({ cells: [target] });
    return { cell: { ...target } };
  }
  if (!record(target, ['key', 'row', 'column', 'value', 'change', 'open', 'text']) ||
      !Array.isArray(target.change) || target.change.length !== 3) {
    throw new TypeError('Expected a cell target with change: [column, before, after].');
  }
  const { key, row, column, value, open, text } = target;
  const [state, from, to] = target.change;
  const cell = { key, row, column, value };
  const before = { key, row, column: state, value: from };
  const after = { cells: [{ ...before, value: to }], ...('text' in target && { text }) };
  validateExpectation({ cells: [cell, before], ...('open' in target && { url: open }) });
  validateExpectation(after);
  if (clean(column) === clean(state) || clean(from) === clean(to)) {
    throw new TypeError('Use distinct action and state columns and distinct before and after values.');
  }
  return { cell, change: { open: open && new URL(open).href, before, after } };
}

/** Never treat a field value, accessibility fallback or inactive layer as visible text. */
export function readable(
  node: CycladeNode,
  world: CycladeWorld,
  masked: ReadonlySet<number>,
  allowComboCaption = false,
): boolean {
  const a = node.atom;
  const scope = modalScope.get(world.retina.champ);
  if (
    !a.inViewport ||
    a.occluded ||
    a.opticallyInvisible ||
    a.textMasked ||
    a.ariaLabelOnly ||
    a.externalLabelBids?.length ||
    a.tag.startsWith('::') ||
    masked.has(a.backendId) ||
    (scope && (a.frameDepth || a.frameSessionId || !scope.has(a.backendId))) ||
    !a.texte ||
    a.isEditable ||
    a.isNativeInput ||
    a.isNativeSelect ||
    a.isNativeCheckRadio ||
    /^(INPUT|TEXTAREA|SELECT|OPTION|IMG|VIDEO|CANVAS)$/.test(a.tag) ||
    /^(textbox|searchbox|spinbutton|slider)$/.test(a.roleAttr) ||
    (a.roleAttr === 'combobox' && !allowComboCaption) ||
    (world.blockingOverlay && !inOverlay(node))
  )
    return false;
  const [x, y, w, h] = a.vpRect;
  return (
    w >= 2 &&
    h >= 2 &&
    x + w > 2 &&
    y + h > 4 &&
    x < world.viewport.width - 2 &&
    y < world.viewport.height - 8
  );
}

interface ResolvedTableHeaders {
  headerRows: number;
  leafHeads: number[][];
  leafLabels: Array<string | undefined>;
  groupedLabels: Array<string | undefined>;
  multiLevel: boolean;
}

interface TableEvidence {
  tables: Set<VisibleTable>;
  words: Map<number, string>;
  controls: Map<number, string>;
  headers: Map<VisibleTable, ResolvedTableHeaders | null>;
  seen: boolean;
  rendered: number;
}

interface CellMatch {
  table: VisibleTable;
  col: number;
  ids: number[];
  heads: number[][];
  headLabels: Array<string | undefined>;
  cells: number[][];
}

function resolveTableHeaders(
  table: VisibleTable,
  world: CycladeWorld,
  words: Map<number, string>,
): ResolvedTableHeaders | null {
  if (table.stacked || !table.header || table.grid.length < 2) return null;
  const colCount = table.grid[0]?.length ?? 0;
  if (colCount === 0) return null;
  const cell = (ids: number[]) => world.nodes[ids[0]].atom.tableCell!;
  const singleWord = (ids: number[]) => (ids.length === 1 ? words.get(ids[0]) : undefined);
  const isHeaderCell = (ids: number[]) =>
    ids.length > 0 && ids.every((id) => Boolean(world.nodes[id].atom.tableCell?.columnHeader));

  let headerRows = 1;
  while (
    headerRows < table.grid.length &&
    table.grid[headerRows].some((ids) => ids.length > 0) &&
    table.grid[headerRows].every((ids) => ids.length === 0 || isHeaderCell(ids))
  ) {
    headerRows++;
  }
  if (headerRows >= table.grid.length) return null;
  if (!table.grid[headerRows].some((ids) => ids.some((id) => !world.nodes[id].atom.tableCell?.columnHeader))) {
    return null;
  }

  if (headerRows === 1) {
    const leafHeads = table.grid[0];
    const leafLabels = leafHeads.map(singleWord);
    return { headerRows: 1, leafHeads, leafLabels, groupedLabels: leafLabels, multiLevel: false };
  }

  const leafRow = new Array<number>(colCount).fill(-1);
  const leafHeads: number[][] = Array.from({ length: colCount }, () => []);
  const leafLabels: Array<string | undefined> = new Array(colCount).fill(undefined);
  for (let c = 0; c < colCount; c++) {
    for (let r = headerRows - 1; r >= 0; r--) {
      if (table.grid[r][c].length > 0) {
        leafRow[c] = r;
        leafHeads[c] = table.grid[r][c];
        leafLabels[c] = singleWord(leafHeads[c]);
        break;
      }
    }
  }

  const prefixes: string[][] = Array.from({ length: colCount }, () => []);
  for (let r = 0; r < headerRows - 1; r++) {
    const row = table.grid[r];
    for (let i = 0; i < colCount; i++) {
      const parentIds = row[i];
      if (!parentIds.length) continue;
      if (r === leafRow[i]) {
        const p = cell(parentIds);
        const pEnd = p.x + p.width;
        for (let j = i + 1; j < colCount && !row[j].length; j++) {
          if (leafRow[j] > r && leafHeads[j].length) {
            const child = cell(leafHeads[j]);
            if (child.x < pEnd - 2) return null;
          }
        }
        continue;
      }
      const parentText = singleWord(parentIds);
      if (!parentText) return null;
      const parent = cell(parentIds);
      const end = parent.x + parent.width;
      let edge = parent.x;
      let j = i;
      let childrenCount = 0;
      while (j < colCount && (j === i || !row[j].length)) {
        let nextR = -1;
        for (let rr = r + 1; rr < headerRows; rr++) {
          if (table.grid[rr][j].length) {
            nextR = rr;
            break;
          }
        }
        if (nextR < 0) break;
        const childIds = table.grid[nextR][j];
        const child = cell(childIds);
        if (child.y <= parent.y || Math.abs(child.x - edge) > 2 || child.width <= 2) return null;
        const childEnd = child.x + child.width;
        if (childEnd > end + 2) return null;
        let nextJ = j + 1;
        while (
          nextJ < colCount &&
          !row[nextJ].length &&
          !table.grid[nextR][nextJ].length &&
          leafRow[nextJ] > nextR &&
          leafHeads[nextJ].length &&
          cell(leafHeads[nextJ]).x + cell(leafHeads[nextJ]).width <= childEnd + 2
        ) {
          nextJ++;
        }
        edge = childEnd;
        childrenCount++;
        j = nextJ;
        if (Math.abs(edge - end) <= 2) break;
      }
      if (j - i < 2 || childrenCount < 2 || Math.abs(edge - end) > 2) return null;
      for (let k = i; k < j; k++) {
        prefixes[k].push(parentText);
      }
    }
  }

  const groupedLabels = leafLabels.map((lbl, c) =>
    lbl ? (prefixes[c].length ? [...prefixes[c], lbl].join(' / ') : lbl) : undefined,
  );
  return { headerRows, leafHeads, leafLabels, groupedLabels, multiLevel: true };
}

function tableIdOf(table: VisibleTable, world: CycladeWorld): number | undefined {
  for (const row of table.grid) {
    for (const ids of row) {
      for (const id of ids) {
        const tid = world.nodes[id]?.atom.tableCell?.table;
        if (tid !== undefined) return tid;
      }
    }
  }
  return undefined;
}

function resolveCell(
  { key, row, column }: Pick<CellExpectation, 'key' | 'row' | 'column'>,
  world: CycladeWorld,
  { tables, words, headers }: TableEvidence,
  diag?: { hint?: CellReadHint },
): CellMatch | 'missing' | 'ambiguous' {
  const incompleteSet = world.retina.champ.incompleteVisibleTables;
  const incompleteHeaderSet = world.retina.champ.incompleteVisibleTableHeaders;
  if (world.retina.champ.incompleteVisibleTable && !incompleteSet) {
    if (diag) diag.hint = 'table_atom_cap';
    return 'ambiguous';
  }
  const exact = (ids: number[], s: string) => ids.length === 1 && words.get(ids[0]) === clean(s);
  const cell = (ids: number[]) => world.nodes[ids[0]].atom.tableCell!;
  const aligned = (head: number[], data: number[]) => {
    const a = cell(head),
      b = cell(data);
    return (
      a.columnHeader &&
      !b.columnHeader &&
      Math.abs(a.x - b.x) <= 2 &&
      Math.abs(a.width - b.width) <= 2 &&
      a.y < b.y && (a.stickyHeaderBottom === undefined || a.stickyHeaderBottom <= b.y + 1)
    );
  };
  const keyClean = clean(key);
  const colClean = clean(column);
  let records = 0;
  let match: CellMatch | undefined;
  let sawIncompleteUnmatchedTable = false;
  let sawHeaderlessTable = false;
  const provenDisjointIncompleteIds = new Set<number>();
  for (const table of tables) {
    const tid = incompleteSet ? tableIdOf(table, world) : undefined;
    const isTableIncomplete = tid !== undefined && Boolean(incompleteSet?.has(tid));
    if (table.stacked || !table.header) {
      if (!table.header) sawHeaderlessTable = true;
      if (isTableIncomplete) sawIncompleteUnmatchedTable = true;
      continue;
    }
    let hdr = headers.get(table);
    if (hdr === undefined) {
      hdr = resolveTableHeaders(table, world, words);
      headers.set(table, hdr);
    }
    if (!hdr) {
      sawHeaderlessTable = true;
      if (isTableIncomplete) sawIncompleteUnmatchedTable = true;
      continue;
    }
    const heads = hdr.leafHeads;
    const matchesHeader = (c: number, targetName: string) =>
      heads[c].length === 1 && (hdr.leafLabels[c] === targetName || hdr.groupedLabels[c] === targetName);
    const keys = heads.flatMap((_, i) => (matchesHeader(i, keyClean) ? [i] : []));
    const cols = heads.flatMap((_, i) => (matchesHeader(i, colClean) ? [i] : []));
    if (!keys.length) {
      // Only treat this incomplete table as proven disjoint when ALL of its visible header cells survived and lack `keyClean`.
      if (isTableIncomplete && tid !== undefined && !incompleteHeaderSet?.has(tid)) {
        provenDisjointIncompleteIds.add(tid);
      }
      continue;
    }
    // Per-table fail-closed guard: reject when THIS matching table lost visible cells to the atom cap.
    if (isTableIncomplete) {
      if (diag) diag.hint = 'table_atom_cap';
      return 'ambiguous';
    }
    for (let i = hdr.headerRows; i < table.grid.length; i++) {
      const cells = table.grid[i];
      for (const k of keys) {
        if (cells[k].length > 1 && cells[k].some(id => words.get(id) === clean(row))) {
          if (diag) diag.hint = 'multi_node_cell';
          return 'ambiguous';
        }
        if (!exact(cells[k], row)) continue;
        // Count identities before filtering by the desired value. Never pick
        // a winner by dropping rows with empty or incorrect result cells.
        if (++records > 1) {
          if (diag) diag.hint = 'multiple_rows';
          return 'ambiguous';
        }
        if (keys.length !== 1 || cols.length > 1) {
          if (diag) diag.hint = 'duplicate_leaf_column';
          return 'ambiguous';
        }
        if (!cols.length) continue;
        const c = cols[0];
        if (c === k) return 'ambiguous';
        if (!cells[c].length) continue;
        const left = cell(cells[k]),
          right = cell(cells[c]);
        if (
          !aligned(heads[k], cells[k]) ||
          !aligned(heads[c], cells[c]) ||
          Math.abs(left.y - right.y) > 2 ||
          (!hdr.multiLevel && Math.abs(cell(heads[k]).y - cell(heads[c]).y) > 2) ||
          Math.min(left.x + left.width, right.x + right.width) > Math.max(left.x, right.x) + 2
        ) {
          return 'ambiguous';
        }
        match = { table, col: c, ids: cells[c], cells, heads, headLabels: hdr.groupedLabels };
      }
    }
  }
  const hasUnverifiedIncompleteTable =
    sawIncompleteUnmatchedTable ||
    (incompleteSet !== undefined && [...incompleteSet].some((tid) => !provenDisjointIncompleteIds.has(tid)));
  if (hasUnverifiedIncompleteTable) {
    if (diag) diag.hint = 'table_atom_cap';
    return 'ambiguous';
  }
  if (!match && diag) {
    if (tables.size === 0) diag.hint = 'no_visible_table';
    else if (sawHeaderlessTable) diag.hint = 'header_offscreen';
  }
  return match ?? 'missing';
}

function failedCellRead(reason: 'ambiguous' | 'missing' | 'blocked' | 'unstable', hint?: CellReadHint): CellReadResult {
  const out: CellReadResult = { ok: false, reason };
  if (hint) {
    Object.defineProperty(out, 'hint', { value: hint, enumerable: false, configurable: true });
  }
  return out;
}

/** All or nothing. No joins across tables, no fallback to a field or an accessibility label. */
export function projectCells(
  query: CellQuery,
  world: CycladeWorld,
  masked: ReadonlySet<number>,
  secrets: ReadonlySet<string>,
): CellReadResult {
  if (world.pageSignals?.antiBot?.blocked || (world.pageSignals?.httpStatus ?? 0) >= 400 ||
      world.blockingOverlay || !world.retina.cropBatch) return failedCellRead('blocked');
  const frame = collect(world, masked, secrets);
  const values: string[][] = [];
  let matchedTable: VisibleTable | undefined;
  for (const row of query.rows) {
    const line: string[] = [];
    for (const column of query.columns) {
      const diag: { hint?: CellReadHint } = {};
      const match = resolveCell({ key: query.key, row, column }, world, frame, diag);
      if (typeof match === 'string') return failedCellRead(match, diag.hint);
      if (match.ids.length !== 1) {
        return failedCellRead('ambiguous', 'multi_node_cell');
      }
      if (matchedTable && matchedTable !== match.table) {
        return failedCellRead('ambiguous');
      }
      matchedTable = match.table;
      const value = frame.words.get(match.ids[0]);
      if (!value || value.length > 160 || /[\u0000-\u001f\u007f]/u.test(value)) {
        return failedCellRead('missing');
      }
      line.push(value);
    }
    values.push(line);
  }
  return { ok: true, values };
}

export function inspectExpectation(
  e: VisibleExpectation,
  world: CycladeWorld,
  masked: ReadonlySet<number>,
  secrets: ReadonlySet<string>,
): EvidenceChecks {
  const missing: EvidenceField[] = [],
    ambiguous: EvidenceField[] = [];
  if (e.url && (world.url !== new URL(e.url).href || redactTaintedText(world.url, secrets) !== world.url)) {
    missing.push('url');
  }
  if (!e.cells && !e.text && !e.rendered) return { missing, ambiguous };
  const frame = collect(world, masked, secrets, e.text && clean(e.text), !!e.cells, e.rendered);
  if (e.text && !frame.seen) missing.push('text');
  if (e.rendered && !frame.rendered) missing.push('rendered');
  else if (frame.rendered > 1) ambiguous.push('rendered');
  e.cells?.forEach((expected, i) => {
    const match = resolveCell(expected, world, frame);
    const field = `cells[${i}]` as const;
    if (match === 'ambiguous' || (match !== 'missing' && match.ids.length > 1)) ambiguous.push(field);
    else if (match === 'missing' || frame.words.get(match.ids[0]) !== clean(expected.value)) missing.push(field);
  });
  return { missing, ambiguous };
}

/** A structured click uses the same physical cell and exact key as the postcondition. */
export function resolveCellControl(
  e: CellExpectation,
  world: CycladeWorld,
  masked: ReadonlySet<number>,
  secrets: ReadonlySet<string>,
  before?: CellExpectation,
): { node: CycladeNode; rowText: string } | 'missing' | 'ambiguous' | 'precondition' {
  if (world.pageSignals?.antiBot?.blocked || (world.pageSignals?.httpStatus ?? 0) >= 400) return 'missing';
  const frame = collect(world, masked, secrets);
  const match = resolveCell(e, world, frame);
  if (typeof match === 'string') return match;
  const matches = match.ids.filter((id) => frame.controls.get(id) === clean(e.value));
  if (matches.length !== 1) return matches.length ? 'ambiguous' : 'missing';
  if (before) {
    const state = resolveCell(before, world, frame);
    if (state === 'ambiguous' || (state !== 'missing' && (state.ids.length > 1 || state.col === match.col))) {
      return 'ambiguous';
    }
    if (state === 'missing' || state.cells !== match.cells ||
        frame.words.get(state.ids[0]) !== clean(before.value)) return 'precondition';
  }
  // A row can retain its key and control while another operator changes its
  // status or amount. Compare only readable, single-value fields on this row.
  // Keep the text local to this gesture. Never expose it in an error or trace.
  const word = (ids: number[]) => ids.length === 1 ? frame.words.get(ids[0]) : undefined;
  const fields = match.cells.flatMap((ids, i) => {
    if (ids === match.ids) return [];
    const heading = match.headLabels[i] ?? word(match.heads[i]), value = word(ids);
    return heading && value ? [[heading, value]] : [];
  });
  return { node: world.nodes[matches[0]], rowText: JSON.stringify(fields) };
}

function collect(
  world: CycladeWorld,
  masked: ReadonlySet<number>,
  secrets: ReadonlySet<string>,
  text?: string,
  needTables = true,
  caption?: VisibleExpectation['rendered'],
): TableEvidence {
  const ids: number[] = [];
  const words = new Map<number, string>();
  const controls = new Map<number, string>();
  let seen = false;
  let rendered = 0;
  const expected = caption && clean(caption.text);
  for (const node of world.nodes) {
    const a = node.atom;
    if (
      a.frameDepth ||
      a.frameOwnerBackendId ||
      a.frameSessionId ||
      !a.inViewport ||
      a.scrollClippedOut ||
      a.occluded ||
      a.opticallyInvisible ||
      (world.blockingOverlay && !inOverlay(node))
    )
      continue;
    const table = needTables && a.tableCell;
    // A header can contain a visible title and a sort icon with an accessible
    // name only. Neither an empty icon nor its unpainted name is a second title.
    if (table && (!table.columnHeader || (a.texte && !a.ariaLabelOnly))) ids.push(node.idx);
    const candidate = caption && matchesCaption(a, caption.kind);
    if ((!text && !table && !candidate) || a.isClipped || a.tableCell?.clippedText ||
        !readable(node, world, masked, candidate)) continue;
    const [x, y, w, h] = a.vpRect;
    if (x < -1 || y < -1 || x + w > world.viewport.width + 1 || y + h > world.viewport.height + 1) continue;
    const word = clean(a.texte);
    if (word !== text && !table && !(candidate && word === expected)) continue;
    if (redactTaintedText(a.texte, secrets) !== a.texte ||
        (word !== a.texte && redactTaintedText(word, secrets) !== word)) continue;
    if (candidate && word === expected) rendered++;
    // A noneditable combobox can prove its own visible caption only.
    if (a.roleAttr === 'combobox') continue;
    if (word === text) seen = true;
    if (
      table &&
      a.backendId > 0 &&
      (a.tag === 'BUTTON' || (a.tag === 'A' && a.isNativeLink) || a.roleAttr === 'button')
    ) {
      controls.set(node.idx, word);
    }
    // Linked identifiers and sortable headers are also the visible text of
    // their cells. An action button in a data row is never a record key.
    if (
      table &&
      (table.columnHeader || (!a.isNativeButton && !/^(button|checkbox|radio|switch)$/.test(a.roleAttr)))
    ) {
      words.set(node.idx, word);
    }
  }
  const tables = new Set(indexVisibleTables(ids, world, new Set()).values());
  return { tables, words, controls, headers: new Map(), seen, rendered };
}

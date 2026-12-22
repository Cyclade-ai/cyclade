import type { CycladeWorld } from '../brain/world';
import { cellLinkRuns } from '../retina/rendered-text';
import type { ViewLine } from './selection';
import { groupedHeadings, type VisibleTable } from './visibleTables';
import {
  redactTaintedText,
  renderNodePiece,
  type NodeRenderOptions,
  type SplicedProse,
} from './control-format';
import { isCompactCardBox, isDomTableNode, isExplicitTableNode } from './fusion';

export interface DetectedTable {
  nodeIds: Set<number>;
  rows: number[][];
  minY: number;
}

interface TableRowMeta {
  ids: number[];
  cells: Array<{ ids: number[]; x0: number; x1: number }>;
  cy: number;
  minY: number;
  maxY: number;
  explicitCount: number;
  domTableCount: number;
  hasHeadingOrLongProse: boolean;
  isTightToolbar: boolean;
}

function isProductRow(cells: TableRowMeta['cells'], pricedBoxes: ReadonlySet<number>, world: CycladeWorld): boolean {
  if (cells.length < 2 || pricedBoxes.size < cells.length) return false;
  const seen = new Set<number>();
  for (const cell of cells) {
    const box = world.nodes[cell.ids[0]].atom.boiteParente;
    if (!pricedBoxes.has(box) || seen.has(box)) return false;
    seen.add(box);
    let hasTitle = false;
    for (const id of cell.ids) {
      const nd = world.nodes[id];
      if (nd.atom.tableCell || nd.atom.boiteParente !== box) return false;
      if (nd.role40 === 'CARD_LINK' && nd.interactive && nd.atom.href) hasTitle = true;
    }
    if (!hasTitle) return false;
  }
  return true;
}

/** Loi 4 : Détection de Tableaux 2D (HTML/ARIA + Grilles Ligne-par-Ligne Alignées en X). */
export function detect2DTables(nodeIds: number[], world: CycladeWorld): DetectedTable[] {
  if (nodeIds.length < 4) return [];

  const byY = [...nodeIds].sort((a, b) => world.nodes[a].atom.docRect[1] - world.nodes[b].atom.docRect[1]);
  const rawRows: Array<{ ids: number[]; cy: number; minY: number; maxY: number; hasDomTable: boolean }> = [];
  const pricedBoxes = new Set<number>();
  for (const id of byY) {
    const nd = world.nodes[id];
    const r = nd.atom.docRect;
    const box = nd.atom.boiteParente;
    if (box >= 0 && nd.role40 === 'PRICE_VALUE' && !nd.atom.tableCell && !isExplicitTableNode(nd) && isCompactCardBox(world, box)) {
      pricedBoxes.add(box);
    }
    const cy = r[1] + r[3] * 0.5;
    const idDomTable = isDomTableNode(nd);
    const last = rawRows[rawRows.length - 1];
    // Ne jamais fusionner dans une même ligne un nœud empilé verticalement sous une cellule existante de la MÊME colonne X
    // (ex. cellule `rowspan=2` à gauche face à 2 lignes empilées dans la colonne de droite).
    const stackedBelowSameCol = Boolean(
      last &&
        last.ids.some((eid) => {
          const er = world.nodes[eid].atom.docRect;
          const xOverlap = Math.min(er[0] + er[2], r[0] + r[2]) - Math.max(er[0], r[0]);
          return xOverlap > 4 && r[1] >= er[1] + er[3] * 0.5;
        }),
    );
    const cyMatch = Boolean(
      last &&
        !stackedBelowSameCol &&
        Math.abs(cy - last.cy) <= Math.max(13, Math.min(r[3], last.maxY - last.minY) * 0.65),
    );
    // Cellules HTML/ARIA multi-lignes (`<td>`/`<th>` réels, jamais une simple prédiction neurale isolée) :
    // une cellule courte alignée en haut face à une cellule wrappée (`h <= 240px`) partage son bandeau Y sans chevauchement en X.
    const explicitMultiLineMatch = Boolean(
      last &&
        !cyMatch &&
        !stackedBelowSameCol &&
        (idDomTable || last.hasDomTable) &&
        Math.max(last.maxY, r[1] + r[3]) - Math.min(last.minY, r[1]) <= 240 &&
        Math.min(last.maxY, r[1] + r[3]) - Math.max(last.minY, r[1]) >=
          Math.min(r[3], last.maxY - last.minY) * 0.6 &&
        last.ids.every((eid) => {
          const er = world.nodes[eid].atom.docRect;
          return Math.min(er[0] + er[2], r[0] + r[2]) - Math.max(er[0], r[0]) <= 4;
        }),
    );
    if (last && (cyMatch || explicitMultiLineMatch)) {
      last.ids.push(id);
      last.minY = Math.min(last.minY, r[1]);
      last.maxY = Math.max(last.maxY, r[1] + r[3]);
      last.cy = (last.minY + last.maxY) * 0.5;
      if (idDomTable) last.hasDomTable = true;
    } else {
      rawRows.push({ ids: [id], cy, minY: r[1], maxY: r[1] + r[3], hasDomTable: idDomTable });
    }
  }

  const allRows: TableRowMeta[] = rawRows.map((row) => {
    row.ids.sort((a, b) => world.nodes[a].atom.docRect[0] - world.nodes[b].atom.docRect[0]);
    const cells: Array<{ ids: number[]; x0: number; x1: number }> = [];
    let explicitCount = 0;
    let domTableCount = 0;
    let hasHeadingOrLongProse = false;
    for (const id of row.ids) {
      const nd = world.nodes[id];
      const r = nd.atom.docRect;
      if (isExplicitTableNode(nd)) explicitCount++;
      if (isDomTableNode(nd)) domTableCount++;
      if (
        nd.role40 === 'HEADING_MAIN' ||
        nd.role40 === 'HEADING_SECTION' ||
        /^H[1-3]$/.test(nd.atom.tag) ||
        (!nd.interactive && nd.atom.texte.trim().length > 150)
      ) {
        hasHeadingOrLongProse = true;
      }
      const lastC = cells[cells.length - 1];
      if (lastC && r[0] - lastC.x1 <= 14 && !isExplicitTableNode(nd)) {
        lastC.ids.push(id);
        lastC.x1 = Math.max(lastC.x1, r[0] + r[2]);
      } else {
        cells.push({ ids: [id], x0: r[0], x1: r[0] + r[2] });
      }
    }
    let maxGap = 0;
    for (let k = 1; k < cells.length; k++) {
      maxGap = Math.max(maxGap, cells[k].x0 - cells[k - 1].x1);
    }
    const isTightToolbar = explicitCount === 0 && cells.length >= 4 && maxGap < 24;
    if (cells.length >= 4 && !isTightToolbar) {
      const lastCell = cells[cells.length - 1];
      const prevCell = cells[cells.length - 2];
      const lastIsOutlier = lastCell.ids.some((id) => {
        const nd = world.nodes[id];
        return (
          nd.role40 === 'HEADING_MAIN' ||
          nd.role40 === 'HEADING_SECTION' ||
          /^H[1-3]$/.test(nd.atom.tag) ||
          (!nd.interactive && nd.atom.texte.trim().length > 100)
        );
      });
      if (lastIsOutlier && lastCell.x0 - prevCell.x1 >= 120) {
        const removedSet = new Set(lastCell.ids);
        cells.pop();
        row.ids = row.ids.filter((id) => !removedSet.has(id));
        hasHeadingOrLongProse = row.ids.some((id) => {
          const nd = world.nodes[id];
          return (
            nd.role40 === 'HEADING_MAIN' ||
            nd.role40 === 'HEADING_SECTION' ||
            /^H[1-3]$/.test(nd.atom.tag) ||
            (!nd.interactive && nd.atom.texte.trim().length > 150)
          );
        });
        maxGap = 0;
        for (let k = 1; k < cells.length; k++) {
          maxGap = Math.max(maxGap, cells[k].x0 - cells[k - 1].x1);
        }
      }
    }
    const hasSvgText = row.ids.some((id) => world.nodes[id].atom.tag === 'TSPAN' || world.nodes[id].atom.tag === 'TEXT');
    const hasHtmlBlock = row.ids.some((id) => world.nodes[id].atom.tag !== 'TSPAN' && world.nodes[id].atom.tag !== 'TEXT');
    const isChartAxisGap =
      explicitCount === 0 &&
      ((hasSvgText && hasHtmlBlock && maxGap >= 160) || (cells.length === 2 && maxGap >= world.viewport.width * 0.44));
    const productTitles = explicitCount === 0 && isProductRow(cells, pricedBoxes, world);
    const isCardGridRow =
      explicitCount === 0 &&
      cells.length >= 3 &&
      (() => {
        let ctaCols = 0;
        let priceCols = 0;
        for (const c of cells) {
          if (c.ids.some((id) => world.nodes[id].atom.isNativeButton || world.nodes[id].role40 === 'PRIMARY_CTA' || world.nodes[id].role40 === 'COMMIT_CTA')) {
            ctaCols++;
          }
          if (c.ids.some((id) => world.nodes[id].role40 === 'PRICE_VALUE')) priceCols++;
        }
        return ctaCols >= 3 || priceCols >= 3;
      })();
    return {
      ...row,
      cells,
      explicitCount,
      domTableCount,
      hasHeadingOrLongProse: hasHeadingOrLongProse || isChartAxisGap || productTitles || isCardGridRow,
      isTightToolbar,
    };
  });

  const tables: DetectedTable[] = [];
  let run: TableRowMeta[] = [];

  const flushRun = () => {
    const expSum = run.reduce((acc, r) => acc + r.explicitCount, 0);
    const totalNodes = run.reduce((acc, r) => acc + r.ids.length, 0);
    const isExplicit = expSum >= totalNodes * 0.45 && run.length >= 2;
    const isAlignedListTable = run.length >= 3;
    if (isExplicit || isAlignedListTable) {
      const nodeSet = new Set<number>();
      for (const r of run) for (const id of r.ids) nodeSet.add(id);
      tables.push({ nodeIds: nodeSet, rows: run.map((r) => r.ids), minY: run[0].minY });
    }
    run = [];
  };

  for (const row of allRows) {
    const rowH = row.maxY - row.minY;
    const isRowExplicit = row.explicitCount >= Math.max(1, row.ids.length * 0.5);
    const isDomTableRow = row.domTableCount >= 1 && isRowExplicit;
    const colCnt = row.cells.length;
    const maxRowH = isDomTableRow ? 240 : 64;
    // Compter les cellules DOM `rowspan` d'une ligne antérieure du run qui couvrent verticalement `row` sans collision X
    // (maintient les lignes de continuation dans le même tableau Markdown même pour un tableau standard à 2 colonnes).
    let spanningColCount = 0;
    if (run.length > 0 && isDomTableRow && colCnt >= 1) {
      for (const prevRow of run) {
        if (prevRow.domTableCount < 1) continue;
        for (const pid of prevRow.ids) {
          const pr = world.nodes[pid].atom.docRect;
          if (pr[1] > row.minY + 4 || pr[1] + pr[3] < row.minY + 4) continue;
          const overlapsCurX = row.ids.some((rid) => {
            const rr = world.nodes[rid].atom.docRect;
            return Math.min(pr[0] + pr[2], rr[0] + rr[2]) - Math.max(pr[0], rr[0]) > 4;
          });
          if (!overlapsCurX) spanningColCount++;
        }
      }
    }
    const isSpanContinuation = isDomTableRow && spanningColCount >= 1;
    const effectiveColCnt = colCnt + spanningColCount;
    const validRow =
      effectiveColCnt >= 2 &&
      effectiveColCnt <= 10 &&
      rowH <= maxRowH &&
      (isRowExplicit || (!row.hasHeadingOrLongProse && !row.isTightToolbar));

    if (!validRow) {
      flushRun();
      continue;
    }
    if (run.length === 0) {
      if (colCnt >= 2) run.push(row);
      continue;
    }
    const prev = run[run.length - 1];
    const vGap = row.minY - prev.maxY;
    // Pour un tableau DOM réel avec `rowspan`, `prev.maxY` est tiré vers le bas par la cellule fusionnée,
    // mais les cellules de la ligne suivante commencent juste sous les cellules non-fusionnées de `prev`.
    const spanAwareVGap =
      prev.domTableCount >= 1 && row.domTableCount >= 1 && vGap < -4
        ? (() => {
            const nonSpanBottom = Math.min(
              ...prev.ids.map((id) => world.nodes[id].atom.docRect[1] + world.nodes[id].atom.docRect[3]),
            );
            const overlapsPrevCleanly = row.ids.every((rid) => {
              const rr = world.nodes[rid].atom.docRect;
              return prev.ids.every((pid) => {
                const pr = world.nodes[pid].atom.docRect;
                const xOv = Math.min(pr[0] + pr[2], rr[0] + rr[2]) - Math.max(pr[0], rr[0]);
                return xOv <= 4 || rr[1] >= pr[1] + pr[3] - 4;
              });
            });
            return overlapsPrevCleanly ? row.minY - nonSpanBottom : vGap;
          })()
        : vGap;
    const cPrev = prev.cells;
    const cCur = row.cells;
    // Pour les tableaux DOM contenant une ligne de continuation `rowspan` (moins de colonnes physiques que le tableau),
    // comparer les colonnes contre l'union des X connus du run courant afin qu'une ligne complète suivante reste dans le tableau.
    const refCells =
      prev.domTableCount >= 1 && row.domTableCount >= 1
        ? (() => {
            const seenX: Array<{ x0: number; x1: number }> = [];
            for (const r of run) {
              for (const rc of r.cells) {
                if (!seenX.some((s) => Math.abs(s.x0 - rc.x0) <= 20)) {
                  seenX.push({ x0: rc.x0, x1: rc.x1 });
                }
              }
            }
            seenX.sort((a, b) => a.x0 - b.x0);
            return seenX.length > cPrev.length ? seenX : cPrev;
          })()
        : cPrev;
    const sameColCount = Math.abs(cCur.length - refCells.length) <= 1;
    const firstAligned = Math.abs(cCur[0].x0 - refCells[0].x0) <= 36;
    const secondAligned = cCur.length >= 2 && refCells.length >= 2 && Math.abs(cCur[1].x0 - refCells[1].x0) <= 54;
    const lastLeftAligned = Math.abs(cCur[cCur.length - 1].x0 - refCells[refCells.length - 1].x0) <= 64;
    const lastRightAligned = Math.abs(cCur[cCur.length - 1].x1 - refCells[refCells.length - 1].x1) <= 44;
    let sharedXCols = 0;
    for (const cc of cCur) {
      if (refCells.some((pc) => Math.abs(cc.x0 - pc.x0) <= 32)) sharedXCols++;
    }
    const sharedColsAligned =
      (sharedXCols >= 2 && sharedXCols >= Math.min(cCur.length, refCells.length) - 1) ||
      (isSpanContinuation && sharedXCols >= 1 && sharedXCols === cCur.length);
    const prevHasDataTd = prev.ids.some((id) => world.nodes[id].atom.tag === 'TD');
    const curIsNewHeaderTh = row.ids.filter((id) => world.nodes[id].atom.tag === 'TH').length >= 2;
    const newHeaderBreak = prevHasDataTd && curIsNewHeaderTh;

    const aligned =
      !newHeaderBreak &&
      spanAwareVGap >= -4 &&
      spanAwareVGap <= 42 &&
      ((isRowExplicit && (firstAligned || sharedColsAligned)) ||
        (sameColCount && ((firstAligned && (secondAligned || lastLeftAligned || lastRightAligned)) || sharedColsAligned)));

    if (aligned) {
      run.push(row);
    } else {
      flushRun();
      if (colCnt >= 2) run.push(row);
    }
  }
  flushRun();

  return tables;
}

export function renderTableCell(
  ids: number[],
  world: CycladeWorld,
  splicedProse: Map<number, SplicedProse>,
  opts: NodeRenderOptions,
): string {
  const pieces = ids.map((id) =>
    renderNodePiece(world.nodes[id], world, splicedProse, {
      ...opts,
      includeUrls: false,
      compact: true,
    }),
  );
  const cell = ids.length > 1 && world.nodes[ids[0]].atom.tableCell;
  const run = cell && !cell.clippedText && cellLinkRuns.get(cell);
  let text = pieces.filter(Boolean).join(' ');
  if (run) {
    const links: string[] = [];
    let raw = run.gaps[0];
    let parent: string | undefined;
    for (let i = 0; i < ids.length; ++i) {
      const node = world.nodes[ids[i]];
      const a = node.atom;
      if (
        a.tableCell !== cell ||
        a.isClipped ||
        a.ariaLabelOnly ||
        a.textMasked ||
        opts.taintedBackendIds?.has(a.backendId)
      ) {
        break;
      }
      if (a.tag === 'TD' && !node.interactive && parent === undefined && pieces[i] === a.texte) {
        parent = a.texte;
      } else if (
        node.interactive &&
        a.isNativeLink &&
        a.backendId === run.links[links.length] &&
        pieces[i] &&
        a.texte &&
        world.labelOf(node.idx) === a.texte
      ) {
        links.push(pieces[i]);
        raw += a.texte + run.gaps[links.length];
      } else {
        break;
      }
    }
    if (
      links.length === run.links.length &&
      links.length + Number(parent !== undefined) === ids.length &&
      (parent === undefined || parent === raw.trim() || parent === run.gaps.join('').replace(/\s+/g, ' ').trim()) &&
      redactTaintedText(raw, opts.taintedValues) === raw
    ) {
      text = (run.gaps[0] + links.map((piece, i) => piece + run.gaps[i + 1]).join('')).trim();
    }
  }
  return text
    .replace(/\r?\n\s*/g, ' ')
    .replace(/"(?:[^"\\]|\\.)*"|\|/g, (part) => (part === '|' ? '\\|' : part.replace(/\|/g, '\\u007c')));
}

function appendMarkdownTable(
  lines: ViewLine[],
  rows: string[][],
  source: number[][],
  header: boolean,
  world: CycladeWorld,
  splicedProse: Map<number, SplicedProse>,
  opts: NodeRenderOptions,
  table?: VisibleTable,
): void {
  const prefix: string[] = [];
  if (table?.captionId !== undefined) {
    const caption = renderNodePiece(world.nodes[table.captionId], world, splicedProse, opts);
    if (caption) prefix.push(caption);
  }
  const renderRow = (row: string[]) => (table?.stacked ? '- ' + row.filter(Boolean).join(' · ') : '| ' + row.join(' | ') + ' |');
  if (header) {
    prefix.push(renderRow(rows[0]));
    if (!table?.stacked) prefix.push('| ' + rows[0].map(() => '---').join(' | ') + ' |');
  }
  const group = { prefix: prefix.join('\n') };
  const start = header ? 1 : 0;
  for (let i = start; i < rows.length; i++) {
    if (rows[i].some(Boolean)) lines.push({ text: renderRow(rows[i]), ids: source[i], table: group });
  }
  if (header && rows.length === 1) lines.push({ text: group.prefix, ids: source[0] });
}

/** Unified table renderer handling both structured `VisibleTable` grids and geometric `DetectedTable` grids. */
export function renderTableToLines(
  table: DetectedTable | VisibleTable,
  lines: ViewLine[],
  world: CycladeWorld,
  splicedProse: Map<number, SplicedProse>,
  opts: NodeRenderOptions,
): void {
  const renderCell = (ids: number[]) => renderTableCell(ids, world, splicedProse, opts);
  if ('grid' in table) {
    const rows = table.grid.map((row) => row.map(renderCell));
    const source = table.grid.map((row) => row.flat());
    const headings = groupedHeadings(table, rows, world);
    if (headings) {
      rows.splice(0, 2, headings);
      source.splice(0, 2, source[0].concat(source[1]));
    }
    const header = table.header && rows[0].some(Boolean);
    appendMarkdownTable(lines, rows, source, header, world, splicedProse, opts, table);
    return;
  }

  const parsedRows: Array<{ buckets: Array<{ ids: number[]; x0: number; x1: number; cx: number; text: string }> }> = [];
  for (const row of table.rows) {
    const cellBuckets: number[][] = [];
    for (const cid of row) {
      const r = world.nodes[cid].atom.docRect;
      const lastB = cellBuckets[cellBuckets.length - 1];
      if (lastB) {
        const firstInLast = world.nodes[lastB[0]];
        const prevR = world.nodes[lastB[lastB.length - 1]].atom.docRect;
        const prevIsExplicit = isExplicitTableNode(firstInLast);
        const curIsExplicit = isExplicitTableNode(world.nodes[cid]);
        const sameParentBox =
          firstInLast.atom.boiteParente >= 0 && firstInLast.atom.boiteParente === world.nodes[cid].atom.boiteParente;
        const curIsShortSuffix =
          !world.nodes[cid].interactive && world.nodes[cid].atom.texte.trim().length <= 4 && firstInLast.interactive;
        if (
          (curIsShortSuffix && r[0] - (prevR[0] + prevR[2]) <= 18) ||
          (!prevIsExplicit &&
            !curIsExplicit &&
            r[0] - (prevR[0] + prevR[2]) <= 14 &&
            (sameParentBox || r[0] - (prevR[0] + prevR[2]) <= 6))
        ) {
          lastB.push(cid);
          continue;
        }
      }
      cellBuckets.push([cid]);
    }
    const buckets = cellBuckets
      .map((bucket) => {
        const x0 = Math.min(...bucket.map((cid) => world.nodes[cid].atom.docRect[0]));
        const x1 = Math.max(...bucket.map((cid) => world.nodes[cid].atom.docRect[0] + world.nodes[cid].atom.docRect[2]));
        const text = renderCell(bucket);
        return { ids: bucket, x0, x1, cx: (x0 + x1) * 0.5, text };
      })
      .filter((b) => b.text.length > 0);
    if (buckets.length) parsedRows.push({ buckets });
  }
  if (!parsedRows.length) return;

  const colCenters: number[] = [];
  const allBucketsByX = parsedRows.flatMap((r) => r.buckets).sort((a, b) => a.x0 - b.x0);
  for (const b of allBucketsByX) {
    const existing = colCenters.findIndex((cx) => Math.abs(b.x0 - cx) <= 20);
    if (existing < 0) colCenters.push(b.x0);
  }
  colCenters.sort((a, b) => a - b);
  const maxRawCols = parsedRows.reduce((m, r) => Math.max(m, r.buckets.length), 0);
  const explicitTableCells = table.rows.reduce(
    (acc, row) => acc + row.filter((id) => isExplicitTableNode(world.nodes[id])).length,
    0,
  );
  const totalTableCells = table.rows.reduce((acc, row) => acc + row.length, 0);
  const isExplicitHtmlTable = explicitTableCells >= totalTableCells * 0.45;
  const maxCanonCols = isExplicitHtmlTable ? Math.max(10, maxRawCols + 2) : maxRawCols;
  const useCanonical = colCenters.length >= maxRawCols && colCenters.length <= maxCanonCols;
  const numCols = useCanonical ? colCenters.length : maxRawCols;

  const mdRows: string[][] = parsedRows.map((row) => {
    if (!useCanonical || row.buckets.length === numCols) {
      const arr = row.buckets.map((b) => b.text);
      return arr.length < numCols ? [...arr, ...Array(numCols - arr.length).fill('')] : arr.slice(0, numCols);
    }
    const grid = Array(numCols).fill('');
    for (const b of row.buckets) {
      let bestC = 0;
      let bestDist = Infinity;
      for (let c = 0; c < numCols; c++) {
        const d = Math.abs(b.x0 - colCenters[c]);
        if (d < bestDist) {
          bestDist = d;
          bestC = c;
        }
      }
      grid[bestC] = grid[bestC] ? `${grid[bestC]} ${b.text}` : b.text;
    }
    return grid;
  });

  const firstIsHeader = table.rows[0].some((id) => world.nodes[id].atom.tag === 'TH' || world.nodes[id].role40 === 'TABLE_HEADER');
  appendMarkdownTable(
    lines,
    mdRows,
    parsedRows.map((r) => r.buckets.flatMap((b) => b.ids)),
    firstIsHeader,
    world,
    splicedProse,
    opts,
  );
}

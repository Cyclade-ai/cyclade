import type { CycladeNode } from '../brain/world-types';

const LINK_ROLES = new Set(['INLINE_LINK', 'NAV_LINK', 'HEADING_SECTION', 'NOISE']);

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
/** One point per node: its middle height, and the side on which the list is aligned (left, centre or right). */
function anchors(nodes: readonly CycladeNode[]): [number, number][] {
  const sides = [0, 0.5, 1].map((k) => nodes.map(({ atom: { docRect: r } }) => r[0] + r[2] * k));
  const kinds = sides.map((xs) => new Set(xs.map((x) => Math.round(x / 4))).size);
  const xs = sides[kinds.indexOf(Math.min(...kinds))];
  return nodes.map(({ atom: { docRect: r } }, i) => [xs[i], r[1] + r[3] / 2]);
}

/** "/produit/12?x=1" → "/produit/". */
function folderOf(href: string): string {
  try {
    const url = new URL(href, 'http://cyclade.invalid');
    const path = url.pathname.slice(0, url.pathname.lastIndexOf('/', url.pathname.length - 2) + 1);
    return path.length > 1 ? url.host + path : '';
  } catch {
    return '';
  }
}

/**
 * The model can class one title of a list as an ordinary link. It is still the
 * same item when it leads to the same folder, with the same type size, on the
 * column or the row of the others.
 */
export function missedListLinks(world: { readonly nodes: readonly CycladeNode[] }, found: readonly CycladeNode[], accepts: (nd: CycladeNode) => boolean): CycladeNode[] {
  if (found.length < 2) return [];
  const known = new Set(found.map((nd) => nd.idx));
  return world.nodes.filter((nd) => {
    if (known.has(nd.idx) || !nd.atom.isNativeLink || !LINK_ROLES.has(nd.role40)) return false;
    const folder = folderOf(nd.atom.href || '');
    if (!folder) return false;
    const [x, y, w, h] = nd.atom.docRect;
    const alike = found.filter(({ atom: a, region8 }) =>
      region8 === nd.region8 && a.zPlane === nd.atom.zPlane && Math.abs(a.docRect[3] - h) <= 3 &&
      (Math.abs(a.docRect[0] - x) <= 4 || Math.abs(a.docRect[0] + a.docRect[2] / 2 - x - w / 2) <= 4 || Math.abs(a.docRect[1] - y) <= 4) &&
      folderOf(a.href || '') === folder);
    return alike.length >= Math.min(2, found.length) && accepts(nd);
  });
}

/**
 * Index of the first item whose value of the same rank belongs to another item, or -1.
 *
 * Items of a list share a layout: the value stands at the same place next to each item. That place is the offset
 * found most often between an item and any value. Two lists are out of step when an item has its value there, but
 * under another rank.
 */
export function misalignedItem(items: readonly CycladeNode[], values: readonly CycladeNode[]): number {
  if (items.length !== values.length || items.length < 2) return -1;
  const a = anchors(items.slice(0, 200));
  const b = anchors(values.slice(0, 200));
  const NEAR = 4;
  const gaps = a.slice(1).map((p, i) => Math.hypot(p[0] - a[i][0], p[1] - a[i][1]));
  // Missing items widen some gaps, never narrow one.
  const pitch = Math.min(...gaps);
  const slack = Math.max(6, pitch * 0.3);
  const at = (i: number, j: number, [dx, dy]: readonly [number, number]): boolean =>
    b[j] !== undefined && Math.hypot(b[j][0] - a[i][0] - dx, b[j][1] - a[i][1] - dy) <= slack;
  const partner = (i: number, d: readonly [number, number]): number => {
    if (at(i, i, d)) return i;
    for (let j = Math.max(0, i - NEAR); j <= i + NEAR; j++) if (at(i, j, d)) return j;
    return -1;
  };
  // In a single column, only the distance along the column tells one row from the next.
  const oneColumn = a.every((p) => Math.abs(p[0] - a[0][0]) <= slack);
  const oneRow = a.every((p) => Math.abs(p[1] - a[0][1]) <= slack);
  const farOf = ([dx, dy]: readonly [number, number]): number => (oneRow ? Math.abs(dx) : oneColumn ? Math.abs(dy) : Math.hypot(dx, dy));
  const inStep: [number, number] = [median(a.map((p, i) => b[i][0] - p[0])), median(a.map((p, i) => b[i][1] - p[1]))];
  const even = a.map((_, i) => at(i, i, inStep));
  const uniform = even.every(Boolean);
  const places: { d: [number, number]; found: number; far: number }[] = [];
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - NEAR); j <= Math.min(b.length - 1, i + NEAR); j++) {
      const d: [number, number] = [b[j][0] - a[i][0], b[j][1] - a[i][1]];
      if (places.length >= 64 || places.some((p) => at(i, j, p.d))) continue;
      places.push({ d, far: farOf(d), found: a.reduce((n, _, k) => n + (partner(k, d) >= 0 ? 1 : 0), 0) });
    }
  }
  // Every value under its own title: the next title can be closer, but a value does not stand above its title.
  const usable = uniform && inStep[1] >= -6 ? places.filter((p) => at(0, 0, p.d) || p.d[1] >= -6) : places;
  let best: (typeof places)[number] | null = null;
  for (const p of usable) {
    // One more match is not proof: a shift by one row matches nearly as often as the true place, but further away.
    if (!best || p.found > best.found + 1 || (p.found >= best.found - 1 && p.far < best.far * 0.8)) best = p;
  }
  // Mixed distances: a place that explains the odd items, and all others under another rank, wins.
  if (!uniform) best = places.find((p) => p.found >= a.length - 1 && even.every((e, i) => e || at(i, i, p.d)) && !at(even.indexOf(true), even.indexOf(true), p.d)) ?? best;
  if (!best || best.found < 2 || best.found * 2 < a.length) return -1;
  const { d } = best;
  return a.findIndex((_, i) => {
    const j = partner(i, d);
    return j >= 0 ? j !== i : a.some((__, k) => k !== i && at(k, i, d));
  });
}

import type { AreteSpatiale, GrapheGestalt, TypeArete } from './gestalt-types';
import type { AtomeVisuel } from './physics-types';

// Cardinal links (4) and at most 3 on each axis. Store raw target/type pairs
// before later graph stages deduplicate them or add semantic relationships.
const DEGREE = 10;
const STRIDE = 5; // x, y, width, height, plane
const MAX_CHANGES = 16;
export const VERTICAL_REACH = 240;

class Index {
  readonly geometry: Float64Array;
  readonly targets: Uint16Array;
  readonly types: Uint8Array;
  readonly counts: Uint8Array;

  constructor(n: number) {
    this.geometry = new Float64Array(n * STRIDE);
    this.targets = new Uint16Array(n * DEGREE);
    this.types = new Uint8Array(n * DEGREE);
    this.counts = new Uint8Array(n);
  }
}

// Never retain a frame, a label, a screenshot or a chain of previous indices.
const indices = new WeakMap<GrapheGestalt, Index>();

/** This pass only depends on the ordered rectangles and their Z planes. */
export function prepareSpatialReuse(atoms: AtomeVisuel[], previous?: GrapheGestalt | null) {
  const n = atoms.length;
  if (previous === undefined || n === 0 || n > 1024) return;
  const prior = previous ? indices.get(previous) : undefined;
  const next = new Index(n);
  const old = prior?.geometry;
  const now = next.geometry;
  const changed: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = i * STRIDE;
    const rect = atoms[i].docRect;
    for (let k = 0; k < 4; k++) now[p + k] = rect[k];
    now[p + 4] = atoms[i].zPlane;
    if (old && changed.length <= MAX_CHANGES) {
      for (let k = 0; k < STRIDE; k++) {
        if (now[p + k] !== old[p + k]) { changed.push(p); break; }
      }
    }
  }
  if (old) {
    for (let p = now.length; p < old.length && changed.length <= MAX_CHANGES; p += STRIDE) changed.push(p);
  }

  // A candidate can affect a north/south or column edge within 240 px.
  // Horizontal links may reach further when tall rectangles overlap. Check
  // both its old and new positions, including removal and layer changes.
  const affects = (a: number, geom: Float64Array, b: number) => {
    if (b >= geom.length || now[a + 4] !== geom[b + 4]) return false;
    const dy = (now[a + 1] + now[a + 3] * 0.5) - (geom[b + 1] + geom[b + 3] * 0.5);
    return Math.abs(dy) <= VERTICAL_REACH ||
      (now[a + 1] < geom[b + 1] + geom[b + 3] && geom[b + 1] < now[a + 1] + now[a + 3]);
  };
  let reused = 0;
  let valid = true;
  return {
    restore(i: number, add: (src: number, dst: number, type: TypeArete) => void): boolean {
      if (!old || !prior || changed.length > MAX_CHANGES) return false;
      const a = i * STRIDE;
      for (const b of changed) {
        if (a === b || affects(a, old, b) || affects(a, now, b)) return false;
      }
      for (let k = 0; k < prior.counts[i]; k++) {
        const pos = i * DEGREE + k;
        add(i, prior.targets[pos], prior.types[pos]);
      }
      reused++;
      return true;
    },
    save(i: number, edges: AreteSpatiale[], start: number): void {
      const count = edges.length - start;
      if (count > DEGREE) { valid = false; return; }
      next.counts[i] = count;
      for (let k = 0; k < count; k++) {
        const pos = i * DEGREE + k;
        next.targets[pos] = edges[start + k].dst;
        next.types[pos] = edges[start + k].type;
      }
    },
    finish(graph: GrapheGestalt): void {
      if (valid) indices.set(graph, next);
      graph.reusedNeighborRows = reused;
    },
  };
}

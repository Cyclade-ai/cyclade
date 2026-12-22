/**
 * Immutable index for the shipped Potion TSV. Store UTF-16 code units densely
 * instead of retaining a JS string and a Map entry for each of ~490k pieces.
 * A hash selects a starting slot only. Even a full hash collision must compare
 * the complete original key, without normalizing Unicode a second time.
 */
export class PieceIndex {
  private readonly slots: Uint32Array;
  private readonly offsets: Uint32Array;
  private readonly values: Uint32Array;
  private readonly chars: Uint16Array;
  readonly size: number;

  constructor(tsv: string, visit?: (piece: string) => void) {
    // Derive capacity from the data itself, never from untrusted JSON metadata.
    let count = 0;
    let units = 0;
    for (let pos = 0; pos < tsv.length;) {
      const end = lineEnd(tsv, pos);
      const tab = fieldEnd(tsv, pos, end);
      if (tab > pos && tab < end) {
        count++;
        units += tab - pos;
      }
      pos = end + 1;
    }
    let capacity = 1;
    while (capacity < count * 1.5) capacity *= 2;
    this.slots = new Uint32Array(capacity);
    this.offsets = new Uint32Array(count + 1);
    this.values = new Uint32Array(count);
    this.chars = new Uint16Array(units);

    let size = 0;
    let cursor = 0;
    for (let pos = 0; pos < tsv.length;) {
      const end = lineEnd(tsv, pos);
      const tab = fieldEnd(tsv, pos, end);
      if (tab > pos && tab < end) {
        const value = Number.parseInt(tsv.slice(tab + 1, end), 10);
        if (Number.isFinite(value)) {
          const slot = this.slot(tsv, pos, tab);
          if (!this.slots[slot]) {
            for (let i = pos; i < tab; i++) this.chars[cursor++] = tsv.charCodeAt(i);
            this.slots[slot] = ++size; // one-based, zero means empty
            this.offsets[size] = cursor;
            visit?.(tsv.slice(pos, tab));
          }
          this.values[this.slots[slot] - 1] = value;
        }
      }
      pos = end + 1;
    }
    this.size = size;
  }

  private slot(text: string, start: number, end: number): number {
    let hash = 0x811c9dc5;
    for (let i = start; i < end; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    const mask = this.slots.length - 1;
    let slot = hash & mask;
    while (this.slots[slot]) {
      const id = this.slots[slot];
      const offset = this.offsets[id - 1];
      if (this.offsets[id] - offset === end - start) {
        let i = start;
        while (i < end && this.chars[offset + i - start] === text.charCodeAt(i)) i++;
        if (i === end) break;
      }
      slot = (slot + 1) & mask;
    }
    return slot;
  }

  get(text: string, start = 0, end = text.length): number | undefined {
    const id = this.slots[this.slot(text, start, end)];
    return id ? this.values[id - 1] : undefined;
  }

  /** Transfer the immutable index once without copying its entire backing store. */
  buffers(): ArrayBuffer[] {
    return [this.slots, this.offsets, this.values, this.chars].map(view => view.buffer as ArrayBuffer);
  }
}

function lineEnd(tsv: string, pos: number): number {
  const nl = tsv.indexOf('\n', pos);
  return nl < 0 ? tsv.length : nl;
}

// Bound the scan to this row even for malformed files with many missing tabs.
function fieldEnd(tsv: string, start: number, end: number): number {
  let tab = start;
  while (tab < end && tsv.charCodeAt(tab) !== 9) tab++;
  return tab;
}

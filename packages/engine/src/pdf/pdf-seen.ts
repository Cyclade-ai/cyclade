import type { AuditedPdfRun } from './pdf-anti-ipi';

const fold = (text: string): string =>
  // Some fonts give "specifcation" for a word drawn with the "fi" ligature.
  text.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/f[fil]+/g, 'f');
const wordsOf = (text: string): string[] => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * A title, a bookmark or the name of a form field is data that no page paints.
 * It may be shown only when the reader can find all of its words on the page.
 */
export function readerOf(texts: readonly string[]): (text: string) => boolean {
  const all = texts.join(' ');
  const words = new Set(wordsOf(all));
  const compact = wordsOf(all).join('');
  return (text) => {
    const all = wordsOf(text);
    // A viewer can add the section number to the bookmark: "6.3 Expiration".
    const wanted = all.some((w) => /\p{L}/u.test(w)) ? all.filter((w) => !/^\d{1,3}$/.test(w)) : all;
    // "I NTRODUCTION": small capitals split a word on the page, not in the bookmark.
    return wanted.length > 0 && (wanted.every((w) => words.has(w)) || (wanted.length > 1 && compact.includes(wanted.join(''))));
  };
}

/** The audited runs painted in a rectangle of the page: none, all hidden, or the text on screen. */
export function paintedIn(runs: readonly AuditedPdfRun[], rect: unknown): { any: boolean; text: string } {
  const r = Array.isArray(rect) ? rect.slice(0, 4).map(Number) : [];
  if (r.length < 4 || !r.every(Number.isFinite)) return { any: false, text: '' };
  const [x0, x1] = [Math.min(r[0], r[2]) - 1, Math.max(r[0], r[2]) + 1];
  const [y0, y1] = [Math.min(r[1], r[3]) - 1, Math.max(r[1], r[3]) + 1];
  const inside = runs.filter(({ box: b }) => {
    const y = (b[1] + b[3]) / 2;
    return y >= y0 && y <= y1 && Math.min(b[2], x1) - Math.max(b[0], x0) > Math.min(4, (b[2] - b[0]) / 2);
  });
  return { any: inside.length > 0, text: inside.filter((run) => run.visible).map((run) => run.text).join(' ') };
}

/** Whether `value` can be read in `text`, whatever the line breaks and spaces. */
export function readsAs(text: string, value: string): boolean {
  const bare = (s: string) => fold(s).replace(/\s+/g, '');
  return bare(text).includes(bare(value));
}

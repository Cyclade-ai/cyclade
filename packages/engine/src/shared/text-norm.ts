/**
 * Level-0 Text Normalization Core — Unicode NFC/NFD folding, PUA icon glyph stripping,
 * leading decorative UI glyph stripping, and linear-time edge trimming.
 *
 * Strictly acyclic (0 internal imports).
 */

/** Unicode Private Use Area (BMP PUA icon fonts such as FontAwesome / Material Icons). */
export const ICON_FONT_PUA_RE = /[\uE000-\uF8FF]/g;

/** Removes BMP Private Use Area icon-font glyphs. */
export function stripPuaGlyphs(text: string): string {
  return text.replace(ICON_FONT_PUA_RE, '');
}

/** Normalizes to Unicode NFC and collapses whitespace to single spaces. */
export function normalizeSpacesNfc(text: string): string {
  return String(text ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim();
}

/** Preserve spelling and punctuation for direct targeting. */
export function normalizeLabel(text: string): string {
  return normalizeSpacesNfc(text).toLowerCase();
}

/** Replay tolerates Latin accents without dropping other scripts or their marks. */
export function foldLabel(text?: string): string {
  return (text ?? '')
    .normalize('NFD')
    .toLowerCase()
    .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1')
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}€$£¥%+.]+/gu, ' ')
    .trim();
}

/** Diacritic-stripped lowercase ASCII folding for multilingual stems and parameter slugs. */
export function foldAsciiLower(raw: string): string {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Strips leading decorative UI glyphs/arrows/symbols (`⇋`, `⇄`, `↻`, `↔`, `→`, `▼`, `•`, `✓`, etc.)
 * before matching strictly-anchored patterns (`"⇋ Swap colors"` -> `"swap colors"`, `"→ Pay"` -> `"Pay"`).
 * NEVER strips Unicode currency symbols (`\p{Sc}`: `$`, `€`, `£`, `¥`, `₩`, `₹`, `₿`, `₽`, etc.), digits, or letters.
 */
export function stripLeadingUiGlyph(folded: string): string {
  return folded.replace(/^(?:[^\p{L}\p{N}\p{Sc}\s]+\s*)+/u, '').trim();
}

/**
 * Strips trailing decorative UI glyphs/arrows/icons (`"Transmettre →"` -> `"Transmettre"`, `"Envoyer ✉"` -> `"Envoyer"`).
 * Preserves letters, digits, currency symbols, and standard punctuation (`.`, `!`, `?`, `)`).
 */
export function stripTrailingUiGlyph(folded: string): string {
  return folded.replace(/(?:\s*[^\p{L}\p{N}\p{Sc}\s.!?)]+)+$/u, '').trim();
}

/** O(N) leading and trailing single-character trim (ReDoS-free). */
export function trimCharLinear(raw: string, ch: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end && raw[start] === ch) start++;
  while (end > start && raw[end - 1] === ch) end--;
  return raw.slice(start, end);
}

/** O(N) trailing single-character trim (ReDoS-free). */
export function trimTrailingCharLinear(raw: string, ch: string): string {
  let end = raw.length;
  while (end > 0 && raw[end - 1] === ch) end--;
  return raw.slice(0, end);
}

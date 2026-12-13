/**
 * Décodage universel des notes/étoiles encodées en CSS ou attributs `data-*` sans texte visible.
 */

const MOTS_NOTE: Record<string, number> = {
  zero: 0, one: 1, un: 1, une: 1, eins: 1, uno: 1,
  two: 2, deux: 2, zwei: 2, dos: 2,
  three: 3, trois: 3, drei: 3, tres: 3,
  four: 4, quatre: 4, vier: 4, cuatro: 4,
  five: 5, cinq: 5, funf: 5, 'fünf': 5, cinco: 5,
};

const CSS_RATING_CUE_RE = /(?:^|[\s_-])(?:stars?|rating|rated|[ée]toiles?|bewertung|puntuaci[oó]n|bubble_rating)(?:$|[\s_-])/i;

export function decoderNoteCss(cls: string, dataRating?: string): string {
  if (dataRating && dataRating.trim()) {
    const n = Number.parseFloat(dataRating.trim().replace(',', '.'));
    if (Number.isFinite(n) && n >= 0 && n <= 10) {
      const mx = n <= 5 ? 5 : 10;
      const v = Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
      return `${v}/${mx} ★`;
    }
  }
  if (!cls || !CSS_RATING_CUE_RE.test(cls)) return '';
  const bub = /(?:^|\s)bubble_([1-5])([05])(?:\s|$)/i.exec(cls);
  if (bub) {
    const val = bub[2] === '5' ? `${bub[1]}.5` : bub[1];
    return `${val}/5 ★`;
  }
  const num = /(?:^|\s)(?:[a-z]+-)?(?:stars?|rating|rated|star[-_]?rating)[-_]([0-5])(?:[._-]([05]))?(?:\s|$)/i.exec(cls);
  if (num) {
    const val = num[2] === '5' ? `${num[1]}.5` : num[1];
    return `${val}/5 ★`;
  }
  for (const rawTok of cls.split(/[\s]+/)) {
    const lower = rawTok.toLowerCase();
    if (lower in MOTS_NOTE) return `${MOTS_NOTE[lower]}/5 ★`;
    const sub = /(?:stars?|rating|rated|star[-_]?rating)[-_]([a-zü]+)$/i.exec(lower);
    if (sub && sub[1] in MOTS_NOTE) return `${MOTS_NOTE[sub[1]]}/5 ★`;
  }
  return '';
}

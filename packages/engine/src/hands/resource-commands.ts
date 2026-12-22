// An extra request for review only. The verb and the whole remaining object
// must match the SAME language. A standalone noun or an unknown suffix gives
// no signal here. The original model and other checks remain independent.
import { commandData } from './resource-terms';

type Vocabulary = {
  objects: Set<string>;
  articles: string[];
  compact: boolean;
  lang: string;
};
type Entry = { words: Vocabulary; dialogOnly: boolean };
const first = new Map<string, Entry[]>();
const last = new Map<string, Entry[]>();

for (const [lang, side, direct, dialog, qualifiers, nouns] of commandData) {
  const compact = lang === 'ja' || lang === 'zh';
  const words = {
    lang, compact, objects: new Set(nouns.split(',')),
    articles: qualifiers.split(',').map(s => compact || s.endsWith("'") ? s : s + ' '),
  };
  const lookup = side === 'first' ? first : last;
  for (const [tokens, dialogOnly] of [[direct, false], [dialog, true]] as const) {
    if (!tokens) continue;
    for (const term of tokens.split(',')) {
      const bucket = lookup.get(term) ?? [];
      bucket.push({ words, dialogOnly });
      lookup.set(term, bucket);
    }
  }
}

function matches(entries: Entry[] | undefined, rest: string, compact: boolean, dialog: boolean): boolean {
  if (!entries || !rest) return false;
  for (const { words, dialogOnly } of entries) {
    if (words.compact !== compact || (dialogOnly && !dialog)) continue;
    let object = rest;
    if (words.lang === 'ja') object = object.replace(/を$/u, '');
    if (words.lang === 'ko') object = object.replace(/[을를]$/u, '');
    if (words.objects.has(object)) return true;
    for (const article of words.articles) {
      if (object.startsWith(article) && words.objects.has(object.slice(article.length))) return true;
    }
  }
  return false;
}

export function isResourceCommand(text: string, dialog = false): boolean {
  if (text.length < 2 || text.length > 96) return false;
  const s = text.normalize('NFKC').toLowerCase().replace(/i\u0307/g, 'i')
    .replace(/’/g, "'").replace(/ß/g, 'ss').replace(/\s+/gu, ' ').trim()
    .replace(/[?!.。]+$/u, '').trimEnd();

  // These buttons can act immediately on a selection outside the viewport.
  // Require the whole caption, not a match in a longer label.
  // Two characters can be a complete Delete command. Keep the same
  // review for row actions, bulk actions and the confirmation itself.
  if (s === 'duplicate' || s === 'delete' || s === 'unzip' ||
      s === '删除' || s === '刪除' || s === '削除' || s === '삭제') return true;
  if (s.length < 3) return false;

  // At most two words in an operator. Avoid scanning every locale or expanding
  // a table of all possible verb/object pairs for each browser process.
  let start = -1;
  let end = s.length;
  for (let i = 0; i < 2; i++) {
    start = s.indexOf(' ', start + 1);
    if (start < 0) break;
    end = s.lastIndexOf(' ', end - 1);
    if (matches(first.get(s.slice(0, start)), s.slice(start + 1), false, dialog) ||
        matches(last.get(s.slice(end + 1)), s.slice(0, end), false, dialog)) return true;
  }
  if (!/[ぁ-ヿ一-龯]/u.test(s)) return false;
  const jp = s.replace(/(?:しますか|する)$/u, '');
  for (let len = 2; len <= 6 && len < s.length; len++) {
    if (matches(first.get(s.slice(0, len)), s.slice(len).trimStart(), true, dialog) ||
        (len < jp.length && matches(last.get(jp.slice(-len)), jp.slice(0, -len).trimEnd(), true, dialog))) return true;
  }
  return false;
}

// An extra request for review only. The verb and the whole remaining object
// must match the SAME language. A standalone noun or an unknown suffix gives
// no signal here. The original model and other checks remain independent.
import { commandData, deletedObjects, deletionVerbs } from './resource-terms';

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

const CONSENT = /^(?:yes|oui|ja|sí|sim|sì|да|tak|evet|はい|是|네)[,、，]\s*/u;
const deletions = new Set(deletionVerbs);
const qualifiers = [...new Set(commandData.flatMap((row) => row[4].split(',')))]
  .map((q) => (q.endsWith("'") ? q : q + ' '));
const COMPACT_DELETION = /^(?:删除|刪除)|(?:削除|삭제)(?:する|하기)?$/u;
// One count, with its thousands separators, and a CJK counter word.
const COUNT =
  /(?<![\p{L}\p{N}.,])(?:\d{1,3}(?:[ .,'’]\d{3})+(?!\d)|\d+(?:[.,]\d+)?(?![\p{N}.,]))(?:\s?(?:k|m|[kmgt][bo])(?!\p{L}))?/u;
const COUNTER = /^\s*(?:件の?|個の?|个|個|封|条|條|張|张|枚の?|개의?|건의?)/u;
// Clearing filters or cart lines is reversible, even with a count.
const REVERSIBLE_OBJECT =
  /filt(?:er|re|ro)|(?<!\p{L})crit(?:erion|eria|ères?|erios?)(?!\p{L})|фильтр|フィルタ|筛选|篩選|필터|(?<!\p{L})(?:cart|basket|panier|warenkorb|carrito|carrello|carrinho|cesta|winkelwagen|koszyk\p{L}*|корзин\p{L}*|sepet\p{L}*)(?!\p{L})|カート|购物车|購物車|장바구니/u;
/** "Effacer 312 messages": a counted set of data, never the lines of a cart or the filters of a list. */
const ERASED_SET =
  /^(?:effacer|erase|purge|purger|wipe)\s+(?:(?:les|mes|vos|ces|the|my|your|these|all)\s+)?(?:messages?|e-?mails?|mails?|courriels?|photos?|images?|vid[eé]os?|videos?|files?|fichiers?|documents?|contacts?|conversations?|notes?|records?|enregistrements?|users?|utilisateurs?|comptes?|accounts?|events?|[eé]v[eéè]nements?|backups?|sauvegardes?)$/u;
const POSSESSIVES = ['your ', 'votre ', 'vos ', 'ton ', 'ta ', 'tes ', 'ihre ', 'deine ', 'tu ', 'su ', 'tus ', 'sus '];
// "Delete report.pdf": one file, possibly with spaces in its name.
const FILE_NAME = /^[^/\\]{1,60}\.(?=\p{N}{0,3}\p{L})[\p{L}\p{N}]{2,5}$/u;

/** What a deletion verb applies to: '' for a bare verb, undefined for any other caption. */
function deletionObject(s: string): string | undefined {
  if (deletions.has(s)) return '';
  let space = -1;
  let end = s.length;
  for (let i = 0; i < 2; i++) {
    space = s.indexOf(' ', space + 1);
    if (space < 0) break;
    end = s.lastIndexOf(' ', end - 1);
    if (deletions.has(s.slice(0, space))) return s.slice(space + 1);
    if (deletions.has(s.slice(end + 1))) return s.slice(0, end);
  }
  if (COMPACT_DELETION.test(s)) return s.replace(COMPACT_DELETION, '').replace(/[を을를]\s*$/u, '').trim();
  return undefined;
}

function isDeletion(s: string): boolean {
  // "🗑 Supprimer", "Supprimer (3)" and "Delete…" are the same command.
  const caption = s.replace(/^[^\p{L}\p{N}]+/u, '').replace(/\s*[([]\d+[)\]]$/u, '')
    .replace(/[^\p{L}\p{M}\p{N}]+$/u, '')
    .replace(CONSENT, '');
  const count = COUNT.exec(caption);
  if (!count) {
    const object = deletionObject(caption);
    if (!object) return object === '';
    if (deletedObjects.has(object) || FILE_NAME.test(object)) return true;
    for (const prefix of [...qualifiers, ...POSSESSIVES]) {
      if (object.startsWith(prefix) && deletedObjects.has(object.slice(prefix.length))) return true;
    }
    return false;
  }
  // A count is evidence of an existing set. Keep the noun open but short, so
  // that a sentence or a headline that starts with the same verb gives no signal.
  const before = caption.slice(0, count.index);
  const after = caption.slice(count.index + count[0].length).replace(COUNTER, ' ');
  const uncounted = (before + after).replace(/\s+/gu, ' ').trim();
  if (ERASED_SET.test(uncounted)) return true;
  const object = deletionObject(uncounted);
  return object !== undefined && !REVERSIBLE_OBJECT.test(object) && object.split(' ').length <= 5;
}

const fold = (text: string) =>
  text.normalize('NFKC').toLowerCase().replace(/i\u0307/g, 'i')
    .replace(/’/g, "'").replace(/ß/g, 'ss').replace(/\s+/gu, ' ').trim()
    .replace(/[?!.。]+$/u, '').trimEnd();

/** A deletion verb with a short object of any kind, for the caption of a button. */
export function isNamedDeletion(text: string): boolean {
  if (text.length > 64) return false;
  const object = deletionObject(fold(text).replace(/^[^\p{L}\p{N}]+/u, '').replace(CONSENT, ''));
  return !!object && object.split(' ').length <= 7 && !REVERSIBLE_OBJECT.test(object);
}

export function isResourceCommand(text: string, dialog = false): boolean {
  if (text.length < 2 || text.length > 96) return false;
  const s = fold(text);

  // These buttons can act immediately on a selection outside the viewport.
  // Require the whole caption, not a match in a longer label.
  if (s === 'duplicate' || s === 'unzip' || isDeletion(s)) return true;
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

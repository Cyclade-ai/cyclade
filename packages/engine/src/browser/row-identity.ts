import { foldRowText, ROW_SKIPPED_TAGS } from '../retina/physics/row-context';

/** Text nodes under `root`, except those of `skip`. */
export const liveTexts = `((root, skip) => {
  const skipped = new Set(${JSON.stringify(ROW_SKIPPED_TAGS)});
  const out = [];
  const stack = [root];
  let size = 0;
  while (stack.length && size < 24000) {
    const n = stack.pop();
    if (n === skip) continue;
    if (n.nodeType === 3) {
      const t = (n.nodeValue || '').replace(/\\s+/g, ' ').trim();
      if (t) { out.push(t.slice(0, 160)); size += t.length; }
    } else if (n.nodeType === 1 && !skipped.has((n.tagName || '').toUpperCase())) {
      for (let k = n.childNodes.length - 1; k >= 0; k--) stack.push(n.childNodes[k]);
      if (n.shadowRoot) for (let k = n.shadowRoot.childNodes.length - 1; k >= 0; k--) stack.push(n.shadowRoot.childNodes[k]);
    }
  }
  return out;
})`;

/**
 * In-page counterpart of `populateRowContext`: text of the ancestor `depth`
 * levels up. A snapshot does not separate nested shadow trees, so cross them.
 */
export const liveRowText = `((el, depth) => {
  let row = el;
  for (let i = 0; i < depth && row; i++) row = row.parentElement || (row.getRootNode() || {}).host || null;
  return row ? (${liveTexts})(row, el) : null;
})`;

/**
 * True while every identifying text is still there, as whole text nodes. A site
 * may split a name over several nodes, but "Report" is not "Report old".
 */
export function sameIdentity(identity: readonly string[], live: readonly string[] | null): boolean {
  if (!live) return false;
  const texts = live.map(foldRowText).filter(Boolean);
  return identity.every((name) =>
    texts.some((first, i) => {
      if (!name.startsWith(first)) return false;
      let joined = first;
      for (let k = i + 1; joined.length < name.length && k < texts.length; k++) {
        joined += (name[joined.length] === ' ' ? ' ' : '') + texts[k];
      }
      return joined === name;
    }));
}

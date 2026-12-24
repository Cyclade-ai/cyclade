import { normalizePunctuation } from '../physics-types';
import type { DocFullState } from './doc-helpers';
import type { RawNodeInfo } from './raw-types';
import { rectArea } from './css-optics';

const HEADING = /^H[1-6]$/;
const MAX_LEVELS = 4;
const MAX_TEXTS = 24;
const BAND = 128;

const fold = (s: string) => normalizePunctuation(s.normalize('NFKC').toLowerCase()).replace(/\s+/gu, ' ').trim();

/**
 * Many shops lay one empty link over a whole card. The link paints nothing and
 * a person reads the card title through it. Name the link after that painted
 * title, through the same audited path as `aria-labelledby`. The accessible
 * name never reaches the view: it only helps to choose between painted texts.
 */
export function nameCoverLinks(d: DocFullState): void {
  const { raws, parentOf, perceptualHideReason, state } = d;
  const { vpArea } = state;
  // Texts by horizontal band of the page: a long list has thousands of cards.
  let bands: Map<number, RawNodeInfo[]> | undefined;
  for (const link of raws) {
    if (
      link.text || link.externalLabelBids?.length || link.childCount > 1 || link.hasBgImage || link.pointerNone ||
      !(link.tag === 'A' || link.tag === 'BUTTON' || link.roleAttr === 'link' || link.roleAttr === 'button') ||
      link.optique.ownBgAlpha > 0.1
    ) continue;
    const [x, y, w, h] = link.docRect;
    if (w < 48 || h < 40 || w * h > vpArea * 0.45) continue;

    let card = parentOf(link.ni);
    for (let level = 1; level < MAX_LEVELS; level++) {
      const up = parentOf(card);
      const box = up >= 0 ? d.niRect[up] : undefined;
      if (!box || rectArea(box) > w * h * 1.3) break;
      card = up;
    }
    const inside = (ni: number, root: number) => {
      for (let hop = 0; ni >= 0 && hop < 24; hop++, ni = parentOf(ni)) if (ni === root) return true;
      return false;
    };
    if (!bands) {
      bands = new Map();
      for (const r of raws) {
        if (!r.text || r.editable || r.isClipped || r.tag.startsWith('::')) continue;
        const band = Math.floor(r.docRect[1] / BAND);
        const list = bands.get(band);
        if (list) list.push(r);
        else bands.set(band, [r]);
      }
    }
    const near: RawNodeInfo[] = [];
    for (let b = Math.floor((y - 2) / BAND); b <= Math.floor((y + h + 2) / BAND); b++) near.push(...(bands.get(b) ?? []));
    const covered = near.filter(({ ni, docRect: [tx, ty, tw, th] }) =>
      tx >= x - 2 && ty >= y - 2 && tx + tw <= x + w + 2 && ty + th <= y + h + 2 &&
      ni !== link.ni && inside(ni, card) && !inside(ni, link.ni) && !perceptualHideReason(ni));
    if (!covered.length || covered.length > MAX_TEXTS) continue;

    // A box around the link repeats the words of the card: take the text itself. "v0" is a name too.
    const said = covered.filter((r) => /\p{L}[\p{L}\p{N}]/u.test(r.text) && r.text.length <= 240);
    const apart = said.filter((r) => !inside(link.ni, r.ni));
    const words = (apart.length ? apart : said).filter((r, _, all) =>
      !all.some((o) => o !== r && o.text === r.text && inside(o.ni, r.ni)));
    const name = fold(link.nameHint);
    const headings = words.filter((r) => HEADING.test(r.tag));
    const title =
      (name && words.filter((r) => fold(r.text) === name).at(-1)) ||
      // Two titles under one link: a person could not tell its name either.
      // Next to a picture, a lone word can be a badge ("New"), not the name of the link.
      (headings.length === 1 ? headings[0] : headings.length || showsPicture(d, link.ni) ? undefined : largest(words));
    if (!title) continue;
    link.externalLabelBids = [title.bid];
    link.nameHint = title.text;
  }
}

function showsPicture(d: DocFullState, ni: number, depth = 0): boolean {
  return (d.childrenByParent[ni] ?? []).slice(0, 8).some((k) =>
    /^(?:IMG|PICTURE|VIDEO|CANVAS|SVG)$/i.test(d.tagOf(k)) || (depth < 5 && showsPicture(d, k, depth + 1)));
}

function largest(words: readonly RawNodeInfo[]): RawNodeInfo | undefined {
  let best: RawNodeInfo | undefined;
  for (const r of words) if (!best || r.optique.fontSize > best.optique.fontSize) best = r;
  return best;
}

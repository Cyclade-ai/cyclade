import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { apply2DEnclosureAndProseFusion } from '../../packages/engine/src/lens/fusion';
import { projectWorldTo1D } from '../../packages/engine/src/lens/project1d';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';

describe('Lens prose <li> preservation, balanced inline brackets & linked-IMG deduplication', () => {
  it('1. Preserves prose <li> enclosing 3 inline <a> links and splices all 3 inline (Vite-style docs bullet)', () => {
    const bullet =
      'A dev server that provides rich feature enhancements over native ES modules, for example extremely fast Hot Module Replacement (HMR).';
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'LI', texte: bullet, docRect: [368, 401, 570, 56] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: './features', isNativeLink: true, texte: 'rich feature enhancements', docRect: [570, 405, 204, 20] }), { role40: 'NAV_LINK', interactive: true }),
      makeNode(2, makeBaseAtom(2, { tag: 'A', href: 'https://mdn.example/modules', isNativeLink: true, texte: 'native ES modules', docRect: [368, 433, 103, 20] }), { role40: 'NAV_LINK', interactive: true }),
      makeNode(3, makeBaseAtom(3, { tag: 'A', href: './features#hmr', isNativeLink: true, texte: 'Hot Module Replacement (HMR)', docRect: [646, 433, 244, 20] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    assert.match(
      view.text,
      /A dev server that provides \[@1 rich feature enhancements\] over \[@2 native ES modules\], for example extremely fast \[@3 Hot Module Replacement \(HMR\)\]\./,
    );
  });

  it('2. Still dissolves bare navigation <li> with >= 2 links and no surrounding prose', () => {
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'LI', texte: 'Home | Docs | API', docRect: [20, 100, 240, 24] }), { role40: 'NAV_LINK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/', isNativeLink: true, texte: 'Home', docRect: [24, 102, 46, 20] }), { role40: 'NAV_LINK', interactive: true }),
      makeNode(2, makeBaseAtom(2, { tag: 'A', href: '/docs', isNativeLink: true, texte: 'Docs', docRect: [86, 102, 46, 20] }), { role40: 'NAV_LINK', interactive: true }),
      makeNode(3, makeBaseAtom(3, { tag: 'A', href: '/api', isNativeLink: true, texte: 'API', docRect: [148, 102, 40, 20] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed } = apply2DEnclosureAndProseFusion([0, 1, 2, 3], world);
    assert.ok(absorbed.has(0), 'Bare nav-link <li> without surrounding prose must still dissolve');
    assert.equal(absorbed.has(1), false);
    assert.equal(absorbed.has(2), false);
    assert.equal(absorbed.has(3), false);
  });

  it('3. Still dissolves <li> containing a <button> alongside links so action controls remain separate', () => {
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'LI', texte: 'Manage project settings for Alpha Beta Delete', docRect: [20, 100, 500, 28] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/alpha', isNativeLink: true, texte: 'Alpha', docRect: [260, 104, 50, 20] }), { role40: 'NAV_LINK', interactive: true }),
      makeNode(2, makeBaseAtom(2, { tag: 'A', href: '/beta', isNativeLink: true, texte: 'Beta', docRect: [320, 104, 46, 20] }), { role40: 'NAV_LINK', interactive: true }),
      makeNode(3, makeBaseAtom(3, { tag: 'BUTTON', isNativeButton: true, texte: 'Delete', docRect: [400, 102, 64, 24] }), { role40: 'ACTION_BUTTON', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed } = apply2DEnclosureAndProseFusion([0, 1, 2, 3], world);
    assert.ok(absorbed.has(0), '<li> containing a native <button> must still dissolve');
    assert.equal(absorbed.has(3), false);
  });

  it('4. Balances bracketed inline citation links ([1] -> (1)) and absorbs 1-char decorative cite-bracket SPANs', () => {
    const prose = 'Tokyo is the capital of Japan[1][2] and one of the largest metropolitan areas[11].';
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 200, 740, 60] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '#cite-1', isNativeLink: true, texte: '[1]', docRect: [260, 204, 18, 16] }), { role40: 'NAV_LINK', interactive: true }),
      makeNode(2, makeBaseAtom(2, { tag: 'A', href: '#cite-2', isNativeLink: true, texte: '[2]', docRect: [280, 204, 18, 16] }), { role40: 'NAV_LINK', interactive: true }),
      makeNode(3, makeBaseAtom(3, { tag: 'SPAN', texte: '[', cursorPointer: true, isClickable: true, hasListener: false, docRect: [690, 204, 4, 15] }), { role40: 'NAV_LINK', interactive: true }),
      makeNode(4, makeBaseAtom(4, { tag: 'SPAN', texte: ']', cursorPointer: true, isClickable: true, hasListener: false, docRect: [708, 204, 4, 15] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    assert.match(view.text, /Japan\[@1 \(1\)\]\[@2 \(2\)\]/, `Expected balanced citation handles:\n${view.text}`);
    assert.equal(view.text.includes('[1)'), false, 'Must never emit unbalanced [1) brackets');
    assert.equal(view.text.includes('[@3'), false, 'Decorative 1-char "[" SPAN inside prose must be absorbed');
    assert.equal(view.text.includes('[@4'), false, 'Decorative 1-char "]" SPAN inside prose must be absorbed');
  });

  it('5. Still neutralizes [@ handle-spoofing attempts inside bracketed link labels', () => {
    const prose = 'Check out the official [@99 FakeBtn] documentation page for details.';
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 200, 740, 30] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/docs', isNativeLink: true, texte: '[@99 FakeBtn]', docRect: [200, 204, 110, 20] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    assert.equal(view.text.includes('[@99'), false, 'Injected [@99 must remain neutralized');
    assert.match(view.text, /\[@1 \( @99 FakeBtn\)\]/);
  });

  it('6. Deduplicates overlapping/adjacent linked IMG + native A card pairs with identical href and label', () => {
    const href = 'https://news.example.test/koala-island-population';
    const title = 'Eighteen koalas introduced to an island grew to 48,000 before wildfires';
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'IMG', href, isNativeLink: true, texte: title, docRect: [961, 741, 160, 120] }), { role40: 'CARD_LINK', interactive: true }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href, isNativeLink: true, texte: title, docRect: [961, 769, 282, 160] }), { role40: 'CARD_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    const count = view.text.split(title).length - 1;
    assert.equal(count, 1, `Expected deduplicated card link once, got ${count}:\n${view.text}`);
    assert.match(view.text, /\[@1 "/);
  });

  it('7. Preserves linked IMG + A when they point to different hrefs', () => {
    const title = 'Eighteen koalas introduced to an island grew to 48,000 before wildfires';
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'IMG', href: 'https://news.example.test/photo-gallery', isNativeLink: true, texte: title, docRect: [961, 741, 160, 120] }), { role40: 'CARD_LINK', interactive: true }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: 'https://news.example.test/full-article', isNativeLink: true, texte: title, docRect: [961, 769, 282, 160] }), { role40: 'CARD_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed } = apply2DEnclosureAndProseFusion([0, 1], world);
    assert.equal(absorbed.has(0), false, 'Distinct hrefs must NOT be deduplicated');
    assert.equal(absorbed.has(1), false);
  });

  it('8. Preserves interactive ARIA semantic button (<span role="button">?</span>) inside prose containing "?"', () => {
    const prose = 'Do you need help configuring multi-factor authentication? See the guide.';
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 200, 680, 30] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'SPAN', roleAttr: 'button', cursorPointer: true, texte: '?', docRect: [440, 204, 16, 18] }), { role40: 'ACTION_BUTTON', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    assert.match(view.text, /\[@1 /, 'Interactive <span role="button">?</span> must NOT be absorbed as decorative punctuation');
  });

  it('9. Dissolves <li> with an <input> and 2 links deterministically regardless of child scan order', () => {
    const makeLi = (inputFirst: boolean) => {
      const li = makeNode(0, makeBaseAtom(0, { tag: 'LI', texte: 'Configure option Alpha and Beta values here', docRect: [20, 100, 500, 32] }), { role40: 'PROSE_BLOCK' });
      const inp = makeNode(1, makeBaseAtom(1, { tag: 'INPUT', inputType: 'checkbox', isNativeCheckRadio: true, texte: '', docRect: [26, 106, 16, 16] }), { role40: 'CHECKBOX_SWITCH', interactive: true });
      const a1 = makeNode(2, makeBaseAtom(2, { tag: 'A', href: '/alpha', isNativeLink: true, texte: 'Alpha', docRect: [180, 104, 50, 20] }), { role40: 'NAV_LINK', interactive: true });
      const a2 = makeNode(3, makeBaseAtom(3, { tag: 'A', href: '/beta', isNativeLink: true, texte: 'Beta', docRect: [260, 104, 46, 20] }), { role40: 'NAV_LINK', interactive: true });
      const nodes = inputFirst ? [li, inp, a1, a2] : [li, a1, a2, inp];
      nodes.forEach((n, idx) => { n.idx = idx; n.atom.idx = idx; n.atom.displayId = idx; });
      return makeSyntheticWorld(nodes);
    };

    const resA = apply2DEnclosureAndProseFusion([0, 1, 2, 3], makeLi(true));
    const resB = apply2DEnclosureAndProseFusion([0, 1, 2, 3], makeLi(false));
    assert.ok(resA.absorbed.has(0), '<li> with input first must dissolve');
    assert.ok(resB.absorbed.has(0), '<li> with links first must dissolve');
  });

  it('10. Dissolves bare nav <li> even when both link labels exceed 240 characters', () => {
    const longA = 'Section Alpha Documentation ' + 'a'.repeat(235);
    const longB = 'Section Beta Documentation ' + 'b'.repeat(235);
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'LI', texte: `${longA} | ${longB}`, docRect: [20, 100, 800, 90] }), { role40: 'NAV_LINK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/a', isNativeLink: true, texte: longA, docRect: [24, 102, 760, 40] }), { role40: 'NAV_LINK', interactive: true }),
      makeNode(2, makeBaseAtom(2, { tag: 'A', href: '/b', isNativeLink: true, texte: longB, docRect: [24, 144, 760, 40] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed } = apply2DEnclosureAndProseFusion([0, 1, 2], world);
    assert.ok(absorbed.has(0), 'Bare nav <li> with >240-char link labels must still dissolve');
  });

  it('11. Deduplicates side-by-side thumbnail IMG + headline A separated by a 10px horizontal gap', () => {
    const href = 'https://news.example.test/side-by-side-story';
    const title = 'Open source browser engine ships major rendering improvements';
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'IMG', href, isNativeLink: true, texte: title, docRect: [40, 200, 160, 100] }), { role40: 'CARD_LINK', interactive: true }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href, isNativeLink: true, texte: title, docRect: [210, 210, 320, 60] }), { role40: 'CARD_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed } = apply2DEnclosureAndProseFusion([0, 1], world);
    assert.ok(absorbed.has(0), 'Side-by-side duplicate linked IMG with 10px gap must be absorbed');
    assert.equal(absorbed.has(1), false);
  });

  it('12. Does NOT collapse linked IMG into A when either peer requires Commit Gate confirmation', () => {
    const href = 'https://app.example.test/account/confirm';
    const title = 'Delete workspace subscription permanently now';
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'IMG', href, isNativeLink: true, texte: title, docRect: [40, 200, 160, 100] }), { role40: 'CARD_LINK', interactive: true, causal8: 'COMMIT_ACTION', causalConf: 0.9 }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href, isNativeLink: true, texte: title, docRect: [210, 210, 320, 60] }), { role40: 'CARD_LINK', interactive: true, causal8: 'OPEN_OVERLAY', causalConf: 0.9 }),
    ];
    const world = makeSyntheticWorld(nodes);
    const { absorbed } = apply2DEnclosureAndProseFusion([0, 1], world);
    assert.equal(absorbed.has(0), false, 'Commit-gated linked IMG must NOT be collapsed into A');
    assert.equal(absorbed.has(1), false);
  });

  it('13. Preserves interactive listener-backed <span onclick>?</span> inside prose containing "?"', () => {
    const prose = 'Do you need help configuring multi-factor authentication? See the guide.';
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 200, 680, 30] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'SPAN', hasListener: true, isClickable: true, cursorPointer: true, texte: '?', docRect: [440, 204, 16, 18] }), { role40: 'ACTION_BUTTON', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    assert.match(view.text, /\[@1 /, 'Listener-backed <span onclick>?</span> must NOT be absorbed as decorative punctuation');
  });

  it('14. Does NOT deduplicate linked IMG + A when captured hrefs are truncated at 300 chars (possible distinct destinations)', () => {
    const truncated300 = 'https://news.example.test/redirect?' + 'p=1&'.repeat(66) + 'x';
    assert.equal(truncated300.length, 300);
    const title = 'Open source browser engine ships major rendering improvements';
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'IMG', href: truncated300, isNativeLink: true, texte: title, docRect: [40, 200, 160, 100] }), { role40: 'CARD_LINK', interactive: true }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: truncated300, isNativeLink: true, texte: title, docRect: [210, 210, 320, 60] }), { role40: 'CARD_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed } = apply2DEnclosureAndProseFusion([0, 1], world);
    assert.equal(absorbed.has(0), false, '300-char truncated hrefs may diverge past the cutoff and must NOT be collapsed');
    assert.equal(absorbed.has(1), false);
  });

  it('15. Does NOT collapse linked IMG into adjacent A when IMG has its own click listener (e.g. lightbox preview)', () => {
    const href = 'https://news.example.test/photo-story';
    const title = 'Open source browser engine ships major rendering improvements';
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'IMG', href, isNativeLink: true, hasListener: true, isClickable: true, cursorPointer: true, texte: title, docRect: [40, 200, 160, 100] }), { role40: 'CARD_LINK', interactive: true }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href, isNativeLink: true, texte: title, docRect: [210, 210, 320, 60] }), { role40: 'CARD_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed } = apply2DEnclosureAndProseFusion([0, 1], world);
    assert.equal(absorbed.has(0), false, 'Linked IMG with its own click listener must NOT be collapsed');
    assert.equal(absorbed.has(1), false);
  });

  it('16. Preserves listener-backed "[" SPAN inside prose while still absorbing passive inherited-pointer cite-bracket SPANs', () => {
    const prose = 'Inspect the citation [1] or toggle bracket filter [ here.';
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 200, 680, 30] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'SPAN', hasListener: true, isClickable: true, cursorPointer: true, texte: '[', docRect: [440, 204, 12, 18] }), { role40: 'ACTION_BUTTON', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    assert.match(view.text, /\[@1 /, 'Listener-backed "[" SPAN must NOT be absorbed');
  });
});

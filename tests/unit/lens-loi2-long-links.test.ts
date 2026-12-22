/**
 * Unit Regression Suite — LOI 2 Inline Prose Link Splicing for Links > 80 Characters.
 *
 * Verifies:
 *   1. Links longer than 80 characters (up to 240 chars) inside prose blocks or table cells
 *      splice inline once with full text and absorb the child link instead of failing `includes()`
 *      on a truncated `…` label and duplicating the headline.
 *   2. Multiple inline links (including >80c and shorter links) splice longest-first cleanly.
 *   3. Commit-gated long links preserve their `⚡COMMIT` marker when spliced inline.
 *   4. Tainted secrets inside long inline links are redacted consistently during splicing.
 *   5. Oversized block links (>240 chars) are not spliced into oversized indivisible tokens.
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { apply2DEnclosureAndProseFusion } from '../../packages/engine/src/lens/fusion';
import { projectWorldTo1D } from '../../packages/engine/src/lens/project1d';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';

describe('LOI 2 inline link splicing for long links (>80 chars)', () => {
  it('1. Splices a >80-char news headline inline once inside a table cell without duplicating or truncating it', () => {
    const headline =
      'Уязвимости в kTLS и TCP/IP стеке ядра Linux, позволяющие локально получить права root в системе';
    assert.ok(headline.length > 80, 'Fixture headline must exceed 80 characters');
    const cellText = `${headline} (65 +15)`;

    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'TD', texte: '20.12', docRect: [20, 120, 60, 28] }), { role40: 'TABLE_CELL' }),
      makeNode(1, makeBaseAtom(1, { tag: 'TD', texte: cellText, docRect: [90, 120, 920, 28] }), { role40: 'TABLE_CELL' }),
      makeNode(
        2,
        makeBaseAtom(2, { tag: 'A', href: '/opennews/art.shtml?num=1', isNativeLink: true, texte: headline, docRect: [92, 122, 780, 24] }),
        { role40: 'CARD_LINK', interactive: true },
      ),
      makeNode(3, makeBaseAtom(3, { tag: 'TD', texte: '19.12', docRect: [20, 152, 60, 28] }), { role40: 'TABLE_CELL' }),
      makeNode(4, makeBaseAtom(4, { tag: 'TD', texte: 'Short release note (12 +2)', docRect: [90, 152, 920, 28] }), { role40: 'TABLE_CELL' }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion([0, 1, 2, 3, 4], world);
    assert.ok(absorbed.has(2), 'Long inline link must be absorbed into its parent cell');
    assert.equal(splicedProseText.get(1)?.text, `[@2 ${headline}] (65 +15)`);

    const view = projectWorldTo1D(world);
    const occurrences = view.text.split('Уязвимости в kTLS').length - 1;
    assert.equal(occurrences, 1, `Expected headline once in 1D output, found ${occurrences}:\n${view.text}`);
    assert.match(view.text, new RegExp(`\\[@2 ${headline.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\] \\(65 \\+15\\)`));
  });

  it('2. Splices multiple inline links longest-first when one is >80 chars and another is a substring', () => {
    const longTitle =
      'Comprehensive Architecture Guide for Deterministic Multi-Frame Layout Capture and Security Isolation';
    const shortTitle = 'Security Isolation';
    const prose = `Read the ${longTitle}, or jump straight to ${shortTitle} notes.`;

    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 100, 900, 60] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/guide', isNativeLink: true, texte: longTitle, docRect: [100, 104, 680, 22] }), { role40: 'NAV_LINK', interactive: true }),
      makeNode(2, makeBaseAtom(2, { tag: 'A', href: '/sec', isNativeLink: true, texte: shortTitle, docRect: [260, 130, 140, 22] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion([0, 1, 2], world);
    assert.ok(absorbed.has(1));
    assert.ok(absorbed.has(2));
    assert.equal(
      splicedProseText.get(0)?.text,
      `Read the [@1 ${longTitle}], or jump straight to [@2 ${shortTitle}] notes.`,
    );
  });

  it('3. Preserves commit-gate markers and secret redaction on long (>80c) spliced links', () => {
    const secret = 'sk-live-secret-991122';
    const longAction =
      `Permanently delete all archived billing records and revoke API token ${secret} from this workspace now`;
    const prose = `Warning: ${longAction} (irreversible).`;

    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 100, 960, 60] }), { role40: 'PROSE_BLOCK' }),
      makeNode(
        1,
        makeBaseAtom(1, { tag: 'A', href: '/admin/purge', isNativeLink: true, texte: longAction, docRect: [110, 104, 780, 24] }),
        { role40: 'COMMIT_CTA', interactive: true },
      ),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion(
      [0, 1],
      world,
      undefined,
      new Set([secret]),
    );
    assert.ok(absorbed.has(1));
    const spliced = splicedProseText.get(0)?.text ?? '';
    assert.ok(!spliced.includes(secret), 'Secret must be redacted from spliced link text');
    assert.match(spliced, /⚡COMMIT/, 'Commit-gate marker must remain attached to long spliced link');
  });

  it('4. Skips splicing oversized block links (>240 chars) to avoid oversized atomic excerpt tokens', () => {
    const giantLink = 'A'.repeat(260);
    const prose = `Summary: ${giantLink} end.`;
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 100, 960, 120] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/giant', isNativeLink: true, texte: giantLink, docRect: [110, 104, 800, 90] }), { role40: 'CARD_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion([0, 1], world);
    assert.ok(!absorbed.has(1), 'Links exceeding 240 chars must not be spliced inline');
    assert.equal(splicedProseText.has(0), false);
  });

  it('5. Attaches link to the matching occurrence using 2D visual position when a long title repeats', () => {
    const title =
      'Deterministic Layout Verification Protocol for Multi-Frame Document Snapshots and Security Audits';
    const prose = `Background mentions ${title} in plain text first. Later you can open ${title} directly.`;

    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 100, 800, 60] }), { role40: 'PROSE_BLOCK' }),
      // Anchor sits on line 2 (y=134..154), matching the SECOND occurrence rather than the plain-text first occurrence
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/protocol', isNativeLink: true, texte: title, docRect: [260, 134, 540, 20] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion([0, 1], world);
    assert.ok(absorbed.has(1));
    assert.equal(
      splicedProseText.get(0)?.text,
      `Background mentions ${title} in plain text first. Later you can open [@1 ${title}] directly.`,
    );
  });

  it('6. Numeric link labels ("10") never overwrite earlier internal placeholder slots', () => {
    const longLinks = Array.from({ length: 11 }, (_, i) => `Reference Article Number ${String(i + 1).padStart(2, '0')} Long Title`);
    const prose = `${longLinks.join(', ')} — page 10 details.`;
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 100, 960, 120] }), { role40: 'PROSE_BLOCK' }),
      ...longLinks.map((lbl, i) =>
        makeNode(
          i + 1,
          makeBaseAtom(i + 1, { tag: 'A', href: `/ref-${i + 1}`, isNativeLink: true, texte: lbl, docRect: [50, 104 + i * 8, 300, 16] }),
          { role40: 'NAV_LINK', interactive: true },
        ),
      ),
      makeNode(
        12,
        makeBaseAtom(12, { tag: 'A', href: '/page-10', isNativeLink: true, texte: '10', docRect: [780, 196, 20, 16] }),
        { role40: 'NAV_LINK', interactive: true },
      ),
    ];

    const world = makeSyntheticWorld(nodes);
    const ids = nodes.map((n) => n.idx);
    const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion(ids, world);
    for (let i = 1; i <= 12; i++) assert.ok(absorbed.has(i), `Expected link @${i} to be absorbed`);
    const spliced = splicedProseText.get(0)?.text ?? '';
    assert.equal(/[\uE000\uE001]/.test(spliced), false, 'No raw placeholder delimiters may leak');
    assert.match(spliced, /\[@11 Reference Article Number 11 Long Title\]/, '11th link must remain intact');
    assert.match(spliced, /page \[@12 10\] details\./, 'Numeric link "10" must attach to "page 10"');
  });

  it('7. Never emits a truncated duplicate of a long link crossing the 950-character prose cutoff', () => {
    const shortLead = 'Overview Guide';
    const crossingLink =
      'Extended Specification for Cross-Origin Frame Isolation and Deterministic Perceptual Projection v2';
    const filler = 'word '.repeat(170); // ~850 chars
    const prose = `See ${shortLead}: ${filler}${crossingLink} followed by trailing notes beyond the cap.`;
    assert.ok(prose.indexOf(crossingLink) < 949 && prose.indexOf(crossingLink) + crossingLink.length > 949);

    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 100, 960, 220] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/overview', isNativeLink: true, texte: shortLead, docRect: [70, 104, 120, 18] }), { role40: 'NAV_LINK', interactive: true }),
      makeNode(2, makeBaseAtom(2, { tag: 'A', href: '/spec-v2', isNativeLink: true, texte: crossingLink, docRect: [60, 280, 740, 20] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    const occurrences = view.text.split('Extended Specification for Cross-Origin').length - 1;
    assert.equal(occurrences, 1, `Expected crossing link exactly once (no truncated prose copy + standalone dup):\n${view.text}`);
    assert.match(view.text, /\[@1 Overview Guide\]/);
    assert.match(view.text, /Extended Specification for Cross-Origin/);
  });

  it('8. Binds repeated short link on a short final line using glyph density rather than naive line midpoint', () => {
    // 2-line paragraph: 101 chars on line 1 (plain "Guide" at offset 60), linked "Guide" at start of short line 2 (offset 101)
    const line1Prefix = 'Read the architecture notes carefully before consulting the '; // 60 chars
    const line1Suffix = ' for production deploy checklists - '; // 36 chars -> 60 + 5 + 36 = 101 chars
    const prose = `${line1Prefix}Guide${line1Suffix}Guide`;
    assert.equal(prose.indexOf('Guide'), 60);
    assert.equal(prose.lastIndexOf('Guide'), 101);

    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 100, 800, 44] }), { role40: 'PROSE_BLOCK' }),
      // Linked "Guide" sits at the start of line 2 (x=40, y=124, w=40, h=20)
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/guide', isNativeLink: true, texte: 'Guide', docRect: [40, 124, 40, 20] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion([0, 1], world);
    assert.ok(absorbed.has(1));
    assert.equal(
      splicedProseText.get(0)?.text,
      `${line1Prefix}Guide${line1Suffix}[@1 Guide]`,
    );
  });

  it('9. Never emits a partial prose copy when an oversized (>240c) link straddles the 950-character cutoff', () => {
    const shortLead = 'Intro Link';
    const oversizedPrefix = 'Oversized Long Specification Title Marker ';
    const oversizedLink = oversizedPrefix + 'x'.repeat(298 - oversizedPrefix.length);
    assert.equal(oversizedLink.length, 298);
    const filler = 'word '.repeat(177); // 885 chars -> 16 + 885 = 901
    const prose = `See ${shortLead}: ${filler}${oversizedLink} tail.`;
    assert.equal(prose.indexOf(oversizedLink), 901);

    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 100, 960, 260] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/intro', isNativeLink: true, texte: shortLead, docRect: [70, 104, 90, 18] }), { role40: 'NAV_LINK', interactive: true }),
      makeNode(2, makeBaseAtom(2, { tag: 'A', href: '/oversized', isNativeLink: true, texte: oversizedLink, docRect: [60, 290, 800, 60] }), { role40: 'CARD_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    const occurrences = view.text.split(oversizedPrefix).length - 1;
    assert.equal(occurrences, 1, `Expected oversized crossing link once (no partial prose copy + standalone dup):\n${view.text}`);
    assert.match(view.text, /\[@1 Intro Link\]/);
  });

  it('10. Sole oversized link straddling the 800-char renderer fallback cutoff ([650, 948)) is not duplicated', () => {
    const oversizedPrefix = 'Sole Oversized Documentation Anchor ';
    const oversizedLink = oversizedPrefix + 'y'.repeat(298 - oversizedPrefix.length);
    assert.equal(oversizedLink.length, 298);
    const filler = 'word '.repeat(130); // 650 chars
    const prose = `${filler}${oversizedLink}`;
    assert.equal(prose.indexOf(oversizedLink), 650);
    assert.equal(prose.length, 948);

    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 100, 960, 220] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/sole-oversized', isNativeLink: true, texte: oversizedLink, docRect: [60, 220, 800, 60] }), { role40: 'CARD_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    const occurrences = view.text.split(oversizedPrefix).length - 1;
    assert.equal(occurrences, 1, `Expected sole oversized link once (no 800c renderer cut + standalone dup):\n${view.text}`);
  });

  it('11. Wide single-line paragraph with unused right whitespace binds repeated link using glyph density', () => {
    const prose = 'Guide and Guide cover setup details.';
    const nodes = [
      // 800px-wide single-line paragraph; text occupies ~288px, second "Guide" starts at x=80px (w=40px)
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [0, 100, 800, 22] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/guide-2', isNativeLink: true, texte: 'Guide', docRect: [80, 101, 40, 20] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion([0, 1], world);
    assert.ok(absorbed.has(1));
    assert.equal(splicedProseText.get(0)?.text, 'Guide and [@1 Guide] cover setup details.');
  });

  it('12. Leading oversized link at offset 0 in a 943-char paragraph is not duplicated as a partial prose copy', () => {
    const oversizedPrefix = 'Leading Oversized Archive Entry ';
    const oversizedLink = oversizedPrefix + 'z'.repeat(930 - oversizedPrefix.length);
    const prose = `${oversizedLink} trailing note`;
    assert.equal(prose.length, 944);

    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 100, 960, 260] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/leading-oversized', isNativeLink: true, texte: oversizedLink, docRect: [40, 100, 940, 240] }), { role40: 'CARD_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    const occurrences = view.text.split(oversizedPrefix).length - 1;
    assert.equal(occurrences, 1, `Expected leading oversized link once:\n${view.text}`);
    assert.match(view.text, /trailing note/);
  });

  it('13. Narrow proportional prefix ("iiiiiiiiiiiiiiiiiiii") still binds the second Guide accurately', () => {
    const narrowPrefix = 'i'.repeat(20);
    const prose = `${narrowPrefix} Guide Guide cover setup details.`;
    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [0, 100, 800, 22] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/guide-narrow', isNativeLink: true, texte: 'Guide', docRect: [88, 101, 40, 20] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion([0, 1], world);
    assert.ok(absorbed.has(1));
    assert.equal(splicedProseText.get(0)?.text, `${narrowPrefix} Guide [@1 Guide] cover setup details.`);
  });

  it('14. Leading oversized link followed by a short link in the tail ("then Read more.") renders once without duplication', () => {
    const oversizedPrefix = 'Leading Oversized With Tail Link ';
    const oversizedLink = oversizedPrefix + 'q'.repeat(930 - oversizedPrefix.length);
    const prose = `${oversizedLink} then Read more.`;

    const nodes = [
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [40, 100, 960, 260] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/leading-930', isNativeLink: true, texte: oversizedLink, docRect: [40, 100, 940, 220] }), { role40: 'CARD_LINK', interactive: true }),
      makeNode(2, makeBaseAtom(2, { tag: 'A', href: '/read-more', isNativeLink: true, texte: 'Read more', docRect: [90, 330, 80, 18] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    const occurrences = view.text.split(oversizedPrefix).length - 1;
    assert.equal(occurrences, 1, `Expected leading oversized link once even with tail link:\n${view.text}`);
    assert.match(view.text, /then \[@2 Read more\]\./);
  });

  it('15. Monospace font repeated labels with narrow-looking characters ("iiii...") bind to the exact monospace occurrence', () => {
    const prefix = 'i'.repeat(20);
    const prose = `${prefix} Guide Guide cover setup details.`;
    const nodes = [
      // 8px monospace advance: 21 chars before first "Guide" -> x=168, width=40
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [0, 100, 800, 22] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/guide-mono', isNativeLink: true, texte: 'Guide', docRect: [168, 101, 40, 20] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion([0, 1], world);
    assert.ok(absorbed.has(1));
    assert.equal(splicedProseText.get(0)?.text, `${prefix} [@1 Guide] Guide cover setup details.`);
  });

  it('16. Declines to splice when proportional and monospace models both fit yet disagree on occurrence (no misbinding)', () => {
    const prose = 'iiiiiiii Guide Guide cover setup details.';
    const nodes = [
      // At x=72, w=40: monospace places 1st Guide at x=72 (err=0), proportional places 2nd Guide near x=72 -> ambiguous!
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [0, 100, 800, 22] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/guide-ambig', isNativeLink: true, texte: 'Guide', docRect: [72, 101, 40, 20] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion([0, 1], world);
    assert.equal(absorbed.has(1), false, 'Ambiguous repeated link must NOT be misbound to the wrong plain-text occurrence');
    assert.equal(splicedProseText.has(0), false);
  });

  it('17. Centered single-line paragraph with repeated label declines to splice rather than misbinding the second occurrence', () => {
    const prose = 'Guide Guide cover setup details.';
    const nodes = [
      // Centered in an 800px paragraph (8px monospace): text starts at x=272, so 1st "Guide" is at x=272, w=40.
      // Left-aligned models expect occ 0 at x=0 and occ 1 at x=48; neither fits x=272 -> must NOT misbind occ 1!
      makeNode(0, makeBaseAtom(0, { tag: 'P', texte: prose, docRect: [0, 100, 800, 22] }), { role40: 'PROSE_BLOCK' }),
      makeNode(1, makeBaseAtom(1, { tag: 'A', href: '/guide-centered', isNativeLink: true, texte: 'Guide', docRect: [272, 101, 40, 20] }), { role40: 'NAV_LINK', interactive: true }),
    ];

    const world = makeSyntheticWorld(nodes);
    const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion([0, 1], world);
    assert.equal(absorbed.has(1), false, 'Centered repeated link whose left-aligned models fail to fit must NOT misbind');
    assert.equal(splicedProseText.has(0), false);
  });
});

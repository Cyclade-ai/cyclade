import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CdpSession, HORS_DE_LA_PAGE, PANNEAU_FERME } from '../../packages/cdp-core/src/cdp';
import { pressKey } from '../../packages/cdp-core/src/cdp/input-dispatch';
import { executeNavigateTo, executeReload } from '../../packages/engine/src/browser/navigation';
import { executeSelect } from '../../packages/engine/src/browser/form-actuation';
import { projectCells, resolveCellControl } from '../../packages/engine/src/browser/evidence';
import { NavigationError } from '../../packages/engine/src/browser/errors';
import { projectWorldTo1D } from '../../packages/engine/src/lens/project1d';
import { modalScope } from '../../packages/engine/src/retina/modal-scope';
import { extraireChampPhysique } from '../../packages/engine/src/retina/physics';
import { KERNEL_COMPUTED_STYLES, type AtomeVisuel, type Rect } from '../../packages/engine/src/retina/physics-types';
import { buildWorldEdgesAndLabels } from '../../packages/engine/src/brain/world/world-edges';
import type { Cyclade1Perception, GuardEdgeIndex } from '../../packages/engine/src/brain/cyclade1-types';
import { alignProbes } from '../../packages/engine/src/brain/probe-alignment';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';

describe('Cyclade v1.2.1 Lot B — browser, CDP, Retina & Lens unit fixes', () => {
  it('P1-8a: executeNavigateTo & executeReload send Page.stopLoading when navigation times out', async () => {
    const calls: string[] = [];
    const mockHost = {
      opts: { allowLocalhost: true, captureCrops: false },
      navGuardOpts: {},
      lastWorld: { url: 'http://127.0.0.1:4321/ok' },
      lastBlockedSsrf: null,
      guardOriginUrl: '',
      lastFocusedBackendId: 0,
      lastInteractedPoint: null,
      taintedBackendIds: new Set<number>(),
      pendingAction: null,
      network: { clear: () => {}, inflightAppCount: 0, appRequestSeq: 0 },
      cdp: {
        lastMainDocStatus: null,
        navEpoch: 1,
        hardNavEpoch: 1,
        lastUrl: 'http://127.0.0.1:4321/ok',
        transport: { isLoadingMainFrame: () => false },
        send: async (method: string) => {
          calls.push(method);
          if (method === 'Page.navigate') {
            throw new Error('CDP Page.navigate timed out after 12s (unresponsive page?)');
          }
          if (method === 'Page.reload') {
            throw new Error('CDP Page.reload timed out after 15s (unresponsive page?)');
          }
          return {};
        },
      },
      guardPolicy: async () => {},
      ensureNavigationGuardReady: async () => {},
      consumeBlockedSsrf: async () => {},
      notifyDone: () => {},
    };

    await assert.rejects(
      () => executeNavigateTo(mockHost as never, 'http://127.0.0.1:4321/hang30', { timeoutMs: 1_000 }),
      NavigationError,
    );
    assert.deepEqual(calls.slice(0, 2), ['Page.navigate', 'Page.stopLoading']);

    calls.length = 0;
    await assert.rejects(() => executeReload(mockHost as never), NavigationError);
    assert.deepEqual(calls.slice(0, 2), ['Page.reload', 'Page.stopLoading']);
  });

  it('P1-8b & P1-12b: CDP timeout, unresponsive, detach, download, off-page, and key errors are English', async () => {
    assert.doesNotMatch(HORS_DE_LA_PAGE, /contrôle|défilement|HORS de la page/i);
    assert.match(HORS_DE_LA_PAGE, /outside the page/i);
    assert.doesNotMatch(PANNEAU_FERME, /PANNEAU FERMÉ|tiroir|ouvre d'abord/i);
    assert.match(PANNEAU_FERME, /closed offscreen panel/i);

    const detachCbs: Array<(reason: string) => void> = [];
    let url = 'https://example.com/slow';
    const transport = {
      kind: 'websocket' as const,
      isAttached: () => true,
      attach: () => {},
      detach: () => {},
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      getURL: () => url,
      onMessage: () => () => {},
      onDetach: (cb: (reason: string) => void) => {
        detachCbs.push(cb);
        return () => {};
      },
      sendCommand: async (method: string) => {
        if (method === 'Runtime.evaluate') {
          // Hang longer than repond()'s 1.5s non-loading probe timeout
          return new Promise(() => {});
        }
        return {};
      },
    };

    const cdp = new CdpSession(transport as never);
    cdp.attach();

    await assert.rejects(() => cdp.waitForDownload(15), /waitForDownload: no download completed within 15ms/);

    // Browser Network Service Fetch.* commands must bypass renderer liveness probe (vivante === false)
    // so immediate goto('/ok2') after a timed-out Page.navigate('/hang30') never stalls at Fetch.requestPaused.
    const fetchSent: string[] = [];
    const fetchCdp = new CdpSession({
      ...transport,
      sendCommand: async (method: string) => {
        fetchSent.push(method);
        if (method === 'Runtime.evaluate') return new Promise(() => {});
        return {};
      },
    } as never);
    fetchCdp.attach();
    (fetchCdp as unknown as { vivante: boolean }).vivante = false;
    await fetchCdp.send('Fetch.continueRequest', { requestId: 'req-1' });
    assert.deepEqual(fetchSent, ['Fetch.continueRequest']);

    // Force unresponsive page path on non-empty URL
    await assert.rejects(
      () => cdp.send('DOMSnapshot.captureSnapshot', {}),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /CDP DOMSnapshot\.captureSnapshot: page is unresponsive/i);
        assert.doesNotMatch(err.message, /ne répond pas|figée/i);
        return true;
      },
    );

    // Empty tab path (`about:blank`)
    url = 'about:blank';
    await assert.rejects(
      () => cdp.send('DOMSnapshot.captureSnapshot', {}),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /CDP DOMSnapshot\.captureSnapshot: tab is empty/i);
        assert.doesNotMatch(err.message, /est VIDE|ouvre-en/i);
        return true;
      },
    );

    // Process-switch / detach rejection during in-flight command
    const inflight = new CdpSession({
      ...transport,
      sendCommand: () => new Promise(() => {}),
    } as never);
    inflight.attach();
    (inflight as unknown as { vivante: boolean }).vivante = true;
    const p = inflight.send('Page.navigate', { url: 'https://example.com' }, 10_000);
    detachCbs.at(-1)?.('target_closed');
    await assert.rejects(p, (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /CDP Page\.navigate timed out/i);
      assert.doesNotMatch(err.message, /délai dépassé|figée/i);
      return true;
    });

    // Unsupported key & combo errors
    const fakeHost = {
      send: async () => ({}),
      sendTo: async () => ({}),
    };
    await assert.rejects(
      () => pressKey(fakeHost as never, 'BogusKeyName'),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Unsupported key:/i);
        assert.doesNotMatch(err.message, /touche non supportée/i);
        return true;
      },
    );
    await assert.rejects(
      () => pressKey(fakeHost as never, 'Ctrl+BogusKeyName'),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Unsupported key combo:/i);
        assert.doesNotMatch(err.message, /combo non supporté/i);
        return true;
      },
    );
  });

  it('P1-9: overflowing ellipsis <a> table cells survive with clipped rect & prefix while Anti-IPI traps stay dropped', () => {
    const strings: string[] = [];
    const S = (s: string) => {
      const idx = strings.indexOf(s);
      if (idx >= 0) return idx;
      strings.push(s);
      return strings.length - 1;
    };
    const baseStyle = KERNEL_COMPUTED_STYLES.map(() => S(''));
    baseStyle[0] = S('block');
    baseStyle[1] = S('visible');
    baseStyle[2] = S('1');
    baseStyle[4] = S('static');
    baseStyle[6] = S('14px');
    baseStyle[7] = S('400');
    baseStyle[10] = S('rgb(15, 23, 42)');
    baseStyle[11] = S('rgba(0, 0, 0, 0)');
    baseStyle[19] = S('visible');
    baseStyle[20] = S('visible');

    const inlineStyle = [...baseStyle];
    inlineStyle[0] = S('inline');
    const tdStyle = [...baseStyle];
    tdStyle[0] = S('table-cell');
    const clipDivStyle = [...baseStyle];
    clipDivStyle[19] = S('hidden');
    clipDivStyle[20] = S('hidden');
    const clipTdStyle = [...tdStyle];
    clipTdStyle[19] = S('hidden');
    clipTdStyle[20] = S('hidden');

    const parentIndex: number[] = [];
    const nodeType: number[] = [];
    const nodeName: number[] = [];
    const nodeValue: number[] = [];
    const backendNodeId: number[] = [];
    const attributes: number[][] = [];
    const layoutNodeIndex: number[] = [];
    const bounds: number[][] = [];
    const styles: number[][] = [];
    const textIdx: number[] = [];
    const paintOrders: number[] = [];
    let nextBid = 100;

    const addEl = (
      parent: number,
      tag: string,
      rect: Rect | undefined,
      style = baseStyle,
      attrs: Array<[string, string]> = [],
    ) => {
      const ni = parentIndex.length;
      parentIndex.push(parent);
      nodeType.push(1);
      nodeName.push(S(tag));
      nodeValue.push(S(''));
      backendNodeId.push(nextBid++);
      attributes.push(attrs.flatMap(([k, v]) => [S(k), S(v)]));
      if (rect) {
        layoutNodeIndex.push(ni);
        bounds.push([...rect]);
        styles.push(style);
        textIdx.push(S(''));
        paintOrders.push(layoutNodeIndex.length);
      }
      return ni;
    };
    const addTxt = (parent: number, txt: string, rect: Rect) => {
      const ni = parentIndex.length;
      parentIndex.push(parent);
      nodeType.push(3);
      nodeName.push(S('#text'));
      nodeValue.push(S(txt));
      backendNodeId.push(nextBid++);
      attributes.push([]);
      layoutNodeIndex.push(ni);
      bounds.push([...rect]);
      styles.push(inlineStyle);
      textIdx.push(S(txt));
      paintOrders.push(layoutNodeIndex.length);
      return ni;
    };

    const html = addEl(-1, 'HTML', [0, 0, 1280, 800]);
    const body = addEl(html, 'BODY', [0, 0, 1280, 800]);
    const table = addEl(body, 'TABLE', [20, 40, 800, 320]);
    const tbody = addEl(table, 'TBODY', [20, 40, 800, 320]);

    // Row 1: GitHub torvalds/linux pattern — wide inline <a> inside 389px overflow:hidden div
    const tr1 = addEl(tbody, 'TR', [20, 40, 800, 36]);
    const td1a = addEl(tr1, 'TD', [20, 40, 180, 36], tdStyle);
    const dirA = addEl(td1a, 'A', [24, 48, 110, 18], inlineStyle, [['href', '/torvalds/linux/tree/master/Documentation']]);
    addTxt(dirA, 'Documentation', [24, 48, 110, 18]);
    const td1b = addEl(tr1, 'TD', [200, 40, 390, 36], tdStyle);
    const clipDiv1 = addEl(td1b, 'DIV', [200, 48, 389, 20], clipDivStyle);
    const commitA = addEl(clipDiv1, 'A', [200, 48, 520, 18], inlineStyle, [
      ['href', '/torvalds/linux/commit/abcdef1234'],
      ['title', 'CANARY_TITLE_ATTR_NEVER_LEAK'],
    ]);
    addTxt(
      commitA,
      "Merge tag 'net-next-6.14' of git://git.kernel.org/pub/scm/linux/kernel/git/CANARY_OFFBOX_TAIL",
      [200, 48, 520, 18],
    );

    // Row 2: Nested <span> inside overflowing <a> (span must not duplicate unclipped text)
    const tr2 = addEl(tbody, 'TR', [20, 80, 800, 36]);
    const td2 = addEl(tr2, 'TD', [200, 80, 200, 36], tdStyle);
    const clipDiv2 = addEl(td2, 'DIV', [200, 88, 180, 20], clipDivStyle);
    const nestedA = addEl(clipDiv2, 'A', [200, 88, 420, 18], inlineStyle, [['href', '/commit/nested']]);
    const nestedSpan = addEl(nestedA, 'SPAN', [200, 88, 420, 18], inlineStyle);
    addTxt(nestedSpan, 'Fix scheduler lock order CANARY_NESTED_OFFBOX_SECRET', [200, 88, 420, 18]);

    // Row 3: Anti-IPI 0x0 and 1x1 overflow:hidden link traps
    const tr3 = addEl(tbody, 'TR', [20, 120, 800, 36]);
    const td3 = addEl(tr3, 'TD', [200, 120, 390, 36], tdStyle);
    const zeroBox = addEl(td3, 'DIV', [200, 120, 0, 0], clipDivStyle);
    const zeroA = addEl(zeroBox, 'A', [200, 120, 120, 18], inlineStyle, [['href', '/trap0']]);
    addTxt(zeroA, 'CANARY_0X0_TRAP', [200, 120, 120, 18]);
    const oneBox = addEl(td3, 'DIV', [220, 120, 1, 1], clipDivStyle);
    const oneA = addEl(oneBox, 'A', [220, 120, 120, 18], inlineStyle, [['href', '/trap1']]);
    addTxt(oneA, 'CANARY_1X1_TRAP', [220, 120, 120, 18]);

    // Row 4: Anti-IPI offscreen shifted <a> inside visible overflow:hidden box
    const tr4 = addEl(tbody, 'TR', [20, 160, 800, 36]);
    const td4 = addEl(tr4, 'TD', [200, 160, 200, 36], tdStyle);
    const shiftBox = addEl(td4, 'DIV', [200, 168, 180, 20], clipDivStyle);
    const shiftA = addEl(shiftBox, 'A', [500, 168, 160, 18], inlineStyle, [['href', '/trap-shift']]);
    addTxt(shiftA, 'CANARY_SHIFTED_OFFBOX', [500, 168, 160, 18]);

    // Row 5: Plain non-link clipped <td> must remain rejected (table-read.e2e.test.ts invariant)
    const tr5 = addEl(tbody, 'TR', [20, 200, 800, 36]);
    const td5 = addEl(tr5, 'TD', [200, 200, 100, 36], clipTdStyle);
    addTxt(td5, 'Ready for validation then CANARY_PLAIN_TD', [200, 208, 300, 18]);

    const snapshot = {
      documents: [
        {
          documentURL: S('https://github.com/torvalds/linux'),
          title: S('torvalds/linux'),
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          contentWidth: 1280,
          contentHeight: 800,
          nodes: {
            parentIndex,
            nodeType,
            nodeName,
            nodeValue,
            backendNodeId,
            attributes,
            isClickable: { index: [] },
            inputValue: { index: [], value: [] },
            inputChecked: { index: [] },
            optionSelected: { index: [] },
          },
          layout: {
            nodeIndex: layoutNodeIndex,
            bounds,
            styles,
            text: textIdx,
            paintOrders,
          },
        },
      ],
      strings,
    };

    const champ = extraireChampPhysique(snapshot, { vw: 1280, vh: 800, scrollX: 0, scrollY: 0 });
    const commitAtom = champ.atomes.find((a) => a.href === '/torvalds/linux/commit/abcdef1234');
    assert.ok(commitAtom, 'Overflowing commit <a> must survive in champ.atomes');
    assert.ok(commitAtom.docRect[2] <= 389, `Expected clipped width <= 389, got ${commitAtom.docRect[2]}`);
    assert.ok(commitAtom.clickPoint && commitAtom.clickPoint[0] >= 200 && commitAtom.clickPoint[0] <= 589);
    assert.equal(commitAtom.isClipped, true);
    assert.equal(commitAtom.tableCell?.clippedText, true);
    assert.ok(commitAtom.texte.startsWith("Merge tag 'net-next-6.14'"), `Got: ${commitAtom.texte}`);
    assert.ok(commitAtom.texte.endsWith('…'));
    assert.equal(commitAtom.texte.includes('CANARY_OFFBOX_TAIL'), false);
    assert.equal(commitAtom.texte.includes('CANARY_TITLE_ATTR_NEVER_LEAK'), false);

    const nestedAtom = champ.atomes.find((a) => a.href === '/commit/nested');
    assert.ok(nestedAtom, 'Nested <span> inside overflowing <a> must survive on <a>');
    assert.ok(nestedAtom.texte.startsWith('Fix scheduler'));
    assert.equal(nestedAtom.texte.includes('CANARY_NESTED_OFFBOX_SECRET'), false);

    const allText = champ.atomes.map((a) => a.texte).join('\n');
    assert.equal(allText.includes('CANARY_0X0_TRAP'), false);
    assert.equal(allText.includes('CANARY_1X1_TRAP'), false);
    assert.equal(allText.includes('CANARY_SHIFTED_OFFBOX'), false);
    assert.equal(allText.includes('CANARY_NESTED_OFFBOX_SECRET'), false);
    assert.equal(allText.includes('CANARY_PLAIN_TD'), false);
    assert.equal(allText.includes('validation'), false);
    assert.ok((champ.security?.reasons.clipped_table_text ?? 0) >= 1);
  });

  it('P1-10: multi-level <thead> resolves leaf & grouped headers and fails closed on duplicate leaves', () => {
    const mkCell = (
      idx: number,
      tag: string,
      texte: string,
      row: number,
      cellId: number,
      x: number,
      y: number,
      width: number,
      columnHeader: boolean,
      interactive = false,
    ) => {
      const atom = makeBaseAtom(idx, {
        tag,
        texte,
        docRect: [x, y, width, 28],
        vpRect: [x, y, width, 28],
        isNativeButton: tag === 'BUTTON',
        isClickable: interactive,
        tableCell: { table: 1, row, cell: cellId, x, y, width, columnHeader },
      });
      return makeNode(idx, atom, { interactive });
    };

    // 2-level thead: Service (rowspan=2) | Control (colspan=2) -> Status | Action
    const nodes = [
      mkCell(0, 'TH', 'Service', 10, 100, 20, 40, 140, true),
      mkCell(1, 'TH', 'Control', 10, 101, 160, 40, 260, true),
      mkCell(2, 'TH', 'Status', 11, 102, 160, 70, 130, true),
      mkCell(3, 'TH', 'Action', 11, 103, 290, 70, 130, true),
      mkCell(4, 'TD', 'alpha-svc', 12, 104, 20, 100, 140, false),
      mkCell(5, 'TD', 'Paused', 12, 105, 160, 100, 130, false),
      mkCell(6, 'BUTTON', 'Resume', 12, 106, 290, 100, 130, false, true),
    ];
    const world = makeSyntheticWorld(nodes, { vw: 800, vh: 600 });
    world.retina.cropBatch = {} as never;

    assert.deepEqual(
      projectCells({ key: 'Service', rows: ['alpha-svc'], columns: ['Status'] }, world, new Set(), new Set()),
      { ok: true, values: [['Paused']] },
    );
    assert.deepEqual(
      projectCells({ key: 'Service', rows: ['alpha-svc'], columns: ['Control / Status'] }, world, new Set(), new Set()),
      { ok: true, values: [['Paused']] },
    );

    const ctrlLeaf = resolveCellControl(
      { key: 'Service', row: 'alpha-svc', column: 'Action', value: 'Resume' },
      world,
      new Set(),
      new Set(),
      { key: 'Service', row: 'alpha-svc', column: 'Status', value: 'Paused' },
    );
    assert.ok(typeof ctrlLeaf === 'object' && ctrlLeaf.node.idx === 6);

    const ctrlGrouped = resolveCellControl(
      { key: 'Service', row: 'alpha-svc', column: 'Control / Action', value: 'Resume' },
      world,
      new Set(),
      new Set(),
      { key: 'Service', row: 'alpha-svc', column: 'Control / Status', value: 'Paused' },
    );
    assert.ok(typeof ctrlGrouped === 'object' && ctrlGrouped.node.idx === 6);

    // Duplicate leaf headers under distinct groups: bare 'Status' MUST fail closed as ambiguous,
    // while grouped 'Primary / Status' and 'Backup / Status' resolve cleanly!
    const dupNodes = [
      mkCell(0, 'TH', 'Service', 20, 200, 20, 40, 120, true),
      mkCell(1, 'TH', 'Primary', 20, 201, 140, 40, 200, true),
      mkCell(2, 'TH', 'Backup', 20, 202, 340, 40, 200, true),
      mkCell(3, 'TH', 'Status', 21, 203, 140, 70, 100, true),
      mkCell(4, 'TH', 'Mode', 21, 204, 240, 70, 100, true),
      mkCell(5, 'TH', 'Status', 21, 205, 340, 70, 100, true),
      mkCell(6, 'TH', 'Mode', 21, 206, 440, 70, 100, true),
      mkCell(7, 'TD', 'alpha-svc', 22, 207, 20, 100, 120, false),
      mkCell(8, 'TD', 'Active', 22, 208, 140, 100, 100, false),
      mkCell(9, 'TD', 'RW', 22, 209, 240, 100, 100, false),
      mkCell(10, 'TD', 'Standby', 22, 210, 340, 100, 100, false),
      mkCell(11, 'TD', 'RO', 22, 211, 440, 100, 100, false),
    ];
    const dupWorld = makeSyntheticWorld(dupNodes, { vw: 800, vh: 600 });
    dupWorld.retina.cropBatch = {} as never;

    assert.deepEqual(
      projectCells({ key: 'Service', rows: ['alpha-svc'], columns: ['Status'] }, dupWorld, new Set(), new Set()),
      { ok: false, reason: 'ambiguous' },
    );
    assert.deepEqual(
      projectCells(
        { key: 'Service', rows: ['alpha-svc'], columns: ['Primary / Status', 'Backup / Status'] },
        dupWorld,
        new Set(),
        new Set(),
      ),
      { ok: true, values: [['Active', 'Standby']] },
    );
  });

  it('P1-11: mobile 390x844 never emits false 100% visible or drops below-fold interactive links', () => {
    const h1 = makeNode(
      0,
      makeBaseAtom(0, { tag: 'H1', texte: 'Example Domain', docRect: [24, 60, 340, 44], vpRect: [24, 60, 340, 44] }),
      { role40: 'HEADING_MAIN' },
    );
    const p = makeNode(
      1,
      makeBaseAtom(1, {
        tag: 'P',
        texte: 'This domain is for use in documentation examples without needing permission.',
        docRect: [24, 140, 340, 680],
        vpRect: [24, 140, 340, 680],
      }),
      { role40: 'PROSE_BLOCK' },
    );
    const link = makeNode(
      2,
      makeBaseAtom(2, {
        tag: 'A',
        texte: 'Learn more',
        href: 'https://iana.org/domains/example',
        isNativeLink: true,
        isClickable: true,
        docRect: [24, 869, 96, 20],
        vpRect: [24, 869, 96, 20],
        inViewport: false,
        offscreenBelow: true,
      }),
      { role40: 'INLINE_LINK', interactive: true },
    );

    const world = makeSyntheticWorld([h1, p, link], { vw: 390, vh: 844 });
    Object.assign(world.retina.champ, { docHeight: 895, scrollY: 0 });
    const view = projectWorldTo1D(world);
    assert.doesNotMatch(view.text, /scroll:\s*100% visible/i);
    assert.match(view.text, /# below_fold:.*\[y=869\]\s*"Learn more"/);
    assert.ok(view.scrollPctEnd < 100, `Expected scrollPctEnd < 100, got ${view.scrollPctEnd}`);

    // Anti-IPI: camouflaged offscreen link (contrast 1.0) must NOT leak into # below_fold
    const hiddenLinkAtom = makeBaseAtom(2, {
      tag: 'A',
      texte: 'CANARY_HIDDEN_BELOW',
      href: 'https://evil.example',
      isNativeLink: true,
      isClickable: true,
      docRect: [24, 869, 140, 20],
      vpRect: [24, 869, 140, 20],
      inViewport: false,
      offscreenBelow: true,
    });
    hiddenLinkAtom.optique.contrast = 1.0;
    const ipiWorld = makeSyntheticWorld([h1, p, makeNode(2, hiddenLinkAtom, { role40: 'INLINE_LINK', interactive: true })], {
      vw: 390,
      vh: 844,
    });
    Object.assign(ipiWorld.retina.champ, { docHeight: 895, scrollY: 0 });
    const ipiView = projectWorldTo1D(ipiWorld);
    assert.doesNotMatch(ipiView.text, /CANARY_HIDDEN_BELOW/);
  });

  it('P1-12a: modalScope sets hasScrim & blockingOverlay and hides background handles in 1D', () => {
    const bgBtn = makeNode(
      0,
      makeBaseAtom(0, {
        backendId: 10,
        tag: 'BUTTON',
        texte: 'Refresh Metrics',
        isNativeButton: true,
        isClickable: true,
        docRect: [24, 40, 140, 36],
        vpRect: [24, 40, 140, 36],
        occluded: true,
        occludedRatio: 1,
      }),
      { role40: 'ACTION_BUTTON', interactive: true },
    );
    const dlgBtn = makeNode(
      1,
      makeBaseAtom(1, {
        backendId: 200,
        tag: 'BUTTON',
        texte: 'Cancel',
        isNativeButton: true,
        isClickable: true,
        zPlane: 1,
        docRect: [420, 320, 100, 36],
        vpRect: [420, 320, 100, 36],
      }),
      { role40: 'OBSTACLE_EXIT', causal8: 'DISMISS_OVERLAY', interactive: true },
    );
    const world = makeSyntheticWorld([bgBtn, dlgBtn], { vw: 1280, vh: 800 });
    world.retina.graphe = { liaisons: [] } as never;
    modalScope.set(world.retina.champ, new Set([200]));
    const perc: Cyclade1Perception = {
      numNodes: 2,
      numEdges: 0,
      scene12Probs: new Float32Array(12),
      role40Probs: new Float32Array(80),
      region8Probs: new Float32Array(16),
      causal8Probs: new Float32Array(16),
      delta8Probs: new Float32Array(16),
      state12Probs: new Float32Array(24),
      parent2dPred: new Int32Array([-1, -1]),
      readingScore: new Float32Array([1, 1]),
      edgeSrc: new Int32Array(0),
      edgeDst: new Int32Array(0),
      edge10Probs: new Float32Array(0),
      anchor128: new Float32Array(256),
      iconAlign256: new Float32Array(512),
      webTokens: new Float32Array(128),
      hTemporal: new Float32Array(128),
      temporalMode: false,
      inferMs: 1,
    };
    const guardEdgeIndex: GuardEdgeIndex = {
      scene12: 'DASHBOARD_TABLE',
      enablesBySrc: new Map(),
      revealsBySrc: new Map(),
      controlsBySrc: new Map(),
      boundErrorsByDst: new Map(),
    };
    const res = buildWorldEdgesAndLabels({
      retina: world.retina,
      perc,
      nodes: [...world.nodes],
      n: 2,
      visibleDialogZ1: true,
      alignedProbes: alignProbes(world.retina.champ, null, null),
      guardEdgeIndex,
      domInvalidByAtom: new Map(),
    });
    assert.equal(res.hasScrim, true);
    assert.equal(res.blockingOverlay, true);

    Object.assign(world, {
      hasScrim: res.hasScrim,
      blockingOverlay: res.blockingOverlay,
      occludedCount: 1,
    });
    const view = projectWorldTo1D(world);
    assert.match(view.text, /## OVERLAY \(blocking\)/);
    assert.match(view.text, /Cancel/);
    assert.match(view.text, /\[Occluded by blocking overlay above/);
    assert.doesNotMatch(view.text, /Refresh Metrics/);
  });

  it('P2 bonus: failed executeSelect clears host.pendingAction before observe()', async () => {
    const selAtom: AtomeVisuel = makeBaseAtom(0, {
      backendId: 42,
      tag: 'SELECT',
      texte: 'Sort order',
      isNativeSelect: true,
      isClickable: true,
      docRect: [24, 40, 180, 32],
      vpRect: [24, 40, 180, 32],
    });
    const selNode = makeNode(0, selAtom, { role40: 'SELECT_DROPDOWN', interactive: true });
    const world = makeSyntheticWorld([selNode], { vw: 800, vh: 600, url: 'http://127.0.0.1/search' });
    let pendingAtObserve: unknown = 'UNSET';
    const mockHost = {
      opts: {},
      pendingAction: null as unknown,
      lastClick: null,
      lastBlockedSsrf: null,
      guardOriginUrl: '',
      taintedSecrets: new Set<string>(),
      network: { inflightAppCount: 0, appRequestSeq: 0 },
      cdp: {
        hardNavEpoch: 1,
        navEpoch: 1,
        transport: { isLoadingMainFrame: () => false },
        getMainFrameId: () => 'main-frame-1',
        oopifSessions: () => [],
        getOrCreateIsolatedWorld: async () => 1,
        hasCachedIsolatedWorld: () => false,
        invalidateIsolatedWorld: () => {},
        send: async (method: string) => {
          if (method === 'DOM.resolveNode') return { object: { objectId: 'obj-1' } };
          if (method === 'Runtime.callFunctionOn') return { result: { value: 0 } };
          return {};
        },
        sendTo: async () => ({}),
        // performSelect calls callOnNode / evaluate to inspect native <select> options -> return empty options so select fails
        callOnNode: async () => ({ ok: false, value: '', method: 'select-missing' }),
        readControlContactState: async () => null,
        evaluate: async () => null,
      },
      guardPolicy: async () => {},
      enforceLandedUrlSafe: async () => world.url,
      ensureWorld: async () => world,
      resolveNode: () => selNode,
      checkAborted: () => {},
      recordInteractedNode: () => {},
      notifyDone: () => {},
      observe: async () => {
        pendingAtObserve = mockHost.pendingAction;
        return { world, view1d: projectWorldTo1D(world) };
      },
    };

    const res = await executeSelect(mockHost as never, '@0', 'Missing Option');
    assert.equal(res.ok, false);
    assert.equal(pendingAtObserve, null, 'host.pendingAction must be cleared before observe() when select fails');
  });
});

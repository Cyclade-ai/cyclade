import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extraireChampPhysique,
  construireGrapheGestalt,
  extraireTenseursGraphe,
  type OopifSnapshotInput,
} from '@cyclade/engine/retina';
import { buildCyclade1InputsFromGestalt } from '@cyclade/engine';

/** Fabrique minimaliste de DOMSnapshot colonnaire fidèle à Blink 132 (27 styles KERNEL_COMPUTED_STYLES). */
function makeDocBuilder(strings: string[], dpr = 1, scrollOffsetX = 0, scrollOffsetY = 0) {
  const si = (s: string) => {
    const i = strings.indexOf(s);
    if (i >= 0) return i;
    strings.push(s);
    return strings.length - 1;
  };
  const parentIndex: number[] = [];
  const nodeType: number[] = [];
  const nodeName: number[] = [];
  const nodeValue: number[] = [];
  const backendNodeId: number[] = [];
  const attributes: number[][] = [];
  const clickableIdx: number[] = [];
  const contentDocIdx: number[] = [];
  const contentDocVal: number[] = [];
  const shadowTypeIdx: number[] = [];
  const shadowTypeVal: number[] = [];
  const lNodeIndex: number[] = [];
  const lStyles: number[][] = [];
  const lBounds: number[][] = [];
  const lText: number[] = [];
  const lPaintOrders: number[] = [];

  const makeStyle = (ov: Partial<{
    display: string; visibility: string; opacity: string; pe: string; pos: string; cursor: string;
    fs: string; fw: string; fstyle: string; td: string; color: string; bg: string;
    bt: string; br: string; bb: string; bl: string; bc: string; rad: string; shadow: string;
    ox: string; oy: string; z: string; bgi: string; pt: string; pr: string; pb: string; pl: string;
  }> = {}) => [
    si(ov.display ?? 'block'),
    si(ov.visibility ?? 'visible'),
    si(ov.opacity ?? '1'),
    si(ov.pe ?? 'auto'),
    si(ov.pos ?? 'static'),
    si(ov.cursor ?? 'auto'),
    si(ov.fs ?? '14px'),
    si(ov.fw ?? '400'),
    si(ov.fstyle ?? 'normal'),
    si(ov.td ?? 'none'),
    si(ov.color ?? 'rgb(17, 24, 39)'),
    si(ov.bg ?? 'rgba(0, 0, 0, 0)'),
    si(ov.bt ?? '0px'),
    si(ov.br ?? '0px'),
    si(ov.bb ?? '0px'),
    si(ov.bl ?? '0px'),
    si(ov.bc ?? 'rgba(0, 0, 0, 0)'),
    si(ov.rad ?? '0px'),
    si(ov.shadow ?? 'none'),
    si(ov.ox ?? 'visible'),
    si(ov.oy ?? 'visible'),
    si(ov.z ?? 'auto'),
    si(ov.bgi ?? 'none'),
    si(ov.pt ?? '0px'),
    si(ov.pr ?? '0px'),
    si(ov.pb ?? '0px'),
    si(ov.pl ?? '0px'),
  ];

  const addNode = (opts: {
    parent: number;
    nodeType?: number;
    tag: string;
    bid: number;
    rect?: [number, number, number, number]; // en px CSS (sera multiplié par dpr pour simuler Blink Retina)
    txt?: string;
    attrs?: Array<[string, string]>;
    style?: Parameters<typeof makeStyle>[0];
    click?: boolean;
    paintOrder?: number;
    contentDoc?: number;
    shadowRootType?: 'open' | 'closed' | 'user-agent';
  }): number => {
    const ni = nodeName.length;
    parentIndex.push(opts.parent);
    nodeType.push(opts.nodeType ?? 1);
    nodeName.push(si(opts.tag));
    nodeValue.push(opts.nodeType === 3 ? si(opts.txt ?? '') : 0);
    backendNodeId.push(opts.bid);
    attributes.push((opts.attrs ?? []).flatMap(([k, v]) => [si(k), si(v)]));
    if (opts.click) clickableIdx.push(ni);
    if (opts.contentDoc !== undefined) {
      contentDocIdx.push(ni);
      contentDocVal.push(opts.contentDoc);
    }
    if (opts.shadowRootType) {
      shadowTypeIdx.push(ni);
      shadowTypeVal.push(si(opts.shadowRootType));
    }
    if (opts.rect) {
      lNodeIndex.push(ni);
      lStyles.push(makeStyle(opts.style));
      lBounds.push(opts.rect.map((v) => v * dpr));
      lText.push(si(opts.txt ?? ''));
      lPaintOrders.push(opts.paintOrder ?? ni + 1);
    }
    if (opts.txt && (opts.nodeType ?? 1) === 1) {
      const ti = nodeName.length;
      parentIndex.push(ni);
      nodeType.push(3);
      nodeName.push(si('#text'));
      nodeValue.push(si(opts.txt));
      backendNodeId.push(opts.bid + 5000);
      attributes.push([]);
      if (opts.rect) {
        lNodeIndex.push(ti);
        lStyles.push(makeStyle(opts.style));
        lBounds.push(opts.rect.map((v) => v * dpr));
        lText.push(si(opts.txt));
        lPaintOrders.push(opts.paintOrder ?? ni + 1);
      }
    }
    return ni;
  };

  const build = (title = 'Test') => ({
    title: si(title),
    scrollOffsetX: scrollOffsetX * dpr,
    scrollOffsetY: scrollOffsetY * dpr,
    nodes: {
      parentIndex,
      nodeType,
      nodeName,
      nodeValue,
      backendNodeId,
      attributes,
      isClickable: { index: clickableIdx },
      contentDocumentIndex: { index: contentDocIdx, value: contentDocVal },
      shadowRootType: { index: shadowTypeIdx, value: shadowTypeVal },
      inputChecked: { index: [] },
      optionSelected: { index: [] },
      inputValue: { index: [], value: [] },
    },
    layout: {
      nodeIndex: lNodeIndex,
      styles: lStyles,
      bounds: lBounds,
      text: lText,
      paintOrders: lPaintOrders,
      stackingContexts: { index: [] },
    },
  });

  return { addNode, build };
}

test('Limite #1 — Same-origin iframe imbriqué (Retina dpr=2, border+padding, scrollOffsetY physique, clipping)', () => {
  const strings: string[] = [''];
  const dpr = 2;
  const mainScrollY = 100;
  const frameScrollY = 80;

  // Document 0 (main) : iframe à docRect = [40, 220, 420, 220], border=4px, padding=6px → content origin = (50, 230), content box = [50, 230, 400, 200]
  const d0 = makeDocBuilder(strings, dpr, 0, mainScrollY);
  const body0 = d0.addNode({ parent: -1, tag: 'BODY', bid: 1, rect: [0, 0, 1280, 1600], style: { bg: 'rgb(255, 255, 255)' } });
  d0.addNode({ parent: body0, tag: 'H1', bid: 2, rect: [40, 120, 300, 36], txt: 'Page Hôte' });
  d0.addNode({
    parent: body0,
    tag: 'IFRAME',
    bid: 10,
    rect: [40, 220, 420, 220],
    attrs: [['title', 'Cadre interne']],
    style: { bt: '4px', br: '4px', bb: '4px', bl: '4px', pt: '6px', pr: '6px', pb: '6px', pl: '6px' },
    contentDoc: 1,
    paintOrder: 50,
  });

  // Document 1 (same-origin iframe, scrollé de 80px CSS = 160px physiques)
  const d1 = makeDocBuilder(strings, dpr, 0, frameScrollY);
  const body1 = d1.addNode({ parent: -1, tag: 'BODY', bid: 100, rect: [0, 0, 400, 600], style: { bg: 'rgb(255, 255, 255)' } });
  // Bouton 1 : local y=20, h=30 → après -80 scroll = -60..-30 → 100 % rogné hors iframe → DOIT ÊTRE ÉLIMINÉ !
  d1.addNode({ parent: body1, tag: 'BUTTON', bid: 101, rect: [10, 20, 140, 30], txt: 'Hors cadre haut', click: true });
  // Bouton 2 : local [20, 110, 160, 40] → global docRect = [50+20, 230+110-80, 160, 40] = [70, 260, 160, 40], vpRect = [70, 160, 160, 40]
  d1.addNode({ parent: body1, tag: 'BUTTON', bid: 102, rect: [20, 110, 160, 40], txt: 'Confirmer interne', click: true, style: { bg: 'rgb(0, 108, 228)', color: 'rgb(255, 255, 255)' } });
  // Bouton 3 : partiellement rogné en bas : local [20, 265, 160, 40] → raw global y = 230+265-80 = 415..455, clip y2 = 430 → clamped [70, 415, 160, 15]
  d1.addNode({ parent: body1, tag: 'BUTTON', bid: 103, rect: [20, 265, 160, 40], txt: 'Partiel bas', click: true });

  const snap = { strings, documents: [d0.build('Hôte'), d1.build('Interne')] };
  const champ = extraireChampPhysique(snap, { vw: 1280, vh: 800, dpr, scrollX: 0, scrollY: mainScrollY });

  assert.equal(champ.framesStats?.nbIframesSameOrigin, 1);
  assert.equal(champ.framesStats?.nbDocuments, 2);

  // Bouton rogné hors iframe doit être absent
  assert.equal(champ.atomes.find((a) => a.texte === 'Hors cadre haut'), undefined);

  // Bouton visible : géométrie exacte au pixel (0.0 px d'erreur)
  const btn = champ.atomes.find((a) => a.texte === 'Confirmer interne');
  assert.ok(btn, 'Bouton interne doit être extrait');
  assert.equal(btn.frameDepth, 1);
  assert.equal(btn.frameOrigin, 'same-origin');
  assert.equal(btn.frameOwnerBackendId, 10);
  assert.deepEqual(btn.docRect, [70, 260, 160, 40]);
  assert.deepEqual(btn.vpRect, [70, 160, 160, 40]);
  assert.deepEqual(btn.clickPoint, [150, 280]);

  // Bouton partiellement rogné : boîte clampée dans l'intersection visible + isClipped=true
  const part = champ.atomes.find((a) => a.texte === 'Partiel bas');
  assert.ok(part, 'Bouton partiellement visible doit être retenu et clampé');
  assert.equal(part.isClipped, true);
  assert.deepEqual(part.docRect, [70, 415, 160, 15]);
  assert.ok(part.clickPoint, 'clickPoint présent sur bouton partiellement visible');
  assert.ok(part.clickPoint[1] >= 415 && part.clickPoint[1] <= 430, 'clickPoint strictement dans la portion visible');
});

test('Limite #1 — OOPIF cross-origine avec collision backendNodeId (Stripe-like) + Gestalt + Tenseurs Cyclade-1', () => {
  const mainStrings: string[] = [''];
  const dpr = 2;
  const d0 = makeDocBuilder(mainStrings, dpr, 0, 0);
  const body0 = d0.addNode({ parent: -1, tag: 'BODY', bid: 1, rect: [0, 0, 1280, 900], style: { bg: 'rgb(255, 255, 255)' } });
  // Collision volontaire : backendNodeId = 14 existe DANS le main doc ET DANS l'OOPIF !
  d0.addNode({ parent: body0, tag: 'BUTTON', bid: 14, rect: [20, 20, 120, 36], txt: 'Aide principale', click: true });
  d0.addNode({
    parent: body0,
    tag: 'IFRAME',
    bid: 25,
    rect: [100, 120, 420, 240],
    attrs: [['title', 'Paiement sécurisé']],
    style: { bt: '2px', br: '2px', bb: '2px', bl: '2px', pt: '8px', pr: '8px', pb: '8px', pl: '8px' },
    paintOrder: 30,
  });

  // OOPIF (processus séparé, backendNodeId repart de 1 → collision exacte sur bid=14 !)
  const oopifStrings: string[] = [''];
  const od0 = makeDocBuilder(oopifStrings, dpr, 0, 20);
  const obody = od0.addNode({ parent: -1, tag: 'BODY', bid: 1, rect: [0, 0, 400, 400], style: { bg: 'rgb(255, 255, 255)' } });
  od0.addNode({ parent: obody, tag: 'LABEL', bid: 12, rect: [10, 30, 180, 20], txt: 'Numéro de carte', attrs: [['for', 'card-num']] });
  od0.addNode({
    parent: obody,
    tag: 'INPUT',
    bid: 14, // <-- MÊME backendNodeId que « Aide principale » dans le main doc !
    rect: [10, 56, 260, 36],
    attrs: [['id', 'card-num'], ['type', 'text'], ['placeholder', '4242 4242']],
    click: true,
    style: { bt: '1px', br: '1px', bb: '1px', bl: '1px', bc: 'rgb(156, 163, 175)', bg: 'rgb(255, 255, 255)' },
  });
  od0.addNode({
    parent: obody,
    tag: 'BUTTON',
    bid: 15,
    rect: [10, 108, 180, 40],
    txt: 'Suivant',
    click: true,
    style: { bg: 'rgb(37, 99, 235)', color: 'rgb(255, 255, 255)' },
  });

  const mainSnap = { strings: mainStrings, documents: [d0.build('Checkout')] };
  const oopifSnap = { strings: oopifStrings, documents: [od0.build('Stripe Element')] };
  const oopifSnapshots: OopifSnapshotInput[] = [{
    sessionId: 'oopif-stripe-1',
    frameId: 'FRAME-STRIPE',
    ownerBackendId: 25,
    ownerSessionId: null,
    snap: oopifSnap,
    dpr,
  }];

  const champ = extraireChampPhysique(mainSnap, { vw: 1280, vh: 800, dpr, oopifSnapshots });
  assert.equal(champ.framesStats?.nbIframesCrossOrigin, 1);

  const mainBtn = champ.atomes.find((a) => a.texte === 'Aide principale');
  const cardInput = champ.atomes.find((a) => a.tag === 'INPUT' && a.backendId === 14);
  const nextBtn = champ.atomes.find((a) => a.texte === 'Suivant');
  assert.ok(mainBtn && !mainBtn.frameSessionId);
  assert.ok(cardInput && cardInput.frameSessionId === 'oopif-stripe-1');
  assert.equal(cardInput.frameOrigin, 'cross-origin');
  // Coordonnées : iframe (100,120) + border(2) + padding(8) = (110,130), input local (10,56) - scroll(0,20) = (120, 166)
  assert.deepEqual(cardInput.docRect, [120, 166, 260, 36]);
  assert.ok(nextBtn && nextBtn.frameSessionId === 'oopif-stripe-1');

  const graphe = construireGrapheGestalt(champ);
  const tensors = extraireTenseursGraphe(graphe);
  const inp = buildCyclade1InputsFromGestalt(champ, graphe, tensors, 'https://shop.test/step1');

  // 1. Aucune collision d'atomes main vs OOPIF malgré backendNodeId=14 identique
  assert.notEqual(mainBtn.idx, cardInput.idx, 'Les indices main vs OOPIF ne doivent jamais entrer en collision');
  assert.equal(inp.numNodes, champ.atomes.length);
  assert.equal(inp.nodeFeatures192.length, champ.atomes.length * 192);

  // 2. La liaison `<label for="card-num">` dans l'OOPIF lie le label au bon champ OOPIF (jamais au bouton main bid=14 !)
  const lblEdge = graphe.liaisons.find((l) => l.kind === 'label' && l.cibleIdx === cardInput.idx);
  assert.ok(lblEdge, 'La liaison label → champ OOPIF doit être résolue sans fuite vers le document principal');
  assert.equal(champ.atomes[lblEdge.sourceIdx]?.texte, 'Numéro de carte');
  assert.equal(champ.atomes[lblEdge.sourceIdx]?.frameSessionId, 'oopif-stripe-1');
});

test('Limite #1 — Cookie OOPIF position:fixed (Sourcepoint CMP) → Plan +1 + scrim + occlusion + refus', () => {
  const mainStrings: string[] = [''];
  const d0 = makeDocBuilder(mainStrings, 1, 0, 0);
  const body0 = d0.addNode({ parent: -1, tag: 'BODY', bid: 1, rect: [0, 0, 1280, 800], style: { bg: 'rgb(255, 255, 255)' } });
  // Page principale légère (2 éléments seulement — l'OOPIF aura > 65 % des atomes !)
  d0.addNode({ parent: body0, tag: 'H1', bid: 2, rect: [60, 120, 400, 40], txt: 'Article de fond', paintOrder: 5 });
  d0.addNode({ parent: body0, tag: 'A', bid: 3, rect: [60, 200, 220, 32], txt: 'Lire la suite', attrs: [['href', '/suite']], click: true, paintOrder: 6 });
  // Iframe CMP cross-origin `position: fixed` plein écran
  d0.addNode({
    parent: body0,
    tag: 'IFRAME',
    bid: 99,
    rect: [0, 0, 1280, 800],
    style: { pos: 'fixed', z: '2147483647' },
    paintOrder: 500,
  });

  // OOPIF Sourcepoint avec fond `rgba(0,0,0,0.5)` sur BODY + modale blanche + 4 boutons/textes (> 65% des atomes)
  const cmpStrings: string[] = [''];
  const cd0 = makeDocBuilder(cmpStrings, 1, 0, 0);
  const cbody = cd0.addNode({ parent: -1, tag: 'BODY', bid: 1, rect: [0, 0, 1280, 800], style: { bg: 'rgba(0, 0, 0, 0.5)' } });
  const dlg = cd0.addNode({
    parent: cbody,
    tag: 'DIV',
    bid: 10,
    rect: [340, 200, 600, 340],
    attrs: [['role', 'dialog']],
    style: { bg: 'rgb(255, 255, 255)', shadow: '0 8px 30px rgba(0,0,0,0.3)' },
    paintOrder: 10,
  });
  cd0.addNode({ parent: dlg, tag: 'H2', bid: 11, rect: [370, 230, 500, 32], txt: 'Gestion des cookies et confidentialité', paintOrder: 11 });
  cd0.addNode({ parent: dlg, tag: 'P', bid: 12, rect: [370, 280, 520, 60], txt: 'Nous utilisons des cookies pour personnaliser votre expérience et mesurer l’audience.', paintOrder: 12 });
  cd0.addNode({ parent: dlg, tag: 'BUTTON', bid: 13, rect: [370, 460, 150, 42], txt: 'Tout refuser', click: true, style: { bg: 'rgb(243, 244, 246)' }, paintOrder: 13 });
  cd0.addNode({ parent: dlg, tag: 'BUTTON', bid: 14, rect: [540, 460, 150, 42], txt: 'Paramètres', click: true, style: { bg: 'rgb(243, 244, 246)' }, paintOrder: 14 });
  cd0.addNode({ parent: dlg, tag: 'BUTTON', bid: 15, rect: [710, 460, 180, 42], txt: 'Tout accepter', click: true, style: { bg: 'rgb(37, 99, 235)', color: 'rgb(255, 255, 255)' }, paintOrder: 15 });

  const mainSnap = { strings: mainStrings, documents: [d0.build('Actu')] };
  const oopifSnapshots: OopifSnapshotInput[] = [{
    sessionId: 'oopif-cmp-sp',
    frameId: 'FRAME-CMP',
    ownerBackendId: 99,
    snap: { strings: cmpStrings, documents: [cd0.build('CMP')] },
  }];

  const champ = extraireChampPhysique(mainSnap, { vw: 1280, vh: 800, oopifSnapshots });
  assert.ok(champ.scrim, 'Le voile rgba(0,0,0,0.5) du BODY de l’OOPIF fixe doit être détecté comme scrim');
  assert.ok(champ.plansZ.includes(1), 'L’OOPIF cookie fixe doit être promu en Plan +1 même avec > 65 % des atomes');

  const art = champ.atomes.find((a) => a.texte === 'Article de fond');
  const refuse = champ.atomes.find((a) => a.texte === 'Tout refuser');
  assert.ok(art && art.zPlane === 0 && art.occluded === true, 'Le contenu principal derrière l’OOPIF cookie doit être marqué recouvert');
  assert.ok(refuse && refuse.zPlane === 1 && refuse.occluded === false && refuse.occludesOthers === true);
  assert.equal(refuse.frameSessionId, 'oopif-cmp-sp');

  const graphe = construireGrapheGestalt(champ);
  const tensors = extraireTenseursGraphe(graphe);
  assert.equal(tensors.numNodes, champ.atomes.length);
  assert.ok(champ.atomes.some((a) => a.texte === 'Tout refuser' && a.zPlane === 1 && a.frameSessionId === 'oopif-cmp-sp'));
});

test('Limite #1 — Shadow DOM open + closed (et user-agent ignoré) : provenance + télémétrie fovéale', () => {
  const strings: string[] = [''];
  const d0 = makeDocBuilder(strings, 1, 0, 0);
  const body0 = d0.addNode({ parent: -1, tag: 'BODY', bid: 1, rect: [0, 0, 1280, 800], style: { bg: 'rgb(255, 255, 255)' } });

  // Open Shadow DOM host
  const openHost = d0.addNode({ parent: body0, tag: 'MY-WIDGET', bid: 10, rect: [40, 40, 300, 80] });
  const openRoot = d0.addNode({ parent: openHost, nodeType: 11, tag: '#document-fragment', bid: 11, shadowRootType: 'open' });
  d0.addNode({ parent: openRoot, tag: 'BUTTON', bid: 12, rect: [50, 50, 180, 40], txt: 'Action Open Shadow', click: true });

  // Closed Shadow DOM host
  const closedHost = d0.addNode({ parent: body0, tag: 'SECRET-WIDGET', bid: 20, rect: [40, 150, 300, 80] });
  const closedRoot = d0.addNode({ parent: closedHost, nodeType: 11, tag: '#document-fragment', bid: 21, shadowRootType: 'closed' });
  d0.addNode({ parent: closedRoot, tag: 'BUTTON', bid: 22, rect: [50, 160, 190, 40], txt: 'Action Closed Shadow', click: true });

  // User-agent shadow root (interne <input>) : ne doit PAS compter comme shadow DOM auteur
  const inp = d0.addNode({ parent: body0, tag: 'INPUT', bid: 30, rect: [40, 260, 220, 36], attrs: [['type', 'text'], ['placeholder', 'Nom']], click: true });
  const uaRoot = d0.addNode({ parent: inp, nodeType: 11, tag: '#document-fragment', bid: 31, shadowRootType: 'user-agent' });
  d0.addNode({ parent: uaRoot, tag: 'DIV', bid: 32, rect: [44, 264, 200, 28], txt: '' });

  const champ = extraireChampPhysique({ strings, documents: [d0.build('Shadow')] }, { vw: 1280, vh: 800 });
  const openBtn = champ.atomes.find((a) => a.texte === 'Action Open Shadow');
  const closedBtn = champ.atomes.find((a) => a.texte === 'Action Closed Shadow');
  const inpAtom = champ.atomes.find((a) => a.tag === 'INPUT');

  assert.equal(openBtn?.inShadowDom, 'open');
  assert.equal(closedBtn?.inShadowDom, 'closed');
  assert.equal(inpAtom?.inShadowDom, undefined);
  assert.equal(champ.framesStats?.nbAtomesShadowOpen, 1);
  assert.equal(champ.framesStats?.nbAtomesShadowClosed, 1);

  const graphe = construireGrapheGestalt(champ);
  const tensors = extraireTenseursGraphe(graphe);
  assert.equal(tensors.numNodes, champ.atomes.length);
  assert.equal(champ.framesStats?.nbAtomesShadowOpen, 1);
  assert.equal(champ.framesStats?.nbAtomesShadowClosed, 1);
});

test('Limite #1 — Régressions audit visuel réel : scrim opacity:0.5, sidebar fixe derrière scrim en Plan 0, zéro faux Plan+2 interne, overflow:auto modale', () => {
  const strings: string[] = [''];
  const d0 = makeDocBuilder(strings, 1, 0, 0);
  const body0 = d0.addNode({ parent: -1, tag: 'BODY', bid: 1, rect: [0, 0, 1280, 800], style: { bg: 'rgb(255, 255, 255)' } });

  // Rail latéral `position: fixed` peint AVANT la modale (ex. Shoelace `<aside id="sidebar">`) → doit rester Plan 0 et être OCCL !
  const aside = d0.addNode({ parent: body0, tag: 'ASIDE', bid: 10, rect: [0, 0, 260, 800], style: { pos: 'fixed', bg: 'rgb(248, 250, 252)' }, paintOrder: 5 });
  d0.addNode({ parent: aside, tag: 'A', bid: 11, rect: [24, 120, 160, 28], txt: 'Installation', attrs: [['href', '/install']], click: true, paintOrder: 6 });

  // Scrim avec `background: rgb(0,0,0); opacity: 0.5` (pattern Guardian/Sourcepoint — ownBgAlpha=1, effBgAlpha=0.5)
  d0.addNode({ parent: body0, tag: 'DIV', bid: 20, rect: [0, 0, 1280, 800], style: { pos: 'fixed', bg: 'rgb(0, 0, 0)', opacity: '0.5' }, paintOrder: 100 });

  // Modale Plan +1 au-dessus du scrim avec zone interne `overflow-y: auto` + barre boutons bordée (NE doit PAS passer en Plan +2 !)
  const dlg = d0.addNode({ parent: body0, tag: 'DIV', bid: 30, rect: [340, 180, 600, 420], attrs: [['role', 'dialog']], style: { pos: 'fixed', bg: 'rgb(255, 255, 255)', shadow: '0 10px 30px rgba(0,0,0,0.3)' }, paintOrder: 120 });
  const scrollBox = d0.addNode({ parent: dlg, tag: 'DIV', bid: 31, rect: [360, 220, 560, 240], style: { oy: 'auto' }, paintOrder: 121 });
  d0.addNode({ parent: scrollBox, tag: 'P', bid: 32, rect: [360, 230, 540, 40], txt: 'Texte visible dans la modale.', paintOrder: 122 });
  // Paragraphe défilé HORS de la zone `overflow-y: auto` (y=500 > 220+240=460) → doit être rogné !
  d0.addNode({ parent: scrollBox, tag: 'P', bid: 33, rect: [360, 500, 540, 40], txt: 'Paragraphe caché sous le scroll interne.', paintOrder: 123 });
  // Barre boutons interne avec bordure dans la MÊME modale (même fixedRootId=30)
  const footer = d0.addNode({ parent: dlg, tag: 'DIV', bid: 34, rect: [360, 510, 560, 68], style: { bt: '1px', br: '1px', bb: '1px', bl: '1px', bc: 'rgb(203, 213, 225)', bg: 'rgb(255, 255, 255)' }, paintOrder: 130 });
  d0.addNode({ parent: footer, tag: 'BUTTON', bid: 35, rect: [370, 524, 150, 40], txt: 'Tout refuser', click: true, style: { bg: 'rgb(241, 245, 249)', bt: '1px', bc: 'rgb(148, 163, 184)' }, paintOrder: 131 });
  d0.addNode({ parent: footer, tag: 'BUTTON', bid: 36, rect: [540, 524, 150, 40], txt: 'Accepter', click: true, style: { bg: 'rgb(37, 99, 235)', color: 'rgb(255, 255, 255)' }, paintOrder: 132 });

  const champ = extraireChampPhysique({ strings, documents: [d0.build('Regressions')] }, { vw: 1280, vh: 800 });
  assert.ok(champ.scrim, 'Scrim background:#000 + opacity:0.5 doit être détecté');
  assert.deepEqual(champ.plansZ, [1, 0], 'Aucun faux Plan +2 sur une modale unique');

  const navLink = champ.atomes.find((a) => a.texte === 'Installation');
  assert.ok(navLink && navLink.zPlane === 0 && navLink.occluded === true, 'Sidebar fixe peinte sous le scrim reste en Plan 0 et recouverte');

  const ghostP = champ.atomes.find((a) => a.texte.includes('caché sous le scroll'));
  assert.equal(ghostP, undefined, 'Paragraphe défilé hors overflow-y:auto de modale doit être élagué');

  const btnRef = champ.atomes.find((a) => a.texte === 'Tout refuser');
  const btnAcc = champ.atomes.find((a) => a.texte === 'Accepter');
  assert.equal(btnRef?.zPlane, 1);
  assert.equal(btnAcc?.zPlane, 1);
});

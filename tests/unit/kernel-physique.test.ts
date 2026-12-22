import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  KERNEL_COMPUTED_STYLES,
  parseRgba,
  compositeOver,
  contrastRatio,
  colorDelta,
  chromaticSignals,
  extraireChampPhysique,
  construireGrapheGestalt,
  extraireTenseursGraphe,
  NODE_FEAT_DIM,
  EDGE_FEAT_DIM,
  TypeArete,
} from '@cyclade/engine/retina';

// ── Builder de DOMSnapshot réaliste pour tester la physique pure sans Electron ──

interface FakeNodeSpec {
  tag: string;
  parent?: number;
  text?: string;
  attrs?: Record<string, string>;
  rect?: [number, number, number, number];
  styles?: Partial<Record<(typeof KERNEL_COMPUTED_STYLES)[number], string>>;
  paintOrder?: number;
  clickable?: boolean;
  checked?: boolean;
  inputValue?: string;
}

function buildFakeSnapshot(specs: FakeNodeSpec[]) {
  const strings: string[] = [''];
  const intern = (s: string): number => {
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
  const isClickableIdx: number[] = [];
  const inputCheckedIdx: number[] = [];
  const inputValIdx: number[] = [];
  const inputValStr: number[] = [];

  const lNodeIndex: number[] = [];
  const lStyles: number[][] = [];
  const lBounds: number[][] = [];
  const lText: number[] = [];
  const lPaintOrders: number[] = [];

  // Racine HTML (0) et BODY (1)
  const allSpecs: FakeNodeSpec[] = [
    { tag: 'HTML', parent: -1, rect: [0, 0, 1280, 1200], styles: { 'background-color': 'rgb(255, 255, 255)' }, paintOrder: 0 },
    { tag: 'BODY', parent: 0, rect: [0, 0, 1280, 1200], styles: { 'background-color': 'rgb(255, 255, 255)' }, paintOrder: 1 },
    ...specs.map((s) => ({ ...s, parent: s.parent === undefined ? 1 : s.parent + 2 })),
  ];

  // Créer d'abord tous les nœuds éléments
  const elemNodeIdx: number[] = [];
  for (let i = 0; i < allSpecs.length; i++) {
    const sp = allSpecs[i];
    const ni = nodeType.length;
    elemNodeIdx.push(ni);
    parentIndex.push(sp.parent === undefined || sp.parent < 0 ? -1 : elemNodeIdx[sp.parent] ?? 1);
    nodeType.push(1);
    nodeName.push(intern(sp.tag.toUpperCase()));
    nodeValue.push(0);
    backendNodeId.push(100 + i);
    const attrFlat: number[] = [];
    for (const [k, v] of Object.entries(sp.attrs ?? {})) {
      attrFlat.push(intern(k), intern(v));
    }
    attributes.push(attrFlat);
    if (sp.clickable) isClickableIdx.push(ni);
    if (sp.checked) inputCheckedIdx.push(ni);
    if (sp.inputValue !== undefined) {
      inputValIdx.push(ni);
      inputValStr.push(intern(sp.inputValue));
    }

    if (sp.rect) {
      lNodeIndex.push(ni);
      lBounds.push(sp.rect);
      lText.push(intern(sp.text ?? ''));
      lPaintOrders.push(sp.paintOrder ?? (i + 2));
      const defaults: Record<string, string> = {
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        'pointer-events': 'auto',
        position: 'static',
        cursor: 'auto',
        'font-size': '14px',
        'font-weight': '400',
        'font-style': 'normal',
        'text-decoration-line': 'none',
        color: 'rgb(20, 20, 20)',
        'background-color': 'rgba(0, 0, 0, 0)',
        'border-top-width': '0px',
        'border-right-width': '0px',
        'border-bottom-width': '0px',
        'border-left-width': '0px',
        'border-top-color': 'rgba(0, 0, 0, 0)',
        'border-radius': '0px',
        'box-shadow': 'none',
        'overflow-x': 'visible',
        'overflow-y': 'visible',
        'z-index': 'auto',
      };
      const merged = { ...defaults, ...(sp.styles ?? {}) };
      lStyles.push(KERNEL_COMPUTED_STYLES.map((k) => intern(merged[k] ?? '')));
    }

    // Nœud texte enfant direct
    if (sp.text) {
      const ti = nodeType.length;
      parentIndex.push(ni);
      nodeType.push(3);
      nodeName.push(intern('#text'));
      nodeValue.push(intern(sp.text));
      backendNodeId.push(0);
      attributes.push([]);
    }
  }

  return {
    strings,
    documents: [{
      nodes: {
        parentIndex,
        nodeType,
        nodeName,
        nodeValue,
        backendNodeId,
        attributes,
        isClickable: { index: isClickableIdx },
        inputChecked: { index: inputCheckedIdx },
        inputValue: { index: inputValIdx, value: inputValStr },
      },
      layout: {
        nodeIndex: lNodeIndex,
        styles: lStyles,
        bounds: lBounds,
        text: lText,
        paintOrders: lPaintOrders,
        stackingContexts: { index: [] },
      },
    }],
  };
}

describe('Couche 1 — Physique visuelle 2D & Gestalt', () => {
  it('garde la ponctuation, la visibilité et le décompte Unicode des libellés simples', () => {
    const snapshot = buildFakeSnapshot([
      { tag: 'BUTTON', text: ' (  Paris\u00a0:  bureau  )  ! ', rect: [20, 20, 240, 32] },
      { tag: 'BUTTON', text: 'Ré\u200bsumé  [  A   ]', rect: [20, 80, 240, 32] },
      { tag: 'SPAN', text: 'Invisible', rect: [20, 160, 240, 32], styles: { opacity: '0.03' } },
      { tag: 'BUTTON', text: 'طلب  ١٢', rect: [20, 220, 240, 32] },
    ]);
    const result = extraireChampPhysique(snapshot);
    assert.deepEqual(result.atomes.map(a => a.texte), ['(Paris: bureau)!', 'Résumé [A]', 'طلب ١٢']);
    assert.equal(result.security?.unicodeStrippedNodes, 1);
    const other = extraireChampPhysique(buildFakeSnapshot([
      { tag: 'SPAN', text: 'Visible', rect: [20, 160, 240, 32] },
    ]));
    assert.equal(other.atomes[0].texte, 'Visible');
  });

  it('conserve les égalités, les limites de bandes et la redistribution sur une longue liste', () => {
    const snapshot = buildFakeSnapshot(Array.from({ length: 312 }, (_, i): FakeNodeSpec => ({
      tag: 'BUTTON', text: 'Record ' + i, rect: [20, 200 + 25 * i, 140, 25],
    })));
    const champ = extraireChampPhysique(snapshot, { vw: 1280, vh: 800, maxAtomes: 32 });
    assert.equal(champ.docHeight, 8000);
    // At y=1000 the next band begins. The first 18 records include the
    // viewport quota, the first band and five places left to redistribute.
    const expected = [...Array.from({ length: 18 }, (_, i) => i),
      32, 33, 72, 73, 112, 113, 152, 153, 192, 193, 232, 233, 272, 273];
    assert.deepEqual(champ.atomes.map(a => a.texte), expected.map(i => 'Record ' + i));
  });

  it('isole les couleurs et les effets hérités entre cellules de même style', () => {
    const specs: FakeNodeSpec[] = [];
    for (let i = 0; i < 10; i++) {
      const top = 32 + 65 * i;
      const parent = specs.length;
      specs.push({
        tag: 'DIV', rect: [10, top, 1150, 60],
        styles: { 'background-color': i === 3 ? 'rgb(225, 214, 200)' : 'rgb(255, 255, 255)',
          opacity: i === 4 ? '0.55' : '1' },
      });
      specs.push({
        tag: 'BUTTON', parent, text: 'Inspect ' + i, rect: [18, top + 8, i === 6 ? 910 : 160, 34],
        styles: { 'background-color': i >= 5 ? 'rgb(164, 220, 237)' : 'transparent',
          color: i === 7 ? 'rgb(172, 20, 10)' : 'rgb(20, 20, 20)',
          'font-weight': i === 8 ? '700' : '400' },
      });
    }
    // Adding inert nodes activates the large-document path without
    // changing geometry, source indices or the visible controls.
    const small = extraireChampPhysique(buildFakeSnapshot(specs));
    const large = extraireChampPhysique(buildFakeSnapshot([
      ...specs, ...Array.from({ length: 520 }, () => ({ tag: 'SCRIPT' })),
    ]));
    assert.deepEqual(large.atomes, small.atomes);
    assert.deepEqual(large.boites, small.boites);
    const buttons = large.atomes.filter(a => a.tag === 'BUTTON');
    assert.equal(buttons.length, 10);
    assert.notDeepEqual(buttons[2].optique.bg, buttons[3].optique.bg);
    assert.equal(buttons[4].optique.opacity, 0.55);
    assert.equal(buttons[5].optique.isSolidFill, true);
    assert.equal(buttons[6].optique.isSolidFill, false);
    const a = buttons[0].optique, b = buttons[1].optique;
    const saved = structuredClone(b);
    a.fg[0] = a.bg[0] = a.fgRaw![0] = a.fontWeight = -1;
    assert.deepEqual(b, saved);
  });

  it('retient le plus grand fragment réel de lien malgré les boîtes vides ou les cadres répétés', () => {
    for (const own of [false, true]) {
      const snap = buildFakeSnapshot([{
        tag: 'A', text: 'Voir les commandes', attrs: { href: '/orders' },
        rect: [14, 20, 510, 56], styles: { display: 'inline' },
      }]);
      const { layout, nodes } = snap.documents[0];
      const link = 2;
      const text = nodes.nodeType.indexOf(3);
      if (own) layout.bounds[link] = [14, 20, 95, 14];
      const pushBox = (ni: number, rect: number[]) => {
        layout.nodeIndex.push(ni);
        layout.bounds.push(rect);
        layout.paintOrders.push(9);
        layout.text.push(0);
        layout.styles.push(layout.styles[link]);
      };
      if (!own) pushBox(text, [14, 20, 95, 14]);
      pushBox(own ? link : text, [0, 0, 0, 0]);
      pushBox(own ? link : text, [400, 40, 54, 14]);
      pushBox(own ? link : text, [21, 60, 130, 14]);
      pushBox(2 ** 32 - 2, [0, 0, 800, 900]);
      const { atomes } = extraireChampPhysique(snap);
      assert.deepEqual(atomes.find(a => a.tag === 'A')?.docRect, [21, 60, 130, 14]);
    }
  });
  it('conserve les contrôles répétés hors ordre et les inclusions après remplacement', () => {
    const make = (y: number, x = 25, height = 22, tag = 'BUTTON'): FakeNodeSpec =>
      ({ tag, text: 'Open', rect: [x, y, 100, height] });
    const rows = Array.from({ length: 180 }, (_, i) => make(300 + 36 * i));
    const spec = [
      make(30, 25, 22, 'SPAN'), ...rows,
      make(48, 25, 200), // within 18 px, higher priority, extends the previous match
      make(217, 25, 21), // inside the taller replacement
      make(48, 160),     // same text but different column
      make(300, 25, 24), // goes back to the first row
      make(318, 25, 23), // exactly 18 px
    ];
    const { atomes } = extraireChampPhysique(buildFakeSnapshot(spec));
    const kept = atomes.filter(a => a.texte === 'Open');
    assert.equal(kept.length, rows.length + 2);
    assert.ok(kept.some(a => a.docRect[0] === 160));
    assert.ok(kept.some(a => a.docRect[1] === 217));
    assert.ok(!kept.some(a => a.docRect[1] === 318));
  });
  it('psychophysique : couleurs, Porter-Duff, contraste WCAG et signaux chromatiques', () => {
    assert.deepEqual(parseRgba('rgb(220, 38, 38)'), [220, 38, 38, 1]);
    assert.deepEqual(parseRgba('rgba(0, 0, 0, 0.5)'), [0, 0, 0, 0.5]);
    assert.deepEqual(parseRgba('transparent'), [0, 0, 0, 0]);

    const over = compositeOver([0, 0, 0, 0.5], [255, 255, 255, 1]);
    assert.ok(Math.abs(over[0] - 127.5) < 1);
    assert.ok(Math.abs(contrastRatio([0, 0, 0, 1], [255, 255, 255, 1]) - 21) < 0.05);
    assert.ok(Math.abs(contrastRatio([255, 255, 255, 1], [255, 255, 255, 1]) - 1) < 0.01);
    assert.ok(colorDelta([0, 0, 0, 1], [255, 255, 255, 1]) > 0.95);

    const err = chromaticSignals([220, 38, 38, 1], [255, 255, 255, 1], 0, [0, 0, 0, 0], false);
    assert.ok(err.redSalience > 0.6, `redSalience attendu > 0.6, reçu ${err.redSalience}`);
    assert.ok(err.greenSalience < 0.05);

    const ok = chromaticSignals([22, 163, 74, 1], [255, 255, 255, 1], 0, [0, 0, 0, 0], false);
    assert.ok(ok.greenSalience > 0.5);
    assert.ok(ok.redSalience < 0.05);
  });

  it('compose chaque couleur CSS répétée sur son propre fond et isole les valeurs exposées', () => {
    const color = 'rgba(20, 40, 60, 0.8)';
    const snap = buildFakeSnapshot([
      { tag: 'DIV', text: 'Premier', rect: [10, 10, 180, 22], styles: { color } },
      { tag: 'DIV', text: 'Second', rect: [10, 50, 180, 22], styles: { color, 'background-color': 'rgb(210, 230, 250)' } },
      { tag: 'DIV', text: 'Invisible', rect: [10, 90, 180, 22], styles: { color, opacity: '0' } },
    ]);
    const read = () => extraireChampPhysique(snap, { vw: 1280, vh: 800 }).atomes;
    const atoms = read();
    assert.deepEqual(atoms.map(a => a.texte), ['Premier', 'Second']);
    const [first, second] = atoms.map(a => a.optique);
    assert.deepEqual(first.fgRaw, [20, 40, 60, 0.8]);
    assert.deepEqual(first.fgRaw, second.fgRaw);
    assert.notDeepEqual(first.fg, second.fg);
    first.fgRaw![0] = 255;
    assert.equal(second.fgRaw![0], 20);
    assert.equal(read()[0].optique.fgRaw![0], 20);
  });

  it('Digi-Key sans ARIA : reconnaît un groupe de filtres en <div> nus purement par physique 2D', () => {
    const snap = buildFakeSnapshot([
      // Enceinte visuelle de colonne de filtre (bordure grise)
      { tag: 'DIV', rect: [20, 100, 220, 220], styles: { 'border-top-width': '1px', 'border-top-color': 'rgb(200, 200, 200)', 'background-color': 'rgb(248, 249, 250)' } },
      // En-tête gras, zéro rôle ARIA
      { tag: 'DIV', parent: 0, text: 'Tension - nominale', rect: [32, 112, 180, 22], styles: { 'font-size': '15px', 'font-weight': '700' } },
      // Options en <div> nus sans role="checkbox" ni <input>, juste cursor:pointer
      { tag: 'DIV', parent: 0, text: '10V', rect: [32, 144, 160, 24], styles: { cursor: 'pointer' }, clickable: true },
      { tag: 'DIV', parent: 0, text: '25V', rect: [32, 174, 160, 24], styles: { cursor: 'pointer' }, clickable: true },
      { tag: 'DIV', parent: 0, text: '50V', rect: [32, 204, 160, 24], styles: { cursor: 'pointer' }, clickable: true },
      { tag: 'DIV', parent: 0, text: '100V', rect: [32, 234, 160, 24], styles: { cursor: 'pointer' }, clickable: true },
    ]);

    const champ = extraireChampPhysique(snap, { vw: 1280, vh: 800 });
    const g = construireGrapheGestalt(champ);

    const grp = g.groupes.find((x) => x.titre === 'Tension - nominale');
    assert.ok(grp, 'le groupe Gestalt « Tension - nominale » doit être détecté sans aucun ARIA');
    assert.equal(grp.genre, 'filtres');
    const textes = grp.membres.map((i) => champ.atomes[i].texte);
    assert.deepEqual(textes, ['10V', '25V', '50V', '100V']);
    assert.ok(g.aretes.some((e) => e.type === TypeArete.VISUAL_HEAD && champ.atomes[e.src].texte === 'Tension - nominale' && champ.atomes[e.dst].texte === '50V'));
  });

  it('case cachée left:-9999px + <label> visible : l’état checked est transféré au label visible', () => {
    const snap = buildFakeSnapshot([
      { tag: 'INPUT', attrs: { id: 'cb-stock', type: 'checkbox' }, rect: [-9999, 120, 14, 14], checked: true },
      { tag: 'LABEL', attrs: { for: 'cb-stock' }, text: 'En stock uniquement', rect: [40, 120, 180, 24], styles: { cursor: 'pointer' } },
    ]);
    const champ = extraireChampPhysique(snap, { vw: 1280, vh: 800 });
    assert.equal(champ.atomes.length, 1);
    assert.equal(champ.atomes[0].texte, 'En stock uniquement');
    assert.equal(champ.atomes[0].isNativeCheckRadio, true);
    assert.equal(champ.atomes[0].checked, true);
  });

  it('plans Z & occlusion 2D par paintOrder : une modale + scrim occultent le fond mais pas ses propres boutons', () => {
    const snap = buildFakeSnapshot([
      // Bouton sur la page (Plan 0, paintOrder bas)
      { tag: 'BUTTON', text: 'Rechercher', rect: [400, 300, 140, 40], paintOrder: 10, clickable: true },
      // Scrim semi-transparent (paintOrder 50)
      { tag: 'DIV', rect: [0, 0, 1280, 800], styles: { position: 'fixed', 'background-color': 'rgba(0, 0, 0, 0.55)' }, paintOrder: 50 },
      // Boîte modale (paintOrder 60)
      { tag: 'DIV', attrs: { role: 'dialog' }, rect: [340, 220, 600, 260], styles: { position: 'fixed', 'background-color': 'rgb(255, 255, 255)', 'box-shadow': '0 8px 24px rgba(0,0,0,0.3)' }, paintOrder: 60 },
      { tag: 'H2', parent: 2, text: 'Préférences de cookies', rect: [370, 245, 300, 28], styles: { position: 'fixed', 'font-size': '20px', 'font-weight': '700' }, paintOrder: 65 },
      { tag: 'BUTTON', parent: 2, text: 'Tout refuser', rect: [370, 410, 140, 40], styles: { position: 'fixed', 'background-color': 'rgb(30, 64, 175)', color: 'rgb(255,255,255)' }, paintOrder: 70, clickable: true },
    ]);

    const champ = extraireChampPhysique(snap, { vw: 1280, vh: 800 });
    assert.ok(champ.scrim !== null, 'scrim détecté');
    const bgBtn = champ.atomes.find((a) => a.texte === 'Rechercher')!;
    const modalBtn = champ.atomes.find((a) => a.texte === 'Tout refuser')!;
    assert.equal(bgBtn.zPlane, 0);
    assert.equal(bgBtn.occluded, true, 'le bouton sous la modale doit être marqué occluded');
    assert.equal(modalBtn.zPlane, 1);
    assert.equal(modalBtn.occluded, false, 'le bouton de la modale ne doit pas être occluded');
    assert.equal(modalBtn.optique.isSolidFill, true);
  });

  it('formulaire sans ARIA : lie visuellement le label au Nord et l’erreur rouge au Sud du champ', () => {
    const snap = buildFakeSnapshot([
      { tag: 'DIV', text: 'Téléphone portable', rect: [100, 100, 180, 20], styles: { 'font-weight': '600' } },
      { tag: 'INPUT', attrs: { type: 'text' }, rect: [100, 126, 260, 36], styles: { 'border-top-width': '1px', 'border-top-color': 'rgb(220, 38, 38)' } },
      { tag: 'DIV', text: 'Le téléphone doit contenir 10 chiffres', rect: [100, 168, 280, 18], styles: { color: 'rgb(220, 38, 38)', 'font-size': '12px' } },
    ]);

    const champ = extraireChampPhysique(snap, { vw: 1280, vh: 800 });
    const g = construireGrapheGestalt(champ);
    const inputAtom = champ.atomes.find((a) => a.isNativeInput)!;
    const lbl = g.liaisons.find((l) => l.cibleIdx === inputAtom.idx && l.kind === 'label');
    const err = g.liaisons.find((l) => l.cibleIdx === inputAtom.idx && l.kind === 'erreur');
    assert.ok(lbl && champ.atomes[lbl.sourceIdx].texte === 'Téléphone portable');
    assert.ok(err && champ.atomes[err.sourceIdx].texte.includes('10 chiffres'));
  });

  it('grille de cartes + XY-Cut + tenseurs 48-dim/12-dim sans NaN', () => {
    const specs: FakeNodeSpec[] = [
      // Barre haute
      { tag: 'A', text: 'Accueil', rect: [20, 16, 80, 28], attrs: { href: '/' }, clickable: true },
      { tag: 'INPUT', attrs: { type: 'search', placeholder: 'Chercher…' }, rect: [180, 14, 420, 34] },
      { tag: 'BUTTON', text: 'Rechercher', rect: [610, 14, 110, 34], styles: { 'background-color': 'rgb(37,99,235)', color: 'rgb(255,255,255)' }, clickable: true },
      // Rail gauche (x: 20..220)
      { tag: 'DIV', text: 'Prix', rect: [20, 120, 180, 22], styles: { 'font-weight': '700' } },
      { tag: 'LABEL', text: 'Moins de 100 €', rect: [20, 150, 180, 22], clickable: true },
      { tag: 'LABEL', text: '100 € à 200 €', rect: [20, 180, 180, 22], clickable: true },
    ];
    // 4 cartes visuelles en grille 2×2 dans la scène centrale (x >= 300)
    const items = [
      { title: 'Hôtel Bellecour', price: '118 €', old: '149 €', x: 300, y: 120 },
      { title: 'Hôtel Confluence', price: '132 €', old: '165 €', x: 620, y: 120 },
      { title: 'Appart Croix-Rousse', price: '95 €', old: '', x: 300, y: 340 },
      { title: 'Hôtel Part-Dieu', price: '142 €', old: '170 €', x: 620, y: 340 },
    ];
    for (const it of items) {
      const boxIdx = specs.length;
      specs.push({ tag: 'DIV', rect: [it.x, it.y, 280, 190], styles: { 'border-top-width': '1px', 'border-top-color': 'rgb(220,220,220)', 'background-color': 'rgb(255,255,255)' } });
      specs.push({ tag: 'A', parent: boxIdx, text: it.title, attrs: { href: `/h/${it.title}` }, rect: [it.x + 12, it.y + 14, 240, 24], styles: { 'font-size': '17px', 'font-weight': '700' }, clickable: true });
      if (it.old) specs.push({ tag: 'SPAN', parent: boxIdx, text: it.old, rect: [it.x + 12, it.y + 52, 70, 18], styles: { 'text-decoration-line': 'line-through', color: 'rgb(130,130,130)' } });
      specs.push({ tag: 'SPAN', parent: boxIdx, text: it.price, rect: [it.x + 90, it.y + 48, 80, 24], styles: { 'font-size': '18px', 'font-weight': '700' } });
      specs.push({ tag: 'BUTTON', parent: boxIdx, text: 'Voir', rect: [it.x + 12, it.y + 135, 100, 34], styles: { 'background-color': 'rgb(22,163,74)', color: 'rgb(255,255,255)' }, clickable: true });
    }

    const champ = extraireChampPhysique(buildFakeSnapshot(specs), { vw: 1280, vh: 800 });
    const g = construireGrapheGestalt(champ);

    assert.equal(g.cartes.length, 4, 'les 4 cartes visuelles doivent être détectées en ordre de lecture');
    assert.equal(champ.atomes[g.cartes[0].titreIdx].texte, 'Hôtel Bellecour');
    assert.equal(champ.atomes[g.cartes[0].prixIdx].texte, '118 €');
    assert.equal(champ.atomes[g.cartes[0].ancienPrixIdx].texte, '149 €');
    assert.equal(champ.atomes[g.cartes[2].titreIdx].texte, 'Appart Croix-Rousse');
    assert.equal(g.cartes[2].ancienPrixIdx, -1);

    // XY-Cut doit isoler TOP_BAR, LEFT_RAIL et MAIN_STAGE
    const roles = new Set(g.regions.map((r) => r.role));
    assert.ok(roles.has('TOP_BAR'), `TOP_BAR attendu dans ${[...roles]}`);
    assert.ok(roles.has('LEFT_RAIL') || roles.has('MAIN_STAGE'));

    // Tenseurs propres
    const t = extraireTenseursGraphe(g);
    assert.equal(t.nodeFeatures.length, t.numNodes * NODE_FEAT_DIM);
    assert.equal(t.edgeFeatures.length, t.numEdges * EDGE_FEAT_DIM);
    for (let i = 0; i < t.nodeFeatures.length; i++) assert.ok(Number.isFinite(t.nodeFeatures[i]), `NaN à node[${i}]`);
    for (let i = 0; i < t.edgeFeatures.length; i++) assert.ok(Number.isFinite(t.edgeFeatures[i]), `NaN à edge[${i}]`);
  });

  it('Loi Gestalt de Région Commune : un H1 hors boîte ne vole jamais les options d’une boîte de filtres fermée', () => {
    const snap = buildFakeSnapshot([
      { tag: 'H1', text: 'Catalogue Composants', rect: [14, 20, 900, 36], styles: { 'font-size': '26px', 'font-weight': '700' } },
      { tag: 'DIV', rect: [20, 80, 180, 140], styles: { 'border-top-width': '1px', 'border-top-color': 'rgb(200,200,200)', 'background-color': 'rgb(248,250,252)' } },
      { tag: 'DIV', parent: 1, text: 'Tension nominale', rect: [30, 90, 150, 20], styles: { 'font-size': '15px', 'font-weight': '700' } },
      { tag: 'DIV', parent: 1, text: '25V', rect: [30, 118, 150, 24], styles: { 'font-size': '16px', cursor: 'pointer' }, clickable: true },
      { tag: 'DIV', parent: 1, text: '50V', rect: [30, 146, 150, 24], styles: { 'font-size': '16px', cursor: 'pointer' }, clickable: true },
      { tag: 'DIV', parent: 1, text: '100V', rect: [30, 174, 150, 24], styles: { 'font-size': '16px', cursor: 'pointer' }, clickable: true },
    ]);
    const g = construireGrapheGestalt(extraireChampPhysique(snap, { vw: 1280, vh: 800 }));
    const grp = g.groupes.find((x) => x.titre === 'Tension nominale');
    assert.ok(grp, 'Tension nominale doit gouverner ses 3 options sans se faire voler par H1 ni par 25V');
    assert.equal(grp.membres.length, 3);
  });

  it('grille sans bordure ni fond distinct (style books.toscrape) : détecte les cartes par treillis 2D de prix', () => {
    const specs: FakeNodeSpec[] = [];
    const books = [
      { title: 'A Light in the Attic', price: '£51.77', x: 260, y: 120 },
      { title: 'Tipping the Velvet', price: '£53.74', x: 500, y: 120 },
      { title: 'Soumission', price: '£50.10', x: 260, y: 380 },
      { title: 'Sharp Objects', price: '£47.82', x: 500, y: 380 },
    ];
    for (const b of books) {
      specs.push({ tag: 'A', text: b.title, attrs: { href: `/book/${b.title}` }, rect: [b.x, b.y, 180, 22], styles: { 'font-size': '15px', 'font-weight': '600' }, clickable: true });
      specs.push({ tag: 'P', text: b.price, rect: [b.x, b.y + 34, 70, 20], styles: { color: 'rgb(22,163,74)', 'font-weight': '600' } });
      specs.push({ tag: 'BUTTON', text: 'Add to basket', rect: [b.x, b.y + 66, 130, 32], styles: { 'background-color': 'rgb(37,99,235)', color: 'rgb(255,255,255)' }, clickable: true });
    }
    const champ = extraireChampPhysique(buildFakeSnapshot(specs), { vw: 1280, vh: 800 });
    const g = construireGrapheGestalt(champ);
    assert.equal(g.cartes.length, 4, 'doit détecter les 4 livres sans aucune bordure ni boîte CSS');
    assert.deepEqual(
      g.cartes.map((c) => [champ.atomes[c.titreIdx].texte, champ.atomes[c.prixIdx].texte]),
      [
        ['A Light in the Attic', '£51.77'],
        ['Tipping the Velvet', '£53.74'],
        ['Soumission', '£50.10'],
        ['Sharp Objects', '£47.82'],
      ],
    );
  });

  it('Treillis éditorial de Voronoï 2D (sans bordure ni prix) : extrait des fiches répétées mais rejette un sommaire nu', () => {
    const specs: FakeNodeSpec[] = [];
    const firms = [
      { title: 'BOULANGERIE DE LA FONTAINE', meta: 'SIREN 412 345 678 · Toulouse · En activité', y: 120 },
      { title: 'FM BOULANGERIE ARTISANALE', meta: 'SIREN 519 882 104 · Blagnac · En activité', y: 220 },
      { title: 'BOULANGERIE SAINT-CYPRIEN', meta: 'SIREN 798 110 223 · Toulouse · En activité', y: 320 },
      { title: 'MAISON DUPONT PAIN CHAUD', meta: 'SIREN 842 901 334 · Colomiers · En activité', y: 420 },
      { title: 'ATELIER FARINE & LEVAIN', meta: 'SIREN 901 554 712 · Muret · En activité', y: 520 },
    ];
    for (const f of firms) {
      specs.push({ tag: 'A', text: f.title, attrs: { href: `/entreprise/${f.title}` }, rect: [180, f.y, 440, 22], styles: { 'font-size': '17px', 'font-weight': '600' }, clickable: true });
      specs.push({ tag: 'DIV', text: f.meta, rect: [180, f.y + 28, 480, 18], styles: { 'font-size': '13px', color: 'rgb(100,116,139)' } });
    }
    const champ = extraireChampPhysique(buildFakeSnapshot(specs), { vw: 1280, vh: 800 });
    const g = construireGrapheGestalt(champ);
    assert.equal(g.cartes.length, 5, 'doit détecter les 5 entreprises sans aucune bordure ni prix');
    assert.equal(champ.atomes[g.cartes[0].titreIdx].texte, 'BOULANGERIE DE LA FONTAINE');
    assert.equal(champ.atomes[g.cartes[4].titreIdx].texte, 'ATELIER FARINE & LEVAIN');
  });

  it('Loi d’entropie inter-cartes : un lien CTA répété identique (« Lire la décision complète ») n’est JAMAIS choisi comme titre', () => {
    const specs: FakeNodeSpec[] = [];
    const rulings = [
      '4 mars 2026 - Cour de cassation - Pourvoi 24-22.583',
      '21 octobre 2026 - Cour de cassation - Pourvoi 25-13.708',
      '14 janvier 2026 - Cour de cassation - Pourvoi 23-22.733',
      '21 janvier 2026 - Cour de cassation - Pourvoi 24-10.512',
    ];
    for (let i = 0; i < rulings.length; i++) {
      const y = 120 + i * 160;
      const box = specs.length;
      specs.push({ tag: 'DIV', rect: [140, y, 760, 140], styles: { 'border-top-width': '1px', 'border-top-color': 'rgb(203,213,225)', 'background-color': 'rgb(255,255,255)' } });
      specs.push({ tag: 'DIV', parent: box, text: rulings[i], rect: [156, y + 14, 620, 22], styles: { 'font-size': '15px', 'font-weight': '600' } });
      specs.push({ tag: 'A', parent: box, text: 'Lire la décision complète', attrs: { href: `/decision/${i}` }, rect: [156, y + 96, 220, 22], styles: { 'font-size': '16px', 'font-weight': '700' }, clickable: true });
    }
    const champ = extraireChampPhysique(buildFakeSnapshot(specs), { vw: 1280, vh: 900 });
    const g = construireGrapheGestalt(champ);
    assert.equal(g.cartes.length, 4);
    assert.equal(champ.atomes[g.cartes[0].titreIdx].texte, rulings[0]);
    assert.equal(champ.atomes[g.cartes[0].actionIdx].texte, 'Lire la décision complète');
  });
});

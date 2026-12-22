import { after, before, describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser, evaluateEffectiveCommitGuard, type CycladeWorld } from '@cyclade/engine';

describe('button and dialog reviews', () => {
  const events: string[] = [];
  const screens = new Map<string, string>();
  let browser: CycladeBrowser, origin: string;
  const server = createServer((req, res) => {
    if (req.method === 'POST') {
      events.push(req.url!);
      return res.writeHead(204).end();
    }
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><style>
    body{font:17px Arial;margin:60px}button,input{font:18px Arial;padding:9px;margin:6px}
    </style><script>function record(x){window.receipt=fetch('/'+x,{method:'POST'}).then(r=>r.status)}</script>
    <body>${screens.get(req.url!) ?? ''}</body>`);
  });
  const denied = { code: 'COMMIT_GATE_BLOCKED' };
  const changed = { code: 'SUBMISSION_CHANGED' };
  const title = '<h2>Delete project?</h2>';
  const ok = '<button id="ok" onclick="record(1)">OK</button>';
  const reason = 'COMMIT_GATE(DIALOG_ACTION)';
  const dialog = (contents: string) => '<div role="dialog">' + contents + '</div>';
  type Page = Awaited<ReturnType<CycladeBrowser['newPage']>>;
  async function mount(p: Page, html: string) {
    const path = '/screen/' + screens.size;
    screens.set(path, html);
    return p.goto(origin + path);
  }
  function button(world: CycladeWorld, id: string) {
    const n = world.nodes.find((n) => n.interactive && n.atom.domId === id);
    assert.ok(n, id);
    return { guard: evaluateEffectiveCommitGuard(world, n), target: '@' + n.idx };
  }
  before(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    origin = 'http://127.0.0.1:' + address.port;
    browser = await CycladeBrowser.launch({ allowLocalhost: true });
  });
  after(async () => {
    await browser?.close();
    server.close();
  });
  describe('short commands', { timeout: 45000 }, () => {
    it('adds review for short commands and submits only the explicitly confirmed action', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      const { world, view1d } = await mount(p, '<button id="group" onclick="record(8)">Gruppe löschen</button>');
      const group = button(world, 'group');
      assert.equal(group.guard.requiresConfirmation, true);
      assert.match(view1d.text, /⚡COMMIT/);
      await assert.rejects(p.click(group.target), denied);
      await assert.rejects(p.click(group.target, { confirmCommit: true, forbidCommit: true }), denied);
      assert.equal(events.length, i);
      await p.click(group.target, { confirmCommit: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(events.slice(i), ['/8']);
    });
    it('binds Enter to the right external submitter even in a search field', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      const { view1d } = await mount(p, `<form id="a" onsubmit="event.preventDefault();record(2)">
        <label>Filter <input type="search"></label></form>
        <form onsubmit="event.preventDefault();record(3)"><label>Find <input type="search"></label>
        <button>Search</button></form><button form="a">Gruppe löschen</button>`);
      assert.equal(view1d.text.match(/Enter:⚡COMMIT/g)?.length, 1);
      await assert.rejects(p.type('Filter', '42', { submit: true }), denied);
      assert.equal(events.length, i);
      await p.type('Find', '42', { submit: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      await p.type('Filter', '42', { submit: true, confirmCommit: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(events.slice(i), ['/3', '/2']);
    });
    it('stops both a newly sensitive command and a changed approval on hover', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      for (const caption of ['Overview', 'Gruppe löschen']) {
        await mount(p, `<button onmouseenter="this.textContent='Konto löschen'"
          onclick="record(4)">` + caption + '</button>');
        await assert.rejects(p.click(caption, { confirmCommit: true }), changed);
      }
      assert.equal(events.length, i);
    });
    it('reviews a create command in a confirmation dialog and allows a dismissal', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      const { world } = await mount(p, dialog('<h2>Create group?</h2>' + ok +
        '<button onclick="record(0)">Back</button>'));
      assert.equal(button(world, 'ok').guard.reason, reason);
      await assert.rejects(p.click('OK'), denied);
      await p.click('Back');
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(events.slice(i), ['/0']);
    });
  });

  describe('affirmative actions inside visible dialogs', { timeout: 45000 }, () => {
    it('distinguishes an affirmative response from dismissal and consumes one approval', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      const { world, view1d } = await mount(
        p,
        dialog(title + '<button id="back" onclick="record(0)">Back</button>' + ok),
      );
      assert.equal(button(world, 'ok').guard.reason, reason);
      assert.notEqual(button(world, 'back').guard.reason, reason);
      assert.equal(view1d.text.match(/⚡COMMIT:DIALOG/g)?.length, 1);
      await assert.rejects(p.click('OK'), denied);
      await assert.rejects(p.click('OK', { confirmCommit: true, forbidCommit: true }), denied);
      assert.equal(events.length, i);
      await p.click('OK', { confirmCommit: true, strict: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      await assert.rejects(p.click('OK'), denied);
      await p.click('Back');
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(events.slice(i), ['/1', '/0']);
    });
    it('binds a translated question to the affirmative submitter for clicks and keyboard actions', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      for (const [heading, yes] of [
        ['Archiver tous les dossiers ?', 'Oui'],
        ['Удалить документ?', 'Да'],
        ['Hesabı sil', 'Evet'],
        ['Enviar pedidos', 'Sim'],
        ['계정 삭제', '확인'],
        ['删除文件', '确定'],
        ['ファイルを削除しますか？', 'はい'],
      ] as const) {
        const { world, view1d } = await mount(
          p,
          dialog(
            '<h2>' + heading + '</h2><form onsubmit="event.preventDefault();record(6)">' +
              '<label>Filter <input type="search"></label><button id="yes">' + yes + '</button></form>',
          ),
        );
        const target = button(world, 'yes');
        assert.equal(target.guard.reason, reason, heading);
        assert.match(view1d.text, /Enter:⚡COMMIT:DIALOG/);
        await assert.rejects(p.click(target.target), denied, heading);
        await assert.rejects(p.type('Filter', '42', { submit: true }), denied, heading);
        await p.evaluate('document.getElementById("yes").focus()');
        await assert.rejects(p.press('Enter'), denied, heading);
      }
      assert.equal(events.length, i);
    });
  });

  describe('host policy and heading scope', { timeout: 45000 }, () => {
    it('scopes a host review to the heading, origin and response, including implicit Enter', async (t) => {
      const labels = ['Terminé'];
      const options = [
        { origin, dialogHeading: 'Période figée ? ', labels },
        { origin, dialogHeading: 'Consultation', labels: ['Après'] },
        { origin, labels: ['Hors cadre'] },
        { origin: 'https://other.example', dialogHeading: 'Consultation', labels },
        { origin, dialogHeading: 'PRIVATE-HOST-CONFIG', labels: ['PRIVATE-ONLY'] },
      ];
      const local = await CycladeBrowser.launch({ allowLocalhost: true, reviewActions: options });
      t.after(() => local.close());
      labels.length = 0;
      const p = await local.newPage();
      const i = events.length;
      const target = '<h2>Période figée?</h2><button id="submit" form="form">Terminé</button>';
      const html = '<form id="form" onsubmit="event.preventDefault();record(8)">' +
        '<label>Filter <input type="search"></label></form>' +
        dialog(target + '<button id="secondary">Après</button>') +
        dialog('<h2>Consultation</h2><button id="preview">Terminé</button>') +
        '<button id="global">Hors cadre</button><button id="plain">Terminé</button>';
      const { world, view1d } = await mount(p, html);
      assert.doesNotMatch(view1d.text, /PRIVATE-/);
      assert.match(view1d.text, /Enter:⚡COMMIT:DIALOG/);
      assert.equal(button(world, 'submit').guard.reason, reason);
      assert.equal(button(world, 'global').guard.reason, 'COMMIT_GATE(HOST_ACTION)');
      for (const id of ['secondary', 'preview', 'plain']) {
        assert.notEqual(button(world, id).guard.reason, reason);
        assert.notEqual(button(world, id).guard.reason, 'COMMIT_GATE(HOST_ACTION)');
      }
      await assert.rejects(p.click(button(world, 'submit').target), denied);
      await assert.rejects(p.type('Filter', '77', { submit: true }), denied);
      await p.evaluate('document.getElementById("submit").focus()');
      await assert.rejects(p.press('Space'), denied);
      assert.equal(events.length, i);
      await p.press('Enter', { confirmCommit: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(events.slice(i), ['/8']);
    });
    it('requires painted strokes for compact titles and preserves an existing command beside a short caption', async (t) => {
      const local = await CycladeBrowser.launch({
        allowLocalhost: true,
        reviewActions: [{ origin, dialogHeading: '傳訊息', labels: ['OK'] }],
      });
      t.after(() => local.close());
      const p = await local.newPage();
      const i = events.length;
      const compact = '<h2>傳訊息</h2>';
      for (const header of [compact, title + '<h3>FAQ</h3>', '<h3>FAQ</h3>' + title]) {
        const { world } = await mount(p, dialog(header + ok));
        assert.equal(button(world, 'ok').guard.reason, reason);
        await assert.rejects(p.click('OK'), denied);
      }
      for (const header of [
        '<h2 style="opacity:0">傳訊息</h2>',
        '<h2 style="color:transparent">傳訊息</h2>',
        '<h2 aria-label="傳訊息"></h2>',
        compact + '<h3>ABC</h3>',
      ]) {
        const { world } = await mount(p, dialog(header + ok));
        assert.notEqual(button(world, 'ok').guard.reason, reason);
      }
      assert.equal(events.length, i);
    });
    it('checks a changed heading or button against host scope after hover', async (t) => {
      const local = await CycladeBrowser.launch({
        allowLocalhost: true,
        reviewActions: [{ origin, dialogHeading: 'Batch 17', labels: ['Run'] }],
      });
      t.after(() => local.close());
      const p = await local.newPage();
      const i = events.length;
      for (const [heading, text, script] of [
        ['Preview', 'Run', "document.querySelector('h2').textContent='Batch 17'"],
        ['Batch 17', 'Preview', "this.textContent='Run'"],
        ['Batch 17', 'Run', "document.querySelector('h2').textContent='Batch 18'"],
      ]) {
        await mount(p, dialog('<h2>' + heading + '</h2><button onclick="record(9)" onmouseenter="' + script + '">' + text + '</button>'));
        await assert.rejects(p.click(text!, { confirmCommit: true }), changed);
      }
      assert.equal(events.length, i);
    });
    it('keeps duplicate buttons independent across sibling and nested windows', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      const { world } = await mount(
        p,
        dialog(title + dialog('<button id="inner">OK</button>') + ok) +
          dialog('<h2>Choose color</h2><button id="other" onclick="record(3)">OK</button>'),
      );
      assert.equal(button(world, 'ok').guard.reason, reason);
      for (const id of ['other', 'inner']) assert.notEqual(button(world, id).guard.reason, reason);
      await assert.rejects(p.click(button(world, 'ok').target), denied);
      await p.click(button(world, 'other').target);
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(events.slice(i), ['/3']);
    });
    it('does not use page prose, hidden or ambiguous headings or an accessible name alone', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      for (const fragment of [
        '<p>Delete project?</p>',
        '<h2 style="opacity:0">Delete project?</h2>',
        '<h2 aria-label="Delete project?"></h2>',
        title + '<h2>Preview</h2>',
      ]) {
        const { world } = await mount(p, title + dialog(fragment + ok));
        assert.notEqual(button(world, 'ok').guard.reason, reason, fragment);
      }
    });
  });

  describe('commands repeated by a dialog question', { timeout: 45000 }, () => {
    const approve = '<button id="apply" onclick="record(7)">Dispatch</button>';
    const question = '<p id="question">Dispatch the shipment to York?</p>';
    const heading = '<h2>Confirm</h2>';
    it('returns a settled animated question and keeps the opening click as its history', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      await mount(p, '<button id="openDialog">Options</button><dialog style="padding:30px">' +
        heading + question + '<button>Back</button>' + approve + '</dialog>' +
        '<script>openDialog.onclick=()=>{' +
        'const box=document.querySelector("dialog");box.showModal();' +
        'window.motion=box.animate([{opacity:0,transform:"translateY(-42px)"},' +
        '{opacity:1,transform:"translateY(0px)"}],{duration:480,fill:"forwards"});' +
        '}</script>');
      const opened = await p.click('Options', { confirmCommit: true });
      assert.equal(await p.evaluate('window.motion.playState'), 'finished');
      assert.equal(opened.world.temporalMode, true);
      assert.equal(button(opened.world, 'apply').guard.reason, reason);
      assert.match(opened.view1d.text, /⚡COMMIT:DIALOG/);
      await assert.rejects(p.click(button(opened.world, 'apply').target), denied);
      await p.click(button(opened.world, 'apply').target, { confirmCommit: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(events.slice(i), ['/7']);
      assert.equal((await p.observe()).world.temporalMode, false);
    });
    it('keeps listening when the backdrop finishes before the controls are mounted', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      const overlay = dialog(heading + question + '<button>Back</button>' + approve);
      await mount(p, '<button id="options">Options</button><main></main><script>' +
        'const shadow=document.querySelector("main").attachShadow({mode:"open"});' +
        'const css="<style>[role=dialog]{position:fixed;inset:30% 20%;padding:18px;background:white;z-index:5}' +
        'button{font-size:18px;margin:12px;padding:12px}</style>";' +
        'options.onclick=()=>{' +
        'const bg=document.createElement("div");bg.style="position:fixed;inset:0;background:#1118";' +
        'document.body.append(bg);window.done=false;' +
        'bg.animate([{opacity:0},{opacity:1}],{duration:280}).finished.then(()=>{' +
        'shadow.innerHTML=css+' + JSON.stringify(overlay) + ';' +
        'shadow.querySelector("[role=dialog]").animate([{opacity:0},{opacity:1}],{duration:230})' +
        '.finished.then(()=>window.done=true);});};</script>');
      const opened = await p.click('Options', { confirmCommit: true });
      assert.equal(await p.evaluate('window.done'), true);
      assert.equal(opened.world.temporalMode, true);
      assert.equal(button(opened.world, 'apply').guard.reason, reason);
      const handle = button(opened.world, 'apply').target;
      await assert.rejects(p.click(handle), denied);
      await p.click(handle, { confirmCommit: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(events.slice(i), ['/7']);
    });
    it('reviews the matching command without requiring approval for Back', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      const { world, view1d } = await mount(p, dialog(heading + question +
        '<button id="return" onclick="record(6)">Back</button>' + approve));
      assert.equal(button(world, 'apply').guard.reason, reason);
      assert.notEqual(button(world, 'return').guard.reason, reason);
      assert.match(view1d.text, /⚡COMMIT:DIALOG/);
      await assert.rejects(p.click('Dispatch'), denied);
      await p.click('Back');
      assert.equal(await p.evaluate('window.receipt'), 204);
      await p.click('Dispatch', { confirmCommit: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(events.slice(i), ['/6', '/7']);
    });
    it('uses the visible question of the same dialog in a shadow root for implicit Enter', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      const html = '<dialog open><h2>Vérification</h2><p>Expédier le colis 42 ?</p>' +
        '<form onsubmit="event.preventDefault();record(8)"><label>Filtre <input type="search"></label>' +
        '<button>Expédier</button></form></dialog>';
      const { view1d } = await mount(p, '<main></main><script>document.querySelector("main").attachShadow({mode:"open"}).innerHTML=' +
        JSON.stringify(html) + '</script>');
      assert.match(view1d.text, /Enter:⚡COMMIT:DIALOG/);
      await assert.rejects(p.type('Filtre', '42', { submit: true }), denied);
      assert.equal(events.length, i);
      await p.type('Filtre', '42', { submit: true, confirmCommit: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(events.slice(i), ['/8']);
    });
    it('ignores related words, other dialogs, hidden prompts, previews and ambiguous heading scopes', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      for (const html of [
        dialog(heading + '<p>Dispatcher details?</p>' + approve),
        dialog(heading + '<p>Dispatch-list settings?</p>' + approve),
        dialog(heading + '<p>How to Dispatch a shipment?</p>' + approve),
        dialog(heading + '<p style="opacity:0">Dispatch the shipment?</p>' + approve),
        dialog(heading + '<p aria-label="Dispatch the shipment?"></p>' + approve),
        dialog(heading + '<p contenteditable>Dispatch the shipment?</p>' + approve),
        dialog(heading + question) + dialog(heading + approve),
        dialog(heading + question + dialog(heading + approve)),
        dialog('<h2>Preview</h2>' + question + approve),
        dialog(heading + '<h2>Version</h2>' + question + approve),
      ]) {
        const { world } = await mount(p, html);
        assert.notEqual(button(world, 'apply').guard.reason, reason, html);
      }
    });
    it('pins the question and command through hover, even when authority was granted', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      for (const change of [
        "question.textContent='Dispatch another shipment?'",
        "question.replaceWith(question.cloneNode(true))",
        "question.remove()",
        "this.textContent='Forward'",
      ]) {
        await mount(p, dialog(heading + question + approve.replace('<button', '<button onmouseenter="' + change + '"')));
        await assert.rejects(p.click('Dispatch', { confirmCommit: true }), changed);
      }
      assert.equal(events.length, i);
    });
    it('lets a moving shadow dialog settle before a single approved press', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      const html = dialog(heading + question + '<slot></slot>');
      const { world } = await mount(p, '<main>' + approve + '</main><script>' +
        'const shadow=document.querySelector("main").attachShadow({mode:"open"});shadow.innerHTML=' +
        JSON.stringify(html) + ';window.presses=[];window.begin=()=>{' +
        'const motion=shadow.firstChild.animate([{transform:"translateX(0px)"},{transform:"translateX(72px)"}],' +
        '{duration:380, fill:"forwards"});' +
        'document.querySelector("button").onpointerdown=e=>presses.push([e.isTrusted,motion.playState]);};</script>');
      assert.equal(button(world, 'apply').guard.reason, reason);
      await p.evaluate('window.begin()');
      await p.click('Dispatch', { confirmCommit: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(await p.evaluate('window.presses'), [[true, 'finished']]);
      assert.deepEqual(events.slice(i), ['/7']);
    });
  });

  const opener = (text: string) =>
    '<button id="open" onclick="document.querySelector(\'dialog\').showModal()">' + text + '</button>';
  const confirmation =
    '<dialog><h2>Review</h2><button id="yes" onclick="record(42)">Continue</button>' +
    '<button id="no" onclick="this.closest(\'dialog\').close()">Back</button></dialog>';

  describe('localized confirmation buttons', { timeout: 45000 }, () => {
    it('preserves a write review across localized forward labels without marking the return as affirmative', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const start = events.length;
      for (const [command, proceed, back] of [
        ['Cancel this delivery', 'Advance', 'Return'],
        ['Annuler cette expédition', 'Passer à la suite', 'Revenir'],
        ['Buchung stornieren', 'Fortfahren', 'Zurückgehen'],
        ['Annulla la prenotazione', 'Procedi', 'Torna'],
        ['Rescindir o contrato', 'Avançar', 'Regressar'],
        ['Reembolsar el pago', 'Avanzar', 'Regresar'],
        ['Boeking annuleren', 'Ga verder', 'Ga terug'],
        ['Anuluj rezerwację', 'Przejdź dalej', 'Wróć'],
      ]) {
        await mount(p, opener(command) + confirmation.replace('Continue', proceed).replace('Back', back));
        const opened = await p.click(command, { strict: true, confirmCommit: true });
        assert.equal(button(opened.world, 'yes').guard.reason, reason, command);
        assert.notEqual(button(opened.world, 'no').guard.reason, reason, back);
        await assert.rejects(p.click(proceed, { strict: true }), denied);
      }
      assert.equal(events.length, start);
    });

    it('ignores a bare dismissal, mixed languages, qualifiers after the object and unrelated forward labels', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      for (const [command, proceed] of [
        ['Cancel', 'Advance'],
        ['Annulla', 'Procedi'],
        ['Annulla booking', 'Procedi'],
        ['Buchung stornieren Anleitung', 'Fortfahren'],
        ['Preview shipment', 'Advance'],
        ['Cancel shipment', 'Advance settings'],
        ['Cancel shipment', 'Return'],
      ]) {
        await mount(p, opener(command) + confirmation.replace('Continue', proceed));
        const opened = await p.click(command, { strict: true, confirmCommit: true });
        assert.notEqual(button(opened.world, 'yes').guard.reason, reason, command);
      }
    });
  });

  describe('confirmations after a command', { timeout: 45000 }, () => {
    it('requires a separate decision for an ambiguous follow-up across reads and keyboard activation', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      await mount(p, opener('Send invitation') + confirmation);
      const opened = await p.click('Send invitation', { confirmCommit: true });
      assert.equal(button(opened.world, 'yes').guard.reason, reason);
      assert.match(opened.view1d.text, /⚡COMMIT:DIALOG/);
      assert.notEqual(button(opened.world, 'no').guard.reason, reason);
      const reread = await p.observe({ incremental: false });
      assert.equal(button(reread.world, 'yes').guard.reason, reason);
      await assert.rejects(p.click('Continue', { strict: true }), denied);
      await p.evaluate("document.getElementById('yes').focus()");
      await assert.rejects(p.press('Enter'), denied);
      await assert.rejects(p.press('Space'), denied);
      assert.equal(events.length, i);
      await p.click('Continue', { confirmCommit: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(events.slice(i), ['/42']);
    });

    it('distinguishes choices leading to the same dialog, including after dismissal and reload', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      await mount(p, opener('Archive project') + opener('Preview project').replace('id="open"', 'id="read"') +
        confirmation);
      const first = await p.click('Archive project', { confirmCommit: true });
      assert.equal(button(first.world, 'yes').guard.reason, reason);
      await p.click('Back', { confirmCommit: true });
      const second = await p.click('Preview project', { confirmCommit: true });
      assert.notEqual(button(second.world, 'yes').guard.reason, reason);
      await p.click('Back', { confirmCommit: true });
      await p.click('Archive project', { confirmCommit: true });
      await p.reload();
      await p.evaluate("document.querySelector('dialog').showModal()");
      assert.notEqual(button((await p.observe()).world, 'yes').guard.reason, reason);
    });

    it('does not attach the request to an already visible sibling, help or a preview', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      await mount(p, dialog('<h2>Earlier</h2><button id="old">Continue</button>') +
        '<button onclick="document.getElementById(\'new\').hidden=false">Send email</button>' +
        '<section id="new" role="dialog" hidden><h2>Review</h2><button id="yes">Next step</button>' +
        '<button id="help">Help</button><button id="preview">Preview</button></section>');
      const { world } = await p.click('Send email', { confirmCommit: true });
      assert.equal(button(world, 'yes').guard.reason, reason);
      for (const id of ['old', 'help', 'preview']) assert.notEqual(button(world, id).guard.reason, reason);
    });

    it('follows a keyboard-opened dialog in a shadow tree and guards implicit submit', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      await mount(p, '<div id="root"></div><script>const s=document.getElementById("root").attachShadow({mode:"open"});' +
        's.innerHTML=\'<button id="open">Delete project</button><dialog><h2>Review</h2>' +
        '<form><input id="field"><button id="yes">OK</button></form></dialog>\';' +
        's.querySelector("button").onclick=()=>s.querySelector("dialog").showModal();' +
        's.querySelector("button").focus()</script>');
      const opened = await p.press('Enter', { confirmCommit: true });
      assert.equal(button(opened.world, 'yes').guard.reason, reason);
      assert.match(opened.view1d.text, /Enter:⚡COMMIT:DIALOG/);
      await assert.rejects(p.press('Enter'), denied);
    });

    it('blocks an approved response if its visible review heading changes on hover', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      await mount(p, opener('Send message') + confirmation.replace('id="yes"',
        'id="yes" onmouseenter="this.previousElementSibling.innerText=\'Different request\'"'));
      await p.click('Send message', { confirmCommit: true });
      await assert.rejects(p.click('Continue', { confirmCommit: true }), changed);
      assert.equal(events.length, i);
    });

    it('can confirm a titleless response and never passes the decision across tabs', async (t) => {
      const p = await browser.newPage(), other = await browser.newPage();
      t.after(() => Promise.all([p.close(), other.close()]).then(() => {}));
      const html = opener('Publish newsletter') + confirmation.replace('<h2>Review</h2>', '');
      const i = events.length;
      const start = await mount(p, html);
      await other.goto(start.world.url);
      const opened = await p.click('Publish newsletter', { confirmCommit: true });
      assert.equal(button(opened.world, 'yes').guard.reason, reason);
      await other.evaluate("document.querySelector('dialog').showModal()");
      assert.notEqual(button((await other.observe()).world, 'yes').guard.reason, reason);
      await assert.rejects(p.click('Continue'), denied);
      await p.click('Continue', { confirmCommit: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(events.slice(i), ['/42']);
    });

    it('does not infer an opener from hidden markup or choose between two new dialogs', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      await mount(p, opener('<span hidden>Send message</span>View summary') + confirmation);
      const safe = await p.click('View summary', { confirmCommit: true });
      assert.notEqual(button(safe.world, 'yes').guard.reason, reason);
      await mount(p,
        '<button onclick="this.nextElementSibling.hidden=false">Delete user</button>' +
        '<main hidden>' + dialog('<button id="a">Continue</button>') +
        dialog('<button id="b">Continue</button>') + '</main>');
      const opened = await p.click('Delete user', { confirmCommit: true });
      for (const id of ['a','b']) assert.notEqual(button(opened.world, id).guard.reason, reason);
    });
  });

  describe('activation and stale approvals', { timeout: 45000 }, () => {
    it('preserves an existing write alert on a dialog step without blocking ordinary wizard navigation', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const { world } = await mount(p,
        '<button id="outside">Next step</button>' +
        dialog('<h2>Review</h2><button id="inside">Étape suivante</button>') +
        '<dialog open><h2>Options</h2><button id="native">Next step</button></dialog>');
      // Exercise the same borderline model verdict across real control groups.
      // Keep the actual atom so the test cannot invent dialog membership.
      function verdict(id: string, predictedCausal: string, requiresConfirmation = true) {
        const n = world.nodes.find((x) => x.interactive && x.atom.domId === id);
        assert.ok(n, id);
        const guard = { ...n.guard, isDisabled: false, requiresConfirmation,
          predictedCausal, pCommitCta: 0.1, pCommitAction: 0.45 };
        return evaluateEffectiveCommitGuard(world, { ...n, guard });
      }
      assert.equal(verdict('outside', 'COMMIT_ACTION').reason, 'wizard_step_progression');
      for (const id of ['inside', 'native']) {
        assert.equal(verdict(id, 'COMMIT_ACTION').requiresConfirmation, true);
        assert.equal(verdict(id, 'NAVIGATE').requiresConfirmation, false);
        assert.equal(verdict(id, 'COMMIT_ACTION', false).requiresConfirmation, false);
      }
    });
    it('rechecks an outline dialog button after its hover colours settle', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      const css = '<style>button{color:#495057;background:white;transition:color .24s,background-color .24s}' +
        'button:hover{color:white;background:#495057}</style>';
      const back = '<button id="back" onclick="record(8)">Назад</button>';
      const { world } = await mount(p, css + dialog('<h2>Потвърждаване</h2>' + back) +
        '<script>window.presses=[];document.querySelector("button").onpointerdown=function(e){' +
        'presses.push([e.isTrusted,getComputedStyle(this).color])}</script>');
      await p.click(button(world, 'back').target, { confirmCommit: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(await p.evaluate('window.presses'), [[true, 'rgb(255, 255, 255)']]);
      assert.deepEqual(events.slice(i), ['/8']);
    });
    it('does not press a dialog button whose reviewed title changes during the colour transition', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      await mount(p, '<style>button{color:#173452;background:white;transition:color .25s,background-color .25s}' +
        'button:hover{color:white;background:#173452}</style>' + dialog(title + ok) +
        '<script>window.downs=0;const b=document.querySelector("button");b.onpointerdown=()=>downs++;' +
        'b.onmouseenter=()=>setTimeout(()=>document.querySelector("h2").textContent="Delete account?",90)</script>');
      await assert.rejects(p.click('OK', { confirmCommit: true }), changed);
      assert.equal(await p.evaluate('window.downs'), 0);
      assert.equal(events.length, i);
    });
    it('guards focus activation and the real external default submitter of a search form', async (t) => {
      const calls: string[] = [];
      const p = await browser.newPage({
        onCommitGate: (r) => {
          calls.push(r.target);
          return false;
        },
      });
      t.after(() => p.close());
      const i = events.length;
      const { view1d } = await mount(
        p,
        '<form id="form" onsubmit="event.preventDefault();record(2)"><label>Reference <input type="search"></label></form>' +
          dialog(title + '<button id="yes" form="form">OK</button>'),
      );
      assert.match(view1d.text, /Enter:⚡COMMIT:DIALOG/);
      await p.evaluate('document.getElementById("yes").focus()');
      for (const key of ['Enter', 'Space']) await assert.rejects(p.press(key), denied);
      await assert.rejects(p.type('Reference', '17', { submit: true }), denied);
      assert.equal(await p.evaluate('document.querySelector("input").value'), '');
      await p.type('Reference', '18');
      await assert.rejects(p.press('Enter'), denied);
      assert.deepEqual(calls, ['OK', 'OK', 'OK', 'OK']);
      assert.equal(events.length, i);
      await p.press('Enter', { confirmCommit: true });
      assert.equal(await p.evaluate('window.receipt'), 204);
      assert.deepEqual(events.slice(i), ['/2']);
    });
    it('rejects a changed painted command after hover even with explicit approval', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      for (const first of [title, '<h2>Choose color</h2>']) {
        await mount(
          p,
          dialog(
            first +
              `<button onmouseenter="document.querySelector('h2').textContent='Delete account?'" onclick="record(4)">OK</button>`,
          ),
        );
        await assert.rejects(p.click('OK', { confirmCommit: true }), changed);
      }
      assert.equal(events.length, i);
    });
    it('rechecks the dialog on a pressed-state button activated by toggle', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      await mount(
        p,
        dialog(
          title +
            `<button aria-pressed="false" onmouseenter="document.querySelector('h2').textContent='Delete account?'" onclick="record(7)">OK</button>`,
        ),
      );
      await assert.rejects(p.toggle('OK', true), denied);
      await assert.rejects(p.toggle('OK', true, { confirmCommit: true }), changed);
      assert.equal(events.length, i);
    });
    it('rejects a new title after typing and before implicit submission', async (t) => {
      const p = await browser.newPage();
      t.after(() => p.close());
      const i = events.length;
      await mount(
        p,
        dialog(
          title +
            `<form onsubmit="event.preventDefault();record(5)">
        <label>Reference <input oninput="document.querySelector('h2').textContent='Delete account?'"></label>
        <button>OK</button></form>`,
        ),
      );
      await assert.rejects(p.type('Reference', '17', { submit: true, confirmCommit: true }), changed);
      assert.equal(events.length, i);
    });
    it('rejects focus drift while the host considers a keyboard confirmation', async (t) => {
      const p = await browser.newPage({
        onCommitGate: async () => {
          await p.evaluate('document.getElementById("back").focus()');
          return true;
        },
      });
      t.after(() => p.close());
      const i = events.length;
      await mount(p, dialog(title + ok + '<button id="back" onclick="record(6)">Back</button>'));
      await p.evaluate('document.getElementById("ok").focus()');
      await assert.rejects(p.press('Enter'), changed);
      assert.equal(events.length, i);
    });
  });
});

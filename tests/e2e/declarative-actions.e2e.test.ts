import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser, evaluateEffectiveCommitGuard } from '@cyclade/engine';

test(
  'Declarations on controls, wrappers and form owners survive projection and activation',
  { timeout: 60000 },
  async (t) => {
    let fixture = '';
    const server = createServer((_, res) => {
      res.writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' });
      res.end(`<!doctype html><meta charset="utf-8"><title>Resources</title><link rel="icon" href="data:,">
  <style>body{padding:42px;font:18px Arial}input,button,a,[role=button]{display:inline-block;padding:8px;margin:5px;font:16px Arial}[hidden]{display:none}</style>
  ${fixture}
  <script>
    window.events=[];
    for(const name of ['click','submit','mousedown','input','change']){
      document.addEventListener(name, e=>{events.push(name);if(['click','submit'].includes(name))e.preventDefault()},true)
    }
  </script>`);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const base = 'http://127.0.0.1:' + addr.port + '/demo';
    const br = await CycladeBrowser.launch({ allowLocalhost: true });
    t.after(() => br.close());
    const page = await br.newPage();
    const load = async (body: string) => {
      fixture = body;
      await page.cdp.dispatchMouse('mouseMoved', 2, 2);
      return page.goto(base);
    };
    const denied = { code: 'COMMIT_GATE_BLOCKED' };
    await t.test(
      'Combine explicit methods before benign exceptions. Only fixed method names reach 1D',
      async () => {
        const obs = await load(`<button hx-delete="/PRIVATE-route">Show details</button>
    <a href="/detail" data-turbo-method="patch">Overview</a>
    <a href="/detail" data-method="put">Options</a>
    <span role="button" tabindex="0" data-hx-post="">Help</span>
    <button data-hx-put="/PRIVATE-x" hx-delete="/PRIVATE-y">Next</button>
    <a href="/detail" data-method="PRIVATE-invalid">Previous</a>
    <button hx-get="/delete">Browse</button>`);
        assert.doesNotMatch(obs.view1d.text, /PRIVATE/);
        for (const [text, method] of [
          ['Show details', 'DELETE'],
          ['Overview', 'PATCH'],
          ['Options', 'PUT'],
          ['Help', 'POST'],
          ['Next', 'PUT/DELETE'],
          ['Previous', ''],
          ['Browse', ''],
        ]) {
          const n = obs.world.nodes.find((n) => n.interactive && obs.world.labelOf(n.idx) === text);
          assert.ok(n, obs.view1d.text);
          const guard = evaluateEffectiveCommitGuard(obs.world, n);
          assert.equal(guard.reason.startsWith('COMMIT_GATE(DECLARED_'), !!method, text);
          if (!method) continue;
          assert.ok(
            obs.view1d.text
              .split('[@' + n.idx + ' ')[1]
              ?.split(']')[0]
              .includes('⚡COMMIT:' + method),
            obs.view1d.text,
          );
          await assert.rejects(page.click(n.idx), denied);
        }
        assert.deepEqual(await page.evaluate('events'), []);
        await assert.rejects(page.click('Overview', { confirmCommit: true, forbidCommit: true }), denied);
        await page.click('Overview', { confirmCommit: true });
        assert.deepEqual(await page.evaluate('events'), ['mousedown', 'click']);
      },
    );
    await t.test(
      'Implicit submission follows an external form and a hidden first submitter, separate from ordinary typing',
      async () => {
        const obs = await load(`<button form="f" hidden hx-patch="/PRIVATE-f">Go</button>
    <form id="f"><label>Filter <input id="q" type="search"></label><button>History</button></form>
    <form id="g" data-hx-delete="/PRIVATE-g"><label>Item <input type="search"></label><button type="button">Preview</button></form>
    <button form="g">Proceed</button>`);
        assert.match(obs.view1d.text, /Enter:⚡COMMIT:PATCH/);
        assert.match(obs.view1d.text, /Enter:⚡COMMIT:DELETE/);
        assert.doesNotMatch(obs.view1d.text, /PRIVATE/);
        for (const name of ['Preview', 'History']) {
          const n = obs.world.nodes.find((n) => obs.world.labelOf(n.idx) === name);
          assert.ok(n);
          assert.doesNotMatch(evaluateEffectiveCommitGuard(obs.world, n).reason, /DECLARED/);
        }
        await assert.rejects(page.click('Proceed'), denied);
        await assert.rejects(page.type('Item', 'demo', { submit: true }), denied);
        await assert.rejects(page.type('Filter', 'demo\n'), denied);
        await page.evaluate('q.focus();true');
        await assert.rejects(page.press('Enter'), denied);
        assert.deepEqual(await page.evaluate('events'), []);
        await page.type('Item', 'test');
        assert.equal(await page.evaluate('document.querySelector("#g input").value'), 'test');
      },
    );
    await t.test('Row actions bubble, unrelated siblings stay independent', async () => {
      const obs =
        await load(`<table><tr data-hx-patch="/PRIVATE"><td>One</td><td><button id="inside">Details</button></td></tr>
   <tr><td>Two</td><td><button id="other">More</button></td></tr></table>`);
      assert.match(obs.view1d.text, /⚡COMMIT:PATCH/);
      assert.doesNotMatch(obs.view1d.text, /PRIVATE/);
      await assert.rejects(page.click('Details'), denied);
      await page.evaluate('inside.focus();true');
      await assert.rejects(page.press('Enter'), denied);
      await assert.rejects(page.press('Space'), denied);
      assert.deepEqual(await page.evaluate('events'), []);
      await page.click('More');
      assert.deepEqual(await page.evaluate('events'), ['mousedown', 'click']);
    });
    await t.test(
      'A newly declared method or change of method after hover cannot reuse approval',
      async () => {
        for (const attr of ['', 'data-turbo-method="post"']) {
          await load(
            `<a href="/item" id="link" ${attr} onmouseenter="this.dataset.turboMethod='delete'">Details</a>`,
          );
          await assert.rejects(page.click('Details', { confirmCommit: true }), denied);
          assert.deepEqual(await page.evaluate('events'), []);
          assert.match((await page.observe()).view1d.text, /⚡COMMIT:DELETE/);
          await page.click('Details', { confirmCommit: true });
          assert.deepEqual(await page.evaluate('events'), ['mousedown', 'click']);
        }
        await load(
          `<form><label>Filter <input type="search" oninput="this.form.setAttribute('hx-delete','/PRIVATE')"></label><button>Browse</button></form>`,
        );
        await assert.rejects(page.type('Filter', 'demo', { submit: true, confirmCommit: true }), denied);
        assert.equal(await page.evaluate("events.includes('submit')"), false);
      },
    );
    await t.test('Recheck declarations before an edit and after pointer movement', async () => {
      await load(`<label for="team">Team</label><input id="team">
        <label for="office">Office</label><select id="office"><option>A</option><option>B</option></select>
        <label for="alert">Alerts</label><input id="alert" type="checkbox"
           onmouseenter="this.setAttribute('hx-delete','/PRIVATE')">`);
      await page.evaluate("team.setAttribute('hx-post','');office.setAttribute('hx-put','');true");
      await assert.rejects(page.type('Team', 'Red'), denied);
      await assert.rejects(page.select('Office', 'B'), denied);
      await assert.rejects(page.toggle('Alerts', true), denied);
      assert.deepEqual(await page.evaluate('events'), []);
    });
    await t.test(
      'Edits on declared fields stop before sending input, also during grouped edits',
      async () => {
        const edits = [
          { label: 'Office', from: '', to: 'Lyon' },
          { label: 'Team', from: '', to: 'Red' },
        ];
        const form = `<label for="office">Office</label><input id="office"><label for="team">Team</label><input id="team">`;
        await load(form.replace('id="team"', 'id="team" data-hx-patch="/PRIVATE"'));
        await assert.rejects(page.type('Team', 'Red'), denied);
        await assert.rejects(page.fillFields(edits), { code: 'FIELD_CHANGED' });
        assert.deepEqual(await page.evaluate('events'), []);
        await load(form + `<script>office.onfocus=()=>team.setAttribute('hx-post','/PRIVATE')</script>`);
        await assert.rejects(page.fillFields(edits), { code: 'FIELD_CHANGED' });
        assert.equal(await page.evaluate("events.includes('input')"), false);
        assert.equal(await page.evaluate("team.hasAttribute('hx-post')"), true);
      },
    );
  },
);

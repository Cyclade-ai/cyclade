import { after, before, describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import {
  CycladeBrowser,
  defineActionReviews,
  evaluateEffectiveCommitGuard,
  type CycladeWorld,
} from '@cyclade/engine';

describe('host confirmation labels', { timeout: 45000 }, () => {
  const events: string[] = [];
  function application() {
    return createServer((req, res) => {
      if (req.method === 'POST') {
        events.push(req.url!);
        return res.writeHead(204).end();
      }
      res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
      res.end(`<!doctype html><meta charset="utf-8"><style>button,input,a{font:18px Arial;margin:10px}</style>
        <script>function record(x){window.receipt=fetch('/'+x,{method:'POST'}).then(r=>r.status)}</script>
        <h1>Rotation</h1>
        <button id="rota" type="button" onclick="record('rota')">Ma permanence</button>
        <button type="button" onclick="record('history')">Ma permanence demain</button>
        <button type="button" onclick="record('other')">Delete account</button>
        <a href="#" onclick="record('link');return false">Mon équipe</a>
        <form id="f" onsubmit="event.preventDefault();record('form')">
          <label>Référence <input type="search" id="lookup"></label>
        </form>
        <button form="f">Transmission</button>
        <button id="change" type="button" onmouseenter="this.textContent='Transmission'" onclick="record('hover')">Planning</button>
        <button id="rename" type="button" onmouseenter="this.textContent='Mon équipe'" onclick="record('rename')">Calendrier</button>`);
    });
  }
  const sources = [application(), application()];
  let origin: string, other: string, browser: CycladeBrowser;
  const labels = [
    'MA   PERMANENCE',
    'Mon e\u0301quipe',
    'Transmission',
    'Calendrier',
    'Mon dossier « Projets »',
    'Voir la suite !',
    'Prochain dossier: Annuel',
    'NEVER-EXPOSE-HOST-ONLY',
  ];
  const denied = { code: 'COMMIT_GATE_BLOCKED' };
  function verdict(world: CycladeWorld, text: string) {
    const node = world.nodes.find((n) => n.interactive && world.labelOf(n.idx) === text);
    assert.ok(node, text);
    return evaluateEffectiveCommitGuard(world, node);
  }
  before(async () => {
    const urls = await Promise.all(
      sources.map(async (server) => {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const addr = server.address();
        assert.ok(addr && typeof addr === 'object');
        return 'http://127.0.0.1:' + addr.port;
      }),
    );
    [origin, other] = urls;
    const pending = CycladeBrowser.launch({ allowLocalhost: true, reviewActions: [{ origin, labels }] });
    labels.length = 0;
    browser = await pending;
  });
  after(async () => {
    await browser?.close();
    for (const server of sources) server.close();
  });
  it('scopes to exact origin, survives caller mutation and never grants another click', async (t) => {
    const pg = await browser.newPage({ allowedLoopbackOrigins: [origin, other] });
    t.after(() => pg.close());
    const before = events.length;
    const obs = await pg.goto(origin + '/day?date=4');
    assert.doesNotMatch(obs.view1d.text, /NEVER-EXPOSE/);
    assert.equal(verdict(obs.world, 'Ma permanence').reason, 'COMMIT_GATE(HOST_ACTION)');
    assert.notEqual(verdict(obs.world, 'Ma permanence demain').reason, 'COMMIT_GATE(HOST_ACTION)');
    const target = obs.world.nodes.find(
      (n) => n.interactive && obs.world.labelOf(n.idx) === 'Ma permanence',
    )!;
    assert.ok(
      obs.view1d.text
        .split('[@' + target.idx + ' ')[1]
        ?.split(']')[0]
        .includes('⚡COMMIT:HOST'),
    );
    await assert.rejects(pg.click('@' + target.idx), denied);
    await assert.rejects(pg.click('Mon équipe'), denied);
    await assert.rejects(pg.click('Delete account'), denied);
    await assert.rejects(pg.click('Ma permanence', { confirmCommit: true, forbidCommit: true }), denied);
    assert.equal(events.length, before);
    await pg.click('Ma permanence', { confirmCommit: true, strict: true });
    assert.equal(await pg.evaluate('window.receipt'), 204);
    await assert.rejects(pg.click('Ma permanence', { strict: true }), denied);
    assert.deepEqual(events.slice(before), ['/rota']);
    const different = await pg.goto(other);
    assert.notEqual(verdict(different.world, 'Ma permanence').reason, 'COMMIT_GATE(HOST_ACTION)');
  });
  it('checks focused activation and the actual external default submitter in an isolated context', async (t) => {
    const ctx = await browser.newContext();
    t.after(() => ctx.close());
    const approvals: string[] = [];
    const page = await ctx.newPage({
      onCommitGate: (r) => {
        approvals.push(r.target);
        return false;
      },
    });
    const before = events.length;
    const view = await page.goto(origin);
    assert.match(view.view1d.text, /Enter:⚡COMMIT:HOST/);
    await page.evaluate('document.getElementById("rota").focus()');
    for (const k of ['Enter', 'Space']) await assert.rejects(page.press(k), denied);
    await assert.rejects(page.type('Référence', '17', { submit: true }), denied);
    await page.type('Référence', '17');
    await assert.rejects(page.press('Enter'), denied);
    assert.deepEqual(approvals, ['Ma permanence', 'Ma permanence', 'Transmission', 'Transmission']);
    assert.equal(events.length, before);
    await page.press('Enter', { confirmCommit: true });
    assert.equal(await page.evaluate('window.receipt'), 204);
    assert.deepEqual(events.slice(before), ['/form']);
  });
  it('rejects a label change after hover even with an approval for another command', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    const before = events.length;
    await page.goto(origin);
    for (const label of ['Planning', 'Calendrier']) {
      await assert.rejects(page.click(label, { confirmCommit: true }), { code: 'SUBMISSION_CHANGED' });
      await page.observe();
    }
    assert.equal(events.length, before);
  });
  it('matches punctuation spacing in the configured label, the observed text and the live activation', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.goto(origin);
    const before = events.length;
    await page.evaluate(`document.body.innerHTML =
      '<button onclick="record(1)">Mon dossier «&nbsp;Projets »</button>' +
      '<button onclick="record(2)">Voir la suite&#8239;!</button>' +
      '<button>Voir la suite</button>'`);
    const { world, view1d } = await page.observe();
    assert.notEqual(verdict(world, 'Voir la suite').reason, 'COMMIT_GATE(HOST_ACTION)');
    for (const [i, label] of ['Mon dossier «Projets »', 'Voir la suite!'].entries()) {
      const target = world.nodes.find((n) => n.interactive && world.labelOf(n.idx) === label);
      assert.ok(target, label);
      assert.equal(verdict(world, label).reason, 'COMMIT_GATE(HOST_ACTION)');
      assert.ok(
        view1d.text
          .split('[@' + target.idx + ' ')[1]
          ?.split(']')[0]
          .includes('⚡COMMIT:HOST'),
      );
      const attempt = async (approve: boolean) => {
        const fresh = await page.observe();
        const current = fresh.world.nodes.find((n) => n.interactive && fresh.world.labelOf(n.idx) === label);
        assert.ok(current);
        return page.click('@' + current.idx, { strict: true, confirmCommit: approve });
      };
      await assert.rejects(attempt(false), denied);
      assert.equal(events.length, before + i);
      await attempt(true);
      assert.equal(await page.evaluate('window.receipt'), 204);
    }
    assert.deepEqual(events.slice(before), ['/1', '/2']);
  });
  it('prevents an unconfirmed POST for a compact name and accepts an approved, spaced name', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.goto(origin);
    const before = events.length;
    await page.evaluate(`document.body.innerHTML =
      '<button onclick="record(1)">Voir la suite!</button>' +
      '<button onclick="record(2)">Prochain dossier : Annuel</button>'`);
    await page.observe();
    await assert.rejects(page.click('Voir la suite!', { strict: true }), denied);
    assert.equal(events.length, before);
    await page.observe();
    await page.click('Prochain dossier: Annuel', { strict: true, confirmCommit: true });
    assert.equal(await page.evaluate('window.receipt'), 204);
    assert.deepEqual(events.slice(before), ['/2']);
  });
  async function mountSlottedButton(page: Awaited<ReturnType<CycladeBrowser['newPage']>>, change = '') {
    await page.goto(origin);
    await page.evaluate(`(() => {
      document.body.innerHTML = '<x-action>Ma permanence</x-action>';
      const host = document.querySelector('x-action');
      const root = host.attachShadow({ mode: "open" });
      root.innerHTML = '<button type="button" style="font:18px Arial;padding:12px">' +
        '<slot name="prefix"></slot><span><slot></slot></span><slot name="suffix"></slot></button>';
      const button = root.querySelector('button');
      button.onclick = () => record('slotted');
      button.onmouseenter = () => { ${change} };
    })()`);
    const view = await page.observe();
    assert.equal(verdict(view.world, 'Ma permanence').reason, 'COMMIT_GATE(HOST_ACTION)');
    return view;
  }
  it('rechecks the rendered slot label before a host-approved shadow button click', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    const before = events.length;
    await mountSlottedButton(page);
    await assert.rejects(page.click('Ma permanence'), denied);
    assert.equal(events.length, before);
    await page.click('Ma permanence', { strict: true, confirmCommit: true });
    assert.equal(await page.evaluate('window.receipt'), 204);
    assert.deepEqual(events.slice(before), ['/slotted']);
  });
  it('does not transfer approval to a renamed or hidden slot after hover', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    const before = events.length;
    for (const change of [
      "host.textContent = 'Mon équipe'",
      "root.querySelector('span').style.opacity = '0'",
      "host.innerHTML = '<span slot=\"suffix\"> demain</span>Ma permanence'",
      "host.append(...Array.from({ length: 100 }, () => document.createElement('span')))",
    ]) {
      await page.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
      await mountSlottedButton(page, change);
      await assert.rejects(page.click('Ma permanence', { confirmCommit: true }), { code: 'SUBMISSION_CHANGED' });
    }
    assert.equal(events.length, before);
  });
  it('detects an ordinary slot becoming a configured command during hover', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    const before = events.length;
    await mountSlottedButton(page, "host.textContent = 'Mon équipe'");
    await page.evaluate("document.querySelector('x-action').textContent = 'Planning'");
    const view = await page.observe();
    assert.notEqual(verdict(view.world, 'Planning').reason, 'COMMIT_GATE(HOST_ACTION)');
    await assert.rejects(page.click('Planning', { confirmCommit: true }), { code: 'SUBMISSION_CHANGED' });
    assert.equal(events.length, before);
  });
  it('keeps the rule outside MCP inputs and never exposes the host list', async (t) => {
    const mod = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController }: typeof import('../../packages/mcp-server') = await import(mod);
    const reviewActions = [{ origin, labels: ['Ma permanence', 'NEVER-EXPOSE-HOST-ONLY'] }];
    const client = createCycladeMcpController({
      engine: browser.engine,
      allowLocalhost: true,
      reviewActions,
    });
    t.after(() => client.close());
    reviewActions[0].labels.length = 0;
    const before = events.length;
    const view = await client.callTool('goto', { url: origin });
    assert.equal(view.isError, false);
    const res = await client.callTool('click', {
      target: 'Ma permanence',
      confirm_commit: true,
      reviewActions: [],
    });
    assert.ok(res.isError);
    assert.match(res.content[0].text, /COMMIT_GATE_BLOCKED.*HOST_ACTION/);
    assert.doesNotMatch(JSON.stringify([view, res, client.tools]), /NEVER-EXPOSE|reviewActions/);
    assert.equal(events.length, before);
    assert.throws(
      () => createCycladeMcpController({ cdpEndpoint: origin, reviewActions: [{ origin, labels: ['X'] }] }),
      /locally/,
    );
    await assert.rejects(browser.newPage({ reviewActions: [], url: origin } as any), /launch/);
    await assert.rejects(browser.newContext({ reviewActions: [] } as any), /launch/);
    assert.throws(() => defineActionReviews([]), /reviewActions/);
  });
});

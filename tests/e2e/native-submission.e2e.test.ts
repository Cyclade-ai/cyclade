import { after, before, describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser, evaluateEffectiveCommitGuard } from '@cyclade/engine';

describe('Native submissions use the operation of the actual submitter', { timeout: 60000 }, () => {
  let browser: CycladeBrowser;
  let base: string;
  let posts = 0;
  let body = '';
  const server = createServer((req, res) => {
    if (req.method === 'POST') {
      posts++;
      return res.writeHead(204).end();
    }
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><title>Resources</title>
      <style>body{padding:42px;font:18px Arial} input,button{padding:10px;font:16px Arial;min-width:120px}</style>
      ${body}<script>
      window.sends = window.downs = 0;
      document.addEventListener('submit', event => { window.sends++; event.preventDefault() });
      document.addEventListener('mousedown', () => window.downs++);
      </script>`);
  });
  before(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    base = 'http://127.0.0.1:' + address.port + '/forms';
    browser = await CycladeBrowser.launch({ allowLocalhost: true });
  });
  after(async () => {
    server.close();
    await browser?.close();
    assert.equal(posts, 0);
  });

  it('refuses POST through an associated label and respects the live submitter override', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    body = `<form id="neutral" method="post" action="/report">
        <button id="submit">Search</button>
      </form>
      <label for="submit" role="button" style="display:inline-block;padding:10px">Details</label>`;
    const obs = await page.goto(base);
    const label = obs.world.nodes.find(n => n.atom.tag === 'LABEL' && n.interactive)!;
    assert.ok(label, obs.view1d.text);
    const target = '@' + label.idx;
    await assert.rejects(page.click(target, { forbidCommit: true }), { code: 'COMMIT_GATE_BLOCKED' });
    assert.equal(await page.evaluate('sends+downs'), 0);
    await page.evaluate("document.getElementById('submit').formMethod = 'get'");
    await page.click(target, { forbidCommit: true });
    assert.equal(await page.evaluate('sends'), 1);
  });

  it('refuses native POST under forbidCommit even for a neutral search, including keyboard submission', async (t) => {
    const page = await browser.newPage({ confirmCommit: true });
    t.after(() => page.close());
    body = `<form id="neutral" method="post" action="/report">
        <label>Filter <input type="search" name="q" id="query"></label>
      </form>
      <button form="neutral" id="submit">Search</button>
      <button form="neutral" formmethod="get">Browse</button>
      <button form="neutral" type="button" id="plain">Help</button>`;
    await page.goto(base);
    const opts = { confirmCommit: true, forbidCommit: true };
    const denied = { code: 'COMMIT_GATE_BLOCKED' };
    await assert.rejects(page.click('Search', opts), denied);
    await page.evaluate("document.getElementById('submit').focus()");
    await assert.rejects(page.press('Space', opts), denied);
    await page.evaluate("document.getElementById('query').focus()");
    await assert.rejects(page.press('Enter', opts), denied);
    await assert.rejects(page.type('Filter', 'alpha', { ...opts, submit: true }), denied);
    assert.equal(await page.evaluate('sends'), 0);
    await page.click('Help', opts);
    await page.click('Browse', opts);
    assert.equal(await page.evaluate('sends'), 1);
    await page.click('Search', { confirmCommit: true });
    assert.equal(await page.evaluate('sends'), 2);
  });

  it('checks a live POST override in an open shadow root before the pointer goes down', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    body = `<main></main><script>
      const root = document.querySelector('main').attachShadow({mode:'open'});
      root.innerHTML = '<form method="get" action="/report"><input type="submit" value="Search"></form>';
      root.querySelector('form').onsubmit = e => { window.sends++; e.preventDefault(); };
      root.querySelector('input').onmouseenter = e => e.target.formMethod = 'post';
    </script>`;
    const obs = await page.goto(base);
    const node = obs.world.nodes.find(n => n.atom.inputType === 'submit')!;
    assert.equal(evaluateEffectiveCommitGuard(obs.world, node).requiresConfirmation, false);
    await assert.rejects(page.click('@' + node.idx, { forbidCommit: true }), { code: 'COMMIT_GATE_BLOCKED' });
    assert.equal(await page.evaluate('sends+downs'), 0);
    await page.click('@' + node.idx, { confirmCommit: true });
    assert.equal(await page.evaluate('sends'), 1);
  });

  it('distinguishes operation fields, overrides, and query keys without publishing their content', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    body = `<form id="a" method="post" action="/hub?ref=PRIVATE-URL">
       <label>Reference <input type="search" name="q"></label>
       <button name="intent" value="preview">History</button>
       <button name="intent" value="publish">Continue</button>
       <button name="action" value="delete" formmethod="get">Browse</button>
       <button formaction="/hub?search=delete&amp;token=PRIVATE-VALUE" value="PRIVATE-ID">Options</button>
       <button formaction="/hub?op=view&amp;%6fp=%61pprove">Next step</button>
       <button formaction="/subscriptions/42/cancel">Proceed</button>
       <button type="button" value="delete" name="action">Help</button>
       <input type="hidden" name="note" value="refund">
       <input type="hidden" disabled name="_method" value="DELETE">
     </form>
     <form id="b" method="post"><label>Filter <input type="search"></label>
       <button>Apply</button><button formmethod="get">Check</button>
     </form>
     <input form="b" type="hidden" name="_method" value="PATCH">
     <input form="b" type="hidden" name="private" value="PRIVATE-HIDDEN">
     <form method="post"><label>Code <input type="search"></label>
       <input type="hidden" name="operation" value="revoke"></form>
     <button hidden form="c" formmethod="post" name="action" value="delete">Go</button>
     <form id="c"><label>Item <input type="search"></label><button>Inspect</button></form>`;
    const obs = await page.goto(base);
    assert.doesNotMatch(obs.view1d.text, /PRIVATE-|PATCH|revoke/);
    const buttons = obs.world.nodes.filter((n) => n.atom.tag === 'BUTTON');
    const sensitive = new Set(['Continue', 'Next step', 'Proceed', 'Apply']);
    assert.equal(buttons.length, 10, obs.view1d.text);
    for (const node of buttons) {
      const label = obs.world.labelOf(node.idx);
      const g = evaluateEffectiveCommitGuard(obs.world, node);
      assert.equal(node.atom.valeur, '');
      assert.equal(g.reason === 'COMMIT_GATE(SENSITIVE_FORM_ACTION)', sensitive.has(label), label);
      if (sensitive.has(label)) {
        assert.ok(
          obs.view1d.text
            .split('[@' + node.idx + ' ')[1]
            ?.split(']')[0]
            .includes('⚡COMMIT'),
        );
        await assert.rejects(page.click('@' + node.idx), { code: 'COMMIT_GATE_BLOCKED' });
      }
    }
    assert.equal(obs.view1d.text.split('Enter:⚡COMMIT').length - 1, 3);
    for (const field of ['Filter', 'Code', 'Item']) {
      await assert.rejects(page.type(field, 'a', { submit: true }), { code: 'COMMIT_GATE_BLOCKED' });
    }
    await assert.rejects(page.click('Apply', { confirmCommit: true, forbidCommit: true }), {
      code: 'COMMIT_GATE_BLOCKED',
    });
    assert.equal(await page.evaluate('sends'), 0);
    await page.click('Apply', { confirmCommit: true });
    assert.equal(await page.evaluate('sends'), 1);
    await page.type('Filter', 'a', { submit: true, confirmCommit: true });
    assert.equal(await page.evaluate('sends'), 2);
  });

  it('reviews native record creation by target and submitter, including external buttons and Enter', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    body = `<form id="record" method="post" action="/orders/%61dd/?note=PRIVATE-INFO">
      <label>Reference <input name="ref"></label>
      <input type="submit" name="_save" value="Sichern">
      <button name="preview">Preview</button>
      <button name="save" formmethod="get">History</button>
      <button name="save" formaction="/lookup">Search</button>
      <button name="save_filter">Sort</button>
      <button type="button" name="save">Help</button>
      <button name="create" formaction="/orders/add/preview">Options</button>
    </form>
    <button form="record" name="saveAndContinue" formaction="/orders/create">Next</button>
    <button form="record" name="add_another" formaction="/orders/new">Another</button>`;
    const obs = await page.goto(base);
    assert.doesNotMatch(obs.view1d.text, /PRIVATE-INFO|add_another|saveAndContinue/);
    assert.match(obs.view1d.text, /Enter:⚡COMMIT/);
    const covered = new Set(['Sichern', 'Next', 'Another']);
    const controls = obs.world.nodes.filter((n) => n.atom.isNativeButton || n.atom.inputType === 'submit');
    assert.equal(controls.length, 9);
    for (const n of controls) {
      const label = obs.world.labelOf(n.idx);
      const sensitive = evaluateEffectiveCommitGuard(obs.world, n).reason === 'COMMIT_GATE(SENSITIVE_FORM_ACTION)';
      assert.equal(sensitive, covered.has(label), label);
      if (sensitive) await assert.rejects(page.click('@' + n.idx), { code: 'COMMIT_GATE_BLOCKED' });
    }
    await assert.rejects(page.type('Reference', 'xy', { submit: true }), { code: 'COMMIT_GATE_BLOCKED' });
    assert.equal(await page.evaluate('sends'), 0);
    await page.click('Sichern', { confirmCommit: true });
    assert.equal(await page.evaluate('sends'), 1);
  });

  it('checks a record creation in an open shadow root before activation and after a hover change', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    body = `<main></main><script>
      const root = document.querySelector('main').attachShadow({mode:'open'});
      root.innerHTML = '<form method="post" action="/clients/add/"><label>Company <input name="company"></label>' +
        '<button name="_addanother">Weiter</button><button name="preview">History</button></form>';
      root.querySelector('form').onsubmit = e => { window.sends++; e.preventDefault(); };
      root.querySelector('[name=preview]').onmouseenter = e => { e.target.name = 'save'; };
    </script>`;
    const obs = await page.goto(base);
    assert.match(obs.view1d.text, /Weiter.*⚡COMMIT/);
    assert.match(obs.view1d.text, /Enter:⚡COMMIT/);
    await assert.rejects(page.click('Weiter'), { code: 'COMMIT_GATE_BLOCKED' });
    await assert.rejects(page.type('Company', 'ab', { submit: true }), { code: 'COMMIT_GATE_BLOCKED' });
    await assert.rejects(page.click('History', { confirmCommit: true }), { code: 'COMMIT_GATE_BLOCKED' });
    assert.equal(await page.evaluate('sends+downs'), 0);
    await page.observe();
    await page.click('Weiter', { confirmCommit: true });
    assert.equal(await page.evaluate('sends'), 1);
  });

  it('reviews native record edits and multipart saves without treating every preview as a save', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    body = `<form id="item" method="post" action="/warehouse/edit/91?ref=PRIVATE-INFO">
        <label>Product <input name="item"></label>
        <input type="submit" name="save" value="Sichern">
        <button name="_continue_editing">Berlin</button>
        <button name="_add_another">Porto</button>
        <button name="save" formaction="/lookup">View</button>
        <button formmethod="get" name="save">Check</button>
        <button name="preview">History</button>
        <button formaction="/extra/edit/5/preview" name="save">More</button>
        <button type="button" name="save">Help</button>
        <input type="submit" value="Browse">
      </form>
      <form method="post" action="/warehouse/new/" enctype="multipart/form-data">
        <input type="submit" value="Spara">
        <input type="submit" value="Inspect" formenctype="text/plain">
        <input type="submit" value="Search" formaction="/lookup">
        <input type="submit" name="preview" value="Preview">
      </form>
      <input type="submit" form="item" formaction="/warehouse/edit/" name="save" value="Milan">`;
    const obs = await page.goto(base);
    assert.doesNotMatch(obs.view1d.text, /PRIVATE-INFO|continue_editing|add_another/);
    const expected = new Set(['Sichern', 'Berlin', 'Porto', 'Spara', 'Milan']);
    const controls = obs.world.nodes.filter((n) => n.atom.tag === 'BUTTON' || n.atom.inputType === 'submit');
    assert.equal(controls.length, 14);
    for (const n of controls) {
      const label = obs.world.labelOf(n.idx);
      const verdict = evaluateEffectiveCommitGuard(obs.world, n);
      assert.equal(verdict.reason === 'COMMIT_GATE(SENSITIVE_FORM_ACTION)', expected.has(label), label);
      if (expected.has(label)) await assert.rejects(page.click('@' + n.idx), { code: 'COMMIT_GATE_BLOCKED' });
    }
    assert.match(obs.view1d.text, /Enter:⚡COMMIT/);
    await assert.rejects(page.type('Product', 'A', { submit: true }), { code: 'COMMIT_GATE_BLOCKED' });
    assert.equal(await page.evaluate('sends'), 0);
    await page.click('Spara', { confirmCommit: true });
    assert.equal(await page.evaluate('sends'), 1);
  });

  it('rechecks the effective encoding of an unnamed submitter in an open shadow root', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    body = `<main></main><script>
      const root = document.querySelector('main').attachShadow({mode:'open'});
      root.innerHTML = '<form method="post" action="/products/edit/?id=12">' +
        '<label>Item <input name="item"></label><input type="submit" value="Lisbon"></form>';
      const form = root.querySelector('form');
      form.onsubmit = e => { window.sends++; e.preventDefault(); };
      root.querySelector('[type=submit]').onmouseenter = () => { form.enctype = 'multipart/form-data'; };
    </script>`;
    const obs = await page.goto(base);
    assert.doesNotMatch(obs.view1d.text, /Enter:⚡COMMIT/);
    await assert.rejects(page.click('Lisbon', { confirmCommit: true }), { code: 'COMMIT_GATE_BLOCKED' });
    assert.equal(await page.evaluate('sends+downs'), 0);
    const updated = await page.observe({ incremental: false });
    assert.match(updated.view1d.text, /Enter:⚡COMMIT/);
    await assert.rejects(page.type('Item', 'A', { submit: true }), { code: 'COMMIT_GATE_BLOCKED' });
    await page.click('Lisbon', { confirmCommit: true });
    assert.equal(await page.evaluate('sends'), 1);
  });

  it('preserves an existing review on Update but still recognizes an explicit search update', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    body = `<form action="/records/update/42" method="post">
      <button>Update</button>
      <button formmethod="get">Update search</button>
    </form>`;
    const obs = await page.goto(base);
    const buttons = obs.world.nodes.filter((n) => n.atom.tag === 'BUTTON');
    assert.equal(buttons.length, 2);
    for (const n of buttons) {
      // Exercise the policy independently of the model's confidence on this fixture.
      const flagged = { ...n, guard: { ...n.guard, requiresConfirmation: true } };
      const review = evaluateEffectiveCommitGuard(obs.world, flagged);
      assert.equal(review.requiresConfirmation, obs.world.labelOf(n.idx) === 'Update', review.reason);
    }
  });

  it('distinguishes save-and-continue from a wizard step using the same POST form owner', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    body = `<form id="a" method="post" action="/people/add/">
      <label>City <input name="city"></label>
      <button name="_continue">Porto</button>
      <button name="_continue" formaction="/people/new">Milan</button>
      <button name="_continue" formmethod="get">Prague</button>
    </form>
    <form id="b" method="post" action="/people/add/">
      <button id="step" name="_continue">Paris</button>
      <button name="_save" formmethod="get">Oslo</button>
      <button name="_save" formaction="/lookup">Lyon</button>
      <fieldset disabled><button name="_save">Nice</button></fieldset>
    </form>
    <input form="a" type="submit" name="_save" value="Berlin">`;
    const obs = await page.goto(base);
    const reviewed = obs.world.nodes.filter((n) => n.atom.domName === '_continue')
      .filter((n) => evaluateEffectiveCommitGuard(obs.world, n).reason === 'COMMIT_GATE(SENSITIVE_FORM_ACTION)')
      .map((n) => obs.world.labelOf(n.idx)).sort();
    assert.deepEqual(reviewed, ['Porto']);
    assert.match(obs.view1d.text, /City.*Enter:⚡COMMIT/);
    await assert.rejects(page.click('Porto'), { code: 'COMMIT_GATE_BLOCKED' });
    await assert.rejects(page.type('City', 'ab', { submit: true }), { code: 'COMMIT_GATE_BLOCKED' });
    await page.goto(base);
    await page.evaluate(`document.getElementById('step').onmouseenter = () => {
      document.querySelector('[form=a]').setAttribute('form','b');
    };true`);
    await assert.rejects(page.click('Paris', { confirmCommit: true }), { code: 'COMMIT_GATE_BLOCKED' });
    assert.equal(await page.evaluate('sends+downs'), 0);
    await page.goto(base);
    await page.click('Porto', { confirmCommit: true });
    assert.equal(await page.evaluate('sends'), 1);
  });

  it('rechecks after hover, after input, and at keyboard activation', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    body = `<form id="f" action="/help"><label>Filter <input name="q" type="search"></label>
      <button name="intent" value="preview">Search</button></form>
      <script>const f=document.querySelector('form'), b=document.querySelector('button'), q=document.querySelector('input');</script>`;
    const deny = { code: 'COMMIT_GATE_BLOCKED' };
    await page.goto(base);
    await page.evaluate("b.onmouseenter=()=>{f.method='post'; b.value='refund'};true");
    await assert.rejects(page.click('Search', { confirmCommit: true }), deny);
    assert.equal(await page.evaluate('downs+sends'), 0);
    const again = await page.observe();
    assert.match(again.view1d.text, /⚡COMMIT/);
    await page.click('Search', { confirmCommit: true });
    assert.equal(await page.evaluate('sends'), 1);

    await page.goto(base);
    await page.evaluate("q.oninput=()=>{f.method='post';f.action='/revoke'};true");
    await assert.rejects(page.type('Filter', 'x', { submit: true }), deny);
    assert.equal(await page.evaluate('sends'), 0);
    await page.goto(base);
    await page.evaluate(
      `q.focus(); f.method='post';f.insertAdjacentHTML('beforeend','<input type="hidden" name="_method" value="DELETE">');true`,
    );
    await assert.rejects(page.press('Enter'), deny);
    assert.equal(await page.evaluate('sends'), 0);
    await page.goto(base);
    await page.evaluate("b.focus();f.method='post';b.formAction='/help?action=delete';true");
    await assert.rejects(page.press('Space'), deny);
    assert.equal(await page.evaluate('sends'), 0);
    await page.goto(base);
    await page.click('Search');
    assert.equal(await page.evaluate('sends'), 1);
  });

  it('uses the live bulk selection, ignoring disabled and unchecked operations', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    body = `<form id="f" action="/help" method="post">
      <label>Filter <input name="filter" type="search"></label>
      <button>Search</button>
      <fieldset disabled><input name="action" type="hidden" value="refund"></fieldset>
      <input id="r" type="radio" name="op" value="revoke">
      <input id="c" type="checkbox" name="task" value="publish">
    </form>
    <select name="action" form="f" id="s" multiple>
      <option value="preview" selected>Display</option>
      <optgroup label="Presets" disabled><option selected value="charge">Inactive</option></optgroup>
      <optgroup label="More"><option value="delete_selected">Remove</option></optgroup>
    </select>`;
    await page.goto(base);
    const observed = async (active: boolean) => {
      const obs = await page.observe();
      const button = obs.world.nodes.find((n) => n.atom.tag === 'BUTTON');
      assert.ok(button);
      assert.equal(
        evaluateEffectiveCommitGuard(obs.world, button).reason === 'COMMIT_GATE(SENSITIVE_FORM_ACTION)',
        active,
      );
      assert.equal(obs.view1d.text.includes('Enter:⚡COMMIT'), active);
    };
    for (const control of ['s.options[2].selected', 'r.checked', 'c.checked']) {
      await observed(false);
      await page.evaluate(control + '=true');
      await observed(true);
      await assert.rejects(page.click('Search'), { code: 'COMMIT_GATE_BLOCKED' });
      await page.evaluate(control + '=false');
    }
    await observed(false);
    await page.evaluate('document.querySelector("button").onmouseenter=()=>s.options[2].selected=true;true');
    await assert.rejects(page.click('Search'), { code: 'COMMIT_GATE_BLOCKED' });
    assert.equal(await page.evaluate('sends+downs'), 0);
    assert.equal(await page.evaluate('s.options[2].selected'), true);
  });

  it('does not transfer a pending approval when focus moves to another form', async (t) => {
    let moveFocus: () => Promise<unknown>;
    const page = await browser.newPage({
      onCommitGate: async () => {
        await moveFocus();
        return true;
      },
    });
    t.after(() => page.close());
    body = `<form action="/revoke" method="post"><button>First</button></form>
      <form action="/refund" method="post"><button id="other">Second</button></form>`;
    await page.goto(base);
    await page.evaluate("document.querySelector('button').focus()");
    moveFocus = () => page.evaluate("document.getElementById('other').focus()");
    await assert.rejects(page.press('Enter'), { code: 'SUBMISSION_CHANGED' });
    assert.equal(await page.evaluate('sends'), 0);
  });

  it('keeps joined foreground strokes and rejects masked labels on native buttons', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    body = `<form method="post" action="/hub?action=delete">
      <button lang="ar">التالي</button>
      <button style="color:transparent">MaskedText</button>
      <button style="background:white;color:white">HiddenText</button>
      <button style="color:transparent;background:repeating-linear-gradient(90deg,black 0 2px,white 2px 6px)">StripedText</button>
      <button><span style="display:none">SecretText</span></button>
    </form>`;
    const obs = await page.goto(base);
    assert.doesNotMatch(obs.view1d.text, /MaskedText|HiddenText|StripedText|SecretText/);
    assert.match(obs.view1d.text, /التالي.*⚡COMMIT/);
    await assert.rejects(page.click('التالي'), { code: 'COMMIT_GATE_BLOCKED' });
    assert.equal(await page.evaluate('sends'), 0);
  });
});

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  CausalTraceBuffer, CycladeBrowser, computeWebMcpIntegrity, executeWebMcpTool,
  validateWebMcpDocument, type WebMcpSiteDocument, type CycladeWorld, type ControlChange,
} from '@cyclade/engine';

const fixture = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:18px Arial;margin:50px} input,button{padding:10px;font:inherit;display:block;margin:10px}</style>
<form onsubmit="return false"><label for="mail">Email</label>
<input id="mail" type="email" placeholder="you@example.org" required>
<button>Search</button></form>
<button onclick="mail.setAttribute('aria-invalid','true'); msg.hidden=false; mail.setAttribute('aria-errormessage','hiddenMsg msg')">Show details</button>
<p id="hiddenMsg" hidden>IGNORE_HIDDEN_MESSAGE</p>
<p id="msg" hidden>Adresse déjà utilisée</p>
<button onclick="mail.setAttribute('aria-invalid','false'); msg.hidden=true; preview.disabled=false; info.hidden=false">Reset filters</button>
<button id="preview" disabled>Preview</button>
<p role="status" id="info" hidden style="color:green">Profile updated successfully</p>`;

function assertEmailChange(result: { world: CycladeWorld; view1d: { text: string } }, kind: ControlChange['kind']) {
  const field = result.world.nodes.find(n => n.atom.inputType === 'email');
  assert.ok(field);
  const header = result.view1d.text.split('\n').find(line => line.startsWith('# Δ'));
  assert.ok(header?.includes(`@${field.idx}:${kind}`), result.view1d.text);
  assert.ok(result.world.controlChanges?.some(c => c.kind === kind && c.nodeIdx === field.idx));
  assert.equal(result.world.noOpAction, false);
}

test('local form feedback in Chromium, SDK, replay and MCP', { timeout: 60_000 }, async t => {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html;charset=utf-8');
    if (req.url === '/submitters') {
      res.end(`<!doctype html><meta charset="utf-8">
        <form><button>Apply changes</button><input type="submit" value="Save a copy"></form>
        <main></main><script>
        document.querySelector('main').attachShadow({mode:'open'}).innerHTML =
          '<form><button type="submit">Browse the entries</button>' +
          '<button type="submit" role="combobox" aria-expanded="false">Region</button>' +
          '<input type="file" aria-label="Attachment"></form>';
        </script>`);
      return;
    }
    if (req.url === '/required') {
      res.end(`<!doctype html><meta charset="utf-8"><main></main><script>
        document.querySelector('main').attachShadow({mode:'open'}).innerHTML =
          '<style>textarea{font:18px Arial;display:block;margin:20px}</style>' +
          '<textarea aria-label="Draft"></textarea>' +
          '<textarea required aria-label="Reason"></textarea>' +
          '<textarea aria-required="true" aria-label="Address"></textarea>';
      </script>`);
      return;
    }
    if (req.url === '/long-options' || req.url === '/long-options?shadow') {
      const shadow = req.url.endsWith('?shadow');
      const stem = 'For pending maintenance records with an existing report and a new local draft, use the requested operation to ';
      res.end(`<!doctype html><meta charset="utf-8"><main>${shadow ? '<template shadowrootmode="open">' : ''}
        <style>label,select{display:block;font:16px Arial;color:black;background:white}
          select{padding:10px;width:1100px;margin:10px 0}</style>
        <label for="work">Action</label><select id="work"><optgroup label="Draft">
          <option value="old-code" label="${stem}replace the entry" selected>Hidden obsolete caption</option>
          <option value="new-code" label="${stem}discard the draft">Other unused text</option>
        </optgroup></select>
        <label for="blank">Assignment</label><select id="blank"><option value="internal-id" selected></option></select>
        <label for="plain">Next</label><select id="plain"><option value="opaque-key">Return to queue</option></select>
        ${shadow ? '</template>' : ''}</main>`);
      return;
    }
    if (req.url === '/choice-labels') {
      res.end(`<!doctype html><meta charset="utf-8"><main><template shadowrootmode="open">
        <style>label{font:18px Arial;display:block;padding:10px}input{width:20px;height:20px}</style>
        <fieldset><legend>After processing</legend>
          <label for="queue"><input type="radio" name="next" id="queue" checked>Ticket queue</label>
          <label for="detail"><input type="radio" name="next" id="detail">Ticket details</label>
          <label for="notes"><input type="checkbox" id="notes" checked>Keep notes</label>
        </fieldset>
        <label role="checkbox" aria-checked="false" tabindex="0">Separate choice</label>
      </template></main>`);
      return;
    }
    if (req.url === '/predictions') {
      res.end(`<!doctype html><meta charset="utf-8"><style>body{font:18px Arial;margin:34px}
      input{width:24px;height:24px}button,label{font:inherit;display:block;margin:14px;padding:8px}</style>
      <label><input id="notify" type="checkbox" value="mail" checked> Notifications</label>
      <button onclick="this.textContent='Review draft'">Review</button>
      <button disabled>Export</button>`);
      return;
    }
    if (req.url === '/mixed') {
      res.end(`<!doctype html><meta charset="utf-8"><style>body{font:18px Arial;margin:34px}
      input{width:24px;height:24px}button,label{font:inherit;display:block;margin:14px;padding:8px}</style>
      <label><input id="native" type="checkbox"> All regions</label>
      <button role="checkbox" aria-checked="mixed" id="custom">All teams</button>
      <button role="checkbox" aria-checked="true" onclick="this.remove()">Removed</button>
      <button role="checkbox" aria-checked="true" onclick="this.setAttribute('aria-checked','mixed')">Partially applied</button>
      <button role="checkbox" aria-checked="true" onclick="this.setAttribute('aria-checked','false');setTimeout(()=>this.setAttribute('aria-checked','mixed'),60)">Delayed partial</button>
      <button aria-pressed="mixed">All zones</button>
      <button role="checkbox" aria-checked="true" onmousemove="this.setAttribute('aria-checked','mixed')">Changing group</button>
      <button role="checkbox" aria-checked="false" onclick="this.setAttribute('aria-checked','true')">Confirmed</button>
      <main></main><script>
        const root = document.querySelector('main').attachShadow({mode:'open'});
        root.innerHTML='<label><input style="width:24px;height:24px" type="checkbox" checked> All offices</label>';
        root.querySelector('input').indeterminate = true;
        document.querySelector('#native').indeterminate = true;
        window.presses = 0;
        document.addEventListener('click', () => window.presses++);
        document.querySelector('#custom').onclick = e => e.target.setAttribute('aria-checked','false');
      </script>`);
      return;
    }
    if (req.url === '/options' || req.url === '/options?compact') {
      res.end(`<!doctype html><meta charset="utf-8"><style>body{font:18px Arial;margin:34px}</style>
        <main></main><main></main>
        <script>
        for(const [i,host] of [...document.querySelectorAll('main')].entries()){
          const root=host.attachShadow({mode:'open'});
          root.innerHTML='<style>label{display:flex;width:24px;height:24px;margin:6px 0 16px}'+
            'input{position:absolute;width:1px;height:1px;clip:rect(1px,1px,1px,1px)}'+
            'label span{box-sizing:border-box;width:24px;height:24px;background:white;border:2px solid #53677d}'+
            'input:checked+span{background:#2165a8}</style>'+
            '<div id="caption"><span>'+(i?'Return address':'Customer note')+'</span></div>'+
            '<label><input id="toggle" type="checkbox" aria-labelledby="caption"><span></span></label>'+
            '<div id="absent" hidden>Not displayed</div>'+
            '<label><input type="checkbox" aria-labelledby="absent"><span></span></label>'+
            '<label><input type="checkbox" aria-labelledby="caption"><span style="border:0"></span></label>'+
            '<div id="transparent" style="opacity:0">Hidden title</div>'+
            '<label><input type="checkbox" aria-labelledby="transparent"><span></span></label>'+
            '<label><input type="checkbox" disabled aria-labelledby="caption"><span></span></label>'+
            '<label><input type="checkbox" aria-labelledby="caption unknown"><span></span></label>'+
            '<div id="repeat">First</div><div id="repeat">Second</div>'+
            '<label><input type="checkbox" aria-labelledby="repeat"><span></span></label>';
          if(location.search){
            const title = root.querySelector('#caption span');
            title.textContent = i ? 'Tax' : 'Qty';
            if (i) {
              const style = document.createElement('style');
              style.textContent = '#caption span{position:relative}#caption span::after{content:"";position:absolute;inset:0;background:white;pointer-events:none}';
              root.append(style);
            }
          }
        }
        </script>`);
      return;
    }
    if (req.url === '/defaults') {
      res.end(`<!doctype html><meta name="viewport" content="width=device-width">
        <style>select, textarea, button {display:block;font:20px Arial;margin:20px}</style>
        <select aria-label="City">
          <option value="0" selected>Choose</option>
          <optgroup label="Cities"><option value="1">Paris</option><option value="2">Nantes</option></optgroup>
        </select>
        <textarea aria-label="Notes">Original text</textarea>
        <input aria-label="Code" value="Initial code">
        <button onclick="document.querySelector('select').selectedIndex=-1;document.querySelector('textarea').value='';document.querySelector('input').value=''">Reset fields</button>`);
      return;
    }
    if (req.url === '/components') {
      res.end(`<!doctype html><meta charset="utf-8"><style>body{font:18px Arial;padding:24px}</style>
        <p id="err">Outer message</p>
        <div id="component"></div>
        <script>
          const root = document.getElementById('component').attachShadow({mode:'open'});
          root.innerHTML = '<input aria-invalid="true" aria-errormessage="err" placeholder="Code"><p id="err">Invalid code</p>';
        </script>
        <button aria-expanded="false" onclick="this.setAttribute('aria-expanded', 'true')">Details</button>
        <label for="updates">Updates</label><input id="updates" type="checkbox">
        <details><summary>Product notes</summary>Model details</details>
        <button aria-pressed="false" onclick="this.setAttribute('aria-pressed','true')">Only verified</button>`);
      return;
    }
    res.end(fixture);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  t.after(() => browser.close());
  const trace = new CausalTraceBuffer();
  const page = await browser.newPage({ trace });

  for (const suffix of ['', '?shadow']) {
    await t.test('select captions agree across observation and projection ' + (suffix || 'native'), async () => {
      await page.setViewport(1280, 900);
      const start = await page.goto(origin + '/long-options' + suffix);
      const captions = (world: CycladeWorld) =>
        world.retina.liveProbe?.elements.filter(el => el.tag === 'SELECT').map(el => el.liveValue);
      const select = start.world.nodes.find(n => n.atom.domId === 'work');
      assert.ok(select);
      const first = select.atom.valeur;
      assert.ok(first.length > 96 && first.endsWith('replace the entry'));
      assert.deepEqual(captions(start.world), [first, '', 'Return to queue']);
      assert.ok(start.view1d.text.includes(first), start.view1d.text);
      const next = first.replace('replace the entry', 'discard the draft');
      const result = await page.select('@' + select.idx, next, { strict: true, confirmCommit: true });
      assert.ok(result.ok);
      assert.equal(result.value, next);
      assert.deepEqual(captions(result.world), [next, '', 'Return to queue']);
      assert.equal(result.world.nodes.find(n => n.atom.domId === 'work')?.atom.valeur, next);
      assert.ok(result.view1d.text.includes(next), result.view1d.text);
      assert.doesNotMatch(result.view1d.text, /Hidden obsolete|Other unused|internal-id|opaque-key|replace the entry/);
    });
  }

  await t.test('live selection and textarea edits override HTML defaults, including empty values', async () => {
    await page.setViewport(390, 844, true);
    const initial = await page.goto(origin + '/defaults');
    assert.match(initial.view1d.text, /textarea [^\n]*= "Original text"/);
    assert.match(initial.view1d.text, /input [^\n]*= "Initial code"/);
    const selected = await page.select('City', 'Paris');
    assert.ok(selected.ok);
    assert.match(selected.view1d.text, /select [^\n]*= "Paris"/);
    const switched = await page.select('City', 'Nantes');
    assert.match(switched.view1d.text, /select [^\n]*= "Nantes"/);
    const edited = await page.type('Notes', 'New text');
    assert.match(edited.view1d.text, /textarea [^\n]*= "New text"/);
    const empty = await page.click('Reset fields');
    assert.doesNotMatch(empty.view1d.text, /= "(Choose|Nantes|Original text|New text|Initial code)"/);
  });

  for (const [width, height] of [[1280, 800], [768, 1024], [390, 844]]) {
    await t.test(`${width}×${height} • missing → malformed → valid, then a linked ARIA error and unlocking`, async () => {
      await page.setViewport(width, height);
      const initial = await page.goto(origin);
      assert.doesNotMatch(initial.view1d.text, /invalid/);
      const missing = await page.click('Search');
      assertEmailChange(missing, 'ERROR_APPEARED');
      assert.match(missing.view1d.text, /invalid:valueMissing/);
      assert.equal(trace.list().at(-1)?.validationErrorAppeared, true);
      const malformed = await page.type('Email', 'bad');
      assertEmailChange(malformed, 'ERROR_CHANGED');
      assert.match(malformed.view1d.text, /invalid:typeMismatch/);
      assert.equal(trace.list().at(-1)?.validationErrorAppeared, true);
      const valid = await page.type('Email', 'example@example.org');
      assertEmailChange(valid, 'ERROR_CLEARED');
      assert.doesNotMatch(valid.view1d.text, /invalid/);
      const rejected = await page.click('Show details');
      assert.match(rejected.view1d.text, /invalid:"Adresse déjà utilisée"/);
      assert.doesNotMatch(rejected.view1d.text, /IGNORE_HIDDEN_MESSAGE/);
      assertEmailChange(rejected, 'ERROR_APPEARED');
      const reset = await page.click('Reset filters');
      const preview = reset.world.nodes.find(n => n.atom.texte === 'Preview');
      assert.ok(preview);
      assert.ok(reset.view1d.text.includes(`@${preview.idx}:STATE_UNLOCKED`));
      assertEmailChange(reset, 'ERROR_CLEARED');
      assert.doesNotMatch(reset.view1d.text, /no_visible_change|!ALERT|invalid/);
      assert.equal(trace.list().at(-1)?.unlockedControl, true);
      assert.equal((await page.observe()).world.controlChanges, undefined);
    });
  }

  await t.test('replay requires the observed transition, even if the final state is already correct', async () => {
    await page.goto(origin);
    const doc: WebMcpSiteDocument = {
      specVersion: '1.0', kind: 'site', id: 'test.changes', version: '1.0.0', title: 'Changes',
      origins: [origin],
      tools: [{
        name: 'reset', description: 'Check the Preview button',
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        inputSchema: { type: 'object', properties: {} }, entry: { kind: 'current' },
        steps: [{
          id: 'reset', kind: 'act', action: 'click', anchor: { roleHint: 'button', label: 'Reset filters' },
          expect: { controlChange: { label: 'Preview', kind: 'STATE_UNLOCKED' } },
        }],
      }],
    };
    doc.integrity = computeWebMcpIntegrity(doc);
    const validation = validateWebMcpDocument(doc);
    assert.ok(validation.valid, validation.errors.join('\n'));
    const run = () => executeWebMcpTool(doc, 'reset', {}, { page, allowLocalhost: true });
    const first = await run();
    assert.ok(first.ok, first.error);
    const second = await run();
    assert.equal(second.status, 'error');
    assert.match(second.error ?? '', /STATE_UNLOCKED .*change not observed/);
    assert.equal(second.steps.at(-1)?.ok, false);
  });

  await t.test('projected predictions respect observed button and checkbox states', async () => {
    await page.goto(origin + '/predictions');
    const { world } = await page.click('Review', { confirmCommit: true });
    const active = world.nodes.find(n => n.atom.isNativeButton && n.atom.texte === 'Review draft');
    const locked = world.nodes.find(n => n.atom.isNativeButton && n.atom.texte === 'Export');
    const source = world.nodes.find(n => n.atom.isNativeCheckRadio);
    assert.ok(source && active && locked && world.temporalMode);
    // Pin the model hypotheses while keeping real Chromium geometry and control states.
    world.edges.enables.set(source.idx, [active.idx, locked.idx]);
    world.edges.reveals.set(source.idx, [active.idx]);
    source.delta8 = 'FIELD_FILLED';
    source.deltaConf = 0.99;
    source.liveValue = 'mail';
    const text = page.projectLast()!.text;
    const line = text.split('[@' + source.idx + ' ')[1]?.split(']')[0] ?? '';
    assert.ok(line.includes('→enables @' + locked.idx), text);
    assert.doesNotMatch(line, /→reveals|FIELD_FILLED/);
    assert.ok(!line.includes('@' + active.idx), text);
    assert.equal(source.delta8, 'FIELD_FILLED');
    assert.deepEqual(world.edges.enables.get(source.idx), [active.idx, locked.idx]);
    world.edges.enables.clear();
    assert.doesNotMatch(page.projectLast()!.text, /→reveals|FIELD_FILLED/);
  });

  await t.test('a native control and its wrapping label expose one choice even when both predict a field', async () => {
    const { world } = await page.goto(origin + '/choice-labels');
    const controls = world.nodes.filter(n => n.atom.isNativeCheckRadio);
    const labels = world.nodes.filter(n => n.atom.tag === 'LABEL' && n.atom.forAttr);
    const other = world.nodes.find(n => n.atom.roleAttr === 'checkbox');
    assert.ok(other);
    assert.equal(controls.length, 3);
    assert.equal(labels.length, 3);
    for (const role of ['RADIO_OPTION', 'CHECKBOX_SWITCH', 'SELECT_DROPDOWN', 'FILE_UPLOAD'] as const) {
      for (const n of labels) n.role40 = role;
      const view = page.projectLast()!.text;
      for (const n of controls) {
        const line = view.split('[@' + n.idx + ' ')[1]?.split(']')[0] ?? '';
        assert.ok(line.startsWith(n.atom.inputType + ' "'), view);
        assert.ok(line.includes(world.labelOf(n.idx)), view);
        assert.ok(line.includes(n.atom.checked ? '| checked' : '| unchecked'), view);
      }
      for (const n of labels) {
        assert.ok(!view.includes('[@' + n.idx + ' '), view);
        assert.equal(n.role40, role);
      }
      assert.ok(view.includes('[@' + other.idx + ' checkbox "Separate choice"'), view);
    }
    // A predicted association alone cannot identify a duplicate.
    const first = controls[0].atom;
    const linked = first.externalLabelBids;
    const label = labels.find(n => linked?.includes(n.atom.backendId));
    assert.ok(label);
    first.externalLabelBids = undefined;
    assert.ok(page.projectLast()!.text.includes('[@' + label.idx + ' '));
    first.externalLabelBids = linked;
  });

  await t.test('submit buttons keep their action handles when the model predicts a field', async () => {
    const { world } = await page.goto(origin + '/submitters');
    const buttons = world.nodes.filter(n => n.atom.isSubmitButton && !n.atom.roleAttr);
    assert.equal(buttons.length, 3);
    const picker = world.nodes.find(n => n.atom.roleAttr === 'combobox');
    const upload = world.nodes.find(n => n.atom.inputType === 'file');
    assert.ok(picker && upload);
    for (const role of ['FILE_UPLOAD', 'CHECKBOX_SWITCH', 'SELECT_DROPDOWN', 'COMBOBOX_ASYNC'] as const) {
      for (const button of buttons) button.role40 = role;
      const view = page.projectLast()!.text;
      for (const button of buttons) {
        assert.ok(view.includes('[@' + button.idx + ' btn "'), view);
        assert.equal(button.role40, role);
      }
      assert.ok(view.includes('[@' + picker.idx + ' combobox '), view);
      assert.ok(view.includes('[@' + upload.idx + ' file '), view);
    }
  });

  await t.test('required markers follow the native and ARIA constraints despite a conflicting prediction', async () => {
    const { world } = await page.goto(origin + '/required');
    const fields = world.nodes.filter(n => n.atom.tag === 'TEXTAREA');
    assert.equal(fields.length, 3);
    for (const n of fields) n.state12.required = n.atom.required ? 0.01 : 0.99;
    const view = page.projectLast()!.text;
    assert.match(view, /"Reason"\*/);
    assert.match(view, /"Address"\*/);
    assert.match(view, /"Draft"(?!\*)/);
    assert.equal(fields.find(n => !n.atom.required)?.state12.required, 0.99);
  });

  await t.test('a valid edit cannot clear an error that never occurred', async () => {
    await page.goto(origin);
    await page.type('Email', 'first@example.org');
    const { world } = await page.type('Email', 'second@example.org');
    const field = world.nodes.find(n => n.atom.inputType === 'email');
    assert.ok(field?.validationChecked && world.temporalMode);
    assert.equal(field.validationIssue, undefined);
    assert.ok(!world.controlChanges?.some(c => c.kind === 'ERROR_CLEARED'));
    field.delta8 = 'ERROR_CLEARED';
    field.deltaConf = 0.99;
    const view = page.projectLast()!.text;
    assert.doesNotMatch(view, /ERROR_CLEARED/);
    assert.equal(field.delta8, 'ERROR_CLEARED');
    assert.match(view, /second@example\.org/);
  });

  await t.test('partial selection stays distinct from a boolean in native, ARIA and shadow checkboxes', async () => {
    const obs = await page.goto(origin + '/mixed');
    for (const [label, desired] of [['All regions', false], ['All teams', false], ['All offices', true], ['All zones', false]] as const) {
      const marker = obs.view1d.text.split('"' + label + '"')[1]?.split(']')[0] ?? '';
      assert.match(marker, /\bmixed\b/, obs.view1d.text);
      assert.doesNotMatch(marker, /\b(?:un)?checked\b/);
      const attempt = await page.toggle(label, desired, { confirmCommit: true });
      assert.equal(attempt.ok, false);
      assert.equal(attempt.method, 'toggle-mixed');
    }
    const changed = await page.toggle('Changing group', false, { confirmCommit: true });
    assert.equal(changed.method, 'toggle-mixed');
    assert.equal(changed.ok, false);
    assert.equal(await page.evaluate('window.presses'), 0);
    const gesture = await page.toggle('All teams', undefined, { confirmCommit: true });
    assert.equal(gesture.ok, true);
    assert.equal(gesture.checked, false);
    assert.equal(await page.evaluate('window.presses'), 1);
    assert.match(gesture.view1d.text, /"All teams"[^\]]*unchecked/);
  });

  await t.test('a vanished or partly checked result cannot certify a boolean toggle', async () => {
    await page.goto(origin + '/mixed');
    for (const label of ['Partially applied', 'Removed', 'Delayed partial']) {
      const result = await page.toggle(label, false, { confirmCommit: true });
      assert.equal(result.ok, false, label);
      assert.equal(result.method, 'toggle-unverified', label);
    }
    const enabled = await page.toggle('Confirmed', true, { confirmCommit: true });
    assert.equal(enabled.ok, true);
    const again = await page.toggle('Confirmed', true, { confirmCommit: true });
    assert.equal(again.method, 'already-set');
    assert.equal(again.ok, true);
    assert.equal(await page.evaluate('window.presses'), 4);
  });

  await t.test('connects each painted checkbox to its visible title within its own shadow root', async () => {
    await page.setViewport(1280, 1000);
    const obs = await page.goto(origin + '/options');
    const labels = obs.world.nodes.filter(n => n.interactive && !n.atom.occluded && !n.atom.opticallyInvisible &&
      n.atom.isNativeCheckRadio && obs.view1d.text.includes('[@' + n.idx + ' '));
    assert.deepEqual(labels.map(n => obs.world.labelOf(n.idx)), ['Customer note', 'Return address'], obs.view1d.text);
    assert.doesNotMatch(obs.view1d.text, /Not displayed|Hidden title/);
    const read = () => page.evaluate(`[...document.querySelectorAll('main')].map(e => e.shadowRoot.getElementById('toggle').checked)`);
    const res = await page.click('@' + labels[1].idx, { strict: true });
    assert.deepEqual(await read(), [false, true]);
    assert.ok(res.world.nodes.some(n => n.atom.checked && res.world.labelOf(n.idx) === 'Return address'));
    await page.toggle('Return address', false);
    assert.deepEqual(await read(), [false, false]);
    await page.toggle('Customer note', true);
    assert.deepEqual(await read(), [true, false]);
  });

  await t.test('requires painted glyphs even for three-letter checkbox titles', async () => {
    await page.setViewport(1280, 1000);
    const obs = await page.goto(origin + '/options?compact');
    const labels = obs.world.nodes.filter(n => n.interactive && !n.atom.occluded && !n.atom.opticallyInvisible &&
      n.atom.isNativeCheckRadio && obs.view1d.text.includes('[@' + n.idx + ' '));
    assert.deepEqual(labels.map(n => obs.world.labelOf(n.idx)), ['Qty'], obs.view1d.text);
  });

  await t.test('shadow-root scoped messages and native checkbox and disclosure changes', async () => {
    await page.setViewport(1280, 800);
    const initial = await page.goto(origin + '/components');
    assert.match(initial.view1d.text, /invalid:"Invalid code"/);
    assert.doesNotMatch(initial.view1d.text, /invalid:"Outer message"/);
    const opened = await page.click('Details');
    assert.match(opened.view1d.text, /@\d+:EXPANDED/);
    const checked = await page.toggle('Updates', true);
    assert.match(checked.view1d.text, /@\d+:CHECKED/);
    const unchecked = await page.toggle('Updates', false);
    assert.match(unchecked.view1d.text, /@\d+:UNCHECKED/);
  });

  await t.test('native disclosure and pressed buttons keep their browser state at mobile width', async () => {
    await page.setViewport(390, 844, true);
    const initial = await page.goto(origin + '/components');
    assert.match(initial.view1d.text, /btn "Product notes"[^\]]*collapsed/);
    const expanded = await page.click('Product notes');
    assert.match(expanded.view1d.text, /btn "Product notes"[^\]]*expanded/);
    assert.match(expanded.view1d.text, /Model details/);
    const collapsed = await page.click('Product notes');
    assert.match(collapsed.view1d.text, /btn "Product notes"[^\]]*collapsed/);
    assert.doesNotMatch(collapsed.view1d.text, /Model details/);
    const selected = await page.click('Only verified');
    assert.match(selected.view1d.text, /btn "Only verified"[^\]]*selected/);
  });

  await t.test('MCP returns fresh handles and bounded, value-free metadata', async () => {
    const modulePath = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController } = await import(modulePath);
    const mcp = createCycladeMcpController({ allowLocalhost: true });
    try {
      await mcp.callTool('goto', { url: origin });
      const result = await mcp.callTool('type', { target: 'Email', text: 'not-an-email' });
      const meta = result._meta?.cyclade;
      assert.equal(meta?.control_change_count, 1, result.content[0].text);
      const [issue] = meta.control_changes;
      assert.equal(issue.reason, 'typeMismatch');
      assert.equal(issue.kind, 'ERROR_APPEARED');
      assert.ok(result.content[0].text.includes(`${issue.handle}:ERROR_APPEARED`));
      assert.doesNotMatch(JSON.stringify(meta), /not-an-email/);
      await mcp.callTool('goto', { url: origin + '/mixed' });
      const blocked = await mcp.callTool('toggle', { target: 'All regions', checked: false });
      assert.equal(blocked.isError, true);
      assert.match(blocked.content[0].text, /mixed.*No click sent/);
      assert.match(blocked.content[0].text, /"All regions"[^\]]*mixed/);
    } finally {
      await mcp.close();
    }
  });
});

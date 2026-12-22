import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { CycladeBrowser, computeWebMcpIntegrity, executeWebMcpTool, type WebMcpSiteDocument } from '@cyclade/engine';

const fixture = `<!doctype html><meta charset="utf-8">
<style>body{font:18px Arial;margin:40px}input,button,select{margin:8px;padding:8px;font:inherit}</style>
<div><button onclick="result.textContent='DAY_TWO'">2</button><button>12</button><button>Other</button>
<button onclick="result.textContent='TOKYO'">東京</button><button>大阪</button></div>
<p id="result">Ready</p>
<label for="code">Code</label><input id="code" oninput="this.value='REWRITTEN'"
 onkeydown="if(event.key==='Enter')result.textContent='SUBMITTED'">
<label for="alias">Alias</label><input id="alias" value="Original"><br>
<label for="city">City</label><select id="city" onchange="result.textContent='CHOICE_'+this.selectedIndex">
<option></option><option selected>Nice</option><option value="fr">Paris centre</option>
<option value="fr">Paris sud</option><option disabled>Lyon</option><optgroup disabled label="Other"><option>Rome</option></optgroup>
<option>Paris</option></select>
<label for="locked">Locked</label><select id="locked" onchange="this.selectedIndex=0"><option>A</option><option>B</option></select>
<div><label for="airport">Airport</label><input role="combobox" id="airport" aria-controls="airports">
<ul id="airports" role="listbox"><li role="option" onclick="this.setAttribute('aria-selected','true')">London Heathrow</li><li role="option">London Gatwick</li></ul></div>
<ul role="listbox"><li role="option" onclick="result.textContent='WRONG_LIST'">Missing</li></ul>
<button disabled>Unavailable</button>
<label for="invoice">Attach invoice</label>
<input id="invoice" type="file" hidden onchange="result.textContent='ATTACHED'">
<label for="level">Level</label><input id="level" type="range" min="0" max="10" step="2">
<div role="textbox" contenteditable="true" style="white-space:pre-wrap" aria-label="Notes">Start</div>`;

const delayedList = `<!doctype html><meta charset="utf-8">
<label for="query">State</label>
<input role="combobox" id="query" aria-controls="choices">
<ul id="choices" role="listbox"></ul>
<ul role="listbox"><li role="option" onclick="log.textContent='WRONG_LIST'">California</li></ul>
<p id="log">Waiting</p>
<script>
  const list = document.querySelector('#choices');
  const log = document.querySelector('#log');
  let clicks = 0;
  document.querySelector('#query').oninput = e => {
    if (e.target.value !== 'California') return;
    const option = document.createElement('li');
    option.role = 'option';
    option.textContent = e.target.value;
    option.onclick = () => {
      log.textContent = 'Clicked ' + (++clicks);
      setTimeout(() => option.setAttribute('aria-selected', 'true'), 180);
    };
    list.setAttribute('aria-busy', 'true');
    if (location.search === '?changed') setTimeout(() => { e.target.value = 'Nevada'; }, 200);
    if (location.search === '?stale') {
      const stale = option.cloneNode(true);
      stale.onclick = () => { log.textContent = 'STALE'; ++clicks; };
      list.replaceChildren(stale);
    }
    setTimeout(() => {
      list.replaceChildren(option);
      list.setAttribute('aria-busy', 'false');
    }, 650);
  };
</script>`;

const delayedDismiss = `<!doctype html><meta charset="utf-8">
<a href="#region" id="link">Choose region</a>
<section id="region" style="margin-top:980px;min-height:1100px">
  <label for="q">Region</label>
  <input id="q" role="combobox" aria-controls="areas" aria-expanded="false" aria-autocomplete="list">
  <ul id="areas" role="listbox" hidden><li role="option">Quebec</li></ul>
</section>
<script>
  window.records = [];
  const q = document.getElementById('q');
  const list = document.getElementById('areas');
  function show(open) {
    list.hidden = !open;
    q.setAttribute('aria-expanded', String(open));
  }
  document.getElementById('link').onpointerup = () => setTimeout(() => {
    records.push('dismiss');
    show(false);
  }, 400);
  q.oninput = () => {
    if (q.value === 'Quebec') { records.push('typed'); show(true); }
  };
  list.firstElementChild.onclick = () => { records.push('chosen'); show(false); };
</script>`;

test('real controls report the observed outcome', { timeout: 60_000 }, async t => {
  const server = createServer((req, res) => res.end(
    req.url === '/dismiss' ? delayedDismiss : req.url?.startsWith('/list') ? delayedList : fixture));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port;
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();

  await t.test('numeric and multilingual button labels', async () => {
    await page.goto(url);
    assert.match((await page.click('2')).view1d.text, /DAY_TWO/);
    assert.match((await page.click('東京')).view1d.text, /TOKYO/);
    await assert.rejects(page.scroll('down', { target: '@9999' }), /scroll target not found/);
  });
  await t.test('incomplete replay labels stop before any click', async () => {
    await page.goto(url);
    const doc: WebMcpSiteDocument = {
      specVersion: '1.0', kind: 'site', id: 'test.precision', version: '1.0.0', title: 'Target precision',
      origins: [url],
      tools: [{
        name: 'choose', description: 'Pick a city',
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        inputSchema: { type: 'object', properties: { suffix: { type: 'string' } } }, entry: { kind: 'current' },
        steps: [{ id: 'choose', kind: 'act', action: 'click', anchor: { roleHint: 'button', label: '東京 {{input.suffix}}' } }],
      }],
    };
    doc.integrity = computeWebMcpIntegrity(doc);
    const result = await executeWebMcpTool(doc, 'choose', {}, { page, allowLocalhost: true });
    assert.equal(result.status, 'error');
    assert.match(result.error ?? '', /Missing target input: suffix/);
    assert.doesNotMatch((await page.observe()).view1d.text, /TOKYO/);
  });
  await t.test('file upload requires a matching field or its associated trigger', async () => {
    await page.goto(url);
    const file = 'tests/e2e/precision.e2e.test.ts';
    for (const target of ['@9999', 'Missing attachment', 'Other']) {
      await assert.rejects(page.upload(target, file), { code: 'TARGET_NOT_FOUND' });
    }
    assert.doesNotMatch((await page.observe()).view1d.text, /ATTACHED/);
    assert.match((await page.upload('Attach invoice', file)).view1d.text, /ATTACHED/);
  });
  await t.test('rewritten input suppresses Enter, ordinary input and explicit clearing succeed', async () => {
    await page.goto(url);
    const rejected = await page.type('Code', 'requested', { submit: true });
    assert.equal(rejected.ok, false);
    assert.doesNotMatch(rejected.view1d.text, /SUBMITTED/);
    assert.equal((await page.type('Alias', '京都')).ok, true);
    assert.equal((await page.type('Alias', '')).ok, true);
  });
  await t.test('a delayed write on blur cannot be reported as a successful fill', async () => {
    await page.goto(url);
    await page.evaluate(`(() => {
      const field = document.getElementById('alias');
      window.blurs = 0;
      field.onblur = () => {
        window.blurs++;
        setTimeout(() => { field.value = 'Changed by app'; }, 46);
      };
    })()`);
    const fill = await page.type('Alias', 'Requested', { blur: true });
    assert.equal(fill.ok, false);
    assert.equal(fill.value, '');
    assert.equal(fill.blocked, 'value_changed');
    assert.deepEqual(await page.evaluate('[window.blurs, document.getElementById("alias").value]'), [1, 'Changed by app']);
  });
  await t.test('unknown, ambiguous or disabled options leave the selection untouched', async () => {
    await page.goto(url);
    for (const option of ['Missing', 'Par', 'fr', 'Lyon', 'Rome', '']) {
      const result = await page.select('City', option);
      assert.equal(result.ok, false, option);
      assert.doesNotMatch(result.view1d.text, /CHOICE_/);
    }
    assert.match((await page.select('City', 'Paris sud')).view1d.text, /CHOICE_3/);
    assert.match((await page.select('City', 'Paris')).view1d.text, /CHOICE_6/);
    assert.match((await page.select('City', 'centre')).view1d.text, /CHOICE_2/);
    assert.equal((await page.select('Locked', 'B')).ok, false);
  });
  await t.test('source text in an editor cannot receive a field fill', async () => {
    await page.goto(url);
    await page.evaluate(`(() => {
      document.body.innerHTML = '<div role="textbox" contenteditable="true"><div>Your first name:</div><div>Example</div></div>' +
        '<div role="textbox" id="static">Display only</div><input id="other" value="Keep">';
      document.getElementById('other').focus();
    })()`);
    const snapshot = await page.observe();
    const line = snapshot.world.nodes.find(n => n.atom.texte === 'Your first name:');
    assert.ok(line);
    assert.doesNotMatch(snapshot.view1d.text, /\[@\d+ input "Your first name:"/);
    await assert.rejects(page.type(line.idx, 'Replacement'), { code: 'TARGET_NOT_FOUND' });
    await assert.rejects(page.type('Your first name:', 'Replacement'), { code: 'TARGET_NOT_FOUND' });
    const display = snapshot.world.nodes.find(n => n.atom.domId === 'static');
    assert.ok(display);
    const result = await page.type(display.idx, 'Replacement');
    assert.equal(result.ok, false);
    assert.equal(result.blocked, 'not_editable');
    assert.deepEqual(await page.evaluate('[document.body.firstChild.textContent, document.getElementById("other").value]'),
      ['Your first name:Example', 'Keep']);
  });
  await t.test('a clipped editor never clicks an overlapping control or writes after focus moves', async () => {
    await page.goto(url);
    await page.evaluate(`(() => {
      document.body.innerHTML = '<div class="CodeMirror" style="position:relative;width:480px;height:120px">' +
        '<div style="overflow:hidden;width:3px;height:0"><textarea aria-label="Draft" style="width:420px;height:18px">Original</textarea></div>' +
        '<pre>Original</pre></div><input id="neighbor" value="Keep">';
    })()`);
    const snapshot = await page.observe();
    const field = snapshot.world.nodes.find(n => n.atom.tag === 'TEXTAREA');
    assert.ok(field);
    await page.evaluate(`(() => {
      const cover = document.createElement('button');
      cover.id = 'cover';
      cover.style = 'position:fixed;inset:0;z-index:1000';
      cover.onclick = () => { window.clicked = true };
      document.body.append(cover);
    })()`);
    const covered = await page.type(field.idx, 'Must never appear');
    assert.equal(covered.ok, false);
    assert.equal(await page.evaluate('!!window.clicked'), false);
    await page.evaluate(`(() => {
      document.getElementById('cover').remove();
      document.querySelector('textarea').onfocus = () => document.getElementById('neighbor').focus();
    })()`);
    await page.observe();
    const lost = await page.type('Draft', 'Must never appear');
    assert.equal(lost.ok, false);
    assert.equal(lost.method, 'virtual-editor-focus-lost');
    assert.deepEqual(await page.evaluate('[document.querySelector("textarea").value, document.getElementById("neighbor").value]'),
      ['Original', 'Keep']);
  });
  await t.test('typing a search into a combobox does not prove a selection', async () => {
    await page.goto(url);
    assert.equal((await page.select('Airport', 'London')).ok, false);
    const missing = await page.select('Airport', 'Missing');
    assert.equal(missing.ok, false);
    assert.doesNotMatch(missing.view1d.text, /WRONG_LIST/);
    assert.equal((await page.select('Airport', 'Gatwick')).ok, false);
    assert.equal((await page.select('Airport', 'Heathrow')).ok, true);
  });
  await t.test('wait for the controlled list and its selection without clicking twice or using a stale option', async () => {
    for (const suffix of ['', '?stale']) {
      await page.goto(url + '/list' + suffix);
      const selected = await page.select('State', 'California');
      assert.equal(selected.ok, true, selected.view1d.text);
      assert.equal(selected.value, 'California');
      assert.match(selected.view1d.text, /Clicked 1/);
      assert.doesNotMatch(selected.view1d.text, /WRONG_LIST|STALE/);
    }
    await page.goto(url + '/list?changed');
    const changed = await page.select('State', 'California');
    assert.equal(changed.ok, false);
    assert.doesNotMatch(changed.view1d.text, /Clicked|WRONG_LIST|STALE/);
  });
  await t.test('an outside click can still dismiss a newly opened combobox after an in-page jump', async () => {
    await page.goto(url + '/dismiss');
    await page.click('Choose region');
    const result = await page.select('Region', 'Quebec');
    assert.equal(result.ok, true);
    assert.equal(result.value, 'Quebec');
    assert.deepEqual(await page.evaluate('window.records'), ['dismiss', 'typed', 'chosen']);
  });
  await t.test('sliders report unreachable values and editable text preserves whitespace', async () => {
    await page.goto(url);
    assert.equal((await page.type('Level', '3')).ok, false);
    assert.equal((await page.type('Level', '6')).ok, true);
    const editor = page.world!.nodes.find(n => n.atom.roleAttr === 'textbox');
    assert.ok(editor);
    const notes = 'First  line\n    Second line';
    const result = await page.type(editor.idx, notes);
    assert.equal(result.value, notes);
    assert.equal(result.ok, true);
  });
  await t.test('MCP distinguishes failed operations and missing arguments from deliberate clearing', async () => {
    const modulePath = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController } = await import(modulePath);
    const mcp = createCycladeMcpController({ allowLocalhost: true });
    try {
      await mcp.callTool('goto', { url });
      assert.equal((await mcp.callTool('press', {})).isError, true);
      assert.equal((await mcp.callTool('type', { target: 'Alias', text: 'value', submit: 'false' })).isError, true);
      assert.equal((await mcp.callTool('click', { target: 'Unavailable' })).isError, true);
      assert.equal((await mcp.callTool('type', { target: 'Alias' })).isError, true);
      assert.equal((await mcp.callTool('type', { target: 'Alias', text: '' })).isError, false);
      const rejected = await mcp.callTool('type', { target: 'Code', text: 'requested', submit: true });
      assert.equal(rejected.isError, true);
      assert.doesNotMatch(rejected.content[0].text, /SUBMITTED/);
      assert.equal((await mcp.callTool('select', { target: 'City', option: 'Missing' })).isError, true);
    } finally {
      await mcp.close();
    }
  });
});

test('select controls with native, ARIA and distributed options', { timeout: 60000 }, async (t) => {
  const app = createServer((_, res) => res.end(`<!doctype html><meta charset="utf-8">
    <style>body{font:18px Arial}</style>
    <div id="outside" role="listbox"><div role="option">London</div></div>
    <main></main><script>
    window.events=[];
    const outer=document.querySelector('main').attachShadow({mode:'open'});
    window.boxes=[];
    function add(label){
      const host=outer.appendChild(document.createElement('div'));
      const r=host.attachShadow({mode:'open'});
      r.innerHTML='<style>input{display:block;font:18px Arial;margin-bottom:16px}</style>'+
        '<span id="label">'+label+'</span>'+
        '<input role="combobox" readonly aria-controls="outside" aria-labelledby="label" aria-expanded="false" value="Paris">'+
        '<section hidden role="listbox" id="outside"><slot></slot></section>';
      const input=r.querySelector('input'), list=r.querySelector('section');
      host.innerHTML='<div role="option">London</div><div role="option">Lyon</div>';
      boxes.push({host,input,list,r});
      input.onclick=()=>{events.push(label+':open');list.hidden=false;input.setAttribute('aria-expanded','true')};
      input.onbeforeinput=()=>events.push('typed');
      list.onmouseup=e=>{
        events.push(label+':'+e.target.textContent+':'+e.isTrusted);
        input.value=e.target.textContent;
        e.target.setAttribute('aria-selected','true');
        input.setAttribute('aria-expanded','false');list.hidden=true;
      }
    }
    add('Destination'); add('Origin');
    document.querySelector('#outside').onmouseup=()=>events.push('wrong owner');
    document.querySelector('#outside').onclick=()=>events.push('wrong click');
    </script>`));
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => app.close());
  const addr = app.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port + '/';
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const state = () => page.evaluate('[boxes.map(b=>b.input.value),events]');
  for (const exact of [true,false]) {
    await t.test('a newly opened list never substitutes a partial match for a delayed choice, exact=' + exact, async () => {
      await page.goto(url);
      await page.evaluate(`(() => {
        const {host,input,list}=boxes[1];
        host.firstElementChild.textContent='London East';
        const second=host.lastElementChild;
        second.textContent='London';
        second.style.opacity='0';
        input.addEventListener('click',()=>{
          if (${exact}) setTimeout(()=>second.style.opacity='1',280);
        });
      })()`);
      await page.observe();
      const result = await page.select('Origin','London',{ strict:true });
      assert.equal(result.ok, exact);
      assert.deepEqual(await state(), exact
        ? [['Paris','London'], ['Origin:open','Origin:London:true']]
        : [['Paris','Paris'], ['Origin:open']]);
    });
  }
  await t.test('reused ARIA names resolve in their own nested tree and selection is a trusted gesture', async () => {
    const { world } = await page.goto(url);
    const fields = world.nodes.filter(n => n.atom.roleAttr === 'combobox');
    assert.deepEqual(fields.map(n => world.labelOf(n.idx)), ['Destination', 'Origin']);
    const result = await page.select('Origin', 'London', { strict: true });
    assert.equal(result.ok, true);
    assert.equal(result.value, 'London');
    assert.deepEqual(await state(), [['Paris','London'], ['Origin:open','Origin:London:true']]);
  });
  await t.test('do not reopen an expanded list, including a multiple-part visible caption', async () => {
    await page.goto(url);
    await page.evaluate(`(() => {
      const {r,input}=boxes[1];
      r.querySelector('span').insertAdjacentHTML('beforebegin','<span id="prefix">Flight </span>');
      input.setAttribute('aria-labelledby','prefix label');input.click();
    })()`);
    const {world}=await page.observe();
    const fields=world.nodes.filter(n=>n.atom.roleAttr==='combobox');
    assert.equal(world.labelOf(fields[1].idx),'Flight Origin');
    const result = await page.select(fields[1].idx, 'Lyon');
    assert.equal(result.ok,true);
    assert.deepEqual(await state(), [['Paris','Lyon'], ['Origin:open','Origin:Lyon:true']]);
  });
  for (const [mode, change] of Object.entries({
    disabled: "host.firstElementChild.setAttribute('aria-disabled','true')",
    duplicate: "host.append(host.firstElementChild.cloneNode(true))",
    missing: "list.remove()",
    ambiguousOwner: "r.append(list.cloneNode(true))",
    busy: "list.setAttribute('aria-busy','true')",
    hidden: "host.firstElementChild.style.opacity='0'",
    changed: "host.firstElementChild.onmouseenter=e=>e.target.textContent='Other'",
    declared: "host.firstElementChild.setAttribute('hx-post','/write')",
    multi: "list.setAttribute('aria-multiselectable','true')",
    remounted: "host.firstElementChild.onmouseenter=e=>e.target.replaceWith(e.target.cloneNode(true))",
    switched: "host.firstElementChild.onmouseenter=()=>input.setAttribute('aria-controls','other')",
  })) {
    await t.test('never select another option when ' + mode, async () => {
      await page.goto(url);
      await page.evaluate('(()=>{const {host,r,list,input}=boxes[1];'+change+'})()');
      const {world}=await page.observe();
      const fields=world.nodes.filter(n=>n.atom.roleAttr==='combobox');
      const result = await page.select(fields[1].idx,'London');
      assert.equal(result.ok,false);
      assert.deepEqual(await page.evaluate('boxes.map(b=>b.input.value)'),['Paris','Paris']);
      assert.deepEqual(await page.evaluate('events.filter(e=>e!=="Origin:open")'),[]);
    });
  }
  await t.test('closing a menu does not by itself prove a selection', async () => {
    await page.goto(url);
    await page.evaluate(`(() => {
      const {input,list}=boxes[1];
      list.onmouseup=()=>{events.push('closed');list.hidden=true;input.setAttribute('aria-expanded','false')};
    })()`);
    const fields=page.world!.nodes.filter(n=>n.atom.roleAttr==='combobox');
    assert.equal((await page.select(fields[1].idx,'London')).ok,false);
    assert.deepEqual(await state(), [['Paris','Paris'], ['Origin:open','closed']]);
  });
  const replaceBody = async (fixture: string) => {
    await page.goto(url);
    await page.evaluate('(() => {' + fixture + '})()');
    return page.observe();
  };
  await t.test('a portal can mask the background while its own labelled trigger remains mounted', async () => {
    const view = await replaceBody(`
      document.body.innerHTML='<main><label id="name">Origin</label>'+
        '<button type="button" role="combobox" id="trigger" aria-labelledby="name trigger" aria-expanded="false">Paris</button></main>'+
        '<div id="cities" role="listbox" hidden><div role="option">London</div></div>';
      const field=document.querySelector('button'), popup=document.querySelector('#cities');
      field.onclick=()=>{
        field.parentElement.setAttribute('aria-hidden','true');
        field.setAttribute('aria-expanded','true');
        field.setAttribute('aria-controls','cities');
        popup.hidden=false;
      };
      popup.onmouseup=e=>{
        field.parentElement.removeAttribute('aria-hidden');
        field.setAttribute('aria-expanded','false');
        popup.hidden=true;
        field.textContent=e.target.textContent;
        events.push(e.isTrusted);
      };
    `);
    assert.match(view.view1d.text, /combobox "Origin" = "Paris"/);
    const chosen = await page.select('Origin', 'London', { strict: true });
    assert.equal(chosen.ok, true);
    assert.match(chosen.view1d.text, /combobox "Origin" = "London"/);
    assert.deepEqual(await page.evaluate('events'), [true]);
  });
  await t.test('a searchable current value is not cleared before opening its list', async () => {
    await replaceBody(`
      document.body.innerHTML='<label for="field">Origin</label>'+
        '<input id="field" role="combobox" aria-expanded="false" aria-autocomplete="list" value="Paris">'+
        '<div id="cities" role="listbox" hidden><div role="option">London</div></div>';
      const field=document.querySelector('input'), popup=document.querySelector('#cities');
      field.oninput=()=>events.push('typed');
      field.onclick=()=>{
        field.setAttribute('aria-expanded','true');field.setAttribute('aria-controls','cities');
        popup.hidden=false;
      };
      popup.onmouseup=e=>{
        field.setAttribute('aria-expanded','false');popup.hidden=true;
        field.value=e.target.textContent;events.push(field.value);
      };
    `);
    assert.equal((await page.select('Origin', 'London', { strict: true })).ok, true);
    assert.deepEqual(await page.evaluate('events'), ['London']);
  });
  for (const replaceOwner of [false,true]) {
    await t.test('only a painted value can open its original non-editable picker, replaced=' + replaceOwner, async () => {
      const view = await replaceBody(`
        document.body.innerHTML='<label for="state">Origin</label>'+
          '<div><div style="font:18px Arial;cursor:pointer;width:220px">Paris</div>'+
          '<input id="state" role="combobox" inputmode="none" aria-readonly="true" aria-haspopup="true" aria-expanded="false" '+
          'style="position:absolute;left:-100px;width:0.01px;height:1px;padding:0;border:0"></div>'+
          '<div id="cities" role="listbox" hidden><div role="option">London</div></div>';
        const field=document.querySelector('input'), popup=document.querySelector('#cities');
        const painted=field.previousElementSibling;
        field.onclick=field.oninput=()=>events.push('hidden field');
        painted.onclick=()=>{
          events.push('open');
          field.setAttribute('aria-expanded','true');field.setAttribute('aria-controls','cities');
          popup.hidden=false;
        };
        popup.onmouseup=e=>{
          field.setAttribute('aria-expanded','false');popup.hidden=true;
          painted.textContent=e.target.textContent;events.push(painted.textContent);
        };
        if (${replaceOwner}) painted.onmouseenter=()=>field.replaceWith(field.cloneNode(true));
      `);
      assert.match(view.view1d.text, /combobox "Origin" = "Paris"/);
      const selected = await page.select('Origin','London',{ strict:true });
      assert.equal(selected.ok, !replaceOwner);
      assert.deepEqual(await page.evaluate('events'), replaceOwner ? [] : ['open','London']);
    });
  }
  await t.test('a repeated native choice emits no change and preserves other selected items', async () => {
    await replaceBody(`
      document.body.innerHTML='<label for="pick">Origin</label><select id="pick" multiple>'+
        '<option selected>London</option><option selected>Paris</option><option>Rome</option></select>';
      document.querySelector('select').onchange=()=>events.push('changed');
    `);
    assert.equal((await page.select('Origin', 'Paris')).ok, true);
    assert.equal((await page.select('Origin', 'Rome')).ok, false);
    assert.deepEqual(await page.evaluate('[events,Array.from(document.querySelector("select").selectedOptions,o=>o.value)]'),
      [[],['London','Paris']]);
  });
  for (const covered of [false,true]) {
    await t.test('reopen a painted choice only when the grid cell receives the pointer, covered=' + covered, async () => {
      const view = await replaceBody(`
        document.body.innerHTML='<style>.grid{display:grid;width:220px}.grid>*{grid-area:1/1;font:18px Arial}'+
          '.cell{display:grid}.cell::after{content:"";grid-area:1/1}.cell input{grid-area:1/1;opacity:0;'+
          'width:${covered ? "100%" : "4px"};height:21px;padding:0;border:0}</style>'+
          '<label for="state">Origin</label><div class="grid"><div>Paris</div><div class="cell">'+
          '<input id="state" role="combobox" aria-autocomplete="list" aria-haspopup="true" aria-expanded="false">'+
          '</div></div><div id="cities" role="listbox" hidden><div role="option">London</div></div>';
        const field=document.querySelector('input'), list=document.querySelector('#cities');
        field.onclick=field.oninput=()=>events.push('hidden field');
        field.parentElement.addEventListener('click',e=>{
          events.push(e.isTrusted);
          field.setAttribute('aria-expanded','true');field.setAttribute('aria-controls','cities');
          list.hidden=false;
        });
        list.onmouseup=e=>{
          field.setAttribute('aria-expanded','false');list.hidden=true;
          field.parentElement.previousElementSibling.textContent=e.target.textContent;
          events.push(e.target.textContent);
        };
      `);
      assert.match(view.view1d.text, /combobox "Origin" = "Paris"/);
      const result = await page.select('Origin','London',{ strict:true });
      assert.equal(result.ok, !covered);
      assert.deepEqual(await page.evaluate('events'), covered ? [] : [true,'London']);
    });
  }
  await t.test('the painted value of a custom field can open a list with distributed option titles', async () => {
    const view = await replaceBody(`
      document.body.innerHTML='<main></main>';
      const root=document.querySelector('main').attachShadow({mode:'open'});
      root.innerHTML='<style>x-field,x-item{display:block;width:260px;padding:8px} [hidden]{display:none}</style>'+
        '<x-field role="combobox" aria-expanded="false" aria-label="Origin" aria-haspopup="listbox" aria-controls="list">'+
          '<div style="font:18px Arial;cursor:pointer;width:220px">Paris</div></x-field>'+
        '<section role="listbox" id="list" hidden><x-item><span slot="title">London</span></x-item></section>';
      const field=root.querySelector('x-field'), list=root.querySelector('section');
      field.attachShadow({mode:'open'}).innerHTML='<span>Origin</span><slot></slot>';
      const item=root.querySelector('x-item').attachShadow({mode:'open'});
      item.innerHTML='<div role="option"><slot name="title"></slot></div>';
      field.onclick=()=>{events.push('open');field.setAttribute('aria-expanded','true');list.hidden=false};
      list.onmouseup=e=>{
        field.firstElementChild.textContent='London';
        events.push(e.isTrusted);
        field.setAttribute('aria-expanded','false');list.hidden=true;
      };
    `);
    assert.match(view.view1d.text, /combobox "Origin" = "Paris"/);
    const result = await page.select('Origin', 'London', { strict: true });
    assert.equal(result.ok, true);
    assert.deepEqual(await page.evaluate('events'), ['open',true]);
  });
});

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CausalTraceBuffer, CycladeBrowser, type FieldEdit } from '@cyclade/engine';

const edits: FieldEdit[] = [
  { label: 'Destination', from: 'Paris', to: 'Genève' },
  { label: 'Quantity', from: '8', to: '12' },
  { label: 'Office', from: '', to: 'Nord' },
];

const fixture = (mode: string) => `<!doctype html><meta charset="utf-8"><title>Receipt</title>
  <style>body,input,textarea{font:18px Arial}input{display:block;margin-bottom:10px;padding:4px}</style>
  <form><label for="dst">Destination</label><input id="dst" value="Paris">
  <label for="qty">Quantity</label><input id="qty" type="number" value="8" ${mode === 'limit' ? 'max="9"' : ''}>
  <label for="office">Office</label><input id="office" ${
    (
      {
        disabled: 'disabled',
        locked: 'readonly',
        secret: 'type="password"',
        otp: 'autocomplete="one-time-code"',
        hidden: 'style="opacity:0"',
        clipped: 'maxlength="2"',
        faint: 'style="color:transparent"',
        masked: 'style="-webkit-text-security:disc"',
      } as Record<string, string>
    )[mode] || ''
  }>
  ${mode === 'duplicate' ? '<label for="other">Office</label><input id="other" value="South">' : ''}
  <button>Submit order</button></form>
  <script>
    window.events=[];
    const form=document.forms[0], dest=document.getElementById('dst'),qty=document.getElementById('qty'),office=document.getElementById('office');
    form.onsubmit=e=>{events.push('submit');e.preventDefault()};
    form.addEventListener('keydown',()=>events.push('key'));
    form.addEventListener('input',e=>events.push(e.target.id));
    const mode=${JSON.stringify(mode)};
    if(mode==='cancel')qty.onbeforeinput=e=>e.preventDefault();
    if(mode==='redirect')qty.onfocus=()=>office.focus();
    if(mode==='switch')qty.onbeforeinput=()=>qty.type='password';
    if(mode==='refocus')qty.onfocus=()=>dest.value='Berlin';
    if(mode==='temporary'){
      qty.onfocus=()=>dest.value='Berlin';
      qty.oninput=()=>dest.value='Genève';
    }
    if(mode==='route')qty.onfocus=()=>history.replaceState(null,'','/changed');
    if(mode==='sameurl')qty.onfocus=()=>history.replaceState({draft:2},'',location.href);
    if(mode==='clone')qty.onfocus=()=>office.replaceWith(office.cloneNode());
    if(mode==='relabel')qty.onbeforeinput=()=>office.labels[0].replaceWith(office.labels[0].cloneNode(true));
    if(mode==='duplicatefocus')qty.onbeforeinput=()=>form.insertAdjacentHTML('beforeend','<label for=extra>Office</label><input id=extra>');
    if(mode==='aria')qty.onbeforeinput=()=>office.setAttribute('aria-readonly','true');
    if(mode==='cover')qty.onbeforeinput=()=>office.style.opacity=0;
    if(mode==='lock')qty.onbeforeinput=()=>office.disabled=true;
    if(mode==='owner')qty.onbeforeinput=()=>qty.setAttribute('form','missing');
    if(mode==='first')dest.onfocus=()=>office.value='Already taken';
    dest.onchange=()=>{
      if(mode==='stale')qty.value='7';
      if(mode==='replace')qty.replaceWith(qty.cloneNode(true));
      if(mode==='label')qty.labels[0].textContent='Different';
      if(mode==='history')history.replaceState(null,'','/changed');
      if(mode==='late')setTimeout(()=>dest.value='Paris',15);
      if(mode==='network')fetch('/check').then(()=>setTimeout(()=>qty.value='7',35));
      if(mode==='delayed')setTimeout(()=>fetch('/check').then(()=>qty.value='7'),20);
      if(mode==='pending')fetch('/pending-check');
      if(mode==='company')fetch('/validation/down?office=amplitude');
      if(mode==='cascade'||mode==='chained'){
        fetch('/short').then(()=>setTimeout(()=>{
          if(mode==='cascade')fetch('/check');
          else fetch('/short').then(()=>setTimeout(()=>qty.value='7',47));
        },40));
      }
      if(mode==='flapping'){
        const timer=setInterval(()=>form.querySelector('button').textContent=String(Date.now()),12);
        setTimeout(()=>clearInterval(timer),750);
      }
      if(mode==='latefetch')setTimeout(()=>fetch('/validation/rejected'),44);
      if(mode==='floating'||mode==='endless'){
        const label=dest.labels[0];
        label.style.display='inline-block';
        const move=label.animate([{transform:'translateY(0)'},{transform:'translateY(-3px)'}],
          {duration:220,iterations:mode==='floating'?1:Infinity});
        qty.onfocus=()=>{if(move.playState!=='finished')events.push('too-early')};
      }
      if(mode==='decorative'){
        document.querySelector('button').animate([{opacity:1},{opacity:.9}],{duration:500,iterations:Infinity});
      }
      if(mode==='rejected'||mode==='down'||mode==='drop')fetch('/validation/'+mode).catch(()=>{});
      if(mode==='cssom')setTimeout(()=>document.styleSheets[0].insertRule('#office{color:transparent}'),18);
      if(mode==='delayedvalid')setTimeout(()=>fetch('/check'),20);
      if(mode==='custom')setTimeout(()=>dest.setCustomValidity('No'),15);
    };
    office.oninput=()=>{if(mode==='reset')dest.value='Paris'};
  </script>`;

test('guarded multi-field edits in Chromium', { timeout: 90000 }, async (t) => {
  const app = createServer((req, res) => {
    if (req.url === '/validation/drop') return req.socket.destroy();
    if (req.url === '/short') {
      setTimeout(() => res.writeHead(204).end(), 20);
      return;
    }
    if (req.url === '/validation/rejected' || req.url?.startsWith('/validation/down')) {
      return res.writeHead(req.url.includes('down') ? 503 : 422).end();
    }
    if (req.url === '/check' || req.url === '/pending-check') {
      setTimeout(() => res.writeHead(204).end(), req.url === '/check' ? 90 : 1350);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
    res.end(fixture(req.url!.slice(1).replace(/[^a-z]/g, '')));
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => app.close());
  const addr = app.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port + '/';
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const trace = new CausalTraceBuffer();
  const page = await browser.newPage({ trace });
  const events = () => page.evaluate<string[]>('window.events');
  await t.test(
    'one edit per field, original request copied, final values together and no implicit submit',
    async () => {
      await page.goto(url);
      const copy = structuredClone(edits);
      const first = page.fillFields(copy);
      copy[1].to = '99';
      await assert.rejects(page.fillFields(edits), { code: 'FIELDS_BUSY' });
      const result = await first;
      assert.equal(result.verified, 3);
      assert.deepEqual(result.invalid, []);
      assert.deepEqual(await events(), ['dst', 'qty', 'office']);
      assert.deepEqual(
        await page.evaluate('Array.from(document.querySelectorAll("input")).map(i=>i.value)'),
        edits.map((e) => e.to),
      );
      assert.doesNotMatch(JSON.stringify(trace.list()), /Genève|Nord/);
      assert.throws(
        () => page.compileTrace({ name: 'fill', description: 'Fill a sample' }),
        /conditional field edits/,
      );
      await assert.rejects(page.fillFields(edits));
      assert.deepEqual(await events(), ['dst', 'qty', 'office']);
    },
  );
  await t.test(
    'check all inputs before the first write, including duplicates with different values',
    async () => {
      for (const mode of [
        'duplicate',
        'disabled',
        'locked',
        'secret',
        'otp',
        'hidden',
        'clipped',
        'faint',
        'masked',
      ]) {
        await page.goto(url + mode);
        await assert.rejects(page.fillFields(edits), { code: 'FIELD_CHANGED' }, mode);
        assert.deepEqual(await events(), [], mode);
      }
    },
  );
  await t.test('a user or site changing fields interrupts the sequence without replay', async () => {
    for (const mode of [
      'stale',
      'replace',
      'label',
      'history',
      'late',
      'cancel',
      'redirect',
      'switch',
      'reset',
      'network',
      'delayed',
      'pending',
      'chained',
      'flapping',
      'endless',
    ]) {
      await page.goto(url + mode);
      await assert.rejects(page.fillFields(edits), { code: 'FIELD_CHANGED' }, mode);
      assert.deepEqual(await events(), mode === 'reset' ? ['dst', 'qty', 'office'] : ['dst'], mode);
    }
  });
  await t.test(
    'synchronous listeners cannot invalidate another field or its owner before a write',
    async () => {
      for (const mode of [
        'first',
        'refocus',
        'temporary',
        'route',
        'sameurl',
        'clone',
        'relabel',
        'duplicatefocus',
        'aria',
        'cover',
        'lock',
        'owner',
        'cssom',
      ]) {
        await page.goto(url + mode);
        await assert.rejects(page.fillFields(edits), { code: 'FIELD_CHANGED' }, mode);
        assert.deepEqual(await events(), mode === 'first' ? [] : ['dst'], mode);
      }
    },
  );
  await t.test(
    'stop on HTTP and transport failures without replay, even when values were retained',
    async () => {
      for (const mode of ['rejected', 'down', 'drop', 'company', 'latefetch']) {
        await page.goto(url + mode);
        await assert.rejects(
          page.fillFields(edits),
          { code: 'FIELD_CHANGED', details: { reason: 'network' } },
          mode,
        );
        assert.deepEqual(await events(), ['dst'], mode);
      }
      for (const mode of ['delayedvalid', 'custom', 'cascade', 'floating', 'decorative']) {
        await page.goto(url + mode);
        const result = await page.fillFields(edits);
        assert.equal(result.verified, 3);
        assert.deepEqual(result.invalid, mode === 'custom' ? [0] : []);
        assert.deepEqual(await events(), ['dst', 'qty', 'office'], mode);
      }
    },
  );
  await t.test(
    'a validation starting during the final screenshot permits one fresh read, never a repeated edit',
    async () => {
      for (const reset of [false, true]) {
        await page.goto(url);
        const send = page.cdp.send;
        let injected = false;
        page.cdp.send = async (...args) => {
          const reply = await send(...args);
          if (
            !injected &&
            args[0] === 'Page.captureScreenshot' &&
            (await page.evaluate('events.length === 3'))
          ) {
            injected = true;
            await page.evaluate(`void fetch('/check').then(() => { if (${reset}) dest.value='Paris' })`);
          }
          return reply;
        };
        try {
          if (reset) await assert.rejects(page.fillFields(edits), { code: 'FIELD_CHANGED' });
          else assert.equal((await page.fillFields(edits)).verified, 3);
          assert.ok(injected);
          assert.deepEqual(await events(), ['dst', 'qty', 'office']);
        } finally {
          page.cdp.send = send;
        }
      }
    },
  );
  await t.test(
    'CSS changes without DOM mutations discard speculative pixels before another edit',
    async () => {
      await page.goto(url);
      const send = page.cdp.send;
      let injected = false;
      let refreshed = false;
      page.cdp.send = async (...args) => {
        const reply = await send(...args);
        if (args[0] === 'Page.captureScreenshot') {
          if (injected) refreshed = true;
          else if (await page.evaluate('events.length === 1')) {
            injected = true;
            await page.evaluate("document.styleSheets[0].insertRule('#office{color:transparent}')");
          }
        }
        return reply;
      };
      try {
        await assert.rejects(page.fillFields(edits), { code: 'FIELD_CHANGED' });
        assert.deepEqual(await events(), ['dst']);
        assert.ok(injected && refreshed);
      } finally {
        page.cdp.send = send;
      }
    },
  );
  await t.test('abort, policy and bad parameters stop before writing', async () => {
    const guarded = await browser.newPage({
      onBeforeAction: ({ target }) => (target === 'Office' ? 'deny' : 'allow'),
    });
    try {
      await guarded.goto(url);
      await assert.rejects(guarded.fillFields(edits), { code: 'ACTION_POLICY_BLOCKED' });
      await assert.rejects(guarded.fillFields(edits, { signal: AbortSignal.abort() }), { code: 'ABORTED' });
      for (const bad of [
        { to: '\n' },
        { label: 'Password' },
        { label: 'Destination' },
        { label: 'OTP' },
        { submit: true },
        { to: 'a\u200bb' },
      ]) {
        await assert.rejects(guarded.fillFields([edits[0], { ...edits[1], ...bad }]), TypeError);
      }
      assert.deepEqual(await guarded.evaluate('window.events'), []);
    } finally {
      await guarded.close();
    }
  });
  await t.test('MCP returns value-free receipts and distinguishes validation from retention', async () => {
    const mod = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController } = await import(mod);
    const mcp = createCycladeMcpController({ allowLocalhost: true });
    try {
      for (const mode of ['normal', 'limit', 'stale', 'rejected', 'route', 'lock', 'pending']) {
        await mcp.callTool('goto', { url: url + mode });
        for (const opts of [
          { submit: false },
          { target: 'Destination', text: 'Wrong' },
          { until: 'Receipt' },
        ]) {
          const invalid = await mcp.callTool('type', { fields: edits, ...opts });
          assert.equal(invalid.isError, true);
          assert.match(invalid.content[0].text, /INVALID_FIELDS.*target and text.*settle_ms/);
          assert.doesNotMatch(JSON.stringify(invalid), /Destination|Genève|Nord|Paris|Receipt|Wrong/);
        }
        for (const extra of [{ settle_ms: 500 }, { open: 'https://example.invalid/' }]) {
          const invalid = await mcp.callTool('type', { target: 'Destination', text: 'Wrong', ...extra });
          assert.equal(invalid.isError, true);
          assert.match(invalid.content[0].text, /INVALID_FIELDS.*No action taken/);
          assert.doesNotMatch(JSON.stringify(invalid), /Destination|Wrong|example\.invalid/);
        }
        const result = await mcp.callTool('type', { fields: edits });
        assert.doesNotMatch(JSON.stringify(result), /Destination|Genève|Nord|Paris|Receipt/);
        assert.equal(result.isError, mode !== 'normal', JSON.stringify(result));
        if (mode === 'normal' || mode === 'limit') {
          assert.equal(result._meta.cyclade.verified_fields, 3);
          assert.deepEqual(result._meta.cyclade.invalid_fields, mode === 'limit' ? [1] : []);
        } else {
          const reasons: Record<string, string> = {
            stale: 'perception',
            rejected: 'network',
            route: 'document',
            lock: 'contact',
            pending: 'pending',
          };
          assert.match(result.content[0].text, /FIELDS_UNVERIFIED/);
          assert.deepEqual(result._meta.cyclade, { field_interruption: reasons[mode] });
        }
      }
    } finally {
      await mcp.close();
    }
  });
});

test('grouped edits across open shadow roots in Chromium', { timeout: 60000 }, async (t) => {
  const app = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8">
      <style>body,input{font:18px Arial}input{display:block}</style>
      <label for="dst">Destination</label><input id="dst" value="Paris">
      <div id="a"></div><div id="b"></div>
      <script>
      const mode = location.pathname.slice(1);
      const attach = (el, mode = 'open') => el.attachShadow({mode});
      function add(host, title, opts) {
        const root = attach(host);
        root.innerHTML = '<style>input{display:block;padding:4px;font:18px Arial}</style>' +
          '<form><label for="item">'+title+'</label><input id="item" '+opts+'></form>';
        if (mode.startsWith('caption')) {
          root.querySelector('label').innerHTML = '<slot name="caption"></slot>';
          const caption = document.createElement('span');
          caption.slot = 'caption';
          caption.textContent = title;
          host.append(caption);
        }
        return root.querySelector('input');
      }
      const outer = attach(b, mode === 'closed' ? 'closed' : 'open');
      const nested = ['nested','missing','hidden'].includes(mode);
      const left = add(nested ? outer.appendChild(document.createElement('div')) : a,
        'Quantity', 'type="number" value="8"');
      const slotted = mode.startsWith('slot');
      if (slotted) outer.innerHTML = '<section><slot></slot></section>';
      const host = (slotted ? b : outer).appendChild(document.createElement('div'));
      const right = add(host, 'Office', '');
      if (mode === 'missing') right.labels[0].remove();
      if (mode === 'hidden') right.labels[0].style.opacity = '0';
      window.events = [];
      for (const x of [dst,left,right]) {
        x.oninput = () => events.push(x.value);
        if (x.form) x.form.onsubmit = e => { e.preventDefault(); events.push('submit') };
      }
      if (mode === 'late') left.oninput = () => {
        events.push(left.value);
        right.replaceWith(right.cloneNode());
      };
      if (mode === 'redirect') left.onfocus = () => right.focus();
      if (mode === 'cancel') b.onbeforeinput = e => e.preventDefault();
      if (mode === 'busy') b.setAttribute('aria-busy','true');
      if (mode === 'readonly') host.setAttribute('readonly','');
      if (mode === 'remount') dst.onbeforeinput = () => {
        const replacement = document.createElement('div');
        attach(replacement).append(host);
        b.replaceWith(replacement);
      };
      dst.onfocus = () => {
        if (mode === 'captionstale') host.firstElementChild.textContent = 'Other';
        if (mode === 'captionduplicate') add(document.body.appendChild(document.createElement('div')), 'Office', '');
        if (mode === 'duplicate') add(document.body.appendChild(document.createElement('div')), 'Office', '');
        if (mode === 'renamed') right.labels[0].textContent = 'Other';
        if (mode === 'locked') b.setAttribute('aria-disabled','true');
        if (mode === 'disabled') host.setAttribute('disabled','');
        if (mode === 'slotbusy') outer.querySelector('section').setAttribute('aria-busy','true');
        if (mode === 'slotlock') outer.querySelector('section').setAttribute('inert','');
        if (mode === 'autosave') host.setAttribute('hx-post','/write');
        if (mode === 'covered') {
          const cover = document.createElement('div');
          cover.style = 'position:fixed;inset:0;z-index:9';
          outer.append(cover);
        }
      };
      </script>`);
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => app.close());
  const addr = app.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port + '/';
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const values = () => page.evaluate('[dst.value,left.value,right.value,events]');
  await t.test('same ID in separate components, nested focus, mixed text and number', async () => {
    const receipt = await page.fillFields(edits, { open: url });
    assert.equal(receipt.verified, 3);
    assert.deepEqual(receipt.invalid, []);
    assert.deepEqual(await values(), ['Genève', '12', 'Nord', ['Genève', '12', 'Nord']]);
    assert.equal(await page.evaluate('document.activeElement === document.body'), true);
  });
  await t.test('nested siblings keep their native labels even when the flattened snapshot repeats IDs', async () => {
    const { world } = await page.goto(url + 'nested');
    const inputs = world.nodes.filter((n) => n.atom.tag === 'INPUT' && n.atom.inShadowDom === 'open');
    assert.deepEqual(inputs.map((n) => world.labelOf(n.idx)), ['Quantity', 'Office']);
    assert.equal((await page.fillFields(edits)).verified, 3);
    assert.deepEqual(await values(), ['Genève', '12', 'Nord', ['Genève', '12', 'Nord']]);
  });
  for (const mode of ['missing', 'hidden']) {
    await t.test('never borrow a sibling label when the source is ' + mode, async () => {
      const { world } = await page.goto(url + mode);
      const inputs = world.nodes.filter((n) => n.atom.tag === 'INPUT' && n.atom.inShadowDom === 'open');
      assert.equal(inputs.length, 2);
      assert.equal(world.labelOf(inputs[0].idx), 'Quantity');
      assert.doesNotMatch(world.labelOf(inputs[1].idx), /Quantity|Office/);
      await assert.rejects(page.fillFields(edits), { code: 'FIELD_CHANGED' });
      assert.deepEqual(await values(), ['Paris', '8', '', []]);
    });
  }
  await t.test('a component assigned to an active slot remains editable', async () => {
    assert.equal((await page.fillFields(edits, { open: url + 'slot' })).verified, 3);
    assert.deepEqual(await values(), ['Genève', '12', 'Nord', ['Genève', '12', 'Nord']]);
  });
  await t.test('the label can receive its visible caption from a named slot', async () => {
    assert.equal((await page.fillFields(edits, { open: url + 'caption' })).verified, 3);
    assert.deepEqual(await values(), ['Genève', '12', 'Nord', ['Genève', '12', 'Nord']]);
  });
  await t.test('a preflight refusal on the host does not report a pending request', async () => {
    await page.goto(url + 'readonly');
    await assert.rejects(page.fillFields(edits), { code: 'FIELD_CHANGED', details: { reason: 'contact' } });
    assert.deepEqual(await values(), ['Paris', '8', '', []]);
  });
  for (const mode of ['closed', 'busy', 'locked', 'disabled', 'slotbusy', 'slotlock', 'autosave',
    'duplicate', 'renamed', 'covered', 'remount', 'captionstale', 'captionduplicate']) {
    await t.test('veto the whole group before writing for ' + mode, async () => {
      await page.goto(url + mode);
      await assert.rejects(page.fillFields(edits), { code: 'FIELD_CHANGED' });
      assert.deepEqual(await values(), ['Paris', '8', '', []]);
    });
  }
  for (const mode of ['redirect', 'cancel', 'late']) {
    await t.test('interrupt without replay for ' + mode, async () => {
      await page.goto(url + mode);
      await assert.rejects(page.fillFields(edits), { code: 'FIELD_CHANGED' });
      const second = mode !== 'redirect';
      assert.deepEqual(await values(), ['Genève', second ? '12' : '8', '', second ? ['Genève', '12'] : ['Genève']]);
    });
  }
});

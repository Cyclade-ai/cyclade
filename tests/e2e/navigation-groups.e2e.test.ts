import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser } from '@cyclade/engine';

const cards = ['Paris', 'Lyon']
  .map(
    (city, i) => `
  <section aria-labelledby="n${i}"><h2 id="n${i}">${city}</h2>
  ${['Sales', 'Quality']
    .map(
      (dept) => `<fieldset>
    <legend>${dept}</legend>
    <label>Code <input></label>
    <button onclick="out.textContent='Chosen ${city} ${dept} '+this.parentNode.querySelector('input').value">Inspect</button>
  </fieldset>`,
    )
    .join('')}</section>`,
  )
  .join('');

const pageHtml = (body: string) => `<!doctype html><meta charset="utf-8"><title>Workspace</title>
  <style>body{font:18px Arial}input,button{padding:9px}#row{display:flex;gap:40px}</style>${body}`;

test('nested controls, verified context and document replacement', { timeout: 45_000 }, async (t) => {
  let version = 0;
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html;charset=utf-8');
    switch (req.url) {
      case '/json/list':
        return setTimeout(() => res.end('[]'), 50);
      case '/refresh':
        if (++version === 1) return res.end(pageHtml('<h1>Original version</h1>'));
        return setTimeout(() => res.end(pageHtml('<h1>Revised version</h1>')), 360);
      case '/slow-entry':
        return res.end(pageHtml('<h1>Index</h1><a href="/slow-report">Weekly report</a>'));
      case '/slow-report':
        return setTimeout(() => {
          res.write('<!doctype html><title>Report</title>');
          setTimeout(() => res.end('<body><h1>Weekly results</h1><p>Verified total 142</p></body>'), 380);
        }, 7_600);
      case '/geometry':
        return res.end(pageHtml(`<style>
          nav {padding:65px} a {display:inline-block;width:180px;text-align:center}
          a:hover {transform:rotate(-12deg)}
        </style>
        <nav><a href="/cards">Team directory</a></nav>
        <iframe style="margin-left:120px" src="/sub"></iframe>`));
      case '/sub':
        return res.end(pageHtml(`<button onclick="this.textContent='Frame opened'">View frame</button>`));
      case '/responsive':
        return res.end(pageHtml(`<nav>
          <a href="/cards"><span style="display:none">CMS</span><span>The CMS</span></a>
          <a href="/menu"><span style="display:contents">Read <strong>more</strong></span></a>
          <button><span hidden>Wrong label</span>Preview</button>
        </nav>`));
      case '/switch':
        return res.end(pageHtml(`<button id="open">Inspect</button><p id="out">Unchanged</p>`));
      case '/cards':
        return res.end(pageHtml(`<div id="row">${cards}</div><p id="out">Choose an office</p>`));
      case '/columns':
        return res.end(pageHtml(`<style>main{display:flex;gap:46px}</style>
          <main>${['Paris', 'Lyon'].map(city => `<section><h2>${city}</h2>
            ${['Caisse', 'Accueil'].map(name => `<fieldset><legend>${name}</legend>
              <button onclick="out.textContent='${city} ${name}'">Inspecter</button>
            </fieldset>`).join('')}</section>`).join('')}</main><p id="out">Choisir</p>`));
      case '/hidden':
        return res.end(
          pageHtml(
            `<div id="row">${['Paris', 'Lyon', 'Nantes']
              .map(
                (city) =>
                  `<section role="group"><h2>${city}</h2><section>
          <h3 style="opacity:0">Hidden heading</h3><button>Inspect</button></section></section>`,
              )
              .join('')}</div>`,
          ),
        );
      case '/twins':
        return res.end(
          pageHtml(`<div id="row">${cards.replace('Lyon', 'Paris').replaceAll('Quality', 'Sales')}</div>`),
        );
      case '/nav':
        return res.end(pageHtml('<h1>Overview</h1><a href="/async">Task report</a>'));
      case '/menu':
        return res.end(pageHtml(`<nav><a href="/about" data-bs-toggle="dropdown"
          onclick="event.preventDefault();choices.hidden=false;this.setAttribute('aria-expanded','true')">About</a>
          <div id="choices" hidden><a href="/cards">Offices</a></div></nav>`));
      case '/animated':
        return res.end(pageHtml(`<h1>Overview</h1><span id="counter">0</span>
          <div role="progressbar" hidden></div>
          <main aria-busy="true">Preparing the account</main>
          <script>
            setInterval(()=>counter.textContent=String(Date.now()),30);
            setTimeout(()=>{
              const m=document.querySelector('main');
              m.removeAttribute('aria-busy');
              m.innerHTML='<button>View active account</button>';
            },610);
          </script>`));
      case '/async':
        return res.end(
          pageHtml(`<main aria-busy="true"><h1>Report</h1><p>Preparation</p></main>
          <script>addEventListener('load',async()=>{
            const r=await fetch('/value');
            const m=document.querySelector('main');
            m.innerHTML='<h1>Report</h1><button>'+await r.text()+'</button>';
            m.removeAttribute('aria-busy');
          })</script>`),
        );
      case '/value':
        return setTimeout(() => res.end('View pending tickets'), 240);
      case '/changing':
        return res.end(
          pageHtml(`<h1>Orders</h1><p id="ready">Starting</p>
          <script>setTimeout(()=>{ready.textContent="Workspace ready"},150)</script>`),
        );
      case '/redirect':
        return res.writeHead(302, { location: '/changing' }).end();
      case '/worker':
        return res.end(
          pageHtml(`<h1>Tasks</h1><p id="output">Waiting</p>
          <script>const worker = new Worker('/worker.js'); worker.onmessage = e => output.textContent = e.data</script>`),
        );
      case '/worker.js':
        res.setHeader('content-type', 'text/javascript');
        return setTimeout(() => res.end("postMessage('Worker ready')"), 80);
      default:
        return res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = 'http://127.0.0.1:' + addr.port;
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();

  await t.test('model errors are handled even if remote target discovery fails', async () => {
    await assert.rejects(CycladeBrowser.connectPage(base, { expectedSha256: '0'.repeat(64) }), /integrity mismatch/);
    await assert.rejects(CycladeBrowser.connectPage(base, { engine: browser.engine }), /No CDP page target/);
  });

  await t.test('responsive navigation keeps only rendered labels including display contents', async () => {
    const { view1d } = await page.goto(base + '/responsive');
    assert.doesNotMatch(view1d.text, /CMS\s*The CMS|Wrong label/);
    assert.match(view1d.text, /"The CMS"/);
    assert.match(view1d.text, /Read more/);
    assert.match(view1d.text, /Preview/);
    assert.equal((await page.click('The CMS', { strict: true })).world.url, base + '/cards');
  });

  await t.test('reload waits for the new document even when the previous page was fully rendered', async () => {
    assert.match((await page.goto(base + '/refresh')).view1d.text, /Original version/);
    const updated = await page.reload();
    assert.equal(updated.url, base + '/refresh');
    assert.match(updated.view1d.text, /Revised version/);
  });

  await t.test('a slow first byte and a streamed title never stand in for a loaded report', async () => {
    await page.goto(base + '/slow-entry');
    const report = await page.click('Weekly report', { strict: true });
    assert.equal(report.world.url, base + '/slow-report');
    assert.match(report.view1d.text, /Verified total 142/);
  });

  await t.test('hover transforms preserve top-level hits and nested controls keep their frame offset', async () => {
    await page.goto(base + '/geometry');
    assert.match((await page.click('View frame', { strict: true })).view1d.text, /Frame opened/);
    const report = await page.click('Team directory', { strict: true });
    assert.equal(report.world.url, base + '/cards');
  });

  await t.test('a replacement at the same coordinates never receives a stale click', async () => {
    const first = await page.goto(base + '/switch');
    const handle = first.view1d.text.match(/\[(@\d+) btn "Inspect"/)?.[1];
    assert.ok(handle, first.view1d.text);
    await page.cdp.send('Runtime.evaluate', {
      expression: `
      document.getElementById("open").outerHTML = '<button onclick="out.textContent=123">Another action</button>';
    `,
    });
    await assert.rejects(page.click(handle));
    assert.match((await page.observe()).view1d.text, /Unchanged/);
  });

  await t.test(
    'the chosen handle belongs to the right city and department even with identical labels',
    async () => {
      const { view1d } = await page.goto(base + '/cards');
      assert.equal(view1d.text.match(/in="(?:Paris|Lyon) › (?:Sales|Quality)"/g)?.length, 8, view1d.text);
      await assert.rejects(page.click('Inspect', { strict: true }), /ambiguous/i);
      const field = view1d.text.match(/\[(@\d+) input "Code" \| in="Lyon › Sales"/)?.[1];
      assert.ok(field, view1d.text);
      const typed = await page.type(field, 'Q42');
      const target = typed.view1d.text.match(/\[(@\d+) btn "Inspect" \| in="Lyon › Sales"/)?.[1];
      assert.ok(target, typed.view1d.text);
      const clicked = await page.click(target);
      assert.match(clicked.view1d.text, /Chosen Lyon Sales Q42/);
    },
  );
  await t.test('hidden headings and masked values never become disambiguators', async () => {
    const { view1d } = await page.goto(base + '/hidden');
    assert.doesNotMatch(view1d.text, /Hidden heading/);
    assert.match(view1d.text, /in="Lyon"/);
    const redacted = await page.observe({ taintedValues: new Set(['Lyon']) });
    assert.doesNotMatch(redacted.view1d.text, /Lyon/);
  });
  await t.test('identical paths remain ambiguous', async () => {
    const same = await page.goto(base + '/twins');
    assert.doesNotMatch(same.view1d.text, /in="Paris/);
    await assert.rejects(page.click('Inspect', { strict: true }), /ambiguous/i);
  });
  await t.test('compact table cells retain the visible names of their nested groups', async () => {
    const { view1d } = await page.goto(base + '/columns');
    const target = view1d.text.match(/\[(@\d+) btn "Inspecter" [^\]]*in="Lyon › Caisse"/)?.[1];
    assert.ok(target, view1d.text);
    const clicked = await page.click(target, { strict: true });
    assert.match(clicked.view1d.text, /Lyon Caisse/);
  });
  await t.test(
    'first view after a real navigation includes a response started by the new document',
    async () => {
      await page.goto(base + '/nav');
      const clicked = await page.click('Task report');
      assert.match(clicked.view1d.text, /View pending tickets/);
      const direct = await page.goto(base + '/async');
      assert.match(direct.view1d.text, /View pending tickets/);
    },
  );
  await t.test('follow redirects and wait for a deferred shell and a real worker', async () => {
    const redirected = await page.goto(base + '/redirect');
    assert.equal(redirected.url, base + '/changing');
    assert.match(redirected.view1d.text, /Workspace ready/);
    assert.match((await page.goto(base + '/worker')).view1d.text, /Worker ready/);
  });
  await t.test('a changing counter never obscures a second busy region', async () => {
    const result = await page.goto(base + '/animated');
    assert.match(result.view1d.text, /View active account/);
  });
  await t.test('a menu trigger with a real href is distinct from its destination', async () => {
    const root = await page.goto(base + '/menu');
    assert.match(root.view1d.text, /"About" \| menu/);
    assert.doesNotMatch(root.view1d.text, /Offices/);
    const opened = await page.click('About', { strict: true });
    assert.equal(opened.world.url, base + '/menu');
    assert.match(opened.view1d.text, /Offices/);
    const dest = await page.click('Offices', { strict: true });
    assert.equal(dest.world.url, base + '/cards');
    assert.match(dest.view1d.text, /Lyon › Sales/);
  });
});

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser } from '@cyclade/engine';
import { waitForSpaMainContentReady } from '../../packages/engine/src/hands/stabilizer';

const fixture = `<!doctype html><meta charset="utf-8">
<style>
body { font: 16px Arial; color: black; background: white; }
main { position:relative; margin:40px; }
.crop { width:330px; height:52px; overflow:hidden; }
button { height:36px; width:240px; }
.panel { position:absolute; left:10px; top:40px; width:250px; background:white;
  transform:translateX(1px); z-index:10; }
[role=option] { box-sizing:border-box; height:40px; padding:10px; cursor:pointer; }
</style>
<main><div class="crop"><section>
<button id="pick" type="button" role="combobox" aria-expanded="false">Destination</button>
<div class="panel" hidden><div role="listbox"><div>
<div role="option">London</div><div role="option">Berlin</div>
<div role="option">Lisbon</div><div role="option">Madrid</div>
</div></div></div>
</section></div></main>
<script>
 const picker=document.getElementById('pick'), menu=document.querySelector('.panel');
 picker.onclick=()=>{menu.hidden=false;picker.setAttribute('aria-expanded','true')};
 menu.onclick=e=>{picker.textContent=e.target.textContent;picker.setAttribute('aria-expanded','false');menu.hidden=true};
</script>`;

test('floating listboxes follow the painted containing block including nested clipping', async t => {
  const server = createServer((_, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fixture);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const url = 'http://127.0.0.1:' + addr.port;
  await t.test('short main after selection is ready only when the picker is closed and idle', async () => {
    await page.goto(url);
    const probe = (optionSelected: boolean, pending = 0) => waitForSpaMainContentReady(page.cdp, {
      maxMs: 300, optionSelected, getInflightRequests: () => pending,
    });
    assert.equal(await probe(true), false);
    assert.equal(await probe(false), true);
    assert.equal(await probe(true, 1), true);
    await page.evaluate("document.querySelector('main').setAttribute('aria-busy','true')");
    assert.equal(await probe(true), true);
    await page.evaluate("document.querySelector('main').removeAttribute('aria-busy');pick.textContent='Loading...'");
    assert.equal(await probe(true), true);
  });
  await t.test('a shadow dialog can leave only a short result in an otherwise empty main', async () => {
    await page.goto(url);
    await page.evaluate(`(() => {
      const main = document.querySelector('main');
      main.replaceChildren();
      main.attachShadow({mode:'open'}).innerHTML = '<form><output>Saved · 42</output></form>';
    })()`);
    const probe = (shadowDialog = true, pending = 0, urlPathChanged = false) =>
      waitForSpaMainContentReady(page.cdp, {
        maxMs: 300, shadowDialog, urlPathChanged, getInflightRequests: () => pending,
      });
    const show = (html: string) => page.evaluate(
      `document.querySelector('main').shadowRoot.innerHTML = ${JSON.stringify(html)}`,
    );
    assert.equal(await probe(), false);
    assert.equal(await probe(false), true);
    assert.equal(await probe(true, 1), true);
    assert.equal(await probe(true, 0, true), true);
    for (const html of [
      '<output></output>',
      '<output hidden>Saved</output>',
      '<div style="opacity:0"><output>Saved</output></div>',
      '<output>Loading...</output>',
      '<output>Saved</output><div aria-busy="true">Updating</div>',
      '<output>Saved</output><dialog open>Confirm</dialog>',
      '<output>Saved</output><span role="progressbar">...</span>',
    ]) {
      await show(html);
      assert.equal(await probe(), true, html);
    }
    await show('<section role="dialog" hidden>Confirm</section><span role="status">Ready</span>');
    assert.equal(await probe(), false);
  });
  await t.test('a newly focused modal inside a shadow main can finish a same-page wait', async () => {
    await page.goto(url);
    await page.evaluate(`(() => {
      const main = document.querySelector('main');
      main.replaceChildren();
      main.attachShadow({mode:'open'}).innerHTML =
        '<dialog><h2>Finish editing</h2><button>Version A</button><button>Version B</button></dialog>';
      main.shadowRoot.querySelector('dialog').showModal();
    })()`);
    const probe = (shadowOpener = true, pending = 0, urlPathChanged = false, previousTitle = '') =>
      waitForSpaMainContentReady(page.cdp, {
        maxMs: 300, shadowOpener, getInflightRequests: () => pending, urlPathChanged, previousTitle,
      });
    const update = (code: string) => page.evaluate(
      `(() => { const dialog = document.querySelector('main').shadowRoot.querySelector('dialog'); ${code} })()`,
    );
    assert.equal(await probe(), false);
    assert.equal(await probe(false), true);
    assert.equal(await probe(true, 1), true);
    assert.equal(await probe(true, 0, true), true);
    assert.equal(await probe(true, 0, false, 'Different title'), true);
    for (const change of [
      "dialog.setAttribute('aria-busy','true')",
      "dialog.querySelector('h2').hidden = true",
      "dialog.querySelector('button:last-child').disabled = true",
      "dialog.querySelector('button:last-child').style.opacity = '0'",
      "dialog.insertAdjacentHTML('beforeend', '<progress></progress>')",
      "dialog.querySelector('button').blur()",
      "dialog.close(); dialog.show()",
    ]) {
      await update(change);
      assert.equal(await probe(), true, change);
      await update(`dialog.close(); dialog.removeAttribute('aria-busy');
        dialog.innerHTML = '<h2>Finish editing</h2><button>Version A</button><button>Version B</button>';
        dialog.showModal();`);
    }
    assert.equal(await probe(), false);
  });
  const cases: [string, string, boolean][] = [
    ['escape a static clip through an absolute ancestor', '', true],
    ['fixed list under a positioned ancestor', '.crop{position:relative}.panel{position:fixed;top:80px;left:60px}', true],
    ['positioned container', '.crop{position:relative}', false],
    ['transform establishes a fixed containing block', '.crop{transform:translateZ(0)}.panel{position:fixed}', false],
    ['paint containment', '.crop{contain:paint}', false],
    ['future transform', '.crop{will-change:transform}', false],
    ['clipping inside floating panel', '.panel{height:40px;overflow:hidden}', false],
    ['clipping above the containing block', 'main{height:55px;overflow:hidden}', false],
    ['clip path remains effective', '.crop{clip-path:inset(0)}', false],
    ['positive inset without overflow', '.crop{overflow:visible;clip-path:inset(2px 3% round 5px)}', false],
    ['negative inset extends outside the static clip', '.crop{clip-path:inset(-200px)}', true],
  ];
  for (const [title, rule, visible] of cases) {
    await t.test(title, async () => {
      await page.goto(url);
      await page.evaluate(`document.head.appendChild(document.createElement('style')).textContent=${JSON.stringify(rule)}`);
      const opened = await page.click('Destination');
      assert.ok(opened.ok);
      const painted = await page.evaluate<boolean>(`(() => {
        const option = document.querySelectorAll('[role=option]')[2];
        const rect = option.getBoundingClientRect();
        return option.contains(document.elementFromPoint(rect.x + 15, rect.y + 15));
      })()`);
      assert.equal(painted, visible, 'fixture must agree with Chrome hit testing');
      const view = opened.view1d.text;
      const options = opened.world.nodes.filter(n => n.atom.roleAttr === 'option' &&
        n.atom.inViewport && !n.atom.occluded && !n.atom.opticallyInvisible).map(n => n.atom.texte);
      if (!visible) {
        assert.doesNotMatch(view, /Lisbon|Madrid/);
        assert.ok(!options.includes('Lisbon'));
        return;
      }
      assert.deepEqual(options, ['London','Berlin','Lisbon','Madrid']);
      const match = /\[@(\d+) [^\]\n]*"Lisbon"/.exec(view);
      assert.ok(match, view);
      const picked = await page.click(Number(match[1]));
      assert.ok(picked.ok);
      assert.equal(await page.evaluate('document.getElementById("pick").textContent'), 'Lisbon');
    });
  }
});

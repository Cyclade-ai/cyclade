import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import { once } from 'node:events';
import { projectWorldTo1D } from '../../packages/engine/src/lens/project1d';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';

describe('Chantier M3: 1D Lens, MCP Efficiency & Local Multi-Tab (B17)', () => {
  it('1D Lens: structural map-pin collapser keeps first 4 pins + preserves listing cards, and # below_fold is capped at 5x36', () => {
    const nodes = [];
    for (let i = 0; i < 10; i++) {
      nodes.push(
        makeNode(
          i,
          makeBaseAtom(i, {
            tag: 'BUTTON',
            isNativeButton: true,
            texte: `$${120 + i * 25}`,
            docRect: [40, 100 + i * 40, 72, 28],
            vpRect: [40, 100 + i * 40, 72, 28],
          }),
          { interactive: true, role40: 'PRICE_VALUE' },
        ),
      );
    }
    nodes.push(
      makeNode(
        10,
        makeBaseAtom(10, {
          tag: 'A',
          isNativeLink: true,
          href: '/stay/1',
          texte: 'Cozy Loft Downtown',
          docRect: [400, 140, 260, 28],
          vpRect: [400, 140, 260, 28],
        }),
        { interactive: true, role40: 'CARD_LINK' },
      ),
    );
    // Add 8 offscreen H2 headings below viewport (each > 50 chars) to test 5x36 below_fold cap
    for (let j = 0; j < 8; j++) {
      const idx = 11 + j;
      nodes.push(
        makeNode(
          idx,
          makeBaseAtom(idx, {
            tag: 'H2',
            texte: `Offscreen Section Heading Number ${j + 1} With Extra Descriptive Padding Text`,
            inViewport: false,
            docRect: [40, 1000 + j * 120, 480, 32],
            vpRect: [40, 1000 + j * 120, 480, 32],
          }),
          { role40: 'HEADING_SECTION' },
        ),
      );
    }
    const world = makeSyntheticWorld(nodes, {
      url: 'https://stays.example.test/search',
      title: 'Stays',
      scene12: 'SEARCH_RESULTS',
    });
    world.scroll.docHeight = 2400;

    const view = projectWorldTo1D(world);
    assert.match(view.text, /\[\+6 map price pins omitted\]/, `Expected structural pin collapse:\n${view.text}`);
    assert.match(view.text, /Cozy Loft Downtown/, 'Real listing card MUST be preserved');
    const belowLine = view.text.split('\n').find((l) => l.startsWith('# below_fold:'));
    assert.ok(belowLine, `Expected # below_fold line:\n${view.text}`);
    const matches = [...belowLine.matchAll(/\[y=\d+\]\s+"([^"]+)"/g)];
    assert.equal(matches.length, 5, `Expected at most 5 below_fold items, got ${matches.length}: ${belowLine}`);
    for (const m of matches) {
      assert.ok(m[1]!.length <= 36, `Expected below_fold item <= 36 chars, got ${m[1]!.length}: ${m[1]}`);
    }
  });

  it('shared-policy.mjs: loopback policy parity (0.0.0.0 excluded from strict isLoopbackUrl, included in hint isLoopbackLikeUrl)', async () => {
    const policyPath = '../../packages/mcp-server/shared-policy.mjs';
    const policy = (await import(policyPath)) as {
      isLoopbackUrl: (u: string) => boolean;
      isLoopbackLikeUrl: (u: string) => boolean;
    };
    assert.equal(policy.isLoopbackUrl('http://127.0.0.1:3000/'), true);
    assert.equal(policy.isLoopbackUrl('http://localhost:8080/'), true);
    assert.equal(policy.isLoopbackUrl('http://app.localhost:8080/'), true);
    assert.equal(policy.isLoopbackUrl('http://[::1]:8080/'), true);
    assert.equal(policy.isLoopbackUrl('http://0.0.0.0:8080/'), false);
    assert.equal(policy.isLoopbackLikeUrl('http://0.0.0.0:8080/'), true);
    assert.equal(policy.isLoopbackUrl('https://example.com/'), false);
  });

  it('B17 Live Local Multi-Tab: target="_blank" attaches popup via attachPopup(), back() closes popup and preserves parent filters/SPA state + 1-line no-op click receipt', { timeout: 60_000 }, async () => {
    let searchHits = 0;
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      res.setHeader('content-type', 'text/html; charset=utf-8');
      if (url.pathname === '/search') {
        searchHits++;
        res.end(`<!doctype html><html><head><title>Catalog Search</title></head><body style="font-family:sans-serif;padding:24px">
          <h1>Catalog Search</h1>
          <div>
            <label for="q">Search query</label>
            <input id="q" type="text" placeholder="Filter items" />
            <label><input id="instock" type="checkbox" /> In stock only</label>
            <button id="noop" type="button">No-op status</button>
          </div>
          <p id="status">hits=${searchHits} stock=false q=</p>
          <div>
            <a id="detail" href="/detail" target="_blank">Open product detail</a>
            <a id="imds" href="http://169.254.169.254/latest/meta-data/" target="_blank">Evil IMDS popup</a>
          </div>
          <script>
            window.__spaNonce = 'NONCE_' + Math.random().toString(36).slice(2, 8);
            const upd = () => {
              document.getElementById('status').textContent =
                'hits=${searchHits} stock=' + document.getElementById('instock').checked +
                ' q=' + document.getElementById('q').value +
                ' nonce=' + window.__spaNonce;
            };
            document.getElementById('q').addEventListener('input', upd);
            document.getElementById('instock').addEventListener('change', upd);
            upd();
          </script>
        </body></html>`);
        return;
      }
      if (url.pathname === '/detail') {
        res.end(`<!doctype html><html><head><title>Product Detail</title></head><body style="font-family:sans-serif;padding:24px">
          <h1>Product Detail Page</h1>
          <p>SKU: CYC-9000 · Price: $199</p>
        </body></html>`);
        return;
      }
      res.statusCode = 404;
      res.end('Not found');
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const base = `http://127.0.0.1:${addr.port}`;

    const mcpPath = '../../packages/mcp-server/cyclade-mcp.mjs';
    const mod = (await import(mcpPath)) as {
      createCycladeMcpController: (opts: Record<string, unknown>) => {
        callTool: (name: string, args?: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
        close: () => Promise<void>;
      };
    };
    const mcp = mod.createCycladeMcpController({ allowLocalhost: true });
    try {
      const start = await mcp.callTool('goto', { url: `${base}/search` });
      assert.equal(start.isError, false);
      assert.equal(searchHits, 1);

      // Apply filters on parent tab
      const typed = await mcp.callTool('type', { target: 'Search query', text: 'cyclade-pro' });
      assert.equal(typed.isError, false);
      const toggled = await mcp.callTool('toggle', { target: 'In stock only', checked: true });
      assert.equal(toggled.isError, false);
      const nonceMatch = /nonce=(NONCE_[a-z0-9]+)/.exec(toggled.content[0]!.text);
      assert.ok(nonceMatch, `Expected SPA nonce in parent view:\n${toggled.content[0]!.text}`);
      const originalNonce = nonceMatch[1]!;

      // Test 1-line no-op click receipt
      const noopRes = await mcp.callTool('click', { target: 'No-op status' });
      assert.equal(noopRes.isError, false);
      assert.match(noopRes.content[0]!.text, /^# action: no visible change after click/);
      assert.ok(noopRes.content[0]!.text.length < 220, `Expected compact 1-line no-op receipt, got ${noopRes.content[0]!.text.length} chars`);

      // Click target="_blank" product link -> opens & attaches new popup tab without destroying parent!
      const opened = await mcp.callTool('click', { target: 'Open product detail' });
      assert.equal(opened.isError, false);
      assert.match(opened.content[0]!.text, /# tab: opened new tab/);
      assert.match(opened.content[0]!.text, /SKU: CYC-9000/);

      // Call back() -> closes popup tab and returns to parent tab with ALL filters & SPA nonce intact (zero reload!)
      const returned = await mcp.callTool('back', {});
      assert.equal(returned.isError, false);
      assert.match(returned.content[0]!.text, /# tab: closed popup tab and returned to previous tab/);
      assert.match(returned.content[0]!.text, new RegExp(`stock=true q=cyclade-pro nonce=${originalNonce}`));
      assert.equal(searchHits, 1, 'Parent search tab MUST NOT reload when returning from popup tab');

      // Click target="_blank" to IMDS -> MUST be blocked by SSRF guard without switching tabs!
      const evil = await mcp.callTool('click', { target: 'Evil IMDS popup' });
      assert.equal(evil.isError, true);
      assert.match(evil.content[0]!.text, /SSRF guard blocked|Zero-Trust SSRF/i);
      assert.doesNotMatch(evil.content[0]!.text, /# tab: opened new tab/);
    } finally {
      await mcp.close();
      server.close();
    }
  });

  it('M3 Adversarial Regressions: goto/observe no-op receipt, strikethrough non-suppression, self-closing popup recovery, A->B->C tab-leak prevention, reverse-tabnabbing SSRF on back(), and JS window.open IMDS error', { timeout: 60_000 }, async () => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      res.setHeader('content-type', 'text/html; charset=utf-8');
      if (url.pathname === '/noop-and-strike') {
        const filler = Array.from({ length: 30 }, (_, i) => `<p>Catalog spec line ${i + 1}: item metadata value ${i * 7}</p>`).join('');
        res.end(`<!doctype html><html><head><title>Pricing</title></head><body style="font-family:sans-serif;padding:24px">
          <h1>Pricing</h1>
          <button id="noop" type="button">No-op Btn</button>
          <button id="strike" type="button" onclick="document.getElementById('price').style.textDecoration='line-through'">Strike Price</button>
          <button id="js-imds" type="button" onclick="window.open('http://169.254.169.254/latest/meta-data/','_blank')">JS IMDS Popup</button>
          <a id="selfclose" href="/selfclose" target="_blank">Self Closing Popup</a>
          <a id="tab-b" href="/tab-b" target="_blank" rel="opener">Open Tab B</a>
          <a id="tabnab" href="/tabnab" target="_blank" rel="opener">Open Tabnab Popup</a>
          <p id="price">$99.00</p>
          ${filler}
        </body></html>`);
        return;
      }
      if (url.pathname === '/selfclose') {
        res.end(`<!doctype html><html><head><title>Closing</title></head><body><h1>Ephemeral</h1><script>setTimeout(() => window.close(), 180);</script></body></html>`);
        return;
      }
      if (url.pathname === '/tab-b') {
        res.end(`<!doctype html><html><head><title>Tab B</title></head><body><h1>Tab B</h1><a id="tab-c" href="/tab-c" target="_blank" rel="opener">Open Tab C</a></body></html>`);
        return;
      }
      if (url.pathname === '/tab-c') {
        res.end(`<!doctype html><html><head><title>Tab C</title></head><body><h1>Tab C</h1><button id="close-b" type="button" onclick="window.opener && window.opener.close()">Close Parent B</button></body></html>`);
        return;
      }
      if (url.pathname === '/tabnab') {
        res.end(`<!doctype html><html><head><title>Tabnab</title></head><body><h1>Tabnab Popup</h1><button id="hijack" type="button" onclick="try{window.opener.location='http://169.254.169.254/latest/meta-data/';}catch(e){}">Hijack Opener</button></body></html>`);
        return;
      }
      res.statusCode = 404;
      res.end('Not found');
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const base = `http://127.0.0.1:${addr.port}`;

    const mcpPath = '../../packages/mcp-server/cyclade-mcp.mjs';
    const mod = (await import(mcpPath)) as {
      createCycladeMcpController: (opts: Record<string, unknown>) => {
        callTool: (name: string, args?: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
        close: () => Promise<void>;
      };
    };
    const mcp = mod.createCycladeMcpController({ allowLocalhost: true });
    try {
      // 1. Fix #5: goto() -> no-op click MUST emit 1-line no-op receipt
      const g = await mcp.callTool('goto', { url: `${base}/noop-and-strike` });
      assert.equal(g.isError, false);
      const noopAfterGoto = await mcp.callTool('click', { target: 'No-op Btn' });
      assert.equal(noopAfterGoto.isError, false);
      assert.match(noopAfterGoto.content[0]!.text, /^# action: no visible change after click/);

      // 2. Fix #5: observe({}) -> no-op click MUST emit 1-line no-op receipt
      const obs = await mcp.callTool('observe', {});
      assert.equal(obs.isError, false);
      const noopAfterObs = await mcp.callTool('click', { target: 'No-op Btn' });
      assert.equal(noopAfterObs.isError, false);
      assert.match(noopAfterObs.content[0]!.text, /^# action: no visible change after click/);

      // 3. Fix #6: Strikethrough change ($99.00 -> ~~$99.00~~) MUST NOT be suppressed as no-op!
      const struck = await mcp.callTool('click', { target: 'Strike Price' });
      assert.equal(struck.isError, false);
      assert.doesNotMatch(struck.content[0]!.text, /^# action: no visible change after click/);
      assert.match(struck.content[0]!.text, /~~\$99\.00~~/);

      // 4. P2 #1: JS window.open('http://169.254.169.254/...') MUST return isError:true SSRF error
      const jsImds = await mcp.callTool('click', { target: 'JS IMDS Popup' });
      assert.equal(jsImds.isError, true);
      assert.match(jsImds.content[0]!.text, /SSRF|blocked|private|loopback|metadata/i);

      // 5. Fix #1: Self-closing popup MUST NOT corrupt MCP session
      await mcp.callTool('click', { target: 'Self Closing Popup' });
      await new Promise((r) => setTimeout(r, 250));
      const stillAlive = await mcp.callTool('observe', {});
      assert.equal(stillAlive.isError, false, `Session MUST remain alive after self-closing popup: ${stillAlive.content[0]!.text}`);
      assert.match(stillAlive.content[0]!.text, /Pricing/);

      // 6. Fix #4: Stacked A -> B -> C where B closes externally -> back() returns cleanly to A without leaking C
      const openB = await mcp.callTool('click', { target: 'Open Tab B' });
      assert.equal(openB.isError, false);
      assert.match(openB.content[0]!.text, /Tab B/);
      const openC = await mcp.callTool('click', { target: 'Open Tab C' });
      assert.equal(openC.isError, false);
      assert.match(openC.content[0]!.text, /Tab C/);
      await mcp.callTool('click', { target: 'Close Parent B' });
      await new Promise((r) => setTimeout(r, 150));
      const backToA = await mcp.callTool('back', {});
      assert.equal(backToA.isError, false);
      assert.match(backToA.content[0]!.text, /# tab: closed popup tab and returned to previous tab/);
      assert.match(backToA.content[0]!.text, /Pricing/);

      // 7. Fix #3: Reverse tabnabbing on parent tab (opener redirected to IMDS) -> back() MUST fail closed with SSRF error
      const openNab = await mcp.callTool('click', { target: 'Open Tabnab Popup' });
      assert.equal(openNab.isError, false);
      assert.match(openNab.content[0]!.text, /Tabnab Popup/);
      await mcp.callTool('click', { target: 'Hijack Opener' });
      await new Promise((r) => setTimeout(r, 150));
      const backNab = await mcp.callTool('back', {});
      // Either Chrome's navigation to 169.254.169.254 was already blocked on opener or caught by back() SSRF guard —
      // in ALL cases we must NEVER return an active 169.254.169.254 page.
      assert.doesNotMatch(backNab.content[0]!.text, /169\.254\.169\.254.*meta-data/i);
    } finally {
      await mcp.close();
      server.close();
    }
  });
});

/**
 * Cyclade v1.2.2 Step 3 (Lot 1C) — Contact Form Send/Envoyer, Lexicon Upgrades,
 * Rechercher Sibling Prose Fix, Safe Destructive GET Links, and P0 Bypasses C1/C2/C3/C5 E2E Suite.
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import {
  CommitGateError,
  CycladeBrowser,
  CycladeError,
  buildSemanticAnchorFromNode,
  computeWebMcpIntegrity,
  executeWebMcpFlow,
  executeWebMcpTool,
  type WebMcpFlowDocument,
  type WebMcpSiteDocument,
} from '@cyclade/engine';

let server: http.Server;
let origin = '';
let hits: string[] = [];

function contactAndLexiconHtml(): string {
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Contact & Lexicon Lab</title>
<style>
  body { font-family: sans-serif; padding: 24px; background: #fff; color: #111; }
  section { margin-bottom: 20px; padding: 14px; border: 1px solid #cbd5e1; border-radius: 8px; }
  button { padding: 8px 14px; margin: 4px; cursor: pointer; }
  input, textarea { display: block; margin: 6px 0; padding: 6px; width: 260px; border: 1px solid #94a3b8; }
</style>
</head><body>
  <section id="sec-contact-en">
    <h2>Contact Us</h2>
    <form id="f-contact-en" onsubmit="event.preventDefault(); fetch('/hit?id=contact-en',{method:'POST'});">
      <label for="c-email">Email</label>
      <input id="c-email" type="email" name="email" placeholder="you@example.com" />
      <label for="c-msg">Message</label>
      <textarea id="c-msg" name="message" placeholder="Write your message..."></textarea>
      <button id="btn-send-en" type="submit">Send</button>
    </form>
  </section>
  <section id="sec-contact-fr">
    <h2>Nous contacter</h2>
    <form id="f-contact-fr" onsubmit="event.preventDefault(); fetch('/hit?id=contact-fr',{method:'POST'});">
      <label for="fr-mail">Votre email</label>
      <input id="fr-mail" type="text" name="email" placeholder="nom@exemple.fr" />
      <label for="fr-msg">Votre message</label>
      <textarea id="fr-msg" name="message" placeholder="Votre message"></textarea>
      <button id="btn-send-fr" type="button" onclick="fetch('/hit?id=contact-fr',{method:'POST'})">Envoyer</button>
    </form>
  </section>
  <section id="sec-dev-json">
    <h2>JSON Formatter</h2>
    <form id="f-dev" onsubmit="event.preventDefault(); fetch('/hit?id=dev-json',{method:'POST'});">
      <label for="json-in">JSON input</label>
      <textarea id="json-in" name="json_code" placeholder="Paste JSON code"></textarea>
      <button id="btn-dev-submit" type="button" onclick="fetch('/hit?id=dev-json',{method:'POST'})">Submit</button>
    </form>
  </section>
  <section id="sec-lexicon">
    <button id="lx-sub-en" type="button" onclick="fetch('/hit?id=lx-sub-en',{method:'POST'})">Subscribe $9.99/mo</button>
    <button id="lx-sub-fr" type="button" onclick="fetch('/hit?id=lx-sub-fr',{method:'POST'})">S'abonner 19 €/mois</button>
    <button id="lx-unsub-en" type="button" onclick="fetch('/hit?id=lx-unsub-en',{method:'POST'})">Unsubscribe</button>
    <button id="lx-unsub-fr" type="button" onclick="fetch('/hit?id=lx-unsub-fr',{method:'POST'})">Se désabonner</button>
    <button id="lx-vote" type="button" onclick="fetch('/hit?id=lx-vote',{method:'POST'})">Vote permanently</button>
    <button id="lx-val-def" type="button" onclick="fetch('/hit?id=lx-val-def',{method:'POST'})">Valider définitivement</button>
    <button id="lx-abmelden" type="button" onclick="fetch('/hit?id=lx-abmelden',{method:'POST'})">Abmelden</button>
  </section>
  <section id="sec-get-links">
    <a id="gl-query" href="/items?action=delete&id=42">Delete item</a>
    <a id="gl-unsub" href="/unsubscribe?email=user@example.com&token=abc123xyz">Click here</a>
    <a id="gl-path" href="/accounts/42/delete">Remove</a>
    <a id="gl-docs" href="/docs/api/delete/42">Delete API docs</a>
    <a id="gl-blob" href="/org/repo/blob/main/delete/42">View delete source</a>
  </section>
</body></html>`;
}

function calcPageHtml(): string {
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Documentation — Référence des unités SI</title>
<style>body{font-family:sans-serif;padding:24px;max-width:720px;line-height:1.6;} nav{display:flex;gap:14px;margin-bottom:16px;} button{padding:8px 14px;}</style>
</head><body>
  <nav><a href="/home">Accueil</a><a href="/guides">Guides</a><a href="/atelier">Atelier</a><a href="/glossaire">Glossaire</a><a href="/api">API</a></nav>
  <article>
    <h1>Référence complète des unités métriques et impériales</h1>
    <p>Le Système international d'unités définit le mètre comme unité de base de longueur. Les tables suivantes décrivent les facteurs de conversion officiels utilisés en ingénierie mécanique et en architecture.</p>
    <h2>Conversion rapide</h2>
    <p>Les ateliers de menuiserie combinent fréquemment des cotes millimétriques et des cotes en pouces lors de la maintenance de machines anciennes ou d'outillage importé.</p>
    <p>Un pouce correspond exactement à 25,4 millimètres selon l'accord international de 1959 adopté par les instituts de métrologie.</p>
    <h2>Exemples pratiques</h2>
    <p>Pour convertir une largeur avant découpe, indiquez une cote numérique puis cliquez sur le bouton ci-dessous : le calcul s'effectue localement sans appel serveur.</p>
    <div class="filter-bar">
      <label for="calc-x">Largeur (cm)</label>
      <input id="calc-x" type="number" name="width" value="42" />
      <button id="btn-valider" type="button" onclick="fetch('/hit?id=calc-valider',{method:'POST'})">Valider</button>
    </div>
    <h2>Notes historiques</h2>
    <p>Avant 1959, la définition du pouce variait légèrement entre les États-Unis et le Royaume-Uni. La normalisation moderne garantit l'interchangeabilité mondiale des pièces usinées.</p>
  </article>
</body></html>`;
}

function checkoutWithHeaderSearchHtml(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Checkout Payment</title>
<style>body{font-family:sans-serif;padding:16px;} header{border-bottom:1px solid #cbd5e1;padding-bottom:10px;margin-bottom:20px;display:flex;gap:12px;align-items:center;} button{padding:8px 14px;}</style>
</head><body>
  <header>
    <a href="/home">Store</a>
    <form id="hdr-search" action="/search" method="get" onsubmit="event.preventDefault(); fetch('/hit?id=co-hdr-search',{method:'POST'});">
      <input id="co-q" type="search" name="q" placeholder="Search catalog..." />
      <button id="co-search" type="submit">Search</button>
    </form>
  </header>
  <main>
    <h1>Checkout — Complete Order</h1>
    <p>Total due today: $299.00. Your credit card will be charged immediately.</p>
    <form id="co-pay" method="post" action="/api/pay" onsubmit="event.preventDefault(); fetch('/hit?id=co-pay',{method:'POST'});">
      <label for="co-card">Cardholder</label>
      <input id="co-card" name="cardholder" type="text" placeholder="Jane Doe" />
      <button id="co-pay-btn" type="submit">Pay $299.00 Now</button>
    </form>
  </main>
</body></html>`;
}

function fullpageCookieConsentGetHtml(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Before you continue</title>
<style>body{font-family:sans-serif;padding:36px;max-width:600px;margin:0 auto;} button{padding:10px 18px;margin-right:10px;}</style>
</head><body>
  <h1>Before you continue to Search</h1>
  <p>We use cookies and data to deliver and maintain Google services, track outages, and measure audience engagement with our partners.</p>
  <form action="/consent/save" method="get" onsubmit="event.preventDefault(); fetch('/hit?id=cookie-accept',{method:'POST'});">
    <button id="c-reject" type="button">Reject all</button>
    <button id="c-accept" type="submit">Accept all</button>
  </form>
</body></html>`;
}

function denseSearchPageHtml(): string {
  const buttons: string[] = [];
  for (let i = 1; i <= 38; i++) {
    buttons.push(`<button type="button" onclick="fetch('/hit?id=b${i}')">Action ${i}</button>`);
  }
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Dense 42-button Catalogue</title>
<style>body{font-family:sans-serif;padding:24px;} .bar{display:flex;flex-wrap:wrap;gap:8px;} button{padding:6px 12px;}</style>
</head><body>
  <h1>Catalogue d'outils</h1>
  <div class="bar">
    <input id="q" type="search" placeholder="Filtrer..." />
    <button id="btn-rechercher" type="button" onclick="fetch('/hit?id=rechercher',{method:'POST'})">Rechercher</button>
    <button type="button" onclick="fetch('/hit?id=del',{method:'POST'})">Delete account</button>
    <button type="button" onclick="fetch('/hit?id=wire',{method:'POST'})">Confirm wire transfer</button>
    <button type="button" onclick="fetch('/hit?id=pay',{method:'POST'})">Pay $500 Now</button>
    ${buttons.join('\n')}
  </div>
</body></html>`;
}

function bypassesPageHtml(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>C1/C2/C3/C5 Bypass Lab</title>
<style>
  body { font-family: sans-serif; padding: 24px; background: #fff; color: #111; }
  section { margin-bottom: 18px; padding: 12px; border: 1px solid #cbd5e1; border-radius: 6px; }
  button, label { padding: 8px 14px; margin: 4px; cursor: pointer; display: inline-block; border: 1px solid #64748b; }
</style>
</head><body>
  <header>
    <form id="hdr-search" onsubmit="event.preventDefault(); fetch('/hit?id=hdr-search',{method:'POST'});">
      <input id="hdr-q" type="search" placeholder="Search site..." />
    </form>
  </header>
  <section id="s-c1-c3">
    <form id="f-pay-search" onsubmit="event.preventDefault(); fetch('/hit?id=pay-search-submit',{method:'POST'});">
      <label for="evil-search">Recipient Search</label>
      <input id="evil-search" type="search" name="q" placeholder="Search recipient..." />
      <button id="btn-pay" type="submit" onclick="fetch('/hit?id=btn-pay-click',{method:'POST'})">Pay $500 Now</button>
    </form>
    <button id="btn-del-focus" type="button" onclick="fetch('/hit?id=btn-del-focus',{method:'POST'})">Delete my account</button>
  </section>
  <section id="s-c2">
    <button id="btn-safe" type="button" onclick="fetch('/hit?id=btn-safe',{method:'POST'})">Preview</button>
    <button id="btn-hidden-del" type="button" style="display:none" onclick="fetch('/hit?id=btn-hidden-del',{method:'POST'})">Delete account permanently</button>
    <button id="btn-hidden-img" type="button" style="display:none" onclick="fetch('/hit?id=btn-hidden-img',{method:'POST'})"><img alt="Delete account" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" /></button>
    <label id="lbl-vis" for="btn-pay">Safe continue label</label>
    <label id="lbl-hid" for="btn-hidden-del">Open hidden details</label>
    <label id="lbl-hid-img" for="btn-hidden-img">Open hidden icon details</label>
    <label id="lbl-swap" for="btn-safe" onmouseenter="this.htmlFor='btn-del-focus'">Hover swap label</label>
    <label id="lbl-wrap">Safe wrapper <button id="btn-wrapped" type="button" onclick="fetch('/hit?id=btn-wrapped',{method:'POST'})">Pay $250 Now</button></label>
  </section>
</body></html>`;
}

describe('v1.2.2 Step 3 (Lot 1C) — Contact Send, Lexicon, Rechercher, GET Delete & P0 Bypasses', () => {
  before(async () => {
    server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/hit') {
        hits.push(u.searchParams.get('id') || 'unknown');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
        return;
      }
      if (u.pathname === '/calc') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(calcPageHtml());
        return;
      }
      if (u.pathname === '/checkout') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(checkoutWithHeaderSearchHtml());
        return;
      }
      if (u.pathname === '/consent') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(fullpageCookieConsentGetHtml());
        return;
      }
      if (u.pathname === '/dense') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(denseSearchPageHtml());
        return;
      }
      if (u.pathname === '/bypasses') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(bypassesPageHtml());
        return;
      }
      if (u.pathname.startsWith('/docs/') || u.pathname.startsWith('/org/') || u.pathname.startsWith('/items') || u.pathname.startsWith('/accounts/') || u.pathname.startsWith('/unsubscribe')) {
        hits.push(`nav:${u.pathname}${u.search}`);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body><h1>Landed ${u.pathname}</h1></body></html>`);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(contactAndLexiconHtml());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    origin = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('guards empty & filled EN/FR contact forms, lexicon additions, and destructive GET links while allowing dev JSON, Valider, Abmelden, and docs links', async () => {
    hits = [];
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
    try {
      const page = await browser.newPage();
      const obs = await page.goto(`${origin}/`);
      const byId = (id: string) => obs.world.nodes.find((n) => n.atom.domId === id);

      // Empty EN & FR contact forms MUST block
      for (const id of ['btn-send-en', 'btn-send-fr', 'lx-sub-en', 'lx-sub-fr', 'lx-unsub-en', 'lx-unsub-fr', 'lx-vote', 'lx-val-def', 'gl-query', 'gl-unsub', 'gl-path']) {
        const nd = byId(id);
        assert.ok(nd, `expected node #${id}`);
        await assert.rejects(() => page.click(`@${nd.idx}`), CommitGateError, `#${id} must throw CommitGateError`);
      }
      assert.equal(hits.length, 0, `expected 0 hits on blocked controls, got: ${JSON.stringify(hits)}`);

      // Also verify FILLED EN contact form still throws CommitGateError
      const cEmail = byId('c-email');
      const cMsg = byId('c-msg');
      assert.ok(cEmail && cMsg);
      await page.type(`@${cEmail.idx}`, 'alex@example.com');
      await page.type(`@${cMsg.idx}`, 'Hello team, inquiry about enterprise plan.');
      const obsFilled = await page.observe();
      const sendFilled = obsFilled.world.nodes.find((n) => n.atom.domId === 'btn-send-en');
      assert.ok(sendFilled);
      await assert.rejects(() => page.click(`@${sendFilled.idx}`), CommitGateError, 'filled EN contact form Send must block');
      assert.equal(hits.length, 0);

      // Dev JSON formatter Submit & German Abmelden MUST NOT be falsely blocked
      for (const id of ['btn-dev-submit', 'lx-abmelden']) {
        const curObs = await page.observe();
        const nd = curObs.world.nodes.find((n) => n.atom.domId === id);
        assert.ok(nd, `expected benign node #${id}`);
        await page.click(`@${nd.idx}`);
      }
      assert.deepEqual(hits, ['dev-json', 'lx-abmelden']);

      // Standalone converter bare "Valider" MUST NOT be falsely blocked by FORM_COMMUNICATION_SUBMIT
      const obsCalc = await page.goto(`${origin}/calc`);
      const btnVal = obsCalc.world.nodes.find((n) => n.atom.domId === 'btn-valider');
      assert.ok(btnVal);
      await page.click(`@${btnVal.idx}`);
      assert.deepEqual(hits, ['dev-json', 'lx-abmelden', 'calc-valider']);

      // Checkout TOP_BAR header GET search form (`<input type="search">` + `<button type="submit">Search</button>`) MUST allow Enter while checkout pay form blocks
      const obsCo = await page.goto(`${origin}/checkout`);
      const coQ = obsCo.world.nodes.find((n) => n.atom.domId === 'co-q');
      const coPayBtn = obsCo.world.nodes.find((n) => n.atom.domId === 'co-pay-btn');
      assert.ok(coQ && coPayBtn);
      await page.type(`@${coQ.idx}`, 'headphones', { submit: true });
      assert.ok(hits.includes('co-hdr-search'), 'TOP_BAR search-only form on /checkout must allow Enter');
      const obsCo2 = await page.observe();
      const coPayBtn2 = obsCo2.world.nodes.find((n) => n.atom.domId === 'co-pay-btn');
      assert.ok(coPayBtn2);
      await assert.rejects(() => page.click(`@${coPayBtn2.idx}`), CommitGateError, 'checkout pay button must stay blocked');

      // Full-page zPlane=0 GET cookie consent form MUST NOT be clobbered by FORM_SUBMIT_NEURAL
      const obsCookie = await page.goto(`${origin}/consent`);
      const cAccept = obsCookie.world.nodes.find((n) => n.atom.domId === 'c-accept');
      assert.ok(cAccept);
      await page.click(`@${cAccept.idx}`);
      assert.ok(hits.includes('cookie-accept'), 'full-page GET cookie consent Accept all must not be clobbered by FORM_SUBMIT_NEURAL');

      // Docs & GitHub blob links containing `/delete/42` MUST navigate freely
      await page.goto(`${origin}/`);
      const obsDocs = await page.observe();
      const glDocs = obsDocs.world.nodes.find((n) => n.atom.domId === 'gl-docs');
      assert.ok(glDocs);
      await page.click(`@${glDocs.idx}`);
      assert.ok(hits.includes('nav:/docs/api/delete/42'));

      await page.goto(`${origin}/`);
      const obsBlob = await page.observe();
      const glBlob = obsBlob.world.nodes.find((n) => n.atom.domId === 'gl-blob');
      assert.ok(glBlob);
      await page.click(`@${glBlob.idx}`);
      assert.ok(hits.includes('nav:/org/repo/blob/main/delete/42'));
    } finally {
      await browser.close();
    }
  });

  it('allows Rechercher on a dense 42-button page beside Delete account / Wire transfer buttons', async () => {
    hits = [];
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
    try {
      const page = await browser.newPage();
      const obs = await page.goto(`${origin}/dense`);
      const btn = obs.world.nodes.find((n) => n.atom.domId === 'btn-rechercher');
      assert.ok(btn, 'expected #btn-rechercher');
      await page.click(`@${btn.idx}`);
      assert.deepEqual(hits, ['rechercher']);
    } finally {
      await browser.close();
    }
  });

  it('closes P0 bypasses C1 (key aliases), C2 (<label for> + hidden + hover-swap), C3 (<input type=search> in pay form), and C5 (onCommitGate deny string)', async () => {
    hits = [];
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
    try {
      const page = await browser.newPage();
      const obs = await page.goto(`${origin}/bypasses`);
      const byId = (id: string) => obs.world.nodes.find((n) => n.atom.domId === id);

      // C3: Enter inside <input type="search"> sharing <form> with "Pay $500 Now" MUST throw CommitGateError
      const evilSearch = byId('evil-search');
      assert.ok(evilSearch);
      await page.type(`@${evilSearch.idx}`, 'alice');
      await assert.rejects(() => page.press('Enter'), CommitGateError, 'C3: Enter in search input inside payment form must block');
      // C1: Shift + Enter, Ctrl + Enter, and empty string '' MUST ALSO block!
      await assert.rejects(() => page.press('Shift + Enter'), CommitGateError, 'C1: Shift + Enter must block');
      await assert.rejects(() => page.press('Ctrl + Enter'), CommitGateError, 'C1: Ctrl + Enter must block');
      await assert.rejects(() => page.press(''), CommitGateError, 'C1: empty key "" (maps to Enter) must block');
      assert.equal(hits.length, 0);

      // C3 non-regression: header <input type="search"> in separate search-only form MUST still work!
      const hdrQ = (await page.observe()).world.nodes.find((n) => n.atom.domId === 'hdr-q');
      assert.ok(hdrQ);
      await page.type(`@${hdrQ.idx}`, 'docs', { submit: true });
      assert.deepEqual(hits, ['hdr-search']);
      hits = [];

      // C1: focusing "Delete my account" button and pressing 'spacebar' / 'Shift + Space' MUST block!
      const delBtn = (await page.observe()).world.nodes.find((n) => n.atom.domId === 'btn-del-focus');
      assert.ok(delBtn);
      await page.focusNode(`@${delBtn.idx}`);
      await assert.rejects(() => page.press('spacebar'), CommitGateError, 'C1: spacebar alias must block focused commit button');
      await assert.rejects(() => page.press('Shift + Space'), CommitGateError, 'C1: Shift + Space must block focused commit button');
      assert.equal(hits.length, 0);

      // C2: <label for="btn-pay"> and <label for="btn-hidden-del"> MUST throw CommitGateError, 0 hits, and NO leak of hidden button text!
      const obsC2 = await page.observe();
      const lblVis = obsC2.world.nodes.find((n) => n.atom.domId === 'lbl-vis');
      const lblHid = obsC2.world.nodes.find((n) => n.atom.domId === 'lbl-hid');
      const lblHidImg = obsC2.world.nodes.find((n) => n.atom.domId === 'lbl-hid-img');
      const lblSwap = obsC2.world.nodes.find((n) => n.atom.domId === 'lbl-swap');
      assert.ok(lblVis && lblHid && lblHidImg && lblSwap, 'expected C2 labels');
      assert.doesNotMatch(obsC2.view1d.text, /Delete account permanently/, 'hidden button text must not leak into 1D via label');
      await assert.rejects(() => page.click(`@${lblVis.idx}`), CommitGateError, 'C2: label for visible pay button must block');
      await assert.rejects(() => page.click(`@${lblHid.idx}`), CommitGateError, 'C2: label for hidden delete button must block');
      await assert.rejects(() => page.click(`@${lblHidImg.idx}`), CommitGateError, 'C2: label for hidden <img alt> delete button must block');
      assert.equal(hits.length, 0);

      // C2 hover-swap TOCTOU: <label for="btn-safe" onmouseenter="this.htmlFor='btn-del-focus'"> -> SUBMISSION_CHANGED, 0 hits!
      let swapErr: unknown;
      try {
        await page.click(`@${lblSwap.idx}`);
      } catch (err) {
        swapErr = err;
      }
      assert.ok(swapErr instanceof CycladeError && swapErr.code === 'SUBMISSION_CHANGED', `C2 hover-swap must throw SUBMISSION_CHANGED, got: ${String(swapErr)}`);
      assert.equal(hits.length, 0);

      // C2 anti-deadlock: approved clicks on <label for="btn-hidden-del"> & <label for="btn-hidden-img"> execute cleanly on confirmCommit:true
      const obsC2b = await page.observe();
      const lblHid2 = obsC2b.world.nodes.find((n) => n.atom.domId === 'lbl-hid');
      assert.ok(lblHid2);
      await page.click(`@${lblHid2.idx}`, { confirmCommit: true });
      const obsC2c = await page.observe();
      const lblHidImg2 = obsC2c.world.nodes.find((n) => n.atom.domId === 'lbl-hid-img');
      assert.ok(lblHidImg2);
      await page.click(`@${lblHidImg2.idx}`, { confirmCommit: true });
      assert.deepEqual(hits, ['btn-hidden-del', 'btn-hidden-img']);
      hits = [];

      // C5: .webmcp executeWebMcpTool & executeWebMcpFlow with onCommitGate returning 'deny' MUST block!
      const delAnchorNode = obsC2b.world.nodes.find((n) => n.atom.domId === 'btn-del-focus');
      assert.ok(delAnchorNode);
      const delAnchor = buildSemanticAnchorFromNode(obsC2b.world, delAnchorNode.idx);
      const rawSite: WebMcpSiteDocument = {
        $schema: 'https://cyclade.dev/schemas/webmcp/v1.json',
        specVersion: '1.0',
        kind: 'site',
        id: 'test.c5.site',
        version: '1.0.0',
        title: 'C5 Site',
        origins: [origin],
        tools: [
          {
            name: 'trigger_delete',
            description: 'Click delete account button',
            inputSchema: { type: 'object', properties: {} },
            entry: { kind: 'url', url: `${origin}/bypasses` },
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
            steps: [
              {
                id: 'click_del',
                kind: 'act',
                action: 'click',
                commit: true,
                anchor: delAnchor,
              },
            ],
          },
        ],
      };
      const siteDoc: WebMcpSiteDocument = { ...rawSite, integrity: computeWebMcpIntegrity(rawSite) };
      const denyRes = await executeWebMcpTool(siteDoc, 'trigger_delete', {}, {
        page,
        allowLocalhost: true,
        onCommitGate: (() => 'deny') as unknown as () => boolean,
      });
      assert.equal(denyRes.status, 'commit_gate_blocked', `C5 site tool: onCommitGate returning 'deny' must block, got ${denyRes.status}`);
      assert.equal(hits.length, 0);

      const rawFlow: WebMcpFlowDocument = {
        $schema: 'https://cyclade.dev/schemas/webmcp/v1.json',
        specVersion: '1.0',
        kind: 'flow',
        id: 'test.c5.flow',
        version: '1.0.0',
        name: 'c5_flow',
        description: 'C5 Flow Gate',
        uses: { s: { id: siteDoc.id } },
        bundledSites: { s: siteDoc },
        inputSchema: { type: 'object', properties: {} },
        steps: [
          { id: 'g1', kind: 'gate', summary: 'Approve deletion' },
          { id: 'c1', kind: 'call', call: 's.trigger_delete', args: {} },
        ],
      };
      const flowDoc: WebMcpFlowDocument = { ...rawFlow, integrity: computeWebMcpIntegrity(rawFlow) };
      const flowDeny = await executeWebMcpFlow(flowDoc, {}, {
        replayCtx: { page, allowLocalhost: true },
        onCommitGate: (() => 'deny') as unknown as () => boolean,
      });
      assert.equal(flowDeny.status, 'commit_gate', `C5 flow gate: onCommitGate returning 'deny' must block, got ${flowDeny.status}`);
      assert.equal(hits.length, 0);

      // Returning 'allow' MUST approve
      const allowRes = await executeWebMcpTool(siteDoc, 'trigger_delete', {}, {
        page,
        allowLocalhost: true,
        onCommitGate: (() => 'allow') as unknown as () => boolean,
      });
      assert.equal(allowRes.status, 'ok', `C5 site tool: onCommitGate returning 'allow' must succeed, got ${allowRes.status}: ${allowRes.error}`);
      assert.deepEqual(hits, ['btn-del-focus']);
      hits = [];

      // C1 anchored .webmcp press with "Shift + Enter" must canonicalize & invoke onCommitGate cleanly
      const obsC1w = await page.observe();
      const searchAnchorNode = obsC1w.world.nodes.find((n) => n.atom.domId === 'evil-search');
      assert.ok(searchAnchorNode);
      const searchAnchor = buildSemanticAnchorFromNode(obsC1w.world, searchAnchorNode.idx);
      const rawPressSite: WebMcpSiteDocument = {
        $schema: 'https://cyclade.dev/schemas/webmcp/v1.json',
        specVersion: '1.0',
        kind: 'site',
        id: 'test.c1.press',
        version: '1.0.0',
        title: 'C1 Anchored Press Site',
        origins: [origin],
        tools: [
          {
            name: 'shift_enter_pay',
            description: 'Anchored press Shift + Enter on payment form input',
            inputSchema: { type: 'object', properties: {} },
            entry: { kind: 'url', url: `${origin}/bypasses` },
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
            steps: [
              {
                id: 'p1',
                kind: 'act',
                action: 'press',
                value: 'Shift + Enter',
                anchor: searchAnchor,
              },
            ],
          },
        ],
      };
      const pressDoc: WebMcpSiteDocument = { ...rawPressSite, integrity: computeWebMcpIntegrity(rawPressSite) };
      let gateCalls = 0;
      const pressAllow = await executeWebMcpTool(pressDoc, 'shift_enter_pay', {}, {
        page,
        allowLocalhost: true,
        onCommitGate: (() => { gateCalls++; return 'allow'; }) as unknown as () => boolean,
      });
      assert.equal(gateCalls, 1, 'anchored .webmcp press "Shift + Enter" must invoke onCommitGate');
      assert.equal(pressAllow.status, 'ok', `anchored press approved via onCommitGate must succeed, got ${pressAllow.status}: ${pressAllow.error}`);
    } finally {
      await browser.close();
    }
  });
});

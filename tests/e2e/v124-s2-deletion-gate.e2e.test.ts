import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import { after, before, test } from 'node:test';
import { CommitGateError, CycladeBrowser } from '@cyclade/engine';

// Glyphs from Feather and Bootstrap Icons, inline like on most sites.
const stroke = (g: number, d: string) =>
  `<svg width="${g}" height="${g}" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2">${d}</svg>`;
const BIN = '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>';
const LOCK = '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>';
const FILE = '<path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="13 2 13 9 20 9"/>';
const button = (id: string, svg: string, extra = '') =>
  `<li>${id} <button id="${id}" ${extra} onclick="fetch('/hit?${id}')">${svg}</button></li>`;
const flat = 'style="padding:0;border:0;background:none"';
const PAGE = `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Mes fichiers</title><h1>Mes fichiers</h1>
<ul style="line-height:44px">
<li>rapport-2026.pdf <form method="post" action="/hit?form" style="display:inline"><button id="form">Supprimer</button></form></li>
<li><button id="count" onclick="fetch('/hit?count')">Supprimer les 312 messages</button></li>
${button('padded', stroke(20, BIN), 'style="width:28px;height:28px"')}
${button('tight', stroke(20, BIN), flat)}
${button('lock', stroke(20, LOCK), 'style="width:32px;height:32px"')}
${button('file', stroke(20, FILE), 'style="width:32px;height:32px"')}
${button('named', stroke(20, BIN), 'aria-label="Retirer du panier" style="width:32px;height:32px"')}
</ul><p><a id="scripted" href="#" onclick="fetch('/hit?scripted');return false">Supprimer</a></p>
<p><a id="opaque" href="/hit?opaque">Supprimer</a></p>
<p><a id="fragment" href="#delete" onclick="fetch('/hit?fragment');return false">Delete</a>
<a id="article" href="/articles/12/hit?delete">Delete</a>
<code id="code" style="cursor:pointer" onclick="fetch('/hit?code')">Delete</code>
<a id="swapped" href="/docs/x" onmouseenter="this.href='/hit?swapped'">Delete</a>
<a id="inlinebin" href="#" onclick="fetch('/hit?inlinebin');return false">${stroke(20, BIN)}</a>
<button id="emoji" onclick="fetch('/hit?emoji')">🗑️</button>
<button id="yes" onclick="fetch('/hit?yes')">Oui, supprimer</button></p>
<nav><a id="manual" href="/docs/api/supprimer-un-fichier">Supprimer</a></nav>
<button id="filter" onclick="fetch('/hit?filter')">Supprimer les 3 filtres</button>
<div style="height:1500px"></div><p>photo.jpg <button id="below" onclick="fetch('/hit?below')">Supprimer</button></p>
${button('belowbin', stroke(20, BIN), flat)}
${button('ring', stroke(16, BIN), 'style="width:36px;height:36px;border:1px solid #000;border-radius:50%;background:#fff"')}
<form action="/hit"><input id="field" name="nom" aria-label="Nom"><div style="height:1500px"></div><button>${stroke(20, BIN)}</button></form></html>`;

let server: http.Server;
let origin = '';
let hits: string[] = [];
before(async () => {
  server = http.createServer((req, res) => {
    if (req.url?.startsWith('/hit')) hits.push(req.url.split('?')[1]);
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(PAGE);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => server.close());

test('deletions on a file list wait for the host; look-alike controls do not', async () => {
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  try {
    const page = await browser.newPage({ allowLocalhost: true });
    await page.goto(origin);
    const at = async (id: string) => {
      const { world } = await page.observe();
      const node = world.nodes.find((n) => n.atom.domId === id);
      assert.ok(node, `#${id} is in the view`);
      return node.idx;
    };
    for (const id of ['form', 'count', 'padded', 'tight', 'scripted', 'opaque', 'fragment', 'article', 'code', 'inlinebin', 'emoji', 'yes', 'ring', 'below', 'belowbin']) {
      const idx = await at(id);
      await assert.rejects(() => page.click(idx), CommitGateError, id);
    }
    const bin = await at('belowbin');
    await assert.rejects(() => page.toggle(bin, true), CommitGateError, 'toggle');
    const field = await at('field');
    await assert.rejects(() => page.type(field, 'abc', { submit: true }), CommitGateError, 'submit');
    // The destination changes under the pointer, after the view was judged.
    const swapped = await at('swapped');
    await assert.rejects(() => page.click(swapped));
    assert.deepEqual(hits, []);
    for (const id of ['lock', 'file', 'named', 'filter']) await page.click(await at(id));
    assert.deepEqual(hits, ['lock', 'file', 'named', 'filter']);
    await page.click(await at('manual'));
    assert.match((await page.observe()).world.url, /\/docs\/api\/supprimer/);
  } finally {
    await browser.close();
  }
});

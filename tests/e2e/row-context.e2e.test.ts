import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser, projectWorldTo1D } from '@cyclade/engine';

const action = (ref: string, label: string, disabled = false) =>
  `<button ${disabled ? 'disabled' : ''} onclick="document.querySelector('h1').textContent='Selected ${ref} ${label}'">${label}</button>`;
const refs = (prefix: string) => Array.from({ length: 6 }, (_, i) => prefix + '-' + (101 + i));
const invoices = (prefix: string) => `<table>
  <thead><tr><th>Reference</th><th>Client</th><th>Total</th><th>Action</th></tr></thead>
  <tbody>${refs(prefix).map((ref, i) => `<tr><td>${ref}</td><td>${i % 2 ? '' : 'Acme | Paris'}</td>
    <td style="text-align:right">${i % 2 ? '9' : '3 075,41'} €</td><td>${action(ref, 'Open', i === 2)}</td></tr>`).join('')}</tbody></table>`;
const gridRefs = ['INV-115', 'INV-151', 'INV-1150', 'INV-105'];
const fixtures: Record<string, string> = {
  '/twin': `<div style="display:flex;gap:35px">${invoices('INV')}${invoices('RET')}</div>`,
  '/rows': `<table><thead><tr><th>Ref</th><th>From</th><th>Amount</th><th>Action</th></tr></thead>
    <tbody>${refs('TX').map((ref, i) => `<tr><td><a href="#x">${ref}</a></td>
      <td>${i % 2 ? 'A | B' : 'New York<br>Financial services<br>Solutions'}</td>
      <td><span>${i % 2 ? '99' : '191 816'}</span></td><td>${action(ref, 'Review')}${action(ref, 'Print')}</td></tr>`).join('')}</tbody></table>`,
  '/grid': `<div role="grid"><div role="row"><div role="columnheader">Reference</div>
    <div role="columnheader">Client</div><div role="columnheader">Actions</div></div>
    ${gridRefs.map((ref, i) => `<div role="row"><div role="gridcell"><b>${ref}</b></div>
      <div role="gridcell">${i === 1 ? '' : 'Very long client name with several words that will wrap'}</div>
      <div role="gridcell">${action(ref, 'Review')}${action(ref, 'Print')}</div></div>`).join('')}</div>`,
  '/captions': `<div style="display:flex;gap:40px">${['Sales', 'Returns'].map(section =>
    `<section><h2>${section}</h2>${invoices('INV').replaceAll('Selected ', 'Selected ' + section + ' ')}</section>`).join('')}</div>`,
  '/frames': ['INV', 'RET'].map(prefix =>
    `<iframe style="width:550px;height:340px" srcdoc="<style>td,th{padding:9px}</style>${invoices(prefix).replaceAll('"', '&quot;')}"></iframe>`).join(' '),
  '/stacked': '<style>tr{display:grid;grid-template-columns:125px 155px}td{padding:3px}</style>' + invoices('INV'),
  '/clipped': '<div style="width:240px;overflow:hidden">' + invoices('RET').replace('<table>', '<table style="width:510px">') + '</div>',
  '/spans': `<table><tr><th>Order</th><th>Customer</th><th>Location</th><th>Action</th></tr>
    <tr><th scope="row">ORD-200</th><td rowspan="2">Ada</td><td>Brussels</td><td><button>Open | edit</button></td></tr>
    <tr><th scope="row">ORD-201</th><td>London</td><td><button>Open</button></td></tr>
    <tr><th scope="row">ORD-202</th><td colspan="2">Pickup</td><td><button>Open</button></td></tr>
    <tr><td>ORD-203</td><td style="visibility:hidden">HIDDENCLIENT</td><td>REDACC</td>
      <td><input aria-label="Password" type="password" value="TRUESECRET"></td></tr></table>`,
};

// Read only the bounded projection. Reject a mixed row even if it includes the desired label.
function readRow(text: string, ref: string, labels: readonly string[]): string[] {
  const match = new RegExp('\\b' + ref + '\\b');
  const hits = text.split('\n').filter(line => !line.startsWith('# ') && match.test(line));
  assert.equal(hits.length, 1, ref + '\n' + text);
  const line = hits[0];
  assert.deepEqual(line.match(/\b[A-Z]+-\d+\b/g), [ref], line);
  const buttons = [...line.matchAll(/\[(@\d+) btn "([^"]+)"/g)];
  assert.deepEqual(buttons.map(b => b[2]), labels, line);
  assert.equal(line.includes('disabled'), ref === 'INV-103' || ref === 'RET-103', line);
  return buttons.map(b => b[1]);
}

test('Cyclade-1D keeps visible row identities attached to repeated actions', { timeout: 60_000 }, async t => {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><style>body{font:17px sans-serif} th,td{padding:9px 14px}
      table{border-collapse:collapse}th{background:#eee}button{padding:4px}
      [role=row]{display:grid;grid-template-columns:140px 155px 250px;align-items:center;padding:8px;border-bottom:1px solid #ccc}
      </style><h1>Accounts</h1>${fixtures[req.url!]}`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port;
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();

  for (const [path, ids, labels] of [
    ['/twin', [...refs('INV'), ...refs('RET')], ['Open']],
    ['/rows', refs('TX'), ['Review', 'Print']],
    ['/grid', gridRefs, ['Review', 'Print']],
  ] as const) {
    await t.test(path, async () => {
      const { world } = await page.goto(url + path);
      const { text } = projectWorldTo1D(world, { maxChars: 1200 });
      assert.ok(text.length <= 1200);
      const handles = ids.flatMap(ref => readRow(text, ref, labels));
      assert.equal(new Set(handles).size, ids.length * labels.length);
      assert.equal(text.match(/\[@\d+ btn /g)?.length, handles.length);
      if (path === '/twin') {
        assert.equal(text.match(/^\| Reference \| Client \| Total \| Action \|$/gm)?.length, 2, text);
        assert.ok(text.includes('| INV-101 | Acme \\| Paris | 3 075,41 € |'), text);
        assert.ok(text.includes('| RET-102 |  | 9 € |'), text);
      }
      if (path === '/grid') assert.match(text, /\| INV-151 \|  \| \[@\d+ btn "Review"/);
      // Exercise every enabled action, using fresh handles after every click.
      let view = text;
      for (const ref of ids) {
        if (ref === 'INV-103' || ref === 'RET-103') continue;
        for (const [i, label] of labels.entries()) {
          const clicked = await page.click(readRow(view, ref, labels)[i]);
          view = projectWorldTo1D(clicked.world, { maxChars: 1200 }).text;
          assert.ok(view.includes('Selected ' + ref + ' ' + label), view);
        }
      }
    });
  }

  await t.test('identical references in adjacent sections stay under their own title', async () => {
    const { world } = await page.goto(url + '/captions');
    const { text } = projectWorldTo1D(world, { maxChars: 1200 });
    const [sales, returns] = text.split('## Returns\n');
    assert.match(sales, /## Sales\n\| Reference/);
    const [first] = readRow(sales, 'INV-105', ['Open']);
    const [second] = readRow(returns, 'INV-105', ['Open']);
    assert.notEqual(first, second);
    assert.match((await page.click(second)).view1d.text, /Selected Returns INV-105 Open/);
  });

  await t.test('independent frames can reuse the same local cell indices', async () => {
    const { view1d } = await page.goto(url + '/frames');
    for (const ref of [...refs('INV'), ...refs('RET')]) readRow(view1d.text, ref, ['Open']);
  });

  await t.test('stacked cells keep their row, fully clipped actions stay absent', async () => {
    const { view1d } = await page.goto(url + '/stacked');
    for (const ref of refs('INV')) readRow(view1d.text, ref, ['Open']);
    const clipped = await page.goto(url + '/clipped');
    assert.match(clipped.view1d.text, /RET-101/);
    assert.doesNotMatch(clipped.view1d.text, /Open|Action|Total|3 075/);
  });

  await t.test('spanning cells, hidden content, quoted labels and masked values', async () => {
    const { world } = await page.goto(url + '/spans');
    const { text } = projectWorldTo1D(world, { taintedValues: new Set(['REDACC']) });
    assert.match(text, /\| ORD-200 \| Ada \| Brussels \|/);
    const label = text.match(/btn ("Open [^"]+")/);
    assert.ok(label);
    assert.equal(JSON.parse(label[1]), 'Open | edit');
    assert.match(text, /\| ORD-201 \|  \| London \|/);
    assert.match(text, /\| ORD-202 \| Pickup \|  \|/);
    assert.match(text, /\| ORD-203 \|  \| ••• \| .*password .*"•••"/);
    assert.doesNotMatch(text, /HIDDENCLIENT|TRUESECRET|REDACC/);
  });
});

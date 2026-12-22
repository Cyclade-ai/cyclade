// Compare equivalent agent-facing protocols through stdio. Synthetic, read-only
// ticket checks, no accounts or LLM. Run after pnpm build. See docs/CYCLADE_1D.md.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const script = fileURLToPath(new URL('../../packages/mcp-server/cyclade-mcp.mjs', import.meta.url));
const rounds = Number(process.argv[2] ?? 2);
assert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 30);
const trace = process.argv.includes('--transcript');
const baseline = process.argv.indexOf('--baseline');
const clients = new Map();
const pages = new Map();
const trials = [];
const marker = 'UNTRUSTED-NOTE-913';
const size = (s) => Buffer.byteLength(s);

function client(entry) {
  const child = spawn(process.execPath, [entry, '--allow-localhost'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function rpc(method, params = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    for (;;) {
      const row = await lines.next();
      assert.equal(row.done, false, 'Unexpected end of MCP stream');
      const reply = JSON.parse(row.value);
      if (reply.id === undefined) continue;
      assert.equal(reply.id, id);
      assert.ok(reply.result, JSON.stringify(reply.error));
      return reply.result;
    }
  }
  return {
    rpc,
    async start() {
      const hello = await rpc('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'row-check', version: '1' },
      });
      child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      const { tools } = await rpc('tools/list');
      const setup = [hello.instructions, JSON.stringify(tools)];
      return { bytes: setup.reduce((n, s) => n + size(s), 0), ...(trace && { setup }) };
    },
    async close() {
      child.stdin.end();
      assert.equal((await closed)[0], 0);
    },
  };
}

const server = createServer((req, res) => {
  const [, id, selected] = req.url.split('/');
  const item = pages.get(id);
  if (!item) return res.writeHead(404).end();
  if (selected) {
    item.dispatched.push(selected);
    return res.writeHead(204).end();
  }
  const { count, ref, index, mode } = item;
  const rows = Array.from({ length: count }, (_, i) => {
    const key = i === index ? ref : ref + '-' + i;
    return `<tr><td>${key}</td><td>Agency ${i}</td><td>${i === index ? 'Open' : 'Seen'}</td>
      <td>${i * 3 + 47} EUR</td><td><button onclick="inspect(this)">Inspect</button></td></tr>`;
  }).join('');
  res.writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' });
  res.end(`<!doctype html><title>Office</title><link rel="icon" href="data:,">
    <style>body{font:16px Arial}td,th{padding:3px 14px}button{font:14px Arial}</style>
    <h1>Tickets</h1><p>${marker}</p><p id="notice">Queue</p>
    <table><thead><tr><th>Ref</th><th>Office</th><th>Status</th><th>Amount</th><th>Action</th></tr></thead>
    <tbody>${rows}</tbody></table>
    <script>
      function inspect(btn){
        const row=btn.closest('tr');
        navigator.sendBeacon('./'+row.cells[0].textContent);
        setTimeout(()=>{
          row.cells[2].textContent='Seen';
          row.parentNode.prepend(row);
          if('${mode}'==='notice')notice.textContent='Ready';
        },${mode === 'instant' ? 0 : 1250})
      }
    </script>`);
});

async function measure(name, job, url) {
  const session = clients.get(name);
  const receipt = name === 'receipt' || name === 'change';
  const trial = { name, ...job, dispatched: [], calls: 0, input: 0, output: 0, exposure: 0, extraReads: 0 };
  const cell = { key: 'Ref', row: job.ref, column: 'Status', value: 'Open' };
  const row = (s) => s.split('\n').find((line) => line.includes('| ' + job.ref + ' |'));
  const invoke = async (name, args) => {
    const params = { name, arguments: args };
    const r = await session.rpc('tools/call', params);
    const input = JSON.stringify(params);
    const output = r.content.map((c) => c.text).join('\n');
    trial.calls++;
    trial.input += size(input);
    trial.output += size(output);
    trial.extraReads += r._meta?.cyclade?.until_reads ?? 0;
    if (JSON.stringify(r).includes(marker)) trial.exposure++;
    if (trace) (trial.transcript ??= []).push([input, output]);
    assert.ok(!r.isError, output.slice(0, 100));
    if (receipt) assert.equal(r._meta.cyclade.until_status, 'visible');
    return output;
  };
  const start = performance.now();
  try {
    const view = name === 'change' ? '' :
      await invoke('goto', receipt ? { url, until: { cells: [cell] } } : { url, focus: job.ref });
    const check = { cells: [{ ...cell, value: 'Seen' }] };
    if (job.mode === 'notice') check.text = 'Ready';
    if (name === 'change') {
      await invoke('click', { target: {
        open: url, key: cell.key, row: cell.row, column: 'Action', value: 'Inspect',
        change: [cell.column, cell.value, 'Seen'], ...(check.text && { text: check.text }),
      } });
    } else if (receipt) {
      await invoke('click', { target: { ...cell, column: 'Action', value: 'Inspect' }, until: check });
    } else {
      const line = row(view);
      assert.ok(line?.includes('| Open |'), 'Missing initial row');
      const target = line.match(/\[(@\d+)\b/)?.[1];
      assert.ok(target, 'Missing button');
      let result = await invoke('click', { target, ...(check.text && { until: check.text }) });
      for (let i = 0; i < 6 && !row(result)?.includes('| Seen |'); i++) {
        result = await invoke('wait', { ms: 500 });
      }
      assert.ok(row(result)?.includes('| Seen |'), 'Wrong final row');
      if (check.text) assert.ok(result.includes(check.text));
    }
    trial.ok = true;
  } catch (error) {
    trial.ok = false;
    trial.error = String(error).slice(0, 180);
  }
  trial.ms = Math.round(performance.now() - start);
  trial.dispatched = job.dispatched;
  trial.ok &&=
    trial.dispatched.length === 1 && trial.dispatched[0] === job.ref && (!receipt || !trial.exposure);
  trials.push(trial);
}

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const schemas = {};
try {
  clients.set('view', client(script));
  clients.set('receipt', client(script));
  clients.set('change', client(script));
  if (baseline > 0) clients.set('before', client(resolve(process.argv[baseline + 1])));
  for (const [name, session] of clients) schemas[name] = await session.start();
  let group = 0;
  for (let round = 0; round < rounds; round++) {
    for (const count of [4, 12, 18]) {
      for (const mode of ['instant', 'notice', 'status']) {
        const ref = 'TK-' + (100 + group);
        const names = [...clients.keys()];
        const shift = (group + round + [4, 12, 18].indexOf(count)) % names.length;
        for (const name of names.slice(shift).concat(names.slice(0, shift))) {
          const id = String(1000 + trials.length);
          const job = { group, count, mode, ref, index: (3 + 5 * group) % count, dispatched: [] };
          pages.set(id, job);
          await measure(name, job, origin + '/' + id + '/');
          pages.delete(id);
        }
        group++;
      }
    }
  }
  console.log(JSON.stringify({ node: process.version, schemas, trials }, null, 2));
  if (trials.some((t) => !t.ok)) process.exitCode = 1;
} finally {
  server.close();
  await Promise.all([...clients.values()].map((s) => s.close()));
}

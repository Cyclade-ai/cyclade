import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test(
  'WebMCP learns the record, preserves it across repairs and checks live effects',
  { timeout: 75_000 },
  async (t) => {
    const events: string[] = [];
    let feed: ServerResponse | undefined;
    let notify!: () => void;
    const remounted = new Promise<void>((resolve) => {
      notify = resolve;
    });
    let ids = ['TK-10', 'TK-11', 'TK-12'];
    let caption = 'Inspect';
    let layout = 'standard';
    let kind = 'click';
    function control(id: string) {
      switch (kind) {
        case 'type':
          return `<input aria-label="Note" oninput="if(this.value==='Review'&&!this.seen){this.seen=true;pick('${id}')}">`;
        case 'select':
          return `<select aria-label="Office" onchange="pick('${id}')"><option>Paris</option><option>Lille</option></select>`;
        case 'toggle':
          return `<input aria-label="Flag" type="checkbox" onchange="pick('${id}')">`;
        case 'named':
          return `<button onclick="pick('${id}')">${caption} ${id}</button>`;
        default:
          return `<button onclick="pick('${id}')">${caption}</button>`;
      }
    }
    function table(keys: string[]) {
      return `<table><thead><tr><th>Ticket</th><th>Related</th><th>Task</th></tr></thead>
      <tbody>${keys
        .map(
          (
            id,
          ) => `<tr>${layout === 'row-head' ? '<th><a href="#group">' + id + '</a></th>' : '<td>' + id + '</td>'}<td>${layout === 'related' ? 'TK-12' : 'Support'}</td>
      <td>${control(id)}</td></tr>`,
        )
        .join('')}</tbody></table>`;
    }
    const server = createServer((req, res) => {
      if (req.url === '/updates') {
        feed = res;
        res.writeHead(200, { 'content-type': 'text/event-stream' }).write(': connected\n\n');
        return;
      }
      if (req.url === '/remounted') {
        notify();
        return res.writeHead(204).end();
      }
      if (req.url?.startsWith('/selected/')) {
        events.push(req.url.slice('/selected/'.length));
        return res.writeHead(204).end();
      }
      res.writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' });
      res.end(`<!doctype html><meta charset="utf-8"><style>body{font:16px Arial}
      table{display:inline-table;vertical-align:top;margin-right:24px;border-collapse:collapse}
      td,th{padding:4px 12px;border:1px solid grey}input,select,button{padding:7px;font:16px Arial}
      ${layout === 'stacked' ? 'thead{display:none}td,tr{display:block}' : ''}</style>
      <h1>Tickets</h1><p id="result">Waiting</p>${layout === 'side' ? table(['X-1', 'X-2', 'X-3']) : ''}${table(ids)}
      <script>
      function pick(id){document.title=id;result.textContent='Selected '+id;navigator.sendBeacon('/selected/'+id)}
      if('${layout}'==='replace'){
        const source=new EventSource('/updates');
        source.onmessage=()=>{
          document.querySelector('tbody').innerHTML=document.querySelector('tbody').innerHTML;
          source.close();navigator.sendBeacon('/remounted')
        }
      }
      </script>`);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const url = 'http://127.0.0.1:' + addr.port + '/';
    const temp = mkdtempSync(join(tmpdir(), 'cyclade-learn-'));
    const webmcpDir = join(temp, 'docs'),
      overlaysDir = join(temp, 'patches');
    const path = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController } = await import(path);
    const mcp = createCycladeMcpController({ allowLocalhost: true, webmcpDir, overlaysDir });
    t.after(async () => {
      await mcp.close();
      rmSync(temp, { recursive: true, force: true });
    });
    const call = async (tool: string, args: Record<string, unknown>, fail = false) => {
      const result = await mcp.callTool(tool, args);
      assert.equal(result.isError, fail, result.content[0].text.slice(0, 600));
      return result.content[0].text as string;
    };
    function handle(text: string, id: string) {
      const line = text.split('\n').find((l) => l.includes(id) && l.includes('[@'));
      const target = line?.match(/\[(@\d+)/)?.[1];
      assert.ok(target, text.slice(0, 700));
      return target;
    }
    const site = () => 'local.record.' + kind;
    async function replay(id: string, expectAction: boolean) {
      events.length = 0;
      const run = JSON.parse(await call('webmcp_run', { tool: site() + '/ticket', input: { id } }));
      assert.equal(run.status, expectAction ? 'ok' : 'needs_heal', JSON.stringify(run).slice(0, 500));
      assert.deepEqual(events, expectAction ? [id] : []);
      return run;
    }

    for (const action of ['click', 'type', 'select', 'toggle']) {
      await t.test(
        action + ' on repeated controls survives reordered rows, stacks and adjacent tables',
        async () => {
          kind = action;
          layout = 'standard';
          ids = ['TK-10', 'TK-11', 'TK-12'];
          await call('webmcp_inspect', { clear_trace: true });
          const view = await call('goto', { url });
          events.length = 0;
          const target = handle(view, 'TK-11');
          const args =
            kind === 'select'
              ? { option: 'Lille' }
              : kind === 'toggle'
                ? { checked: true }
                : kind === 'type'
                  ? { text: 'Review' }
                  : {};
          await call(action, { target, ...args });
          assert.deepEqual(events, ['TK-11']);
          await call('webmcp_compile', {
            name: 'ticket',
            description: 'Select a ticket',
            site_id: site(),
            sample_inputs: { id: 'TK-11' },
          });
          const doc = JSON.parse(readFileSync(join(webmcpDir, site() + '.webmcp'), 'utf8'));
          const step = doc.tools[0].steps[0];
          assert.deepEqual((step.anchor ?? step.fields[0].anchor).relativeTo, {
            relation: 'SAME_ROW',
            column: 'Ticket',
            containsDynamic: '{{input.id}}',
          });
          ids = ['TK-12', 'TK-10', 'TK-11'];
          for (layout of ['stacked', 'side', 'row-head']) await replay('TK-10', true);
        },
      );
    }

    await t.test('missing, duplicate and referenced-only identifiers cannot satisfy a row', async () => {
      kind = 'click';
      layout = 'standard';
      ids = ['TK-120', 'TK-10'];
      const missing = await replay('TK-12', false);
      assert.equal(missing.healRequest.cause, 'row_missing');
      assert.doesNotMatch(missing.nextStep, /webmcp_heal/);
      ids = ['TK-12', 'TK-12'];
      assert.equal((await replay('TK-12', false)).healRequest.cause, 'row_ambiguous');
      layout = 'related';
      ids = ['TK-10'];
      assert.equal((await replay('TK-12', false)).healRequest.cause, 'row_missing');
    });

    await t.test(
      'repair rejects a stale handle and a different row, preserves the template and never acts',
      async () => {
        kind = 'click';
        layout = 'replace';
        caption = 'Read case';
        ids = ['TK-12', 'TK-11', 'TK-10'];
        const original = readFileSync(join(webmcpDir, site() + '.webmcp'), 'utf8');
        const drift = await replay('TK-12', false);
        assert.equal(drift.healRequest.cause, 'control_changed');
        const key = drift.healRequest.patchKey;
        const repair = (ref: string, fail = true, patch_key = key) =>
          call('webmcp_heal', { site_id: site(), patch_key, handle: ref }, fail);
        const stale = handle(await call('observe', {}), 'TK-12');
        assert.ok(feed);
        feed.write('data: replace\n\n');
        await remounted;
        assert.match(await repair(stale), /changed|unavailable/);
        const view = await call('observe', {});
        assert.match(await repair(handle(view, 'TK-10')), /requested context/);
        assert.match(await repair(handle(view, 'TK-12'), true, key + ':1'), /repair key/);
        assert.equal(mcp.registry.getPatch(site()), null);
        const saved = JSON.parse(await repair(handle(view, 'TK-12'), false));
        assert.equal(saved.verifiedInView, true);
        assert.equal(saved.preservedRelation, true);
        assert.equal(saved.patchedAnchor.relativeTo, undefined);
        assert.deepEqual(events, []);
        assert.equal(readFileSync(join(webmcpDir, site() + '.webmcp'), 'utf8'), original);
        layout = 'side';
        for (const id of ['TK-11', 'TK-10', 'TK-12']) await replay(id, true);
      },
    );

    await t.test(
      'a repaired label keeps its live parameter when the identifier is also part of the button',
      async () => {
        kind = 'named';
        layout = 'standard';
        caption = 'Inspect';
        ids = ['TK-10', 'TK-11', 'TK-12'];
        await call('webmcp_inspect', { clear_trace: true });
        const view = await call('goto', { url });
        await call('click', { target: handle(view, 'TK-11') });
        await call('webmcp_compile', {
          name: 'ticket',
          description: 'Read the selected record',
          site_id: site(),
          sample_inputs: { id: 'TK-11' },
        });
        await replay('TK-10', true);
        caption = 'Read case';
        const failure = await replay('TK-12', false);
        const fix = JSON.parse(
          await call('webmcp_heal', {
            site_id: site(),
            patch_key: failure.healRequest.patchKey,
            handle: handle(await call('observe', {}), 'TK-12'),
          }),
        );
        assert.equal(fix.patchedAnchor.label, 'Read case {{input.id}}');
        assert.equal(fix.patchedAnchor.relativeTo, undefined);
        assert.deepEqual(events, []);
        await replay('TK-10', true);
        await replay('TK-11', true);
      },
    );
  },
);

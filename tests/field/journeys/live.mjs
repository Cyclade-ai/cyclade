// Manual MCP driver. One line per human or language-model decision.
// The journal holds action/response digests, never full pages or browser state.
import { createCycladeMcpController } from '../../../packages/mcp-server/cyclade-mcp.mjs';
import { createInterface } from 'node:readline';
import { createWriteStream } from 'node:fs';
import { clean, hash, pageId } from './policy.mjs';

const [dest, mission] = process.argv.slice(2);
if (!mission) throw Error('Provide a fresh journal path and the public task.');
const out = createWriteStream(dest, { flags: 'wx', mode: 0o600 });
const record = (data) => out.write(JSON.stringify(data) + '\n');
const client = createCycladeMcpController({ locale: 'en-US' });
const lines = createInterface({ input: process.stdin, terminal: false });
record({ mission, at: new Date().toISOString() });
let current = '',
  n = 0;
console.log('READY');
try {
  for await (const line of lines) {
    if (line === 'exit') break;
    try {
      const [tool, arg = {}, filter = '', max = 900] = JSON.parse(line);
      if (tool === 'note') {
        record({ note: clean(arg), step: n });
        console.log('NOTED');
        continue;
      }
      if (tool === 'view') {
        display();
        continue;
      }
      if (
        ![
          'goto',
          'click',
          'type',
          'find',
          'scroll',
          'back',
          'set_viewport',
          'observe',
          'wait',
          'press',
          'select',
          'toggle',
          'webmcp_inspect',
          'webmcp_compile',
        ].includes(tool)
      )
        throw Error('Unsupported tool');
      if (arg.save || arg.confirm_commit) throw Error('preview only');
      const start = Date.now();
      const result = await client.callTool(tool, arg, { signal: AbortSignal.timeout(35000) });
      const m = result._meta?.cyclade || {};
      current = result.content[0]?.text || '';
      const link = current.match(/\| (https:\/\/[^\s]+)/)?.[1];
      const header = current.split('\n').find((l) => l.startsWith('# viewport:'));
      const blocked =
        !!m.anti_bot ||
        /^# anti_bot: blocked|ACCESS_RESTRICTED|verify you are human|unusual traffic from/i.test(current);
      record({
        n: ++n,
        tool,
        arg,
        elapsedMs: Date.now() - start,
        ok: !result.isError,
        blocked,
        model: m.potion_loaded,
        status: m.http_status,
        path: link ? pageId(link) : undefined,
        viewport: header?.split(' | today:')[0],
        digest: hash(current),
        chars: current.length,
      });
      console.log(n, result.isError ? 'ERROR' : 'OK', link?.split('?')[0] || '', header?.split('|')[1] || '');
      display();
      if (blocked) {
        console.log('STOP');
        break;
      }
      function display() {
        let sub = current.split('\n');
        if (filter) sub = sub.filter((l) => new RegExp(filter, 'i').test(l));
        console.log(sub.join('\n').slice(0, Math.min(max, 4000)));
      }
    } catch (e) {
      console.error(clean(e.message));
    }
  }
} finally {
  lines.close();
  await client.close();
  out.end();
}

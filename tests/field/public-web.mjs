/** Opt-in read-only field checks. No external judge, credentials or side effects on accounts. */
import { createCycladeMcpController } from '../../packages/mcp-server/cyclade-mcp.mjs';

class Blocked extends Error {}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// Consume exactly the handles and feedback available to a normal MCP client.
function handle(view, pattern) {
  const match = pattern.exec(view);
  check(match?.[1], 'Expected control absent: ' + pattern.source);
  return match[1];
}

const cases = {
  python: ['https://docs.python.org/3/library/asyncio.html', async (view, call) => {
    const target = handle(view, /\[(@\d+) search "Quick search"/);
    const results = await call('type', { target, text: 'asyncio.TaskGroup', submit: true });
    check(/\[@\d+ "asyncio\.TaskGroup"\]/.test(results), 'Search result link absent');
  }],
  github: ['https://github.com/microsoft/TypeScript/issues', async (view, call) => {
    const query = view.match(/\[@\d+ combobox [^\]]*\]/)?.[0] ?? '';
    check(!/opened (?:on |by )|#\d{4,}|Iteration Plan/.test(query), 'Issue content misidentified as search label');
    const target = handle(view, /\[(@\d+) (?:select|btn) "Labels"/);
    const menu = await call('click', { target });
    check(/Filter by label/i.test(menu) && /combobox "Filter labels"/i.test(menu), 'Label filter absent');
    const closed = await call('press', { key: 'Escape' });
    check(!/combobox "Filter labels"/i.test(closed), 'Filter stayed open');
  }],
  mdn: ['https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array', async (view, call) => {
    const target = handle(view, /\[(@\d+) "Instance methods"/);
    const section = await call('click', { target });
    check(/"Instance methods" \| selected/.test(section) || /^#+ Instance methods$/m.test(section),
      'First view did not reach the selected section');
    const found = await call('find', { query: 'Array.prototype.toSorted()' });
    check(/\[@\d+ "Array\.prototype\.toSorted\(\)"/.test(found), 'Method link absent');
  }],
  data: ['https://www.data.gouv.fr/datasets/', async (view, call) => {
    const target = handle(view, /\[(@\d+) (?:input|search) [^\]]*élections présidentielles/i);
    const results = await call('type', { target, text: 'population', submit: true });
    check(/\d résultats/i.test(results) && /\[@\d+ "[^"]*population/i.test(results), 'Missing public dataset results');
  }],
  w3c: ['https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-autocomplete-list/', async (view, call) => {
    const section = await call('click', { target: handle(view, /\[(@\d+) "Example"/) });
    const target = handle(section, /\[(@\d+) combobox "State"/);
    const selected = await call('select', { target, option: 'California' });
    check(/combobox "State" = "California"/.test(selected), 'Selected state was not retained');
  }],
  wiki: ['https://fr.wikipedia.org/wiki/Paris', async (_view, call) => {
    const section = await call('find', { query: 'Jumelages' });
    check(/^#+ Jumelages/m.test(section), 'Section not visible');
    await call('set_viewport', { width: 390, height: 844, mobile: true });
    const result = await call('find', { query: 'Tour Eiffel' });
    check(/# viewport: 390x844/.test(result) && /\[@\d+ "tour Eiffel"/i.test(result), 'Mobile landmark absent');
  }],
};

const keys = process.argv.slice(2);
const runs = [];
for (const name of keys.length ? new Set(keys) : Object.keys(cases)) {
  check(Object.hasOwn(cases, name), 'Unknown case: ' + name);
  const [url, journey] = cases[name];
  const client = createCycladeMcpController({ locale: 'en-US' });
  const result = { name, url, status: 'passed', actions: [] };
  const call = async (tool, args) => {
    const start = Date.now();
    const res = await client.callTool(tool, args, { signal: AbortSignal.timeout(35_000) });
    const text = res.content[0]?.text ?? '';
    const meta = res._meta?.cyclade;
    result.actions.push({ tool, ms: Date.now() - start, http: meta?.http_status, chars: text.length });
    if (meta?.anti_bot || /^# anti_bot: blocked/m.test(text)) throw new Blocked('Access challenge');
    check(!res.isError, 'MCP ' + tool + ' failed');
    check(!(meta?.http_status >= 400), 'HTTP error on ' + tool);
    check(meta?.potion_loaded, 'Model vocabulary unavailable');
    return text;
  };
  try {
    await journey(await call('goto', { url }), call);
  } catch (error) {
    result.status = error instanceof Blocked ? 'blocked' : 'failed';
    result.reason = error.message;
    process.exitCode = 1;
  } finally {
    await client.close();
  }
  runs.push(result);
  console.error(name, result.status, result.reason ?? '');
}
console.log(JSON.stringify({ date: new Date().toISOString(), runs }, null, 2));

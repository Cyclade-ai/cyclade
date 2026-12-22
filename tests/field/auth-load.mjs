/** Real Django Admin on loopback. Account secrets go through a pipe, never the command line or report. */
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { runSoak } from './soak.mjs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CycladeBrowser, CycladeError, CausalTraceBuffer } from '@cyclade/engine';
import { createCycladeMcpController } from '../../packages/mcp-server/cyclade-mcp.mjs';

const mcp = process.argv[2] === '--mcp';
const soak = process.argv[2] === '--soak';
const args = process.argv.slice(mcp ? 3 : 2);
const levels = soak ? [2] : args.length ? args.map(Number) : mcp ? [4] : [1, 4, 8];
if (mcp && levels.some(n => n > 8)) throw Error('Limit this test to 8 independent Chrome processes');
if (!levels.every(n => Number.isInteger(n) && n >= 1 && n <= 40)) throw Error('Expected levels from 1 to 40');
const accounts = Array.from({length: Math.max(...levels)}, (_, i) => ({
  username: 'operator' + String(i).padStart(3, '0'), password: randomBytes(18).toString('hex'),
  ...(mcp ? { last_name: 'Zone' + i } : {}),
}));
const app = spawn(process.env.PYTHON || 'python3', [fileURLToPath(new URL('django_admin.py', import.meta.url))],
  {stdio: ['pipe', 'pipe', 'inherit']});
const exited = once(app, 'exit');
const lines = createInterface({input: app.stdout});
app.stdin.write(JSON.stringify(accounts) + '\n');
class TestCheck extends Error {}
function check(condition, message) { if (!condition) throw new TestCheck(message); }
// Record the failed assertion or a category, never an exception message from
// a browser, a page, the operating system or a request carrying session data.
function failureReason(error) {
  if (error instanceof TestCheck) return error.message;
  if (error instanceof CycladeError) return error.code;
  if (error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT') return 'TIMEOUT';
  if (['EPIPE', 'ECONNRESET', 'ECONNREFUSED', 'ENOENT', 'EMFILE', 'ENOMEM'].includes(error?.code)) return error.code;
  return 'UNEXPECTED_ERROR';
}
function percentile(values, p) {
  return values.length ? [...values].sort((a,b) => a-b)[Math.ceil(p * values.length) - 1] : null;
}
// Sum RSS of Node and its browser tree. Shared memory may be counted multiple times.
function sampleRSS() {
  if (process.platform === 'win32') return null;
  const rows = execFileSync('ps', ['-axo','pid=,ppid=,rss='], {encoding:'utf8'}).trim().split('\n')
    .map(line => line.trim().split(/\s+/).map(Number));
  const owned = new Set([process.pid]);
  let size;
  do {
    size = owned.size;
    for (const [pid,parent] of rows) if (parent !== app.pid && pid !== app.pid && owned.has(parent)) owned.add(pid);
  } while (size !== owned.size);
  return Math.round(rows.reduce((sum,[pid,,rss]) => sum + (owned.has(pid) ? rss : 0), 0) / 1024);
}

async function wave(browser, url, count) {
  const durations = [], failures = [], sessions = [], directories = new Set();
  const start = Date.now();
  let peakRSS = sampleRSS();
  function track(ctx) {
    check(!directories.has(ctx.downloadDir), 'duplicate directory');
    directories.add(ctx.downloadDir);
  }
  const sampler = peakRSS === null ? undefined : setInterval(() => {
    peakRSS = Math.max(peakRSS, sampleRSS());
  }, 500);
  try {
    await Promise.all(accounts.slice(0, count).map(async ({username, password}, i) => {
      const t0 = Date.now();
      const trace = new CausalTraceBuffer(50);
      let ctx, step = 'create';
      async function action(name, fn) {
        step = name;
        const t = Date.now();
        const result = await fn();
        durations.push(Date.now() - t);
        check(result.ok !== false, 'action failed');
        const view = result.view1d.text;
        const output = view + JSON.stringify(trace.list());
        check(!accounts.some(a => output.includes(a.password)), 'password in output');
        const normalized = output.toLowerCase();
        check(!accounts.some(a => a.username !== username && normalized.includes(a.username)), 'mixed accounts');
        return view;
      }
      try {
        ctx = await browser.newContext();
        track(ctx);
        const page = await ctx.newPage({ trace, confirmCommit: true });
        const login = await action('login', () => page.goto(url + '/admin/'));
        check(/password/i.test(login), 'login required');
        await action('username', () => page.type('Username:', username));
        const home = await action('password', () => page.type('Password:', password, {submit:true}));
        check(home.toLowerCase().includes(username) && /Groups/.test(home), 'account home missing');
        check(/"Users"/.test(home) === Boolean(i%2), 'incorrect permissions');
        const groups = await action('groups', () => page.click('Groups'));
        const field = groups.match(/\[(@\d+) (?:input|search)[^\]]*\]\s+\[@\d+ btn "Search"/)?.[1];
        check(field, 'search field missing');
        const query = 'Operations-' + String(i).padStart(4,'0');
        const filtered = await action('filter', () => page.type(field, query, { submit:true }));
        check(filtered.includes(query) && /1 result/.test(filtered), 'wrong results');
        await action('reports', () => page.goto(url + '/reports/'));
        const [file] = await Promise.all([page.waitForDownload(15000), action('download', () => page.click('Download report'))]);
        check(file.state === 'completed' && dirname(file.path) === ctx.downloadDir &&
          readFileSync(file.path, 'utf8') === username, 'wrong report');
        step = 'snapshot';
        const state = await ctx.storageState();
        check(state.cookies.some(c => c.name === 'sessionid' && c.httpOnly), 'no session');
        await ctx.close();
        ctx = await browser.newContext({storageState:state});
        track(ctx);
        const restored = await ctx.newPage({ trace });
        const resumed = await action('restore', () => restored.goto(url + '/admin/'));
        check(resumed.toLowerCase().includes(username), 'wrong restored identity');
        await action('logout', () => restored.click('Log out'));
        const loggedOut = await action('verify logout', () => restored.goto(url + '/admin/'));
        check(/password/i.test(loggedOut) && !loggedOut.toLowerCase().includes(username), 'logout failed');
        await ctx.close();
        ctx = await browser.newContext({storageState:state});
        track(ctx);
        const stale = await ctx.newPage({ trace });
        const revoked = await action('revoked session', () => stale.goto(url + '/admin/'));
        check(/password/i.test(revoked) && !revoked.toLowerCase().includes(username), 'session still valid');
        sessions.push(Date.now() - t0);
      } catch (error) {
        failures.push({i,step,reason:failureReason(error),elapsedMs:Date.now()-t0});
      } finally { await ctx?.close(); }
    }));
  } finally { clearInterval(sampler); }
  const elapsedMs = Date.now()-start;
  const usage = process.memoryUsage();
  const nodeMiB = Object.fromEntries(['rss','heapUsed','external','arrayBuffers']
    .map(key => [key, Math.round(usage[key] / 1048576)]));
  const result = {count, idleRSS:sampleRSS(), nodeMiB, passed:sessions.length, elapsedMs, actions:durations.length, actionP50:percentile(durations,.5),
    actionP95:percentile(durations,.95), actionMax:percentile(durations,1), sessionP95:percentile(sessions,.95),
    peakRSS, openPages:browser.pages().length, leftoverDirectories:[...directories].filter(d => existsSync(d)).length, failures};
  console.error(JSON.stringify(result));
  if (failures.length || result.openPages || result.leftoverDirectories) process.exitCode = 1;
  return result;
}

// One controller and fresh browser per MCP client. Keep traces in memory.
async function mcpWave(url, count) {
  const started = Date.now();
  const completed = await Promise.allSettled(accounts.slice(0, count).map(async ({username, password}, i) => {
    const api = createCycladeMcpController({ allowLocalhost:true, allowCommitLocalhost:true });
    try {
      async function call(tool, args) {
        const res = await api.callTool(tool, args, {signal:AbortSignal.timeout(30000)});
        if (args.until || args.target?.change) {
          check(res._meta?.cyclade?.until_status === 'visible', 'missing receipt for ' + tool);
          check(!/operator\d+|Zone\d+|https?:\/\/|PAGE-DIRECTIVE/i.test(JSON.stringify(res)), 'record in receipt');
        }
        const output = JSON.stringify([res, api.trace.list()]);
        check(!accounts.some(a => output.includes(a.password)), 'password in output');
        check(!accounts.some(a => a.username !== username && output.toLowerCase().includes(a.username)), 'mixed accounts');
        check(!res.isError, 'MCP ' + tool + ' failed');
        return res.content[0].text;
      }
      const login = await call('goto', {url:url+'/admin/'});
      check(/password/i.test(login), 'missing login');
      await call('type', {target:'Username:', text:username});
      const home = await call('type', {target:'Password:', text:password, submit:true});
      check(home.toLowerCase().includes(username) && /"Users"/.test(home) === Boolean(i%2), 'wrong role');
      if (i%2) {
        // The authorized staff account can see the directory in the browser.
        // Neither receipt should forward its contents to the MCP client.
        const zone = accounts[i].last_name;
        await call('click', {target:'Users', until:{cells:[
          {key:'Username', row:username, column:'Last name', value:zone},
        ]}});
        await call('click', {target:{key:'Last name', row:zone, column:'Username', value:username},
          until:{url:url+'/admin/auth/user/'+(i+1)+'/change/'}});
      }
      const target = {open:url+'/queue/',key:'Owner',row:username,column:'Action',value:'Inspect',
        change:['Status','Open','Seen'],text:'Ready'};
      await call('click', {target});
      const duplicate = await api.callTool('click', {target}, {signal:AbortSignal.timeout(30000)});
      check(duplicate.isError && duplicate.content[0].text.includes('ROW_PRECONDITION'), 'repeat was not stopped');
      check(!/operator\d+|PAGE-DIRECTIVE|https?:\/\//i.test(JSON.stringify(duplicate)), 'record in error');
      const reports = await call('goto', {url:url+'/reports/'});
      check(reports.includes('Reports for ' + username), 'incorrect report');
      check(/Previews 1\b/.test(reports), 'server did not record exactly one preview');
      await call('goto', {url:url+'/admin/'});
      await call('click', {target:'Log out'});
      const out = await call('goto', {url:url+'/admin/'});
      check(/password/i.test(out) && !out.toLowerCase().includes(username), 'session still active');
    } finally { await api.close(); }
  }));
  const failures = completed.flatMap((r,i) => r.status === 'rejected' ? [{i, reason:failureReason(r.reason)}] : []);
  if (failures.length) process.exitCode = 1;
  return {count, passed:count-failures.length, elapsedMs:Date.now()-started, failures};
}

let browser;
try {
  const ready = await Promise.race([once(lines,'line'), exited.then(() => null)]);
  check(ready, 'Django failed to start. Install Django in a temporary Python environment.');
  const {url, django} = JSON.parse(ready[0]);
  if (!mcp) browser = await CycladeBrowser.launch({ allowLocalhost:true });
  const results = [];
  if (soak) {
    await runSoak(process.argv[3], () => wave(browser,url,2));
  } else for (const count of levels) {
    results.push(mcp ? await mcpWave(url, count) : await wave(browser, url, count));
    if (process.exitCode) break;
  }
  if (!soak) console.log(JSON.stringify({date:new Date(), django, mode:mcp ? 'mcp' : 'sdk', node:process.version, results}, null, 2));
} finally {
  app.stdin.end();
  await browser?.close();
  await exited;
}

/** Local Django with disposable accounts. Verify writes independently of the browser UI. */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { CycladeBrowser } from '@cyclade/engine';
import { createCycladeMcpController } from '../../packages/mcp-server/cyclade-mcp.mjs';

class FixtureFailure extends Error {}
function check(test, name) {
  if (!test) throw new FixtureFailure(name);
}

const n = Number(process.argv[2] ?? 4);
check(Number.isInteger(n) && n >= 1 && n <= 16, 'Use 1 to 16 local accounts.');
const users = Array.from({ length: n }, (_, i) => ({
  username: 'staff' + String(i).padStart(3, '0'),
  password: randomBytes(20).toString('hex'),
}));
const app = spawn(
  process.env.PYTHON || 'python3',
  [fileURLToPath(new URL('django_admin.py', import.meta.url))],
  { stdio: ['pipe', 'pipe', 'inherit'] },
);
const exited = once(app, 'exit');
const lines = createInterface({ input: app.stdout });
app.stdin.write(JSON.stringify(users) + '\n');
const browsers = [];
try {
  const ready = await Promise.race([once(lines, 'line'), exited.then(() => null)]);
  check(ready, 'Local Django did not start.');
  const { url, django } = JSON.parse(ready[0]);
  // Only the admin login can send POST. A separate QA browser allows one known operation.
  const login = ({ method, url: dest }) =>
    method === 'GET' || (method === 'POST' && dest === url + '/admin/login/?next=/admin/');
  const auth = await CycladeBrowser.launch({ allowLocalhost: true, httpPolicy: login });
  browsers.push(auth);
  const options = { allowLocalhost: true, engine: auth.engine };
  const review = await CycladeBrowser.launch({ ...options, httpPolicy: 'safe-methods' });
  browsers.push(review);
  const qa = await CycladeBrowser.launch({
    ...options,
    httpPolicy: ({ method, url: dest }) =>
      method === 'GET' || (method === 'POST' && dest === url + '/queue/'),
  });
  browsers.push(qa);

  function verify(view, user, count) {
    check(view.includes('Reports for ' + user) && view.includes('Previews ' + count), 'Wrong server state');
    check(
      users.every((u) => !view.includes(u.password) && (u.username === user || !view.includes(u.username))),
      'Identity mix',
    );
  }
  const results = await Promise.allSettled(
    users.map(async ({ username, password }) => {
      const ctx = await auth.newContext();
      let state;
      try {
        const p = await ctx.newPage({ confirmCommit: true });
        await p.goto(url + '/admin/');
        await p.type('Username:', username);
        const home = await p.type('Password:', password, { submit: true });
        check(home.view1d.text.toLowerCase().includes(username), 'Login failed');
        state = await ctx.storageState();
        check(
          state.cookies.some((c) => c.name === 'sessionid' && c.httpOnly),
          'Missing HTTP-only session',
        );
      } finally {
        await ctx.close();
      }
      for (const [browser, count] of [
        [review, 0],
        [qa, 1],
      ]) {
        const session = await browser.newContext({ storageState: state });
        try {
          const page = await session.newPage({ confirmCommit: true });
          verify((await page.goto(url + '/reports/')).view1d.text, username, 0);
          const query = { key: 'Owner', rows: [username], columns: ['Status'] };
          const open = { open: url + '/queue/' };
          const before = await page.readCells(query, open);
          check(before.ok && before.values[0][0] === 'Open', 'Queue before');
          const action = await page.click(
            { key: 'Owner', row: username, column: 'Action', value: 'Inspect' },
            { strict: true, ...(count ? { until: 'Ready' } : {}) },
          );
          check(action.ok, 'No gesture');
          if (count) check(action.until?.status === 'visible', 'Missing update');
          const after = await page.readCells(query, open);
          check(after.ok && after.values[0][0] === (count ? 'Seen' : 'Open'), 'Reloaded state');
          verify((await page.goto(url + '/reports/')).view1d.text, username, count);
        } finally {
          await session.close();
        }
      }
    }),
  );
  const failures = results.filter((r) => r.status === 'rejected');
  if (failures.length) {
    const reason = failures[0].reason;
    throw new Error(
      'Django sessions failed: ' +
        failures.length +
        ' (' +
        (reason instanceof FixtureFailure ? reason.message : reason.name) +
        ')',
    );
  }
  check(
    auth.httpPolicyStats.blocked === 0 &&
      review.httpPolicyStats.blocked === n &&
      qa.httpPolicyStats.blocked === 0,
    'Unexpected decision count',
  );
  check(
    browsers.every((b) => !b.httpPolicyStats.commandErrors && !b.httpPolicyStats.policyErrors),
    'Policy errors',
  );

  const api = createCycladeMcpController({ ...options, httpPolicy: login, allowCommit: true });
  try {
    const { username, password } = users[0];
    async function call(name, args) {
      const out = await api.callTool(name, args);
      check(!out.isError && !JSON.stringify(out).includes(password), 'Unexpected MCP result');
      return out.content[0].text;
    }
    await call('goto', { url: url + '/admin/' });
    await call('type', { target: 'Username:', text: username });
    await call('type', { target: 'Password:', text: password, submit: true });
    await call('goto', { url: url + '/queue/' });
    const denied = await api.callTool('click', {
      target: { key: 'Owner', row: username, column: 'Action', value: 'Inspect' },
    });
    check(
      denied.isError && denied._meta?.http_policy?.blocked === 1 && !denied._meta.http_policy.before_call,
      'Expected an explicit HTTP denial',
    );
    check(!/staff|PAGE-DIRECTIVE|https?:\/\//i.test(JSON.stringify(denied)), 'Unexpected receipt text');
    verify(await call('goto', { url: url + '/reports/' }), username, 0);
  } finally {
    await api.close();
  }
  console.log(
    JSON.stringify({
      django,
      accounts: n,
      login: auth.httpPolicyStats,
      review: review.httpPolicyStats,
      approved: qa.httpPolicyStats,
      unchanged: n,
      changedOnce: n,
      mcpUnchanged: true,
    }),
  );
} finally {
  for (const b of browsers.reverse()) await b.close();
  app.stdin.end('\n');
  await exited;
}

/** Temporary JupyterLab with token login, an isolated workspace and no notebook execution. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createCycladeMcpController } from '../../packages/mcp-server/cyclade-mcp.mjs';

const home = mkdtempSync(join(tmpdir(), 'cyclade-lab-'));
const workspace = join(home, 'workspace');
const runtime = join(home, 'runtime');
mkdirSync(workspace);
writeFileSync(join(workspace, 'Pilot-report.txt'), 'Test workspace');
const lab = spawn(process.env.PYTHON || 'python3', ['-m', 'jupyterlab', '--no-browser',
  '--ServerApp.ip=127.0.0.1', '--ServerApp.terminals_enabled=False', '--ServerApp.allow_remote_access=False'],
  { cwd:workspace, stdio:'ignore', env:{ PATH:process.env.PATH, HOME:home, JUPYTER_RUNTIME_DIR:runtime,
    JUPYTER_CONFIG_DIR:join(home,'config'), JUPYTER_DATA_DIR:join(home,'data') } });
const exit = once(lab, 'exit').catch(() => []);
const api = createCycladeMcpController({ allowLocalhost:true, allowCommitLocalhost:true });
try {
  let info;
  for (let n=0; n<300 && lab.pid && lab.exitCode === null; n++) {
    try {
      info = JSON.parse(readFileSync(join(runtime, 'jpserver-' + lab.pid + '.json'), 'utf8'));
      break;
    } catch { await sleep(100); }
  }
  if (!info?.token || !Number.isInteger(info.port)) throw Error('Temporary JupyterLab failed to start with token login');
  const url = 'http://127.0.0.1:' + info.port;
  const actions = [];
  async function call(tool, args) {
    const t = Date.now();
    const res = await api.callTool(tool, args, {signal:AbortSignal.timeout(30000)});
    if (JSON.stringify([res, api.trace.list()]).includes(info.token)) throw Error('Test token in output');
    if (res.isError || res._meta?.cyclade?.anti_bot) throw Error('Failed JupyterLab step ' + tool);
    actions.push({tool, ms:Date.now()-t});
    return res.content[0].text;
  }
  const login = await call('goto', {url:url+'/lab'});
  const target = login.match(/\[(@\d+) password "Password or token:/)?.[1];
  if (!target) throw Error('Login field missing');
  let view = await call('type', {target, text:info.token, submit:true});
  if (!/\[@\d+\b/.test(view)) throw Error('Empty first authenticated view');
  // The workspace and its file list are separate requests. Never resubmit the login.
  for (let n = 0; !view.includes('Pilot-report.txt') && n < 5; n++) {
    view = await call('wait', {ms: 650});
  }
  // Decline the optional news prompt only in this throwaway environment.
  const decline = view.match(/\[(@\d+) btn "No"/)?.[1];
  if (decline && view.includes('official Jupyter news')) view = await call('click',{target:decline});
  if (!view.includes('Pilot-report.txt')) throw Error('Workspace missing after login');
  const out = await call('goto',{url:url+'/logout'});
  if (!out.includes('Successfully logged out')) throw Error('Logout failed');
  const again = await call('goto',{url:url+'/lab'});
  if (!again.includes('Password or token:') || again.includes('Pilot-report.txt')) throw Error('Session still active');
  console.log(JSON.stringify({date:new Date(),status:'passed',actions},null,2));
} finally {
  await api.close();
  if (lab.pid && lab.exitCode === null) {
    lab.kill('SIGTERM');
    const timer = setTimeout(() => lab.kill('SIGKILL'), 5000);
    await exit;
    clearTimeout(timer);
  }
  rmSync(home, {recursive:true,force:true});
}

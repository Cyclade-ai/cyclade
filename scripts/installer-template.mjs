#!/usr/bin/env node
// Cyclade Browser. Apache-2.0. Built by scripts/build-installer.mjs.
// Use "node cyclade.mjs --client codex" or omit --client for local CLI use.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';

const settings = /*OPTIONS*/null;
const files = /*PACKAGES*/null;
const args = process.argv.slice(2);
const json = args.includes('--json');
const help = 'Usage  node cyclade.mjs [--client <name>] [--offline] [--dry-run] [--json]\n' +
  'Install the local runtime and verify the model and browser. Only a named client is configured.\n' +
  'Clients  codex, cursor, vscode, claude-desktop, claude-code, windsurf, antigravity, gemini, vibe\n' +
  'After setup  node cyclade.mjs doctor  or  node cyclade.mjs observe https://example.com';

function install() {
  if (!files) throw new Error('Build the installer with pnpm build:installer first.');
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 20 || (major === 20 && minor < 18)) throw new Error('Install Node.js 20.18 or newer, then retry.');
  const home = path.resolve(process.env.CYCLADE_HOME || path.join(os.homedir(), '.cyclade'));
  const hash = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  const base = path.join(home, 'runtime');
  const target = path.join(base, process.platform + '-' + process.arch + '-' + hash.slice(0, 20));
  const relative = 'node_modules/@cyclade/mcp/cyclade-cli.mjs';
  const cli = path.join(target, relative);
  const marker = path.join(target, '.complete');
  const ready = () => fs.existsSync(cli) && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === hash;
  if (ready()) return cli;
  if (args[0] !== 'setup') throw new Error('Run node cyclade.mjs once to install the local runtime.');
  const { values, tokens } = parseArgs({ args: args.slice(1), tokens: true, options: settings.setupFlags });
  if (new Set(tokens.map(t => t.name)).size !== tokens.length) throw new Error('Specify each setup option only once.');
  if (values.client !== undefined && !settings.clientNames.includes(values.client.toLowerCase().trim())) {
    throw new Error('Choose a client from ' + settings.clientNames.join(', ') + '.');
  }
  if (values['dry-run']) {
    const plan = { ok: true, ready: false, stage: 'runtime-preview', runtime: target, installed: false };
    console.log(json ? JSON.stringify(plan) : 'Preview only. Would install the runtime in ' + target + ' before checking the browser and models.');
    return;
  }
  if (values.offline) throw new Error('Run node cyclade.mjs once online to install the local runtime.');
  if (fs.existsSync(target)) throw new Error('Incomplete runtime preserved at ' + target + '. Move it aside before retrying.');
  if (!json) console.error('Preparing the local runtime with npm…');
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(path.join(base, '.install-'));
  try {
    for (const [file, data] of Object.entries(files)) fs.writeFileSync(path.join(stage, file), Buffer.from(data, 'base64'));
    // Only fixed switches reach the Windows shell. Client names and paths never do.
    execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier', '--omit=dev'], {
      cwd: stage, shell: process.platform === 'win32', windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'],
    });
    if (!fs.existsSync(path.join(stage, relative))) throw new Error('Incomplete Cyclade package.');
    // Only prune this private staging directory. Never touch a shared npm
    // installation or an existing user's runtime.
    const bin = path.join(stage, 'node_modules/onnxruntime-node/bin/napi-v6');
    if (!fs.existsSync(path.join(bin, process.platform, process.arch, 'onnxruntime_binding.node'))) {
      throw new Error('No bundled ONNX CPU runtime for ' + process.platform + '/' + process.arch + '.');
    }
    for (const [dir, keep] of [[bin, process.platform], [path.join(bin, process.platform), process.arch]]) {
      for (const child of fs.readdirSync(dir, { withFileTypes: true })) {
        if (child.isDirectory() && child.name !== keep) fs.rmSync(path.join(dir, child.name), { recursive: true });
      }
    }
    fs.writeFileSync(path.join(stage, '.complete'), hash);
    try { fs.renameSync(stage, target); } catch (error) { if (!ready()) throw error; }
    return cli;
  } finally {
    fs.rmSync(stage, { force: true, recursive: true });
  }
}

if (args.length === 1 && ['--version', '-v'].includes(args[0]) && settings) {
  console.log(settings.version);
  process.exit(0);
}
if (args.length === 0 || args[0].startsWith('-')) args.unshift('setup');
if (args[0] === 'setup' && (args.includes('--help') || args.includes('-h'))) console.log(help);
else {
  try {
    const cli = install();
    if (cli) {
      process.argv = [process.execPath, cli, ...args];
      await import(pathToFileURL(cli).href);
    }
  } catch (error) {
    const message = error.code === 'ENOENT' && error.syscall?.includes('npm')
      ? 'Install Node.js with npm and retry.' : error.message;
    if (json) console.log(JSON.stringify({ ok: false, ready: false, stage: 'runtime', error: message }));
    else console.error('Setup stopped. ' + message);
    process.exitCode = 1;
  }
}

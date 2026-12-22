// Build a portable installer from the four actual npm packages in this checkout.
// No runtime credentials, native libraries, model files or client config are embedded.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { packRelease } from './pack-release.mjs';
import { setupFlags, clientNames } from '../packages/mcp-server/setup.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dest = path.resolve(process.argv[2] || path.join(root, 'dist/cyclade.mjs'));
const stage = fs.mkdtempSync(path.join(tmpdir(), 'cyclade-package-'));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const dependencies = {};
try {
  for (const { file, cwd, pkg } of packRelease(stage).values()) {
    dependencies[pkg.name] = 'file:' + file;
    for (const name of Object.keys(pkg.dependencies ?? {})) {
      if (!name.startsWith('@cyclade/')) {
        dependencies[name] = read(path.join(cwd, 'node_modules', name, 'package.json')).version;
      }
    }
  }
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ name: 'cyclade-local', private: true, dependencies }, null, 2));
  execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-fund', '--no-audit',
    '--registry=https://registry.npmjs.org'], { cwd: stage, shell: process.platform === 'win32', windowsHide: true });
  const lock = read(path.join(stage, 'package-lock.json'));
  for (const [name, pkg] of Object.entries(lock.packages)) {
    if (!name) continue;
    const local = name.startsWith('node_modules/@cyclade/') && pkg.resolved === dependencies[name.slice('node_modules/'.length)];
    if (!pkg.integrity || (!local && !/^https:\/\/registry\.npmjs\.org\//.test(pkg.resolved)) ||
        (name.includes('/@cyclade/') && !local)) throw new Error('Unexpected dependency source for ' + name);
  }
  const files = {};
  for (const file of ['package.json', 'package-lock.json', ...fs.readdirSync(stage).filter(f => f.endsWith('.tgz')).sort()]) {
    files[file] = fs.readFileSync(path.join(stage, file)).toString('base64');
  }
  const template = fs.readFileSync(new URL('./installer-template.mjs', import.meta.url), 'utf8');
  const names = { clientNames, setupFlags, version: read(path.join(root, 'packages/mcp-server/package.json')).version };
  const code = template.replace('/*OPTIONS*/null', () => JSON.stringify(names))
    .replace('/*PACKAGES*/null', () => JSON.stringify(files));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, code);
  console.log('Installer', dest, createHash('sha256').update(code).digest('hex'));
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}

// One set of tarballs for the installer, CI and a manually approved npm release.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const dirs = ['shared-types', 'cdp-core', 'engine', 'mcp-server'];
const shared = ['LICENSE', 'NOTICE', 'README.md'];

function targets(field) {
  if (typeof field === 'string') return [field.replace(/^\.\//, '')];
  return Object.values(field ?? {}).flatMap(targets);
}

function verifyFiles(pkg, files) {
  const paths = new Set(files.map(f => f.path));
  const required = ['package.json', ...shared, ...targets([pkg.main, pkg.types, pkg.bin, pkg.exports])];
  if (pkg.name === '@cyclade/mcp') {
    required.push('MODEL_MANIFEST.json', 'skills/cyclade-browser/SKILL.md',
      'skills/cyclade-browser/agents/openai.yaml', 'setup.mjs', ...pkg.files);
  }
  for (const file of required) {
    if (!paths.has(file)) throw new Error(pkg.name + ' missing ' + file);
  }
  const allowed = pkg.name === '@cyclade/mcp'
    ? /^(?:[\w-]+\.(?:mjs|d\.ts)|MODEL_MANIFEST\.json|skills\/cyclade-browser\/(?:SKILL\.md|agents\/openai\.yaml))$/
    : /^dist\/[\w/-]+\.(?:js|d\.ts)$/;
  for (const file of paths) {
    if (shared.includes(file) || file === 'package.json') continue;
    if (!allowed.test(file)) throw new Error(pkg.name + ' unexpected file ' + file);
  }
}

export function packRelease(stage) {
  const { version } = read(path.join(root, 'package.json'));
  const packed = new Map();
  for (const dir of dirs) {
    const cwd = path.join(root, 'packages', dir);
    const pkg = read(path.join(cwd, 'package.json'));
    const name = '@cyclade/' + (dir === 'mcp-server' ? 'mcp' : dir);
    if (pkg.name !== name || pkg.version !== version || pkg.private || pkg.license !== 'Apache-2.0') {
      throw new Error('Expected public ' + name + '@' + version + ' under Apache-2.0');
    }
    // Resolve workspace dependencies in declaration order. pnpm pack can vary their order.
    for (const [dep, spec] of Object.entries(pkg.dependencies ?? {})) {
      if (dep.startsWith('@cyclade/')) {
        if (!packed.has(dep) || !['workspace:*', version].includes(spec)) {
          throw new Error(name + ' inconsistent dependency ' + dep + '@' + spec);
        }
        pkg.dependencies[dep] = version;
      }
    }
    if (JSON.stringify(pkg).includes('"workspace:')) throw new Error(name + ' unresolved workspace reference');
    for (const file of ['LICENSE', 'NOTICE', ...(dir === 'mcp-server' ? ['MODEL_MANIFEST.json'] : [])]) {
      if (!fs.readFileSync(path.join(cwd, file)).equals(fs.readFileSync(path.join(root, file)))) {
        throw new Error(name + ' stale ' + file + ' (run pnpm build)');
      }
    }
    const source = path.join(stage, dir);
    fs.mkdirSync(source);
    for (const top of new Set(pkg.files.map(file => file.split('/')[0]))) {
      fs.cpSync(path.join(cwd, top), path.join(source, top), { recursive: true });
    }
    fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    // Keep a restrictive local umask from producing owner-only files in the archives.
    const bins = new Set(targets(pkg.bin));
    for (const file of fs.readdirSync(source, { recursive: true })) {
      const local = path.join(source, file);
      if (fs.lstatSync(local).isFile()) fs.chmodSync(local, bins.has(file.split(path.sep).join('/')) ? 0o755 : 0o644);
    }
    const [result] = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', '..'], {
      cwd: source, shell: process.platform === 'win32', windowsHide: true, encoding: 'utf8',
    }));
    const file = name.slice(1).replace('/', '-') + '-' + version + '.tgz';
    if (result.filename !== file || !result.size) throw new Error('Unexpected package for ' + name);
    verifyFiles(pkg, result.files);
    packed.set(name, { file, cwd, pkg });
  }
  return packed;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const stage = fs.mkdtempSync(path.join(tmpdir(), 'cyclade-release-'));
  try {
    const packed = packRelease(stage);
    const dest = process.argv[2];
    if (dest) fs.mkdirSync(dest); // Never mix releases or replace existing files.
    const sums = [];
    for (const { file } of packed.values()) {
      const archive = path.join(stage, file);
      const digest = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
      sums.push(digest + '  ' + file);
      if (dest) fs.copyFileSync(archive, path.join(dest, file), fs.constants.COPYFILE_EXCL);
    }
    if (dest) fs.writeFileSync(path.join(dest, 'SHA256SUMS'), sums.join('\n') + '\n', { flag: 'wx' });
    console.log(sums.join('\n'));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

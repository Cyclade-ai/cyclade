import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';

test('agent guide previews, installs offline, and never overwrites an edited guide', t => {
  const temp = fs.mkdtempSync(path.join(tmpdir(), 'cyclade-guide-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const cli = path.resolve('packages/mcp-server/cyclade-cli.mjs');
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'agent-skill', ...args], {
    encoding: 'utf8', env: { ...process.env, CODEX_HOME: temp },
  });
  const dir = path.join(temp, 'skills', 'cyclade-browser');
  const file = path.join(dir, 'SKILL.md');
  assert.equal(run().status, 0);
  assert.equal(fs.existsSync(dir), false);
  assert.equal(run('--apply').status, 0);
  assert.equal(run('--apply').status, 0);
  for (const part of ['SKILL.md', 'agents/openai.yaml']) {
    assert.deepEqual(fs.readFileSync(path.join(dir, part)),
      fs.readFileSync(path.join(path.dirname(cli), 'skills', 'cyclade-browser', part)));
  }
  fs.writeFileSync(file, 'local edit');
  assert.equal(run('--apply').status, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'local edit');
  assert.equal(run('--dir', path.join(temp, 'other'), '--apply').status, 0);
  assert.ok(fs.existsSync(path.join(temp, 'other', 'cyclade-browser', 'SKILL.md')));
  assert.deepEqual(fs.readdirSync(temp).sort(), ['other', 'skills']);
});

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineActionReviews } from '@cyclade/engine';
import { isResourceCommand } from '../../packages/engine/src/hands/resource-commands';

test('matches a complete short command in a single language', () => {
  for (const text of [
    'Disable all users', 'Révoquer l’accès'.normalize('NFD'), 'Gruppe löschen',
    'Ta bort gruppen', 'Kullanıcıyı sil', '계정을 삭제', 'このグループを削除しますか？', '删除用户',
  ]) assert.equal(isResourceCommand(text), true, text);
  for (const text of [
    'Group', 'Access token', 'Remove filter', 'Account settings', 'Delete Gruppe',
    'Help deleting groups', 'Delete group icon', 'Preview: delete group', 'Delete group\nCancel',
    'このグループの削除履歴', '创建账户预览', '删除用户指南', 'Archive of messages',
  ]) assert.equal(isResourceCommand(text, true), false, text);
  assert.equal(isResourceCommand('Delete', true), true);
  for (const text of ['Create group?', 'Créer un groupe', 'Gruppe erstellen', '创建账户']) {
    assert.equal(isResourceCommand(text), false, text);
    assert.equal(isResourceCommand(text, true), true, text);
  }
});

test('RuoYi dictionary actions distinguish deletion from the adjacent controls', () => {
  // Captions on the stock Vue 3 dictionary toolbar and row actions.
  assert.equal(isResourceCommand('删除'), true);
  assert.equal(isResourceCommand('删除', true), true);
  for (const label of ['搜索', '重置', '新增', '修改', '导出', '刷新缓存']) {
    assert.equal(isResourceCommand(label), false, label);
  }
});

test('FileGator extracts immediately but asks for a filename before creating an archive', () => {
  assert.equal(isResourceCommand('Unzip'), true);
  for (const label of ['Zip', 'Download', 'Copy', 'Move']) {
    assert.equal(isResourceCommand(label), false, label);
  }
});

test('Roundcube toolbar requests a review on the Delete caption', () => {
  assert.equal(isResourceCommand('Delete'), true);
  for (const label of ['Reply', 'Reply all', 'Forward', 'Mark', 'More']) {
    assert.equal(isResourceCommand(label), false, label);
  }
});

test('Jupyter Notebook file toolbar distinguishes immediate duplication from opening the trash dialog', () => {
  // Captions observed in Notebook 7.7.0. The Duplicate command remains
  // available when a checked file scrolls out of the model input.
  assert.equal(isResourceCommand('Duplicate'), true);
  for (const label of ['Open', 'Download', 'Rename', 'Move to Trash', 'Cancel', 'Refresh File List']) {
    assert.equal(isResourceCommand(label), false, label);
  }
});

test('review configuration snapshots canonical origins, Unicode names and duplicate entries', () => {
  const labels = [' Prendre   le RELAIS', 'réserver', 'Mon\u200b équipe', '申請する'];
  const actions = defineActionReviews([
    { origin: 'HTTPS://DEV.EXAMPLE:443/', labels },
    { origin: 'https://dev.example', labels: ['Re\u0301server', 'Réserver maintenant'] },
    { origin: 'https://dev.example:9000', labels: ['A+B (2)'] },
  ]);
  labels[0] = 'Unrelated';
  assert.deepEqual(actions, [
    {
      origin: 'https://dev.example',
      labels: ['prendre le relais', 'réserver', 'mon équipe', '申請する', 'réserver maintenant'],
    },
    { origin: 'https://dev.example:9000', labels: ['a+b (2)'] },
  ]);
  assert.ok(Object.isFrozen(actions) && Object.isFrozen(actions[0]) && Object.isFrozen(actions[0].labels));
});

test('review names preserve punctuation while folding spacing the same way as the retina', () => {
  const labels = [
    'Mon «\u00a0dossier »',
    'Mon «dossier »',
    'Voir ( 1 )',
    'Voir (1)',
    'Fin\u202f!',
    'Fin!',
    'Fin',
  ];
  const [rule] = defineActionReviews([{ origin: 'https://dev.example', labels }]);
  assert.deepEqual(rule.labels, ['mon «dossier »', 'voir (1)', 'fin!', 'fin']);
});

test('dialog rules retain their own button sets when an origin also has ordinary reviews', () => {
  const origin = 'https://work.example';
  const first = { origin, dialogHeading: 'Clôture ? ', labels: ['Go'] };
  const config = defineActionReviews([
    first,
    { origin, labels: ['Submit'] },
    { origin, dialogHeading: 'Clôture?', labels: ['GO', 'OK'] },
    { origin, dialogHeading: 'Nouvelle version', labels: ['Ready'] },
  ]);
  first.dialogHeading = 'Preview';
  first.labels[0] = 'Back';
  assert.deepEqual(config, [
    { origin, dialogHeading: 'clôture?', labels: ['go', 'ok'] },
    { origin, labels: ['submit'] },
    { origin, dialogHeading: 'nouvelle version', labels: ['ready'] },
  ]);
  assert.deepEqual(defineActionReviews(config), config);
  for (const dialogHeading of [null, undefined, true, [], '', '\u200B', 'a'.repeat(257)]) {
    assert.throws(() => defineActionReviews([{ origin, labels: ['Go'], dialogHeading }]), /reviewActions/);
  }
});

test('reject invalid scopes, malformed labels and extra permissions before launch', () => {
  const ok = { origin: 'https://dev.example', labels: ['Finish'] };
  for (const origin of [
    '*',
    'https://*.example',
    '/app',
    'data:abc',
    'file:///tmp',
    'https://dev.example/path',
    'https://dev.example#',
    'https://dev.example?',
    'https://dev.example:65536',
    'https://login@dev.example',
    'https://test\\.example',
    'https://example/../',
  ]) {
    assert.throws(() => defineActionReviews([{ ...ok, origin }]), /reviewActions/);
  }
  for (const labels of [
    null,
    [],
    'Finish',
    [''],
    ['\u200B'],
    ['x'.repeat(257)],
    ['Finish', {}],
    new Array(10001).fill('Finish'),
  ]) {
    assert.throws(() => defineActionReviews([{ ...ok, labels }]), /reviewActions/);
  }
  for (const input of [null, [], [null], [ok, []], [{ ...ok, allow: true }], ok, new Array(1025).fill(ok)]) {
    assert.throws(() => defineActionReviews(input), /reviewActions/);
  }
});

test('stdio rejects a missing, repeated, unreadable or malformed review file without exposing it', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cyclade host '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, 'actions.json');
  writeFileSync(config, '[{"origin":"https://dev.example","labels":["PRIVATE_CONFIG"]}]');
  const invalid = join(dir, 'broken.json');
  writeFileSync(invalid, '[{"PRIVATE_CONFIG":');
  for (const args of [
    [],
    [invalid],
    [dir],
    [config, '--review-actions=' + config],
    [config, '--cdp-endpoint', 'http://localhost:9222'],
  ]) {
    const result = spawnSync(
      process.execPath,
      [resolve('packages/mcp-server/cyclade-cli.mjs'), 'mcp', '--review-actions', ...args],
      { encoding: 'utf8', timeout: 15000 },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /review-actions|reviewActions/);
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_CONFIG/);
  }
});

import { test, type TestContext } from 'node:test';
import * as assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { compare, parseCandidate, readScores, withAssets } from '../../scripts/verify-ablation';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'ablation-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'models');
  const write = (path: string, data: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
    return createHash('sha256').update(data).digest('hex');
  };
  const files = [
    'cyclade-1-int8.onnx',
    'icon_prototypes.json',
    'potion101_32k/potion101_vocab.json',
    'potion101_32k/potion101_32k.safetensors',
  ].map((path) => ({ path, sha256: write(join(source, path), path), bytes: path.length }));
  const path = join(dir, 'other', 'new.onnx');
  const trial = { path, sha256: write(path, 'candidate') };
  const icons = join(dirname(path), 'icon_prototypes.json');
  return { source, files, trial, icons };
}

test('ablation refuses absent or different icon prototypes before running either graph', (t) => {
  const { source, files, trial, icons } = fixture(t);
  const run = () => withAssets(source, files, trial, () => assert.fail('cannot run'));
  assert.throws(run, /icon_prototypes/);
  assert.equal(existsSync(icons), false);
  writeFileSync(icons, 'x'.repeat(files[1].bytes));
  assert.throws(run, /icon_prototypes/);
  writeFileSync(icons, files[1].path);
  writeFileSync(trial.path, 'different');
  assert.throws(run, /new.onnx/);
});

test('controlled ablation verifies even optional runtime assets and rejects ambiguous manifests', (t) => {
  const { source, files } = fixture(t);
  const run = () => withAssets(source, files, undefined, () => assert.fail('cannot run'));
  files.push(files[0]);
  assert.throws(run, /manifest/);
  files.pop();
  for (const file of files) {
    writeFileSync(join(source, file.path), 'x'.repeat(file.bytes));
    assert.throws(run, /SHA-256/);
    writeFileSync(join(source, file.path), file.path);
  }
  files.pop();
  assert.throws(run, /manifest/);
});

test('verified snapshots isolate installed files and are removed after errors', (t) => {
  const { source, files, trial, icons } = fixture(t);
  writeFileSync(icons, files[1].path);
  let temp = '';
  assert.throws(
    () =>
      withAssets(source, files, trial, (home, ref, candidate) => {
        temp = home;
        assert.ok(candidate);
        assert.equal(readFileSync(ref.path, 'utf8'), files[0].path);
        assert.equal(readFileSync(candidate.path, 'utf8'), 'candidate');
        assert.equal(readFileSync(join(dirname(candidate.path), files[1].path), 'utf8'), files[1].path);
        writeFileSync(candidate.path, 'changed');
        throw new Error('test failure');
      }),
    /test failure/,
  );
  assert.ok(temp && !existsSync(temp));
  assert.equal(readFileSync(trial.path, 'utf8'), 'candidate');
});

test('candidate path and exact digest must be supplied together', () => {
  assert.equal(parseCandidate([]), undefined);
  const hash = 'A'.repeat(64);
  assert.throws(() => parseCandidate(['--sha256', hash]));
  assert.throws(() => parseCandidate(['--candidate', 'trial']));
  assert.throws(() => parseCandidate(['--candidate', 'trial', '--sha256', hash.slice(1)]));
  assert.equal(parseCandidate(['--candidate', 'trial', '--sha256', hash])?.sha256, hash.toLowerCase());
});

function record() {
  const rows = ['ZEROED', 'NO_POTION', 'FULL'].map((mode) => [
    mode,
    {
      mode,
      anchorSelfHealHits: 2,
      anchorSelfHealTotal: 3,
      anchorAvgMargin: 0.1,
      commitTP: 2,
      commitFP: 0,
      commitFN: 8,
      commitF1: 0.3333,
      temporalHits: 2,
      temporalTotal: 4,
      iconClassifyHits: 4,
      iconRetrieveHits: 3,
      iconTotal: 8,
      sceneHits: 5,
      sceneTotal: 6,
      compositeScore: 0.6,
    },
  ]);
  return '# ABLATION_JSON=' + JSON.stringify(Object.fromEntries(rows)) + '\n';
}

test('ablation refuses incomplete output, changed controls or denominators', () => {
  assert.throws(() => readScores('no report'));
  assert.throws(() => readScores(record() + record()));
  assert.throws(() => readScores(record().replace('sceneHits', 'missing')));
  const before = readScores(record());
  const after = readScores(record());
  after.FULL.temporalTotal++;
  assert.throws(() => compare(before, after), /sample counts/);
  after.FULL.temporalTotal--;
  after.ZEROED.sceneHits--;
  assert.throws(() => compare(before, after), /control changed/);
});

test('a higher composite cannot hide additional false positives or a lost icon', () => {
  const before = readScores(record());
  const after = readScores(record());
  assert.deepEqual(compare(before, after).regressions, []);
  after.FULL.compositeScore += 0.1;
  after.FULL.commitFP++;
  after.NO_POTION.iconClassifyHits--;
  const { delta, regressions } = compare(before, after);
  assert.equal(delta.FULL.compositeScore, 0.1);
  assert.deepEqual(regressions, ['NO_POTION.iconClassifyHits', 'FULL.commitFP']);
});

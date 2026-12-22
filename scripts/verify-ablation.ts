/** Reproduce the Chromium ablation with controlled, local model assets. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const root = resolve(__dirname, '..');
const suite = 'tests/redteam/scientific-ablation.e2e.test.ts';
const model = 'cyclade-1-int8.onnx';
const icons = 'icon_prototypes.json';
const pack = 'potion101_32k';
const assets = [model, icons, pack + '/potion101_vocab.json', pack + '/potion101_32k.safetensors'];
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const digest = /^[a-f0-9]{64}$/i;
type FileInfo = { path: string; sha256: string; bytes: number };
type Candidate = { path: string; sha256: string };

function snapshot(src: string, dest: string, expected: string, bytes?: number) {
  const data = readFileSync(src);
  if (sha(data) !== expected || (bytes !== undefined && bytes !== data.length)) {
    throw new Error('Ablation asset failed SHA-256 or size verification at ' + src);
  }
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, data, { flag: 'wx' });
}

// Verify both bundles before opening a browser. The candidate must supply the
// same icon prototypes next to its ONNX file. The two runs share one tokenizer.
export function withAssets<T>(
  source: string,
  files: FileInfo[],
  candidate: Candidate | undefined,
  run: (home: string, reference: Candidate, trial?: Candidate) => T,
): T {
  const home = mkdtempSync(join(tmpdir(), 'cyclade-ablation-'));
  try {
    const models = join(home, 'models');
    const hash = (path: string) => {
      const entries = files.filter((f) => f.path === path);
      if (
        entries.length !== 1 ||
        !digest.test(entries[0].sha256) ||
        !Number.isSafeInteger(entries[0].bytes) ||
        entries[0].bytes <= 0
      )
        throw new Error('Invalid model manifest entry for ' + path);
      return entries[0];
    };
    for (const name of assets) {
      const file = hash(name);
      snapshot(join(source, name), join(models, name), file.sha256, file.bytes);
    }
    let trial: Candidate | undefined;
    if (candidate) {
      trial = { path: join(home, 'trial', model), sha256: candidate.sha256 };
      snapshot(candidate.path, trial.path, candidate.sha256);
      snapshot(
        join(dirname(candidate.path), icons),
        join(home, 'trial', icons),
        hash(icons).sha256,
        hash(icons).bytes,
      );
    }
    return run(home, { path: join(models, model), sha256: hash(model).sha256 }, trial);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
}

const modes = ['ZEROED', 'NO_POTION', 'FULL'] as const;
const metrics = [
  'anchorSelfHealHits',
  'commitTP',
  'commitFP',
  'commitFN',
  'commitF1',
  'temporalHits',
  'iconClassifyHits',
  'iconRetrieveHits',
  'sceneHits',
  'compositeScore',
];
const totals = ['anchorSelfHealTotal', 'temporalTotal', 'iconTotal', 'sceneTotal'];
type Scores = Record<(typeof modes)[number], Record<string, number>>;

export function readScores(output: string): Scores {
  const rows = [...output.matchAll(/^(?:# )?ABLATION_JSON=(\{.*\})\r?$/gm)];
  if (rows.length !== 1) throw new Error('Expected exactly one ablation result');
  const scores = JSON.parse(rows[0][1]);
  for (const mode of modes) {
    const row = scores[mode];
    if (
      row?.mode !== mode ||
      ![...metrics, ...totals, 'anchorAvgMargin'].every((k) => Number.isFinite(row[k])) ||
      totals.some((k) => row[k] <= 0)
    ) {
      throw new Error('Incomplete ablation result for ' + mode);
    }
  }
  return scores;
}

export function compare(before: Scores, after: Scores) {
  const regressions: string[] = [];
  const delta: Record<string, Record<string, number>> = {};
  for (const mode of modes) {
    const a = before[mode],
      b = after[mode];
    if (totals.some((k) => a[k] !== b[k]) || a.commitTP + a.commitFN !== b.commitTP + b.commitFN)
      throw new Error('Different sample counts for ' + mode);
    delta[mode] = {};
    for (const key of metrics) {
      const change = Number((b[key] - a[key]).toFixed(6));
      if (mode === 'ZEROED' && change) throw new Error('ZEROED control changed on ' + key);
      delta[mode][key] = change;
      if (['commitFP', 'commitFN'].includes(key) ? change > 0 : change < 0)
        regressions.push(mode + '.' + key);
    }
  }
  return { delta, regressions };
}

function measure(home: string, input: Candidate) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', '--test-reporter=tap', suite], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180000,
    env: {
      ...process.env,
      CYCLADE_HOME: home,
      CYCLADE_POTION_DIR: join(home, 'models', pack),
      CYCLADE1_ONNX_PATH: input.path,
      CYCLADE1_ONNX_SHA256: input.sha256,
      // NO_POTION intentionally exercises fallback. The suite asserts that FULL loads the vocabulary.
      CYCLADE_STRICT_VOCAB: '0',
    },
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error('Ablation failed for ' + input.sha256 + '\n' + result.stdout + result.stderr);
  return readScores(result.stdout);
}

export function parseCandidate(args: string[]): Candidate | undefined {
  const { values } = parseArgs({
    args,
    options: { candidate: { type: 'string' }, sha256: { type: 'string' } },
  });
  if (values.candidate === undefined && values.sha256 === undefined) return;
  if (!values.candidate || !values.sha256 || !digest.test(values.sha256))
    throw new Error('Use --candidate <model.onnx> together with --sha256 <64 hex digits>');
  return { path: resolve(values.candidate), sha256: values.sha256.toLowerCase() };
}

function main() {
  const candidate = parseCandidate(process.argv.slice(2));
  const source = resolve(process.env.CYCLADE_HOME || join(homedir(), '.cyclade'), 'models');
  const files: FileInfo[] = JSON.parse(readFileSync(join(root, 'MODEL_MANIFEST.json'), 'utf8')).files;
  withAssets(source, files, candidate, (home, input, trial) => {
    const reference = measure(home, input);
    const scores = trial && measure(home, trial);
    const comparison = scores && compare(reference, scores);
    console.log(
      JSON.stringify(
        {
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          suiteSha256: sha(readFileSync(join(root, suite))),
          assets: files.filter((f) => assets.includes(f.path)),
          reference,
          candidate: trial && { sha256: trial.sha256, scores },
          comparison,
        },
        null,
        2,
      ),
    );
    if (comparison?.regressions.length) process.exitCode = 1;
  });
}
if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}

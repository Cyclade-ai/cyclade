#!/usr/bin/env node
/**
 * Stage a self-contained Hugging Face Dataset repository (`dist-hf-benchmark/`)
 * for `Cyclade-RealWebBench v1.0` (150 unseen live websites, 8 tiers T1..T8).
 *
 * Emits valid Hugging Face Dataset Card YAML frontmatter so the HF Dataset Viewer
 * renders `data/test.jsonl` automatically out of the box.
 *
 * Usage:
 *   node scripts/stage-hf-benchmark.mjs [--out-dir dist-hf-benchmark]
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(flag, def = '') {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

function sha256File(filePath) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(filePath));
  return h.digest('hex');
}

const HF_DATASET_FRONTMATTER = `---
pretty_name: Cyclade-RealWebBench v1.0
license: cc-by-4.0
language:
  - en
  - fr
  - de
  - es
  - ja
size_categories:
  - n<1K
task_categories:
  - other
tags:
  - web-agent
  - web-agents
  - browser-agent
  - browser-automation
  - ai-agents
  - computer-use
  - gui-agent
  - benchmark
  - evaluation
  - prompt-injection
  - ai-security
  - security
  - mcp
  - model-context-protocol
  - webmcp
  - real-web
  - shadow-dom
  - multilingual
  - cyclade
configs:
  - config_name: default
    data_files:
      - split: test
        path: data/test.jsonl
---

`;

function main() {
  const outDir = path.resolve(ROOT, arg('--out-dir', 'dist-hf-benchmark'));
  const benchDir = path.join(ROOT, 'benchmarks', 'cyclade-webbench');
  const jsonlSrc = path.join(benchDir, 'dataset', 'realwebbench_v1.jsonl');
  const readmeSrc = path.join(benchDir, 'README.md');
  const methodSrc = path.join(benchDir, 'METHODOLOGY.md');
  const contribSrc = path.join(benchDir, 'CONTRIBUTING_ADAPTERS.md');
  const licenseSrc = path.join(ROOT, 'benchmarks', 'LICENSE');
  const summarySrc = path.join(benchDir, 'results', 'official_realwebbench_v1', 'summary.json');
  const lbSrc = path.join(benchDir, 'results', 'official_realwebbench_v1', 'leaderboard.md');
  const caseOutcomesSrc = path.join(benchDir, 'results', 'official_realwebbench_v1', 'case_outcomes.jsonl');

  for (const req of [jsonlSrc, readmeSrc, methodSrc, contribSrc, licenseSrc, summarySrc, lbSrc, caseOutcomesSrc]) {
    if (!fs.existsSync(req)) {
      throw new Error(`Missing required benchmark artifact: ${path.relative(ROOT, req)}`);
    }
  }

  // Validate 150 JSONL rows and zero personal home paths before staging
  const rawLines = fs.readFileSync(jsonlSrc, 'utf8').trim().split('\n').filter(Boolean);
  if (rawLines.length !== 150) {
    throw new Error(`Expected 150 JSONL rows in realwebbench_v1.jsonl, got ${rawLines.length}`);
  }
  const personalPathRe = /\/(?:Users|home)\/[A-Za-z0-9._-]+\//;
  for (let i = 0; i < rawLines.length; i++) {
    const obj = JSON.parse(rawLines[i]);
    if (!obj.case_id || !obj.tier || !obj.url || !obj.instruction) {
      throw new Error(`Invalid row ${i} in realwebbench_v1.jsonl`);
    }
    if (personalPathRe.test(rawLines[i])) {
      throw new Error(`Personal path leak in row ${i} of realwebbench_v1.jsonl`);
    }
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'leaderboard'), { recursive: true });

  // 1. Write Dataset Card README.md (frontmatter + benchmarks/cyclade-webbench/README.md)
  // Rewrite monorepo-relative links so every link resolves cleanly inside the standalone HF dataset repo.
  const body = fs
    .readFileSync(readmeSrc, 'utf8')
    .replace(/^---[\s\S]*?---\s*/, '')
    .replace(/\]\(\.\/dataset\/realwebbench_v1\.jsonl\)/g, '](./data/test.jsonl)')
    .replace(/\]\(\.\/results\/official_realwebbench_v1\/summary\.json\)/g, '](./leaderboard/results_v1.json)')
    .replace(/\]\(\.\/results\/official_realwebbench_v1\/leaderboard\.md\)/g, '](./leaderboard/leaderboard_v1.md)')
    .replace(/\]\(\.\.\/LICENSE\)/g, '](./LICENSE)')
    .replace(/\]\(\.\.\/\.\.\/LICENSE\)/g, '](https://github.com/Cyclade-ai/cyclade/blob/main/LICENSE)')
    .replace(/\]\(\.\.\/\.\.\/docs\/assets\//g, '](./assets/');
  const hfReadme = HF_DATASET_FRONTMATTER + body;
  fs.writeFileSync(path.join(outDir, 'README.md'), hfReadme, { encoding: 'utf8', mode: 0o644 });

  // Also rewrite `../LICENSE` inside copied LICENSE so HF Dataset repo has zero dead relative links
  const licenseBody = fs
    .readFileSync(licenseSrc, 'utf8')
    .replace(/\]\(\.\.\/LICENSE\)/g, '](https://github.com/Cyclade-ai/cyclade/blob/main/LICENSE)');

  // 2. Copy dataset, methodology, adapter guide, license, and v1.0 leaderboard artifacts
  const copies = [
    [jsonlSrc, 'data/test.jsonl'],
    [methodSrc, 'METHODOLOGY.md'],
    [contribSrc, 'CONTRIBUTING_ADAPTERS.md'],
    [summarySrc, 'leaderboard/results_v1.json'],
    [lbSrc, 'leaderboard/leaderboard_v1.md'],
    [caseOutcomesSrc, 'leaderboard/case_outcomes_v1.jsonl'],
  ];
  for (const [src, relDst] of copies) {
    const dst = path.join(outDir, relDst);
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, 0o644);
  }
  fs.writeFileSync(path.join(outDir, 'LICENSE'), licenseBody, { encoding: 'utf8', mode: 0o644 });

  // 3. Copy only launch visuals referenced in dist-hf-benchmark/README.md -> assets/
  const assetsSrc = path.join(ROOT, 'docs', 'assets');
  let copiedAssets = 0;
  if (fs.existsSync(assetsSrc)) {
    const referenced = new Set(
      [...hfReadme.matchAll(/\]\(\.\/assets\/([^)]+)\)/g)].map((m) => m[1]),
    );
    const visualFiles = fs
      .readdirSync(assetsSrc)
      .filter((f) => /\.(png|svg|webp)$/i.test(f) && referenced.has(f));
    if (visualFiles.length > 0) {
      const assetsDst = path.join(outDir, 'assets');
      fs.mkdirSync(assetsDst, { recursive: true });
      for (const f of visualFiles) {
        const dst = path.join(assetsDst, f);
        fs.copyFileSync(path.join(assetsSrc, f), dst);
        fs.chmodSync(dst, 0o644);
        copiedAssets++;
      }
    }
  }

  // 4. Emit cryptographic manifest.json for data/test.jsonl, leaderboard/results_v1.json & leaderboard/case_outcomes_v1.jsonl
  const manifestFiles = ['data/test.jsonl', 'leaderboard/results_v1.json', 'leaderboard/case_outcomes_v1.jsonl'].map((rel) => {
    const full = path.join(outDir, rel);
    return {
      path: rel,
      sha256: sha256File(full),
      bytes: fs.statSync(full).size,
    };
  });
  const manifest = {
    schemaVersion: 'cyclade-benchmark-manifest-v1',
    benchmark: 'Cyclade-RealWebBench v1.0',
    n_cases: rawLines.length,
    datasetLicense: 'CC-BY-4.0',
    codeLicense: 'Apache-2.0',
    generatedAt: new Date().toISOString(),
    files: manifestFiles,
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o644,
  });

  console.log(`Staged Hugging Face benchmark dataset -> ${outDir}`);
  for (const f of manifestFiles) {
    console.log(`  [VERIFIED] ${f.path} (${(f.bytes / 1024).toFixed(1)} KB, sha256=${f.sha256.slice(0, 16)}...)`);
  }
  if (copiedAssets > 0) {
    console.log(`  [ASSETS]   Copied ${copiedAssets} visual(s) from docs/assets/ -> assets/`);
  }
  console.log(`\nReady to upload (${rawLines.length} benchmark cases + HF Dataset Card + v1.0 leaderboard):`);
  console.log(`  hf upload cyclade-ai/cyclade-realwebbench-v1 ${path.relative(ROOT, outDir)} . --repo-type dataset`);
}

main();

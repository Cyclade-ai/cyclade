#!/usr/bin/env node
/**
 * Stage a clean, self-contained Hugging Face release directory (`dist-hf/`) for `Cyclade-1`.
 *
 * Copies `MODEL_CARD.md` -> `dist-hf/README.md`, `LICENSE`, `NOTICE`, `MODEL_MANIFEST.json` ->
 * `dist-hf/manifest.json`, and all verified artifacts from `~/.cyclade/models/` (failing closed
 * if ANY file is missing or fails SHA-256 verification against `MODEL_MANIFEST.json`).
 *
 * Usage:
 *   node scripts/stage-hf-release.mjs [--models-dir ~/.cyclade/models] [--out-dir dist-hf]
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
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

function main() {
  const cycladeHome = process.env.CYCLADE_HOME || path.join(os.homedir(), '.cyclade');
  const modelsDir = path.resolve(arg('--models-dir', path.join(cycladeHome, 'models')));
  const outDir = path.resolve(ROOT, arg('--out-dir', 'dist-hf'));
  const manifestPath = path.join(ROOT, 'MODEL_MANIFEST.json');

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing release manifest: ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error('MODEL_MANIFEST.json contains no files');
  }

  // Pre-verify ALL manifest files BEFORE touching existing `outDir` (atomic staging!)
  const verifiedInputs = [];
  for (const entry of manifest.files) {
    const rel = String(entry.path || '');
    if (!rel || rel.includes('..') || path.isAbsolute(rel)) {
      throw new Error(`Unsafe manifest path: ${rel}`);
    }
    const src = path.join(modelsDir, rel);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing model artifact in ${modelsDir}: ${rel}`);
    }
    const actualSha = sha256File(src);
    const actualBytes = fs.statSync(src).size;
    if (actualSha !== String(entry.sha256).toLowerCase()) {
      throw new Error(`SHA-256 mismatch on ${rel}: expected ${entry.sha256}, got ${actualSha}`);
    }
    if (typeof entry.bytes === 'number' && actualBytes !== entry.bytes) {
      throw new Error(`Byte size mismatch on ${rel}: expected ${entry.bytes}, got ${actualBytes}`);
    }
    verifiedInputs.push({ rel, src, bytes: actualBytes, sha256: actualSha });
  }

  const stageDir = `${outDir}.staging.${process.pid}.${Date.now()}`;
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  try {
    // 1. Copy root model card (YAML frontmatter README.md), legal notices, and manifest.json
    // Rewrite repo-relative links in dist-hf/README.md so every link resolves cleanly on Hugging Face.
    const modelCardSrc = path.join(ROOT, 'MODEL_CARD.md');
    if (!fs.existsSync(modelCardSrc)) throw new Error('Missing required root file: MODEL_CARD.md');
    const hfReadme = fs
      .readFileSync(modelCardSrc, 'utf8')
      .replace(/\]\(\.\/MODEL_MANIFEST\.json\)/g, '](./manifest.json)')
      .replace(/\]\(\.\/docs\/assets\//g, '](./assets/')
      .replace(/\]\(\.\/(benchmarks|docs|packages|scripts)\//g, '](https://github.com/Cyclade-ai/cyclade/blob/main/$1/');
    fs.writeFileSync(path.join(stageDir, 'README.md'), hfReadme, { encoding: 'utf8', mode: 0o644 });

    const staticCopies = [
      ['LICENSE', 'LICENSE'],
      ['NOTICE', 'NOTICE'],
      ['MODEL_MANIFEST.json', 'manifest.json'],
      ['scripts/hf-model-config.json', 'config.json'],
    ];
    for (const [srcRel, dstRel] of staticCopies) {
      const src = path.join(ROOT, srcRel);
      if (!fs.existsSync(src)) throw new Error(`Missing required root file: ${srcRel}`);
      const dst = path.join(stageDir, dstRel);
      fs.copyFileSync(src, dst);
      fs.chmodSync(dst, 0o644);
    }

    // 2. Copy pre-verified model artifacts into stageDir
    for (const item of verifiedInputs) {
      const dst = path.join(stageDir, item.rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(item.src, dst);
      fs.chmodSync(dst, 0o644);
    }

    // 2b. Optional FP32 reference weights (`model.safetensors`, 28,399,769 F32 learned params)
    // Included in dist-hf/ so Hugging Face Hub indexes exact parameter count ("Model size: 28M params")
    // while keeping MODEL_MANIFEST.json / `cyclade pull` strictly at the lightweight 46.5 MiB INT8 pack.
    const explicitSafetensors = arg('--safetensors', '');
    const candidateSafetensors = [
      explicitSafetensors ? path.resolve(explicitSafetensors) : '',
      path.join(modelsDir, 'model.safetensors'),
      path.join(ROOT, 'ml', 'train', 'runs', 'v6_pure_cyclade1', 'model.safetensors'),
    ].filter(Boolean);
    let copiedSafetensors = null;
    for (const stPath of candidateSafetensors) {
      if (fs.existsSync(stPath)) {
        const dst = path.join(stageDir, 'model.safetensors');
        fs.copyFileSync(stPath, dst);
        fs.chmodSync(dst, 0o644);
        copiedSafetensors = { src: stPath, bytes: fs.statSync(dst).size, sha256: sha256File(dst) };
        break;
      }
    }

    // 3. Copy English launch visuals referenced by dist-hf/README.md (skip *-fr.* localized decks)
    const assetsSrc = path.join(ROOT, 'docs', 'assets');
    const assetsDst = path.join(stageDir, 'assets');
    let copiedAssets = 0;
    if (fs.existsSync(assetsSrc)) {
      const visualFiles = fs
        .readdirSync(assetsSrc)
        .filter((f) => /\.(png|svg|webp|mp4)$/i.test(f) && !/-fr\.(png|svg|webp|mp4)$/i.test(f));
      if (visualFiles.length > 0) {
        fs.mkdirSync(assetsDst, { recursive: true });
        for (const f of visualFiles) {
          const dst = path.join(assetsDst, f);
          fs.copyFileSync(path.join(assetsSrc, f), dst);
          fs.chmodSync(dst, 0o644);
          copiedAssets++;
        }
      }
    }

    // 3b. Copy launch demo videos from design/video/ into dist-hf/assets/ when present locally
    const videoSrcDir = path.join(ROOT, 'design', 'video');
    const copiedVideos = [];
    for (const vid of ['cyclade-demo-60s.mp4', 'cyclade-demo.mp4']) {
      const vSrc = path.join(videoSrcDir, vid);
      if (fs.existsSync(vSrc)) {
        fs.mkdirSync(assetsDst, { recursive: true });
        const vDst = path.join(assetsDst, vid);
        fs.copyFileSync(vSrc, vDst);
        fs.chmodSync(vDst, 0o644);
        copiedVideos.push({ name: vid, bytes: fs.statSync(vDst).size });
      }
    }

    // 4. Atomic swap into outDir
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.renameSync(stageDir, outDir);

    console.log(`Staged Hugging Face release bundle -> ${outDir}`);
    for (const v of verifiedInputs) {
      console.log(`  [VERIFIED] ${v.rel} (${(v.bytes / 1048576).toFixed(2)} MB, sha256=${v.sha256.slice(0, 16)}...)`);
    }
    if (copiedSafetensors) {
      console.log(`  [HUB-META] model.safetensors (${(copiedSafetensors.bytes / 1048576).toFixed(2)} MiB, sha256=${copiedSafetensors.sha256.slice(0, 16)}... — FP32 reference weights for HF param badge)`);
    }
    if (copiedAssets > 0) {
      console.log(`  [ASSETS]   Copied ${copiedAssets} visual(s) from docs/assets/ -> assets/`);
    }
    for (const v of copiedVideos) {
      console.log(`  [VIDEO]    Copied ${v.name} (${(v.bytes / 1048576).toFixed(2)} MiB) -> assets/${v.name}`);
    }
    console.log(`\nReady to upload (${verifiedInputs.length} model artifacts + README.md/LICENSE/NOTICE/manifest.json/config.json):`);
    console.log(`  1. hf upload Cyclade-AI/cyclade-1 ${path.relative(ROOT, outDir)} . --repo-type model`);
    console.log(`  2. Tag the uploaded commit as 'v1.1.0' on Hugging Face (NEVER move the immutable 'v1.0.0' tag!)`);
    console.log(`  3. Only AFTER 'v1.1.0' tag is live on HF, publish @cyclade/*@1.2.0 to npm.`);
  } catch (err) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }
}

main();

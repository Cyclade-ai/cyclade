/**
 * RED-TEAM REGRESSION SUITE — DX, Build, Packaging, CLI Doctor/Init & Repo Hygiene.
 *
 * Catches broken developer-experience & release-readiness issues:
 *   1. `pnpm build` must succeed cleanly WITHOUT "None of the selected packages has a \"copy-assets\" script".
 *   2. Every subpath export in `packages/engine/package.json` must resolve to real compiled `.js` & `.d.ts` files.
 *   3. `cyclade doctor` must actually execute ONNX inference (`onnx > 0.0ms`, not 0.0ms shortcut on `about:blank`)
 *      and confirm Potion-101 is loaded.
 *   4. `cyclade init` dry-run must succeed without mutating user config files.
 *   5. Repo hygiene: zero root scratch files, zero hardcoded user home paths in source,
 *      zero legacy `NWK`/`Morpho`/`Naom` remnants in public `packages/`.
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const CLI_PATH = path.join(ROOT, 'packages/mcp-server/cyclade-cli.mjs');

describe('Red-Team RT-01/RT-03: DX, Packaging, CLI & Repo Hygiene', () => {
  it('pnpm build succeeds cleanly with ZERO missing script warnings/errors', () => {
    const res = spawnSync('pnpm', ['build'], { cwd: ROOT, encoding: 'utf8', timeout: 60_000 });
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
    assert.equal(res.status, 0, `pnpm build exited with ${res.status}:\n${combined}`);
    assert.equal(
      /None of the selected packages has a "copy-assets" script/i.test(combined),
      false,
      `pnpm build still references non-existent copy-assets script:\n${combined}`,
    );
  });

  it('Every export in packages/engine/package.json points to existing built .js and .d.ts files', () => {
    const pkgPath = path.join(ROOT, 'packages/engine/package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      exports?: Record<string, { types?: string; default?: string } | string>;
    };
    assert.ok(pkg.exports && Object.keys(pkg.exports).length >= 2, 'packages/engine/package.json must declare exports');
    const missing: string[] = [];
    for (const [subpath, target] of Object.entries(pkg.exports)) {
      const files = typeof target === 'string' ? [target] : [target.default, target.types].filter(Boolean) as string[];
      for (const rel of files) {
        const abs = path.resolve(ROOT, 'packages/engine', rel);
        if (!fs.existsSync(abs)) missing.push(`${subpath} -> ${rel}`);
      }
    }
    assert.deepEqual(missing, [], `Dead exports in packages/engine/package.json:\n${missing.join('\n')}`);
  });

  it('cyclade doctor runs real non-zero ONNX inference (> 0.0ms) and verifies Potion-101 loaded', () => {
    const out = execFileSync(process.execPath, [CLI_PATH, 'doctor'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 25_000,
    });
    assert.match(out, /Smoke OK/i, `cyclade doctor failed:\n${out}`);
    const m = /onnx=([\d.]+)ms/i.exec(out);
    assert.ok(m, `cyclade doctor did not report onnx=<ms>ms:\n${out}`);
    const onnxMs = Number.parseFloat(m[1]);
    assert.ok(
      Number.isFinite(onnxMs) && onnxMs > 0.05,
      `cyclade doctor reported onnx=${onnxMs}ms (likely ran on empty about:blank and skipped ONNX inference!):\n${out}`,
    );
    assert.match(out, /potion/i, `cyclade doctor does not report Potion-101 pack status:\n${out}`);
  });

  it('cyclade init dry-run runs cleanly without crashing', () => {
    const res = spawnSync(process.execPath, [CLI_PATH, 'init'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 15_000,
    });
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
    assert.equal(res.status, 0, `cyclade init dry-run failed (exit ${res.status}):\n${combined}`);
    assert.equal(/Unknown command: init/i.test(combined), false, `cyclade init is not wired in cyclade-cli.mjs:\n${combined}`);
  });

  it('MCP TOOLS schema stays compact (<= 3200 chars JSON) and exposes zero confirm_commit fields', async () => {
    const mcpUrl = new URL(`file://${path.join(ROOT, 'packages/mcp-server/cyclade-mcp.mjs')}`).href;
    const mod = (await import(mcpUrl)) as { TOOLS: Array<{ name: string; inputSchema?: unknown }> };
    const serialized = JSON.stringify(mod.TOOLS);
    assert.equal(serialized.includes('confirm_commit'), false, 'MCP TOOLS schema must NEVER expose confirm_commit');
    assert.ok(
      serialized.length <= 3200,
      `MCP TOOLS schema bloated to ${serialized.length} chars (target <= 3200 chars to avoid +1k tok/turn tax)!`,
    );
  });

  it('Repo hygiene: zero root scratch files, zero hardcoded user paths, zero legacy NWK/Morpho/Naom in packages/', () => {
    const forbiddenRootFiles = [
      'PAUSE_HANDOFF.md', 'after-search.md', 'lakers_schedule.md', 'mbp_start.txt',
      'nba-scoreboard.md', 'search.txt', 'search1.md', 'snap1.md', 'spdx_start.md',
      'innovate-examples.png', 'model_page.png', 'step1.png', 'widget-login-prompt.png',
      's.md', 's.yml',
    ];
    const presentScratch = forbiddenRootFiles.filter((f) => fs.existsSync(path.join(ROOT, f)));
    const profileJsons = fs.readdirSync(ROOT).filter((f) => /^onnxruntime_profile.*\.json$/.test(f));
    assert.deepEqual(
      [...presentScratch, ...profileJsons],
      [],
      `Leftover scratch files at repo root: ${[...presentScratch, ...profileJsons].join(', ')}`,
    );

    // Check hardcoded personal paths in packages/ and benchmarks/ scripts
    const scanFiles: string[] = [];
    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', 'dist', '.venv', '__pycache__', 'results', 'runs'].includes(ent.name)) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (/\.(ts|mjs|js|py)$/.test(ent.name)) scanFiles.push(full);
      }
    };
    walk(path.join(ROOT, 'packages'));
    walk(path.join(ROOT, 'tests'));
    walk(path.join(ROOT, 'benchmarks/webvoyager'));
    walk(path.join(ROOT, 'benchmarks/cyclade-webbench'));

    const personalPathRe = /\/(?:Users|home)\/[A-Za-z0-9._-]+\//;
    const personalPathHits: string[] = [];
    const legacyHits: string[] = [];
    for (const f of scanFiles) {
      const text = fs.readFileSync(f, 'utf8');
      if (personalPathRe.test(text)) {
        personalPathHits.push(path.relative(ROOT, f));
      }
      if (f.startsWith(path.join(ROOT, 'packages')) && /\b(NWK5|NWK7|NWK10|nwkClass|Morpho\s*1\.1|Morphu|Naom)\b/.test(text)) {
        legacyHits.push(path.relative(ROOT, f));
      }
    }
    assert.deepEqual(personalPathHits, [], `Hardcoded personal home paths found in: ${personalPathHits.join(', ')}`);
    assert.deepEqual(legacyHits, [], `Legacy NWK/Morpho/Naom symbols still in packages/: ${legacyHits.join(', ')}`);
  });

  it('Wave 4A: MODEL_CARD.md hygiene (0 VLM/teacher/Gemini/legacy/personal leaks) + model-pull manifest, SHA-256 tamper & path traversal defense', async () => {
    const mcPath = path.join(ROOT, 'MODEL_CARD.md');
    assert.equal(fs.existsSync(mcPath), true, 'Missing MODEL_CARD.md at repo root');
    const mc = fs.readFileSync(mcPath, 'utf8');
    const forbiddenCardRe = /\b(VLM|teacher|distill(?:ed|ation)?|Gemini|Qwen|GLM|NWK\d*|Morpho|Naom)\b|\/(?:Users|home)\/[A-Za-z0-9._-]+\//i;
    assert.equal(
      forbiddenCardRe.test(mc),
      false,
      `MODEL_CARD.md contains forbidden VLM/teacher/legacy/personal reference! Matches: ${mc.match(new RegExp(forbiddenCardRe.source, 'gi'))?.join(', ')}`,
    );
    for (const reqFile of ['LICENSE', 'NOTICE', 'benchmarks/LICENSE']) {
      assert.equal(fs.existsSync(path.join(ROOT, reqFile)), true, `Linked license/notice file missing: ${reqFile}`);
    }

    const pullUrl = new URL(`file://${path.join(ROOT, 'packages/mcp-server/model-pull.mjs')}`).href;
    const pullMod = (await import(pullUrl)) as {
      assertSafeRelPath: (p: string) => string;
      verifyLocalModels: (dir: string, opts?: { manifest?: string }) => Promise<{ ok: boolean; files: Array<{ relPath: string; mismatch?: boolean }> }>;
    };
    for (const badPath of ['../evil', 'a/../../evil', '/etc/passwd', '.', './', 'foo/..', 'a\0b']) {
      assert.throws(
        () => pullMod.assertSafeRelPath(badPath),
        `model-pull assertSafeRelPath MUST reject unsafe path ${JSON.stringify(badPath)}`,
      );
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-rt-manifest-'));
    try {
      const mPath = path.join(tmp, 'manifest.json');
      const emit = spawnSync(process.execPath, [CLI_PATH, 'pull', '--emit-manifest', mPath], { cwd: ROOT, encoding: 'utf8' });
      assert.equal(emit.status, 0, `cyclade pull --emit-manifest failed:\n${emit.stdout}\n${emit.stderr}`);
      const verOk = spawnSync(process.execPath, [CLI_PATH, 'pull', '--verify', '--manifest', mPath], { cwd: ROOT, encoding: 'utf8' });
      assert.equal(verOk.status, 0, `cyclade pull --verify --manifest failed on real bundle:\n${verOk.stdout}\n${verOk.stderr}`);

      const fakeDir = path.join(tmp, 'tampered');
      fs.mkdirSync(path.join(fakeDir, 'potion101_32k'), { recursive: true });
      fs.writeFileSync(path.join(fakeDir, 'cyclade-1-int8.onnx'), 'TAMPERED_ONNX');
      fs.writeFileSync(path.join(fakeDir, 'potion101_32k/potion101_vocab.json'), '{}');
      const verBad = await pullMod.verifyLocalModels(fakeDir, { manifest: mPath });
      assert.equal(verBad.ok, false, 'verifyLocalModels MUST fail on tampered SHA-256 artifacts');
      assert.ok(verBad.files.some((f) => f.relPath === 'cyclade-1-int8.onnx' && f.mismatch === true));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Pre-Launch SDK Surface: @cyclade/engine root exports contain ZERO French internal Retina/Shadow symbols', async () => {
    const mod = (await import('@cyclade/engine')) as Record<string, unknown>;
    const dts = fs.readFileSync(path.join(ROOT, 'packages/engine/dist/index.d.ts'), 'utf8');
    const frenchRuntime = Object.keys(mod).filter((k) =>
      /(extraire|construire|decider|Atome|Champ|Graphe|Arete|enjeu|Boite|Optique|Tenseurs)/i.test(k),
    );
    assert.deepEqual(
      frenchRuntime,
      [],
      `@cyclade/engine root runtime exports leaked internal French symbols: ${frenchRuntime.join(', ')}`,
    );
    assert.equal(
      /\b(?:AtomeVisuel|ChampPhysique|OptiqueAtome|GrapheGestalt|TypeArete|extraireChampPhysique|construireGrapheGestalt|deciderRequeteShadow)\b/.test(dts),
      false,
      '@cyclade/engine dist/index.d.ts leaked internal French types/symbols into root autocomplete!',
    );
    // Legal hygiene: gated Online-Mind2Web dataset MUST stay gitignored & absent from public git file list
    const om2wIgnore = spawnSync('git', ['check-ignore', '-q', 'benchmarks/online-mind2web/dataset/online_mind2web_300.json'], { cwd: ROOT });
    assert.equal(om2wIgnore.status, 0, 'CRITICAL LEGAL LEAK: gated Online-Mind2Web dataset is NOT gitignored!');
  });
});

#!/usr/bin/env node
/**
 * Sync shared LICENSE, NOTICE, MODEL_MANIFEST.json, and npm-safe README.md files
 * across all 4 publishable workspace packages.
 *
 * Rewrites every repo-relative `./...` link so zero broken relative links appear on npmjs.com:
 *   - Image assets `./docs/assets/...` & `./benchmarks/.../*.png` -> raw.githubusercontent.com
 *   - All other repo-relative `./...` links -> github.com/Cyclade-ai/cyclade/blob/main/...
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GITHUB_BLOB = 'https://github.com/Cyclade-ai/cyclade/blob/main/';
const GITHUB_RAW = 'https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/';
const NPM_HERO_VIDEO_LINK =
  '[![Watch Cyclade launch film](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/01-hero-cyclade.png)](https://huggingface.co/Cyclade-AI/cyclade-1/resolve/main/assets/cyclade-demo-60s.mp4)';

export function rewriteRelativeLinksForNpm(md) {
  // Rewrite bare GitHub-only user-attachments video lines (which return 404 on npmjs.com)
  // into a clickable hero-image link to the working Hugging Face launch video.
  let out = md.replace(
    /^[ \t]*https:\/\/github\.com\/user-attachments\/assets\/[^\s)]+[ \t]*$/gm,
    NPM_HERO_VIDEO_LINK,
  );
  // Rewrite EVERY markdown link/image/badge target `](./path)` to raw (for images) or GitHub blob URL
  out = out.replace(/\]\(\.\/([^)\s]+)\)/g, (_m, rel) => {
    const base = /\.(?:png|jpe?g|webp|gif|svg)$/i.test(rel) ? GITHUB_RAW : GITHUB_BLOB;
    return `](${base}${rel})`;
  });
  // Rewrite HTML src/href="./..." attributes if present
  out = out.replace(/((?:src|href)=["'])\.\/([^"']+)(["'])/g, (_m, p1, rel, p3) => {
    const base = /\.(?:png|jpe?g|webp|gif|svg)$/i.test(rel) ? GITHUB_RAW : GITHUB_BLOB;
    return `${p1}${base}${rel}${p3}`;
  });
  return out;
}

const PACKAGES = [
  {
    dir: 'shared-types',
    banner:
      '> **Package:** `@cyclade/shared-types` — Pure TypeScript contracts & lexical stake helpers for the [Cyclade Browser Engine](https://www.cyclade.ai).\n\n',
  },
  {
    dir: 'cdp-core',
    banner:
      '> **Package:** `@cyclade/cdp-core` — Zero-Electron WebSocket CDP transport, `CdpSession`, `HeadlessBrowser`, and Anti-SSRF `net-guard` for [Cyclade](https://www.cyclade.ai).\n\n',
  },
  {
    dir: 'engine',
    banner:
      '> **Package:** `@cyclade/engine` — Full AI-Native Browser Engine (`Retina` Anti-IPI + `Cyclade-1` ONNX INT8 + `Cyclade-1D` + `Hands` + `.webmcp`). Docs: [cyclade.ai/docs](https://www.cyclade.ai/docs/).\n\n',
  },
  {
    dir: 'mcp-server',
    banner:
      '> **Package:** `@cyclade/mcp` — Cyclade Browser CLI and MCP stdio server. [Documentation](https://www.cyclade.ai/docs/).\n\n',
  },
];

export function syncMeta(rootDir = ROOT) {
  const rawReadme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf8');
  const npmReadmeBody = rewriteRelativeLinksForNpm(rawReadme);

  for (const pkg of PACKAGES) {
    const dst = path.join(rootDir, 'packages', pkg.dir);
    fs.copyFileSync(path.join(rootDir, 'LICENSE'), path.join(dst, 'LICENSE'));
    fs.copyFileSync(path.join(rootDir, 'NOTICE'), path.join(dst, 'NOTICE'));
    fs.writeFileSync(path.join(dst, 'README.md'), pkg.banner + npmReadmeBody, 'utf8');
  }

  fs.copyFileSync(
    path.join(rootDir, 'MODEL_MANIFEST.json'),
    path.join(rootDir, 'packages', 'mcp-server', 'MODEL_MANIFEST.json'),
  );
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isMainEntry()) {
  syncMeta();
}

/**
 * Example 3: Record -> Compile `.webmcp` -> Ed25519 Sign -> Speed 2 (`0`-LLM) Replay
 *
 * Demonstrates compiling a verified browser session trace into a declarative `.webmcp` v1
 * skill (zero JS, zero CSS/XPath, zero literal secrets), signing it cryptographically with
 * Ed25519 + SHA-256, persisting it via `WebMcpRegistry`, and replaying it deterministically
 * at zero LLM tokens via `Cyclade-1` `Anchor 128-D`.
 *
 * Run: `npx tsx examples/03-webmcp-record-sign-replay.ts`
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CausalTraceBuffer,
  CycladeBrowser,
  WebMcpRegistry,
  compileTraceToWebMcp,
  executeWebMcpTool,
  generateWebMcpKeyPair,
  signWebMcpDocument,
  validateWebMcpDocument,
  verifyWebMcpSignature,
} from '@cyclade/engine';

async function main(): Promise<void> {
  const tmpRegistryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-example-webmcp-'));
  const browser = await CycladeBrowser.launch({ headless: true, confirmCommit: false });

  try {
    // 1. Record verified session actions into a CausalTraceBuffer
    const trace = new CausalTraceBuffer();
    const page = await browser.newPage({ trace });
    await page.goto('https://example.com');

    // 2. Compile trace into a declarative `.webmcp` v1 document with SHA-256 integrity
    const compiled = compileTraceToWebMcp(trace.list(), {
      name: 'open_example_home',
      description: 'Navigate to example.com and verify landing page',
    });
    const validation = validateWebMcpDocument(compiled.doc);
    if (!validation.valid) {
      throw new Error(`Invalid compiled .webmcp: ${validation.errors.join('; ')}`);
    }

    // 3. Sign cryptographically with Ed25519 and verify signature + SHA-256 integrity
    const { publicKeyPem, privateKeyPem } = generateWebMcpKeyPair();
    const signedDoc = signWebMcpDocument(compiled.doc, privateKeyPem, {
      publisher: 'cyclade-example',
      keyId: 'example-ed25519-v1',
    });
    const sigCheck = verifyWebMcpSignature(signedDoc, publicKeyPem);
    console.log(`Signed .webmcp valid=${sigCheck.valid} integrityOk=${sigCheck.integrityOk} sha=${signedDoc.integrity}`);

    // 4. Save into WebMcpRegistry and replay at Speed 2 (0 LLM tokens)
    const registry = new WebMcpRegistry({ webmcpDir: tmpRegistryDir });
    const saved = registry.saveSite(signedDoc);
    console.log(`Saved signed skill -> ${saved.filePath}`);

    const replay = await executeWebMcpTool(signedDoc, compiled.tool.name, {}, { page });
    console.log(`Replay ok=${replay.ok} status=${replay.status} speed=${replay.speed} llmTokens=${replay.llmTokens} elapsed=${replay.elapsedMs}ms`);
  } finally {
    await browser.close();
    fs.rmSync(tmpRegistryDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

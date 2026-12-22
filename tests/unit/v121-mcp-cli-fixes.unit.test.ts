import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';
import {
  bindWebMcpAnchor,
  resolveSemanticAnchor,
  validateWebMcpPatchOverlay,
  type SemanticAnchor,
} from '../../packages/engine/src/webmcp';

const requireFromMcp = createRequire(path.resolve('packages/mcp-server/package.json'));
const smolToml = requireFromMcp('smol-toml') as { parse: (src: string) => Record<string, unknown> };
const parseTomlPlain = <T>(src: string): T => JSON.parse(JSON.stringify(smolToml.parse(src))) as T;

const CLI_PATH = path.resolve('packages/mcp-server/cyclade-cli.mjs');
const MCP_PATH = path.resolve('packages/mcp-server/cyclade-mcp.mjs');
const AUTO_CONFIG_PATH = path.resolve('packages/mcp-server/auto-config.mjs');
const SHARED_POLICY_PATH = path.resolve('packages/mcp-server/shared-policy.mjs');
const SYNC_META_PATH = path.resolve('scripts/sync-meta.mjs');

type McpModule = typeof import('../../packages/mcp-server/cyclade-mcp');
type AutoConfigModule = typeof import('../../packages/mcp-server/auto-config') & {
  AI_CLIENT_ALIASES: Record<string, string>;
  resolveAiClientId: (rawId: string) => string;
};
type SharedPolicyModule = {
  formatMcpSsrfGuidance: (errMsg: string) => string;
};
type SyncMetaModule = {
  rewriteRelativeLinksForNpm: (md: string) => string;
};

const loadMcp = () => import(pathToFileURL(MCP_PATH).href) as Promise<McpModule>;
const loadAutoConfig = () => import(pathToFileURL(AUTO_CONFIG_PATH).href) as Promise<AutoConfigModule>;
const loadSharedPolicy = () => import(pathToFileURL(SHARED_POLICY_PATH).href) as Promise<SharedPolicyModule>;
const loadSyncMeta = () => import(pathToFileURL(SYNC_META_PATH).href) as Promise<SyncMetaModule>;

function makeTempDir(t: TestContext, prefix = 'cyclade-v121-'): string {
  const dir = fs.mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function getToolProps(
  tools: readonly { name: string; description: string; inputSchema: Record<string, unknown> }[],
  name: string,
): Record<string, Record<string, unknown>> {
  const tool = tools.find((item) => item.name === name);
  assert.ok(tool, `Expected MCP tool "${name}"`);
  return (tool.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
}

test('P1-4: TOOLS JSON schemas satisfy CI invariants and expose all runtime-supported parameters', async () => {
  const { TOOLS } = await loadMcp();
  const serialized = JSON.stringify(TOOLS);

  // Critical CI invariants
  assert.ok(serialized.length <= 6000, `TOOLS schema exceeded 6000 chars: ${serialized.length}`);
  assert.ok(serialized.length <= 5900, `TOOLS schema should leave CI headroom (<= 5900 chars): ${serialized.length}`);
  assert.equal(serialized.includes('confirm_commit'), false, 'confirm_commit must never appear in TOOLS');

  const clickTool = TOOLS.find((t) => t.name === 'click');
  assert.ok(clickTool?.description.includes('target.change'), 'click.description must mention target.change');

  // click.target accepts BOTH string and row-change object
  const clickProps = getToolProps(TOOLS, 'click');
  const clickTargetAnyOf = clickProps.target?.anyOf as Array<{ type?: string }> | undefined;
  assert.ok(Array.isArray(clickTargetAnyOf), 'click.target must declare anyOf');
  assert.ok(clickTargetAnyOf.some((s) => s.type === 'string'), 'click.target must accept string');
  assert.ok(clickTargetAnyOf.some((s) => s.type === 'object'), 'click.target must accept object');

  // type.fields
  const typeProps = getToolProps(TOOLS, 'type');
  assert.equal(typeProps.fields?.type, 'array');
  assert.equal(typeProps.open?.type, 'string');
  assert.equal(typeProps.settle_ms?.type, 'integer');

  // observe.read + observe.max_chars.minimum = 1200
  const observeProps = getToolProps(TOOLS, 'observe');
  assert.equal(observeProps.read?.type, 'object');
  assert.equal(observeProps.max_chars?.minimum, 1200);
  assert.equal(observeProps.max_chars?.maximum, 28000);

  // goto.read + goto.max_chars.minimum = 1200
  const gotoProps = getToolProps(TOOLS, 'goto');
  assert.equal(gotoProps.read?.type, 'object');
  assert.equal(gotoProps.max_chars?.minimum, 1200);

  // until on wait, goto, click, type, select, toggle, press (string or object)
  for (const toolName of ['wait', 'goto', 'click', 'type', 'select', 'toggle', 'press']) {
    const props = getToolProps(TOOLS, toolName);
    const anyOf = props.until?.anyOf as Array<{ type?: string }> | undefined;
    assert.ok(Array.isArray(anyOf), `${toolName}.until must declare anyOf`);
    assert.ok(anyOf.some((s) => s.type === 'string'), `${toolName}.until must accept string`);
    assert.ok(anyOf.some((s) => s.type === 'object'), `${toolName}.until must accept object`);
  }

  // network.errors_only & max_body_chars
  const netProps = getToolProps(TOOLS, 'network');
  assert.equal(netProps.errors_only?.type, 'boolean');
  assert.equal(netProps.max_body_chars?.type, 'integer');

  // Documented optional args across all 5 webmcp_* tools
  const listProps = getToolProps(TOOLS, 'webmcp_list');
  assert.equal(listProps.limit?.type, 'integer');

  const inspectProps = getToolProps(TOOLS, 'webmcp_inspect');
  assert.equal(inspectProps.clear_trace?.type, 'boolean');

  const runProps = getToolProps(TOOLS, 'webmcp_run');
  assert.equal(runProps.min_score?.type, 'number');
  assert.equal(runProps.min_margin?.type, 'number');

  const compileProps = getToolProps(TOOLS, 'webmcp_compile');
  assert.equal(compileProps.title?.type, 'string');
  assert.equal(compileProps.sample_inputs?.type, 'object');
  assert.equal(compileProps.output_keys?.type, 'array');
  assert.equal(compileProps.extract_filters?.type, 'object');

  const healProps = getToolProps(TOOLS, 'webmcp_heal');
  assert.equal(healProps.aliases?.type, 'array');
  assert.equal(healProps.role40?.type, 'string');
  assert.equal(healProps.roleGroup?.type, 'string');
  assert.equal(healProps.zoneHint?.type, 'string');
  assert.equal(healProps.section?.type, 'string');
});

test('P1-7: MCP goto emits actionable URL/protocol errors without misleading SSRF private-network hints', async () => {
  const { createCycladeMcpController } = await loadMcp();
  const { formatMcpSsrfGuidance } = await loadSharedPolicy();
  const controller = createCycladeMcpController();

  try {
    // 1. Empty / missing URL
    for (const args of [{}, { url: '' }, { url: '   ' }]) {
      const res = await controller.callTool('goto', args);
      assert.equal(res.isError, true);
      const txt = res.content[0].text;
      assert.match(txt, /http:\/\/ or https:\/\//i);
      assert.doesNotMatch(txt, /--allow-private-network|--allow-private-origins/);
    }

    // 2. Missing protocol (bare hostname / hostname:port)
    const bare = await controller.callTool('goto', { url: 'example.com' });
    assert.equal(bare.isError, true);
    assert.match(bare.content[0].text, /did you mean "https:\/\/example\.com"\?/i);
    assert.doesNotMatch(bare.content[0].text, /--allow-private-network|--allow-private-origins/);

    const bareLocalPort = await controller.callTool('goto', { url: 'localhost:3000/app' });
    assert.equal(bareLocalPort.isError, true);
    assert.match(bareLocalPort.content[0].text, /did you mean "http:\/\/localhost:3000\/app"\?/i);
    assert.doesNotMatch(bareLocalPort.content[0].text, /forbidden protocol|--allow-private-network/);

    // 3. Forbidden schemes (file:, javascript:, data:, blob:)
    for (const [badUrl, scheme] of [
      ['file:///etc/passwd', 'file:'],
      ['javascript:alert(1)', 'javascript:'],
      ['data:text/html,<h1>hi</h1>', 'data:'],
      ['blob:https://example.com/1234', 'blob:'],
    ]) {
      const res = await controller.callTool('goto', { url: badUrl });
      assert.equal(res.isError, true);
      const txt = res.content[0].text;
      assert.match(txt, /forbidden protocol/i);
      assert.ok(txt.includes(scheme), `Expected "${scheme}" in: ${txt}`);
      assert.doesNotMatch(txt, /--allow-private-network|--allow-private-origins/);
    }

    // 4. Malformed http(s) URL syntax
    const malformed = await controller.callTool('goto', { url: 'http://[::1' });
    assert.equal(malformed.isError, true);
    assert.match(malformed.content[0].text, /invalid URL/i);
    assert.doesNotMatch(malformed.content[0].text, /--allow-private-network|--allow-private-origins/);

    // 5. Actual private/loopback/IMDS SSRF errors still map to the right host guidance
    assert.match(
      formatMcpSsrfGuidance('private intranet host "10.0.0.5" is blocked'),
      /--allow-private-origins.*--allow-private-network/,
    );
    assert.match(formatMcpSsrfGuidance('loopback host 127.0.0.1 blocked'), /--allow-localhost/);
    assert.match(formatMcpSsrfGuidance('cloud metadata / link-local host "169.254.169.254" is permanently blocked'), /permanently blocked/i);
  } finally {
    await controller.close();
  }
});

test('P1-13a: SAME_ROW live-handle repair avoids single-row role40/causalEffect over-fitting on sibling rows', () => {
  // Original SAME_ROW anchor recorded on "Inspect" (ACTION_BUTTON + OPEN_OVERLAY)
  const original: SemanticAnchor = {
    label: 'Inspect',
    role40: 'ACTION_BUTTON',
    roleHint: 'link',
    causalEffect: 'OPEN_OVERLAY',
    zoneHint: 'main',
    relativeTo: { relation: 'SAME_ROW', column: 'Ticket', containsDynamic: '{{input.id}}' },
  };

  // Patch shape emitted by MCP webmcp_heal for SAME_ROW live-handle repairs:
  // role40 and causalEffect explicitly cleared to "" so single-row predictions and stale original
  // causalEffect do not penalize sibling rows (e.g. INLINE_LINK + NAVIGATE on row TK-205).
  const patchAnchor: Partial<SemanticAnchor> = {
    label: 'Open Record',
    roleHint: 'link',
    role40: '',
    causalEffect: '',
    zoneHint: 'main',
  };

  const overlayCheck = validateWebMcpPatchOverlay({
    targetId: 'local.tickets',
    targetIntegrity: 'sha256-test',
    updatedAt: new Date().toISOString(),
    anchorPatches: { 'open_ticket:step_2': patchAnchor },
  });
  assert.equal(overlayCheck.valid, true, JSON.stringify(overlayCheck.errors));

  // Verify JSON round-trip (as persisted to .patch.json) clears stale original role40 & causalEffect
  const roundTripped = JSON.parse(JSON.stringify(patchAnchor)) as Partial<SemanticAnchor>;
  const bound = bindWebMcpAnchor(original, roundTripped, { id: 'TK-205' });
  assert.equal(bound.anchor.label, 'Open Record');
  assert.equal(bound.anchor.role40, undefined);
  assert.equal(bound.anchor.causalEffect, undefined);
  assert.deepEqual(bound.anchor.relativeTo, { relation: 'SAME_ROW', column: 'Ticket', containsDynamic: 'TK-205' });

  // Synthetic 2-row table where row 1 (TK-102) got ACTION_BUTTON and row 2 (TK-205) got INLINE_LINK + NAVIGATE
  const tableCells = [
    { text: 'Ticket', row: 0, col: 0, link: false as const },
    { text: 'Action', row: 0, col: 1, link: false as const },
    { text: 'TK-102', row: 1, col: 0, link: false as const },
    { text: 'Open Record', row: 1, col: 1, link: true as const, role40: 'ACTION_BUTTON' as const, causal8: 'NO_EFFECT' as const },
    { text: 'TK-205', row: 2, col: 0, link: false as const },
    { text: 'Open Record', row: 2, col: 1, link: true as const, role40: 'INLINE_LINK' as const, causal8: 'NAVIGATE' as const },
  ];
  const world = makeSyntheticWorld(
    tableCells.map((cell, i) => {
      const x = 20 + cell.col * 180;
      const y = 40 + cell.row * 40;
      const atom = makeBaseAtom(i, {
        texte: cell.text,
        tag: cell.link ? 'A' : cell.row === 0 ? 'TH' : 'TD',
        href: cell.link ? `/ticket/${cell.row}` : '',
        isNativeLink: cell.link,
        docRect: [x, y, 140, 26],
        tableCell: { table: 1, row: cell.row, cell: i, x, y, width: 170, columnHeader: cell.row === 0 },
      });
      return makeNode(
        i,
        atom,
        cell.link ? { role40: cell.role40, causal8: cell.causal8, region8: 'MAIN_STAGE' } : { region8: 'MAIN_STAGE' },
      );
    }),
  );

  const res = resolveSemanticAnchor(bound.anchor, world, { isTemplatedLabel: bound.isTemplatedLabel });
  assert.equal(res.resolved, true, `Sibling row TK-205 should resolve cleanly: ${JSON.stringify(res.healRequest)}`);
  assert.equal(res.nodeIdx, 5);
  assert.ok(res.score >= 0.78, `Expected score >= 0.78 on sibling row, got ${res.score}`);

  // Confirm cyclade-mcp.mjs implements the SAME_ROW guard clearing role40 & causalEffect
  const mcpSrc = fs.readFileSync(MCP_PATH, 'utf8');
  assert.match(mcpSrc, /original\?\.relativeTo\?\.relation === 'SAME_ROW'/);
  assert.match(mcpSrc, /patchAnchor\.role40 = ''/);
  assert.match(mcpSrc, /patchAnchor\.causalEffect = ''/);
});

test('P1-6: init resolves short --client aliases (codex/gemini/vscode/vibe) and outputs valid JSON on unknown --client', async (t) => {
  const { resolveAiClientId } = await loadAutoConfig();
  assert.equal(resolveAiClientId('codex'), 'codex-cli');
  assert.equal(resolveAiClientId('CODEX'), 'codex-cli');
  assert.equal(resolveAiClientId('gemini'), 'gemini-cli');
  assert.equal(resolveAiClientId('vscode'), 'vscode-copilot');
  assert.equal(resolveAiClientId('vibe'), 'mistral-vibe');
  assert.equal(resolveAiClientId('cursor'), 'cursor');

  const dir = makeTempDir(t, 'cyclade-init-alias-');
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, CYCLADE_HOME: path.join(dir, '.cyclade'), CODEX_HOME: '' };

  for (const [alias, canonical] of [
    ['codex', 'codex-cli'],
    ['gemini', 'gemini-cli'],
    ['vscode', 'vscode-copilot'],
    ['vibe', 'mistral-vibe'],
  ]) {
    const out = spawnSync(process.execPath, [CLI_PATH, 'init', '--client', alias, '--home', dir, '--json'], {
      env,
      encoding: 'utf8',
    });
    assert.equal(out.status, 0, `init --client ${alias} failed: ${out.stderr}`);
    const parsed = JSON.parse(out.stdout) as { ok: boolean; actions: Array<{ id: string; action: string }> };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.actions.length, 1);
    assert.equal(parsed.actions[0].id, canonical);
    assert.equal(parsed.actions[0].action, 'preview');
  }

  // Unknown client with --json returns exit 1 and valid JSON error on stdout
  const unknownJson = spawnSync(process.execPath, [CLI_PATH, 'init', '--client', 'does-not-exist', '--json'], {
    env,
    encoding: 'utf8',
  });
  assert.equal(unknownJson.status, 1);
  const errPayload = JSON.parse(unknownJson.stdout) as { ok: boolean; error: string; validClients: string[] };
  assert.equal(errPayload.ok, false);
  assert.match(errPayload.error, /does-not-exist/);
  assert.ok(Array.isArray(errPayload.validClients) && errPayload.validClients.includes('codex-cli'));

  // Unknown client without --json still prints plain text on stderr and exits 1
  const unknownPlain = spawnSync(process.execPath, [CLI_PATH, 'init', '--client', 'does-not-exist'], {
    env,
    encoding: 'utf8',
  });
  assert.equal(unknownPlain.status, 1);
  assert.match(unknownPlain.stderr, /unknown client "does-not-exist"/i);
});

test('P1-5: TOML init --apply upgrades codex-cli and mistral-vibe in-place with .bak backup while preserving all other servers', async (t) => {
  const { getAiClientMatrix, configureAiClient } = await loadAutoConfig();
  const dir = makeTempDir(t, 'cyclade-toml-upgrade-');
  const fakeNpxCli = path.join(dir, '_npx', 'abc123', 'node_modules', '@cyclade', 'mcp', 'cyclade-cli.mjs');

  // 1. Codex CLI ([mcp_servers.cyclade] + [mcp_servers.cyclade.env], CRLF + BOM + decoy multiline string + sibling servers)
  const codexClient = getAiClientMatrix(dir).find((c) => c.id === 'codex-cli')!;
  fs.mkdirSync(path.dirname(codexClient.configPath), { recursive: true });
  const codexBefore =
    '\uFEFF# user codex config\r\n' +
    'model = "o3"\r\n' +
    '\r\n' +
    '[mcp_servers.other]\r\n' +
    'command = "npx"\r\n' +
    'args = ["-y", "@other/mcp"]\r\n' +
    'note = """\r\n' +
    '[mcp_servers.cyclade]\r\n' +
    'not_a_real_header = true\r\n' +
    '"""\r\n' +
    '\r\n' +
    '[mcp_servers.cyclade_extra]\r\n' +
    'command = "node"\r\n' +
    'args = ["extra.js"]\r\n' +
    '\r\n' +
    '[mcp_servers.cyclade]\r\n' +
    'command = "npx"\r\n' +
    'args = ["-y", "@cyclade/mcp@1.1.0", "mcp"]\r\n' +
    '\r\n' +
    '[mcp_servers.cyclade.env]\r\n' +
    'CYCLADE_HOME = "/old/home"\r\n' +
    '\r\n' +
    '# keep comment above after\r\n' +
    '[mcp_servers.after]\r\n' +
    'command = "node"\r\n' +
    'args = ["after.js"]\r\n';
  fs.writeFileSync(codexClient.configPath, codexBefore, 'utf8');

  // preserveExisting=true (used by setup) still fails closed without modifying file
  const preserved = configureAiClient(codexClient, {
    nodePath: process.execPath,
    cliPath: fakeNpxCli,
    apply: true,
    preserveExisting: true,
    platform: 'darwin',
  });
  assert.equal(preserved.action, 'error');
  assert.equal(fs.readFileSync(codexClient.configPath, 'utf8'), codexBefore);

  // init --apply upgrades @cyclade/mcp@1.1.0 -> @cyclade/mcp in-place with .bak backup
  const codexUpgraded = configureAiClient(codexClient, {
    nodePath: process.execPath,
    cliPath: fakeNpxCli,
    apply: true,
    platform: 'darwin',
  });
  assert.equal(codexUpgraded.action, 'written', JSON.stringify(codexUpgraded));
  assert.ok(codexUpgraded.backupPath && fs.existsSync(codexUpgraded.backupPath));
  assert.equal(fs.readFileSync(codexUpgraded.backupPath, 'utf8'), codexBefore);

  const codexAfter = fs.readFileSync(codexClient.configPath, 'utf8');
  assert.ok(codexAfter.startsWith('\uFEFF'), 'UTF-8 BOM should be preserved');
  assert.doesNotMatch(codexAfter, /(^|[^\r])\n/, 'CRLF line endings should be preserved');
  assert.match(codexAfter, /# keep comment above after/);
  assert.doesNotMatch(codexAfter, /@cyclade\/mcp@1\.1\.0/);
  const parsedCodex = parseTomlPlain<{
    model: string;
    mcp_servers: Record<string, { command: string; args: string[]; note?: string; env?: Record<string, string> }>;
  }>(codexAfter.slice(1));
  assert.equal(parsedCodex.model, 'o3');
  assert.deepEqual(parsedCodex.mcp_servers.cyclade, { command: 'npx', args: ['-y', '@cyclade/mcp', 'mcp'] });
  assert.deepEqual(parsedCodex.mcp_servers.other.args, ['-y', '@other/mcp']);
  assert.match(parsedCodex.mcp_servers.other.note ?? '', /not_a_real_header = true/);
  assert.deepEqual(parsedCodex.mcp_servers.cyclade_extra, { command: 'node', args: ['extra.js'] });
  assert.deepEqual(parsedCodex.mcp_servers.after, { command: 'node', args: ['after.js'] });

  // Second apply is idempotent (already_present, no extra backup)
  const codexSecond = configureAiClient(codexClient, {
    nodePath: process.execPath,
    cliPath: fakeNpxCli,
    apply: true,
    platform: 'darwin',
  });
  assert.equal(codexSecond.action, 'already_present');
  assert.equal(codexSecond.backupPath, null);

  // 2. Mistral Vibe CLI ([[mcp_servers]] array-of-tables with name = "cyclade" + [mcp_servers.env])
  const vibeClient = getAiClientMatrix(dir).find((c) => c.id === 'mistral-vibe')!;
  fs.mkdirSync(path.dirname(vibeClient.configPath), { recursive: true });
  const vibeBefore = [
    '# vibe config',
    'active_model = "devstral"',
    '',
    '[[mcp_servers]]',
    'name = "other"',
    'transport = "stdio"',
    'command = "npx"',
    'args = ["-y", "@other/mcp"]',
    '',
    '[[mcp_servers]]',
    'transport = "stdio"',
    'name = "cyclade"',
    'command = "npx"',
    'args = ["-y", "@cyclade/mcp@1.1.0", "mcp"]',
    '',
    '[mcp_servers.env]',
    'CYCLADE_HOME = "/stale"',
    '',
    '# third server',
    '[[mcp_servers]]',
    'name = "third"',
    'transport = "stdio"',
    'command = "node"',
    'args = ["third.js"]',
    '',
  ].join('\n');
  fs.writeFileSync(vibeClient.configPath, vibeBefore, 'utf8');

  const vibeUpgraded = configureAiClient(vibeClient, {
    nodePath: process.execPath,
    cliPath: fakeNpxCli,
    apply: true,
    platform: 'darwin',
  });
  assert.equal(vibeUpgraded.action, 'written', JSON.stringify(vibeUpgraded));
  assert.ok(vibeUpgraded.backupPath && fs.existsSync(vibeUpgraded.backupPath));
  assert.equal(fs.readFileSync(vibeUpgraded.backupPath, 'utf8'), vibeBefore);

  const vibeAfter = fs.readFileSync(vibeClient.configPath, 'utf8');
  assert.match(vibeAfter, /# third server/);
  assert.doesNotMatch(vibeAfter, /@cyclade\/mcp@1\.1\.0/);
  const parsedVibe = parseTomlPlain<{
    active_model: string;
    mcp_servers: Array<{ name: string; transport: string; command: string; args: string[] }>;
  }>(vibeAfter);
  assert.equal(parsedVibe.active_model, 'devstral');
  assert.equal(parsedVibe.mcp_servers.length, 3);
  assert.deepEqual(parsedVibe.mcp_servers[0], { name: 'other', transport: 'stdio', command: 'npx', args: ['-y', '@other/mcp'] });
  assert.deepEqual(parsedVibe.mcp_servers[1], { name: 'cyclade', transport: 'stdio', command: 'npx', args: ['-y', '@cyclade/mcp', 'mcp'] });
  assert.deepEqual(parsedVibe.mcp_servers[2], { name: 'third', transport: 'stdio', command: 'node', args: ['third.js'] });

  const vibeSecond = configureAiClient(vibeClient, {
    nodePath: process.execPath,
    cliPath: fakeNpxCli,
    apply: true,
    platform: 'darwin',
  });
  assert.equal(vibeSecond.action, 'already_present');
  assert.equal(vibeSecond.backupPath, null);

  // 3. End-to-end CLI invocation with short alias `init --client codex --apply --json`
  const cliBefore = '[mcp_servers.cyclade]\ncommand = "npx"\nargs = ["-y", "@cyclade/mcp@1.1.0", "mcp"]\n';
  fs.writeFileSync(codexClient.configPath, cliBefore, 'utf8');
  const cliUpgrade = spawnSync(
    process.execPath,
    [CLI_PATH, 'init', '--client', 'codex', '--home', dir, '--apply', '--json'],
    { env: { ...process.env, HOME: dir, CODEX_HOME: '', CYCLADE_HOME: '' }, encoding: 'utf8' },
  );
  assert.equal(cliUpgrade.status, 0, cliUpgrade.stderr);
  const cliJson = JSON.parse(cliUpgrade.stdout) as { ok: boolean; actions: Array<{ id: string; action: string; backupPath: string | null }> };
  assert.equal(cliJson.ok, true);
  assert.equal(cliJson.actions[0].id, 'codex-cli');
  assert.equal(cliJson.actions[0].action, 'written');
  assert.ok(cliJson.actions[0].backupPath);
  assert.doesNotMatch(fs.readFileSync(codexClient.configPath, 'utf8'), /@cyclade\/mcp@1\.1\.0/);

  // 4. Inline TOML format fails closed safely without corrupting the file
  const inlineBefore = '[mcp_servers]\ncyclade = { command = "npx", args = ["-y", "@cyclade/mcp@1.1.0", "mcp"] }\n';
  fs.writeFileSync(codexClient.configPath, inlineBefore, 'utf8');
  const inlineRes = configureAiClient(codexClient, {
    nodePath: process.execPath,
    cliPath: fakeNpxCli,
    apply: true,
    platform: 'darwin',
  });
  assert.equal(inlineRes.action, 'error');
  assert.match(inlineRes.error ?? '', /inline format/i);
  assert.equal(fs.readFileSync(codexClient.configPath, 'utf8'), inlineBefore);
});

test('P1-15b: sync-meta rewrites GitHub user-attachments video line out of npm READMEs while keeping root README untouched', async () => {
  const { rewriteRelativeLinksForNpm } = await loadSyncMeta();
  const sample = [
    '# Cyclade',
    '',
    '[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](./LICENSE)',
    '',
    'https://github.com/user-attachments/assets/3b9cf0b7-3534-4788-8db1-56c1c6796a3e',
    '',
    '![Hero](./docs/assets/01-hero-cyclade.png)',
  ].join('\n');
  const rewritten = rewriteRelativeLinksForNpm(sample);
  assert.doesNotMatch(rewritten, /github\.com\/user-attachments\/assets/);
  assert.ok(
    rewritten.includes(
      '[![Watch Cyclade launch film](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/01-hero-cyclade.png)](https://huggingface.co/Cyclade-AI/cyclade-1/resolve/main/assets/cyclade-demo-60s.mp4)',
    ),
  );
  assert.ok(rewritten.includes('(https://github.com/Cyclade-ai/cyclade/blob/main/LICENSE)'));
  assert.ok(rewritten.includes('(https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/01-hero-cyclade.png)'));

  // Root README stays untouched, while synced package READMEs have zero user-attachments URLs
  const rootReadme = fs.readFileSync(path.resolve('README.md'), 'utf8');
  assert.match(rootReadme, /https:\/\/github\.com\/user-attachments\/assets\//);
  assert.doesNotMatch(rewriteRelativeLinksForNpm(rootReadme), /user-attachments\/assets/);
  for (const pkgDir of ['shared-types', 'cdp-core', 'engine', 'mcp-server']) {
    const pkgReadme = fs.readFileSync(path.resolve('packages', pkgDir, 'README.md'), 'utf8');
    assert.doesNotMatch(pkgReadme, /user-attachments\/assets/, `${pkgDir}/README.md must not contain user-attachments`);
    assert.ok(
      pkgReadme.includes('https://huggingface.co/Cyclade-AI/cyclade-1/resolve/main/assets/cyclade-demo-60s.mp4'),
      `${pkgDir}/README.md must link to HF launch film`,
    );
  }
});

test('P2 fixes: 04-dialog-reviews.ts is ESM-safe, docs/SKILL.md/CLI bonuses are in place', (t) => {
  // 1. examples/04-dialog-reviews.ts runs cleanly in an ESM ("type": "module") package both directly and when imported
  const esmDir = makeTempDir(t, 'cyclade-esm-example-');
  fs.writeFileSync(path.join(esmDir, 'package.json'), JSON.stringify({ name: 'esm-check', type: 'module' }));
  fs.symlinkSync(path.resolve('node_modules'), path.join(esmDir, 'node_modules'), 'junction');
  const copiedExample = path.join(esmDir, '04-dialog-reviews.ts');
  fs.copyFileSync(path.resolve('examples/04-dialog-reviews.ts'), copiedExample);
  const tsxCli = path.resolve('node_modules/tsx/dist/cli.mjs');

  const directRun = spawnSync(process.execPath, [tsxCli, copiedExample], { cwd: esmDir, encoding: 'utf8' });
  assert.equal(directRun.status, 0, `Direct ESM run failed: ${directRun.stderr}`);
  const rules = JSON.parse(directRun.stdout) as Array<{ origin: string; dialogHeading: string; labels: string[] }>;
  assert.equal(rules.length, 2);
  assert.equal(rules[0].origin, 'https://rota.example');

  const importer = path.join(esmDir, 'caller.ts');
  fs.writeFileSync(
    importer,
    [
      "import { dialogReviews } from './04-dialog-reviews.ts';",
      "const out = dialogReviews('https://app.example', [{ h: 'Confirm?', ok: 'Yes' }], [{ heading: 'h', buttons: ['ok'] }]);",
      'process.stdout.write(JSON.stringify(out));',
    ].join('\n'),
  );
  const importRun = spawnSync(process.execPath, [tsxCli, importer], { cwd: esmDir, encoding: 'utf8' });
  assert.equal(importRun.status, 0, `ESM import run failed: ${importRun.stderr}`);
  const importedRules = JSON.parse(importRun.stdout) as Array<{ origin: string }>;
  assert.equal(importedRules.length, 1);
  assert.equal(importedRules[0].origin, 'https://app.example');

  // 2. benchmarks/LICENSE §3 includes microsoft/WebTailBench (MIT License)
  const benchLicense = fs.readFileSync(path.resolve('benchmarks/LICENSE'), 'utf8');
  assert.match(benchLicense, /microsoft\/WebTailBench.*MIT License/i);

  // 3. MODEL_CARD.md includes explicit markdown link to cyclade-demo-60s.mp4 underneath <video>
  const modelCard = fs.readFileSync(path.resolve('MODEL_CARD.md'), 'utf8');
  assert.match(
    modelCard,
    /\[[^\]]*60s[^\]]*\]\(https:\/\/huggingface\.co\/Cyclade-AI\/cyclade-1\/resolve\/main\/assets\/cyclade-demo-60s\.mp4\)/,
  );

  // 4. SKILL.md includes npx @cyclade/mcp observe <url> alongside local checkout command
  const skillMd = fs.readFileSync(path.resolve('packages/mcp-server/skills/cyclade-browser/SKILL.md'), 'utf8');
  assert.ok(skillMd.includes('npx @cyclade/mcp observe <url>'));
  assert.ok(skillMd.includes('node packages/mcp-server/cyclade-cli.mjs observe <url>'));

  // 5. CLI P2 bonuses: pull --verify legacy v1.0.0 hint & cyclade run row_missing/row_ambiguous guard
  const cliSrc = fs.readFileSync(CLI_PATH, 'utf8');
  assert.ok(cliSrc.includes('4ff6de12d5b53e71b10ce0bd815f3c3fe484b4f1f8100d16dbbd419bf74dbc5b'));
  assert.ok(cliSrc.includes('a81be86a7959d9b6c58b034f5c93ce8805e52585fe32828a3f1d559a607bed64'));
  assert.match(cliSrc, /cause === 'row_missing' \|\| cause === 'row_ambiguous'/);

  // Non-v1.0.0 corrupted model must NOT falsely print the v1.0.0 upgrade hint in pull --verify
  const badModels = makeTempDir(t, 'cyclade-verify-bad-');
  fs.writeFileSync(path.join(badModels, 'cyclade-1-int8.onnx'), 'corrupt-bytes');
  const verifyOut = spawnSync(
    process.execPath,
    [CLI_PATH, 'pull', '--verify', '--dest', badModels],
    { encoding: 'utf8' },
  );
  assert.equal(verifyOut.status, 1);
  assert.match(verifyOut.stdout, /SHA256-MISMATCH/);
  assert.doesNotMatch(verifyOut.stdout + verifyOut.stderr, /v1\.0\.0 weights detected/i);
});

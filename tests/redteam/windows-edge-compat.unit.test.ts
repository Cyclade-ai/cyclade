/**
 * Permanent Unit Regression Suite — Windows 10/11, Microsoft Edge, Firefox/Safari Fast-Fail,
 * Auto-Config (`cmd /c npx`, `%APPDATA%` isolation, TOML backslash/CRLF/BOM), Peek (`taskkill` + Edge flags),
 * and `.webmcp` Windows Filesystem Safety (BOM/CRLF/Reserved Device Names).
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  detectBrowserBrand,
  findChromiumBinary,
  getCandidateChromiumBinaries,
  isChromeExecutableCommand,
  parseDevToolsActivePortContent,
  parseWindowsProcessListJson,
} from '@cyclade/cdp-core';
import {
  computeWebMcpIntegrity,
  generateWebMcpKeyPair,
  isValidSiteId,
  signWebMcpDocument,
  verifyWebMcpSignature,
  WebMcpRegistry,
  WEBMCP_SPEC_VERSION,
  type WebMcpSiteDocument,
} from '@cyclade/engine/webmcp';

const REPO_ROOT = path.resolve(__dirname, '../..');
const CLI_PATH = path.join(REPO_ROOT, 'packages', 'mcp-server', 'cyclade-cli.mjs');

describe('Windows 10/11 + Microsoft Edge + Firefox/Safari Fast-Fail Unit Guard', () => {
  it('1. detectBrowserBrand() and getCandidateChromiumBinaries() handle Chrome, Edge (64/86), Brave, and Chromium across OSes', () => {
    assert.equal(detectBrowserBrand('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'), 'chrome');
    assert.equal(detectBrowserBrand('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'), 'edge');
    assert.equal(detectBrowserBrand('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'), 'edge');
    assert.equal(detectBrowserBrand('/usr/bin/microsoft-edge-stable'), 'edge');
    assert.equal(detectBrowserBrand('C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'), 'brave');
    assert.equal(detectBrowserBrand('/usr/bin/brave-browser'), 'brave');
    assert.equal(detectBrowserBrand('/usr/bin/chromium-browser'), 'chromium');

    const winCandidates = getCandidateChromiumBinaries('win32', {
      PROGRAMFILES: 'D:\\Program Files',
      'PROGRAMFILES(X86)': 'D:\\Program Files (x86)',
      LOCALAPPDATA: 'D:\\LocalAppData',
    });
    assert.ok(winCandidates.includes('D:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'));
    assert.ok(winCandidates.includes('D:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'));
    assert.ok(winCandidates.includes('D:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'));
    assert.ok(winCandidates.includes('D:\\LocalAppData\\Google\\Chrome\\Application\\chrome.exe'));
    assert.ok(winCandidates.includes('D:\\LocalAppData\\Chromium\\Application\\chrome.exe'));
    assert.ok(winCandidates.includes('D:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'));
    // Must not duplicate paths differing only by case
    const lowerSet = new Set(winCandidates.map((p) => p.toLowerCase()));
    assert.equal(lowerSet.size, winCandidates.length);
  });

  it('2. findChromiumBinary() discovers Edge/where.exe on win32 and fast-fails explicitly on Firefox/LibreWolf/Waterfox/Zen/Safari', () => {
    // Windows corporate PC with ONLY 32-bit Microsoft Edge installed
    const edge86 = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
    const foundEdge = findChromiumBinary(undefined, {
      platform: 'win32',
      env: {
        PROGRAMFILES: 'C:\\Program Files',
        'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
        LOCALAPPDATA: 'C:\\LocalData',
      },
      existsSync: (p) => p === edge86,
      whereLookup: () => null,
    });
    assert.equal(foundEdge, edge86);
    assert.equal(detectBrowserBrand(foundEdge), 'edge');

    // Windows corporate PC with Edge only on PATH via where.exe
    const customEdge = 'E:\\CorpTools\\Edge\\msedge.exe';
    const foundWhere = findChromiumBinary(undefined, {
      platform: 'win32',
      env: {},
      existsSync: () => false,
      whereLookup: (names) => {
        assert.ok(names.includes('msedge.exe'));
        return customEdge;
      },
    });
    assert.equal(foundWhere, customEdge);

    // Explicit fast-fail for unsupported Gecko/WebKit browsers (explicit arg, env var, or PATH)
    const unsupportedPaths = [
      '/usr/bin/firefox',
      'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
      '/Applications/Firefox.app/Contents/MacOS/firefox',
      '/usr/bin/librewolf',
      '/usr/bin/waterfox',
      '/usr/bin/zen-browser',
      '/Applications/Safari.app/Contents/MacOS/Safari',
    ];
    for (const badBin of unsupportedPaths) {
      assert.throws(
        () => findChromiumBinary(badBin, { existsSync: () => true }),
        (err: unknown) =>
          err instanceof Error &&
          /Unsupported browser/i.test(err.message) &&
          /Chromium/i.test(err.message) &&
          /Edge/i.test(err.message) &&
          /Firefox/i.test(err.message),
        `Explicit path ${badBin} MUST fast-fail`,
      );
      assert.throws(
        () => findChromiumBinary(undefined, { env: { CYCLADE_CHROMIUM_PATH: badBin }, existsSync: () => true }),
        (err: unknown) =>
          err instanceof Error &&
          /Unsupported browser/i.test(err.message) &&
          /CYCLADE_CHROMIUM_PATH/i.test(err.message),
        `CYCLADE_CHROMIUM_PATH=${badBin} MUST fast-fail`,
      );
    }

    // `cyclade doctor --json` surfaces Firefox fast-fail error instead of swallowing it!
    const docRun = spawnSync(process.execPath, [CLI_PATH, 'doctor', '--json'], {
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, CYCLADE_CHROMIUM_PATH: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe' },
    });
    assert.equal(docRun.status, 1);
    const docJson = JSON.parse(docRun.stdout) as { ok: boolean; chromium: string | null; chromiumError?: string; platform: string };
    assert.equal(docJson.ok, false);
    assert.equal(docJson.chromium, null);
    assert.match(docJson.chromiumError || '', /Unsupported browser/i);
    assert.match(docJson.chromiumError || '', /firefox/i);
    assert.equal(docJson.platform, process.platform);
  });

  it('3. parseDevToolsActivePortContent() handles LF, CRLF, and UTF-8 BOM and rejects malformed inputs', () => {
    assert.equal(
      parseDevToolsActivePortContent('9222\n/devtools/browser/abc-123\n'),
      'ws://127.0.0.1:9222/devtools/browser/abc-123',
    );
    assert.equal(
      parseDevToolsActivePortContent('\uFEFF54321\r\n/devtools/browser/win-edge-uuid\r\n'),
      'ws://127.0.0.1:54321/devtools/browser/win-edge-uuid',
    );
    for (const bad of ['', '9222', '0\n/devtools/browser/x', '99999\n/devtools/browser/x', 'abc\n/devtools/browser/x', '9222\n/not-devtools/x']) {
      assert.equal(parseDevToolsActivePortContent(bad), null, `Expected null for malformed DevToolsActivePort: ${JSON.stringify(bad)}`);
    }
  });

  it('4. parseWindowsProcessListJson() & isChromeExecutableCommand() handle Windows Edge/Chrome paths, Linux Edge/Brave, and reject spoofed processes', () => {
    // Valid Chrome/Edge/Brave commands across Windows, macOS, Linux
    const validCmds = [
      '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --headless=new --user-data-dir="C:\\Temp\\cyclade-chrome-a1"',
      '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir=C:\\Temp\\cyclade-chrome-a2',
      '"C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe" --user-data-dir=C:\\Temp\\cyclade-chrome-a3',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge --user-data-dir=/tmp/cyclade-chrome-a4',
      '/usr/bin/microsoft-edge --user-data-dir=/tmp/cyclade-chrome-a5',
      '/usr/bin/microsoft-edge-stable --user-data-dir=/tmp/cyclade-chrome-a6',
      '/usr/bin/brave-browser --user-data-dir=/tmp/cyclade-chrome-a7',
      '/usr/bin/google-chrome --user-data-dir=/tmp/cyclade-chrome-a8',
    ];
    for (const cmd of validCmds) {
      assert.equal(isChromeExecutableCommand(cmd), true, `Expected valid Chrome/Edge/Brave command: ${cmd}`);
    }

    // Spoofed non-browser processes MUST be rejected
    const spoofedCmds = [
      '"C:\\Program Files\\nodejs\\node.exe" script.js --user-data-dir=C:\\Temp\\cyclade-chrome-spoof',
      'powershell.exe -Command echo --user-data-dir=C:\\Temp\\cyclade-chrome-spoof',
      'python.exe evil.py --user-data-dir=C:\\Temp\\cyclade-chrome-spoof',
      '/usr/bin/node /tmp/cyclade-chrome-spoof/run.js',
    ];
    for (const cmd of spoofedCmds) {
      assert.equal(isChromeExecutableCommand(cmd), false, `Spoofed non-browser command MUST be rejected: ${cmd}`);
    }

    // PowerShell ConvertTo-Json single object (NOT wrapped in array!) + UTF-8 BOM
    const singleObj = `\uFEFF${JSON.stringify({
      ProcessId: 4242,
      ParentProcessId: 1000,
      Name: 'msedge.exe',
      CommandLine: '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --headless=new --user-data-dir="C:\\Temp\\Alice Smith\\cyclade-chrome-win1"',
    })}`;
    const singleParsed = parseWindowsProcessListJson(singleObj);
    assert.equal(singleParsed.length, 1);
    assert.equal(singleParsed[0].pid, 4242);
    assert.equal(singleParsed[0].profileDir, 'C:\\Temp\\Alice Smith\\cyclade-chrome-win1');
    assert.equal(singleParsed[0].isHelper, false);

    // JSON array mixing real Edge renderer helper + spoofed node.exe + unrelated Chrome
    const arrayJson = JSON.stringify([
      {
        ProcessId: 5001,
        ParentProcessId: 4242,
        Name: 'msedge.exe',
        CommandLine: '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --type=renderer --user-data-dir=C:\\Temp\\cyclade-chrome-win2',
      },
      {
        ProcessId: 5002,
        ParentProcessId: 100,
        Name: 'node.exe',
        CommandLine: '"C:\\Program Files\\nodejs\\node.exe" server.js --user-data-dir=C:\\Temp\\cyclade-chrome-spoof',
      },
      {
        ProcessId: 5003,
        ParentProcessId: 100,
        Name: 'chrome.exe',
        CommandLine: '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir=C:\\RegularUserProfile',
      },
    ]);
    const arrayParsed = parseWindowsProcessListJson(arrayJson);
    assert.equal(arrayParsed.length, 1, 'Only Cyclade-owned Edge process should be returned');
    assert.equal(arrayParsed[0].pid, 5001);
    assert.equal(arrayParsed[0].isHelper, true);

    assert.deepEqual(parseWindowsProcessListJson(''), []);
    assert.deepEqual(parseWindowsProcessListJson('not-json'), []);
  });

  it('5. auto-config.mjs win32 mode: cmd /c npx, --home %APPDATA% isolation, TOML backslash escaping, CRLF dedup, and UTF-8 BOM', async () => {
    const autoConfig = (await import(pathToFileURL(path.join(REPO_ROOT, 'packages', 'mcp-server', 'auto-config.mjs')).href)) as {
      tomlBasicString: (v: string) => string;
      parseJsonc: (raw: string) => Record<string, unknown>;
      getAiClientMatrix: (homeDir?: string, opts?: { platform?: string; appData?: string }) => Array<{
        id: string;
        name: string;
        format: 'json' | 'toml-table' | 'toml-array';
        rootKey?: string;
        entryType?: string;
        configPath: string;
        detectDir: string;
      }>;
      configureAiClient: (
        client: { id: string; name: string; format: 'json' | 'toml-table' | 'toml-array'; rootKey?: string; entryType?: string; configPath: string; detectDir: string },
        opts: { nodePath: string; cliPath: string; apply?: boolean; cycladeHome?: string; mcpArgs?: string[]; platform?: string },
      ) => { action: string; entry?: { command: string; args: string[]; type?: string } };
    };

    // 5A. TOML basic string backslash/quote escaping
    assert.equal(
      autoConfig.tomlBasicString('C:\\Program Files\\nodejs\\node.exe'),
      '"C:\\\\Program Files\\\\nodejs\\\\node.exe"',
    );
    assert.equal(autoConfig.tomlBasicString('a"b\tc\nd'), '"a\\"b\\tc\\nd"');

    // 5B. UTF-8 BOM + JSONC comments + trailing commas (preserving ", }" / ", ]" inside quoted strings!)
    const bomJsonc =
      '\uFEFF{\r\n  // user comment\r\n  "mcpServers": { "other": { "command": "x", "note": "keep, }", "arr": ["keep, ]"], }, },\r\n}\r\n';
    const parsedJsonc = autoConfig.parseJsonc(bomJsonc) as {
      mcpServers: { other: { command: string; note: string; arr: string[] } };
    };
    assert.equal(parsedJsonc.mcpServers.other.command, 'x');
    assert.equal(parsedJsonc.mcpServers.other.note, 'keep, }');
    assert.deepEqual(parsedJsonc.mcpServers.other.arr, ['keep, ]']);

    // 5C. --home %APPDATA% isolation on win32
    const winMatrix = autoConfig.getAiClientMatrix('C:\\IsolatedHome', { platform: 'win32' });
    const claudeDesktop = winMatrix.find((c) => c.id === 'claude-desktop')!;
    const vsCode = winMatrix.find((c) => c.id === 'vscode-copilot')!;
    assert.equal(claudeDesktop.configPath, 'C:\\IsolatedHome\\AppData\\Roaming\\Claude\\claude_desktop_config.json');
    assert.equal(vsCode.configPath, 'C:\\IsolatedHome\\AppData\\Roaming\\Code\\User\\mcp.json');

    const explicitAppData = autoConfig.getAiClientMatrix('C:\\IsolatedHome', { platform: 'win32', appData: 'D:\\CorpRoaming' });
    assert.equal(
      explicitAppData.find((c) => c.id === 'claude-desktop')!.configPath,
      'D:\\CorpRoaming\\Claude\\claude_desktop_config.json',
    );

    // 5D. Ephemeral npx on win32 emits `cmd /c npx ...` (not bare `npx` which ENOENTs on Windows GUI MCP hosts)
    const npxWinPreview = autoConfig.configureAiClient(claudeDesktop, {
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      cliPath: 'C:\\LocalData\\npm-cache\\_npx\\abc123\\node_modules\\@cyclade\\mcp\\cyclade-cli.mjs',
      apply: false,
      mcpArgs: ['--allow-private-network', '--ignore-https-errors'],
      platform: 'win32',
    });
    assert.equal(npxWinPreview.action, 'preview');
    assert.equal(npxWinPreview.entry?.command, 'cmd');
    assert.deepEqual(npxWinPreview.entry?.args, [
      '/c',
      'npx',
      '-y',
      '@cyclade/mcp',
      'mcp',
      '--allow-private-network',
      '--ignore-https-errors',
    ]);

    // 5E. Real temp file test: TOML backslash escaping + CRLF/BOM idempotency (no duplicate [mcp_servers.cyclade]!)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-win-autoconfig-'));
    try {
      const codexPath = path.join(tmpDir, 'codex.toml');
      const vibePath = path.join(tmpDir, 'vibe.toml');
      const codexClient = {
        id: 'codex-cli',
        name: 'OpenAI Codex CLI',
        format: 'toml-table' as const,
        configPath: codexPath,
        detectDir: tmpDir,
      };
      const vibeClient = {
        id: 'mistral-vibe',
        name: 'Mistral Vibe CLI',
        format: 'toml-array' as const,
        configPath: vibePath,
        detectDir: tmpDir,
      };

      const w1 = autoConfig.configureAiClient(codexClient, {
        nodePath: 'C:\\Program Files\\nodejs\\node.exe',
        cliPath: 'C:\\Dev\\cyclade\\cyclade-cli.mjs',
        cycladeHome: 'C:\\Dev\\.cyclade',
        apply: true,
        platform: 'win32',
      });
      assert.equal(w1.action, 'written');
      const rawToml = fs.readFileSync(codexPath, 'utf8');
      assert.ok(rawToml.includes('command = "C:\\\\Program Files\\\\nodejs\\\\node.exe"'), rawToml);
      assert.ok(rawToml.includes('CYCLADE_HOME = "C:\\\\Dev\\\\.cyclade"'), rawToml);

      // Rewrite with UTF-8 BOM + CRLF line endings (Windows Notepad / PowerShell) and re-run configureAiClient
      fs.writeFileSync(codexPath, '\uFEFF' + rawToml.replace(/\n/g, '\r\n'), 'utf8');
      const w2 = autoConfig.configureAiClient(codexClient, {
        nodePath: 'C:\\Program Files\\nodejs\\node.exe',
        cliPath: 'C:\\Dev\\cyclade\\cyclade-cli.mjs',
        cycladeHome: 'C:\\Dev\\.cyclade',
        apply: true,
        platform: 'win32',
      });
      assert.equal(w2.action, 'already_present', 'CRLF + BOM Codex TOML must be detected as already_present');

      // Same check for Mistral Vibe toml-array
      const v1 = autoConfig.configureAiClient(vibeClient, {
        nodePath: 'C:\\Program Files\\nodejs\\node.exe',
        cliPath: 'C:\\Dev\\cyclade\\cyclade-cli.mjs',
        apply: true,
        platform: 'win32',
      });
      assert.equal(v1.action, 'written');
      fs.writeFileSync(vibePath, '\uFEFF' + fs.readFileSync(vibePath, 'utf8').replace(/\n/g, '\r\n'), 'utf8');
      const v2 = autoConfig.configureAiClient(vibeClient, {
        nodePath: 'C:\\Program Files\\nodejs\\node.exe',
        cliPath: 'C:\\Dev\\cyclade\\cyclade-cli.mjs',
        apply: true,
        platform: 'win32',
      });
      assert.equal(v2.action, 'already_present', 'CRLF + BOM Vibe TOML must be detected as already_present');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('6. peek-window.mjs buildPeekBrowserArgs() adds Edge Startup Boost flags + TLS opt-in, and killChildTree() uses taskkill on win32', async () => {
    const peekMod = (await import(pathToFileURL(path.join(REPO_ROOT, 'packages', 'mcp-server', 'peek-window.mjs')).href)) as {
      buildPeekBrowserArgs: (opts: {
        url: string;
        userDataDir: string;
        windowSize?: string;
        chromeBinary?: string;
        ignoreHTTPSErrors?: boolean;
      }) => string[];
      killChildTree: (
        child: { pid?: number; exitCode?: number | null; kill?: (sig?: string) => boolean },
        signal?: string,
        opts?: { platform?: string; spawnSyncImpl?: (cmd: string, args: string[], options?: Record<string, unknown>) => unknown },
      ) => void;
    };

    const edgeArgs = peekMod.buildPeekBrowserArgs({
      url: 'https://erp.corp.local/',
      userDataDir: 'C:\\Temp\\peek-1',
      chromeBinary: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      ignoreHTTPSErrors: true,
    });
    assert.ok(edgeArgs.includes('--disable-background-mode'));
    assert.ok(edgeArgs.includes('--no-service-autorun'));
    assert.ok(edgeArgs.includes('--disable-extensions'));
    assert.ok(edgeArgs.includes('--disable-sync'));
    assert.ok(edgeArgs.some((a) => a.startsWith('--disable-features=') && a.includes('msEdgeSidebarV2')));
    assert.ok(edgeArgs.includes('--ignore-certificate-errors'));

    const chromeArgs = peekMod.buildPeekBrowserArgs({
      url: 'https://example.com/',
      userDataDir: '/tmp/peek-2',
      chromeBinary: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ignoreHTTPSErrors: false,
    });
    assert.equal(chromeArgs.some((a) => a.includes('msEdgeSidebarV2')), false);
    assert.equal(chromeArgs.includes('--ignore-certificate-errors'), false);

    // Mocked win32 killChildTree MUST invoke taskkill /PID <pid> /T /F with windowsHide: true
    const calls: Array<{ cmd: string; args: string[]; options?: Record<string, unknown> }> = [];
    peekMod.killChildTree(
      { pid: 9876, exitCode: null, kill: () => true },
      'SIGKILL',
      {
        platform: 'win32',
        spawnSyncImpl: (cmd, args, options) => {
          calls.push({ cmd, args, options });
          return { status: 0 };
        },
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, 'taskkill');
    assert.deepEqual(calls[0].args, ['/PID', '9876', '/T', '/F']);
    assert.equal(calls[0].options?.windowsHide, true);
  });

  it('7. .webmcp Windows filesystem safety: rejects reserved device names, strips UTF-8 BOM + CRLF with SHA-256 & Ed25519 invariance', () => {
    for (const badId of ['con', 'prn', 'aux', 'nul', 'com1', 'com9', 'lpt1', 'lpt9', 'con.erp', 'nul.site', 'corp.']) {
      assert.equal(isValidSiteId(badId), false, `Windows-unsafe siteId "${badId}" MUST be rejected`);
    }
    for (const okId of ['console_erp', 'nullify', 'erp-com10', 'corp_local_8443']) {
      assert.equal(isValidSiteId(okId), true, `Expected valid siteId "${okId}"`);
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-win-webmcp-'));
    try {
      const webmcpDir = path.join(tmpDir, 'webmcp');
      const overlaysDir = path.join(tmpDir, 'overlays');
      fs.mkdirSync(webmcpDir, { recursive: true });
      fs.mkdirSync(overlaysDir, { recursive: true });
      // Create a stray subdirectory named something.webmcp to verify reload() skips directories safely!
      fs.mkdirSync(path.join(webmcpDir, 'stray_dir.webmcp'), { recursive: true });

      const keys = generateWebMcpKeyPair();
      const doc: WebMcpSiteDocument = {
        specVersion: WEBMCP_SPEC_VERSION,
        kind: 'site',
        id: 'corp_bom_test',
        version: '1.0.0',
        title: 'Corp BOM Test',
        origins: ['https://erp.corp.local:8443'],
        tools: [
          {
            name: 'ping',
            description: 'Read-only ping',
            inputSchema: { type: 'object', properties: {}, required: [] },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            entry: { kind: 'url', url: 'https://erp.corp.local:8443/ping' },
            steps: [{ id: 'w1', kind: 'wait', ms: 5 }],
          },
        ],
      };
      const signed = signWebMcpDocument(doc, `\uFEFF${keys.privateKeyPem}`, { publisher: 'corp-sec', keyId: 'k1' });
      const lfJson = JSON.stringify(signed, null, 2) + '\n';
      const bomCrlfJson = '\uFEFF' + lfJson.replace(/\n/g, '\r\n');
      fs.writeFileSync(path.join(webmcpDir, 'corp_bom_test.webmcp'), bomCrlfJson, 'utf8');

      const reg = new WebMcpRegistry({ webmcpDir, overlaysDir });
      const stats = reg.reload();
      assert.equal(stats.errors.length, 0, JSON.stringify(stats.errors));
      assert.equal(stats.loadedSites, 1);
      const loaded = reg.getSite('corp_bom_test');
      assert.ok(loaded, 'Registry must load UTF-8 BOM + CRLF .webmcp file');
      assert.equal(computeWebMcpIntegrity(loaded), signed.integrity);
      const sigVer = verifyWebMcpSignature(loaded, `\uFEFF${keys.publicKeyPem}`);
      assert.equal(sigVer.valid, true, sigVer.reason);
      assert.equal(sigVer.integrityOk, true);

      // Also verify UTF-8 BOM + CRLF .patch.json overlay loads cleanly
      const patchObj = {
        specVersion: WEBMCP_SPEC_VERSION,
        targetId: 'corp_bom_test',
        targetIntegrity: signed.integrity,
        updatedAt: new Date().toISOString(),
        anchorPatches: {
          'ping:w1': { label: 'Ping Button' },
        },
      };
      fs.writeFileSync(
        path.join(overlaysDir, 'corp_bom_test.patch.json'),
        '\uFEFF' + JSON.stringify(patchObj, null, 2).replace(/\n/g, '\r\n') + '\r\n',
        'utf8',
      );
      const stats2 = reg.reload();
      assert.equal(stats2.errors.length, 0, JSON.stringify(stats2.errors));
      const loadedPatch = reg.getPatch('corp_bom_test');
      assert.equal(loadedPatch?.anchorPatches?.['ping:w1']?.label, 'Ping Button');

      // Symlink containment: an external .webmcp symlinked into webmcpDir MUST be rejected by reload()!
      const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-outside-webmcp-'));
      try {
        const extDoc: WebMcpSiteDocument = {
          ...doc,
          id: 'escaped_symlink_site',
          title: 'Escaped Symlink Site',
        };
        const extSigned = signWebMcpDocument(extDoc, keys.privateKeyPem, { publisher: 'ext', keyId: 'k1' });
        const extFile = path.join(outsideDir, 'escaped_symlink_site.webmcp');
        fs.writeFileSync(extFile, JSON.stringify(extSigned, null, 2) + '\n', 'utf8');
        let createdLink = false;
        try {
          fs.symlinkSync(extFile, path.join(webmcpDir, 'escaped_symlink_site.webmcp'));
          createdLink = true;
        } catch {
          // Windows without Developer Mode may disallow file symlinks
        }
        if (createdLink) {
          const stats3 = reg.reload();
          assert.equal(reg.getSite('escaped_symlink_site'), null, 'External symlink .webmcp MUST NOT be loaded');
          assert.ok(stats3.errors.length >= 1, 'External symlink .webmcp MUST be recorded as a reload error');
        }
      } finally {
        fs.rmSync(outsideDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('8. model-pull.mjs assertSafeRelPath() rejects Windows drive letters, NTFS ADS colons, and reserved device names', async () => {
    const pullMod = (await import(pathToFileURL(path.join(REPO_ROOT, 'packages', 'mcp-server', 'model-pull.mjs')).href)) as {
      assertSafeRelPath: (relPath: string) => string;
    };
    const badRelPaths = [
      'C:evil.onnx',
      'C:\\evil.onnx',
      'model.onnx:ads',
      'potion101_32k/file.json:stream',
      'con',
      'nul.onnx',
      'aux/model.bin',
      'com1.json',
      'lpt1',
    ];
    for (const bad of badRelPaths) {
      assert.throws(
        () => pullMod.assertSafeRelPath(bad),
        `assertSafeRelPath MUST reject Windows-unsafe / ADS path ${JSON.stringify(bad)}`,
      );
    }
  });
});

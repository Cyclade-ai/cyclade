/**
 * 1-COMMAND AUTO-CONNECTOR FOR 9 AI CLIENTS (`cyclade init`).
 *
 * Detects installed AI clients:
 *   Claude Desktop, Claude Code, Antigravity (AGY), Gemini CLI, Cursor, Windsurf,
 *   VS Code / GitHub Copilot, OpenAI Codex CLI, Mistral Vibe CLI.
 *
 * Hardening:
 *   - Detects ephemeral `npx` cache invocations (`_npx`) and writes portable `npx -y @cyclade/mcp mcp`.
 *   - Uses exact client config paths & schemas (Antigravity `~/.gemini/antigravity/mcp_config.json`,
 *     VS Code `mcp.json` with `servers` + `type: "stdio"`).
 *   - Tolerates JSONC comments (`//`, `/* ... *\/`) and trailing commas in user JSON configs.
 *   - Matches exact TOML table/array sections instead of naive word search.
 *   - Creates non-clobbering timestamped `.bak.<ts>` backups under `--apply`.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Strip optional UTF-8 BOM (`\uFEFF`) added by Windows PowerShell/Notepad editors. */
function stripBom(raw) {
  const s = String(raw || '');
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

/** Serialize a JS string as a valid TOML basic string (escapes Windows backslashes, quotes, control chars). */
export function tomlBasicString(value) {
  let out = '"';
  for (const ch of String(value ?? '')) {
    const code = ch.charCodeAt(0);
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\f') out += '\\f';
    else if (ch === '\r') out += '\\r';
    else if (code < 0x20 || code === 0x7f) out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += ch;
  }
  return out + '"';
}

/** Strip JSONC comments and trailing commas safely (string-aware, O(N), never mutates string literals). */
export function parseJsonc(rawText) {
  const src = stripBom(rawText);
  let noComments = '';
  let inStr = false;
  let esc = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (inStr) {
      noComments += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      noComments += ch;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    noComments += ch;
    i++;
  }

  // String-aware trailing-comma removal (never alters ", }" or ", ]" inside JSON string literals)
  let cleaned = '';
  inStr = false;
  esc = false;
  for (let k = 0; k < noComments.length; k++) {
    const ch = noComments[k];
    if (inStr) {
      cleaned += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      cleaned += ch;
      continue;
    }
    if (ch === ',') {
      let j = k + 1;
      while (
        j < noComments.length &&
        (noComments[j] === ' ' || noComments[j] === '\t' || noComments[j] === '\r' || noComments[j] === '\n')
      ) {
        j++;
      }
      if (noComments[j] === '}' || noComments[j] === ']') continue;
    }
    cleaned += ch;
  }

  const trimmed = cleaned.trim();
  return trimmed ? JSON.parse(trimmed) : {};
}

function isTomlConfigured(raw, format) {
  const norm = stripBom(raw).replace(/\r\n/g, '\n');
  if (format === 'toml-table') {
    return /^[ \t]*\[mcp_servers\.cyclade\][ \t]*$/m.test(norm);
  }
  const lines = norm.split('\n');
  let inMcpArrayEntry = false;
  for (const line of lines) {
    if (/^[ \t]*\[\[mcp_servers\]\][ \t]*(?:#.*)?$/.test(line)) {
      inMcpArrayEntry = true;
      continue;
    }
    if (/^[ \t]*\[/.test(line)) {
      inMcpArrayEntry = false;
      continue;
    }
    if (inMcpArrayEntry && /^[ \t]*name[ \t]*=[ \t]*["']cyclade["'][ \t]*(?:#.*)?$/.test(line)) {
      return true;
    }
  }
  return false;
}

export function getAiClientMatrix(homeDir = os.homedir(), opts = {}) {
  const platform = opts?.platform || process.platform;
  const isMac = platform === 'darwin';
  const isWin = platform === 'win32';
  const p = opts?.platform ? (isWin ? path.win32 : path.posix) : path;
  const home = homeDir;
  const usingDefaultHome = !opts?.platform && homeDir === os.homedir();
  const appData =
    typeof opts?.appData === 'string' && opts.appData.trim()
      ? opts.appData.trim()
      : (isWin && usingDefaultHome && process.env.APPDATA ? process.env.APPDATA : p.join(home, 'AppData', 'Roaming'));

  const claudeDesktopPath = isMac
    ? p.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
    : isWin
      ? p.join(appData, 'Claude', 'claude_desktop_config.json')
      : p.join(home, '.config', 'Claude', 'claude_desktop_config.json');

  const vsCodeMcpPath = isMac
    ? p.join(home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json')
    : isWin
      ? p.join(appData, 'Code', 'User', 'mcp.json')
      : p.join(home, '.config', 'Code', 'User', 'mcp.json');

  return [
    { id: 'claude-desktop', name: 'Claude Desktop', format: 'json', rootKey: 'mcpServers', configPath: claudeDesktopPath, detectDir: p.dirname(claudeDesktopPath) },
    { id: 'claude-code', name: 'Claude Code', format: 'json', rootKey: 'mcpServers', configPath: p.join(home, '.claude.json'), detectDir: p.join(home, '.claude') },
    { id: 'antigravity', name: 'Antigravity (AGY)', format: 'json', rootKey: 'mcpServers', configPath: p.join(home, '.gemini', 'antigravity', 'mcp_config.json'), detectDir: p.join(home, '.gemini', 'antigravity') },
    { id: 'gemini-cli', name: 'Gemini CLI', format: 'json', rootKey: 'mcpServers', configPath: p.join(home, '.gemini', 'settings.json'), detectDir: p.join(home, '.gemini') },
    { id: 'cursor', name: 'Cursor', format: 'json', rootKey: 'mcpServers', configPath: p.join(home, '.cursor', 'mcp.json'), detectDir: p.join(home, '.cursor') },
    { id: 'windsurf', name: 'Windsurf', format: 'json', rootKey: 'mcpServers', configPath: p.join(home, '.codeium', 'windsurf', 'mcp_config.json'), detectDir: p.join(home, '.codeium', 'windsurf') },
    { id: 'vscode-copilot', name: 'VS Code / Copilot', format: 'json', rootKey: 'servers', entryType: 'stdio', configPath: vsCodeMcpPath, detectDir: p.dirname(vsCodeMcpPath) },
    { id: 'codex-cli', name: 'OpenAI Codex CLI', format: 'toml-table', configPath: p.join(home, '.codex', 'config.toml'), detectDir: p.join(home, '.codex') },
    { id: 'mistral-vibe', name: 'Mistral Vibe CLI', format: 'toml-array', configPath: p.join(home, '.vibe', 'config.toml'), detectDir: p.join(home, '.vibe') },
  ];
}

export function detectInstalledAiClients(opts = {}) {
  const homeDir = opts?.homeDir || os.homedir();
  return getAiClientMatrix(homeDir, opts).map((c) => {
    const installed = fs.existsSync(c.configPath) || fs.existsSync(c.detectDir);
    let configured = false;
    let parseError = null;
    if (fs.existsSync(c.configPath)) {
      try {
        const raw = fs.readFileSync(c.configPath, 'utf8');
        configured =
          c.format === 'json'
            ? Boolean(parseJsonc(raw)?.[c.rootKey]?.cyclade)
            : isTomlConfigured(raw, c.format);
      } catch (err) {
        parseError = err instanceof Error ? err.message : String(err);
      }
    }
    return { ...c, installed, configured, ...(parseError ? { parseError } : {}) };
  });
}

function buildCommandEntry(client, { nodePath, cliPath, cycladeHome, mcpArgs = [], platform = process.platform }) {
  const isWin = platform === 'win32';
  const isEphemeralNpx = /[\\/]_npx[\\/]/.test(String(cliPath || ''));
  const extra = Array.isArray(mcpArgs) ? mcpArgs.filter((a) => typeof a === 'string' && a.length > 0) : [];
  // On Windows, GUI MCP clients (Claude Desktop, Cursor, VS Code) spawn without a shell — bare `npx` fails
  // with ENOENT because npm ships `npx.cmd`. Wrap ephemeral npx invocations via `cmd /c npx ...`.
  const command = isEphemeralNpx ? (isWin ? 'cmd' : 'npx') : nodePath;
  const args = isEphemeralNpx
    ? (isWin ? ['/c', 'npx', '-y', '@cyclade/mcp', 'mcp', ...extra] : ['-y', '@cyclade/mcp', 'mcp', ...extra])
    : [cliPath, 'mcp', ...extra];
  const envBlock = cycladeHome ? { env: { CYCLADE_HOME: cycladeHome } } : {};
  return client.entryType ? { type: client.entryType, command, args, ...envBlock } : { command, args, ...envBlock };
}

export function configureAiClient(client, { nodePath, cliPath, apply = false, cycladeHome, mcpArgs = [], platform = process.platform }) {
  const entry = buildCommandEntry(client, { nodePath, cliPath, cycladeHome, mcpArgs, platform });
  const existed = fs.existsSync(client.configPath);
  const existing = existed ? fs.readFileSync(client.configPath, 'utf8') : '';

  // Validate existing JSON config even in dry-run mode, isolating broken configs per client!
  let parsedExistingJson = null;
  if (client.format === 'json' && existing.trim()) {
    try {
      parsedExistingJson = parseJsonc(existing.trim());
    } catch (err) {
      return {
        id: client.id,
        name: client.name,
        configPath: client.configPath,
        action: 'error',
        error: `Malformed JSON in ${client.configPath}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  if (!apply) {
    return { id: client.id, name: client.name, configPath: client.configPath, action: 'preview', entry };
  }

  try {
    fs.mkdirSync(path.dirname(client.configPath), { recursive: true });
  } catch (err) {
    return {
      id: client.id,
      name: client.name,
      configPath: client.configPath,
      action: 'error',
      error: `Cannot create config directory for ${client.configPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const makeBackup = () => {
    if (!existed) return null;
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const bp = `${client.configPath}.bak.${ts}`;
    fs.copyFileSync(client.configPath, bp);
    return bp;
  };

  if (client.format === 'json') {
    const data = parsedExistingJson && typeof parsedExistingJson === 'object' ? parsedExistingJson : {};
    if (!data[client.rootKey] || typeof data[client.rootKey] !== 'object') {
      data[client.rootKey] = {};
    }
    const prevEntry = data[client.rootKey].cyclade;
    if (prevEntry && JSON.stringify(prevEntry) === JSON.stringify(entry)) {
      return { id: client.id, name: client.name, configPath: client.configPath, backupPath: null, action: 'already_present' };
    }
    const backupPath = makeBackup();
    data[client.rootKey].cyclade = entry;
    fs.writeFileSync(client.configPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
    return { id: client.id, name: client.name, configPath: client.configPath, backupPath, action: 'written' };
  }

  // TOML (Codex CLI / Mistral Vibe)
  const cleanExistingToml = stripBom(existing);
  if (isTomlConfigured(cleanExistingToml, client.format)) {
    return { id: client.id, name: client.name, configPath: client.configPath, backupPath: null, action: 'already_present' };
  }
  const backupPath = makeBackup();
  const argsToml = entry.args.map((a) => tomlBasicString(a)).join(', ');
  const envToml =
    cycladeHome && client.format === 'toml-table'
      ? `\n[mcp_servers.cyclade.env]\nCYCLADE_HOME = ${tomlBasicString(cycladeHome)}\n`
      : cycladeHome
        ? `env = { CYCLADE_HOME = ${tomlBasicString(cycladeHome)} }\n`
        : '';
  const block =
    client.format === 'toml-table'
      ? `\n[mcp_servers.cyclade]\ncommand = ${tomlBasicString(entry.command)}\nargs = [${argsToml}]\n${envToml}`
      : `\n[[mcp_servers]]\nname = "cyclade"\ncommand = ${tomlBasicString(entry.command)}\nargs = [${argsToml}]\n${envToml}`;
  fs.writeFileSync(client.configPath, (cleanExistingToml ? cleanExistingToml.trimEnd() + '\n' : '') + block, 'utf8');
  return { id: client.id, name: client.name, configPath: client.configPath, backupPath, action: 'written' };
}

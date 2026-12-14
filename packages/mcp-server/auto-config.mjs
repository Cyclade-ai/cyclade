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

/** Strip JSONC comments and trailing commas safely (respecting quoted strings). */
export function parseJsonc(rawText) {
  const src = String(rawText || '');
  let out = '';
  let inStr = false;
  let esc = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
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
    out += ch;
    i++;
  }
  // Remove trailing commas before } or ]
  const cleaned = out.replace(/,\s*([}\]])/g, '$1').trim();
  return cleaned ? JSON.parse(cleaned) : {};
}

function isTomlConfigured(raw, format) {
  if (format === 'toml-table') {
    return /^\s*\[mcp_servers\.cyclade\]\s*$/m.test(raw);
  }
  return /^\s*\[\[mcp_servers\]\][\s\S]{0,200}?\bname\s*=\s*["']cyclade["']/m.test(raw);
}

export function getAiClientMatrix(homeDir = os.homedir()) {
  const home = homeDir;
  const isMac = process.platform === 'darwin';
  const isWin = process.platform === 'win32';
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');

  const claudeDesktopPath = isMac
    ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
    : isWin
      ? path.join(appData, 'Claude', 'claude_desktop_config.json')
      : path.join(home, '.config', 'Claude', 'claude_desktop_config.json');

  const vsCodeMcpPath = isMac
    ? path.join(home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json')
    : isWin
      ? path.join(appData, 'Code', 'User', 'mcp.json')
      : path.join(home, '.config', 'Code', 'User', 'mcp.json');

  return [
    { id: 'claude-desktop', name: 'Claude Desktop', format: 'json', rootKey: 'mcpServers', configPath: claudeDesktopPath, detectDir: path.dirname(claudeDesktopPath) },
    { id: 'claude-code', name: 'Claude Code', format: 'json', rootKey: 'mcpServers', configPath: path.join(home, '.claude.json'), detectDir: path.join(home, '.claude') },
    { id: 'antigravity', name: 'Antigravity (AGY)', format: 'json', rootKey: 'mcpServers', configPath: path.join(home, '.gemini', 'antigravity', 'mcp_config.json'), detectDir: path.join(home, '.gemini', 'antigravity') },
    { id: 'gemini-cli', name: 'Gemini CLI', format: 'json', rootKey: 'mcpServers', configPath: path.join(home, '.gemini', 'settings.json'), detectDir: path.join(home, '.gemini') },
    { id: 'cursor', name: 'Cursor', format: 'json', rootKey: 'mcpServers', configPath: path.join(home, '.cursor', 'mcp.json'), detectDir: path.join(home, '.cursor') },
    { id: 'windsurf', name: 'Windsurf', format: 'json', rootKey: 'mcpServers', configPath: path.join(home, '.codeium', 'windsurf', 'mcp_config.json'), detectDir: path.join(home, '.codeium', 'windsurf') },
    { id: 'vscode-copilot', name: 'VS Code / Copilot', format: 'json', rootKey: 'servers', entryType: 'stdio', configPath: vsCodeMcpPath, detectDir: path.dirname(vsCodeMcpPath) },
    { id: 'codex-cli', name: 'OpenAI Codex CLI', format: 'toml-table', configPath: path.join(home, '.codex', 'config.toml'), detectDir: path.join(home, '.codex') },
    { id: 'mistral-vibe', name: 'Mistral Vibe CLI', format: 'toml-array', configPath: path.join(home, '.vibe', 'config.toml'), detectDir: path.join(home, '.vibe') },
  ];
}

export function detectInstalledAiClients(opts = {}) {
  const homeDir = opts?.homeDir || os.homedir();
  return getAiClientMatrix(homeDir).map((c) => {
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

function buildCommandEntry(client, { nodePath, cliPath, cycladeHome, mcpArgs = [] }) {
  const isEphemeralNpx = /[\\/]_npx[\\/]/.test(String(cliPath || ''));
  const extra = Array.isArray(mcpArgs) ? mcpArgs.filter((a) => typeof a === 'string' && a.length > 0) : [];
  const command = isEphemeralNpx ? 'npx' : nodePath;
  const args = isEphemeralNpx ? ['-y', '@cyclade/mcp', 'mcp', ...extra] : [cliPath, 'mcp', ...extra];
  const envBlock = cycladeHome ? { env: { CYCLADE_HOME: cycladeHome } } : {};
  return client.entryType ? { type: client.entryType, command, args, ...envBlock } : { command, args, ...envBlock };
}

export function configureAiClient(client, { nodePath, cliPath, apply = false, cycladeHome, mcpArgs = [] }) {
  const entry = buildCommandEntry(client, { nodePath, cliPath, cycladeHome, mcpArgs });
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
  if (isTomlConfigured(existing, client.format)) {
    return { id: client.id, name: client.name, configPath: client.configPath, backupPath: null, action: 'already_present' };
  }
  const backupPath = makeBackup();
  const argsToml = entry.args.map((a) => JSON.stringify(a)).join(', ');
  const envToml =
    cycladeHome && client.format === 'toml-table'
      ? `\n[mcp_servers.cyclade.env]\nCYCLADE_HOME = ${JSON.stringify(cycladeHome)}\n`
      : cycladeHome
        ? `env = { CYCLADE_HOME = ${JSON.stringify(cycladeHome)} }\n`
        : '';
  const block =
    client.format === 'toml-table'
      ? `\n[mcp_servers.cyclade]\ncommand = ${JSON.stringify(entry.command)}\nargs = [${argsToml}]\n${envToml}`
      : `\n[[mcp_servers]]\nname = "cyclade"\ncommand = ${JSON.stringify(entry.command)}\nargs = [${argsToml}]\n${envToml}`;
  fs.writeFileSync(client.configPath, (existing ? existing.trimEnd() + '\n' : '') + block, 'utf8');
  return { id: client.id, name: client.name, configPath: client.configPath, backupPath, action: 'written' };
}

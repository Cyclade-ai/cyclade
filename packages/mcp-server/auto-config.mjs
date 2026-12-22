/**
 * 1-COMMAND AUTO-CONNECTOR FOR 9 AI CLIENTS (`cyclade init`).
 *
 * Detects installed AI clients:
 *   Claude Desktop, Claude Code, Antigravity (AGY), Gemini CLI, Cursor, Windsurf,
 *   VS Code / GitHub Copilot, OpenAI Codex CLI, Mistral Vibe CLI.
 *
 * Hardening:
 *   - Detects ephemeral `npx` cache invocations (`_npx`) and writes portable `npx -y @cyclade/mcp mcp`.
 *   - Uses exact client config paths & schemas (Antigravity `~/.gemini/config/mcp_config.json`,
 *     VS Code `mcp.json` with `servers` + `type: "stdio"`).
 *   - Tolerates JSONC comments (`//`, `/* ... *\/`) and trailing commas in user JSON configs.
 *   - Matches exact TOML table/array sections instead of naive word search.
 *   - Creates non-clobbering timestamped `.bak.<ts>` backups under `--apply`.
 */

import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import * as os from 'node:os';
import * as path from 'node:path';

export const AI_CLIENT_ALIASES = Object.freeze({
  codex: 'codex-cli',
  gemini: 'gemini-cli',
  vscode: 'vscode-copilot',
  vibe: 'mistral-vibe',
});

export function resolveAiClientId(rawId) {
  const key = String(rawId || '').trim().toLowerCase();
  if (!key) return '';
  return AI_CLIENT_ALIASES[key] ?? key;
}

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

// Keep parser loading off the browser and MCP startup paths.
const require = createRequire(import.meta.url);
function jsonTree(raw) {
  const json = require('jsonc-parser');
  const errors = [];
  const tree = json.parseTree(stripBom(raw), errors, { allowTrailingComma: true, allowEmptyContent: true });
  if (errors.length) throw new Error('Malformed JSON at offset ' + errors[0].offset);
  return tree;
}

export function parseJsonc(rawText) {
  const tree = jsonTree(rawText);
  return tree ? JSON.parse(JSON.stringify(require('jsonc-parser').getNodeValue(tree))) : {};
}

function property(node, key) {
  if (!node) return undefined;
  if (node.type !== 'object') throw new Error('Expected a JSON object for the client configuration and server list.');
  const matches = node.children.filter(item => item.children[0].value === key);
  if (matches.length > 1) throw new Error('Duplicate JSON configuration key ' + key);
  return matches[0]?.children[1];
}

// Read only the selected entry. Parser diagnostics can include API keys from
// adjacent lines, so never forward their raw messages to CLI callers.
function readEntry(client, raw) {
  if (client.format === 'json') {
    const servers = property(jsonTree(raw), client.rootKey);
    const entry = property(servers, 'cyclade');
    return entry && require('jsonc-parser').getNodeValue(entry);
  }
  let servers;
  try {
    servers = require('smol-toml').parse(stripBom(raw)).mcp_servers;
  } catch {
    throw new Error('Malformed TOML. Check the client configuration before retrying.');
  }
  if (servers === undefined) return undefined;
  if (client.format === 'toml-table') {
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new Error('Expected an mcp_servers table.');
    return servers.cyclade;
  }
  if (!Array.isArray(servers)) throw new Error('Expected an array of MCP servers.');
  const matches = servers.filter(item => item?.name === 'cyclade');
  if (matches.length > 1) throw new Error('Duplicate Cyclade MCP servers.');
  return matches[0];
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

  const codexDir = usingDefaultHome && !opts.homeDir && process.env.CODEX_HOME
    ? p.resolve(process.env.CODEX_HOME) : p.join(home, '.codex');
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
    { id: 'antigravity', name: 'Antigravity (AGY)', format: 'json', rootKey: 'mcpServers', configPath: p.join(home, '.gemini', 'config', 'mcp_config.json'), detectDir: p.join(home, '.gemini', 'config') },
    { id: 'gemini-cli', name: 'Gemini CLI', format: 'json', rootKey: 'mcpServers', configPath: p.join(home, '.gemini', 'settings.json'), detectDir: p.join(home, '.gemini') },
    { id: 'cursor', name: 'Cursor', format: 'json', rootKey: 'mcpServers', configPath: p.join(home, '.cursor', 'mcp.json'), detectDir: p.join(home, '.cursor') },
    { id: 'windsurf', name: 'Windsurf', format: 'json', rootKey: 'mcpServers', configPath: p.join(home, '.codeium', 'windsurf', 'mcp_config.json'), detectDir: p.join(home, '.codeium', 'windsurf') },
    { id: 'vscode-copilot', name: 'VS Code / Copilot', format: 'json', rootKey: 'servers', entryType: 'stdio', configPath: vsCodeMcpPath, detectDir: p.dirname(vsCodeMcpPath) },
    { id: 'codex-cli', name: 'OpenAI Codex CLI', format: 'toml-table', configPath: p.join(codexDir, 'config.toml'), detectDir: codexDir },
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
        configured = readEntry(c, raw) !== undefined;
      } catch (err) {
        parseError = err instanceof Error ? err.message : String(err);
      }
    }
    return { ...c, installed, configured, ...(parseError ? { parseError } : {}) };
  });
}

export function buildCommandEntry(client, { nodePath, cliPath, cycladeHome, mcpArgs = [], platform = process.platform, version, chromiumPath, maxThreads }) {
  const isWin = platform === 'win32';
  const isEphemeralNpx = /[\\/]_npx[\\/]/.test(String(cliPath || ''));
  const extra = Array.isArray(mcpArgs) ? mcpArgs.filter((a) => typeof a === 'string' && a.length > 0) : [];
  // On Windows, GUI MCP clients (Claude Desktop, Cursor, VS Code) spawn without a shell — bare `npx` fails
  // with ENOENT because npm ships `npx.cmd`. Wrap ephemeral npx invocations via `cmd /c npx ...`.
  const command = isEphemeralNpx ? (isWin ? 'cmd' : 'npx') : nodePath;
  const pkg = version ? '@cyclade/mcp@' + version : '@cyclade/mcp';
  const args = isEphemeralNpx
    ? (isWin ? ['/c', 'npx', '-y', pkg, 'mcp', ...extra] : ['-y', pkg, 'mcp', ...extra])
    : [cliPath, 'mcp', ...extra];
  const env = {};
  if (cycladeHome) env.CYCLADE_HOME = cycladeHome;
  if (chromiumPath) env.CYCLADE_CHROMIUM_PATH = chromiumPath;
  if (maxThreads) env.CYCLADE_MAX_THREADS = maxThreads;
  const envBlock = Object.keys(env).length ? { env } : {};
  if (client.format === 'toml-array') return { transport: 'stdio', command, args, ...envBlock };
  return client.entryType ? { type: client.entryType, command, args, ...envBlock } : { command, args, ...envBlock };
}

function parseTomlHeaderLine(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('[')) return null;
  const isArray = trimmed.startsWith('[[');
  let i = isArray ? 2 : 1;
  const len = trimmed.length;
  const skipWs = () => {
    while (i < len && (trimmed[i] === ' ' || trimmed[i] === '\t')) i++;
  };
  const parts = [];
  while (i < len) {
    skipWs();
    if (i >= len) return null;
    const ch = trimmed[i];
    if (ch === '"') {
      i++;
      let key = '';
      let closed = false;
      while (i < len) {
        const c = trimmed[i++];
        if (c === '\\') {
          if (i >= len) return null;
          const esc = trimmed[i++];
          if (esc === 'b') key += '\b';
          else if (esc === 't') key += '\t';
          else if (esc === 'n') key += '\n';
          else if (esc === 'f') key += '\f';
          else if (esc === 'r') key += '\r';
          else if (esc === '"') key += '"';
          else if (esc === '\\') key += '\\';
          else if (esc === 'u' && /^[0-9a-fA-F]{4}/.test(trimmed.slice(i, i + 4))) {
            key += String.fromCodePoint(parseInt(trimmed.slice(i, i + 4), 16));
            i += 4;
          } else if (esc === 'U' && /^[0-9a-fA-F]{8}/.test(trimmed.slice(i, i + 8))) {
            key += String.fromCodePoint(parseInt(trimmed.slice(i, i + 8), 16));
            i += 8;
          } else {
            return null;
          }
        } else if (c === '"') {
          closed = true;
          break;
        } else {
          key += c;
        }
      }
      if (!closed) return null;
      parts.push(key);
    } else if (ch === "'") {
      const end = trimmed.indexOf("'", i + 1);
      if (end < 0) return null;
      parts.push(trimmed.slice(i + 1, end));
      i = end + 1;
    } else {
      const start = i;
      while (i < len && /[A-Za-z0-9_-]/.test(trimmed[i])) i++;
      if (i === start) return null;
      parts.push(trimmed.slice(start, i));
    }
    skipWs();
    if (i < len && trimmed[i] === '.') {
      i++;
      continue;
    }
    break;
  }
  if (parts.length === 0) return null;
  skipWs();
  if (isArray) {
    if (trimmed.slice(i, i + 2) !== ']]') return null;
    i += 2;
  } else {
    if (trimmed[i] !== ']') return null;
    i += 1;
  }
  skipWs();
  if (i < len && trimmed[i] !== '#') return null;
  return { isArray, path: parts };
}

function advanceTomlStringState(line, state) {
  let i = 0;
  const len = line.length;
  let cur = state;
  while (i < len) {
    if (cur === '"""') {
      if (line[i] === '\\') {
        i += 2;
        continue;
      }
      if (line.startsWith('"""', i)) {
        i += 3;
        while (i < len && line[i] === '"') i++;
        cur = null;
        continue;
      }
      i++;
      continue;
    }
    if (cur === "'''") {
      if (line.startsWith("'''", i)) {
        i += 3;
        while (i < len && line[i] === "'") i++;
        cur = null;
        continue;
      }
      i++;
      continue;
    }
    const ch = line[i];
    if (ch === '#') break;
    if (line.startsWith('"""', i)) {
      cur = '"""';
      i += 3;
      continue;
    }
    if (line.startsWith("'''", i)) {
      cur = "'''";
      i += 3;
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < len) {
        if (line[i] === '\\') { i += 2; continue; }
        if (line[i] === '"') { i++; break; }
        i++;
      }
      continue;
    }
    if (ch === "'") {
      i++;
      while (i < len && line[i] !== "'") i++;
      if (i < len) i++;
      continue;
    }
    i++;
  }
  return cur;
}

function splitTomlSections(lines) {
  const sections = [];
  let current = { header: null, start: 0, end: 0 };
  let strState = null;
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const header = strState === null ? parseTomlHeaderLine(line) : null;
    if (header) {
      current.end = idx;
      sections.push(current);
      current = { header, start: idx, end: idx + 1 };
    }
    strState = advanceTomlStringState(line, strState);
  }
  current.end = lines.length;
  sections.push(current);
  return sections;
}

function contentEndOfSpan(lines, start, end) {
  let cut = end;
  while (cut > start + 1) {
    const t = lines[cut - 1].trim();
    if (t === '' || t.startsWith('#')) cut--;
    else break;
  }
  return cut;
}

function renderTomlBlock(client, entry) {
  const lines = client.format === 'toml-table'
    ? ['[mcp_servers.cyclade]'] : ['[[mcp_servers]]', 'name = "cyclade"', 'transport = "stdio"'];
  lines.push('command = ' + tomlBasicString(entry.command), 'args = [' + entry.args.map(tomlBasicString).join(', ') + ']');
  if (entry.env) {
    const vars = Object.entries(entry.env).map(([key, value]) => key + ' = ' + tomlBasicString(value));
    if (client.format === 'toml-table') lines.push('', '[mcp_servers.cyclade.env]', ...vars);
    else lines.push('env = { ' + vars.join(', ') + ' }');
  }
  return lines;
}

function stripCycladeFromTomlDoc(client, doc) {
  const copy = JSON.parse(JSON.stringify(doc ?? {}));
  if (copy.mcp_servers === undefined) return copy;
  if (client.format === 'toml-table' && copy.mcp_servers && typeof copy.mcp_servers === 'object' && !Array.isArray(copy.mcp_servers)) {
    delete copy.mcp_servers.cyclade;
    if (Object.keys(copy.mcp_servers).length === 0) delete copy.mcp_servers;
  } else if (client.format === 'toml-array' && Array.isArray(copy.mcp_servers)) {
    copy.mcp_servers = copy.mcp_servers.filter((item) => item?.name !== 'cyclade');
    if (copy.mcp_servers.length === 0) delete copy.mcp_servers;
  }
  return copy;
}

function renderTomlConfig(client, raw, entry, hasExisting) {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const src = stripBom(raw);
  const blockLines = renderTomlBlock(client, entry);
  if (!hasExisting) {
    return raw + (raw && !raw.endsWith('\n') ? eol : '') + blockLines.join(eol) + eol;
  }

  const normalized = src.replace(/\r?\n$/, '');
  const lines = normalized ? normalized.split(/\r?\n/) : [];
  const sections = splitTomlSections(lines);
  const spans = [];

  if (client.format === 'toml-table') {
    for (const sec of sections) {
      const h = sec.header;
      if (h && !h.isArray && h.path.length >= 2 && h.path[0] === 'mcp_servers' && h.path[1] === 'cyclade') {
        const prev = spans[spans.length - 1];
        if (prev && prev.end === sec.start) prev.end = sec.end;
        else spans.push({ start: sec.start, end: sec.end });
      }
    }
  } else {
    const smolToml = require('smol-toml');
    for (let s = 0; s < sections.length; s++) {
      const h = sections[s].header;
      if (!h || !h.isArray || h.path.length !== 1 || h.path[0] !== 'mcp_servers') continue;
      let lastIdx = s;
      while (lastIdx + 1 < sections.length) {
        const nh = sections[lastIdx + 1].header;
        if (nh && !nh.isArray && nh.path.length >= 2 && nh.path[0] === 'mcp_servers') lastIdx++;
        else break;
      }
      const spanStart = sections[s].start;
      const spanEnd = sections[lastIdx].end;
      try {
        const parsed = smolToml.parse(lines.slice(spanStart, spanEnd).join('\n'));
        if (Array.isArray(parsed.mcp_servers) && parsed.mcp_servers[0]?.name === 'cyclade') {
          spans.push({ start: spanStart, end: spanEnd });
        }
      } catch {
        // Ignore unparseable fragment; overall file was already validated by readEntry
      }
      s = lastIdx;
    }
  }

  if (spans.length === 0) {
    throw new Error('Existing Cyclade TOML entry uses an inline format; update it manually before retrying.');
  }

  const outLines = [...lines];
  for (let k = spans.length - 1; k >= 0; k--) {
    const { start, end } = spans[k];
    const cut = contentEndOfSpan(outLines, start, end);
    if (k === 0) {
      outLines.splice(start, cut - start, ...blockLines);
    } else {
      outLines.splice(start, cut - start);
      if (start > 0 && start < outLines.length && outLines[start - 1].trim() === '' && outLines[start].trim() === '') {
        outLines.splice(start, 1);
      }
    }
  }
  while (outLines.length > 0 && outLines[outLines.length - 1] === '') outLines.pop();
  return bom + outLines.join(eol) + eol;
}

function renderConfig(client, raw, entry, hasExisting = false) {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  if (client.format === 'json') {
    const json = require('jsonc-parser');
    const src = stripBom(raw);
    const edits = json.modify(src, [client.rootKey, 'cyclade'], entry, {
      formattingOptions: { tabSize: 2, insertSpaces: true, eol },
    });
    return (raw.startsWith('\uFEFF') ? '\uFEFF' : '') + json.applyEdits(src, edits) + (raw ? '' : eol);
  }
  return renderTomlConfig(client, raw, entry, hasExisting);
}

function readConfig(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile()) throw new Error('Expected a regular configuration file. Symbolic links are left unchanged.');
  const bytes = fs.readFileSync(file);
  const text = bytes.toString('utf8');
  if (!bytes.equals(Buffer.from(text))) throw new Error('Expected UTF-8 client configuration.');
  return text;
}

function writeConfig(file, previous, next) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tag = randomUUID();
  const temp = file + '.tmp.' + tag;
  const backup = previous === undefined ? null : file + '.bak.' + new Date().toISOString().replace(/[:.]/g, '-') + '.' + tag;
  try {
    fs.writeFileSync(temp, next, { flag: 'wx', mode: 0o600 });
    if (readConfig(file) !== previous) throw new Error('Client configuration changed during setup. Please retry.');
    if (backup) {
      fs.writeFileSync(backup, previous, { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, file);
    } else {
      // Publish without replacing a config that another process just created.
      // Fallback to O_CREAT|O_EXCL write when hard links are unsupported (e.g. Windows OneDrive/SMB/FUSE).
      try {
        fs.linkSync(temp, file);
      } catch (err) {
        if (err && ['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS'].includes(err.code)) {
          fs.writeFileSync(file, next, { flag: 'wx', mode: 0o600 });
        } else {
          throw err;
        }
      }
    }
    return backup;
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function configureAiClient(client, options) {
  const base = { id: client.id, name: client.name, configPath: client.configPath };
  try {
    const entry = buildCommandEntry(client, options);
    const expected = client.format === 'toml-array' ? { name: 'cyclade', ...entry } : entry;
    const matches = value => value !== undefined && isDeepStrictEqual(JSON.parse(JSON.stringify(value)), expected);
    const existing = readConfig(client.configPath);
    const current = readEntry(client, existing ?? '');
    if (options.preserveExisting && current !== undefined && !matches(current)) {
      throw new Error('Existing Cyclade entry differs. Preserved it. Compare the command and settings before retrying.');
    }
    const same = current !== undefined && matches(current);
    if (!same) {
      const updated = renderConfig(client, existing ?? '', entry, current !== undefined);
      if (!matches(readEntry(client, updated))) throw new Error('Could not validate the updated client configuration.');
      if (client.format !== 'json') {
        const smolToml = require('smol-toml');
        const beforeClean = stripCycladeFromTomlDoc(client, smolToml.parse(stripBom(existing ?? '')));
        const afterClean = stripCycladeFromTomlDoc(client, smolToml.parse(stripBom(updated)));
        if (!isDeepStrictEqual(beforeClean, afterClean)) {
          throw new Error('Could not validate the updated client configuration.');
        }
      }
      if (options.apply) return { ...base, action: 'written', backupPath: writeConfig(client.configPath, existing, updated) };
    }
    if (!options.apply) return { ...base, action: 'preview', entry };
    return { ...base, action: 'already_present', backupPath: null };
  } catch (err) {
    return { ...base, action: 'error', error: err instanceof Error ? err.message : String(err) };
  }
}

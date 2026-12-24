/**
 * Single-source URL, string, and JSON secret redaction shared by `@cyclade/engine` (`page.networkJson`)
 * and `@cyclade/mcp-server` (`network`, `console`, `shared-policy.mjs`).
 *
 * A field is secret by its name (`token`, `userToken`, `mot_de_passe`), or by its name and the shape of its value
 * (`key`, `cle`, `code`). Benign fields stay readable: `country_code`, `state`, `sort_key`, `token_count`,
 * `nextPageToken`, `author`, `tokenize`, `signature_count`, `design`, `assign`, or a short `key=home`.
 */

export const SENSITIVE_SECRET_KEY_RE =
  /^(?:token|auth|auth_?header|session|jsessionid|phpsessid|aspsessionid|connect\.sid|access_?token|id_?token|refresh_?token|auth_?token|session_?token|csrf_?token|xsrf_?token|oauth_?token|bearer_?token|api_?key|apikey|api_?secret|secret_?key|private_?key|client_?secret|secret|password|passwd|jwt|session_?id|x-api-key|x_api_key|sig|signature)$/i;

/** Last word of a password field, without accents. */
const PASSWORD_WORD_RE =
  /^(?:password|passwd|passwort|passphrase|passcode|pwd|pswd|kennwort|motdepasse|mdp|contrasena|contrasenya|senha|wachtwoord|losenord|parol|пароль|密码|密碼|パスワード|비밀번호)$/;
/** Also a word for "code", "word" or "slogan": a very short value is not a password. */
const PASSWORD_OR_WORD_RE = /^(?:clave|parola|haslo)$/;
const TOKEN_WORD_RE = /^(?:token|jeton|secret|jwt|apikey|credentials?|authorization|токен|令牌|トークン)$/;
/** Tokens that only name a position in a list or a public value. */
const PUBLIC_QUALIFIER_RE = /^(?:next|prev|previous|page|paging|pagination|continuation|cursor|sync|resume|skip|public|publishable|site|cancel|design)$/;
/** Words that make a "key" a secret: `cle_api`, `access_key`. */
const KEY_QUALIFIER_RE = /^(?:api|access|secret|secrete|private|privee|auth|encryption|signing|master|service|admin)$/;
const KEY_WORD_RE = /^(?:key|cle|clef|schluessel|schlussel|llave|chave|chiave)$/;
/** Names that hold a secret or a plain value: only a random value counts. */
const SHAPE_WORD_RE = /^(?:invite|invitation|authcode|key|cle|clef|schluessel|schlussel|llave|chave|chiave|code|ticket|otp|sid|session|signature|sig|hmac|auth|hash_?key)$/;

/** Said after the name of a secret: `password_confirmation`, `tokenValue`. */
const NAME_SUFFIX_RE = /^(?:confirmation|confirm|again|repeat|hash|value)$/;
/** Codes sent to one person: `otp=482913`. */
const ONE_TIME_CODE_RE = /^(?:otp|totp|pin|(?:otp|totp|sms|mfa|2fa|auth|authorization|verification|security|login|confirmation) code|(?:verification|auth|security)code)$/;
/** `Authorization: Basic dXNlcjpwYXNz`: the scheme stays, what follows is the secret. */
const AUTH_SCHEME_RE = /^(?:basic|bearer|digest|token|apikey|negotiate|ntlm|aws4-hmac-sha256)$/i;
/** Each capital opens a word of three letters or more: `PhoneAuthOptions`, `ReviewThreadV2`. */
const CAMEL_CASE_RE = /^[a-z]*(?:[A-Z]{1,4}[a-z]{2,})*[A-Z]{0,3}\d{0,4}$/;

function nameWords(name: string): string[] {
  return name
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** A value that a person would not type or read: long, and mixing letters with digits or cases without a word pattern. */
function looksRandom(val: unknown): boolean {
  if (typeof val !== 'string' || val.length < 16 || !/^[A-Za-z0-9._~+/=%-]+$/.test(val)) return false;
  if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(val)) return true;
  return val.split(/[._~+/=%-]+/).some((part) => {
    if (part.length < 12 || !/[A-Za-z]/.test(part) || CAMEL_CASE_RE.test(part)) return false;
    // "report2026" changes kind once. A random string changes at almost every other character.
    let changes = 0;
    const kind = (c: string): number => (/[0-9]/.test(c) ? 0 : /[a-z]/.test(c) ? 1 : 2);
    for (let i = 1; i < part.length; i++) if (kind(part[i]) !== kind(part[i - 1])) changes++;
    return changes >= part.length / 5;
  });
}

/** Whether the value of the field `name` must not be shown. */
function isSecretField(name: string, value: unknown): boolean {
  if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) return false;
  if (value === '') return false;
  if (typeof value === 'string' && /auth/i.test(name) && AUTH_SCHEME_RE.test(value)) return false;
  // `requestAccessToken=true` is an option.
  if (/^(?:true|false|null|undefined)$/i.test(String(value)) && !/pass|pwd|mdp/i.test(name)) return false;
  if (SENSITIVE_SECRET_KEY_RE.test(name)) return true;
  if (/^key$/i.test(name) && isHighEntropyKeyValue(value)) return true;
  if (name.length > 128) return false;
  const words = nameWords(name);
  if (/^\d+$/.test(words[words.length - 1] ?? '')) words.pop();
  const suffixed = words.length > 1 && NAME_SUFFIX_RE.test(words[words.length - 1]);
  if (suffixed) words.pop();
  const last = words[words.length - 1]?.replace(/(\p{L})\d{1,2}$/u, '$1');
  if (!last) return false;
  const before = words[words.length - 2] ?? '';
  const text = String(value);
  // A package and its version: `"pbkdf2-password": "1.2.1"`.
  if (/^[@a-z0-9/]+(?:-[a-z0-9]+)+$/.test(name) && /^[\^~]?\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(text)) return false;
  if (PASSWORD_WORD_RE.test(last) || /(?:^| )(?:mot de passe|pass word|pass phrase)$/.test(words.join(' ')) || /(?:password|passwd|passwort|motdepasse)$/.test(last)) {
    // A form label ("Forgot your password?") is not a password.
    return !/\s/.test(text) || !/pass|pwd|kennwort|contrase|clave|senha/i.test(text);
  }
  if (PASSWORD_OR_WORD_RE.test(last)) return !/\s/.test(text) && !(text.length <= 3 || /^\p{L}{1,5}$/u.test(text));
  // `pass` also counts passed tests, or names a travel pass.
  if (last === 'pass') return typeof value === 'string' && !/\s/.test(text) && (words.length > 1 ? /^(?:user|db|admin|smtp|login|ftp|root|my|new|old|proxy|mysql)$/.test(before) : /\p{L}/u.test(text) && /\d/.test(text) && text.length >= 6);
  if (!suffixed && ONE_TIME_CODE_RE.test(words.slice(-2).join(' ')) || ONE_TIME_CODE_RE.test(last)) return /^\d{4,8}$/.test(text) || looksRandom(value);
  if (suffixed) return TOKEN_WORD_RE.test(last) && looksRandom(value);
  // "Credential: id property" in a manual, or an option of `fetch`.
  if (/^cv[cv]$/.test(last)) return /^\d{3,4}$/.test(text);
  // `csrf: disabled` is a setting.
  if (/^[cx]srf$/.test(last)) return typeof value === 'string' && text.length >= 6 && !/^(?:enabled|disabled|required|missing|invalid|valid|verified|failed|expired|strict|cookie|header|protected|protection|validation|configured|overview|mismatch)$/i.test(text);
  // The cookies of a request: `datadome=…; sid=…`.
  if (/^(?:set ?)?cookies?$/.test(words.join(' '))) return typeof value === 'string' && text.length >= 16 && (/^[^\s=;]{1,64}=\S/.test(text) || looksRandom(value));
  if (/^credentials?$/.test(last) && (text.length < 4 || /^(?:include|omit|same-origin|true|false|none)$/i.test(text))) return false;
  if (last === 'authorization' && /^[\w-]+\s+\S+$/.test(text) && AUTH_SCHEME_RE.test(text.split(/\s/)[0])) return true;
  if (/^(?:access|api|auth|refresh|session|csrf|xsrf|user|reset|bearer|client|csrfmiddleware)(?:token|secret|key)$/.test(last)) return typeof value === 'string';
  if (TOKEN_WORD_RE.test(last)) return typeof value === 'string' && !/\s/.test(text.trim()) && !PUBLIC_QUALIFIER_RE.test(before);
  // French, Spanish: the noun comes first (`cle_api`, `jeton_acces`).
  if (/^(?:jeton|token)$/.test(words[0]) && /^(?:acces|access|acceso|session|sesion|api|csrf|auth)$/.test(last)) return typeof value === 'string';
  if (KEY_WORD_RE.test(last) ? KEY_QUALIFIER_RE.test(before) : KEY_WORD_RE.test(words[0]) && KEY_QUALIFIER_RE.test(last)) {
    return typeof value === 'string' && !/\s/.test(text);
  }
  if (/^(?:signature|sig|hmac)$/.test(last) && looksRandom(value)) return true;
  const named = words.length === 1 || KEY_QUALIFIER_RE.test(before) || /^(?:session|oauth|authorization|login|reset)$/.test(before);
  return named && SHAPE_WORD_RE.test(last) && looksRandom(value);
}

const INLINE_KV_RE =
  /(^|[?&;#!,/\s"'{[(]|%3[fF]|%26|%23|%2[fF])([\p{L}\p{M}\p{N}_.\-]{0,40}?(?:auth|session|sessid|sid|token|jeton|secret|key|cl[eé]f?|pass|pwd|pswd|mdp|jwt|sig|signature|credential|contrase|clave|senha|kennwort|parola|пароль|токен|密码|令牌|code|ticket|otp|parol|haslo|invit|[cx]srf|cookie|pin|cv[cv])[\p{L}\p{M}\p{N}_.\-]{0,24})(["']?\s*(?:[:=]|%3[dD])\s*)(?:"([^"\r\n]{1,65536})"|'([^'\r\n]{1,65536})'|([^\s&;?#!,}"'\r\n]{1,65536}))/giu;

const AUTH_HEADER_RE =
  /(authorization["'\\]{0,3}\s{0,3}[:=]\s{0,3}["'\\]{0,3}(?:basic|digest|token|apikey|negotiate|ntlm)\s{1,3})[^\s"'\\]{4,}/gi;
/** `auth: Basic dXNlcjpwYXNz` in plain text. The word after the scheme must look like a secret: "auth: token required". */
const AUTH_PAIR_RE =
  /(\bauth(?:[_-]?(?:token|header))?["'\\]{0,3}\s{0,3}[:=]\s{0,3}["'\\]{0,3}(?:basic|bearer|digest|token|apikey|negotiate|ntlm)\s{1,3})([^\s"'\\]{8,})/gi;
/** A hidden field of a form, in a piece of HTML: `name="csrf_token" value="…"`. */
const FIELD_VALUE_RE = /((?:\bname|(?<![\w-])id)=\\?["']([\w.[\]-]{1,64})\\?["'][^<>]{0,200}?\b(?:value|content)=\\?["'])((?:[^"'\\<>]|(?<=\w)'(?=\w)){1,4096})/gi;
/** The same with the value first. */
const VALUE_FIELD_RE = /(\b(?:value|content)=\\?["'])((?:[^"'\\<>]|(?<=\w)'(?=\w)){1,4096})(\\?["'][^<>]{0,200}?(?:\bname|(?<![\w-])id)=\\?["']([\w.[\]-]{1,64})\\?["'])/gi;
const URL_PASSWORD_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s/@:"'<>]{0,128}:)[^\s/@"'<>]{1,256}@/gi;
/** The path of an address inside a text. */
const TEXT_PATH_RE = /(^|[\s"'`(=,[]|[:=]\s?|:\/\/[^\s/"'<>?#]{1,255})(\/[^\s"'`<>?#,)\]]{8,2048})/g;
/** A pair of a JSON text that sits inside another string: `{\\"password\\":\\"...\\"}`. */
const ESCAPED_KV_RE = /(\\"([\p{L}\p{M}\p{N}_.\-]{1,80})\\"\s{0,3}:\s{0,3}\\")([^"\\]{1,65536})(?=\\")/gu;
const BEARER_TOKEN_RE = /\b(Bearer(?:%20|\+|\s)+)[A-Za-z0-9._~+/=%-]{16,}/gi;
const JWT_TOKEN_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const PROVIDER_SECRET_RE =
  /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|xox[abeoprs]-[A-Za-z0-9-]{16,}|glpat-[A-Za-z0-9_-]{16,}|(?<=hooks\.slack\.com\/services\/)[\w/]{8,})\b/g;

function safeDecode(s: string): string {
  if (!s.includes('%') && !s.includes('+')) return s;
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

export function isHighEntropyKeyValue(val: unknown): boolean {
  return typeof val === 'string' && val.length >= 12 && /^[A-Za-z0-9._~+/=-]{12,}$/.test(val);
}

/** Redacts high-precision credential patterns (`Bearer`, 3-part JWT, `sk-`/`ghp_`/`AKIA`, and explicit secret key=value / JSON pairs). */
export function redactSensitiveString(raw: string): string {
  if (typeof raw !== 'string' || !raw) return raw;
  return redactPairs(raw.includes('/') ? raw.replace(TEXT_PATH_RE, (_, lead: string, path: string) => lead + redactSensitivePath(path)) : raw);
}

/** What follows `Bearer`: letters with digits or mixed cases, but not `OAuth2.0`, `accessToken` or an address. */
const isSchemeSecret = (value: string): boolean =>
  /\d|[a-z][A-Z]/.test(value) && !/^https?:/i.test(value) && !/^[A-Za-z]*(?:auth|token|key|user|secret)s?(?:\d(?:\.\d)?)?[,;.)]?$/i.test(value);

function redactPairs(raw: string): string {
  let out = raw.replace(AUTH_HEADER_RE, '$1[REDACTED]').replace(AUTH_PAIR_RE, (m, lead: string, value: string) => (isSchemeSecret(value) ? `${lead}[REDACTED]` : m));
  if (/(?:value|content)=/i.test(out)) {
    out = out.replace(FIELD_VALUE_RE, (m, lead: string, name: string, value: string) => (isSecretField(name, value) ? `${lead}[REDACTED]` : m))
      .replace(VALUE_FIELD_RE, (m, lead: string, value: string, tail: string, name: string) => (isSecretField(name, value) ? `${lead}[REDACTED]${tail}` : m));
  }
  if (out.includes('@')) out = out.replace(URL_PASSWORD_RE, '$1[REDACTED]@');
  out = out.replace(BEARER_TOKEN_RE, '$1[REDACTED]');
  out = out.replace(JWT_TOKEN_RE, '[REDACTED_JWT]');
  out = out.replace(PROVIDER_SECRET_RE, '[REDACTED]');
  if (out.includes('\\"')) out = out.replace(ESCAPED_KV_RE, (m, lead: string, key: string, value: string) => (isSecretField(key, value) ? `${lead}[REDACTED]` : m));
  out = out.replace(INLINE_KV_RE, (m, lead: string, key: string, sep: string, dq?: string, sq?: string, bare?: string) => {
    const value = dq ?? sq ?? bare ?? '';
    const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '';
    if (isSecretField(key, value)) return `${lead}${key}${sep}${quote}[REDACTED]${quote}`;
    return quote ? `${lead}${key}${sep}${quote}${redactPairs(value)}${quote}` : m;
  });
  return out;
}

/** Scrubs key=value segments separated by `&`, `;`, or `!` (query strings, matrix path params, and SPA `#!` hash fragments). */
function scrubDelimitedKvSegment(segment: string): string {
  if (!segment || !segment.includes('=')) return segment;
  const parts = segment.split(/([&;!])/);
  let mutated = false;
  for (let i = 0; i < parts.length; i += 2) {
    const token = parts[i];
    const eq = token.indexOf('=');
    if (eq <= 0) continue;
    const rawKey = token.slice(0, eq);
    const rawVal = token.slice(eq + 1);
    if (!rawVal) continue;
    const slashIdx = rawKey.lastIndexOf('/');
    const keyPrefix = slashIdx >= 0 ? rawKey.slice(0, slashIdx + 1) : '';
    const keyPart = slashIdx >= 0 ? rawKey.slice(slashIdx + 1) : rawKey;
    const decodedKey = safeDecode(keyPart).trim();
    const decodedVal = safeDecode(rawVal).trim();
    const isSensitiveKey = isSecretField(decodedKey, decodedVal) || isSecretField(decodedKey, rawVal);
    if (isSensitiveKey) {
      parts[i] = `${keyPrefix}${keyPart}=[REDACTED]`;
      mutated = true;
    } else {
      const scrubbedVal = redactSensitiveString(rawVal);
      if (scrubbedVal !== rawVal) {
        parts[i] = `${rawKey}=${scrubbedVal}`;
        mutated = true;
      }
    }
  }
  return mutated ? parts.join('') : segment;
}

/** Path words followed by a single-use token: `/reset/<token>`, `/invitation/accept/<token>`. */
const TOKEN_PATH_WORD_RE =
  /^(?:reset|recover|recovery|forgot|password|passwd|verify|verification|confirm|confirmation|activate|activation|invite|invites|invitation|invitations|magic|token|tokens|jeton|auth|login|signin|sso|unsubscribe|desinscription|webhook|webhooks|hook|hooks|reinitialiser|reinitialisation|motdepasse|passe|valider|validation|activer|share|shared|zurucksetzen|bestatigen|restablecer|confirmar|verificar|redefinir)$/;

/** Of these, the words whose token can stand further: `/reset/user/42/<token>`. */
const FAR_TOKEN_WORD_RE = /^(?:reset|recover|recovery|forgot|verify|activate|activation|invite|invitation|magic|unsubscribe|reinitialiser|reinitialisation)$/;

/** Scrubs matrix path parameters such as `/app;jsessionid=ABC123/profile`, and tokens such as `/reset/<token>`. */
export function redactSensitivePath(pathname: string): string {
  if (!pathname) return pathname;
  const segments = pathname.split('/');
  const says = (seg: string | undefined, word: RegExp): boolean =>
    seg !== undefined && seg.length <= 60 && !looksRandom(seg) && nameWords(safeDecode(seg)).some((w) => word.test(w));
  return segments
    .map((seg, i) => {
      const semi = seg.indexOf(';');
      const head = semi < 0 ? seg : seg.slice(0, semi);
      // A file name (`/auth/app.4f9a1c.js`) is not a token.
      const secret = looksRandom(head) && !/\.[a-z][a-z0-9]{1,4}$/i.test(head) &&
        (says(segments[i - 1], TOKEN_PATH_WORD_RE) || says(segments[i - 2], TOKEN_PATH_WORD_RE) ||
          says(segments[i - 3], FAR_TOKEN_WORD_RE) || says(segments[i - 4], FAR_TOKEN_WORD_RE));
      const shown = secret ? '[REDACTED]' : head;
      return semi < 0 ? shown : `${shown};${scrubDelimitedKvSegment(seg.slice(semi + 1))}`;
    })
    .join('/');
}

/** Mask written by the engine over tainted values before a URL reaches `redactSensitiveUrl`. */
const TAINT_MASK = '•••';
const ENCODED_TAINT_MASK_RE = /%E2%80%A2%E2%80%A2%E2%80%A2/g;

/** Redacts secret query/hash/matrix parameters, embedded basic-auth credentials, and token strings in absolute OR relative URLs. */
export function redactSensitiveUrl(rawUrl: string): string {
  if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl;
  let candidate = rawUrl;
  // `new URL()` percent-encodes a mask that is already in the input. Taint masking must still run first:
  // normalizing a raw secret can produce an encoding that taint matching does not know.
  // The host is never decoded: a page-authored punycode label could then display a spoofed domain.
  const hasTaintMask = rawUrl.includes(TAINT_MASK);
  const isAbsolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawUrl);
  try {
    const parsed = isAbsolute ? new URL(rawUrl) : new URL(rawUrl, 'http://cyclade.invalid');
    const cleanPath = redactSensitivePath(parsed.pathname);
    const rawSearch = parsed.search.startsWith('?') ? parsed.search.slice(1) : '';
    const cleanSearch = rawSearch ? `?${scrubDelimitedKvSegment(rawSearch)}` : '';
    const rawHash = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : '';
    let cleanHash = '';
    if (rawHash) {
      // Preserve optional leading `!` / `/` prefix in SPA hashes like `#!access_token=abc` or `#/cb?token=abc`
      const qIdx = rawHash.indexOf('?');
      if (qIdx >= 0) {
        const hashPath = redactSensitivePath(rawHash.slice(0, qIdx));
        const hashQuery = scrubDelimitedKvSegment(rawHash.slice(qIdx + 1));
        cleanHash = `#${hashPath}?${hashQuery}`;
      } else {
        cleanHash = `#${rawHash.includes('=') ? scrubDelimitedKvSegment(rawHash) : redactSensitivePath(rawHash)}`;
      }
    }
    if (isAbsolute) {
      let auth = '';
      if (parsed.username || parsed.password) {
        const u = parsed.username ? '[REDACTED]' : '';
        const p = parsed.password ? '[REDACTED]' : '';
        auth = p ? `${u}:${p}@` : `${u}@`;
      }
      candidate = `${parsed.protocol}//${auth}${parsed.host}${cleanPath}${cleanSearch}${cleanHash}`;
    } else {
      const hadLeadingSlash = rawUrl.startsWith('/');
      const relPath = hadLeadingSlash ? cleanPath : cleanPath.replace(/^\//, '');
      candidate = `${relPath}${cleanSearch}${cleanHash}`;
    }
  } catch {
    /* malformed string: fall through to string redactor */
  }
  const redacted = redactPairs(candidate);
  return hasTaintMask ? redacted.replace(ENCODED_TAINT_MASK_RE, TAINT_MASK) : redacted;
}

/** Recursively redacts secret keys (plus high-entropy `key` strings) and embedded secret strings in JSON payloads. */
export function redactSensitiveJson(value: unknown, seen = new WeakSet<object>(), depth = 0, under?: string): unknown {
  if (typeof value === 'string') {
    // JSON inside a string: its quotes are escaped, so read it as JSON.
    if (/^\s*[{[]/.test(value) && value.length <= 1_000_000 && depth <= 32) {
      try {
        // JSON.parse rounds numbers of 16 digits and more: carry them as text.
        const exact = value.replace(/"(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]{15,}/g, (m) => (m[0] === '"' ? m : `"\uE000${m}"`));
        const parsed: unknown = JSON.parse(exact);
        const clean = JSON.stringify(redactSensitiveJson(parsed, seen, depth + 1)).replace(/"\uE000([\d.eE+-]+)"/g, '$1');
        // Nothing to hide: keep the text as it is, with its long numbers and its spaces.
        return clean === JSON.stringify(parsed).replace(/"\uE000([\d.eE+-]+)"/g, '$1') ? value : clean;
      } catch {
        /* not JSON */
      }
    }
    if (!/^https?:\/\/\S+$/.test(value)) return redactSensitiveString(value);
    // An address with nothing to hide stays as written: `/${size}/x.jpg` is a template, not `/$%7Bsize%7D/x.jpg`.
    const shown = redactSensitiveUrl(value);
    return shown.includes('[REDACTED') ? shown : value;
  }
  if (!value || typeof value !== 'object') return value;
  if (depth > 32) return '[TRUNCATED_DEPTH]';
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveJson(item, seen, depth + 1));
  }
  const out: Record<string, unknown> = {};
  const record = value as Record<string, unknown>;
  // `{ "name": "password", "value": "..." }`
  const label = typeof record.name === 'string' ? record.name : typeof record.key === 'string' ? record.key : '';
  const labelled = (name: string, v: unknown): boolean =>
    isSecretField(name, v) && (looksRandom(v) || !/^(?:design_?)?tokens?$/i.test(name));
  // `{ "password": { "value": "..." } }`
  const parent = under ?? '';
  for (const [k, v] of Object.entries(record)) {
    if (isSecretField(k, v) || (k === 'value' && ((label && labelled(label, v)) || (parent && labelled(parent, v)))) || (k === 'id' && /session$/i.test(parent) && looksRandom(v))) out[k] = '[REDACTED]';
    else if (Array.isArray(v)) {
      // `errors: { password: ["is too short"] }` and `tokens: ["The", "cat"]` are not secrets.
      const secretItem = (item: unknown): boolean =>
        typeof item === 'string' && !/\s/.test(item) && (isSecretField(k, item) || isSecretField(k.replace(/s$/i, ''), item)) &&
        (looksRandom(item) || !/token|auth|session/i.test(k));
      out[k] = v.map((item) => (secretItem(item) ? '[REDACTED]' : redactSensitiveJson(item, seen, depth + 1)));
    } else out[k] = redactSensitiveJson(v, seen, depth + 1, k);
  }
  return out;
}

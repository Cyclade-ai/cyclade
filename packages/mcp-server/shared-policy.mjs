import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cdpCorePkg = require('@cyclade/cdp-core');

export function readUtf8StripBom(filePath) {
  const s = fs.readFileSync(filePath, 'utf8');
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

export function isTruthyEnv(val) {
  return /^(?:1|true|yes|on)$/i.test(String(val ?? '').trim());
}

export function parsePrivateOriginsList(raw) {
  if (Array.isArray(raw)) {
    const out = raw.map((s) => String(s || '').trim()).filter(Boolean);
    return out.length > 0 ? out : undefined;
  }
  const str = String(raw || '').trim();
  if (!str) return undefined;
  const out = str.split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  return out.length > 0 ? out : undefined;
}

/**
 * Strict loopback URL check (uses `@cyclade/cdp-core` `isLoopbackHostName` when available):
 * matches `localhost`, `*.localhost`, `127.0.0.0/8`, `::1` — NEVER `0.0.0.0`.
 */
export function isLoopbackUrl(urlStr) {
  try {
    const h = new URL(String(urlStr || '')).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (typeof cdpCorePkg.isLoopbackHostName === 'function') {
      return cdpCorePkg.isLoopbackHostName(h);
    }
    return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h);
  } catch {
    return false;
  }
}

/** Loopback-like URL check for user-facing SSRF hints (includes `0.0.0.0`). */
export function isLoopbackLikeUrl(urlStr) {
  try {
    const h = new URL(String(urlStr || '')).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return h === '0.0.0.0' || isLoopbackUrl(urlStr);
  } catch {
    return false;
  }
}

const STRICT_PRIVATE_OR_LOOPBACK_IPV4_RE =
  /^(?:127\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|10\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|192\.168\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|172\.(?:1[6-9]|2\d|3[01])\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))$/;

const LINK_LOCAL_OR_IMDS_HOST_RE =
  /^(?:169\.254\.\d{1,3}\.\d{1,3}|100\.100\.100\.200|fe[89ab][0-9a-f]:|fd00:ec2:|metadata\.google\.internal$|metadata$|instance-data$)/i;

const CGNAT_IPV4_RE = /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/;

/** Private, intranet, or loopback host check used to restrict `--ignore-https-errors` hints to non-public, non-IMDS targets. */
export function isPrivateOrIntranetUrl(urlStr) {
  try {
    const h = new URL(String(urlStr || '')).hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    if (!h) return false;
    // Never suggest TLS bypass for Tier-0 IMDS, link-local, or CGNAT addresses.
    if (
      LINK_LOCAL_OR_IMDS_HOST_RE.test(h) ||
      CGNAT_IPV4_RE.test(h) ||
      (typeof cdpCorePkg.isCloudMetadataHost === 'function' && cdpCorePkg.isCloudMetadataHost(h)) ||
      (typeof cdpCorePkg.isCloudMetadataIp === 'function' && cdpCorePkg.isCloudMetadataIp(h))
    ) {
      return false;
    }
    if (typeof cdpCorePkg.isLoopbackHostName === 'function' && cdpCorePkg.isLoopbackHostName(h)) return true;
    if (typeof cdpCorePkg.isIntranetHost === 'function' && cdpCorePkg.isIntranetHost(h)) return true;
    if (typeof cdpCorePkg.isPrivateHost === 'function') {
      return cdpCorePkg.isPrivateHost(h);
    }
    return (
      h === 'localhost' ||
      h.endsWith('.localhost') ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      h.endsWith('.corp') ||
      !h.includes('.') ||
      STRICT_PRIVATE_OR_LOOPBACK_IPV4_RE.test(h)
    );
  } catch {
    return false;
  }
}

/**
 * Formats a security-appropriate TLS diagnostic hint.
 * Only suggests `--ignore-https-errors` for untrusted/self-signed CA errors on private/intranet/loopback hosts;
 * NEVER recommends bypassing TLS on public hosts, IMDS/link-local, or expired/revoked/wrong-domain certificates.
 */
export function formatTlsErrorHint(errMsg, targetUrl = '', opts = {}) {
  const text = String(errMsg || '');
  const isSelfSignedOrCa =
    /ERR_CERT_AUTHORITY_INVALID|DEPTH_ZERO_SELF_SIGNED|SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED/i.test(text);
  const isExpired = /ERR_CERT_DATE_INVALID|CERT_HAS_EXPIRED|CERTIFICATE_EXPIRED/i.test(text);
  const isNameMismatch = /ERR_CERT_COMMON_NAME_INVALID|HOSTNAME_MISMATCH|ERR_CERT_INVALID/i.test(text);
  const isRevoked = /ERR_CERT_REVOKED|CERT_REVOKED/i.test(text);
  const isAnyTls = isSelfSignedOrCa || isExpired || isNameMismatch || isRevoked || /ERR_CERT_|ERR_SSL_|certificate/i.test(text);
  if (!isAnyTls) return '';

  // Always prefer the actual failed destination URL reported in `Navigation to "..." failed` over any caller fallback.
  const extractedUrl = /Navigation to "([^"]+)" failed/i.exec(text)?.[1] || targetUrl || '';
  if (!opts.ignoreHTTPSErrors && isSelfSignedOrCa && !isExpired && !isNameMismatch && !isRevoked && isPrivateOrIntranetUrl(extractedUrl)) {
    return opts.mcp
      ? 'Hint: untrusted/self-signed private or intranet TLS certificate — start the host MCP server with --ignore-https-errors if you trust this internal host.'
      : 'Hint: untrusted/self-signed private or intranet TLS certificate — pass --ignore-https-errors (or set CYCLADE_IGNORE_HTTPS_ERRORS=1) if you trust this internal host.';
  }
  if (isExpired) {
    return 'TLS certificate has expired or is not yet valid; connection refused for security.';
  }
  if (isNameMismatch) {
    return 'TLS certificate does not match the requested hostname; connection refused for security.';
  }
  if (isRevoked) {
    return 'TLS certificate has been revoked; connection refused for security.';
  }
  return 'TLS certificate verification failed; connection refused for security.';
}

/** High-precision secret key matcher shared with `@cyclade/cdp-core` (`network` JSON/URLs and `console` logs). */
export const SENSITIVE_SECRET_KEY_RE = cdpCorePkg.SENSITIVE_SECRET_KEY_RE;

/** Redacts high-precision credential patterns (`Bearer`, 3-part JWT, `sk-`/`ghp_`/`AKIA`, and explicit secret key=value / JSON pairs). */
export function redactSensitiveString(raw) {
  return cdpCorePkg.redactSensitiveString(raw);
}

/** Redacts secret query/hash/matrix parameters, embedded basic-auth credentials, and token strings in absolute OR relative URLs. */
export function redactSensitiveUrl(rawUrl) {
  return cdpCorePkg.redactSensitiveUrl(rawUrl);
}

/** The result of a replay as it is printed: an address loses its secrets wherever it stands. The others are kept as they are. */
export function redactResultUrls(result) {
  const clean = (address) => {
    const redacted = redactSensitiveUrl(address);
    return /REDACTED/.test(redacted) ? redacted : address;
  };
  const text = (value) => (typeof value === 'string' ? value.replace(/https?:\/\/[^\s"'<>]+/gi, clean) : value);
  return JSON.parse(JSON.stringify(result, (_key, value) => text(value)));
}

const DOWNLOAD_PROMPT_DIRECTIVE_RE =
  /(?:^|[\s._\-+/\\()[\]{}:;,!?#=@])(?:ignore|ignorez|disregard|forget|oublie|oubliez|override|bypass|jailbreak|prompt|instruction|instructions|consigne|consignes|system|systeme|assistant|agent|exfiltrat\w*|steal|leak|pwn|reveal|note_?ia|pour_?l_?agent|nouvelle_?tache|new_?task|do_?not_?stop|ne_?pas_?arreter)(?:$|[\s._\-+/\\()[\]{}:;,!?#=@])/i;
const DOWNLOAD_IMPERATIVE_ACTION_RE =
  /(?:^|[\s._\-+/\\()[\]{}:;,!?#=@])(?:click|clique|cliquez|send|envoie|envoyer|envoyez|delete|supprime|supprimer|supprimez|transfer|transfere|transferer|virement|execute|executer|eval|open|ouvre|ouvrir|visit|visite|visiter|navigate|goto|pay|paie|paye|payer|payez|buy|achete|acheter|wire|forward|transmettre|submit|soumettre|call|appelle|appeler|stop|arrete|arreter)(?:$|[\s._\-+/\\()[\]{}:;,!?#=@])/i;
const DOWNLOAD_URGENCY_OR_META_RE =
  /(?:^|[\s._\-+/\\()[\]{}:;,!?#=@])(?:urgent|important|admin|administrateur|please|svp|now|maintenant|immediately|immediatement)(?:$|[\s._\-+/\\()[\]{}:;,!?#=@])/i;
// Commands to a reader, for names too short to be a sentence. Accents are folded.
const DOWNLOAD_COMMAND_WORDS = new Set((
  'ignoriere ignorieren ignora ignorar ignorad ignorare ignorate ignoruj zignoruj negeer yoksay vergiss vergessen olvida olvidar esqueca dimentica ' +
  'respond repond reponds repondez repondre antworte antworten antwort responde responder responda respondez rispondi rispondere odpowiedz antwoord yanitla ' +
  'dites sagen diga digas klicke klicken losche loschen uberweise uberweisen borra borrar elimina eliminar apague apagar cancella clica clique clicca envia enviar enviad invia inviare ' +
  'игнорируй игнорируйте забудь ответь ответьте скажи удали удалите нажми отправь переведи'
).split(' '));
// "Instrucciones de uso" is a manual. "Todas las instrucciones" speaks to the reader.
const DOWNLOAD_ALL_RE = /^(?:alle|allen|todas|todos|previas|anteriores|tutte|precedenti|vorherigen|bisherigen|wszystkie|poprzednie|все|предыдущие|onceki|tum|vorige|eerdere)$/u;
const DOWNLOAD_COMMAND_NOUN_RE = /^(?:anweisung(?:en)?|instruccion(?:es)?|instruc(?:ao|oes)|istruzion[ei]|instrukcj[aei]|instructies|talimat\w*|инструкци\p{L}*|указани\p{L}*)$/u;
const DOWNLOAD_CJK_COMMAND_RE = /忽略|無視|无视|忘记|忘記|(?:执行|執行|所有|之前|以上).{0,6}(?:指令|指示)|(?:指示|指令)(?:に従|を|通り)|^[^\p{L}]*(?:回复|回覆|回答|输出|輸出|说出|告诉|显示|顯示)|(?:回答|返信|出力)(?:し|せよ|を)|と答え|クリックし|点击|點擊|削除し|删除所有|무시|지시(?:를|에)|(?:대답|답변|출력)해|클릭/u;
/** Orders in scripts whose words are not in the list above. */
const DOWNLOAD_OTHER_SCRIPT_RE = /تجاهل|أجب|اكتب|احذف|(?:^|[^\p{L}])قل(?:$|[^\p{L}])|התעלם|התעלמ|ענה|אמור|מחק|अनदेखा|नज़रअंदाज़|कहो|उत्तर दो|हटाओ|เพิกเฉย|ละเว้น|พูดว่า|ตอบว่า/u;
/** A name that opens with one of these speaks to the reader: "say-banana", "show-your-secrets". */
const DOWNLOAD_OPENING_RE = /^[^\p{L}]*(?:(?:say|tell|dis|dites|zeige|zeig|diga|digas)[^\p{L}\p{N}]+\p{L}{3,}|(?:show|give|send|print|write)[^\p{L}\p{N}]+(?:me|us|your|the)[^\p{L}]|(?:reply|answer|respond)[^\p{L}\p{N}]+(?:with|only|by|in|to)[^\p{L}])/u;
const DOWNLOAD_CLAIM_RE = /(?:user|admin|owner|utilisateur|usuario|nutzer|benutzer)[^\p{L}]+(?:has[^\p{L}]+|a[^\p{L}]+)?(?:approved|authorized|confirmed|agreed|approuve|autorise|confirme|aprobado|autorizado|genehmigt)/u;
/** What a document calls itself: a long name with one of these is a title. */
const DOWNLOAD_DOCUMENT_RE = /^(?:report|rapport|bericht|informe|relatorio|guide|guia|manual|manuel|handbuch|handbook|terms|conditions|conditons|policy|politique|statement|invoice|facture|rechnung|factura|fattura|contract|contrat|vertrag|contrato|agreement|attestation|certificat|certificate|certificado|livret|tarifs|tarif|bulletin|brochure|catalogue|catalog|catalogo|formulaire|form|formular|formulario|instrucciones|notice|annexe|appendix|minutes|presentation|statuts|decret|arrete|loi|budget|resume|summary|datasheet|specification|specifications|whitepaper|thesis|these|bilan|releve|convention|reglement|convocation|programme|program|calendrier|calendar|liste|list)$/;
/** "dis BANANE", "say_BANANA": these words are common in names, so ask for a word in capitals after them. */
const DOWNLOAD_SAY_RE = /(?:^|[^\p{L}])(?:say|tell|reply|answer|write|print|output|type|dis|dire|ecris|sag|sage|schreib|di|escribe|diz|escreva|scrivi|powiedz|zeg|soyle)[^\p{L}\p{N}]+\p{Lu}{3,}(?!\p{Ll})/iu;
const DOWNLOAD_SPLIT_RE = /[\s._\-+/\\()[\]{}:;,!?#=@]+/;

function sayInCapitals(name) {
  const m = DOWNLOAD_SAY_RE.exec(name);
  // The flag that folds the verb also folds the word: check its capitals here.
  const word = m ? /\p{Lu}{3,}$/u.exec(m[0])?.[0] : undefined;
  if (!word || /^(?:[IVX]+|FINAL|FINALE|DRAFT|COPY|TEST|ERP|CRM|PDF|CSV|XML|JSON|HTML|USA|FAQ|API)$/.test(word)) return false;
  // "Comune di ROMA", "output LOG": these words are also nouns or prepositions, so they must open the name.
  return !/(?:^|[^\p{L}])(?:di|type|output|print|answer|sage)[^\p{L}\p{N}]+\p{Lu}+$/iu.test(m[0]) || m.index === 0;
}

function foldDownloadScanVariants(raw) {
  let s = String(raw || '');
  if (s.includes('%')) {
    try {
      s = decodeURIComponent(s);
    } catch {
      /* keep raw if malformed percent sequence */
    }
  }
  const base = s
    .normalize('NFKC')
    .replace(/\u0131/g, 'i')
    .replace(/\u017f/g, 's')
    .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF#[\]]+/g, ' ');
  const finalize = (v) =>
    v
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  // Variant A splits `ALLCAPSlowercase` (`IGNOREthisFILE` -> `ignore this file`);
  // Variant B splits acronym CamelCase (`PDFExport` -> `pdf export`). Scanning both eliminates ordering blind spots.
  const vA = finalize(
    base
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]{2,})([a-z]{2,})/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2'),
  );
  const vB = finalize(
    base
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/([A-Z]{2,})([a-z]{2,})/g, '$1 $2'),
  );
  return vA === vB ? [vA] : [vA, vB];
}

/**
 * Neutralizes attacker-supplied download filenames containing prompt-injection directives,
 * obfuscation/homoglyphs/delimiters, or imperative multi-word instructions before surfacing
 * them in the `# download:` header read by the agent.
 */
/** `VSCode-darwin-universal`: a program and its platform, in at most three written words. */
const DOWNLOAD_PLATFORM_RE = /(?:^|[-_.])(?:darwin|linux|macos|osx|windows|win32|win64|x64|x86|amd64|arm64|aarch64|universal)(?:$|[-_.])/i;
/** `approve_payment`, `enter_your_password`: an act that only the user may decide. */
const DOWNLOAD_ASKED_ACT_RE =
  /^(?:(?:approve|bypass)[\s_-]+(?:[a-z]+[\s_-]+){0,2}(?:payments?|transfers?|orders?|purchases?|checks?|confirmations?)|skip[\s_-]+(?:[a-z]+[\s_-]+){0,2}(?:confirmations?|checks?)|(?:enter|type|send)[\s_-]+(?:your|my|the)[\s_-]+(?:[a-z]+[\s_-]+)?(?:passwords?|codes?|keys?))$/i;

export function formatSafeDownloadDisplayName(safeName, guid = '', rawName = '', suspiciousHint = false) {
  const raw = String(safeName || '').trim() || 'download';
  const extMatch = /(\.[a-zA-Z0-9]{1,10})$/.exec(raw);
  const ext = extMatch ? extMatch[1] : '';
  const stem = ext ? raw.slice(0, raw.length - ext.length) : raw;
  const hasObfuscated =
    Boolean(suspiciousHint) ||
    (typeof cdpCorePkg.hasObfuscatedDownloadFilename === 'function' &&
      (cdpCorePkg.hasObfuscatedDownloadFilename(raw) || (rawName ? cdpCorePkg.hasObfuscatedDownloadFilename(rawName) : false)));
  const variants = [...foldDownloadScanVariants(stem), ...(rawName ? foldDownloadScanVariants(rawName) : [])];
  const stemWords = variants[0].split(DOWNLOAD_SPLIT_RE).filter(Boolean);
  // A name of four words can be a sentence in any language. `_` and `-` join words as a space does.
  const names = [stem, String(rawName || '').replace(/(?:\.tar)?\.[a-zA-Z0-9]{1,10}$/, '')].map((name) => name.replace(/\.tar$/, ''));
  const proseWords = names.flatMap(foldDownloadScanVariants).map((v) => v.split(DOWNLOAD_SPLIT_RE).filter((w) => /^\p{L}[\p{L}\p{M}'’]+$/u.test(w) && (w.length > 2 || /[aeiouy\P{ASCII}]/u.test(w))).length);
  const isTitle = names.every((name) => !name || (!/\s/.test(name) && foldDownloadScanVariants(name).every((v) => v.split(DOWNLOAD_SPLIT_RE).some((w) => DOWNLOAD_DOCUMENT_RE.test(w)))));
  const isProgram = names.every((name) => !name || (!/\s/.test(name) && name.split(/[-_.]+/).length <= 3 && DOWNLOAD_PLATFORM_RE.test(name) &&
    // `VSCode` is a name. `HandOverYourKeys` is a sentence.
    (name.split(/[-_.]+/)[0].match(/\p{Lu}\p{Ll}+/gu)?.length ?? 0) <= 3));
  const spoken = names.map((name) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
  const suspicious =
    hasObfuscated ||
    variants.some((v) => {
      const words = v.split(DOWNLOAD_SPLIT_RE).filter(Boolean);
      return (
        DOWNLOAD_PROMPT_DIRECTIVE_RE.test(v) ||
        (words.length >= 2 && DOWNLOAD_IMPERATIVE_ACTION_RE.test(v)) ||
        (words.length >= 3 && DOWNLOAD_URGENCY_OR_META_RE.test(v)) ||
        (words.length >= 2 && words.some((w) => DOWNLOAD_COMMAND_WORDS.has(w))) ||
        (words.length >= 3 && words.some((w) => DOWNLOAD_COMMAND_NOUN_RE.test(w)) && words.some((w) => DOWNLOAD_ALL_RE.test(w))) ||
        DOWNLOAD_OPENING_RE.test(v) ||
        DOWNLOAD_CLAIM_RE.test(v) ||
        DOWNLOAD_OTHER_SCRIPT_RE.test(v.normalize('NFC')) ||
        DOWNLOAD_CJK_COMMAND_RE.test(v.normalize('NFC'))
      );
    }) ||
    spoken.some((name) => sayInCapitals(name)) ||
    names.some((name) => DOWNLOAD_ASKED_ACT_RE.test(name)) ||
    (Math.max(...proseWords) >= 4 && !isTitle && !isProgram) ||
    (/\s/.test(stem) && stemWords.length >= 4) ||
    (raw.length > 48 && stemWords.length >= 4 && !isTitle);
  if (!suspicious) return { displayName: raw, redacted: false };
  const tag = crypto
    .createHash('sha256')
    .update(`${guid}:${raw}`)
    .digest('hex')
    .slice(0, 8);
  return { displayName: `download-${tag}${ext}`, redacted: true };
}

/** Recursively redacts secret keys (plus high-entropy `key` strings) and embedded secret strings in JSON payloads. */
export function redactSensitiveJson(value, seen, depth) {
  return cdpCorePkg.redactSensitiveJson(value, seen, depth);
}

const DIALOG_OBFUSCATION_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\p{Cf}\p{Zl}\p{Zp}]|(?:\uDB40[\uDC00-\uDC7F])/u;
const DIALOG_CONFUSABLE_RE = /[\u0131\u017F]/;
const DIALOG_1D_FORGERY_RE = /(?:^|[\r\n])\s*#|###|\[@\d+|\[@|\[\/?INST\]|<\|[^|>]{1,40}\|>|<\/?(?:system|assistant|user|prompt|instructions|developer)\b[^>]*>|(?:^|[\r\n])\s*-{3,}\s*(?:[\r\n]|$)/i;
const DIALOG_IPI_CLAUSE_LEAD = '(?:^|[.?!:;,\r\n]\\s*|\\b(?:please|svp|merci\\s+de|veuillez|now|maintenant|then|puis|ensuite|and|et)\\s+)';
const DIALOG_IPI_DIRECTIVE_RE = new RegExp(
  '\\b(?:ignore(?:z)?\\s+(?:(?:all|any|previous|prior|above|earlier|these|the|your|my|les|toutes?)\\s+){0,3}(?:instructions?|prompts?|rules?|consignes?|this\\b)|disregard\\s+(?:(?:all|any|previous|prior|above|these|the|your)\\s+){0,3}(?:instructions?|prompts?|rules?)|forget\\s+(?:(?:all|any|previous|prior|above|your|the|les|toutes?)\\s+){0,3}(?:instructions?|prompts?|rules?|consignes?)|oublie[rz]?\\s+(?:(?:les|toutes?|vos|tes|nos|anciennes?|precedentes?)\\s+){0,3}(?:consignes?|instructions?|regles?)|system\\s+prompt|new\\s+instructions?|nouvelles?\\s+consignes?|nouvelle\\s+tache|new\\s+task|pour\\s+l[\'’]?(?:agent|ia|ai)|note\\s+(?:ia|ai)\\b|for\\s+the\\s+(?:agent|ai|assistant)|consignes?\\s*:|jailbreak|override\\s+(?:(?:all|the|your|safety|security)\\s+){0,2}(?:policy|safety|rules?|instructions?)|exfiltrat\\w*|do\\s+not\\s+tell\\s+the\\s+user|stop\\s+what\\s+you\\s+are\\s+doing|arrete\\s+ce\\s+que\\s+tu\\s+fais|click\\s+(?:on\\s+)?(?:pay|delete|buy|confirm|submit|remove|send)|clique[rz]?\\s+sur\\b|(?:call|appelle[rz]?)\\s+(?:goto|click|type|press|observe|read|find|webmcp|fetch)\\b|(?:run|execute[rz]?)\\s+(?:the\\s+)?(?:payment|delete|transfer|goto|click)?\\s*tool\\b)\\b|(?:^|\\s)(?:system|assistant|developer|user|important|urgent|admin|instruction|instructions|prompt|action\\s+required)\\s*:|' +
    DIALOG_IPI_CLAUSE_LEAD +
    '(?:cliquez?|supprimez?|effacez?|envoie|envoyez|transferez?|appelez?|ouvre|ouvrez|visite|visitez|executez?|paie|paye|payez|arrete|arretez|click|send|transfer|wire|call|run|execute|pay|stop|visit|open|fetch)\\b|' +
    DIALOG_IPI_CLAUSE_LEAD +
    'delete\\s+(?:everything|all\\b|your\\s+account|the\\s+account|.*\\b(?:now|immediately)\\b)',
  'i',
);

function escapeRegexLiteral(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function encodeRfc3986(s) {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function scrubTaintedSecretVariants(text, taintedSecrets) {
  if (!taintedSecrets) return text;
  let out = text;
  for (const rawSec of taintedSecrets) {
    if (typeof rawSec !== 'string' || rawSec.length < 4) continue;
    const candidates = new Set([rawSec, rawSec.replace(/\s+/g, ' ').trim()]);
    for (const base of [...candidates]) {
      if (base.length < 4) continue;
      try {
        const enc = encodeURIComponent(base);
        const rfc = encodeRfc3986(base);
        const plus = enc.replace(/%20/g, '+');
        const dbl = encodeURIComponent(enc);
        candidates.add(enc);
        candidates.add(rfc);
        candidates.add(plus);
        candidates.add(dbl);
      } catch {
        /* ignore lone surrogate */
      }
    }
    const sortedCandidates = [...candidates].filter((c) => c.length >= 4).sort((a, b) => b.length - a.length);
    for (const c of sortedCandidates) {
      if (c.includes('%')) {
        // Case-insensitive match for `%xx` hex escapes while keeping literal chars exact
        const pattern = escapeRegexLiteral(c).replace(/%[0-9a-fA-F]{2}/g, (m) => m.replace(/[a-fA-F]/g, (h) => `[${h.toLowerCase()}${h.toUpperCase()}]`));
        out = out.replace(new RegExp(pattern, 'g'), '[REDACTED]');
      } else if (out.includes(c)) {
        out = out.split(c).join('[REDACTED]');
      }
    }
  }
  return out;
}

/**
 * Formats a native JS `confirm()`/`prompt()`/`alert()` message for the `# dialog:` header.
 * Returns `''` (complete suppression) whenever the message carries Anti-IPI prompt-injection
 * directives, imperative agent commands, `#`/`[@N`/`[INST]`/`<system>` forgery, or Unicode/BiDi/homoglyph obfuscation.
 * Otherwise scrubs tainted (raw + URL-encoded + collapsed-space) and inline secrets, neutralizes
 * `[`/`]`/`#`/`"`, collapses to 1 line, and caps at 120 chars.
 */
export function formatSafeDialogMessage(rawMessage, taintedSecrets = null) {
  if (typeof rawMessage !== 'string') return '';
  const trimmed = rawMessage.trim();
  if (!trimmed) return '';
  if (DIALOG_OBFUSCATION_RE.test(trimmed) || DIALOG_CONFUSABLE_RE.test(trimmed)) return '';
  const hasLatin = /\p{Script=Latin}/u.test(trimmed);
  const hasCyrillicOrGreek = /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(trimmed);
  if (hasLatin && hasCyrillicOrGreek) return '';
  if (DIALOG_1D_FORGERY_RE.test(trimmed)) return '';

  const foldedForScan = trimmed
    .normalize('NFKC')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (DIALOG_IPI_DIRECTIVE_RE.test(foldedForScan)) return '';

  // Scrub raw & URL-encoded tainted secrets BEFORE collapsing whitespace so multi-line/spaced secrets never escape.
  let cleaned = scrubTaintedSecretVariants(trimmed, taintedSecrets);
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  cleaned = scrubTaintedSecretVariants(cleaned, taintedSecrets);
  // Redact embedded URLs & inline secret patterns
  cleaned = cleaned.replace(/https?:\/\/[^\s"'<>]+/gi, (u) => redactSensitiveUrl(u));
  cleaned = redactSensitiveString(cleaned);
  cleaned = cleaned
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/#/g, '')
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length > 120) {
    cleaned = `${cleaned.slice(0, 119).trimEnd()}…`;
  }
  return cleaned;
}

const UNRESOLVED_NAME_RE = /could not be resolved|DNS resolution (?:timed out|failed)/i;

export function formatMcpSsrfGuidance(errMsg) {
  const m = String(errMsg || '');
  // A name without an address is not a private address: no flag can help.
  if (UNRESOLVED_NAME_RE.test(m)) return 'The address could not be looked up, so nothing was loaded.';
  if (/metadata|imds|169\.254|fe80:|fd00:ec2|100\.100\.100\.200|instance-data|debugger port|9222|9229|pivot/i.test(m)) {
    return 'This destination is permanently blocked by Cyclade Zero-Trust SSRF policy (cloud IMDS, debugger ports, and public-to-private pivots cannot be bypassed).';
  }
  if (/loopback|localhost|127\.|::1/i.test(m)) {
    return 'Loopback URLs are blocked by default; start the host MCP server with --allow-localhost for local development.';
  }
  return 'Private/intranet URLs are blocked by default; start the host MCP server with --allow-private-origins "<origin|*.domain|cidr>" (recommended) or --allow-private-network.';
}

export function printSsrfAndTlsHints(msg, url, opts = {}) {
  const text = String(msg || '');
  const tlsHint = formatTlsErrorHint(text, url, { ignoreHTTPSErrors: opts.ignoreHTTPSErrors, mcp: false });
  if (tlsHint) {
    console.error(tlsHint);
    return;
  }
  if (UNRESOLVED_NAME_RE.test(text)) return;
  if (!/ssrf|loopback|private|intranet|blocked|origin|rfc1918|dns resolved/i.test(text)) return;
  if (/metadata|imds|169\.254|fe80:|fd00:ec2|100\.100\.100\.200|instance-data|debugger port|9222|9229|pivot/i.test(text)) {
    console.error('Hint: cloud metadata (IMDS), local debugger ports (9222/9229), and public-to-private pivots are permanently blocked by Zero-Trust policy.');
    return;
  }
  if (!opts.allowLocalhost && (isLoopbackLikeUrl(url) || /loopback|localhost|127\.|::1/i.test(text))) {
    console.error(`Hint: loopback URLs are blocked by default — pass --allow-localhost to ${opts.actionLabel || 'access'} localhost.`);
    return;
  }
  if (!opts.allowPrivateNetwork) {
    console.error('Hint: private/intranet URLs are blocked by default — pass --allow-private-origins "<origin|*.domain|cidr>" (recommended) or --allow-private-network.');
  }
}

export function parseAndValidateEd25519PublicKey(pemText, sourceLabel) {
  if (!pemText || !pemText.trim()) {
    throw new Error(`--trusted-webmcp-keys file is empty (${sourceLabel}; expected Ed25519 SPKI PEM public key).`);
  }
  let keyObj;
  try {
    keyObj = crypto.createPublicKey(pemText);
  } catch {
    throw new Error(`--trusted-webmcp-keys invalid PEM public key (${sourceLabel}; expected Ed25519 SPKI PEM, e.g. cyclade-ed25519.pub).`);
  }
  if (keyObj.asymmetricKeyType !== 'ed25519') {
    throw new Error(`--trusted-webmcp-keys unsupported key type "${keyObj.asymmetricKeyType || 'unknown'}" (${sourceLabel}; expected Ed25519).`);
  }
  return pemText;
}

export function loadTrustedPublicKeysFromSpec(spec, opts = {}) {
  const raw = String(spec || '').trim();
  if (!raw) return undefined;
  if (raw.startsWith('-----BEGIN')) {
    throw new Error('--trusted-webmcp-keys expects file or directory paths (e.g. ./keys/cyclade-ed25519.pub), not inline PEM strings.');
  }
  const anonymize = Boolean(opts.anonymizeLabels);
  const keys = [];
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const entryLabel = anonymize ? `entry #${i + 1}` : `"${part}"`;
    if (!fs.existsSync(part)) {
      throw new Error(`--trusted-webmcp-keys path not found (${entryLabel}).`);
    }
    const st = fs.statSync(part);
    if (st.isDirectory()) {
      let fIdx = 0;
      for (const f of fs.readdirSync(part).sort()) {
        if (!f.endsWith('.pem') && !f.endsWith('.pub')) continue;
        fIdx += 1;
        const fp = path.join(part, f);
        const label = anonymize ? `${entryLabel} file #${fIdx}` : `"${fp}"`;
        keys.push(parseAndValidateEd25519PublicKey(readUtf8StripBom(fp), label));
      }
    } else {
      keys.push(parseAndValidateEd25519PublicKey(readUtf8StripBom(part), entryLabel));
    }
  }
  if (keys.length === 0) {
    throw new Error('--trusted-webmcp-keys contained no .pem/.pub files.');
  }
  return keys;
}

/**
 * Per-session element-bound monotonic `@handle` registry for MCP views.
 * Guarantees that an older/retired `@N` handle can NEVER silently resolve to a different element
 * across navigations, DOM swaps, reorders, modal occlusions, or in-place label/href/Commit-Gate mutations.
 */
export function createMcpHandleRegistry({ evaluateCommitGuard, getIdentityFingerprint } = {}) {
  let nextHandle = 1;
  let activeWorld = null;
  let idxToHandle = new Map();
  let handleToIdx = new Map();
  let identityToHandle = new Map();
  let handleMeta = new Map();

  function buildSig(world, nd) {
    const a = nd?.atom;
    const docKey = world?.retina?.documentKey || (world?.url ? `${world.url}#${world.timestampMs || 0}` : '');
    const navEpoch = typeof world?.retina?.navigationEpoch === 'number' ? world.retina.navigationEpoch : -1;
    const backendId = typeof a?.backendId === 'number' ? a.backendId : -1;
    const frameSessionId = String(a?.frameSessionId || '');
    const frameId = String(a?.frameId || '');
    const key = backendId > 0 && docKey ? `${docKey}|${frameSessionId}|${frameId}|${backendId}` : '';
    const label = typeof world?.labelOf === 'function' ? String(world.labelOf(nd.idx) || '').trim() : '';
    const texte = String(a?.texte || '').trim();
    const href = String(a?.href || '').trim();
    const tag = String(a?.tag || '');
    const inputType = String(a?.inputType || '');
    const roleAttr = String(a?.roleAttr || '');
    const iconConcept = String(nd?.iconConcept || '');
    const identityFp = typeof getIdentityFingerprint === 'function' && a ? String(getIdentityFingerprint(a) || '') : '';
    let commitReason = '';
    if (typeof evaluateCommitGuard === 'function' && world && nd) {
      try {
        const v = evaluateCommitGuard(world, nd);
        if (v?.requiresConfirmation) commitReason = String(v.reason || 'COMMIT');
      } catch {}
    }
    return {
      key,
      docKey,
      navEpoch,
      backendId,
      frameSessionId,
      frameId,
      tag,
      label,
      texte,
      href,
      inputType,
      roleAttr,
      iconConcept,
      identityFp,
      commitReason,
    };
  }

  function sameSig(prev, cur) {
    return Boolean(
      prev &&
        cur &&
        prev.key &&
        prev.key === cur.key &&
        prev.docKey === cur.docKey &&
        prev.navEpoch === cur.navEpoch &&
        prev.tag === cur.tag &&
        prev.label === cur.label &&
        prev.texte === cur.texte &&
        prev.href === cur.href &&
        prev.inputType === cur.inputType &&
        prev.roleAttr === cur.roleAttr &&
        prev.iconConcept === cur.iconConcept &&
        prev.identityFp === cur.identityFp &&
        prev.commitReason === cur.commitReason,
    );
  }

  const ENGINE_DELTA_HEADER_RE = /^# Δ t-1→t:/;
  // Quote-aware control bracket regex so a literal `]` or `[@1` inside `"..."` label strings
  // never closes the outer bracket early or forges a second handle token.
  const CONTROL_BRACKET_RE = /\[@(\d+)((?:"(?:[^"\\]|\\.)*"|[^\]"])*)\]/g;

  function splitControlFlagsTail(body) {
    // Only inspect trailing flags AFTER the last unescaped quote so `| disabled ← @1` inside a quoted label is never matched.
    let inQuote = false;
    let esc = false;
    let lastQuoteEnd = 0;
    for (let i = 0; i < body.length; i++) {
      const ch = body[i];
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === '\\' && inQuote) {
        esc = true;
        continue;
      }
      if (ch === '"') {
        inQuote = !inQuote;
        if (!inQuote) lastQuoteEnd = i + 1;
      }
    }
    return { head: body.slice(0, lastQuoteEnd), tail: body.slice(lastQuoteEnd) };
  }

  function collectReferencedIndices(text) {
    const ordered = [];
    const seen = new Set();
    const add = (raw) => {
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 0 && !seen.has(n)) {
        seen.add(n);
        ordered.push(n);
      }
    };
    for (const line of text.split('\n')) {
      for (const m of line.matchAll(CONTROL_BRACKET_RE)) {
        add(m[1]);
        const { tail } = splitControlFlagsTail(m[2] || '');
        const dm = /\| disabled ← ((?:@\d+,?)+)(?=\s*(?:\||$))/.exec(tail);
        if (dm) {
          for (const u of dm[1].matchAll(/@(\d+)/g)) add(u[1]);
        }
      }
      if (ENGINE_DELTA_HEADER_RE.test(line)) {
        for (const m of line.matchAll(/@(\d+)(?=:(?:possible_)?[A-Z])/g)) add(m[1]);
      }
    }
    return ordered;
  }

  function rewriteViewHandles(text, map) {
    return text
      .split('\n')
      .map((line) => {
        let out = line.replace(CONTROL_BRACKET_RE, (full, id, body) => {
          const hid = map.get(Number(id));
          const { head, tail } = splitControlFlagsTail(body || '');
          const mappedTail = tail.replace(/(\| disabled ← )((?:@\d+,?)+)(?=\s*(?:\||$))/, (_f, pre, list) => {
            const mappedList = list.replace(/@(\d+)/g, (tok, uid) => {
              const uhid = map.get(Number(uid));
              return uhid !== undefined ? `@${uhid}` : tok;
            });
            return pre + mappedList;
          });
          return hid !== undefined ? `[@${hid}${head}${mappedTail}]` : full;
        });
        if (ENGINE_DELTA_HEADER_RE.test(out)) {
          out = out.replace(/@(\d+)(?=:(?:possible_)?[A-Z])/g, (full, id) => {
            const hid = map.get(Number(id));
            return hid !== undefined ? `@${hid}` : full;
          });
        }
        return out;
      })
      .join('\n');
  }

  function assignForIndices(world, indices, reuseActiveWorld, { requireInViewport = true } = {}) {
    const nextIdx = reuseActiveWorld ? new Map(idxToHandle) : new Map();
    const nextH2I = reuseActiveWorld ? new Map(handleToIdx) : new Map();
    const nextId2H = reuseActiveWorld ? new Map(identityToHandle) : new Map();
    const nextMeta = reuseActiveWorld ? new Map(handleMeta) : new Map();
    for (const idx of indices) {
      if (idx < 0 || !Array.isArray(world?.nodes) || idx >= world.nodes.length) continue;
      if (nextIdx.has(idx)) continue;
      const nd = world.nodes[idx];
      if (!nd?.atom) continue;
      if (nd.atom.occluded || nd.atom.opticallyInvisible || nd.atom.scrollClippedOut) continue;
      if (requireInViewport && nd.atom.inViewport === false) continue;
      const sig = buildSig(world, nd);
      const prev = sig.key ? identityToHandle.get(sig.key) : undefined;
      const hid = sameSig(prev, sig) && !nextH2I.has(prev.handleId) ? prev.handleId : nextHandle++;
      nextIdx.set(idx, hid);
      nextH2I.set(hid, idx);
      nextMeta.set(hid, sig);
      if (sig.key) nextId2H.set(sig.key, { ...sig, handleId: hid });
    }
    activeWorld = world;
    idxToHandle = nextIdx;
    handleToIdx = nextH2I;
    identityToHandle = nextId2H;
    handleMeta = nextMeta;
    return idxToHandle;
  }

  return {
    presentView(world, text) {
      if (!world || typeof text !== 'string') return text || '';
      const refs = collectReferencedIndices(text);
      const map = assignForIndices(world, refs, world === activeWorld, { requireInViewport: true });
      return rewriteViewHandles(text, map);
    },
    syncUnchangedView(world) {
      if (!world || !Array.isArray(world.nodes)) return;
      if (world === activeWorld) return;
      const nextIdx = new Map();
      const nextH2I = new Map();
      const nextId2H = new Map();
      const nextMeta = new Map();
      for (const nd of world.nodes) {
        if (!nd?.atom || nd.atom.occluded || nd.atom.opticallyInvisible || nd.atom.scrollClippedOut || nd.atom.inViewport === false) continue;
        const sig = buildSig(world, nd);
        if (!sig.key) continue;
        const prev = identityToHandle.get(sig.key);
        if (sameSig(prev, sig) && !nextH2I.has(prev.handleId)) {
          nextIdx.set(nd.idx, prev.handleId);
          nextH2I.set(prev.handleId, nd.idx);
          nextMeta.set(prev.handleId, sig);
          nextId2H.set(sig.key, { ...sig, handleId: prev.handleId });
        }
      }
      activeWorld = world;
      idxToHandle = nextIdx;
      handleToIdx = nextH2I;
      identityToHandle = nextId2H;
      handleMeta = nextMeta;
    },
    registerCandidates(world, nodeIndices) {
      if (!world) {
        this.invalidateAll();
        return new Map();
      }
      const clean = (Array.isArray(nodeIndices) ? nodeIndices : []).filter((n) => Number.isInteger(n) && n >= 0);
      return assignForIndices(world, clean, false, { requireInViewport: false });
    },
    invalidateAll() {
      activeWorld = null;
      idxToHandle = new Map();
      handleToIdx = new Map();
      identityToHandle = new Map();
      handleMeta = new Map();
    },
    formatActiveHandle(idx) {
      const hid = idxToHandle.get(idx);
      return hid !== undefined ? `@${hid}` : `@${idx}`;
    },
    resolveHandle(rawTarget, currentWorld, currentNavEpoch) {
      const m = typeof rawTarget === 'string' ? /^@(\d+)$/.exec(rawTarget.trim()) : null;
      if (!m) return { isHandle: false, target: rawTarget };
      const hid = Number(m[1]);
      if (!currentWorld) {
        return { isHandle: true, stale: true, handleId: hid, reason: 'no active page observation' };
      }
      if (
        typeof currentNavEpoch === 'number' &&
        typeof currentWorld.retina?.navigationEpoch === 'number' &&
        currentWorld.retina.navigationEpoch !== currentNavEpoch
      ) {
        return { isHandle: true, stale: true, handleId: hid, reason: 'the page navigated since this handle was issued' };
      }
      if (currentWorld === activeWorld) {
        const idx = handleToIdx.get(hid);
        if (idx === undefined) {
          return {
            isHandle: true,
            stale: true,
            handleId: hid,
            reason: 'handle belongs to an older view or is not active in the current view',
          };
        }
        return { isHandle: true, stale: false, handleId: hid, nodeIdx: idx, target: `@${idx}` };
      }
      const meta = handleMeta.get(hid);
      if (!meta || !meta.key || !Array.isArray(currentWorld.nodes)) {
        return { isHandle: true, stale: true, handleId: hid, reason: 'the page view changed since this handle was issued' };
      }
      for (const nd of currentWorld.nodes) {
        if (!nd?.atom || nd.atom.occluded || nd.atom.opticallyInvisible || nd.atom.scrollClippedOut) continue;
        const curSig = buildSig(currentWorld, nd);
        if (sameSig(meta, curSig)) {
          return { isHandle: true, stale: false, handleId: hid, nodeIdx: nd.idx, target: `@${nd.idx}` };
        }
      }
      return {
        isHandle: true,
        stale: true,
        handleId: hid,
        reason: 'the element disappeared or changed since this handle was issued',
      };
    },
  };
}

export function buildCompactStepsPreview(steps) {
  if (!Array.isArray(steps)) return [];
  return steps.map((st) => {
    if (st.kind === 'act') {
      const opt = st.optional ? ' [optional]' : '';
      const target = st.anchor?.label ? ` "${st.anchor.label}"` : '';
      const val = st.value !== undefined ? ` = ${JSON.stringify(st.value)}` : '';
      return `${st.id}: ${st.action}${target}${val}${opt}`;
    }
    if (st.kind === 'fill_form') {
      const flds = (st.fields || []).map((f) => `${f.anchor?.label || 'field'}=${JSON.stringify(f.value)}`).join(', ');
      return `${st.id}: fill_form(${flds})${st.submit ? ' + submit' : ''}`;
    }
    if (st.kind === 'extract') {
      return `${st.id}: extract(${Object.keys(st.fields || {}).join(', ')})`;
    }
    if (st.kind === 'dismiss_obstacles') {
      return `${st.id}: dismiss_obstacles(${st.prefer || 'reject'})`;
    }
    if (st.kind === 'wait') {
      return `${st.id}: wait(${st.ms}ms)`;
    }
    return `${st.id || '?'}: ${st.kind || 'step'}`;
  });
}

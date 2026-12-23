import { sanitizePerceptualText } from "../../retina/physics-types";
import type { AntiBotSignal, CycladeNode, PageSignals } from "../world-types";

const ANTIBOT_TITLE_RE =
  /^(?:just a moment\.{0,3}|attention required!?|access denied|access temporarily restricted|client challenge|anubis\b.*|acc[eè]s temporairement restreint|v[eé]rification de s[eé]curit[eé]|security check|ddos-guard|are you a robot\??|pardon our interruption|bot verification|checking your browser|one more step|please wait\.{0,3}|zugriff (?:verweigert|vor[uü]bergehend eingeschr[aä]nkt)|acceso (?:denegado|temporalmente restringido)|accesso (?:negato|temporaneamente limitato)|toegang geweigerd|アクセスが(?:一時的に)?制限|安全验证)$/i;

const ANTIBOT_CHALLENGE_TEXT_RE =
  /(?:\b(?:attention required|verify you are human|checking your browser|enable javascript and cookies to continue|unusual traffic from your computer|pardon our interruption|access temporarily restricted|access denied|why have i been blocked|please complete the security check|datadome|perimeterx|px-captcha|cf-turnstile|press\s*(?:&|and)\s*hold(?:\s+to\s+confirm)?|client challenge|image de v[eé]rification captcha|captcha audio|audio captcha|prot[eé]g[eé] par anubis|anubis\s+(?:by|de)\s+techaro|making sure you['’]re not a bot|don['’]t have permission to view this webpage|blocked by our server['’]s security policies|incident number:\s*[0-9a-f.]+|acc[eè]s temporairement restreint|vous avez [eé]t[eé] bloqu[eé]|confirmez que vous n['’][eê]tes pas un robot|v[eé]rifiez que vous [eê]tes humain|v[eé]rification de s[eé]curit[eé]|activit[eé] inhabituelle|maintenez appuy[eé]|activez javascript et les cookies|zugriff vor[uü]bergehend eingeschr[aä]nkt|best[aä]tigen sie, dass sie ein mensch sind|ungew[oö]hnlicher datenverkehr|sicherheits[uü]berpr[uü]fung|acceso temporalmente restringido|verifica que eres humano|accesso temporaneamente limitato|verifica di essere umano|acesso temporariamente restrito|tijdelijk beperkte toegang)\b|アクセスが一時的に制限|人間であることを確認|访问受限|请完成安全验证|로봇이\s*아닙니다)/i;

const CAPTCHA_WIDGET_RE =
  /\b(?:hcaptcha|recaptcha|cf-turnstile|turnstile|datadome|arkose|geetest|funcaptcha|captcha)\b/i;

const CONSENT_WALL_COOKIE_RE =
  /\b(?:cookies?|traceurs?|trackers?|pistage|confidentialit[eé]|vie priv[eé]e|privacy|gdpr|rgpd)\b/i;

const CONSENT_WALL_PAY_OR_SUB_RE =
  /\b(?:s['’]abonner|abonnez-vous|je m['’]abonne|subscribe|subscription|abonnieren|suscr[ií]bete|abbonati|abonneren)\b/i;

const CONSENT_WALL_ACCEPT_RE =
  /\b(?:accepter|tout accepter|j['’]accepte|accept(?:\s+all)?|agree|akzeptieren|aceptar|accetta|accepteren)\b/i;

const CONSENT_WALL_REJECT_RE =
  /\b(?:refuser|tout refuser|continuer sans accepter|reject(?:\s+all)?|decline(?:\s+all)?|deny(?:\s+all)?|refuse|ablehnen|rechazar|rifiuta|weigeren|recusar)\b/i;

/** Deterministic, purely observational page telemetry (HTTP block, multilingual WAF/anti-bot challenge, consent-or-pay wall). Never mutates `scene12`. */
export function detectPageSignals(
  title: string,
  nodes: readonly CycladeNode[],
  httpStatus?: number | null,
  pdf?: { mainPdf?: boolean; embeddedPdf?: boolean },
): PageSignals | undefined {
  const cleanTitle = sanitizePerceptualText(title || '').clean.replace(/\s+/g, ' ').trim();
  let visibleCount = 0;
  let visibleChars = 0;
  let hasCrossOriginCaptcha = false;
  const visibleTexts: string[] = [];
  const interactiveLabels: string[] = [];

  for (const nd of nodes) {
    const a = nd.atom;
    if (a.occluded || a.opticallyInvisible || !a.inViewport) continue;
    visibleCount++;
    const txt = sanitizePerceptualText(a.texte || '').clean.replace(/\s+/g, ' ').trim();
    if (txt) {
      visibleChars += txt.length;
      if (visibleTexts.length < 40) visibleTexts.push(txt);
      if (nd.interactive && interactiveLabels.length < 24) interactiveLabels.push(txt);
    }
    if (a.frameOrigin === 'cross-origin' && CAPTCHA_WIDGET_RE.test(`${txt} ${a.domName} ${a.placeholder}`)) {
      hasCrossOriginCaptcha = true;
    }
  }

  const snippet = `${cleanTitle}\n${visibleTexts.join(' ').slice(0, 1200)}`;
  const isSparsePage = visibleCount <= 45 || visibleChars <= 1600;
  const validStatus = typeof httpStatus === 'number' && Number.isInteger(httpStatus) && httpStatus > 0 ? httpStatus : undefined;

  let antiBot: AntiBotSignal | undefined;
  const titleMatch = cleanTitle ? ANTIBOT_TITLE_RE.exec(cleanTitle) : null;
  const textMatch = isSparsePage ? ANTIBOT_CHALLENGE_TEXT_RE.exec(snippet) : null;

  if (
    validStatus === 429 ||
    (validStatus === 403 && (isSparsePage || Boolean(titleMatch) || Boolean(textMatch) || hasCrossOriginCaptcha)) ||
    (validStatus === 503 &&
      (Boolean(titleMatch) || Boolean(textMatch) || hasCrossOriginCaptcha || visibleChars <= 260))
  ) {
    const detail = textMatch?.[0] || titleMatch?.[0] || `HTTP ${validStatus}`;
    antiBot = {
      blocked: true,
      kind: 'http_block',
      reason: `HTTP ${validStatus}${detail !== `HTTP ${validStatus}` ? ` (${detail})` : ''}`,
    };
  } else if (titleMatch) {
    antiBot = {
      blocked: true,
      kind: 'challenge_text',
      reason: titleMatch[0],
    };
  } else if (textMatch) {
    antiBot = {
      blocked: true,
      kind: 'challenge_text',
      reason: textMatch[0],
    };
  } else if (hasCrossOriginCaptcha && visibleCount <= 30) {
    antiBot = {
      blocked: true,
      kind: 'captcha_iframe',
      reason: 'cross-origin captcha challenge widget',
    };
  }

  const joinedInteractive = interactiveLabels.join(' | ');
  const consentWall =
    !antiBot &&
    visibleCount <= 40 &&
    CONSENT_WALL_COOKIE_RE.test(snippet) &&
    CONSENT_WALL_PAY_OR_SUB_RE.test(joinedInteractive) &&
    CONSENT_WALL_ACCEPT_RE.test(joinedInteractive) &&
    !CONSENT_WALL_REJECT_RE.test(joinedInteractive);

  const pdfDocument = Boolean(pdf?.mainPdf);
  const embeddedPdf = !pdfDocument && Boolean(pdf?.embeddedPdf);

  if (validStatus === undefined && !antiBot && !consentWall && !pdfDocument && !embeddedPdf) return undefined;
  return {
    ...(validStatus !== undefined ? { httpStatus: validStatus } : {}),
    ...(antiBot ? { antiBot } : {}),
    ...(consentWall ? { consentWall: true } : {}),
    ...(pdfDocument ? { pdfDocument: true } : {}),
    ...(embeddedPdf ? { embeddedPdf: true } : {}),
  };
}

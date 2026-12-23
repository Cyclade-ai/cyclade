import type { NodeRef } from '@cyclade/shared-types';
import type { CdpTransport } from '../transport';

export type CdpSend = (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

/** Sonde réseau passive du Kernel Web (Couche 3A : JSON/GraphQL/RSC sans monkey-patching). */
export interface CdpNetworkTap {
  onNavigation: () => void;
  onRequest: (requestId: string, url: string, method: string, postData?: string, resourceType?: string) => void;
  onResponse: (requestId: string, status: number, mimeType: string) => void;
  onFinished: (requestId: string) => void;
  onFailed: (requestId: string) => void;
}

export interface DialogRecord {
  dialogType: string;
  message: string;
  accepted: boolean;
  promptText?: string;
}

export type DialogHandler = (info: {
  dialogType: string;
  message: string;
  defaultPrompt?: string;
}) =>
  | boolean
  | { accept: boolean; promptText?: string }
  | Promise<boolean | { accept: boolean; promptText?: string }>;

export interface CookieParam {
  name: string;
  value: string;
  url?: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
  expires?: number;
}

export interface StorageOriginState {
  origin: string;
  localStorage: Array<{ name: string; value: string }>;
  sessionStorage?: Array<{ name: string; value: string }>;
}

/** Instantané portable (JSON chiffrable par n'importe quel Vault / KMS / BDD externe) d'une session authentifiée. */
export interface StorageState {
  cookies: CookieParam[];
  origins: StorageOriginState[];
}

export type RouteMatcher = string | RegExp | ((url: string, method: string) => boolean);

export interface InterceptedRequest {
  readonly requestId: string;
  readonly url: string;
  readonly method: string;
  readonly resourceType: string;
  readonly headers: Record<string, string>;
  readonly postData?: string;
  fulfill(response: {
    status?: number;
    contentType?: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
  }): Promise<void>;
  continue(overrides?: {
    url?: string;
    method?: string;
    headers?: Record<string, string>;
    postData?: string;
  }): Promise<void>;
  abort(
    reason?: 'Failed' | 'Aborted' | 'TimedOut' | 'AccessDenied' | 'ConnectionRefused' | 'BlockedByClient',
  ): Promise<void>;
}

export type NavigationGuard = (info: {
  url: string;
  resourceType: string;
  method: string;
  isRedirect: boolean;
  isMainFrame: boolean;
}) => void | Promise<void>;

export type RouteHandler = (req: InterceptedRequest) => void | Promise<void>;

export interface CdpSessionEventMap {
  console: ConsoleEntry;
  pageerror: { message: string; url?: string; line?: number };
  request: NetEntry;
  response: NetEntry;
  requestfailed: NetEntry;
  dialog: DialogRecord;
  download: DownloadRecord;
  navigation: { url: string; hard: boolean };
  filechooser: { backendNodeId?: number; mode?: string };
  crash: { reason: string };
  close: void;
}

export interface NetEntry {
  requestId: string;
  frameId?: string;
  method: string;
  url: string;
  resourceType: string;
  status: number | null;
  error: string | null;
  mime?: string;
  at?: number;
  respAt?: number;
  dataAt?: number;
  /** Size hint for bounded, local lookups in completed top-frame scripts. */
  topScript?: { epoch: number; bytes: number };
  done?: boolean;
}

export interface ConsoleEntry {
  level: string;
  text: string;
  url?: string;
  line?: number;
}

export const CHROME_PDF_VIEWER_EXT_PREFIX = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai';

const DOWNLOAD_FILENAME_UNSAFE_RE =
  /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\p{Cc}\p{Cf}\p{Zl}\p{Zp}#"'<>|:*?[\]]|(?:\uDB40[\uDC00-\uDC7F])/gu;

const DOWNLOAD_FILENAME_OBFUSCATION_RE =
  /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\p{Cc}\p{Cf}\p{Zl}\p{Zp}#[\]]|(?:\uDB40[\uDC00-\uDC7F])|%(?:20|09|0a|0d|5b|5d|23|2b)/iu;

/** Case-sensitive confusable check (must NOT use `/i` + `/u`, which case-folds `ı`/`ſ` onto ASCII `i`/`s`). */
const DOWNLOAD_FILENAME_CONFUSABLE_RE = /[\u0131\u017F]/;

/**
 * Detects pre-sanitization obfuscation in server-supplied download filenames:
 * zero-width/BiDi/control/tag characters, `#` / `[` / `]` 1D delimiters, percent-encoded
 * whitespace/delimiters, Latin confusables (`ı`/`ſ`), or mixed Latin + Cyrillic/Greek homoglyph spoofing.
 */
export function hasObfuscatedDownloadFilename(raw: string): boolean {
  const base = String(raw || '').replace(/\\/g, '/').split('/').pop() || '';
  if (!base) return false;
  if (DOWNLOAD_FILENAME_OBFUSCATION_RE.test(base) || DOWNLOAD_FILENAME_CONFUSABLE_RE.test(base)) return true;
  const hasLatin = /\p{Script=Latin}/u.test(base);
  const hasCyrillicOrGreek = /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(base);
  return hasLatin && hasCyrillicOrGreek;
}

/**
 * Sanitizes an untrusted server-supplied download filename against path traversal and Anti-IPI
 * prompt-injection (strips directories, control/BiDi/zero-width/tag-block chars and `#`, forbids
 * `.`/`..`, and caps length at 80 characters while preserving a short extension).
 */
export function sanitizeDownloadFilename(raw: string, fallback = 'download'): string {
  const cleanFallback =
    String(fallback || 'download')
      .replace(/\\/g, '/')
      .split('/')
      .pop()
      ?.replace(DOWNLOAD_FILENAME_UNSAFE_RE, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+/, '')
      .slice(0, 80) || 'download';
  const base = String(raw || '').replace(/\\/g, '/').split('/').pop() || '';
  let safe = base
    .normalize('NFC')
    .replace(DOWNLOAD_FILENAME_UNSAFE_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim();
  if (!safe || safe === '.' || safe === '..') return cleanFallback;
  if (safe.length > 80) {
    const dot = safe.lastIndexOf('.');
    if (dot > 0 && safe.length - dot <= 12) {
      const ext = safe.slice(dot);
      safe = `${safe.slice(0, Math.max(1, 80 - ext.length)).trimEnd()}${ext}`;
    } else {
      safe = safe.slice(0, 80).trimEnd();
    }
  }
  return !safe || safe === '.' || safe === '..' ? cleanFallback : safe;
}

export interface DownloadRecord {
  guid?: string;
  filename: string;
  /** True when the raw server-supplied filename carried obfuscation/homoglyphs/delimiters before sanitization. */
  suspiciousFilename?: boolean;
  path: string;
  bytes: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  mime: string;
  at: number;
  site?: string;
  fromCyclade?: boolean;
  livrable?: string;
}

export interface TabEvent {
  url: string;
  parentUrl: string;
  blocked: boolean;
  at: number;
  tabId?: number;
  enFond?: boolean;
}

export type Perceivable =
  | 'visible'
  | 'displayNone'
  | 'visibilityHidden'
  | 'opacity0'
  | 'proxied'
  | 'ariaHidden'
  | 'inert'
  | 'offscreen'
  | 'covered';

export interface RouteEntry {
  matcher: RouteMatcher;
  test: (url: string, method: string) => boolean;
  handler: RouteHandler;
}

export interface OopifOwnerEntry {
  epoch: number;
  owner: number;
  ownerSess: string | null;
}

/** Internal handle representation owned by `@cyclade/cdp-core`. */
export interface CdpHandle {
  backendId: number;
  sessionId: string | null;
}

export const _h = (ref: NodeRef): CdpHandle => ref as unknown as CdpHandle;

export const mkRef = (backendId: number, sessionId: string | null | undefined): NodeRef =>
  ({ backendId, sessionId: sessionId ?? null }) as unknown as NodeRef;

export const NAV_TIMEOUT_MS = 20_000;
export const OOPIF_PROBE_MS = 2_500;
export const NAV_COMPLETE_GRACE_MS = 3_000;

export const HORS_DE_LA_PAGE =
  'Control is positioned outside the page bounds (above or to the left) — scrolling cannot bring it into view and it cannot be clicked; target the visible control instead.';

export const PANNEAU_FERME =
  'Control is inside a closed offscreen panel (such as a filter drawer or sidebar menu) — open the panel first using its toggle button ("Filters", "Menu", etc.), then retry.';

export class FieldFocusError extends Error {
  constructor() {
    super('The original field did not retain focus.');
    this.name = 'FieldFocusError';
  }
}

export class BlockedClickError extends Error {
  constructor(message: string, readonly blockerBackends: number[]) {
    super(message);
    this.name = 'BlockedClickError';
  }
}

/** Prédicat de hit-test partagé pour `verifiedPoint`. */
export const HIT_OK =
  "(h===this||this.contains(h)||(h.tagName==='LABEL'&&h.contains(this))||" +
  "(function(a,b){var _pn=Object.getOwnPropertyDescriptor(Node.prototype,'parentNode');var g=_pn&&_pn.get;var n=b;for(var k=0;n&&k<64;k++){if(n===a)return true;n=(g?g.call(n):n.parentNode)||n.host;}return false;})(this,h)||" +
  `(this.tagName==='BUTTON' && (function(button,n){
    let assigned=false;
    for(let d=0;d<16&&n;d++){
      if(n===button)return assigned;
      if(!/^(?:SPAN|STRONG|EM|B|I|SMALL|U|S|SLOT)$/.test(n.tagName)||
         n.tabIndex>=0||n.hasAttribute('tabindex')||n.isContentEditable||
         n.hasAttribute('role')||n.onclick||n.hasAttribute('onclick'))return false;
      const slot=n.assignedSlot;
      if(slot){
        if(assigned||!button.contains(slot)||slot.getRootNode().host!==n.parentElement)return false;
        assigned=true;
        n=slot;
      }else n=n.parentElement;
    }
    return false;
  })(this,h)))`;

export const sleep = (ms: number): Promise<void> => new Promise<void>((r) => setTimeout(r, ms));

export const KEY_MAP: Record<string, { key: string; code: string; vk: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Esc: { key: 'Escape', code: 'Escape', vk: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  Home: { key: 'Home', code: 'Home', vk: 36 },
  End: { key: 'End', code: 'End', vk: 35 },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
  Return: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  NumpadEnter: { key: 'Enter', code: 'NumpadEnter', vk: 13, text: '\r' },
};

export const KEY_MAP_LOWER: Record<string, { key: string; code: string; vk: number; text?: string }> =
  Object.fromEntries(Object.entries(KEY_MAP).map(([k, v]) => [k.toLowerCase(), v]));

/** Le masque CDP des modificateurs d'un combo (Alt=1, Ctrl=2, Meta=4, Shift=8). */
export function modificateursCdp(noms: string[], platform: string = process.platform): number {
  const commande = platform === 'darwin' ? 4 : 2;
  const masques = new Map<string, number>([
    ['alt', 1], ['option', 1],
    ['ctrl', 2], ['control', 2],
    ['meta', 4], ['super', 4], ['win', 4],
    ['cmd', commande], ['command', commande], ['mod', commande], ['cmdorctrl', commande], ['commandorcontrol', commande],
    ['shift', 8],
  ]);
  let masque = 0;
  for (const n of noms) masque |= masques.get(n.trim().toLowerCase()) ?? 0;
  return masque;
}

/** Tolérance de 2px pour détecter un glissement réel entre hit-test et pression. */
export function pointDrifted(
  before: { x: number; y: number },
  after: { x: number; y: number },
  tol = 2,
): boolean {
  return Math.abs(after.x - before.x) > tol || Math.abs(after.y - before.y) > tol;
}

/** Internal contract between `CdpSession` facade and its 5 domain sub-modules (acyclic). */
export interface CdpHost {
  readonly transport: CdpTransport;
  acceptDialogs: boolean;
  dialogHandler: DialogHandler | null;
  dialogTimeoutMs: number;
  dialogs: DialogRecord[];
  console: ConsoleEntry[];
  network: NetEntry[];
  readonly netById: Map<string, NetEntry>;
  readonly routes: RouteEntry[];
  navigationGuard: NavigationGuard | null;
  socketSsrfProtection: { blockedUrlPatterns: string[]; guardScript: string } | null;
  handleProxyAuth: boolean;
  ignoreHttpsErrors: boolean;
  fetchEnabled: boolean;
  fetchMode: 'off' | 'auth' | 'doc' | 'all';
  closeEmitted: boolean;
  closed: boolean;
  vivante: boolean;
  runtimeWanted: boolean;
  readonly enVol: Set<() => void>;
  readonly pendingStorageOrigins: Map<string, StorageOriginState>;
  storageHydrationScriptId: string | null;
  lastMainDocStatus: number | null;
  lastMainDocError: string | null;
  mainFrameMimeType: string;
  readonly childFrameMimes: Map<string, string>;
  readonly pdfViewerOopifSessions: Set<string>;
  navEpoch: number;
  hardNavEpoch: number;
  lastUrl: string;
  lastWindowOpenUrl: string;
  mainFrameId: string | null;
  networkTap: CdpNetworkTap | null;
  readonly oopif: Map<string, string>;
  readonly oopifOwnerCache: Map<string, OopifOwnerEntry>;
  readonly deadOopifSessions: Set<string>;
  readonly isolatedWorlds: Map<string, number>;
  readonly gone: boolean;
  send: CdpSend;
  sendTo(sessionId: string, method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  via(sess?: string | null): CdpSend;
  dispatchMouse(type: string, x: number, y: number, extra?: Record<string, unknown>): Promise<unknown>;
  evaluate(expression: string): Promise<unknown>;
  evalAwait(expression: string, timeoutMs?: number): Promise<unknown>;
  oopifSessions(): Array<{ sessionId: string; frameId: string }>;
  clearEvidence(): void;
  cdpRace<T>(p: Promise<T>, label: string, timeoutMs?: number, principale?: boolean): Promise<T>;
  emit<K extends keyof CdpSessionEventMap>(event: K, payload: CdpSessionEventMap[K]): void;
  readInitialFrame(): Promise<void>;
  syncStorageHydrationScript(): Promise<void>;
  evictIsolatedWorldByContextId(contextId: number, sessionId?: string): void;
  evictIsolatedWorldsForSession(sessionId?: string, frameId?: string): void;
  clearAllIsolatedWorlds(): void;
}

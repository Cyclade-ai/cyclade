import { serializeInPageHostGuard, type CdpSession } from '@cyclade/cdp-core';
import { SsrfBlockedError } from './errors';
import { assertSafeNavigationUrlWithDns, type NavigationGuardOptions } from './security';
import type { CycladePageOptions } from './types';

export function buildNavGuardOptions(
  opts: CycladePageOptions,
  blockedLocalPorts?: ReadonlySet<number>,
): NavigationGuardOptions {
  const allowedSet = new Set<string>();
  for (const rawOrigin of opts.allowedLoopbackOrigins ?? []) {
    try {
      const parsed = new URL(rawOrigin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        allowedSet.add(parsed.origin);
      }
    } catch {
      /* ignore malformed entries */
    }
  }
  const blockedPorts = new Set<number>([9222, 9229]);
  if (blockedLocalPorts) {
    for (const p of blockedLocalPorts) {
      if (Number.isInteger(p) && p > 0) blockedPorts.add(p);
    }
  }
  const allowedPrivateList = (opts.allowedPrivateOrigins ?? [])
    .map((s) => String(s ?? '').trim())
    .filter(Boolean);
  return {
    ...(allowedSet.size > 0 ? { allowedLoopbackOrigins: allowedSet } : {}),
    ...(opts.allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
    ...(allowedPrivateList.length > 0 ? { allowedPrivateOrigins: allowedPrivateList } : {}),
    blockedLoopbackPorts: blockedPorts,
  };
}

export function buildSocketSsrfGuardScript(
  opts: CycladePageOptions,
  navGuardOpts: NavigationGuardOptions,
): string {
  const cfg = {
    allowLocalhost: Boolean(opts.allowLocalhost),
    allowedLoopbackOrigins: [...(navGuardOpts.allowedLoopbackOrigins ?? [])].map((s) => s.toLowerCase()),
    allowPrivateNetwork: Boolean(navGuardOpts.allowPrivateNetwork),
    allowedPrivateOrigins: [...(navGuardOpts.allowedPrivateOrigins ?? [])]
      .map((s) => String(s).trim().toLowerCase())
      .filter(Boolean),
    blockedPorts: [...(navGuardOpts.blockedLoopbackPorts ?? new Set([9222, 9229]))],
  };
  return `(() => {
    const CFG = ${JSON.stringify(cfg)};
    const g = globalThis;
    const _URL = g.URL;
    const _DOMException = g.DOMException || Error;
    const _ReflectConstruct = Reflect.construct;
    const _defProp = Object.defineProperty;
    const _trimDots = (s) => {
      let h = String(s || '').trim().toLowerCase();
      if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
      while (h.endsWith('.')) h = h.slice(0, -1);
      return h;
    };
    ${serializeInPageHostGuard()}
    const _parseV4 = (h) => parseLooseIPv4(h);
    const _isCloudImds = (h) => isCloudMetadataHost(h);
    const _isLoopback = (h) => isLoopbackHostName(h);
    const _isLoopbackOrUnspec = (h) => isLoopbackHostName(h) || isCloudMetadataHost(h);
    const _isIntranet = (h) => isIntranetHost(h);
    const _isPrivate = (h) => isPrivateHost(h);
    const _effPort = (u) => {
      if (u.port) { const n = Number(u.port); if (Number.isInteger(n) && n > 0 && n <= 65535) return n; }
      return (u.protocol === 'wss:' || u.protocol === 'https:') ? 443 : 80;
    };
    const _matchesPrivateAllow = (h, port, isTls) => {
      const proto = isTls ? 'https:' : 'http:';
      const v4 = _parseV4(h);
      const u32 = v4 ? ((((v4[0] << 24) >>> 0) + ((v4[1] << 16) >>> 0) + ((v4[2] << 8) >>> 0) + v4[3]) >>> 0) : null;
      for (const entry of CFG.allowedPrivateOrigins) {
        if (entry.includes('/') && !entry.includes('://')) {
          const cm = /^(\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3})\\/(\\d{1,2})$/.exec(entry);
          if (cm && u32 !== null) {
            const co = _parseV4(cm[1]);
            const pref = Number(cm[2]);
            if (co && pref >= 8 && pref <= 32) {
              const okRange = (co[0] === 10) || (co[0] === 172 && co[1] >= 16 && co[1] <= 31 && pref >= 12) || (co[0] === 192 && co[1] === 168 && pref >= 16) || (co[0] === 100 && co[1] >= 64 && co[1] <= 127 && pref >= 10);
              if (okRange) {
                const mask = pref === 32 ? 0xffffffff : ((0xffffffff << (32 - pref)) >>> 0);
                const net = (((((co[0] << 24) >>> 0) + ((co[1] << 16) >>> 0) + ((co[2] << 8) >>> 0) + co[3]) >>> 0) & mask) >>> 0;
                if (((u32 & mask) >>> 0) === net) return true;
              }
            }
          }
          continue;
        }
        const wm = /^(?:(https?):\\/\\/)?\\*\\.([a-z0-9.-]+)(?::(\\d{1,5}))?$/.exec(entry);
        if (wm) {
          const rProto = wm[1] ? wm[1] + ':' : null;
          const suf = _trimDots(wm[2]);
          const rPort = wm[3] ? Number(wm[3]) : null;
          if (suf && !suf.includes('*') && !_isCloudImds(suf) && !_isLoopback(suf)) {
            if ((!rProto || rProto === proto) && (rPort === null || rPort === port) && h.endsWith('.' + suf)) return true;
          }
          continue;
        }
        if (/^https?:\\/\\//.test(entry)) {
          try {
            const pu = new _URL(entry);
            const ph = _trimDots(pu.hostname);
            if (ph === h && _effPort(pu) === port) return true;
          } catch {}
          continue;
        }
        const bare = _trimDots(entry.split(':')[0]);
        if (bare && bare === h && _isIntranet(bare)) return true;
      }
      return false;
    };
    const _assertSocketUrl = (rawUrl, kind) => {
      let u;
      try {
        u = new _URL(String(rawUrl), g.location ? g.location.href : undefined);
      } catch {
        throw new _DOMException('Blocked invalid ' + kind + ' URL', 'SecurityError');
      }
      if (kind === 'WebTransport') {
        if (u.protocol !== 'https:') throw new _DOMException('Blocked non-https WebTransport URL', 'SecurityError');
      } else if (u.protocol !== 'ws:' && u.protocol !== 'wss:' && u.protocol !== 'http:' && u.protocol !== 'https:') {
        throw new _DOMException('Blocked forbidden WebSocket scheme: ' + u.protocol, 'SecurityError');
      }
      const host = _trimDots(u.hostname);
      const port = _effPort(u);
      const isTls = u.protocol === 'wss:' || u.protocol === 'https:';
      if (_isLoopbackOrUnspec(host) && CFG.blockedPorts.includes(port)) {
        throw new _DOMException('Blocked ' + kind + ' to local debugger port :' + port, 'SecurityError');
      }
      if (_isCloudImds(host)) {
        throw new _DOMException('Blocked ' + kind + ' to cloud metadata / link-local host ' + host, 'SecurityError');
      }
      let curHost = '';
      let curPort = 0;
      let curHttp = false;
      try {
        if (g.location && g.location.href) {
          const cu = new _URL(g.location.href);
          if (cu.protocol === 'http:' || cu.protocol === 'https:') {
            curHttp = true;
            curHost = _trimDots(cu.hostname);
            curPort = _effPort(cu);
          }
        }
      } catch {}
      if (curHttp && curHost === host && curPort === port) return;
      if (_isLoopback(host)) {
        const httpOrigin = (isTls ? 'https://' : 'http://') + (host.includes(':') ? '[' + host + ']' : host) + ((isTls && port === 443) || (!isTls && port === 80) ? '' : ':' + port);
        if (CFG.allowLocalhost && curHttp && _isLoopback(curHost) && CFG.allowedLoopbackOrigins.includes(httpOrigin)) {
          return;
        }
        throw new _DOMException('Blocked cross-origin loopback ' + kind + ' to ' + host + ':' + port, 'SecurityError');
      }
      if (_isIntranet(host)) {
        const curIsPublic = curHttp && !_isLoopback(curHost) && !_isIntranet(curHost) && !_isCloudImds(curHost);
        if (curIsPublic) {
          throw new _DOMException('Blocked public-to-private ' + kind + ' pivot to ' + host, 'SecurityError');
        }
        if (CFG.allowPrivateNetwork || _matchesPrivateAllow(host, port, isTls)) return;
        throw new _DOMException('Blocked private intranet ' + kind + ' to ' + host, 'SecurityError');
      }
      if (_isPrivate(host)) {
        throw new _DOMException('Blocked non-public ' + kind + ' target ' + host, 'SecurityError');
      }
    };
    if (typeof g.WebSocket === 'function' && !g.WebSocket.__cycladeGuarded) {
      const OrigWS = g.WebSocket;
      const GuardedWS = new Proxy(OrigWS, {
        construct(target, args, newTarget) {
          _assertSocketUrl(args[0], 'WebSocket');
          return _ReflectConstruct(target, args, newTarget === GuardedWS ? target : newTarget);
        },
        get(target, prop) {
          if (prop === '__cycladeGuarded') return true;
          return Reflect.get(target, prop, target);
        },
      });
      try {
        _defProp(g, 'WebSocket', { value: GuardedWS, writable: false, configurable: false, enumerable: true });
      } catch {
        try { g.WebSocket = GuardedWS; } catch {}
      }
    }
    if (typeof g.WebTransport === 'function' && !g.WebTransport.__cycladeGuarded) {
      const OrigWT = g.WebTransport;
      const GuardedWT = new Proxy(OrigWT, {
        construct(target, args, newTarget) {
          _assertSocketUrl(args[0], 'WebTransport');
          return _ReflectConstruct(target, args, newTarget === GuardedWT ? target : newTarget);
        },
        get(target, prop) {
          if (prop === '__cycladeGuarded') return true;
          return Reflect.get(target, prop, target);
        },
      });
      try {
        _defProp(g, 'WebTransport', { value: GuardedWT, writable: false, configurable: false, enumerable: true });
      } catch {
        try { g.WebTransport = GuardedWT; } catch {}
      }
    }
  })();`;
}

export function installPreSocketNavigationGuard(
  cdp: CdpSession,
  opts: CycladePageOptions,
  navGuardOpts: NavigationGuardOptions,
  getActiveOrigin: () => string,
  onMainFrameBlocked: (err: SsrfBlockedError) => void,
): Promise<void> {
  if (typeof cdp.setNavigationGuard !== 'function') return Promise.resolve();
  const blockedUrlPatterns = [
    '*://169.254.*',
    '*://100.100.100.200/*',
    '*://metadata.google.internal/*',
    '*://metadata.goog/*',
    '*://*.metadata.goog/*',
    '*://instance-data*',
    '*://metadata.ec2.internal/*',
    '*://metadata.azure.internal/*',
    '*://metadata.nic.internal/*',
    '*://metadata.tencentyun.com/*',
    '*://[fd00:ec2::254]/*',
  ];
  for (const p of navGuardOpts.blockedLoopbackPorts ?? new Set([9222, 9229])) {
    blockedUrlPatterns.push(`*://*:${p}/*`, `*://*:${p}`);
  }
  const navP = cdp
    .setNavigationGuard(async ({ url, isMainFrame }) => {
      const raw = (url || '').trim();
      if (!raw || raw === 'about:blank' || raw === 'about:srcdoc') return;
      const checkUrl = raw.replace(/^ws:/i, 'http:').replace(/^wss:/i, 'https:');
      const activeCur = getActiveOrigin();
      try {
        await assertSafeNavigationUrlWithDns(
          checkUrl,
          activeCur,
          Boolean(opts.allowLocalhost),
          navGuardOpts,
        );
      } catch (err) {
        if (err instanceof SsrfBlockedError && isMainFrame) {
          onMainFrameBlocked(err);
        }
        throw err;
      }
    })
    .catch(() => {});
  const sockP =
    typeof cdp.setSocketSsrfProtection === 'function'
      ? cdp
          .setSocketSsrfProtection({
            blockedUrlPatterns,
            guardScript: buildSocketSsrfGuardScript(opts, navGuardOpts),
          })
          .catch(() => {})
      : Promise.resolve();
  return Promise.all([navP, sockP]).then(() => undefined);
}

/**
 * Checks whether a `blob:http(s)://...` URL is a strictly same-origin passive PDF (`application/pdf`).
 * NEVER unlocks `data:`, cross-origin `blob:`, `blob:null`, or active `blob:` HTML/SVG/JS documents.
 */
export async function isSameOriginBlobPdf(
  candidateUrl: string,
  baseOriginUrl: string,
  mainFrameUrl: string | undefined,
  mainFrameMime: string | undefined,
  allowLocalhost: boolean,
  navGuardOpts: NavigationGuardOptions,
): Promise<string | null> {
  if (!candidateUrl.startsWith('blob:') || !baseOriginUrl) return null;
  if (mainFrameUrl !== candidateUrl || String(mainFrameMime || '').toLowerCase() !== 'application/pdf') {
    return null;
  }
  try {
    const inner = new URL(candidateUrl.slice(5));
    const base = new URL(baseOriginUrl.startsWith('blob:') ? baseOriginUrl.slice(5) : baseOriginUrl);
    if ((inner.protocol !== 'http:' && inner.protocol !== 'https:') || inner.origin !== base.origin) {
      return null;
    }
    await assertSafeNavigationUrlWithDns(inner.origin, base.href, allowLocalhost, navGuardOpts);
    return inner.origin;
  } catch {
    return null;
  }
}

export async function verifyLivePopupUrls(
  cdp: CdpSession,
  openerUrl: string,
  opts: CycladePageOptions,
  navGuardOpts: NavigationGuardOptions,
): Promise<string> {
  const mainUrlsToCheck = new Set<string>();
  const childUrlsToCheck = new Set<string>();
  const addCandidate = (bucket: Set<string>, u: unknown): void => {
    if (typeof u !== 'string') return;
    const trimmed = u.trim();
    if (trimmed && trimmed !== 'about:blank' && trimmed !== 'about:srcdoc') {
      bucket.add(trimmed);
    }
  };
  addCandidate(mainUrlsToCheck, cdp.lastUrl);
  const landedRes = (await cdp
    .send('Runtime.evaluate', { expression: 'location.href', returnByValue: true }, 1_200)
    .catch(() => null)) as { result?: { value?: string } } | null;
  addCandidate(mainUrlsToCheck, landedRes?.result?.value);
  type CdpFrameTreeNode = { frame?: { url?: string; mimeType?: string }; childFrames?: CdpFrameTreeNode[] };
  const frameTree = (await cdp
    .send('Page.getFrameTree', {}, 1_200)
    .catch(() => null)) as { frameTree?: CdpFrameTreeNode } | null;
  const mainFrameUrl = frameTree?.frameTree?.frame?.url;
  const mainFrameMime = frameTree?.frameTree?.frame?.mimeType;
  addCandidate(mainUrlsToCheck, mainFrameUrl);
  const collectChildFrameUrls = (children: CdpFrameTreeNode[] | undefined, depth = 0): void => {
    if (!Array.isArray(children) || depth > 16) return;
    for (const child of children) {
      const u = child?.frame?.url;
      // Ignore Chromium's internal built-in PDF viewer extension frame when main frame is application/pdf
      if (
        typeof u === 'string' &&
        u.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/') &&
        String(mainFrameMime || '').toLowerCase() === 'application/pdf'
      ) {
        continue;
      }
      addCandidate(childUrlsToCheck, u);
      collectChildFrameUrls(child?.childFrames, depth + 1);
    }
  };
  collectChildFrameUrls(frameTree?.frameTree?.childFrames);
  const hist = (await cdp
    .send('Page.getNavigationHistory', {}, 1_200)
    .catch(() => null)) as { currentIndex?: number; entries?: Array<{ url?: string }> } | null;
  if (hist && Array.isArray(hist.entries) && typeof hist.currentIndex === 'number') {
    addCandidate(mainUrlsToCheck, hist.entries[hist.currentIndex]?.url);
  }
  let lastValidMainUrl = '';
  for (const candidateUrl of mainUrlsToCheck) {
    const blobOrigin = await isSameOriginBlobPdf(
      candidateUrl,
      openerUrl,
      mainFrameUrl,
      mainFrameMime,
      Boolean(opts.allowLocalhost),
      navGuardOpts,
    );
    if (blobOrigin) {
      lastValidMainUrl = blobOrigin;
      continue;
    }
    await assertSafeNavigationUrlWithDns(
      candidateUrl,
      openerUrl,
      Boolean(opts.allowLocalhost),
      navGuardOpts,
    );
    lastValidMainUrl = candidateUrl;
  }
  const childOrigin = lastValidMainUrl || openerUrl;
  for (const childUrl of childUrlsToCheck) {
    await assertSafeNavigationUrlWithDns(
      childUrl,
      childOrigin,
      Boolean(opts.allowLocalhost),
      navGuardOpts,
    );
  }
  return lastValidMainUrl;
}

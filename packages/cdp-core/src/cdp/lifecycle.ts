import { Buffer } from 'node:buffer';
import {
  CHROME_PDF_VIEWER_EXT_PREFIX,
  OOPIF_PROBE_MS,
  type CdpHost,
  type ConsoleEntry,
  type DialogRecord,
  type InterceptedRequest,
  type NetEntry,
  type RouteMatcher,
  type StorageOriginState,
} from './types';

export const SANS_SONDE_RE =
  /^(Page\.(navigate|reload|stopLoading|bringToFront|handleJavaScriptDialog|close)|Fetch\.|Target\.|Browser\.)/;

export function compileRouteMatcher(matcher: RouteMatcher): (url: string, method: string) => boolean {
  if (typeof matcher === 'function') return matcher;
  if (matcher instanceof RegExp) return (u: string) => matcher.test(u);
  if (!matcher.includes('*')) {
    const sub = matcher.toLowerCase();
    return (u: string) => sub.length > 0 && u.toLowerCase().includes(sub);
  }
  let normalizedGlob = '';
  let starRun = 0;
  for (let gi = 0; gi < matcher.length; gi++) {
    const ch = matcher[gi];
    if (ch === '*') {
      starRun++;
      if (starRun <= 2) normalizedGlob += '*';
    } else {
      starRun = 0;
      normalizedGlob += ch;
    }
  }
  while (normalizedGlob.includes('**/**')) {
    normalizedGlob = normalizedGlob.split('**/**').join('**');
  }
  const escaped = normalizedGlob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*');
  const re = new RegExp(`^${escaped}$`, 'i');
  return (u: string) => re.test(u) || re.test(u.split('?')[0]);
}

export async function syncFetchInterception(host: CdpHost): Promise<void> {
  const desired: 'off' | 'auth' | 'all' =
    host.routes.length > 0 || host.navigationGuard
      ? 'all'
      : host.handleProxyAuth
        ? 'auth'
        : 'off';
  if (desired === 'off') {
    if (host.fetchMode !== 'off') {
      host.fetchMode = 'off';
      host.fetchEnabled = false;
      await host.send('Fetch.disable', {}).catch(() => {});
      for (const sid of host.oopif.keys()) {
        await host.sendTo(sid, 'Fetch.disable', {}, OOPIF_PROBE_MS).catch(() => {});
      }
    }
    return;
  }
  const patterns = desired === 'all' ? [{ urlPattern: '*', requestStage: 'Request' }] : [];
  const fetchParams = {
    patterns,
    ...(host.handleProxyAuth ? { handleAuthRequests: true } : {}),
  };
  const prevMode = host.fetchMode;
  const prevEnabled = host.fetchEnabled;
  host.fetchMode = desired;
  host.fetchEnabled = desired === 'all';
  try {
    await host.send('Fetch.enable', fetchParams);
    for (const sid of host.oopif.keys()) {
      void host.sendTo(sid, 'Fetch.enable', fetchParams, OOPIF_PROBE_MS).catch(() => {});
    }
  } catch (err) {
    host.fetchMode = prevMode;
    host.fetchEnabled = prevEnabled;
    throw err;
  }
}

export function buildStorageHydrationScript(origins: StorageOriginState[]): string {
  const payload = JSON.stringify(origins);
  return `(() => {
      try {
        const list = ${payload};
        const hit = list.find((o) => o && o.origin === location.origin);
        if (!hit) return null;
        if (Array.isArray(hit.localStorage)) {
          for (const kv of hit.localStorage) localStorage.setItem(kv.name, kv.value);
        }
        if (Array.isArray(hit.sessionStorage)) {
          for (const kv of hit.sessionStorage) sessionStorage.setItem(kv.name, kv.value);
        }
        return hit.origin;
      } catch { return null; }
    })();`;
}

export async function exportStorageOrigins(host: CdpHost): Promise<StorageOriginState[]> {
  const origins: StorageOriginState[] = [];
  const curOriginState = (await host
    .send('Runtime.evaluate', {
      expression: `(() => {
        try {
          if (!location.origin || location.origin === 'null') return null;
          const ls = [], ss = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k !== null) ls.push({ name: k, value: String(localStorage.getItem(k) ?? '') });
          }
          for (let i = 0; i < sessionStorage.length; i++) {
            const k = sessionStorage.key(i);
            if (k !== null) ss.push({ name: k, value: String(sessionStorage.getItem(k) ?? '') });
          }
          return { origin: location.origin, localStorage: ls, sessionStorage: ss };
        } catch { return null; }
      })()`,
      returnByValue: true,
    })
    .catch(() => null)) as { result?: { value?: StorageOriginState | null } } | null;
  if (curOriginState?.result?.value?.origin) {
    origins.push(curOriginState.result.value);
  }
  return origins;
}

export async function enableCdpDomains(host: CdpHost): Promise<void> {
  let muette = false;
  const poser = async (method: string, params: Record<string, unknown> = {}): Promise<void> => {
    if (host.gone || !host.transport.isAttached()) return;
    let rendu = false;
    const p = host
      .cdpRace(host.transport.sendCommand(method, params), method)
      .then(
        () => {
          rendu = true;
          if (!SANS_SONDE_RE.test(method)) host.vivante = true;
        },
        () => {
          rendu = true;
        },
      );
    if (muette) return;
    let poserTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        p,
        new Promise<void>((r) => {
          poserTimer = setTimeout(r, host.vivante ? 15_000 : 700);
          poserTimer.unref?.();
        }),
      ]);
    } finally {
      if (poserTimer !== undefined) clearTimeout(poserTimer);
    }
    if (!rendu) muette = true;
  };
  await poser('Page.enable');
  await Promise.all([
    host.readInitialFrame(),
    poser('DOM.enable'),
    poser('Network.enable'),
    ...(host.runtimeWanted ? [poser('Runtime.enable')] : []),
    poser('Emulation.setFocusEmulationEnabled', { enabled: true }),
    poser('Page.setInterceptFileChooserDialog', { enabled: true }),
    poser('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }),
  ]);
}

export function handleCdpEvent(
  host: CdpHost,
  method: string,
  p: Record<string, unknown>,
  sessionId?: string,
): void {
  if (method === 'Runtime.executionContextDestroyed') {
    const cid = typeof p.executionContextId === 'number' ? p.executionContextId : -1;
    if (cid >= 0) host.evictIsolatedWorldByContextId(cid, sessionId);
    return;
  }
  if (method === 'Runtime.executionContextsCleared') {
    host.evictIsolatedWorldsForSession(sessionId);
    return;
  }
  if (method === 'Target.attachedToTarget') {
    const sid = p.sessionId as string | undefined;
    const info = p.targetInfo as { type?: string; targetId?: string; url?: string; parentFrameId?: string } | undefined;
    if (sid && info?.type === 'worker' && info.targetId) {
      const request = host.netById.get(info.targetId);
      if (request?.resourceType === 'script' && !request.done) {
        request.done = true;
        try { host.networkTap?.onFinished(info.targetId); } catch { /* passive observer */ }
      }
    }
    if (sid && info?.type === 'iframe' && info.targetId) {
      // Skip Chrome's built-in PDF Viewer extension OOPIF (and any nested iframe attached under it or
      // under a known `application/pdf` frame) — it exposes only viewer chrome, never readable PDF DOM text.
      const parentMime = info.parentFrameId
        ? info.parentFrameId === host.mainFrameId
          ? host.mainFrameMimeType
          : host.childFrameMimes.get(info.parentFrameId) || ''
        : '';
      const isPdfViewerOopif =
        (typeof info.url === 'string' && info.url.startsWith(CHROME_PDF_VIEWER_EXT_PREFIX)) ||
        (Boolean(sessionId) && host.pdfViewerOopifSessions.has(sessionId!)) ||
        parentMime === 'application/pdf' ||
        parentMime.startsWith('application/pdf;');
      if (isPdfViewerOopif) {
        host.pdfViewerOopifSessions.add(sid);
        return;
      }
      host.oopif.set(sid, info.targetId);
      for (const d of ['Page', 'DOM', 'DOMSnapshot']) {
        host.sendTo(sid, `${d}.enable`, {}).catch(() => {});
      }
      if (host.runtimeWanted) host.sendTo(sid, 'Runtime.enable', {}).catch(() => {});
      host.sendTo(sid, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
      host.sendTo(sid, 'Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {});
      host.sendTo(sid, 'Security.setIgnoreCertificateErrors', { ignore: host.ignoreHttpsErrors }, OOPIF_PROBE_MS).catch(() => {});
      if (host.socketSsrfProtection) {
        const { blockedUrlPatterns, guardScript } = host.socketSsrfProtection;
        host
          .sendTo(sid, 'Network.enable', {}, OOPIF_PROBE_MS)
          .then(() => host.sendTo(sid, 'Network.setBlockedURLs', { urls: blockedUrlPatterns }, OOPIF_PROBE_MS))
          .catch(() => {});
        if (guardScript) {
          host.sendTo(sid, 'Page.addScriptToEvaluateOnNewDocument', { source: guardScript }, OOPIF_PROBE_MS).catch(() => {});
          host.sendTo(sid, 'Runtime.evaluate', { expression: guardScript, silent: true }, OOPIF_PROBE_MS).catch(() => {});
        }
      }
      if (host.fetchMode !== 'off') {
        host
          .sendTo(
            sid,
            'Fetch.enable',
            {
              patterns: host.fetchMode === 'all' ? [{ urlPattern: '*', requestStage: 'Request' }] : [],
              ...(host.handleProxyAuth ? { handleAuthRequests: true } : {}),
            },
            OOPIF_PROBE_MS,
          )
          .catch(() => {});
      }
      host.sendTo(sid, 'Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }).catch(() => {});
    }
    return;
  }
  if (method === 'Target.targetInfoChanged') {
    const info = p.targetInfo as { targetId?: string; url?: string } | undefined;
    if (
      info?.targetId &&
      ((typeof info.url === 'string' && info.url.startsWith(CHROME_PDF_VIEWER_EXT_PREFIX)) ||
        (Boolean(sessionId) && host.pdfViewerOopifSessions.has(sessionId!)))
    ) {
      for (const [sid, tid] of [...host.oopif.entries()]) {
        if (tid !== info.targetId) continue;
        host.oopif.delete(sid);
        host.oopifOwnerCache.delete(sid);
        host.evictIsolatedWorldsForSession(sid);
        host.pdfViewerOopifSessions.add(sid);
      }
    }
    return;
  }
  if (method === 'Target.detachedFromTarget') {
    const sid = p.sessionId as string | undefined;
    if (sid) {
      host.oopif.delete(sid);
      host.pdfViewerOopifSessions.delete(sid);
      host.oopifOwnerCache.delete(sid);
      host.evictIsolatedWorldsForSession(sid);
      if (host.deadOopifSessions.size >= 500) {
        const oldest = host.deadOopifSessions.values().next().value;
        if (oldest !== undefined) host.deadOopifSessions.delete(oldest);
      }
      host.deadOopifSessions.add(sid);
    }
    return;
  }
  if (method === 'Page.windowOpen' && !sessionId) {
    const url = typeof p.url === 'string' ? p.url : '';
    if (url) host.lastWindowOpenUrl = url;
    return;
  }
  if (method === 'Page.frameDetached') {
    const fid = typeof p.frameId === 'string' ? p.frameId : '';
    if (fid) {
      host.evictIsolatedWorldsForSession(sessionId, fid);
      host.childFrameMimes.delete(fid);
    }
    return;
  }
  if (method === 'Page.frameNavigated') {
    const frame = p.frame as { id?: string; parentId?: string; url?: string; mimeType?: string } | undefined;
    if (frame?.id) {
      host.evictIsolatedWorldsForSession(sessionId, frame.id);
    }
    if (!sessionId && frame && !frame.parentId) {
      host.clearAllIsolatedWorlds();
      host.navEpoch += 1;
      host.hardNavEpoch += 1;
      host.lastUrl = frame.url ?? host.lastUrl;
      host.mainFrameId = frame.id ?? host.mainFrameId;
      host.mainFrameMimeType = typeof frame.mimeType === 'string' ? frame.mimeType.toLowerCase() : '';
      host.childFrameMimes.clear();
      host.pdfViewerOopifSessions.clear();
      if (!(frame.url || '').startsWith('chrome-error://')) {
        host.lastMainDocError = null;
      }
      host.deadOopifSessions.clear();
      if (host.pendingStorageOrigins.size > 0 && frame.url) {
        try {
          const navOrigin = new URL(frame.url).origin;
          if (host.pendingStorageOrigins.delete(navOrigin)) {
            void host.syncStorageHydrationScript().catch(() => {});
          }
        } catch { /* ignore non-origin URLs like about:blank */ }
      }
      try { host.networkTap?.onNavigation(); } catch { /* non bloquant */ }
      host.emit('navigation', { url: host.lastUrl, hard: true });
    } else if (frame?.id && frame.parentId) {
      if (typeof frame.mimeType === 'string' && frame.mimeType) {
        host.childFrameMimes.set(frame.id, frame.mimeType.toLowerCase());
      } else {
        host.childFrameMimes.delete(frame.id);
      }
    }
    return;
  }
  if (method === 'Page.navigatedWithinDocument' && !sessionId) {
    const fid = typeof p.frameId === 'string' ? p.frameId : null;
    if (fid && host.mainFrameId && fid !== host.mainFrameId) return;
    host.navEpoch += 1;
    host.lastUrl = typeof p.url === 'string' ? p.url : host.lastUrl;
    host.emit('navigation', { url: host.lastUrl, hard: false });
    return;
  }
  if ((method === 'Inspector.targetCrashed' || method === 'Target.targetDestroyed') && !sessionId) {
    const reason = method === 'Inspector.targetCrashed' ? 'renderer_crashed' : 'target_destroyed';
    host.closed = true;
    host.clearAllIsolatedWorlds();
    for (const abortPending of [...host.enVol]) {
      try { abortPending(); } catch { /* ignore */ }
    }
    host.enVol.clear();
    host.emit('crash', { reason });
    if (!host.closeEmitted) {
      host.closeEmitted = true;
      host.emit('close', undefined);
    }
    return;
  }
  if (method === 'Fetch.requestPaused' && host.fetchEnabled) {
    const sendFetch = (m: string, pr: Record<string, unknown>) =>
      sessionId ? host.sendTo(sessionId, m, pr) : host.send(m, pr);
    const requestId = String(p.requestId ?? '');
    const req = (p.request ?? {}) as { url?: string; method?: string; headers?: Record<string, string>; postData?: string };
    const url = String(req.url ?? '');
    const httpMethod = String(req.method ?? 'GET');
    const resourceType = String(p.resourceType ?? 'Other').toLowerCase();
    const isRedirect = Boolean(p.redirectedRequestId);
    const proceedAfterGuard = () => {
      let matched = undefined as (typeof host.routes)[number] | undefined;
      for (let i = host.routes.length - 1; i >= 0; i--) {
        try {
          if (host.routes[i].test(url, httpMethod)) {
            matched = host.routes[i];
            break;
          }
        } catch { /* ignore matcher error */ }
      }
      if (!matched) {
        sendFetch('Fetch.continueRequest', { requestId }).catch(() => {});
        return;
      }
      let settled = false;
      const toHeaderArr = (h?: Record<string, string>) =>
        h ? Object.entries(h).map(([name, value]) => ({ name, value: String(value) })) : undefined;
      const fidForRoute = typeof p.frameId === 'string' ? p.frameId : '';
      const isMainFrameForRoute =
        resourceType === 'document' && !sessionId && (!host.mainFrameId || !fidForRoute || fidForRoute === host.mainFrameId);
      const intercepted: InterceptedRequest = {
        requestId,
        url,
        method: httpMethod,
        resourceType,
        headers: req.headers ?? {},
        postData: req.postData,
        fulfill: async (resp) => {
          if (settled) return;
          settled = true;
          const headersMap: Record<string, string> = { ...(resp.headers ?? {}) };
          if (resp.contentType && !Object.keys(headersMap).some((k) => k.toLowerCase() === 'content-type')) {
            headersMap['content-type'] = resp.contentType;
          }
          const rawBuf =
            resp.body instanceof Uint8Array
              ? Buffer.from(resp.body.buffer, resp.body.byteOffset, resp.body.byteLength)
              : Buffer.from(String(resp.body ?? ''), 'utf8');
          await sendFetch('Fetch.fulfillRequest', {
            requestId,
            responseCode: resp.status ?? 200,
            responseHeaders: toHeaderArr(headersMap) ?? [],
            body: rawBuf.toString('base64'),
          }).catch(() => {});
        },
        continue: async (overrides) => {
          if (settled) return;
          settled = true;
          if (overrides?.url && host.navigationGuard) {
            try {
              await host.navigationGuard({
                url: overrides.url,
                resourceType,
                method: overrides.method ?? httpMethod,
                isRedirect: true,
                isMainFrame: isMainFrameForRoute,
              });
            } catch (err) {
              await sendFetch('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
              throw err;
            }
          }
          await sendFetch('Fetch.continueRequest', {
            requestId,
            ...(overrides?.url ? { url: overrides.url } : {}),
            ...(overrides?.method ? { method: overrides.method } : {}),
            ...(overrides?.postData !== undefined
              ? { postData: Buffer.from(overrides.postData, 'utf8').toString('base64') }
              : {}),
            ...(overrides?.headers ? { headers: toHeaderArr(overrides.headers) } : {}),
          }).catch(() => {});
        },
        abort: async (reason = 'Failed') => {
          if (settled) return;
          settled = true;
          await sendFetch('Fetch.failRequest', { requestId, errorReason: reason }).catch(() => {});
        },
      };
      void Promise.resolve()
        .then(() => matched!.handler(intercepted))
        .catch(() => {})
        .finally(() => {
          if (!settled) sendFetch('Fetch.continueRequest', { requestId }).catch(() => {});
        });
    };
    const isHttpLike = /^(?:https?|wss?):/i.test(url);
    if (host.navigationGuard && (resourceType === 'document' || isHttpLike)) {
      const guard = host.navigationGuard;
      const fid = typeof p.frameId === 'string' ? p.frameId : '';
      const isMainFrame = resourceType === 'document' && !sessionId && (!host.mainFrameId || !fid || fid === host.mainFrameId);
      void Promise.resolve()
        .then(() => guard({ url, resourceType, method: httpMethod, isRedirect, isMainFrame }))
        .then(
          () => proceedAfterGuard(),
          () => {
            sendFetch('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
          },
        );
      return;
    }
    proceedAfterGuard();
    return;
  }
  if (method === 'Runtime.consoleAPICalled') {
    const rawLevel = typeof p.type === 'string' ? p.type : 'log';
    const level = rawLevel === 'warning' ? 'Warn' : rawLevel.charAt(0).toUpperCase() + rawLevel.slice(1);
    const args = Array.isArray(p.args) ? (p.args as Array<{ value?: unknown }>) : [];
    const text = args
      .filter((a) => 'value' in a)
      .map((a) => (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)))
      .join(' ');
    const topFrame = (p.stackTrace as { callFrames?: Array<{ url?: string; lineNumber?: number }> } | undefined)?.callFrames?.[0];
    const entry: ConsoleEntry = {
      level,
      text,
      ...(topFrame?.url ? { url: topFrame.url } : {}),
      ...(typeof topFrame?.lineNumber === 'number' ? { line: topFrame.lineNumber + 1 } : {}),
    };
    host.console.push(entry);
    if (host.console.length > 500) host.console.shift();
    host.emit('console', entry);
  } else if (method === 'Runtime.exceptionThrown') {
    const d = (p.exceptionDetails ?? {}) as {
      text?: string;
      exception?: { description?: string; value?: unknown };
      url?: string;
      lineNumber?: number;
    };
    const quoi =
      d.exception?.description ??
      (typeof d.exception?.value === 'string' ? d.exception.value : undefined) ??
      d.text ??
      'exception';
    const premiere = String(quoi).split('\n')[0];
    const ou = d.url ? ` (${d.url}${typeof d.lineNumber === 'number' ? `:${d.lineNumber + 1}` : ''})` : '';
    const entry: ConsoleEntry = {
      level: 'Error',
      text: `${premiere}${ou}`,
      ...(d.url ? { url: d.url } : {}),
      ...(typeof d.lineNumber === 'number' ? { line: d.lineNumber + 1 } : {}),
    };
    host.console.push(entry);
    if (host.console.length > 500) host.console.shift();
    host.emit('console', entry);
    host.emit('pageerror', {
      message: premiere,
      ...(d.url ? { url: d.url } : {}),
      ...(typeof d.lineNumber === 'number' ? { line: d.lineNumber + 1 } : {}),
    });
  } else if (method === 'Network.requestWillBeSent') {
    const req = p.request as { method?: string; url?: string; postData?: string } | undefined;
    const entry: NetEntry = {
      requestId: String(p.requestId ?? ''),
      ...(typeof p.frameId === 'string' && p.frameId ? { frameId: p.frameId } : {}),
      method: req?.method ?? '',
      url: req?.url ?? '',
      resourceType: typeof p.type === 'string' ? p.type.toLowerCase() : 'other',
      status: null,
      error: null,
      at: Date.now(),
    };
    if (!sessionId && entry.resourceType === 'document' && (!host.mainFrameId || !p.frameId || p.frameId === host.mainFrameId)) {
      host.lastMainDocError = null;
    }
    if (!sessionId && entry.resourceType === 'script' && host.mainFrameId && p.frameId === host.mainFrameId) {
      entry.topScript = { epoch: host.hardNavEpoch, bytes: 0 };
    }
    host.network.push(entry);
    host.netById.set(entry.requestId, entry);
    host.emit('request', entry);
    try { host.networkTap?.onRequest(entry.requestId, entry.url, entry.method, req?.postData, entry.resourceType); } catch { /* non-blocking */ }
    if (host.network.length > 600) {
      const now = Date.now();
      host.network = host.network.filter((e) => {
        const age = now - (e.at ?? 0);
        const keep = e.done === true ? age < 8_000 : age < 60_000;
        if (!keep) host.netById.delete(e.requestId);
        return keep;
      });
      if (host.network.length > 600) {
        const dropped = host.network.splice(0, host.network.length - 400);
        for (const d of dropped) host.netById.delete(d.requestId);
      }
    }
  } else if (method === 'Network.responseReceived') {
    const id = String(p.requestId ?? '');
    const resp = p.response as { status?: number; mimeType?: string } | undefined;
    const rType = typeof p.type === 'string' ? p.type.toLowerCase() : '';
    if (!sessionId && rType === 'document' && typeof resp?.status === 'number') {
      const frameId = typeof p.frameId === 'string' ? p.frameId : '';
      if (!host.mainFrameId || !frameId || frameId === host.mainFrameId) {
        host.lastMainDocStatus = resp.status;
        host.lastMainDocError = null;
        if (typeof resp.mimeType === 'string' && resp.mimeType) {
          host.mainFrameMimeType = resp.mimeType.toLowerCase();
        }
      }
    }
    const e = host.netById.get(id);
    if (e) {
      e.status = resp?.status ?? null;
      e.respAt = Date.now();
      if (typeof resp?.mimeType === 'string') e.mime = resp.mimeType.toLowerCase();
      host.emit('response', e);
    }
    try { host.networkTap?.onResponse(id, resp?.status ?? 0, resp?.mimeType ?? ''); } catch { /* non bloquant */ }
  } else if (method === 'Network.dataReceived') {
    const e = host.netById.get(String(p.requestId ?? ''));
    if (e) e.dataAt = Date.now();
    if (e?.topScript) {
      const n = p.dataLength;
      if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) e.topScript.bytes += n;
      else delete e.topScript;
    }
  } else if (method === 'Network.loadingFinished') {
    const id = String(p.requestId ?? '');
    const e = host.netById.get(id);
    if (e) e.done = true;
    try { host.networkTap?.onFinished(id); } catch { /* non bloquant */ }
  } else if (method === 'Network.loadingFailed') {
    const id = String(p.requestId ?? '');
    const e = host.netById.get(id);
    if (
      e?.status === 204 &&
      e.resourceType === 'fetch' &&
      p.type === 'Fetch' &&
      p.canceled === true &&
      p.errorText === 'net::ERR_ABORTED' &&
      !e.done &&
      e.dataAt == null &&
      !p.blockedReason &&
      !p.corsErrorStatus
    ) {
      e.done = true;
      try { host.networkTap?.onFinished(id); } catch { /* non bloquant */ }
      return;
    }
    if (e) {
      e.error = typeof p.errorText === 'string' ? p.errorText : 'failed';
      e.done = true;
      if (
        !sessionId &&
        e.resourceType === 'document' &&
        (!host.mainFrameId || !e.frameId || e.frameId === host.mainFrameId) &&
        e.error &&
        e.error !== 'net::ERR_ABORTED'
      ) {
        host.lastMainDocError = e.error;
      }
      host.emit('requestfailed', e);
    }
    try { host.networkTap?.onFailed(id); } catch { /* non bloquant */ }
  } else if (method === 'Page.fileChooserOpened') {
    host.console.push({
      level: 'Info',
      text: '[cyclade] file chooser intercepted (no OS dialog opened) — call upload() to attach a file',
    });
    if (host.console.length > 500) host.console.shift();
    host.emit('filechooser', {
      backendNodeId: typeof p.backendNodeId === 'number' ? p.backendNodeId : undefined,
      mode: typeof p.mode === 'string' ? p.mode : undefined,
    });
  } else if (method === 'Page.javascriptDialogOpening') {
    const dialogType = typeof p.type === 'string' ? p.type : 'alert';
    const message = typeof p.message === 'string' ? p.message : '';
    const defaultPrompt = typeof p.defaultPrompt === 'string' ? p.defaultPrompt : undefined;
    if (dialogType === 'beforeunload' || !host.dialogHandler) {
      // Fail-closed default: `confirm` and `prompt` follow `host.acceptDialogs` (default `false`);
      // `beforeunload` stays accepted so navigation/close never hangs, and `alert` is purely informational.
      const accept = dialogType === 'beforeunload' || dialogType === 'alert' ? true : host.acceptDialogs;
      const promptText = dialogType === 'prompt' && accept ? (defaultPrompt ?? '') : undefined;
      const rec: DialogRecord = {
        dialogType,
        message,
        accepted: accept,
        ...(promptText !== undefined ? { promptText } : {}),
      };
      host.dialogs.push(rec);
      if (host.dialogs.length > 200) host.dialogs.shift();
      host.emit('dialog', rec);
      const params: Record<string, unknown> = { accept };
      if (promptText !== undefined) params.promptText = promptText;
      host.send('Page.handleJavaScriptDialog', params).catch(() => {});
    } else {
      const customFn = host.dialogHandler;
      // Custom handler timeout or throw MUST always fail-closed (`false`) for `confirm`/`prompt`.
      const failClosedAccept = dialogType === 'alert';
      const timeoutMs =
        typeof host.dialogTimeoutMs === 'number' && Number.isFinite(host.dialogTimeoutMs) && host.dialogTimeoutMs >= 500
          ? Math.min(180_000, Math.round(host.dialogTimeoutMs))
          : 5000;
      let dialogTimer: ReturnType<typeof setTimeout> | undefined;
      void Promise.race([
        Promise.resolve().then(() => customFn({ dialogType, message, defaultPrompt })),
        new Promise<boolean>((r) => {
          dialogTimer = setTimeout(() => r(failClosedAccept), timeoutMs);
          dialogTimer.unref?.();
        }),
      ])
        .finally(() => {
          if (dialogTimer !== undefined) clearTimeout(dialogTimer);
        })
        .catch(() => failClosedAccept)
        .then((ans) => {
          const accept = typeof ans === 'boolean' ? ans : Boolean(ans && typeof ans === 'object' && ans.accept);
          const customPrompt =
            ans && typeof ans === 'object' && typeof ans.promptText === 'string' ? ans.promptText : undefined;
          const promptText = dialogType === 'prompt' && accept ? (customPrompt ?? defaultPrompt ?? '') : undefined;
          const rec: DialogRecord = {
            dialogType,
            message,
            accepted: accept,
            ...(promptText !== undefined ? { promptText } : {}),
          };
          host.dialogs.push(rec);
          if (host.dialogs.length > 200) host.dialogs.shift();
          host.emit('dialog', rec);
          const params: Record<string, unknown> = { accept };
          if (promptText !== undefined) params.promptText = promptText;
          // Send CDP response independently so transport/already-closed errors never double-push or double-emit.
          host.send('Page.handleJavaScriptDialog', params).catch(() => {});
        });
    }
  }
}

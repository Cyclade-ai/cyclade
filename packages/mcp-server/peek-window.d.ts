export interface PeekCdpLike {
  send(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  onEvent?(listener: (method: string, params: Record<string, unknown>) => void): () => void;
}

export interface OpenNativeLoginWindowOptions {
  chromeBinary: string;
  userDataDir: string;
  url?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface OpenNativeLoginWindowResult {
  status: 'window_closed' | 'timeout' | 'launch_error' | 'aborted';
  url: string;
}

export interface OpenPeekSessionOptions {
  mode?: 'screencast' | 'commit_gate';
  reason?: string;
  detail?: string;
  timeoutMs?: number;
  chromeBinary?: string;
  launchChromeApp?: boolean;
  waitForDone?: boolean;
  signal?: AbortSignal;
}

export interface OpenPeekSessionResult {
  url: string;
  authUrl?: string;
  oneTimeToken?: string;
  status: 'open' | 'user_done' | 'approved' | 'rejected' | 'window_closed' | 'timeout' | 'aborted';
  approved: boolean;
  launchedApp: boolean;
  donePromise?: Promise<{ status: string; approved: boolean }>;
  close?: () => Promise<void>;
}

export declare function killAllPeekSessionsSync(): void;
export declare function openNativeLoginWindow(
  opts: OpenNativeLoginWindowOptions,
): Promise<OpenNativeLoginWindowResult>;
export declare function openPeekSession(
  cdp: PeekCdpLike,
  opts?: OpenPeekSessionOptions,
): Promise<OpenPeekSessionResult>;

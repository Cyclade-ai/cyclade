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
  ignoreHTTPSErrors?: boolean;
}

export interface PeekBrowserArgsOptions {
  url: string;
  userDataDir: string;
  windowSize?: string;
  chromeBinary?: string;
  ignoreHTTPSErrors?: boolean;
}

export interface OpenNativeLoginWindowResult {
  status: 'window_closed' | 'timeout' | 'launch_error' | 'aborted';
  url: string;
}

export interface OpenPeekSessionOptions {
  mode?: 'screencast' | 'commit_gate' | 'dialog_gate';
  reason?: string;
  detail?: string;
  dialogType?: 'confirm' | 'prompt';
  dialogMessage?: string;
  defaultPrompt?: string;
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
  status: 'open' | 'user_done' | 'approved' | 'rejected' | 'window_closed' | 'timeout' | 'aborted' | 'launch_error';
  approved: boolean;
  promptText?: string;
  launchedApp: boolean;
  donePromise?: Promise<{ status: string; approved: boolean; promptText?: string }>;
  close?: () => Promise<void>;
}

export declare function buildPeekBrowserArgs(opts: PeekBrowserArgsOptions): string[];
export declare function killChildTree(
  child: { pid?: number; exitCode?: number | null; kill?: (signal?: string) => boolean },
  signal?: string,
  opts?: { platform?: string; spawnSyncImpl?: (cmd: string, args: string[], options?: Record<string, unknown>) => unknown },
): void;
export declare function killAllPeekSessionsSync(): void;
export declare function openNativeLoginWindow(
  opts: OpenNativeLoginWindowOptions,
): Promise<OpenNativeLoginWindowResult>;
export declare function openPeekSession(
  cdp: PeekCdpLike,
  opts?: OpenPeekSessionOptions,
): Promise<OpenPeekSessionResult>;

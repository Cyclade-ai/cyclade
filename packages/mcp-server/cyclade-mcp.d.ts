import type { CausalTraceBuffer, CommitGateHandler, WebMcpRegistry } from '@cyclade/engine';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolCallResult {
  isError: boolean;
  content: Array<{ type: 'text'; text: string }>;
  _meta?: {
    cyclade?: {
      capture_ms: number;
      model_perception_ms: number;
      scene12: string;
      potion_loaded: boolean;
      commit_gate_blocked?: boolean;
      http_status?: number;
      anti_bot?: boolean;
      anti_bot_kind?: string;
      anti_bot_reason?: string;
    };
  };
}

export interface CycladeMcpControllerOptions {
  cdpEndpoint?: string;
  allowLocalhost?: boolean;
  allowPrivateNetwork?: boolean;
  allowedPrivateOrigins?: string[];
  ignoreHTTPSErrors?: boolean;
  captureCrops?: boolean;
  allowCommit?: boolean;
  allowCommitLocalhost?: boolean;
  allowUnsignedWebMcp?: boolean;
  trustedPublicKeys?: string[];
  commitGateUi?: boolean;
  allowWebMcpWrite?: boolean;
  locale?: string;
  timezoneId?: string;
  geolocation?: { latitude: number; longitude: number; accuracy?: number };
  proxy?: { server: string; username?: string; password?: string; bypass?: string };
  onCommitGate?: CommitGateHandler;
  webmcpDir?: string;
  overlaysDir?: string;
  notify?: (method: string, params?: Record<string, unknown>) => void;
}

export interface CycladeMcpCallOptions {
  signal?: AbortSignal;
  onGateWait?: (waiting: boolean) => void;
}

export interface CycladeMcpController {
  readonly tools: readonly McpToolDefinition[];
  readonly trace: CausalTraceBuffer;
  readonly registry: WebMcpRegistry;
  callTool(name: string, args?: Record<string, unknown>, opts?: CycladeMcpCallOptions): Promise<McpToolCallResult>;
  prewarm(): void;
  close(): Promise<void>;
}

export declare const TOOLS: readonly McpToolDefinition[];
export declare function createCycladeMcpController(options?: CycladeMcpControllerOptions): CycladeMcpController;
export declare function startStdioServer(argv?: string[]): CycladeMcpController;

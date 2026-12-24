import type { Cyclade1OnnxEngine, ControlChange, ValidationIssue, CausalTraceBuffer, CommitGateHandler, WebMcpRegistry } from '@cyclade/engine';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolCallResult {
  isError: boolean;
  content: Array<{ type: 'text'; text: string }>;
  _meta?: {
    http_policy?: { blocked: number; before_call: boolean };
    cyclade?: {
      capture_ms: number;
      model_perception_ms: number;
      model_reused?: true;
      scene12: string;
      potion_loaded: boolean;
      control_changes?: Array<{ handle: string; kind: ControlChange['kind']; reason?: ValidationIssue }>;
      control_change_count?: number;
      control_change_source?: 'action' | 'observation';
      remounted_control_changes?: Array<{ handle: string; kind: ControlChange['kind']; reason?: ValidationIssue }>;
      remounted_control_change_count?: number;
      commit_gate_blocked?: boolean;
      until_status?: 'visible' | 'already_visible' | 'timeout' | 'blocked';
      until_reads?: number;
      until_ms?: number;
      until_checks?: import('@cyclade/engine').EvidenceChecks;
      verified_fields?: number;
      invalid_fields?: number[];
      recovery_view?: true;
      http_status?: number;
      anti_bot?: boolean;
      anti_bot_kind?: string;
      anti_bot_reason?: string;
    };
  };
}

export interface CycladeMcpControllerOptions {
  /** Additional origin-scoped confirmations configured by the host. */
  reviewActions?: readonly import('@cyclade/engine').ActionReview[];
  /** Host-only browser-wide HTTP(S) policy for locally launched Chromium. */
  httpPolicy?: import('@cyclade/engine').HttpPolicy;
  /** Optional caller-owned model for trusted, same-process controllers. Dispose after every controller closes. */
  engine?: Cyclade1OnnxEngine;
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
  /** Read the invisible text layer of scanned PDF pages. Nobody sees this text: it can differ from the scan. */
  allowInvisibleOcr?: boolean;
  /** Print the hidden name of a textless icon, marked "unverified". A site can write anything there. */
  showUnverifiedIconNames?: boolean;
  locale?: string;
  timezoneId?: string;
  geolocation?: { latitude: number; longitude: number; accuracy?: number };
  proxy?: { server: string; username?: string; password?: string; bypass?: string };
  onCommitGate?: CommitGateHandler;
  /** Optional host-side callback for native JS `confirm()` / `prompt()` dialogs (never controlled by LLM arguments). */
  onDialog?: (dialog: {
    dialogType: string;
    message: string;
    defaultPrompt?: string;
    url: string;
  }) => boolean | { accept: boolean; promptText?: string } | Promise<boolean | { accept: boolean; promptText?: string }>;
  downloadDir?: string;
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

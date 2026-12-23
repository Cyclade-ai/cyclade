export declare const DEFAULT_HF_REPO: string;
export declare const DEFAULT_HF_ENDPOINT: string;
export declare const DEFAULT_HF_REVISION: string;

export interface ModelArtifactSpec {
  relPath: string;
  required: boolean;
}

export declare const DEFAULT_MODEL_ARTIFACTS: readonly ModelArtifactSpec[];

export interface HeadersLike {
  get(name: string): string | null;
}

export interface DownloadAndVerifyOptions {
  expectedSha256?: string;
  token?: string;
  force?: boolean;
  allowUnverified?: boolean;
  timeoutMs?: number;
}

export interface DownloadAndVerifyResult {
  status: 'cached' | 'downloaded' | 'not_found';
  path: string;
  url?: string;
  httpStatus?: number;
  sha256?: string;
  verified?: boolean;
  verifiedBy?: string;
  bytes?: number;
}

export interface VerifiedLocalFile {
  relPath: string;
  present: boolean;
  required: boolean;
  bytes?: number;
  sha256?: string;
  expectedSha256?: string;
  verified: boolean;
  mismatch?: boolean;
}

export interface VerifyLocalModelsResult {
  ok: boolean;
  modelsDir: string;
  manifestUsed?: string;
  error?: string;
  files: VerifiedLocalFile[];
}

export interface ModelManifestFileEntry {
  path: string;
  sha256: string;
  bytes: number;
  required: boolean;
}

export interface CycladeModelManifest {
  schemaVersion: string;
  model: string;
  license: string;
  tokenizerLicense: string;
  generatedAt: string;
  files: ModelManifestFileEntry[];
}

export interface PullCycladeModelsOptions {
  dest: string;
  endpoint?: string;
  repo?: string;
  revision?: string;
  token?: string;
  manifest?: string;
  sha256?: string;
  force?: boolean;
  dryRun?: boolean;
  allowUnverified?: boolean;
}

export interface PullCycladeModelsResult {
  ok: boolean;
  dryRun: boolean;
  endpoint: string;
  repo: string;
  revision: string;
  modelsDir: string;
  files: Array<Record<string, unknown>>;
}

export declare function sha256File(filePath: string): Promise<string>;
export declare function extractSha256FromHeaders(headers: HeadersLike | null | undefined): string | null;
export declare function isTrustedHfTokenTarget(urlStr: string): boolean;
export declare function assertSafeRelPath(relPath: string): string;
export declare function buildArtifactUrl(opts: {
  endpoint?: string;
  repo?: string;
  revision?: string;
  relPath: string;
}): string;
export declare function downloadAndVerifyFile(
  url: string,
  destPath: string,
  opts?: DownloadAndVerifyOptions,
): Promise<DownloadAndVerifyResult>;
export declare function verifyLocalModels(
  modelsDir: string,
  opts?: { sha256?: string; manifest?: string },
): Promise<VerifyLocalModelsResult>;
export declare function defaultVersionedModelsDir(baseModelsDir: string, revision?: string): string;
export declare function resolveModelsDirWithLegacyFallback(
  baseModelsDir: string,
  opts?: { revision?: string; manifest?: string; sha256?: string },
): Promise<{
  dir: string;
  check: VerifyLocalModelsResult;
  legacyFallback: boolean;
  legacyCheck?: VerifyLocalModelsResult;
}>;
export declare function buildModelManifest(
  modelsDir: string,
  opts?: { model?: string; outPath?: string },
): Promise<CycladeModelManifest>;
export declare function pullCycladeModels(opts: PullCycladeModelsOptions): Promise<PullCycladeModelsResult>;

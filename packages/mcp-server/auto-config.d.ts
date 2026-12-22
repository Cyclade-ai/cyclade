export type AiClientConfigFormat = 'json' | 'toml-table' | 'toml-array';

export interface AiClientSpec {
  id: string;
  name: string;
  format: AiClientConfigFormat;
  rootKey?: string;
  entryType?: string;
  configPath: string;
  detectDir: string;
}

export interface DetectedAiClient extends AiClientSpec {
  installed: boolean;
  configured: boolean;
  parseError?: string;
}

export interface AiClientMatrixOptions {
  platform?: string;
  appData?: string;
}

export interface DetectAiClientsOptions extends AiClientMatrixOptions {
  homeDir?: string;
}

export interface ConfigureAiClientOptions {
  nodePath: string;
  cliPath: string;
  apply?: boolean;
  preserveExisting?: boolean;
  chromiumPath?: string;
  maxThreads?: string;
  version?: string;
  cycladeHome?: string;
  mcpArgs?: string[];
  platform?: string;
}

export interface ConfigureAiClientResult {
  id: string;
  name: string;
  configPath: string;
  action: 'preview' | 'written' | 'already_present' | 'error';
  entry?: {
    type?: string;
    transport?: 'stdio';
    command: string;
    args: string[];
    env?: Record<string, string>;
  };
  backupPath?: string | null;
  error?: string;
}

export declare function tomlBasicString(value: string): string;
export declare function parseJsonc(rawText: string): Record<string, unknown>;
export declare function getAiClientMatrix(homeDir?: string, opts?: AiClientMatrixOptions): AiClientSpec[];
export declare function detectInstalledAiClients(opts?: DetectAiClientsOptions): DetectedAiClient[];
export declare function buildCommandEntry(
  client: Partial<Pick<AiClientSpec, 'entryType' | 'format'>>,
  options: ConfigureAiClientOptions,
): NonNullable<ConfigureAiClientResult['entry']>;
export declare function configureAiClient(
  client: AiClientSpec,
  options: ConfigureAiClientOptions,
): ConfigureAiClientResult;

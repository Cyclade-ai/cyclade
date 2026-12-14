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

export interface ConfigureAiClientOptions {
  nodePath: string;
  cliPath: string;
  apply?: boolean;
  cycladeHome?: string;
  mcpArgs?: string[];
}

export interface ConfigureAiClientResult {
  id: string;
  name: string;
  configPath: string;
  action: 'preview' | 'written' | 'already_present' | 'error';
  entry?: {
    type?: string;
    command: string;
    args: string[];
    env?: Record<string, string>;
  };
  backupPath?: string | null;
  error?: string;
}

export declare function parseJsonc(rawText: string): Record<string, unknown>;
export declare function getAiClientMatrix(homeDir?: string): AiClientSpec[];
export declare function detectInstalledAiClients(opts?: { homeDir?: string }): DetectedAiClient[];
export declare function configureAiClient(
  client: AiClientSpec,
  options: ConfigureAiClientOptions,
): ConfigureAiClientResult;

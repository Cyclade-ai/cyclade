/**
 * Backward-compatible entrypoint for `@playwright/mcp@0.0.86`.
 * Delegates 100% directly to the pure, zero-hardcoding `generic_mcp_runner.mjs`
 * native Anthropic `tool_use` agent loop on `claude-haiku-5-5`.
 */
import './generic_mcp_runner.mjs';

/**
 * Permanent CI Live E2E Regression Guard — Field-Test, Lifecycle Leak Guard & Security Hardening Suites.
 * Re-exports the live Chromium/MCP/CLI regression & adversarial suites into `pnpm test:e2e`.
 */

import '../redteam/dec14-field-repro.e2e.test';
import '../redteam/wave2-contracts.e2e.test';
import '../redteam/wave5-blind-findings.e2e.test';
import '../redteam/security-codeql-closure.e2e.test';
import '../redteam/enterprise-intranet-ssrf.e2e.test';

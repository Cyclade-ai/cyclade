/**
 * Permanent CI Unit Regression Guard — Field-Test, Contract & Security Hardening Suites.
 * Re-exports the deterministic unit regression & adversarial security suites into `pnpm test`.
 */

import '../redteam/dec14-field-repro.unit.test';
import '../redteam/wave2-contracts.unit.test';
import '../redteam/wave5-blind-findings.unit.test';
import '../redteam/security-codeql-closure.unit.test';
import '../redteam/enterprise-intranet-ssrf.unit.test';
import '../redteam/windows-edge-compat.unit.test';

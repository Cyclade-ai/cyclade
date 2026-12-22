# Security Policy

Security is a first-class architectural primitive in **Cyclade** — not an afterthought.

## Security Model & Non-Negotiable Guarantees

Cyclade enforces four defense-in-depth boundaries by default (`secure-by-default`):

1. **Perceptual Parity (Optical Anti-IPI)**: `Retina` strips invisible Unicode steganography, hidden CSS/DOM traps, occluded elements behind higher paint layers, and pixel-camouflaged text before any text reaches `Cyclade-1` or `Cyclade-1D`.
2. **Host-Enforced Hardware Commit Gate**: `Cyclade-1` classifies irreversible commitments (`COMMIT_ACTION` / `COMMIT_CTA`) across clicks and keyboard form submissions. The MCP server **never** exposes `confirm_commit` to the LLM; commits can only be authorized out-of-band by the host (`--allow-commit`, `--commit-gate-ui` in a local CSPRNG-authenticated Peek window outside third-party DOM, or programmatic `onCommitGate`).
3. **Origin Confinement & Anti-SSRF**: `CycladePage` blocks `file://`, `chrome://`, `javascript:`, private/loopback networks (unless explicitly relaxed by the host via `--allow-localhost`, `--allow-private-origins`, or `--allow-private-network`), and enforces `origins[]` confinement for `.webmcp` execution.
4. **Zero-Trust `.webmcp` Format**: Declarative `.webmcp` files forbid executable JavaScript, CSS/XPath selectors, and literal secrets (all credentials use `{{secret:<alias>}}` resolved outside the file), and carry SHA-256 integrity hashes.

## Supported Versions

| Version | Supported |
| :--- | :---: |
| `main` / `1.x` | Yes |
| `< 1.0` prototypes | No |

## Reporting a Vulnerability

**Please do NOT report security vulnerabilities via public GitHub issues.**

If you discover a bypass of:
- Perceptual Parity / Optical Anti-IPI (hidden prompt injection reaching `Cyclade-1D`),
- Hardware Commit Gate (irreversible click or submit bypassing host authorization),
- SSRF / local file read / origin confinement escape,
- `.webmcp` validator bypass (code execution or secret leakage), or
- Local Peek/Commit Gate authentication token bypass,

please report it privately via [GitHub Private Vulnerability Reporting](https://github.com/Cyclade-ai/cyclade/security/advisories/new) or by emailing **security@cyclade.ai** with:
- A concise description of the vulnerability and security impact,
- Minimal reproduction steps or HTML/script PoC,
- Affected commit SHA / package version.

### Response Timeline

- **Acknowledgement**: within 48 hours.
- **Triage & severity assessment**: within 5 business days.
- **Remediation & coordinated disclosure**: target fix within 14 days for Critical/High issues, with credit to the reporter upon request.

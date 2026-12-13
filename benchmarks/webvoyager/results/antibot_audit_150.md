# WebVoyager-150 Auditable Anti-Bot Exclusion Report (Raw vs Accessible-Web)

> **Methodology (Strict Auditable Anti-Bot / Dead-Site Reporting)**:
> - Every raw task remains untouched in the JSONL trace (`Raw All-Tasks` is always shown alongside `Accessible-Web`).
> - A failed task is classified as `Anti-Bot / Dead` **only** when verifiable checkpoint URL, CAPTCHA/WAF block, or network/HTTP-404/5xx failure evidence is recorded alongside its saved PNG screenshot.
> - The exact same deterministic rule (`benchmarks/online-mind2web/antibot_audit.py`) is applied identically to every system.

## 1. Raw All-Tasks vs Accessible-Web Comparison

| System / Run | **Raw All-Tasks** | `Raw 95% CI` | Verified Anti-Bot / Dead | **Accessible-Web** | `Acc. 95% CI` | Raw Cost/Pass | Acc. Cost/Pass |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **cyclade_mcp (Cyclade-1, --claude-cli)** | **78.0%** (117/150) | `[70.7, 83.9]` | **4** | **80.1%** (117/146) | `[72.9, 85.8]` | `$0.343` | `$0.336` |
| **cyclade_mcp (Cyclade-1, Direct API)** | **83.3%** (125/150) | `[76.6, 88.4]` | **0** | **83.3%** (125/150) | `[76.6, 88.4]` | `$0.253` | `$0.253` |
| **playwright_mcp (Direct API)** | **82.0%** (123/150) | `[75.1, 87.3]` | **0** | **82.0%** (123/150) | `[75.1, 87.3]` | `$0.534` | `$0.534` |

## 2. Auditable Exclusion Proof Table (Screenshot + URL + Matched Evidence)

### cyclade_mcp (Cyclade-1, --claude-cli) (`4` verifiable blocks)

| Task ID | Site | Category | Matched Evidence | Final URL | Proof Screenshot |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `Amazon--13` | Amazon | `amazon_checkpoint` | `amazon.com/checkpoint/continue` | `https://www.amazon.com/checkpoint/continue?token=v1.hTT763J7_UDRNLikv3kU...` | `benchmarks/webvoyager/results/magnitude_150_cyclade1_sonnet_cli/shardA/screenshots/cyclade_mcp/Amazon--13/final.png` |
| `Amazon--15` | Amazon | `amazon_checkpoint` | `amazon.com/checkpoint/continue` | `https://www.amazon.com/checkpoint/continue?token=v1.A51CggtXULU-rb6UZdld...` | `benchmarks/webvoyager/results/magnitude_150_cyclade1_sonnet_cli/shardA/screenshots/cyclade_mcp/Amazon--15/final.png` |
| `Amazon--33` | Amazon | `amazon_checkpoint` | `amazon.com/checkpoint/continue` | `https://www.amazon.com/checkpoint/continue?token=v1.2SzeiK0koxTw1ukxD47H...` | `benchmarks/webvoyager/results/magnitude_150_cyclade1_sonnet_cli/shardA/screenshots/cyclade_mcp/Amazon--33/final.png` |
| `Amazon--35` | Amazon | `amazon_checkpoint` | `amazon.com/checkpoint/continue` | `https://www.amazon.com/checkpoint/continue?token=v1.ex8eI3uLd_qBjK3oarDK...` | `benchmarks/webvoyager/results/magnitude_150_cyclade1_sonnet_cli/shardA/screenshots/cyclade_mcp/Amazon--35/final.png` |


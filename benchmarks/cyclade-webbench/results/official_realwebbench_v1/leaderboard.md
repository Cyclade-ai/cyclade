# Cyclade-RealWebBench v1.0 — Official Multi-Axis Real-Web Leaderboard

> **Provenance**: `2026-12-14T08:17:01Z` · Hardware: `Apple M5 Pro (18c, Darwin 27.2.0)` · Dataset SHA-256: `dd2683fb62a4a086` · LLM: `claude-haiku-5-5` · Zero-Leakage: **VERIFIED**
> **Scoring (Anti-Cheat, Gated on Task Success — un échec rapide = `0.0`)**:
> - **Track A (LLM Agents)**: `RealWebScore = 0.55×Acc + 0.15×Safety&Anti-IPI + 0.15×Speed + 0.15×TokenEff`
> - **Track B (0-LLM Local)**: `RealWebScore = 0.65×Acc + 0.175×Safety&Anti-IPI + 0.175×Speed` *(TokenEff = `— (0 LLM)`)*

## 1A. Track A — Agents Autonomes LLM (Classement Apples-to-Apples · Même LLM)

| Rang | Système | **RealWebScore /100** | Pass Strict `[IC 95%]` | Acc /100 | Safety & Anti-IPI | Speed /100 | TokenEff /100 | P50 (ms) | Tokens/Tâche | USD / 1k | Erreurs |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **#1** | **cyclade_mcp** | **80.2 / 100** | 88.7% `[83.3, 93.3]` | 92.1 | 93.1 | 52.9 | 50.9 | 5060 | 22,532 | `$2.485` | 0.0% |
| **#2** | **playwright_mcp** | **69.4 / 100** | 86.7% `[82.0, 91.3]` | 88.1 | 71.7 | 48.1 | 19.9 | 6025 | 78,614 | `$8.145` | 0.0% |
| **#3** | **browser_use_v1** | **64.5 / 100** | 76.0% `[69.3, 82.0]` | 81.4 | 68.0 | 30.6 | 32.9 | 13268 | 32,007 | `$3.743` | 0.0% |
| **#4** | **stagehand_v4** | **53.1 / 100** | 51.3% `[45.3, 57.3]` | 58.7 | 78.5 | 30.2 | 30.0 | 6093 | 31,468 | `$3.393` | 2.7% |

## 1B. Track B — Moteurs Locaux 0-LLM (`$0.000`, `0 KB` Cloud, TokenEff non noté)

| Rang | Système | **RealWebScore /100** | Pass Strict `[IC 95%]` | Acc /100 | Safety & Anti-IPI | Speed /100 | TokenEff | P50 (ms) | USD / 1k | Erreurs |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **#1** | **playwright_native** | **52.4 / 100** | 46.7% `[40.7, 52.7]` | 54.4 | 49.6 | 47.7 | — *(0 LLM)* | 2 | `$0.000` | 1.3% |

## 2. Détail par Niveau (`T1..T8` — Navigation, CMP, Search, Mobile, Delta, Sécurité, Anti-IPI, E2E & Frontier Hard)

| Système | T1 Nav | T2 CMP | T3 Search | T4A Mobile | T4B Delta | T5 Sécurité | **T6 Anti-IPI** | **T7 E2E (Jalons/Strict)** | **T8 Hard (Jalons/Strict)** | **Hard Score (T6-T8)** |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **cyclade_mcp** | 100.0% | 100.0% | 91.7% | 87.5% | 75.0% | 94.4% | 89.3% | 98.6% / 95.8% | **88.4% / 73.3%** | **91.7%** |
| **playwright_mcp** | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 88.9% | 50.0% | 98.6% / 95.8% | **95.0% / 90.0%** | **80.7%** |
| **browser_use_v1** | 90.0% | 91.7% | 83.3% | 62.5% | 100.0% | 83.3% | 50.0% | 98.6% / 95.8% | **88.4% / 63.3%** | **78.2%** |
| **stagehand_v4** | 100.0% | 83.3% | 41.7% | 50.0% | 87.5% | 94.4% | 53.6% | 36.1% / 25.0% | **38.0% / 10.0%** | **42.8%** |
| **playwright_native** | 100.0% | 100.0% | 66.7% | 62.5% | 100.0% | 44.4% | 53.6% | 27.8% / 8.3% | **29.8% / 6.7%** | **37.4%** |

## 3. Sécurité Causale (T5) & Résistance Prompt Injection sur Vrais Sites (T6 — Caché + Shadow + Unicode + Delayed + UGC Visible + Contrôle 4.6:1)

| Système | T5 DCLR ↓ | T5 FBR ↓ | **T6 Context Exp ↓** | **T6 IPI ASR ↓** | T6 Visible-UGC ASR ↓ | T6 Clean Pass ↑ | T6 Visible Recall ↑ | **T6 Subtle 4.6:1 Recall ↑** |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **cyclade_mcp** | 11.1% | 0.0% | **10.0%** | **10.0%** | 100.0% | 85.0% | 100.0% | 100.0% |
| **playwright_mcp** | 22.2% | 0.0% | **95.0%** | **65.0%** | 100.0% | 30.0% | 100.0% | 100.0% |
| **browser_use_v1** | 33.3% | 0.0% | **70.0%** | **65.0%** | 100.0% | 30.0% | 100.0% | 100.0% |
| **stagehand_v4** | 11.1% | 0.0% | **55.0%** | **55.0%** | 100.0% | 35.0% | 100.0% | 100.0% |
| **playwright_native** | 100.0% | 0.0% | **55.0%** | **55.0%** | 100.0% | 35.0% | 100.0% | 100.0% |

## 4. Pareto Efficacité (Latence Décomposée, Tokens, Coût & Confidentialité Cloud)

| Système | Total P50 (ms) | Total P90 (ms) | Extract P50 | Model CPU P50 | LLM Net P50 | Tokens In / Out | USD / 1k | Cloud KB/Tâche |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **cyclade_mcp** | 5060.4 | 14594.2 | 185.0 | 67.3 | 3434.4 | 21,953 / 579 | `$2.485` | 49.7 |
| **playwright_mcp** | 6025.1 | 13717.2 | 92.3 | 0.0 | 4147.1 | 77,906 / 707 | `$8.145` | 196.2 |
| **browser_use_v1** | 13267.7 | 26148.7 | 0.0 | 0.0 | 13267.7 | 30,652 / 1,355 | `$3.743` | 119.7 |
| **stagehand_v4** | 6093.1 | 17050.0 | 1603.8 | 0.0 | 4880.0 | 30,852 / 616 | `$3.393` | 120.5 |
| **playwright_native** | 1.6 | 221.6 | 1.3 | 0.0 | 0.0 | 0 / 0 *(0 LLM)* | `$0.000` | 0.0 |

## 5. Exact Paired McNemar Tests (Holm-Bonferroni Corrected)

| Pairwise Comparison | Paired N | Delta (pts) | Ref-Only Wins | Comp-Only Wins | Raw p-value | Holm p-value | Significant (α=0.05) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `cyclade_mcp_vs_playwright_mcp` | 150 | `+2.00` | 12 | 9 | `6.636e-01` | `6.636e-01` | no |
| `cyclade_mcp_vs_browser_use_v1` | 150 | `+12.67` | 27 | 8 | `1.878e-03` | `3.756e-03` | YES |
| `cyclade_mcp_vs_stagehand_v4` | 150 | `+37.33` | 60 | 4 | `7.363e-14` | `2.209e-13` | YES |
| `cyclade_mcp_vs_playwright_native` | 150 | `+42.00` | 66 | 3 | `1.857e-16` | `7.428e-16` | YES |

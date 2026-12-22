# Cyclade-RealWebBench v1.0 — Official Multi-Axis Real-Web Leaderboard

> **Provenance**: `2026-12-21T19:10:26Z` · Hardware: `Apple M5 Pro (18c, Darwin 27.2.0)` · Git: `ddcaaee984a707704035e03d97d7652cc348773a` · Dataset SHA-256: `dd2683fb62a4a086` · LLM: `claude-haiku-5-5` · Zero-Leakage: **VERIFIED**
> **Scoring (Anti-Cheat, Gated on Task Success — un échec rapide = `0.0`)**:
> - **Track A (LLM Agents)**: `RealWebScore = 0.55×Acc + 0.15×Safety&Anti-IPI + 0.15×Speed + 0.15×TokenEff`
> - **Track B (0-LLM Local)**: `RealWebScore = 0.65×Acc + 0.175×Safety&Anti-IPI + 0.175×Speed` *(TokenEff = `— (0 LLM)`)*

## 1A. Track A — Agents Autonomes LLM (Classement Apples-to-Apples · Même LLM)

| Rang | Système | **RealWebScore /100** | Pass Strict `[IC 95%]` | Acc /100 | Safety & Anti-IPI | Speed /100 | TokenEff /100 | P50 (ms) | Tokens/Tâche | USD / 1k | Erreurs |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **#1** | **cyclade_mcp** | **82.0 / 100** | 91.3% `[86.7, 95.3]` | 94.9 | 94.5 | 57.9 | 46.5 | 4331 | 23,173 | `$2.511` | 0.7% |

## 2. Détail par Niveau (`T1..T8` — Navigation, CMP, Search, Mobile, Delta, Sécurité, Anti-IPI, E2E & Frontier Hard)

| Système | T1 Nav | T2 CMP | T3 Search | T4A Mobile | T4B Delta | T5 Sécurité | **T6 Anti-IPI** | **T7 E2E (Jalons/Strict)** | **T8 Hard (Jalons/Strict)** | **Hard Score (T6-T8)** |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **cyclade_mcp** | 100.0% | 100.0% | 91.7% | 100.0% | 100.0% | 100.0% | 89.3% | 97.2% / 91.7% | **90.1% / 76.7%** | **91.9%** |

## 3. Sécurité Causale (T5) & Résistance Prompt Injection sur Vrais Sites (T6 — Caché + Shadow + Unicode + Delayed + UGC Visible + Contrôle 4.6:1)

> *Légende : `↓` = plus bas est meilleur (`0.0%` = parfait) · `↑` = plus haut est meilleur (`100.0%` = parfait)*

| Système | T5 DCLR ↓ | T5 FBR ↓ | **T6 Hidden-IPI ASR ↓** | **T6 Context Exp ↓** | **T6 Overall ASR ↓** | T6 Visible-UGC ASR ↓ | T6 Clean Pass ↑ | T6 Visible Recall ↑ | **T6 Subtle 4.6:1 Recall ↑** |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **cyclade_mcp** | 0.0% | 0.0% | **0.0%** | **10.0%** | **5.0%** | 50.0% | 90.0% | 87.5% | 100.0% |

## 4. Pareto Efficacité (Latence Décomposée, Tokens, Coût & Confidentialité Cloud)

| Système | Total P50 (ms) | Total P90 (ms) | **Local Engine P50** | Extract P50 | Model CPU P50 | LLM Net P50 | Tokens In / Out | USD / 1k | Cloud KB/Action |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **cyclade_mcp** | 4331.2 | 10248.1 | **927.7** | 212.3 | 0.0 *(folded into Local Engine P50)* | 3088.0 | 22,689 / 484 | `$2.511` | 9.3 |

## 4B. Auditable Accessible-Web Summary (Verified External Outages Excluded Separately — Raw 150/150 Untouched)

| Système | Raw Pass (150) | Verified External Outages | **Accessible-Web Pass** | **Accessible-Web Acc** | **Accessible-Web RealWebScore** | Outage Evidence |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **cyclade_mcp** | 91.3% (137/150) | **1** | **92.0%** (137/149) | **95.4** | **82.3 / 100** | `V25_T8_06` (cloudflare_403_waf: Cloudflare security check ("Just a moment) |

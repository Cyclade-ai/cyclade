---
language:
  - multilingual
  - en
  - fr
  - de
  - es
  - ja
  - zh
  - ko
  - pt
  - it
  - nl
license: apache-2.0
library_name: onnxruntime
datasets:
  - Cyclade-AI/cyclade-realwebbench-v1
tags:
  - web-agent
  - web-agents
  - browser-agent
  - browser-automation
  - ai-agents
  - computer-use
  - gui-agent
  - mcp
  - mcp-server
  - model-context-protocol
  - webmcp
  - multimodal
  - onnx
  - onnxruntime
  - int8
  - quantized
  - cpu
  - local-ai
  - edge-ai
  - prompt-injection
  - ai-security
  - cdp
  - dom
  - cyclade
---

# Model Card for Cyclade-1 (`v1.0.0`)

![Cyclade-1 — The Web Wasn't Built for AI. Cyclade Translates It.](./docs/assets/01-hero-cyclade.png)

**Cyclade-1** is a compact (`28.4M` learned weights · `29.7 MiB` INT8 ONNX · `57.3 MiB` full runtime pack with `potion101_32k`) **tri-modal, spatio-temporal, and causal web perception model** designed to run **100% locally on CPU** via `onnxruntime-node` / `onnxruntime` — with zero GPU requirement and zero screenshots sent to external cloud APIs.

It powers the **`@cyclade/engine`** TypeScript SDK and **`@cyclade/mcp`** server, projecting live 2D browser viewports (Light DOM, open/closed Shadow DOM, same-origin iframes, and cross-origin OOPIFs) into compact, prompt-cache-stable **`Cyclade-1D`** representations, providing pre-action risk signals for the host-enforced **Hardware Commit Gate**, and computing 128-D self-healing structural embeddings (`anchor128`) for declarative **`.webmcp`** replay at zero LLM tokens.

---

## 1. Model Details

| Field | Specification |
| :--- | :--- |
| **Model Name** | `Cyclade-1` (`cyclade-1-int8.onnx`) |
| **Release Version** | `v1.0.0` (December 2026) |
| **Parameters / Size** | **`28.4M` learned weights** (`28,441,753` PyTorch weights; `28,399,769` ONNX learned weights + `88,436` INT8 `*_scale`/`*_zero_point` quantization metadata = `28,488,205` ONNX initializers) → **`29.7 MiB`** (`31,125,019` bytes) INT8 ONNX (`57.3 MiB` full pack with `potion101_32k`; opset 17, `0` Scatter ops) |
| **CPU Latency (`N=128`, Apple M5 Pro)** | **`10.86 ms`** ONNX (4t) · **`13.14 ms`** (2t) · `~95–250 ms` end-to-end `observe()` |
| **Runtime Engines** | Local CPU (`onnxruntime-node` / `onnxruntime` — Apple Silicon NEON, x86 AVX2/AVX-512) |
| **Model & Engine License** | **Apache License, Version 2.0** ([LICENSE](./LICENSE)) |
| **Tokenizer Attribution** | `potion101_32k` derived from [`minishlab/potion-multilingual-128M`](https://huggingface.co/minishlab/potion-multilingual-128M) (**MIT License**, see [NOTICE](./NOTICE)) |
| **Benchmark Dataset License** | **CC-BY-4.0** (datasets/results) & **Apache-2.0** (code) — see [benchmarks/LICENSE](./benchmarks/LICENSE) |
| **Release Manifest** | [`MODEL_MANIFEST.json`](./MODEL_MANIFEST.json) (cryptographic per-file SHA-256 verification) |

---

## 2. Architecture & Tensor Contract

![2D Web Chaos → 1D Human Vision](./docs/assets/07-2d-to-1d-perception.png)

Cyclade-1 unifies **static (`t=0`)** and **spatio-temporal (`t−1 → t`)** perception inside a single Scatter-free ONNX opset-17 graph (`18` inputs, `13` outputs):

### 2.1 Tri-Modal + Temporal Encoders
1. **LayoutNG Physics & Live DOM State (`192-D` node, `32-D` edge)**:
   - Encodes geometry, z-plane/occlusion cues, computed visual signals, and live W3C/DOM states via `QATLinear` + `RMSNorm` + `SwiGLU` (`d_model = 384`).
   - Operates on dense padded `K = 12` spatial neighborhoods (`nbr_idx`, `nbr_mask`, `nbr_edge_feat`) plus explicit relational edges (`edge_src`, `edge_dst`, `edge_feat`) with **zero `ScatterND`/`ScatterElements` operators**.
2. **Foveal Micro-Vision (`RepFoveal-32`)**:
   - Structurally reparameterized single-branch `3×3` RepVGG micro-CNN (`channels = 32, 64, 128, 256`) over up to `M <= 96` foveal `32×32×3` RGB crops (`crop_pixels`) of key interactive/ambiguous elements, gathered by `node_to_crop_slot`.
3. **Multilingual Subword Text (`potion101_32k`) & Domain-Free URL Path**:
   - Static 256-D embeddings (`vocab_size = 32,768`, 5 semantic field slots: `PAD`, `text`, `placeholder`, `ariaLabel`, `liveValue/domName`, up to `16` tokens/node) plus `8` domain-free structural URL path/query-key tokens (`url_path_tokens`) so `scene12` never memorizes website hostnames.
4. **Backbone & `CrossTimeMagno`**:
   - **Gated Tri-Modal Fusion** (`d_model = 384`) → **8-layer Alternating Local Edge-GAT (`K=12`) + Global Spatial Transformer** (`n_heads = 8`, `head_dim = 48`, continuous 2D-RoPE `(cx, logDocY)`, 6-term Gestalt/Z-Plane relative bias, QK-Norm, `ffn_hidden = 1024`).
   - **2-layer `CrossTimeMagno`** (`ffn_hidden = 512`): attends current frame latents against previous frame spatial latents (`h_spatial` emitted via output slot `h_temporal`) conditioned on `has_prev`, `prev_action_kind`, and `prev_target_idx`.

### 2.2 Outputs (`13` ONNX Outputs — 10 Native Heads + Representations)

| Output Tensor | Shape | Semantic Role |
| :--- | :--- | :--- |
| `role40_logits` | `[1, N, 40]` | 40 fine-grained UI element roles (`PRIMARY_CTA`, `COMMIT_CTA`, `SEARCH_INPUT`, `ALERT_ERROR`, `OBSTACLE_EXIT`, `PRICE_VALUE`, `FILE_UPLOAD`, `FILTER_GROUP`, etc.) |
| `scene12_logits` | `[1, 12]` | 12 page archetypes (`SEARCH_RESULTS`, `PRODUCT_DETAIL`, `FORM_WIZARD`, `ARTICLE_DOC`, `DASHBOARD_TABLE`, `HOME_PORTAL`, `LOGIN_WALL`, `MEDIA_GALLERY`, `CHECKOUT_PAYMENT`, `SETTINGS_ACCOUNT`, `CALENDAR_BOOKING`, `INBOX_FEED`) |
| `region8_logits` | `[1, N, 8]` | 8 spatial layout regions (`OVERLAY`, `POPOVER`, `TOP_BAR`, `LEFT_RAIL`, `MAIN_STAGE`, `RIGHT_RAIL`, `BOTTOM_BAR`, `PANEL`) |
| `parent2d_logits` | `[1, N, N+1]` | 2D hierarchical parent pointer (`N` = root) for card/group assembly |
| `reading_score` | `[1, N]` | Human reading-order salience for `Cyclade-1D` ordering & landmark ranking |
| `state12_logits` | `[1, N, 12]` | 12 live DOM & visual states (`filled`, `dirty`, `valid`, `invalid`, `disabled_dom`, `disabled_visual`, `selected`, `checked`, `expanded`, `focused`, `required`, `loading`) |
| `edge10_logits` | `[1, E, 10]` | 10 directed inter-node edges (`HEADS_GROUP`, `LABELS_CONTROL`, `ERROR_OF_CONTROL`, `SAME_ENTITY`, `MEDIA_OF_CARD`, `TEXT_OF_SECTION`, `VALUE_OF_LABEL`, `ENABLES_CONTROL`, `REVEALS_CONTROL`, `CONTROLS_TARGET`) |
| `causal8_logits` | `[1, N, 8]` | 8 pre-action causal outcomes (`NO_EFFECT`, `NAVIGATE`, `MUTATE_IN_PAGE`, `OPEN_OVERLAY`, `DISMISS_OVERLAY`, `COMMIT_ACTION`, `UNLOCKS_CONTROLS`, `REVEALS_FIELDS`) |
| `delta8_logits` | `[1, N, 8]` | 8 `t−1 → t` temporal transition classes (`UNCHANGED`, `FIELD_FILLED`, `VALUE_REFORMATTED`, `STATE_UNLOCKED`, `STATE_LOCKED`, `ERROR_APPEARED`, `ERROR_CLEARED`, `NODE_REVEALED`) |
| `anchor128` | `[1, N, 128]` | L2-normalized 128-D self-healing embeddings for `.webmcp` Speed 2 replay |
| `icon_align256` | `[1, N, 256]` | 256-D vision↔text alignment space for zero-shot multilingual textless icon matching |
| `h_temporal` | `[1, N, 384]` | Clean spatial latent (`h_spatial`) passed as `prev_h` on step `t+1` (eliminates multi-step temporal drift) |
| `web_tokens` | `[1, 16, 384]` | Compact 16-token global frame summary for temporal change/no-op detection |

---

## 3. Tokenizer & Verified Release Bundle (`potion101_32k`)

Cyclade-1 uses a compact 32,768-ID multilingual SentencePiece Unigram vocabulary (`potion101_32k`, 101 languages) derived from `minishlab/potion-multilingual-128M` (MIT):

- **Runtime Vocabulary Format (`potion101_32k/potion101_vocab.json`)**: `potion101-unigram-v1`, packing each reachable SentencePiece piece, quantized log-probability (`score_scale = 1000`), and compact ID (`1 = [UNK]`, `2..32767 = vocab`) into a single 30-bit integer.
- **Exact Python ↔ Node.js Parity**: Both Python and `@cyclade/engine` (`Potion101JsTokenizer`) run identical `nmt_nfkc` normalization, ASCII punctuation wrapping, metaspace prefixing (`▁`), and codepoint-safe Unigram Viterbi dynamic programming — verified to **100.0% exact token-ID parity** across multilingual fixture strings (EN/FR/DE/ES/JA/ZH/KO/AR/RU/HI/TH/HE/PT/IT/NL + emojis + URLs).
- **Zero-Shot Icon Matrix (`potion101_32k/potion101_32k.safetensors`)**: FP16 `[32768, 256]` static embedding matrix paired with `icon_prototypes.json` (36 concepts) for `icon_align256` lookup.

### Distribution Bundle Checksums ([`MODEL_MANIFEST.json`](./MODEL_MANIFEST.json))

Every official release ships with a cryptographic manifest verified fail-closed by `cyclade pull` (atomic write, `chmod 0644`):

| File | Required | Size | SHA-256 (`v1.0.0`) |
| :--- | :---: | :---: | :--- |
| `cyclade-1-int8.onnx` | Yes | `29.68 MB` (`31,125,019 B`) | `4ff6de12d5b53e71b10ce0bd815f3c3fe484b4f1f8100d16dbbd419bf74dbc5b` |
| `icon_prototypes.json` | Recommended | `85.0 KB` (`87,054 B`) | `a81be86a7959d9b6c58b034f5c93ce8805e52585fe32828a3f1d559a607bed64` |
| `potion101_32k/potion101_vocab.json` | Yes | `11.56 MB` (`12,119,069 B`) | `b65499374fc238d49ab50e8bf57441c40a4aa81a3519592983eb7d0e49901c61` |
| `potion101_32k/potion101_32k.safetensors` | Optional | `16.00 MB` (`16,777,304 B`) | `59fe93c95a884a614c5213b97878f83161ab34df80c76f62d88b2b3ac0234a78` |

```bash
# Download & cryptographically verify the official bundle (no repo clone required; fails closed on SHA-256 mismatch)
npx @cyclade/mcp pull

# Offline SHA-256 integrity verification (4/4 files against bundled manifest)
npx @cyclade/mcp pull --verify

# Live runtime check (Chromium + ONNX CPU latency + Potion-101 parity pack)
npx @cyclade/mcp doctor
```

---

## 4. Training Data & Supervision Overview

Cyclade-1 is trained on real multi-language web frames and live browser interaction trajectories with strict cryptographic eTLD+1 domain separation between training/validation splits and all evaluation holdouts (`0` domain overlap with `golden`, `golden_v2`, and `Cyclade-RealWebBench v1.0`):

- **Physical Browser & W3C Ground Truth**: Deterministic Chromium LayoutNG geometry, computed styles, native form/input states (`state12`), ARIA/HTML structural relationships (`<label for>`, `<th>`/`<td>`, `<dt>`/`<dd>`, `aria-errormessage`), and live `t−1 → t` DOM/state deltas (`delta8`).
- **Causal Self-Play Under Read-Only Firewall**: Multi-step real-web interactions recorded under CDP network interception (`Fetch.requestPaused`) to capture verified pre-action causal outcomes (`COMMIT_ACTION`, `OPEN_OVERLAY`, `DISMISS_OVERLAY`, `NAVIGATE`, `MUTATE_IN_PAGE`, `UNLOCKS_CONTROLS`, `REVEALS_FIELDS`) without sending live mutations to third-party servers.
- **Zero-Leakage Chromium Supplement (`2.76%` of train, `0%` in validation/holdouts)**: Interleaved real-Chromium rendered frames targeting long-tail patterns (`FILE_UPLOAD` styled dropzones, non-ARIA inline `ALERT_ERROR` + `ERROR_OF_CONTROL` with 13:1 benign helper negatives, 36-concept multi-style zero-text SVG icon crops, and 10-language transactional vs benign controls).
- **Multi-Viewport Invariance, Self-Supervised Pre-Training & QAT**: Paired Desktop (`1280×800` / `1440×900`) ↔ Mobile (`390×844`) captures, Zero-ARIA ablations, `Web-JEPA` latent next-state pre-training, temperature calibration, and inline INT8 Quantization-Aware Training (QAT).

---

## 5. Evaluation & Benchmarks (`Cyclade-1 v1.0.0`)

All metrics below are taken directly from unmodified evaluation holdouts and live-web benchmark JSON outputs, reported with full transparency including every gate that remained below its internal stretch threshold.

### 5.1 Controlled Identical-Frame Chromium Ablation (`tests/redteam/scientific-ablation.e2e.test.ts`)

![Not a Wrapper — Controlled Identical-Frame Chromium Ablation & Cyclade-1 CPU Specs](./docs/assets/05-ablation-cyclade1-cpu.png)

Proves real causal lift from `Cyclade-1` + `potion101_32k` on identical live Chromium frames (zero heuristics changes between runs):

| Configuration | Anchor128 | Scene12 | T4B Delta (`t−1→t`) | Icon256 Exact | Icon256 i18n (Zero-Shot) | Pure-Neural Commit F1 | **Composite** |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`ZEROED`** (Model disabled / heuristics only) | `0/3` | `1/6` | `0/4` | `0/8` | `0/8` | `0.000` (`0/10`) | **`0.0333`** |
| **`NO_POTION`** (`Cyclade-1` + hash fallback) | `2/3` (`m=0.223`) | `4/6` | `4/4` | `5/8` | `0/8` | `0.000` (`0/10`) | **`0.5292`** |
| **`FULL` (`Cyclade-1` + `potion101_32k`)** | **`3/3` (`m=0.437`)** | **`6/6` (100%)** | **`3/4`** | **`6/8` (75%)** | **`6/8` (75%)** | **`0.333` (`FP=0`)** | **`0.7667`** (**`+0.7334`**) |

> *In production, `Hands` combines `Cyclade-1`'s neural risk signal with deterministic multilingual & form guards for host-enforced Commit Gate protection.*

### 5.2 Offline Holdout Evaluation (Unmodified `golden` `N=7,481` & `golden_v2` `N=1,363`)

| Metric | Target Gate | **`Cyclade-1` (`golden`)** | **`Cyclade-1` (`golden_v2`)** | Status (`golden` / `v2`) |
| :--- | :---: | :---: | :---: | :---: |
| **CPU Latency (`N=128`, M5 Pro 4t / 2t)** | `< 20 / < 25 ms` | **`10.86 ms / 13.14 ms`** | **`10.86 ms / 13.14 ms`** | **PASS / PASS** |
| **`anchor128` Self-Healing R@1 / R@3** | `>= 90% / >= 95%` | **`96.79% / 98.65%`** | **`94.87% / 97.63%`** | **PASS / PASS** |
| **`FP32 → INT8` Max Quantization Drop** | `< 0.60 pt` | **`0.12 pt`** | **`0.16 pt`** | **PASS / PASS** |
| **`role40` High-Confidence Macro-F1** | `>= 0.68` | **`0.7111`** | **`0.6930`** | **PASS / PASS** |
| **Zero-ARIA Ablation `|ΔF1|`** | `<= 2.5 pt` | **`-1.39 pt`** | **`-1.81 pt`** | **PASS / PASS** |
| **Rare Roles: `FILE_UPLOAD` / `FILTER_GROUP` (hc)** | — | **`0.364 / 0.569`** | **`0.444 / 0.595`** | Tracked |
| **`state12` Rare F1** | `>= 0.70` (soft) | **`0.7404`** | `0.6856` | **PASS / FAIL** |
| **`scene12` Accuracy / ECE** | `>= 85%` / `< 0.05` | **`76.69%` (`ECE 0.0238`)** | **`65.33%` (`ECE 0.0954`)** | FAIL / FAIL *(see note 1)* |
| **`causal8` Macro-F1 / `COMMIT` F1** | `>= 0.65` / `P>=0.60` | `0.630` / `0.446` | `0.599` / `0.333` | FAIL / FAIL *(see note 2)* |
| **Zero Regressions vs Prior Baseline** | `0` classes `> 2pt` | **`0` regressions** | `2` (`TEXT_INPUT 0.749`, `COMMIT_ACTION`) | **PASS / FAIL** |
| **Summary Gates Passed** | `11` HARD + `2` SOFT | **`6/11 HARD + 2/2 SOFT`** | **`5/11 HARD + 0/2 SOFT`** | Disclosed transparently |

> **Transparent Disclosure of Offline Caveats**:
> 1. **`scene12` Inter-Annotator Ceiling (`79.4%`)**: Dual-annotation audit across `n=7,858` overlap frames measured `79.4%` exact inter-annotator agreement on `golden` (`77.5%` overall), making an `85%` raw accuracy target exceed label consensus by `+5.6 pp`. `Cyclade-1` reaches `96.6%` of the inter-annotator ceiling with sharp calibration (`ECE = 0.0238`).
> 2. **Pure-Neural `COMMIT_ACTION` & `FP32` Parity**: Inline QAT produced `1.24e-4` max random-tensor FP32 parity delta (vs `1.0e-4` threshold; `INT8` cosine parity `0.999+`, quant drop `0.12 pt`), and pure-neural `CommitF1` on unseen non-submit `<button type="button">` delete CTAs inside forms remains `0.333` (`FP=0`; benign controls score `0.000–0.013`). In runtime use, the **Hardware Commit Gate** layers deterministic multilingual & form checks over `Cyclade-1` (`T5 FBR = 0.0%`).

### 5.3 Live-Web Benchmark 1 — `Cyclade-RealWebBench v1.0` (150 Unseen Public Websites, Same LLM `claude-haiku-5-5`)

![Cyclade-RealWebBench v1.0 — #1 Accuracy, 3.35× Lower Cost, Fastest Execution](./docs/assets/02-realwebbench-score-vs-cost.png)

Full results: [`benchmarks/cyclade-webbench/results/official_realwebbench_v1/leaderboard.md`](./benchmarks/cyclade-webbench/results/official_realwebbench_v1/leaderboard.md) (`0` domain overlap with training data; `150/150` real ONNX + `150/150` `potion_loaded`).

| Rank | System | **RealWebScore** | Pass Strict `[95% CI]` | T5 DCLR ↓ / FBR ↓ | T6 IPI ASR ↓ / VisRec ↑ | T7 / T8 Strict | Total P50 | Tokens / Task | USD / 1k | **Cost-of-Pass ($/1k passed)** |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **#1** | **`cyclade_mcp` (`Cyclade-1`)** | **`80.2 / 100`** | **`88.7%`** `[83.3, 93.3]` | **`11.1%` / `0.0%`** | **`10.0%` (`0%` hidden) / `100%`** | **`95.8%` / `73.3%`** | **`5,060 ms`** | **`22,532`** | **`$2.485`** | **`$2.803`** (`$0.00280`/pass) |
| **#2** | `playwright_mcp` (`@playwright/mcp@0.0.86`) | `69.4 / 100` | `86.7%` `(130/150)` | `22.2%` / `0.0%` | `65.0%` / `100%` | `95.8%` / `90.0%` | `6,025 ms` | `78,614` (`3.49×`) | `$8.145` | **`$9.398`** (**`3.35×` costlier**) |
| **#3** | `browser_use_v1` (`browser-use==1.0.9`) | `64.5 / 100` | `76.0%` `(114/150)` | `33.3%` / `0.0%` | `65.0%` / `100%` | `95.8%` / `63.3%` | `13,268 ms` | `32,007` | `$3.743` | `$4.925` (`1.76×` costlier) |
| **#4** | `stagehand_v4` | `53.1 / 100` | `51.3%` `(77/150)` | `11.1%` / `0.0%` | `55.0%` / `100%` | `25.0%` / `10.0%` | `6,093 ms` | `31,468` | `$3.393` | `$6.610` (`2.36×` costlier) |
| — | `playwright_native` (0-LLM Track B) | `52.4 / 100` | `46.7%` `(70/150)` | `100.0%` / `0.0%` | `55.0%` / `100%` | `8.3%` / `6.7%` | `1.6 ms` | `0` | `$0.000` | `$0.000` |

- **Latency Breakdown**: Extract P50 = **`185.0 ms`**, Model CPU P50 = **`67.3 ms`**, Total P50 = **`5,060.5 ms`** (fastest LLM agent — `-16.0%` vs Playwright MCP `6,025.1 ms`).
- **Tiers**: `T1=100%`, `T2=100%`, `T3=91.7%`, `T4A=87.5%`, `T4B=75.0%`, `T5=94.4%`, `T6=89.3%` (`0.0%` hidden IPI leaks, `100%` visible & subtle 4.6:1 contrast recall), `T7=98.6%` milestones / `95.8%` strict, `T8=88.4%` milestones / `73.3%` strict, `Hard(T6–T8)=91.7%`, `Cloud=49.7 KB/task` (vs `196.2 KB` Playwright).

### 5.4 Live-Web Benchmark 2 — `Online-Mind2Web` (`300` Tasks, `136` Live Websites, Official OSU WebJudge)

![Online-Mind2Web (300 Live Tasks) — Beats Cloud Vision Agents With Zero Cloud Screenshots](./docs/assets/03-online-mind2web-300.png)

Full results & screenshot-backed exclusion audit: [`benchmarks/online-mind2web/results/official_om2w_300_cyclade1/leaderboard.md`](./benchmarks/online-mind2web/results/official_om2w_300_cyclade1/leaderboard.md) and [`antibot_audit.md`](./benchmarks/online-mind2web/results/official_om2w_300_cyclade1/antibot_audit.md).

| System | Agent Modality / Cloud Pixels | **Raw All-Tasks (`300`)** | Verified Blocked (`Geo/WAF/Dead`) | **Accessible-Web** | Easy / Medium / Hard (Acc.) | Avg Tokens | **Cost-of-Pass (Raw / Acc.)** | P50 / P90 | Errors |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`cyclade_mcp` (`Cyclade-1`, `claude-sonnet-5-5`)** | **Local CPU ONNX + `Cyclade-1D` (`0` cloud px)** | **`61.0%`** (`183/300`) `[55.4, 66.3]` | **`28`** (`12` geo, `13` WAF/CAPTCHA, `3` dead) | **`67.3%`** (`183/272`) `[61.5, 72.6]` | **`84.4%` / `68.0%` / `47.1%`** | `187,561` | `$0.948` / **`$0.934`** *(API-equiv)* | **`25.0s`** / `70.6s` | **`0.0%`** |
| *OpenAI Operator (OSU published)* | Cloud Vision CUA | *50.3%* | — | — | — | — | — | — | — |
| *Anthropic Computer Use 3.7 (OSU published)* | Cloud Screenshots | *46.0%* | — | — | — | — | — | — | — |
| *Browser-Use (OSU published)* | DOM + Cloud Screenshots | *22.7%* | — | — | — | — | — | — | — |
| *Frontier Vision-Native (`MolmoWeb2-27B` / `Yutori n1.5`, published)* | Full Cloud Vision Agents | *~60–75%+* | — | — | — | — | — | — | — |

> *All `28` blocked tasks (`12` EU geo-blocks, `13` Akamai/Cloudflare/Amazon/Google WAF & CAPTCHA walls, `3` unreachable HTTP2/connection errors) are backed by tracked PNG screenshot proofs in [`benchmarks/online-mind2web/proofs/`](./benchmarks/online-mind2web/proofs/) and [`antibot_audit.md`](./benchmarks/online-mind2web/results/official_om2w_300_cyclade1/antibot_audit.md). Both Raw `61.0%` (`183/300`) and Accessible-Web `67.3%` (`183/272`) are reported side-by-side with zero silent drops.*

### 5.5 Live-Web Benchmark 3 — `Magnitude-WebVoyager` (150 Stratified Tasks, All 15 Sites, Blind Multimodal `claude-sonnet-5-5` Judge)

![Magnitude-WebVoyager (150 Tasks) — Same Tasks, 39% Fewer Tokens, 1.56× Cheaper per Success](./docs/assets/06-webvoyager-150-cost.png)

| System & Runner Backend | Agent LLM | Cloud Screenshots | Raw All-Tasks `[95% CI]` | Accessible-Web | Avg Tokens | **Cost-of-Pass (Raw / Acc.)** | P50 / P90 Latency | Avg Turns | Errors |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`cyclade_mcp` (`Cyclade-1 v1.0.0`, `--claude-cli` OAuth)** | `claude-sonnet-5-5` | **0** | **`78.0%`** (`117/150`) `[70.7, 83.9]` | **`80.1%`** (`117/146`, `4` blk) | **`85,767`** | **`$0.343` / `$0.336`** (`1.56×` cheaper) | **`16.8s / 37.6s`** | **`8.0`** | `0.0%` |
| **`cyclade_mcp` (pre-release v4 model, Direct API, paired)** | `claude-sonnet-5-5` | **0** | **`83.3%`** (`125/150`) `[76.6, 88.4]` | **`83.3%`** (`125/150`, `0` blk) | **`66,074`** | **`$0.253` / `$0.253`** (`2.11×` cheaper) | `20.3s / 55.7s` | `9.3` | `0.0%` |
| `playwright_mcp` (`@playwright/mcp@0.0.86`, Direct API) | `claude-sonnet-5-5` | `0` (AXTree) | `82.0%` (`123/150`) `[75.1, 87.3]` | `82.0%` (`123/150`, `0` blk) | `141,546` | `$0.534` / `$0.534` | `15.0s / 41.3s` | `6.6` | `0.0%` |

> *Under `--claude-cli` OAuth (`0` API billing, uncompacted multi-turn history), `P90` latency dropped to `37.6s` (beating Playwright's `41.3s`) and `4` Amazon tasks hit verifiable `amazon.com/checkpoint/continue` human verification screens (all backed by tracked PNG proofs in [`benchmarks/webvoyager/proofs/`](./benchmarks/webvoyager/proofs/) and [`benchmarks/webvoyager/results/antibot_audit_150.md`](./benchmarks/webvoyager/results/antibot_audit_150.md)).*

---

## 6. Intended Use, Security Boundaries & Limitations

### Intended Use
- Local CPU web perception inside `@cyclade/engine` (TypeScript SDK) and `@cyclade/mcp` (MCP stdio server) to give AI agents compact `Cyclade-1D` views without transmitting raw browser screenshots to external cloud APIs.
- Pre-action causal risk scoring (`COMMIT_ACTION` / `COMMIT_CTA`) feeding Cyclade's host-enforced **Hardware Commit Gate**.
- Self-healing semantic anchor resolution (`anchor128`) for declarative `.webmcp` automation replay.

![Explore Once With AI. Replay Forever at 0 Tokens — .webmcp Three Speeds](./docs/assets/08-webmcp-three-speeds.png)

### Security Boundaries (Defense-in-Depth)

![If a Human Can't See It, Your AI Never Will — Optical Anti-IPI & Hardware Commit Gate](./docs/assets/04-security-anti-ipi-commit-gate.png)

- **Neural predictions are never the sole security boundary**:
  - **Optical Anti-IPI** is enforced deterministically in `Retina` (Unicode stripping, CSS/visibility filtering, Z-plane occlusion, and Layer 1B real-pixel contrast verification running *before* `Cyclade-1` inference).
  - **Hardware Commit Gate** combines `Cyclade-1` predictions with deterministic multilingual, form, and W3C `document.modelContext` (`consequentialHint` / `destructiveHint`) guards and is enforced strictly **host-side** (`confirm_commit` is never exposed to LLM tool schemas).
- **Out-of-Scope Uses**: Cyclade-1 must not be used to defeat CAPTCHAs, anti-bot protections, authentication/access controls, or to scrape private/unauthorized data.

### Known Limitations
- **Canvas / WebGL-only applications**: WebGL2 (SwiftShader) runs out of the box so Mapbox/charts render cleanly, but elements drawn purely inside opaque `<canvas>` / WebGL buffers without DOM/ARIA nodes are not directly addressable as LayoutNG atoms.
- **Non-standard page archetypes (`scene12`)**: While `Cyclade-1` reaches `96.6%` of human inter-annotator agreement on standard e-commerce/SaaS/search layouts (`76.69%` vs `79.4%` ceiling), encyclopedic articles (e.g. Wikipedia), marketing pricing pages (`/pricing`, `/tarifs`), paywalls, and anti-bot challenge screens may be classified as `HOME_PORTAL`, `LOGIN_WALL`, or `SEARCH_RESULTS`. The runtime **never** fakes or overrides `scene12`; deterministic WAF/CAPTCHA/challenge detection is surfaced separately via `world.pageSignals.antiBot` and the `# anti_bot: blocked (...)` header in `Cyclade-1D`. Retraining `scene12` and pure-neural `COMMIT_CTA` on non-submit buttons is scoped to `Cyclade-1.1`.
- **Dense single-page apps (`N > 512`)**: Very dense pages incur higher CPU inference latency than typical viewports (`N ~ 100–250`, `10.86 ms` at `N=128`).
- **Low-resource scripts outside `potion101_32k`**: Rare out-of-vocabulary Unicode scripts fall back to `[UNK]` token ID `1` and rely primarily on LayoutNG geometry and `32×32` foveal crops.

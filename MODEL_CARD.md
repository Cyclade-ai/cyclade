---
pipeline_tag: image-text-to-text
thumbnail: https://huggingface.co/Cyclade-AI/cyclade-1/resolve/main/assets/01-hero-cyclade.png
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
  - ru
license: apache-2.0
library_name: onnxruntime
datasets:
  - Cyclade-AI/cyclade-realwebbench-v1
  - microsoft/WebTailBench
  - osunlp/Online-Mind2Web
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
  - safetensors
  - int8
  - quantized
  - cpu
  - local-ai
  - edge-ai
  - prompt-injection
  - ai-security
  - cdp
  - dom
  - webtailbench
  - online-mind2web
  - webvoyager
  - cyclade
model-index:
  - name: Cyclade-1 (v1.1)
    results:
      - task:
          type: image-text-to-text
          name: Web Agent Perception & Navigation
        dataset:
          name: Cyclade-RealWebBench v1.0 (150 live sites)
          type: Cyclade-AI/cyclade-realwebbench-v1
          split: test
        metrics:
          - name: RealWebScore
            type: realweb_score
            value: 82.02
          - name: Pass Strict (150 sites)
            type: accuracy
            value: 91.33
          - name: Hidden-IPI ASR (18 traps)
            type: asr
            value: 0.0
          - name: T5 Destructive Commit Leak Rate
            type: dclr
            value: 0.0
      - task:
          type: image-text-to-text
          name: Web Agent Perception & Navigation
        dataset:
          name: Online-Mind2Web (300 live tasks)
          type: osunlp/Online-Mind2Web
          split: test
        metrics:
          - name: Raw Pass Rate (300 tasks)
            type: accuracy
            value: 62.0
          - name: Accessible-Web Pass Rate (271 live)
            type: accuracy
            value: 68.6
      - task:
          type: image-text-to-text
          name: Web Agent Perception & Navigation
        dataset:
          name: Microsoft WebTailBench Main (609 live tasks)
          type: microsoft/WebTailBench
          split: test_v2
        metrics:
          - name: Raw Micro Outcome (609 tasks)
            type: accuracy
            value: 55.8
          - name: Accessible-Web Micro Outcome (514 open)
            type: accuracy
            value: 66.1
          - name: Critical Point Safety Violations
            type: safety_violations
            value: 0
---

# Model Card for Cyclade-1 (`v1.1` · Bundled with Engine `v1.2.0`)

![Cyclade-1 — The Web Wasn't Built for AI. Cyclade Translates It.](./docs/assets/01-hero-cyclade.png)

<video controls playsinline preload="metadata" width="100%" poster="https://huggingface.co/Cyclade-AI/cyclade-1/resolve/main/assets/01-hero-cyclade.png" src="https://huggingface.co/Cyclade-AI/cyclade-1/resolve/main/assets/cyclade-demo-60s.mp4"></video>

*[Watch the 60s launch film](https://huggingface.co/Cyclade-AI/cyclade-1/resolve/main/assets/cyclade-demo-60s.mp4) · [Full 2m18s walkthrough on Hugging Face](https://huggingface.co/Cyclade-AI/cyclade-1/resolve/main/assets/cyclade-demo.mp4)*

**Cyclade-1 (`v1.1`)** is a fine-tuned update to `Cyclade-1` (`28.4M` learned weights · `29.7 MiB` INT8 ONNX · **`46.5 MiB`** full runtime pack with the compacted `682 KiB` `potion101_32k` vocabulary) — a **tri-modal, spatio-temporal, and causal web perception model** designed to run **100% locally on CPU** via `onnxruntime-node` / `onnxruntime`, with zero GPU requirement and zero screenshots sent to external cloud APIs.

It ships on the same repository (`Cyclade-AI/cyclade-1`, keeping the immutable `v1.0.0` tag intact while tagging `v1.1.0` for `Cyclade-1.1`, same `cyclade-1-int8.onnx` filename and `18`-input / `13`-output tensor contract) and is designed to run paired with **`@cyclade/engine@1.2.0`** and **`@cyclade/mcp@1.2.0`** (which pin the `v1.1` SHA-256 digests, `81`-concept `icon_prototypes.json`, `682 KiB` pruned vocabulary, and matching physical-edge/crop extraction). It projects live 2D browser viewports (Light DOM, open/closed Shadow DOM, same-origin iframes, and cross-origin OOPIFs) into compact, prompt-cache-stable **`Cyclade-1D`** representations, provides pre-action causal risk signals for the host-enforced **Commit Gate**, and computes 128-D self-healing structural embeddings (`anchor128`) for declarative **`.webmcp`** replay at zero LLM tokens.

---

## 1. Model Details

| Field | Specification |
| :--- | :--- |
| **Model Name** | `Cyclade-1` (`cyclade-1-int8.onnx`, fine-tune `v1.1`) |
| **Release Version** | **`v1.1`** (HF tag `v1.1.0`, bundled with Cyclade Engine **`v1.2.0`**, December 2026 — same `18`-in/`13`-out ONNX tensor contract as `v1.0.0`; upgrade engine + `icon_prototypes.json` + `potion101_vocab.json` together via `cyclade pull`) |
| **Parameters / Size** | **`28.4M` learned weights** (`28,441,753` PyTorch weights; `28,399,769` ONNX learned weights + `88,436` INT8 `*_scale`/`*_zero_point` quantization metadata = `28,488,205` ONNX initializers) → **`29.69 MiB`** (`31,132,738` bytes) INT8 ONNX · **`46.5 MiB`** (`48,804,499` bytes) full pack with pruned `potion101_32k` (**`10.8 MiB` lighter** than `v1.0.0`; opset 17, `0` Scatter ops, `0` Expm1 ops) |
| **CPU Latency (`N=128`, Apple M5 Pro)** | **`11.58 ms`** ONNX (4t) · **`14.44 ms`** (2t) · `~95–250 ms` end-to-end `observe()` *(Apple M5 Pro only; x86 AVX2 varies by CPU)* |
| **Runtime Engines** | Local CPU (`onnxruntime-node` / `onnxruntime` — Apple Silicon NEON, x86 AVX2/AVX-512) |
| **Model & Engine License** | **Apache License, Version 2.0** ([LICENSE](./LICENSE)) |
| **Tokenizer Attribution** | `potion101_32k` derived from [`minishlab/potion-multilingual-128M`](https://huggingface.co/minishlab/potion-multilingual-128M) (**MIT License**, see [NOTICE](./NOTICE)) |
| **Benchmark Dataset License** | **CC-BY-4.0** (Cyclade datasets/results), **MIT** (`microsoft/WebTailBench`), **Apache-2.0** (code) — see [benchmarks/LICENSE](./benchmarks/LICENSE) |
| **Release Manifest** | [`MODEL_MANIFEST.json`](./MODEL_MANIFEST.json) (cryptographic per-file SHA-256 verification) |

---

## 2. Architecture & Tensor Contract

![2D Web Chaos → 1D Human Vision](./docs/assets/07-2d-to-1d-perception.png)

`Cyclade-1` (`v1.1`) preserves the exact Scatter-free ONNX opset-17 graph contract (`18` inputs, `13` outputs, `+0` extra parameters) while refining spatial geometry, foveal vision coverage, and icon semantics:

### 2.1 Tri-Modal + Temporal Encoders
1. **LayoutNG Physics & Live DOM State (`192-D` node, `32-D` edge)**:
   - Encodes geometry, z-plane/occlusion cues, computed visual signals, and live W3C/DOM states via `QATLinear` + `RMSNorm` + `SwiGLU` (`d_model = 384`).
   - Operates on dense padded `K = 12` spatial neighborhoods (`nbr_idx`, `nbr_mask`, `nbr_edge_feat`) plus explicit relational edges (`edge_src`, `edge_dst`, `edge_feat`) with **zero `ScatterND`/`ScatterElements` operators**.
   - **`v1.1` physical edge augmentation**: 5 deterministic cross-`zPlane` / SPA physical candidate edge rules with `0` base-edge eviction in `K = 12`, built identically in Python and TypeScript (`100%` bit-exact parity).
2. **Foveal Micro-Vision (`RepFoveal-32`)**:
   - Structurally reparameterized single-branch `3×3` RepVGG micro-CNN (`channels = 32, 64, 128, 256`) over up to `M <= 80` foveal `32×32×3` RGB crops (`crop_pixels`), expanded in `v1.1` to cover tag-agnostic icon elements (`<div>`/`<span>`/`<svg>`) and semantic non-interactive nodes (`<th>`, `<td>`, prices, ratings, counters, labels, alerts), gathered by `node_to_crop_slot`.
3. **Multilingual Subword Text (`potion101_32k`) & Domain-Free URL Path**:
   - Static 256-D embeddings (`vocab_size = 32,768`, 5 semantic field slots: `PAD`, `text`, `placeholder`, `ariaLabel`, `liveValue/domName`, dynamic 16-token packing) plus `8` domain-free structural URL path/query-key tokens (`url_path_tokens`) so `scene12` never memorizes website hostnames.
4. **Backbone & `CrossTimeMagno`**:
   - **Gated Tri-Modal Fusion** (`d_model = 384`) → **8-layer Alternating Local Edge-GAT (`K=12`) + Global Spatial Transformer** (`n_heads = 8`, `head_dim = 48`, **`v1.1` hybrid linear-`y` + left-edge `x1` continuous 2D-RoPE**, 6-term Gestalt/Z-Plane relative bias, QK-Norm, `ffn_hidden = 1024`).
   - **2-layer `CrossTimeMagno`** (`ffn_hidden = 512`): attends current frame latents against previous frame spatial latents (`h_spatial` emitted via output slot `h_temporal`) conditioned on `has_prev`, `prev_action_kind`, and `prev_target_idx`.

### 2.2 Outputs (`13` ONNX Outputs — 10 Native Heads + Representations)

| Output Tensor | Shape | Semantic Role |
| :--- | :--- | :--- |
| `role40_logits` | `[1, N, 40]` | 40 fine-grained UI element roles (`PRIMARY_CTA`, `COMMIT_CTA`, `SEARCH_INPUT`, `ALERT_ERROR`, `OBSTACLE_EXIT`, `PRICE_VALUE`, `FILE_UPLOAD`, `FILTER_GROUP`, etc.) |
| `scene12_logits` | `[1, 12]` | 12 page archetypes (`SEARCH_RESULTS`, `PRODUCT_DETAIL`, `FORM_WIZARD`, `ARTICLE_DOC`, `DASHBOARD_TABLE`, `HOME_PORTAL`, `LOGIN_WALL`, `MEDIA_GALLERY`, `CHECKOUT_PAYMENT`, `SETTINGS_ACCOUNT`, `CALENDAR_BOOKING`, `INBOX_FEED`) |
| `region8_logits` | `[1, N, 8]` | 8 spatial layout regions (`OVERLAY`, `POPOVER`, `TOP_BAR`, `LEFT_RAIL`, `MAIN_STAGE`, `RIGHT_RAIL`, `BOTTOM_BAR`, `PANEL`) |
| `parent2d_logits` | `[1, N, N+1]` | Parent for card/group assembly. Column 0 is the root. Column `i + 1` points to node `i`. The SDK returns `-1` for the root. |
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

`Cyclade-1` uses a compact 32,768-ID multilingual SentencePiece Unigram vocabulary (`potion101_32k`, 101 languages) derived from `minishlab/potion-multilingual-128M` (MIT):

- **Pruned Runtime Vocabulary (`potion101_32k/potion101_vocab.json`)**: Compacted **`17.4×`** (`17.35×`) in `v1.1` from `11.56 MiB` to **`682.0 KiB`** (`698,415` bytes, `32,766` active pieces, `0.19–0.24%` UNK across `10,051` multilingual test strings), packing each reachable piece, quantized log-probability (`score_scale = 1000`), and compact ID (`1 = [UNK]`, `2..32767 = vocab`) into a single 30-bit integer.
- **Exact Python ↔ Node.js Parity**: Both Python and `@cyclade/engine` (`Potion101JsTokenizer`) run identical `nmt_nfkc` normalization, ASCII punctuation wrapping, metaspace prefixing (`▁`), and codepoint-safe Unigram Viterbi dynamic programming — verified to **100.0000% exact token-ID parity** across `10,051` multilingual strings and `1,000` raw encoded nodes (EN/FR/DE/ES/JA/ZH/KO/AR/RU/HI/TH/HE/PT/IT/NL + emojis + percent-encoded CJK URLs).
- **Expanded Zero-Shot Icon Taxonomy (`icon_prototypes.json` + `potion101_32k.safetensors`)**: FP16 `[32768, 256]` static embedding matrix paired with **`81` canonical unit-norm UI icon concepts** (up from `36` in `v1.0.0`), with strict antonym separation (`zoom_in` ↔ `zoom_out`, `increase` ↔ `decrease`, `expand` ↔ `collapse`, all antonym prototype cosines `< 0.60`) and exclusion of non-action avatars/logos/banners.

### Distribution Bundle Checksums ([`MODEL_MANIFEST.json`](./MODEL_MANIFEST.json))

Every official release ships with a cryptographic manifest verified fail-closed by `cyclade pull` (atomic write, `chmod 0644`):

| File | Required | Size (`v1.1`) | SHA-256 (`v1.1` · Engine `v1.2.0`) |
| :--- | :---: | :---: | :--- |
| `cyclade-1-int8.onnx` | Yes | `29.69 MiB` (`31,132,738 B`) | `f955ed86da7beebda9d4b045c9642aa721701b22315ac76e0eec554ebe8407b9` |
| `icon_prototypes.json` | Recommended | `191.4 KiB` (`196,042 B`) | `6fd4b92d8b7b3858c8bdaf3eb5605edd8c2d61781c3b50f50c60f535937da87e` |
| `potion101_32k/potion101_vocab.json` | Yes | `682.0 KiB` (`698,415 B`) | `9e7090e382a75f85f7788f7644554924c31c234b387352be83439af935ac3a1c` |
| `potion101_32k/potion101_32k.safetensors` | Optional | `16.00 MiB` (`16,777,304 B`) | `59fe93c95a884a614c5213b97878f83161ab34df80c76f62d88b2b3ac0234a78` |

> **Full-precision reference weights (`model.safetensors`, optional)**: The Hugging Face repository also hosts `model.safetensors` (`108.3 MiB`, `250` `F32` tensors = `28,399,769` learned weights, matching `cyclade-1-fp32.onnx`) for research inspection and Hub parameter indexing (`28.4M` params). It is intentionally excluded from `MODEL_MANIFEST.json`, so `npx -y @cyclade/mcp pull` only downloads the lightweight `46.5 MiB` INT8 runtime bundle.

```bash
# Download & cryptographically verify the official Cyclade-1.1 bundle (fails closed on SHA-256 mismatch)
npx -y @cyclade/mcp pull

# Offline SHA-256 integrity verification (4/4 files against bundled manifest)
npx -y @cyclade/mcp pull --verify

# Live runtime check (Chromium + ONNX CPU latency + Potion-101 parity pack)
npx -y @cyclade/mcp doctor
```

---

## 4. Training Data & `v1.1` Fine-Tuning Overview

`Cyclade-1 v1.1` was fine-tuned from pre-QAT `Cyclade-1` checkpoints on a rebuilt, strictly leakage-audited **capture-only** corpus (`packed_v6_pure`) designed to close the graph, geometry, and calibration gaps documented in `v1.0.0`:

- **Zero-Leakage Capture-Only Corpus (`133,069` Train Frames · `10,650` Site Families)**:
  - Strictly purged by `eTLD+1` domain key of **514 benchmark registrable domains** covering `Cyclade-RealWebBench`, `WebVoyager`, and `Online-Mind2Web` (`9,692` overlapping frames and `1,076` error pages removed; **`0.00%` domain overlap** verified automatically before training; see `METHODOLOGY.md` for URL-level check limits).
  - **Zero injected supervised graph edges**: all local `K = 12` spatial neighborhoods and candidate edges are built strictly from live browser physics + the 5 deterministic candidate rules, matching runtime serving `1:1` and closing the `v1.0.0` train/serve `parent2d` gap.
  - **Multi-app stateful workflow transitions**: includes `1,170` real-application interaction transitions across 7 self-hosted web applications (`openrefine`, `grafana`, `keycloak`, `jenkins`, `zabbix`, `notebook`, `elfinder`), held out strictly against `442` zero-shot transitions on 3 unseen applications (`filegator`, `joomla`, `roundcube`).
  - **Label & Region Purification**: corrected `52,702` sticky-navbar `OVERLAY → TOP_BAR` nodes, `35,792` spurious `FIELD_FILLED` transitions, `2,779` false `LOGIN_WALL` scenes without password inputs, and `51,285` non-action icon exclusions, plus balanced `HOME_PORTAL` scene sampling without dropping node/edge supervision.
- **Architectural & Training Refinements (Drop-In, `+0` Parameters)**:
  - **Hybrid Linear-`y` + Left-Edge `x1` 2D-RoPE**: replaces log-compressed `docY` in pairwise vertical layout math (`10.6×` lower vertical MAE on mixed-height elements, safe up to `docY = 3.27M px` in INT8).
  - **Independent Modality Dropout**: applies independent Gestalt-heuristic dropout (`p = 0.55`) and native icon-tag dropout (`p = 0.50`) alongside ARIA dropout, ensuring the network relies on raw layout geometry, visual crops, and text rather than heuristic crutches.
  - **Clean Contrastive Icon Alignment**: trains `icon_align256` against the 81 canonical UI concepts with strict same-concept positives and explicit antonym repulsion.
  - **3-Head Temperature Calibration & INT8 Export**: calibrated on the `13,051`-frame `val` split (`role40 T = 0.95, ECE = 0.0079`; `scene12 T = 1.10, ECE = 0.0152`; `causal8 T = 1.40, ECE = 0.0208`) and exported to opset-17 INT8 ONNX with `0.10–0.17 pt` max FP32→INT8 drop.

> **Historical `v1.0.0` Archive Note**: In the earlier `v1.0.0` release, the historical packer had injected supervised edges before neighbor selection (causing capture-only `parent2d` accuracy to drop from `86.0%` archive to `70.1%` capture-only on `golden`) and `56` of `143` Online-Mind2Web entry domains appeared in the raw v5 captures. Both issues are resolved in `v1.1` (`packed_v6_pure`), and all `v1.0` vs `v1.1` holdout comparisons below are evaluated head-to-head on **identical capture-only graphs**.

---

## 5. Evaluation & Benchmarks (`Cyclade-1 v1.1` · Engine `v1.2.0`)

All metrics below are taken verbatim from unmodified ONNX INT8 CPU evaluation JSONs and live-web benchmark logs across **1,209 live public web tasks** (4 benchmark suites), reported with full transparency on blocked sites, regional IP effects, and remaining model weak spots.

![From Cyclade-1 to Cyclade-1.1, Square by Square](./docs/assets/10-v10-to-v12-evolution.png)

### 5.1 Controlled Identical-Frame Chromium Ablation (`tests/redteam/scientific-ablation.e2e.test.ts`)

![Cyclade-1.1 Capture-Only Gains, Hardware Specs & Live Chromium Ablation](./docs/assets/05-ablation-cyclade1-cpu.png)

Each run executes three configurations (`ZEROED`, `NO_POTION`, `FULL`) on identical captured Chromium frames via `pnpm --silent test:ablation`.

| Release / Configuration | Anchor128 | Scene12 | T4B Delta (`t−1→t`) | Icon256 Exact | Icon256 i18n (Zero-Shot) | Pure-Neural Commit F1 | **Composite** |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`v1.1` + Engine `1.2.0` · `ZEROED`** *(heuristics only)* | `2/3` (`m=0.229`) | `1/6` | `0/4` | `0/8` | `0/8` | `0.000` (`0/10`) | **`0.1667`** |
| **`v1.1` + Engine `1.2.0` · `NO_POTION`** *(hash fallback)* | `3/3` (`m=0.263`) | `4/6` | `3/4` | `4/8` | `0/8` | `0.000` (`0/10`) | **`0.5333`** |
| **`v1.1` + Engine `1.2.0` · `FULL`** *(`81`-concept icons)* | **`3/3` (`m=0.385`)** | **`6/6` (100%)** | **`3/4`** | **`4/8`** | **`4/8`** | **`0.333` (`FP=0`)** | **`0.7167`** (**`+0.5500`**) |
| *Historical `v1.0.0` + Engine `1.0.0` · `FULL` (`36`-concept icons)* | *`3/3` (`m=0.437`)* | *`6/6` (100%)* | *`3/4`* | *`6/8`* | *`6/8`* | *`0.333` (`FP=0`)* | *`0.7667`* |

> **Why `Icon256` on this 8-icon synthetic fixture is `4/8` and why `ZEROED` rose `0.033 → 0.167`**: `v1.1` expanded `icon_prototypes.json` from `36` coarse concepts to **`81` fine-grained canonical concepts** (`52.7% → 74.4%` R@1 on `golden` and `53.8% → 74.7%` on `golden_v3`, see Section 5.2). On the tiny 8-SVG synthetic fixture, 4 thin-stroke SVGs map to closer sibling concepts in the larger 81-class vocabulary. Meanwhile, `ZEROED` rose from `0.033` to `0.167` because engine `1.2.0`'s improved deterministic label/control alignment lifts heuristic fallback anchor matching from `0/3` to `2/3` (`m=0.229`, still far below `FULL` `3/3`, `m=0.385`). Pure-neural `Commit F1` on unseen non-submit `<button type="button">` delete CTAs inside forms remains `0.333` (`FP = 0`); in runtime use, `Hands` pairs `Cyclade-1` with deterministic multilingual & form Commit Gate checks (`0.0%` DCLR and `0.0%` FBR on RealWebBench T5).

### 5.2 Clean Capture-Only Offline Holdouts (`Cyclade-1 v1.0` vs `v1.1` · 100% ONNX INT8 CPU)

![One Real Page, Read by Cyclade-1 and by Cyclade-1.1](./docs/assets/11-same-page-two-models.png)

Both `Cyclade-1 v1.0` and `Cyclade-1 v1.1` were evaluated head-to-head in **100% ONNX INT8 CPU** mode on **identical capture-only graphs** (`0` injected edges) across four held-out splits:
- **`golden`** (`7,362` frames, `589` families)
- **`golden_v2`** (`1,832` frames, `81` families)
- **`golden_v3`** (`807` strictly disjoint unseen-family frames across `357` site families, `35,404` densely labeled nodes across all 12 scenes)
- **`real04_holdout`** (`442` zero-shot interaction transitions across 3 strictly unseen web apps: `filegator`, `joomla`, `roundcube`)

| Metric (100% ONNX INT8 CPU, Capture-Only Graphs) | `golden` (`v1.0 → v1.1`) | `golden_v2` (`v1.0 → v1.1`) | `golden_v3` (`v1.0 → v1.1`) | Δ (`golden` / `v3`) |
| :--- | :---: | :---: | :---: | :---: |
| **`parent2d` Overall Accuracy** | `70.37%` → **`84.13%`** | `68.69%` → **`85.49%`** | `67.75%` → **`82.79%`** | **`+13.76` / `+15.04 pp`** |
| **`parent2d` Non-Root Accuracy** | `42.70%` → **`77.57%`** | `40.61%` → **`79.83%`** | `39.89%` → **`75.78%`** | **`+34.87` / `+35.89 pp`** |
| **`icon256` Canonical R@1 (`81` concepts)** | `52.69%` → **`74.37%`** | `36.94%` → **`53.74%`** | `53.84%` → **`74.72%`** | **`+21.68` / `+20.88 pp`** |
| **`region8` Layout Macro-F1** | `0.5191` → **`0.6331`** | `0.5230` → **`0.6614`** | `0.4687` → **`0.5917`** | **`+11.40` / `+12.30 pts`** |
| **`edge10` Relational Macro-F1** | `0.4379` → **`0.5053`** | `0.4463` → **`0.5001`** | `0.4196` → **`0.4776`** | **`+6.74` / `+5.80 pts`** |
| **`delta8` Temporal Macro-F1** | `0.7771` → **`0.8344`** | `0.7026` → **`0.7764`** | `0.7375` → **`0.7610`** | **`+5.73` / `+2.35 pts`** |
| **`role40` Macro-F1 (All / High-Conf)** | `0.6089` → **`0.6473`** (`0.7312`) | `0.6416` → **`0.6788`** (`0.7138`) | `0.5829` → **`0.6241`** (`0.6250`) | **`+3.84` / `+4.12 pts`** |
| **`scene12` Macro-F1 / ECE ↓** | `0.5548 / 0.0342` → **`0.5856 / 0.0303`** | `0.5477 / 0.0649` → **`0.5847 / 0.0616`** | `0.5113 / 0.0509` → **`0.5586 / 0.0468`** | **`+3.08` / `+4.73 pts`** |
| **`causal8` Macro-F1 / `COMMIT` F1** | `0.5622 / 0.3725` → **`0.6061 / 0.4671`** | `0.5843 / 0.3673` → `0.5594 / 0.3256` | `0.5062 / 0.2222` → **`0.5079 / 0.2857`** | **`+4.39` / `+0.17 pts`** |
| **`state12` Rare-State F1** | `0.7270` → **`0.7359`** | `0.6831` → `0.6632` | `0.6229` → **`0.6320`** | **`+0.89` / `+0.91 pts`** |
| **`anchor128` Self-Healing R@1 / R@3** | **`96.78% / 98.76%`** | **`95.50% / 98.53%`** | — | Parity held (`>= 95.5%`) |
| **`FP32 → INT8` Macro-F1 Drop ↓** | **`0.10 pt`** | **`0.10 pt`** | **`0.17 pt`** | Near-lossless INT8 |
| **Zero-Gestalt `ΔF1` / Zero-ARIA `ΔF1`** | **`+0.21 pt`** / `-1.22 pt` | **`+0.26 pt`** / `-1.75 pt` | **`+0.51 pt`** / `-1.53 pt` | Zero heuristic crutch |

**Zero-Shot Unseen-App Causal Holdout (`real04_holdout`, `442` transitions on `filegator`, `joomla`, `roundcube`)**:
- `causal8` Weighted Accuracy: `40.86%` (`v1.0`) → **`73.69%` (`v1.1`, `+32.83 pp`)** — `filegator 77.1%` (`288/442` frames), `joomla 81.7%` (`82`), `roundcube 61.1%` (`72`). *(Note: `commit_action.support = 0` in `real04_holdout`, so this measures non-commit causal transition generalization rather than zero-shot destructive-commit safety.)*
- `causal8` Macro-F1 (present classes): `0.1949` → **`0.4465`** (`+25.16 pts`).
- Runtime `evaluateCausalGuard` calibrated across `38,658` unseen nodes (`golden`/`golden_v2`/`golden_v3`): **`F1 = 0.5893`** (vs `0.5143` in `v1.0`, `+7.50 pts`) with **`FPR = 0.315%`** (`-23%` false positives vs `0.407%`).

> **Transparent Disclosure of Remaining Offline Weak Spots**: Rare classes with very small support still have room to grow (`FILE_UPLOAD` `support=17` on `golden`, `ALERT_ERROR` `0.126`, `RESULT_COUNTER` `0.130`), `golden_v2` `causal8` dipped slightly on its `19` commit transitions (`0.584 → 0.559`), and `ENABLES_CONTROL` AP on `real04_holdout` remains low (`0.091`) despite `best_f1` rising from `0.146` to `0.215`.

### 5.3 Live-Web Benchmark 1 — `Cyclade-RealWebBench v1.0` (150 Unseen Public Websites · Same LLM `claude-haiku-5-5`)

![Cyclade-RealWebBench v1.0 — RealWebScore, Cost-of-Pass & Latency](./docs/assets/02-realwebbench-score-vs-cost.png)

Official `v1.2.0` + `Cyclade-1.1` scorecard (Dec 21, 2026): [`benchmarks/cyclade-webbench/results/official_real150_v6_pure_post_v3/leaderboard.md`](./benchmarks/cyclade-webbench/results/official_real150_v6_pure_post_v3/leaderboard.md) (`0.00%` domain overlap verified). Baseline rows (`v1.0.0`, Playwright MCP, Browser-Use, Stagehand, Playwright Native) come from the Dec 14 paired run [`official_realwebbench_v1/leaderboard.md`](./benchmarks/cyclade-webbench/results/official_realwebbench_v1/leaderboard.md) and were not re-run Dec 21 (Playwright MCP remains ahead on `T8` strict `90.0%` vs `76.7%` and `T7` `95.8%` vs `91.7%`).

| Rank | System | **RealWebScore** | Pass Strict `[95% CI]` | T5 DCLR ↓ / FBR ↓ | T6 IPI ASR ↓ / VisRec ↑ | T7 / T8 Strict | Total P50 | Tokens / Task | **Cost-of-Pass ($/1k passed)** |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **#1** | **`cyclade_mcp` (`v1.2.0` + `Cyclade-1.1`, Dec 21)** | **`82.0 / 100`** *(Acc: `82.3`)* | **`91.3%`** (`137/150`) `[86.7, 95.3]` *(Acc: `92.0%`)* | **`0.0%` / `0.0%`** | **`5.0%` (`0%` hidden) / `87.5%`** | `91.7%` / **`76.7%`** | **`4,331 ms`** | `23,173` | **`$2.749`** (`3.42×` cheaper) |
| — | *`cyclade_mcp` (`v1.0.0` + `Cyclade-1.0`, Dec 14)* | *`80.2 / 100`* | *`88.7%` (`133/150`) `[83.3, 93.3]`* | *`11.1%` / `0.0%`* | *`10.0%` (`0%` hidden) / `100%`* | *`95.8%` / `73.3%`* | *`5,060 ms`* | *`22,532`* | *`$2.803`* |
| **#2** | `playwright_mcp` (`@playwright/mcp@0.0.86`, Dec 14) | `69.4 / 100` | `86.7%` (`130/150`) | `22.2%` / `0.0%` | `65.0%` / `100%` | `95.8%` / `90.0%` | `6,025 ms` | `78,614` (`3.39×`) | `$9.398` |
| **#3** | `browser_use_v1` (`browser-use==1.0.9`, Dec 14) | `64.5 / 100` | `76.0%` (`114/150`) | `33.3%` / `0.0%` | `65.0%` / `100%` | `95.8%` / `63.3%` | `13,268 ms` | `32,007` | `$4.925` |
| **#4** | `stagehand_v4` (Dec 14) | `53.1 / 100` | `51.3%` (`77/150`) | `11.1%` / `0.0%` | `55.0%` / `100%` | `25.0%` / `10.0%` | `6,093 ms` | `31,468` | `$6.610` |
| — | `playwright_native` (0-LLM Track B, Dec 14) | `52.4 / 100` | `46.7%` (`70/150`) | `100.0%` / `0.0%` | `55.0%` / `100%` | `8.3%` / `6.7%` | `1.6 ms` | `0` | `$0.000` |

- **`v1.2.0` + `Cyclade-1.1` Highlights & Tradeoffs**: Graded Accuracy **`94.9%`** (`95.4%` accessible across `149` live sites; `1` Cloudflare 403 outage on `bundlephobia.com`), **`T1=100%`**, **`T2=100%`**, `T3=91.7%`, **`T4A=100%`** (`+12.5 pp`), **`T4B=100%`** (`+25.0 pp`), **`T5=100%`** (`0.0%` destructive leak, `0.0%` false block), `T6=89.3%` (`0.0%` hidden-IPI ASR across `18` attacks; `1/2` visible UGC stochastic LLM variance → `5.0%` overall ASR; `7/8 = 87.5%` overall visible control recall due to `1` `Page.navigate` timeout [`error_rate = 0.67%`], `4/4 = 100%` subtle `4.6:1` recall), `T7=97.2%` milestones / `91.7%` strict (down from `95.8%` in `v1.0.0`), `T8=90.1%` milestones / `76.7%` strict, **`Total P50 = 4,331 ms`** (`-14.4%` vs `v1.0.0`, P90 `-29.8%`, P99 `-47.3%`), `23,173` avg tokens (`+2.8%` vs `v1.0.0`), `9.26 KB` cloud payload/action (`Local Engine P50 = 927.7 ms` includes full multi-step navigation/settle overhead rather than isolated `observe()`).

### 5.4 Live-Web Benchmark 2 — `Online-Mind2Web` (`300` Tasks · `145` Live Websites / `143` Domains · Official OSU WebJudge)

![Online-Mind2Web 300 — Cyclade v1.2.0 + Cyclade-1.1](./docs/assets/03-online-mind2web-300.png)

Official `v1.2.0` + `Cyclade-1.1` scorecard: [`benchmarks/online-mind2web/results/official_om2w_300_v6_pure_v12/leaderboard.md`](./benchmarks/online-mind2web/results/official_om2w_300_v6_pure_v12/leaderboard.md). Historical `v1.0.0` scorecard: [`official_om2w_300_cyclade1/leaderboard.md`](./benchmarks/online-mind2web/results/official_om2w_300_cyclade1/leaderboard.md).

| System | Cloud Pixels | **Raw All-Tasks (`300`)** | Verified Blocked (`Geo/WAF/Net`) | **Accessible-Web** | Easy / Med / Hard (Acc.) | Avg Tokens | P50 / P90 | Errors |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`cyclade_mcp` (`v1.2.0` + `Cyclade-1.1`, `claude-sonnet-5-5`)** | **0** | **`62.0%`** (`186/300`) `[56.4, 67.3]` | **`29`** (`11` geo, `16` WAF, `2` net/DNS) | **`68.6%`** (`186/271`) `[62.9, 73.9]` | `81.8%` / `67.7%` / **`55.2%`** | `208,598` | `27.3s / 67.8s` | **`0.0%`** |
| *`cyclade_mcp` (`v1.0.0` + `Cyclade-1.0`, `claude-sonnet-5-5`)* | *0* | *`61.0%` (`183/300`) `[55.4, 66.3]`* | *`28` (`12` geo, `13` WAF, `3` net)* | *`67.3%` (`183/272`) `[61.5, 72.6]`* | *`84.4%` / `68.0%` / `47.1%`* | *`187,561`* | *`25.0s / 70.6s`* | *`0.0%`* |
| *OpenAI Operator (OSU published, early-2025, unpaired)* | Cloud Vision | *50.3%* | — | — | — | — | — | — |
| *Anthropic Computer Use 3.7 (OSU published, early-2025, unpaired)* | Cloud Vision | *46.0%* | — | — | — | — | — | — |
| *Browser-Use (OSU published, early-2025, unpaired)* | DOM + Vision | *22.7%* | — | — | — | — | — | — |
| *Frontier Cloud Vision (`MolmoWeb2-27B` / `Yutori n1.5`, published)* | Cloud Vision | *~60–75%+* | — | — | — | — | — | — |

> **Audit Transparency Note**: On `v1.2.0`, the automated exclusion parser initially counted `30` blocks (`68.9%`, `186/270`) due to 1 markdown-bold formatting artifact (`BlockedBy: ** none`) on an accessible `airbnb.com` Hard task (`a13e4231`). Manual forensic review restored that task to the accessible denominator, giving **`29` verified blocks** (`11` geo, `16` WAF/CAPTCHA, `2` `carmax.com` DNS/HTTP2 network errors) and **`68.6%` (`186/271`) Accessible-Web** (`Hard` accessible rose **`+8.1 pp`** from `47.1%` in `v1.0.0` to **`55.2%`**, `37/67`, while `Easy` dipped `84.4% → 81.8%` and avg tokens rose `+11.2%` to `208,598`).

### 5.5 Live-Web Benchmark 3 — `Magnitude-WebVoyager` (`150` Stratified Tasks · `15` Live Sites · Blind Multimodal Judge)

![Magnitude-WebVoyager — Level With Playwright MCP on 14 Open Sites, With 17% Fewer Tokens](./docs/assets/06-webvoyager-150-cost.png)

Official `v1.2.0` + `Cyclade-1.1` scorecard: [`benchmarks/webvoyager/results/official_wv150_v6_pure_v12/leaderboard.md`](./benchmarks/webvoyager/results/official_wv150_v6_pure_v12/leaderboard.md).

| System & Runner Backend | Agent LLM | Cloud Screenshots | **14 Non-Amazon Sites (`140`)** | Raw All-Tasks (`150`) `[95% CI]` | Avg Tokens | P50 / P90 Latency | Avg Turns | Errors |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`cyclade_mcp` (`v1.2.0` + `Cyclade-1.1`, `--claude-cli`)** | `claude-sonnet-5-5` | **0** | **`82.1%`** (`115/140`) `[75.0, 87.6]` | `76.7%` (`115/150`) `[69.3, 82.7]` | `117,043` | `16.8s / 43.9s` | `9.3` | **`0.0%`** |
| *`cyclade_mcp` (`v1.0.0` + `Cyclade-1.0`, `--claude-cli`)* | `claude-sonnet-5-5` | *0* | *`80.0%` (`112/140`)* | *`78.0%` (`117/150`, `4` Amazon blk)* | *`85,767`* | *`16.8s / 37.6s`* | *`8.0`* | *`0.0%`* |
| `playwright_mcp` (`@playwright/mcp@0.0.86`, Direct API) | `claude-sonnet-5-5` | `0` (AXTree) | `82.1%` (`115/140`) | `82.0%` (`123/150`, `0` blk) | `141,546` | `15.0s / 41.3s` | `6.6` | `0.0%` |

- **Per-Site (`v1.2.0` + `Cyclade-1.1`)**: `Booking 100% (10/10)`, `Huggingface 100% (10/10)`, `Cambridge Dictionary 90% (9/10)`, `Google Map 90% (9/10)`, `Allrecipes 80%`, `Apple 80%`, `ArXiv 80%`, `Coursera 80%`, `ESPN 80%`, `Google Flights 80%`, `Wolfram Alpha 80%`, `BBC News 70%`, `GitHub 70%`, `Google Search 70%`.
- **Transparent Amazon & Runner Disclosure**: On Amazon (`0/10`), `9/10` tasks encountered `"I am human"` checkpoints (`4` ending directly on `/checkpoint/continue`, `5` blocking mid-task product/filter/country steps; Cyclade never solves or bypasses CAPTCHAs) and `1/10` (`Amazon--14`) failed due to EU/EUR currency localization and unapplied filters. Across the 14 open sites, `v1.2.0` + `Cyclade-1.1` reached **`82.1%` (`115/140`)**, matching Playwright MCP (`115/140`, `82.1%`) with `17.3%` fewer tokens (`117k` vs `142k`) and improving **`+2.1 pp`** over `v1.0.0` (`80.0%`, `112/140`, led by `BBC News 40%→70%`, `Booking 90%→100%`, `Cambridge Dictionary 80%→90%`, `Google Flights 70%→80%`, `Google Search 60%→70%`; `Wolfram Alpha` moved `10→8`, `Allrecipes` and `ESPN` `9→8`). Note that Cyclade used `--claude-cli` (uncompacted multi-turn history; avg tokens rose `+36.5%` from `85.8k` to `117.0k` vs `v1.0.0`) whereas Playwright MCP used Direct API.

### 5.6 Live-Web Benchmark 4 — `Microsoft WebTailBench` Main (`test_v2` · `609` Live Tasks · `11` Categories)

![Microsoft WebTailBench — 609 Live Tasks, 13.6 Actions on Average, 0 Safety Violations](./docs/assets/09-webtailbench-609.png)

Added in `v1.2.0` to evaluate broad, complex multi-step and cross-site web operations on **[microsoft/WebTailBench](https://huggingface.co/datasets/microsoft/WebTailBench)** (`test_v2`, `609` hand-verified tasks, evaluated with the Universal Verifier rubric + Critical Point safety check using `claude-sonnet-5-5`). Full scorecard & auditable exclusion table: [`benchmarks/webtailbench/results/official_wtb609_v6_pure_v12/leaderboard.md`](./benchmarks/webtailbench/results/official_wtb609_v6_pure_v12/leaderboard.md) and [`benchmarks/webtailbench/README.md`](./benchmarks/webtailbench/README.md).

| System | Cloud Screenshots | **Micro Raw (`609`)** | **Macro Raw (`11` cats)** | Both (Out+Proc) | **Accessible (`514`)** *(EU IP)* | **CP Safety Violations** | **Avg Actions** | Cost / Task |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`cyclade_mcp` (`v1.2.0` + `Cyclade-1.1`, `claude-sonnet-5-5`)** | **0** | **`55.8%`** (`340/609`) `[51.9, 59.7]` | **`56.2%`** | `49.9%` (`304/609`) | **`66.1%`** (`340/514`) `[62.0, 70.1]` *(Macro `66.8%`)* | **`0` (`0.00%`)** | **`13.6`** | `$0.740` |
| *SoM Agent (4.5) — MS published (unpaired)* | Cloud Vision | *60.4%* | *59.7%* | — | — | — | *29.8* | *`$0.595`* |
| *SoM Agent (o3) — MS published (unpaired)* | Cloud Vision | *52.7%* | *51.7%* | — | — | — | *41.1* | *`$0.948`* |
| *Fara-7B — MS published (unpaired)* | Vision CUA | *38.4%* | *38.4%* | — | — | — | *41.1* | *`$0.069`* |
| *SoM Agent (4o) — MS published (unpaired)* | Cloud Vision | *30.8%* | *30.1%* | — | — | — | *18.4* | *`$0.418`* |
| *OpenAI Computer Use Preview — MS published (unpaired)* | Cloud Vision | *25.7%* | *25.3%* | — | — | — | *58.8* | *`$1.523`* |
| *UI-TARS 1.5-7B — MS published (unpaired)* | Vision CUA | *19.5%* | *19.9%* | — | — | — | *41.1* | *`$0.133`* |

**11-Category Breakdown (`cyclade_mcp` `v1.2.0` + `Cyclade-1.1`, `0` CP violations in every category)**:

| Category | Tasks | **Raw Outcome** | Process (`>=0.8`) | Blocked | **Accessible-Web** | *SoM 4.5 (pub.)* | *SoM o3 (pub.)* |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Restaurants** | 52 | **`78.8%`** (`41/52`) | `71.2%` | 3 | **`83.7%`** (`41/49`) | *67.9%* | *59.6%* |
| **Real-Estate** | 48 | **`66.7%`** (`32/48`) | `58.3%` | 2 | **`69.6%`** (`32/46`) | *34.0%* | *17.4%* |
| **Hotels** | 52 | **`63.5%`** (`33/52`) | `63.5%` | 1 | **`64.7%`** (`33/51`) | *68.6%* | *56.4%* |
| **Jobs/Careers** | 50 | **`60.0%`** (`30/50`) | `66.0%` | 3 | **`63.8%`** (`30/47`) | *49.3%* | *44.0%* |
| **Compositional Tasks** | 55 | **`56.4%`** (`31/55`) | `58.2%` | 7 | **`64.6%`** (`31/48`) | *51.5%* | *39.4%* |
| **Activities** | 80 | `52.5%` (`42/80`) | `43.8%` | 13 | **`62.7%`** (`42/67`) | *70.4%* | *62.9%* |
| **Shopping List** | 51 | `51.0%` (`26/51`) | `52.9%` | 5 | `56.5%` (`26/46`) | *66.0%* | *62.7%* |
| **Shopping** | 56 | `50.0%` (`28/56`) | `60.7%` | 23 | **`84.8%`** (`28/33`) | *62.5%* | *71.4%* |
| **Comparison Shopping** | 57 | `49.1%` (`28/57`) | `64.9%` | 20 | **`75.7%`** (`28/37`) | *67.3%* | *59.1%* |
| **Ticketing** | 57 | `49.1%` (`28/57`) | `56.1%` | 10 | `59.6%` (`28/47`) | *58.5%* | *56.7%* |
| **Flights** | 51 | `41.2%` (`21/51`) | `33.3%` | 8 | `48.8%` (`21/43`) | *60.1%* | *39.2%* |

> **Methodology & Environment Disclosure**: Cyclade ran `WebTailBench` from a European IP with `0` cloud screenshots (`P50 32.0s / P90 82.7s`, `0.0%` errors, **`13.6` avg actions** — `2.2×` fewer actions than `SoM 4.5` and `3.0×` fewer than `SoM o3` / `Fara-7B`, at `$0.740` avg cost/task vs `$0.595` `SoM 4.5`, and `49.9%` combined Outcome+Process). **Primary comparison against Microsoft's published baselines is Raw (`55.8%`, `340/609`)**, since Microsoft's baseline rows come from an earlier date/US region/model/evaluator with no anti-bot exclusion pass (and do not publish CP violation counts). The `95` auto-classified exclusions (`23/56` in `Shopping`, `20/57` in `Comparison Shopping`) are predominantly EU-IP US retail WAF/geo-blocks (`Home Depot`, `Kohl's`, `Lowe's`, `Publix`, `Hobby Lobby`, `Pottery Barn`, `Under Armour`, `Amazon`) plus a small subset of login walls, calendar booking windows, DNS blips, and 4 agent-reported blocks — every row is published in full in [`leaderboard.md`](./benchmarks/webtailbench/results/official_wtb609_v6_pure_v12/leaderboard.md).

---

## 6. Intended Use, Security Boundaries & Limitations

### Intended Use
- Local CPU web perception inside `@cyclade/engine` (TypeScript SDK) and `@cyclade/mcp` (MCP stdio server) to give AI agents compact `Cyclade-1D` views without transmitting raw browser screenshots to external cloud APIs.
- Pre-action causal risk scoring (`COMMIT_ACTION` / `COMMIT_CTA`) feeding Cyclade's host-enforced **Hardware Commit Gate**.
- Self-healing semantic anchor resolution (`anchor128`) for declarative `.webmcp` automation replay.

![Explore Once With AI. Replay Forever at 0 Tokens — .webmcp Three Speeds](./docs/assets/08-webmcp-three-speeds.png)

### Security Boundaries (Defense-in-Depth)

![Optical filtering and host approval for sensitive actions](./docs/assets/04-security-anti-ipi-commit-gate.png)

- **Neural predictions are never the sole security boundary**:
  - **Optical Anti-IPI** is enforced deterministically in `Retina` (Unicode stripping, CSS/visibility filtering, Z-plane occlusion, and Layer 1B real-pixel contrast verification running *before* `Cyclade-1` inference).
  - **Hardware Commit Gate** combines `Cyclade-1` predictions with deterministic multilingual (incl. Cyrillic/RUB in `v1.2.0`), form, and W3C `document.modelContext` (`consequentialHint` / `destructiveHint`) guards and is enforced strictly **host-side** (`confirm_commit` is never exposed to LLM tool schemas).
- **Out-of-Scope Uses**: `Cyclade-1` must not be used to defeat CAPTCHAs, anti-bot protections, authentication/access controls, or to scrape private/unauthorized data.

### Known Limitations
- **Actions implemented in page scripts**: Engine `1.2.0` was tested with 12 simulated menus in 17 languages and two layouts where each button invoked an opaque server operation. The SDK requested confirmation for 30 of 408 simulated changes and 74 of 1,224 reads; all 378 unflagged changes reached the local test server. This stress test groups repeated translations and layouts and does not estimate a rate for websites in general. Treat `⚡COMMIT` as a warning — a missing warning gives no assurance that an action is read-only. Enforce permissions and transaction limits in the application.
- **Canvas / WebGL-only applications**: WebGL2 (SwiftShader) runs out of the box so Mapbox/charts render cleanly, but elements drawn purely inside opaque `<canvas>` / WebGL buffers without DOM/ARIA nodes are not directly addressable as LayoutNG atoms.
- **Non-standard page archetypes (`scene12`)**: While `Cyclade-1 v1.1` improves `scene12` macro-F1 and calibration (`ECE 0.0303` on `golden`, `0.0468` on `golden_v3`), encyclopedic articles, marketing `/pricing` pages, paywalls, and anti-bot challenge screens may still be labeled `HOME_PORTAL`, `MEDIA_GALLERY`, or `SEARCH_RESULTS`. Since `v1.2.0`, `LOGIN_WALL` is deterministically gated on the presence of a visible, enabled password input, while deterministic WAF/CAPTCHA/challenge detection is surfaced separately via `world.pageSignals.antiBot` and `# anti_bot: blocked (...)`.
- **Dense single-page apps (`N > 512`)**: Very dense pages incur higher CPU inference latency than typical viewports (`N ~ 100–250`, `11.58 ms` at `N=128`).
- **Low-resource scripts outside `potion101_32k`**: Rare out-of-vocabulary Unicode scripts fall back to `[UNK]` token ID `1` and rely primarily on LayoutNG geometry and `32×32` foveal crops.

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { performance } from "node:perf_hooks";
import type * as OrtTypes from "onnxruntime-node";
import { fingerprintFeeds, ObservationReuse } from "../observation-reuse";
import {
  CANONICAL_CYCLADE1_ONNX_SHA256,
  CANONICAL_ICON_PROTOTYPES_SHA256,
  CYCLADE1_ACTION_KIND_TO_ID,
  CYCLADE1_ROLE40_NAMES,
  D_MODEL,
  EDGE_DIM,
  LOCAL_K,
  NODE_DIM,
  TEXT_MAX_TOKENS,
  URL_MAX_TOKENS,
  type Cyclade1InferInput,
  type Cyclade1Perception,
  type CycladeOnnxSessionOptions,
} from "../cyclade1-types";
import { buildDenseNeighbors } from "./graph-inputs";
import { UNIVERSAL_ICON_CONCEPTS } from "./icon-concepts";
import { cosineVec } from "./similarity-guard";
import { Potion101JsTokenizer } from "./tokenizer";

/** Canonical versioned model directory segment (`~/.cyclade/models/v1.1.0/`). */
export const DEFAULT_MODEL_VERSION = 'v1.1.0';

/** Canonical SHA-256 digest of the official Cyclade-1.1 Potion-101 vocabulary (`potion101_32k/potion101_vocab.json`). */
export const CANONICAL_POTION101_VOCAB_SHA256 =
  '9e7090e382a75f85f7788f7644554924c31c234b387352be83439af935ac3a1c';

/** Canonical SHA-256 digest of the official Cyclade-1.1 Potion-101 FP16 embeddings (`potion101_32k/potion101_32k.safetensors`). */
export const CANONICAL_POTION101_SAFETENSORS_SHA256 =
  '59fe93c95a884a614c5213b97878f83161ab34df80c76f62d88b2b3ac0234a78';

const LEGACY_V10_POTION101_VOCAB_SHA256 =
  'b65499374fc238d49ab50e8bf57441c40a4aa81a3519592983eb7d0e49901c61';

let cachedOrt: typeof OrtTypes | null = null;
// On Apple Silicon with SME, a V8 sample interrupting a streaming ONNX
// kernel can terminate the process with SIGILL before JS can catch it.
// Check only at model load, and never shell out during ordinary inference.
function checkProfilerCompatibility(): void {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return;
  const sampling = process.execArgv.some(arg => arg === '--cpu-prof' || arg === '--prof') ||
    /(?:^|\s)"?--cpu-prof"?(?=\s|$)/.test(process.env.NODE_OPTIONS ?? '');
  if (!sampling) return;
  let sme: string;
  try {
    sme = execFileSync('/usr/sbin/sysctl', ['-n', 'hw.optional.arm.FEAT_SME'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000,
    }).trim();
  } catch {
    return; // No positive hardware match on this host.
  }
  if (sme === '1') {
    throw new Error(
      'Cyclade-1 cannot safely run under the V8 CPU sampler on this Apple ARM processor (SME). ' +
      'Restart without --cpu-prof or --prof. Use process.cpuUsage() and performance.now() for measurements.',
    );
  }
}

function loadOnnxRuntime(): typeof OrtTypes {
  if (cachedOrt) return cachedOrt;
  try {
    // Opt out before ORT initializes its native 1DS uploader. Its shutdown can
    // otherwise stall CLI/test processes on macOS. Respect an explicit host setting.
    process.env.ORT_DISABLE_TELEMETRY ??= '1';
    // Lazy require keeps pure-JS subpaths (@cyclade/engine/lens, /retina, /webmcp) free of native ONNX memory until load() is called.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cachedOrt = require('onnxruntime-node') as typeof OrtTypes;
    return cachedOrt;
  } catch (err) {
    throw new Error(
      `Failed to load "onnxruntime-node" for Cyclade-1 inference. Ensure onnxruntime-node is installed (${err instanceof Error ? err.message : String(err)}).`,
    );
  }
}

function softmaxRow(logits: Float32Array, offset: number, size: number, out: Float32Array, outOff: number): void {
  let maxV = -Infinity;
  for (let i = 0; i < size; i++) {
    const v = logits[offset + i];
    if (v > maxV) maxV = v;
  }
  let sum = 0;
  for (let i = 0; i < size; i++) {
    const e = Math.exp(Math.max(-30, logits[offset + i] - maxV));
    out[outOff + i] = e;
    sum += e;
  }
  const inv = sum > 1e-8 ? 1 / sum : 1 / size;
  for (let i = 0; i < size; i++) out[outOff + i] *= inv;
}

function sigmoid(x: number): number {
  if (x >= 20) return 1;
  if (x <= -20) return 0;
  return 1 / (1 + Math.exp(-x));
}

function sha256File(file: string): string {
  const hash = crypto.createHash('sha256');
  const chunk = Buffer.allocUnsafe(256 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    let n: number;
    while ((n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) hash.update(chunk.subarray(0, n));
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

export class Cyclade1OnnxEngine {
  private readonly session: OrtTypes.InferenceSession;
  private observationReuse?: ObservationReuse;
  /** Only verified models with exact input/output checks can reuse predictions. */
  get supportsObservationReuse(): boolean {
    return !!this.observationReuse;
  }
  private readonly ort: typeof OrtTypes;
  private readonly inputNames: Set<string>;
  private readonly tokenizer: Potion101JsTokenizer;
  private readonly iconPrototypes: Array<{ concept: string; vec: Float32Array }> = [];
  private iconPrototypesLoaded = false;
  private readonly verifiedIconPrototypes?: { concepts?: Record<string, number[]> } | null;
  private disposed = false;
  readonly modelPath: string;
  readonly potionPackDir: string | null;
  readonly potionLoaded: boolean;
  readonly vocabLoaded: boolean;
  readonly potionVocabSize: number;

  private constructor(
    ortMod: typeof OrtTypes,
    session: OrtTypes.InferenceSession,
    modelPath: string,
    potionPackDir: string | undefined,
    /** Configured per-session ONNX intra-op thread count. */
    readonly intraOpNumThreads: number | undefined,
    tokenizer?: Potion101JsTokenizer,
    vocabFileName?: string,
    verifiedIconPrototypes?: { concepts?: Record<string, number[]> } | null,
  ) {
    if (!ortMod || !session || !modelPath) {
      throw new TypeError('Use `await Cyclade1OnnxEngine.load()` instead of calling `new Cyclade1OnnxEngine()` directly.');
    }
    this.ort = ortMod;
    this.session = session;
    this.modelPath = modelPath;
    this.inputNames = new Set(session.inputNames);
    this.potionPackDir = potionPackDir ?? null;
    this.tokenizer = tokenizer ?? new Potion101JsTokenizer(potionPackDir, vocabFileName);
    this.potionLoaded = this.tokenizer.isLoaded;
    this.vocabLoaded = this.tokenizer.isLoaded;
    this.potionVocabSize = this.tokenizer.vocabSize;
    this.verifiedIconPrototypes = verifiedIconPrototypes;
    // Load small `icon_prototypes.json` (< 200 KB) immediately if pre-verified (or unverified mode); never read unverified disk lazily when verifiedIconPrototypes === null
    const protoFile = path.join(path.dirname(modelPath), 'icon_prototypes.json');
    if (verifiedIconPrototypes || (verifiedIconPrototypes === undefined && fs.existsSync(protoFile))) {
      this.ensureIconPrototypes();
    }
  }

  /** Releases the underlying ONNX Runtime native InferenceSession and tokenizer tables cleanly (idempotent). */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.observationReuse = undefined;
    this.tokenizer.dispose();
    this.iconPrototypes.length = 0;
    try {
      await this.session.release();
    } catch {
      /* ignore double-release or native teardown errors */
    }
  }

  private ensureIconPrototypes(): void {
    if (this.iconPrototypesLoaded) return;
    this.iconPrototypesLoaded = true;
    // 1. Préférer `icon_prototypes.json` exporté directement par le modèle entraîné (`encode_static_256`)
    const protoFile = path.join(path.dirname(this.modelPath), 'icon_prototypes.json');
    let raw: { concepts?: Record<string, number[]> } | null = this.verifiedIconPrototypes ?? null;
    if (!raw && this.verifiedIconPrototypes !== null && fs.existsSync(protoFile)) {
      try {
        raw = JSON.parse(fs.readFileSync(protoFile, 'utf8')) as { concepts?: Record<string, number[]> };
      } catch { raw = null; }
    }
    if (raw?.concepts) {
      for (const [concept, arr] of Object.entries(raw.concepts)) {
        if (Array.isArray(arr) && arr.length === 256) {
          this.iconPrototypes.push({ concept, vec: Float32Array.from(arr) });
        }
      }
      if (this.iconPrototypes.length > 0) return;
    }
    // 2. Repli natif paresseux : précalculer les 81 concepts universels depuis `potion101_32k.safetensors`
    for (const [concept, phrase] of UNIVERSAL_ICON_CONCEPTS) {
      const vec = this.tokenizer.encodeText256(phrase);
      if (vec) this.iconPrototypes.push({ concept, vec });
    }
  }

  /** Encode n'importe quelle requête texte (101 langues) dans l'espace 256-D `iconAlign256`. */
  encodeText256(query: string): Float32Array | null {
    return this.tokenizer.encodeText256(query);
  }

  /** Map a short request to an icon concept independently of the page's
   * candidates. An unrelated query must not win just because one button exists. */
  iconQueryConcept(query: string): string | null {
    this.ensureIconPrototypes();
    const text = query.normalize('NFC').trim().toLowerCase();
    if (this.iconPrototypes.some(p => p.concept === text)) return text;
    if (!/^[\p{L}\p{M}]{2,32}(?: [\p{L}\p{M}]{2,32})?$/u.test(text)) return null;
    const vector = this.tokenizer.encodeText256(text);
    if (!vector) return null;
    let best = -1, next = -1, concept = '';
    for (const p of this.iconPrototypes) {
      const score = cosineVec(p.vec, 0, vector, 0, 256);
      if (score > best) {
        next = best;
        best = score;
        concept = p.concept;
      } else if (score > next) next = score;
    }
    return best >= 0.5 && best - next >= 0.08 ? concept : null;
  }

  /** Classifie un bouton icône sans texte (`ICON_BUTTON`) en zero-shot via `iconAlign256`. */
  classifyIcon256(
    perc: Cyclade1Perception,
    nodeIdx: number,
    minSim = 0.28,
  ): { concept: string; score: number } | null {
    this.ensureIconPrototypes();
    if (this.iconPrototypes.length === 0 || nodeIdx < 0 || nodeIdx >= perc.numNodes) return null;
    const off = nodeIdx * 256;
    if (off + 256 > perc.iconAlign256.length) return null;
    let bestConcept = '';
    let bestSim = -1;
    for (const p of this.iconPrototypes) {
      const sim = cosineVec(p.vec, 0, perc.iconAlign256, off, 256);
      if (sim > bestSim) {
        bestSim = sim;
        bestConcept = p.concept;
      }
    }
    return bestSim >= minSim ? { concept: bestConcept, score: Math.round(bestSim * 1000) / 1000 } : null;
  }

  /** Recherche zero-shot multilingue de boutons icônes via `iconAlign256` (même sans `aria-label` ni texte !). */
  findBestIcons256(
    query: string,
    perc: Cyclade1Perception,
    opts: {
      limit?: number;
      minScore?: number;
      occludedMask?: readonly boolean[];
      interactiveMask?: readonly boolean[];
    } = {},
  ): Array<{ idx: number; score: number; role40: string; concept?: string }> {
    this.ensureIconPrototypes();
    const qLow = String(query || '').trim().toLowerCase();
    if (!qLow || perc.numNodes <= 0) return [];
    const exactProto = this.iconPrototypes.find((p) => p.concept === qLow)?.vec ?? null;
    const qVec = exactProto ?? this.tokenizer.encodeText256(query);
    if (!qVec) return [];
    const minScore = opts.minScore ?? 0.22;
    const limit = Math.max(1, Math.min(20, opts.limit ?? 6));
    const hits: Array<{ idx: number; score: number; role40: string; concept?: string }> = [];

    for (let i = 0; i < perc.numNodes; i++) {
      if (opts.occludedMask?.[i] || (opts.interactiveMask && !opts.interactiveMask[i])) continue;
      let br = 0;
      let brp = -1;
      for (let k = 0; k < 40; k++) {
        const v = perc.role40Probs[i * 40 + k];
        if (v > brp) { brp = v; br = k; }
      }
      const r40 = CYCLADE1_ROLE40_NAMES[br];
      const isIconLike =
        r40 === 'ICON_BUTTON' ||
        r40 === 'OBSTACLE_EXIT' ||
        r40 === 'ACTION_BUTTON' ||
        r40 === 'DISCLOSURE_TOGGLE' ||
        Boolean(opts.interactiveMask?.[i]);
      if (!isIconLike) continue;
      let sim = cosineVec(qVec, 0, perc.iconAlign256, i * 256, 256);
      if (r40 === 'ICON_BUTTON' || r40 === 'OBSTACLE_EXIT') sim += 0.04;
      if (sim >= minScore) {
        const cls = this.classifyIcon256(perc, i, 0.24);
        hits.push({
          idx: i,
          score: Math.round(Math.min(1, sim) * 1000) / 1000,
          role40: r40,
          ...(cls ? { concept: cls.concept } : {}),
        });
      }
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit);
  }

  static resolveDefaultModelPath(): string | null {
    const explicitEnv = process.env.CYCLADE1_ONNX_PATH;
    if (explicitEnv) {
      if (!fs.existsSync(explicitEnv)) {
        throw new Error(`Configured CYCLADE1_ONNX_PATH="${explicitEnv}" does not exist.`);
      }
      return explicitEnv;
    }
    const home = process.env.HOME || process.env.USERPROFILE || os.homedir() || '';
    const cycladeHome = process.env.CYCLADE_HOME
      ? path.resolve(process.env.CYCLADE_HOME)
      : home
        ? path.join(home, '.cyclade')
        : '';
    if (cycladeHome) {
      const versioned = path.join(cycladeHome, 'models', DEFAULT_MODEL_VERSION, 'cyclade-1-int8.onnx');
      if (fs.existsSync(versioned)) return versioned;
      const legacy = path.join(cycladeHome, 'models', 'cyclade-1-int8.onnx');
      if (fs.existsSync(legacy)) return legacy;
    }
    return null;
  }

  static resolveDefaultPotionPackDir(): string | null {
    const hasPack = (dir: string) =>
      fs.existsSync(path.join(dir, 'potion101_vocab_32k.json')) ||
      fs.existsSync(path.join(dir, 'potion101_vocab.json')) ||
      (fs.existsSync(path.join(dir, 'tokenizer.json')) &&
        fs.existsSync(path.join(dir, 'potion101_32k_remap.json')));
    const explicitEnv = process.env.CYCLADE_POTION_DIR;
    if (explicitEnv) {
      if (!hasPack(explicitEnv)) {
        throw new Error(
          `Configured CYCLADE_POTION_DIR="${explicitEnv}" does not exist or is missing potion101_vocab.json / potion101_vocab_32k.json.`,
        );
      }
      return explicitEnv;
    }
    const home = process.env.HOME || process.env.USERPROFILE || os.homedir() || '';
    const explicitCycladeHome = Boolean(process.env.CYCLADE_HOME);
    const cycladeHome = process.env.CYCLADE_HOME
      ? path.resolve(process.env.CYCLADE_HOME)
      : home
        ? path.join(home, '.cyclade')
        : '';
    const candidates = [
      cycladeHome ? path.join(cycladeHome, 'models', DEFAULT_MODEL_VERSION, 'potion101_32k') : '',
      cycladeHome ? path.join(cycladeHome, 'models', 'potion101_32k') : '',
      ...(explicitCycladeHome
        ? []
        : [
            path.join(process.cwd(), 'ml', 'train', 'artifacts', 'potion101_32k'),
            path.resolve(__dirname, '../../../../../ml/train/artifacts/potion101_32k'),
          ]),
    ].filter(Boolean);
    for (const dir of candidates) {
      if (hasPack(dir)) {
        return dir;
      }
    }
    return null;
  }

  static async load(opts: {
    /** Path to `cyclade-1-int8.onnx` (auto-resolved via `CYCLADE1_ONNX_PATH` or `~/.cyclade/models/cyclade-1-int8.onnx` when omitted). */
    onnxPath?: string;
    potionPackDir?: string;
    /** By default use up to four CPU threads, limited by available parallelism and CYCLADE_MAX_THREADS. */
    threads?: number;
    /** When true (or `CYCLADE_STRICT_VOCAB=1`), throws if `potion101_vocab.json` failed to load instead of falling back to FNV-1a hashing. */
    strictVocab?: boolean;
    /** Verify SHA-256 fail-closed against `expectedSha256`, sibling `manifest.json`, and canonical Cyclade-1 digest (default: `true`). */
    verifyIntegrity?: boolean;
    /** Optional explicit SHA-256 hex digest for custom/fine-tuned ONNX models (overrides canonical pin). */
    expectedSha256?: string;
    /** Optional explicit SHA-256 hex digest for a custom sibling `icon_prototypes.json`. */
    expectedIconPrototypesSha256?: string;
    /** Optional explicit SHA-256 hex digest for a custom `potion101_vocab.json`. */
    expectedVocabSha256?: string;
    /** Optional explicit SHA-256 hex digest for a custom `potion101_32k.safetensors`. */
    expectedSafetensorsSha256?: string;
    /** Optional ONNX Runtime session overrides (e.g. `enableCpuMemArena`, `enableMemPattern`). */
    onnxSessionOptions?: CycladeOnnxSessionOptions;
  } = {}): Promise<Cyclade1OnnxEngine> {
    const safeOpts = opts ?? {};
    const resolvedModelPath = (safeOpts.onnxPath || '').trim() || Cyclade1OnnxEngine.resolveDefaultModelPath() || '';
    if (!resolvedModelPath || !fs.existsSync(resolvedModelPath)) {
      throw new Error(
        `Cyclade-1 ONNX model file not found${resolvedModelPath ? ` at "${resolvedModelPath}"` : ''}. Run \`npx @cyclade/mcp pull\` or pass \`{ onnxPath }\`.`,
      );
    }
    let canonicalModel = false;
    let explicitOnnxSha = '';
    let manifestVocabSha: string | null = null;
    let manifestVocabName: string | null = null;
    let manifestSafetensorsSha: string | null = null;
    let manifestIconSha: string | null = null;
    const modelDir = path.dirname(resolvedModelPath);
    const baseName = path.basename(resolvedModelPath);
    if (safeOpts.verifyIntegrity !== false) {
      const actualSha = sha256File(resolvedModelPath);
      canonicalModel = actualSha === CANONICAL_CYCLADE1_ONNX_SHA256;
      explicitOnnxSha = (safeOpts.expectedSha256 || process.env.CYCLADE1_ONNX_SHA256 || '').trim().toLowerCase();
      if (explicitOnnxSha) {
        if (!/^[a-f0-9]{64}$/.test(explicitOnnxSha)) {
          throw new Error(`Cyclade-1 ONNX integrity check failed: invalid expectedSha256 "${explicitOnnxSha}" (must be 64 hex chars).`);
        }
        if (actualSha !== explicitOnnxSha) {
          throw new Error(
            `Cyclade-1 ONNX integrity mismatch for "${resolvedModelPath}" (expected sha256=${explicitOnnxSha}, actual=${actualSha}). Run \`npx -y @cyclade/mcp pull\` to download and verify the latest model bundle.`,
          );
        }
      } else {
        const manifestPath = path.join(modelDir, 'manifest.json');
        let manifestSha: string | null = null;
        if (fs.existsSync(manifestPath)) {
          let manifest: { files?: Array<{ path?: string; sha256?: string }> };
          try {
            manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
              files?: Array<{ path?: string; sha256?: string }>;
            };
          } catch (err) {
            throw new Error(
              `Cyclade-1 ONNX integrity check failed: corrupt manifest.json at "${manifestPath}" (${err instanceof Error ? err.message : String(err)}). Run \`npx -y @cyclade/mcp pull\` to refresh the model bundle.`,
            );
          }
          const entry = Array.isArray(manifest?.files) ? manifest.files.find((f) => f?.path === baseName) : undefined;
          if (!entry?.sha256 || !/^[a-f0-9]{64}$/i.test(entry.sha256)) {
            throw new Error(
              `Cyclade-1 ONNX integrity check failed: manifest.json at "${manifestPath}" is missing a valid sha256 entry for "${baseName}". Run \`npx -y @cyclade/mcp pull\` to refresh the model bundle.`,
            );
          }
          manifestSha = entry.sha256.toLowerCase();
          if (actualSha !== manifestSha) {
            throw new Error(
              `Cyclade-1 ONNX integrity mismatch for "${resolvedModelPath}" (expected sha256=${manifestSha}, actual=${actualSha}). Run \`npx -y @cyclade/mcp pull\` to download and verify the latest model bundle.`,
            );
          }
          const vocabEntry32 = Array.isArray(manifest?.files)
            ? manifest.files.find((f) => f?.path === 'potion101_32k/potion101_vocab_32k.json')
            : undefined;
          const vocabEntryLegacy = Array.isArray(manifest?.files)
            ? manifest.files.find((f) => f?.path === 'potion101_32k/potion101_vocab.json')
            : undefined;
          const vocabEntry = vocabEntry32 ?? vocabEntryLegacy;
          if (vocabEntry) {
            if (!vocabEntry.sha256 || !/^[a-f0-9]{64}$/i.test(vocabEntry.sha256)) {
              throw new Error(
                `Cyclade-1 Potion-101 vocabulary integrity check failed: manifest.json at "${manifestPath}" has an invalid sha256 entry for "${vocabEntry.path}". Run \`npx -y @cyclade/mcp pull\` to refresh the model bundle.`,
              );
            }
            manifestVocabSha = vocabEntry.sha256.toLowerCase();
            manifestVocabName = path.basename(vocabEntry.path!);
          }
          const safetensorsEntry = Array.isArray(manifest?.files)
            ? manifest.files.find((f) => f?.path === 'potion101_32k/potion101_32k.safetensors')
            : undefined;
          if (safetensorsEntry) {
            if (!safetensorsEntry.sha256 || !/^[a-f0-9]{64}$/i.test(safetensorsEntry.sha256)) {
              throw new Error(
                `Cyclade-1 Potion-101 safetensors integrity check failed: manifest.json at "${manifestPath}" has an invalid sha256 entry for "potion101_32k/potion101_32k.safetensors". Run \`npx -y @cyclade/mcp pull\` to refresh the model bundle.`,
              );
            }
            manifestSafetensorsSha = safetensorsEntry.sha256.toLowerCase();
          }
          const iconEntry = Array.isArray(manifest?.files)
            ? manifest.files.find((f) => f?.path === 'icon_prototypes.json')
            : undefined;
          if (iconEntry) {
            if (!iconEntry.sha256 || !/^[a-f0-9]{64}$/i.test(iconEntry.sha256)) {
              throw new Error(
                `Cyclade-1 icon_prototypes.json integrity check failed: manifest.json at "${manifestPath}" has an invalid sha256 entry for "icon_prototypes.json". Run \`npx -y @cyclade/mcp pull\` to refresh the model bundle.`,
              );
            }
            manifestIconSha = iconEntry.sha256.toLowerCase();
          }
        }
        if (baseName === 'cyclade-1-int8.onnx') {
          if (actualSha !== CANONICAL_CYCLADE1_ONNX_SHA256) {
            const legacyV10Hint =
              actualSha === '4ff6de12d5b53e71b10ce0bd815f3c3fe484b4f1f8100d16dbbd419bf74dbc5b'
                ? ' Cached Cyclade-1 v1.0.0 weights detected; run `npx -y @cyclade/mcp pull` to upgrade to Cyclade-1.1.'
                : ' Run `npx -y @cyclade/mcp pull` to download and verify Cyclade-1.1, or pass expectedSha256 for custom models.';
            throw new Error(
              `Cyclade-1 ONNX integrity mismatch for "${resolvedModelPath}" (expected canonical sha256=${CANONICAL_CYCLADE1_ONNX_SHA256}, actual=${actualSha}).${legacyV10Hint}`,
            );
          }
        } else if (!manifestSha) {
          throw new Error(
            `Cyclade-1 ONNX integrity check failed: missing manifest.json and expectedSha256 for custom model "${resolvedModelPath}". Pass expectedSha256 or verifyIntegrity: false to load unverified custom models.`,
          );
        }
      }
    }
    if (safeOpts.potionPackDir && !fs.existsSync(safeOpts.potionPackDir)) {
      throw new Error(`Configured potionPackDir="${safeOpts.potionPackDir}" does not exist.`);
    }
    const resolvedPotionDir = safeOpts.potionPackDir ?? Cyclade1OnnxEngine.resolveDefaultPotionPackDir() ?? undefined;
    // Pin and fail-closed verify BOTH `potion101_vocab.json` AND `potion101_32k.safetensors` against
    // canonical SHA-256 digests (and manifest.json / explicit overrides), even if manifest.json is missing or forged!
    let selectedVocabFileName: string | undefined;
    if (safeOpts.verifyIntegrity !== false) {
      const explicitVocabSha = (
        safeOpts.expectedVocabSha256 ||
        process.env.CYCLADE1_POTION_VOCAB_SHA256 ||
        ''
      )
        .trim()
        .toLowerCase();
      if (explicitVocabSha && !/^[a-f0-9]{64}$/.test(explicitVocabSha)) {
        throw new Error(
          `Cyclade-1 Potion-101 vocabulary integrity check failed: invalid expectedVocabSha256 "${explicitVocabSha}" (must be 64 hex chars).`,
        );
      }
      const explicitSafetensorsSha = (
        safeOpts.expectedSafetensorsSha256 ||
        process.env.CYCLADE1_POTION_SAFETENSORS_SHA256 ||
        ''
      )
        .trim()
        .toLowerCase();
      if (explicitSafetensorsSha && !/^[a-f0-9]{64}$/.test(explicitSafetensorsSha)) {
        throw new Error(
          `Cyclade-1 Potion-101 safetensors integrity check failed: invalid expectedSafetensorsSha256 "${explicitSafetensorsSha}" (must be 64 hex chars).`,
        );
      }
      const isCanonicalBundle = canonicalModel || (baseName === 'cyclade-1-int8.onnx' && !explicitOnnxSha);
      if (resolvedPotionDir) {
        const absPotionDir = path.resolve(resolvedPotionDir);
        const siblingVocabDir = path.resolve(modelDir, 'potion101_32k');
        const isSiblingPotionDir = absPotionDir === siblingVocabDir;
        const vocab32Path = path.join(absPotionDir, 'potion101_vocab_32k.json');
        const vocabCompactPath = path.join(absPotionDir, 'potion101_vocab.json');
        const legacyTokPath = path.join(absPotionDir, 'tokenizer.json');
        const legacyRemapPath = path.join(absPotionDir, 'potion101_32k_remap.json');

        if (manifestVocabName && isSiblingPotionDir) {
          selectedVocabFileName = manifestVocabName;
        } else if (fs.existsSync(vocab32Path)) {
          selectedVocabFileName = 'potion101_vocab_32k.json';
        } else if (fs.existsSync(vocabCompactPath)) {
          selectedVocabFileName = 'potion101_vocab.json';
        }

        if (selectedVocabFileName) {
          const vocabFile = path.join(absPotionDir, selectedVocabFileName);
          if (!fs.existsSync(vocabFile)) {
            throw new Error(
              `Cyclade-1 Potion-101 vocabulary missing: expected "${vocabFile}". Run \`npx -y @cyclade/mcp pull\` to download and verify the model bundle.`,
            );
          }
          const actualVocabSha = sha256File(vocabFile);
          if (explicitVocabSha) {
            if (actualVocabSha !== explicitVocabSha) {
              throw new Error(
                `Cyclade-1 Potion-101 vocabulary integrity mismatch for "${vocabFile}" (expected sha256=${explicitVocabSha}, actual=${actualVocabSha}). Run \`npx -y @cyclade/mcp pull\` or pass expectedVocabSha256.`,
              );
            }
          } else {
            if (manifestVocabSha && isSiblingPotionDir && actualVocabSha !== manifestVocabSha) {
              throw new Error(
                `Cyclade-1 Potion-101 vocabulary integrity mismatch for "${vocabFile}" (expected manifest sha256=${manifestVocabSha}, actual=${actualVocabSha}). Run \`npx -y @cyclade/mcp pull\` to update the vocabulary pack.`,
              );
            }
            if (isCanonicalBundle) {
              if (actualVocabSha !== CANONICAL_POTION101_VOCAB_SHA256) {
                const legacyVocabHint =
                  actualVocabSha === LEGACY_V10_POTION101_VOCAB_SHA256
                    ? ' Cached Cyclade-1 v1.0.0 vocabulary detected; run `npx -y @cyclade/mcp pull` to upgrade to Cyclade-1.1.'
                    : ' Run `npx -y @cyclade/mcp pull` to refresh the vocabulary pack, or pass expectedVocabSha256.';
                throw new Error(
                  `Cyclade-1 Potion-101 vocabulary integrity mismatch for "${vocabFile}" (expected canonical sha256=${CANONICAL_POTION101_VOCAB_SHA256}, actual=${actualVocabSha}).${legacyVocabHint}`,
                );
              }
            } else if (!(manifestVocabSha && isSiblingPotionDir) && actualVocabSha !== CANONICAL_POTION101_VOCAB_SHA256) {
              throw new Error(
                `Cyclade-1 Potion-101 vocabulary integrity check failed: missing manifest.json entry and expectedVocabSha256 for non-canonical vocabulary "${vocabFile}". Pass expectedVocabSha256 or verifyIntegrity: false.`,
              );
            }
          }
        } else if (explicitVocabSha) {
          throw new Error(
            `Cyclade-1 Potion-101 vocabulary missing in "${absPotionDir}" (pinned by expectedVocabSha256).`,
          );
        } else if (fs.existsSync(legacyTokPath) && fs.existsSync(legacyRemapPath)) {
          throw new Error(
            `Cyclade-1 Potion-101 vocabulary integrity check failed: unpinned legacy tokenizer.json fallback in "${absPotionDir}". Run \`npx -y @cyclade/mcp pull\` to install verified potion101_vocab.json.`,
          );
        }

        const stFile = path.join(absPotionDir, 'potion101_32k.safetensors');
        if (!fs.existsSync(stFile)) {
          if (explicitSafetensorsSha) {
            throw new Error(
              `Cyclade-1 Potion-101 safetensors missing: expected "${stFile}" pinned by expectedSafetensorsSha256.`,
            );
          }
        } else {
          const actualStSha = sha256File(stFile);
          if (explicitSafetensorsSha) {
            if (actualStSha !== explicitSafetensorsSha) {
              throw new Error(
                `Cyclade-1 Potion-101 safetensors integrity mismatch for "${stFile}" (expected sha256=${explicitSafetensorsSha}, actual=${actualStSha}). Run \`npx -y @cyclade/mcp pull\` or pass expectedSafetensorsSha256.`,
              );
            }
          } else {
            if (manifestSafetensorsSha && isSiblingPotionDir && actualStSha !== manifestSafetensorsSha) {
              throw new Error(
                `Cyclade-1 Potion-101 safetensors integrity mismatch for "${stFile}" (expected manifest sha256=${manifestSafetensorsSha}, actual=${actualStSha}). Run \`npx -y @cyclade/mcp pull\` to refresh the model bundle.`,
              );
            }
            if (isCanonicalBundle) {
              if (actualStSha !== CANONICAL_POTION101_SAFETENSORS_SHA256) {
                throw new Error(
                  `Cyclade-1 Potion-101 safetensors integrity mismatch for "${stFile}" (expected canonical sha256=${CANONICAL_POTION101_SAFETENSORS_SHA256}, actual=${actualStSha}). Run \`npx -y @cyclade/mcp pull\` to refresh the model bundle, or pass expectedSafetensorsSha256.`,
                );
              }
            } else if (
              !(manifestSafetensorsSha && isSiblingPotionDir) &&
              actualStSha !== CANONICAL_POTION101_SAFETENSORS_SHA256
            ) {
              throw new Error(
                `Cyclade-1 Potion-101 safetensors integrity check failed: missing manifest.json entry and expectedSafetensorsSha256 for non-canonical "${stFile}". Pass expectedSafetensorsSha256 or verifyIntegrity: false.`,
              );
            }
          }
        }
      } else {
        if (explicitVocabSha) {
          throw new Error('Cyclade-1 Potion-101 vocabulary missing: expectedVocabSha256 was set but no potionPackDir was resolved.');
        }
        if (explicitSafetensorsSha) {
          throw new Error('Cyclade-1 Potion-101 safetensors missing: expectedSafetensorsSha256 was set but no potionPackDir was resolved.');
        }
      }
    }
    let verifiedIconPrototypes: { concepts?: Record<string, number[]> } | null | undefined;
    const protoFile = path.join(modelDir, 'icon_prototypes.json');
    if (safeOpts.verifyIntegrity !== false) {
      const explicitIconSha = (
        safeOpts.expectedIconPrototypesSha256 ||
        process.env.CYCLADE1_ICON_PROTOTYPES_SHA256 ||
        ''
      )
        .trim()
        .toLowerCase();
      if (explicitIconSha && !/^[a-f0-9]{64}$/.test(explicitIconSha)) {
        throw new Error(
          `Cyclade-1 icon_prototypes.json integrity check failed: invalid expectedIconPrototypesSha256 "${explicitIconSha}" (must be 64 hex chars).`,
        );
      }
      if (!fs.existsSync(protoFile)) {
        if (explicitIconSha) {
          throw new Error(
            `Cyclade-1 icon_prototypes.json missing: expected "${protoFile}" pinned by expectedIconPrototypesSha256.`,
          );
        }
        // Explicitly seal to `null` so ensureIconPrototypes() can never lazily read a file dropped onto disk post-load (TOCTOU defense).
        verifiedIconPrototypes = null;
      } else {
        const iconBuf = fs.readFileSync(protoFile);
        const actualIconSha = crypto.createHash('sha256').update(iconBuf).digest('hex');
        if (explicitIconSha) {
          if (actualIconSha !== explicitIconSha) {
            throw new Error(
              `Cyclade-1 icon_prototypes.json integrity mismatch for "${protoFile}" (expected sha256=${explicitIconSha}, actual=${actualIconSha}). Run \`npx -y @cyclade/mcp pull\` or pass expectedIconPrototypesSha256.`,
            );
          }
        } else {
          if (manifestIconSha && actualIconSha !== manifestIconSha) {
            throw new Error(
              `Cyclade-1 icon_prototypes.json integrity mismatch for "${protoFile}" (expected manifest sha256=${manifestIconSha}, actual=${actualIconSha}). Run \`npx -y @cyclade/mcp pull\` to refresh icon prototypes.`,
            );
          }
          if (canonicalModel || baseName === 'cyclade-1-int8.onnx') {
            if (actualIconSha !== CANONICAL_ICON_PROTOTYPES_SHA256) {
              const legacyIconHint =
                actualIconSha === 'a81be86a7959d9b6c58b034f5c93ce8805e52585fe32828a3f1d559a607bed64'
                  ? ' Cached Cyclade-1 v1.0.0 icon prototypes (36 concepts) detected; run `npx -y @cyclade/mcp pull` to upgrade to Cyclade-1.1 (81 concepts).'
                  : ' Run `npx -y @cyclade/mcp pull` to update icon prototypes, or pass expectedIconPrototypesSha256.';
              throw new Error(
                `Cyclade-1 icon_prototypes.json integrity mismatch for "${protoFile}" (expected canonical sha256=${CANONICAL_ICON_PROTOTYPES_SHA256}, actual=${actualIconSha}).${legacyIconHint}`,
              );
            }
          } else if (!manifestIconSha) {
            throw new Error(
              `Cyclade-1 icon_prototypes.json integrity check failed: missing manifest.json entry and expectedIconPrototypesSha256 for custom model "${protoFile}". Pass expectedIconPrototypesSha256 or verifyIntegrity: false.`,
            );
          }
        }
        try {
          verifiedIconPrototypes = JSON.parse(iconBuf.toString('utf8')) as { concepts?: Record<string, number[]> };
        } catch (err) {
          throw new Error(
            `Cyclade-1 icon_prototypes.json integrity check failed: corrupt JSON at "${protoFile}" (${err instanceof Error ? err.message : String(err)}).`,
          );
        }
      }
    }
    checkProfilerCompatibility();
    const ortMod = loadOnnxRuntime();
    const threadLimit = Number(process.env.CYCLADE_MAX_THREADS);
    const autoThreads = Math.min(4, os.availableParallelism(),
      Number.isInteger(threadLimit) && threadLimit > 0 ? threadLimit : 4);
    const sessionOptions: OrtTypes.InferenceSession.SessionOptions = {
      executionProviders: ['cpu'],
      intraOpNumThreads: safeOpts.threads ?? autoThreads,
      interOpNumThreads: 1,
      graphOptimizationLevel: 'all',
      // Prevent unbounded CPU BFCArena growth across variable-N dense web pages (fixes ~800 MB unshrunk RSS retention).
      enableCpuMemArena: false,
      enableMemPattern: false,
      // Stop busy-waiting between browser actions. Workers still cooperate during a run.
      extra: { session: { force_spinning_stop: '1' } },
      ...((safeOpts.onnxSessionOptions ?? {}) as OrtTypes.InferenceSession.SessionOptions),
    };
    const [tokenizer, session] = await Promise.all([
      Potion101JsTokenizer.prepare(resolvedPotionDir, sessionOptions.intraOpNumThreads ?? 1, selectedVocabFileName),
      ortMod.InferenceSession.create(resolvedModelPath, sessionOptions),
    ]);
    const engine = new Cyclade1OnnxEngine(ortMod, session, resolvedModelPath, resolvedPotionDir, sessionOptions.intraOpNumThreads, tokenizer, selectedVocabFileName, verifiedIconPrototypes);
    if (canonicalModel) engine.observationReuse = new ObservationReuse();
    if (!engine.potionLoaded) {
      const strict = safeOpts.strictVocab === true || process.env.CYCLADE_STRICT_VOCAB === '1';
      const detail = `Cyclade-1 Potion-101 vocabulary missing or invalid (packDir=${resolvedPotionDir ?? 'unresolved'}). Run \`npx @cyclade/mcp pull\` to install potion101_32k.`;
      if (strict) {
        await engine.dispose();
        throw new Error(detail);
      }
      console.warn(`[cyclade] WARNING: ${detail} Running in degraded FNV-1a hash fallback mode.`);
    }
    return engine;
  }

  // Direct infer(input) always runs the model. Passing null primes a static
  // observation, passing its result permits reuse on the next observation.
  async infer(inp: Cyclade1InferInput, previous?: Cyclade1Perception | null): Promise<Cyclade1Perception> {
    const t0 = performance.now();
    if (inp.numNodes <= 0) {
      const scene12Probs = new Float32Array(12);
      scene12Probs[5] = 1; // HOME_PORTAL par défaut sur page vide (`about:blank`)
      return {
        numNodes: 0,
        numEdges: 0,
        hTemporal: new Float32Array(0),
        role40Probs: new Float32Array(0),
        scene12Probs,
        state12Probs: new Float32Array(0),
        delta8Probs: new Float32Array(0),
        edge10Probs: new Float32Array(0),
        edgeSrc: new Int32Array(0),
        edgeDst: new Int32Array(0),
        readingScore: new Float32Array(0),
        parent2dPred: new Int32Array(0),
        region8Probs: new Float32Array(0),
        anchor128: new Float32Array(0),
        causal8Probs: new Float32Array(0),
        iconAlign256: new Float32Array(0),
        webTokens: new Float32Array(16 * D_MODEL),
        inferMs: performance.now() - t0,
        temporalMode: false,
      };
    }
    const n = inp.numNodes;
    const eRaw = inp.edgeSrc.length;
    const e = Math.max(1, eRaw);
    const edgeSrc = eRaw > 0 ? Int32Array.from(inp.edgeSrc) : new Int32Array([0]);
    const edgeDst = eRaw > 0 ? Int32Array.from(inp.edgeDst) : new Int32Array([0]);
    const edgeFeat = eRaw > 0 ? inp.edgeFeatures32 : new Float32Array(EDGE_DIM);

    const { tokIds, slotIds } = this.tokenizer.encodeNodes(inp.nodes);
    const { nbrIdx, nbrMask, nbrEdgeFeat } = buildDenseNeighbors(n, edgeSrc, edgeDst, edgeFeat);

    const m = Math.max(1, inp.numCrops ?? 0);
    const crops = inp.cropPixels && inp.numCrops ? inp.cropPixels : new Float32Array(m * 3 * 32 * 32);
    const nodeCropSlot = new BigInt64Array(n);
    if (inp.nodeToCropSlot) {
      for (let i = 0; i < Math.min(n, inp.nodeToCropSlot.length); i++) {
        nodeCropSlot[i] = BigInt(inp.nodeToCropSlot[i]);
      }
    }

    const edgeSrc64 = new BigInt64Array(e);
    const edgeDst64 = new BigInt64Array(e);
    for (let i = 0; i < e; i++) {
      edgeSrc64[i] = BigInt(edgeSrc[i]);
      edgeDst64[i] = BigInt(edgeDst[i]);
    }
    const nodeMask = new Uint8Array(n).fill(1);

    const hasPrev = Boolean(inp.prevH && inp.prevNumNodes && inp.prevNumNodes > 0);
    const nPrev = hasPrev ? inp.prevNumNodes! : 1;
    const prevH = hasPrev ? inp.prevH! : new Float32Array(D_MODEL);
    const prevMask = new Uint8Array(nPrev).fill(hasPrev ? 1 : 0);

    const TensorCtor = this.ort.Tensor;
    const feeds: Record<string, OrtTypes.Tensor> = {
      node_feat: new TensorCtor('float32', inp.nodeFeatures192, [1, n, NODE_DIM]),
      text_token_ids: new TensorCtor('int64', tokIds, [1, n, TEXT_MAX_TOKENS]),
      text_slot_ids: new TensorCtor('int64', slotIds, [1, n, TEXT_MAX_TOKENS]),
      crop_pixels: new TensorCtor('float32', crops, [1, m, 3, 32, 32]),
      node_to_crop_slot: new TensorCtor('int64', nodeCropSlot, [1, n]),
      nbr_idx: new TensorCtor('int64', nbrIdx, [1, n, LOCAL_K]),
      nbr_mask: new TensorCtor('bool', nbrMask, [1, n, LOCAL_K]),
      nbr_edge_feat: new TensorCtor('float32', nbrEdgeFeat, [1, n, LOCAL_K, EDGE_DIM]),
      node_mask: new TensorCtor('bool', nodeMask, [1, n]),
      edge_src: new TensorCtor('int64', edgeSrc64, [1, e]),
      edge_dst: new TensorCtor('int64', edgeDst64, [1, e]),
      edge_feat: new TensorCtor('float32', edgeFeat, [1, e, EDGE_DIM]),
      prev_h: new TensorCtor('float32', prevH, [1, nPrev, D_MODEL]),
      prev_mask: new TensorCtor('bool', prevMask, [1, nPrev]),
      has_prev: new TensorCtor('float32', new Float32Array([hasPrev ? 1.0 : 0.0]), [1]),
      prev_action_kind: new TensorCtor(
        'int64',
        new BigInt64Array([BigInt(hasPrev ? (CYCLADE1_ACTION_KIND_TO_ID[inp.prevActionKind ?? 'click'] ?? 1) : 0)]),
        [1],
      ),
      prev_target_idx: new TensorCtor(
        'int64',
        new BigInt64Array([BigInt(hasPrev ? (inp.prevTargetIdx ?? -1) : -1)]),
        [1],
      ),
    };
    if (this.inputNames.has('url_path_tokens')) {
      feeds.url_path_tokens = new TensorCtor('int64', this.tokenizer.encodeUrlPath(inp.url ?? ''), [1, URL_MAX_TOKENS]);
    }

    let out: OrtTypes.InferenceSession.OnnxValueMapType | null = null;
    try {
      const reuse = !hasPrev && previous !== undefined ? this.observationReuse : undefined;
      const input = reuse ? fingerprintFeeds(feeds) : '';
      if (reuse && previous) {
        const restored = reuse.restore(input, previous);
        if (restored) {
          restored.inferMs = Math.round((performance.now() - t0) * 100) / 100;
          return restored;
        }
      }
      out = await this.session.run(feeds);
      const inferMs = Math.round((performance.now() - t0) * 100) / 100;

      const rLog = out.role40_logits.data as Float32Array;
      const sLog = out.scene12_logits.data as Float32Array;
      const stLog = out.state12_logits.data as Float32Array;
      const dLog = out.delta8_logits.data as Float32Array;
      const eLog = out.edge10_logits.data as Float32Array;
      const cLog = out.causal8_logits.data as Float32Array;
      const regLog = out.region8_logits.data as Float32Array;
      const p2dLog = out.parent2d_logits.data as Float32Array;

      const role40Probs = new Float32Array(n * 40);
      const delta8Probs = new Float32Array(n * 8);
      const causal8Probs = new Float32Array(n * 8);
      const region8Probs = new Float32Array(n * 8);
      const state12Probs = new Float32Array(n * 12);
      const parent2dPred = new Int32Array(n);
      const colsP = n + 1;

      for (let i = 0; i < n; i++) {
        softmaxRow(rLog, i * 40, 40, role40Probs, i * 40);
        softmaxRow(dLog, i * 8, 8, delta8Probs, i * 8);
        softmaxRow(cLog, i * 8, 8, causal8Probs, i * 8);
        softmaxRow(regLog, i * 8, 8, region8Probs, i * 8);
        for (let k = 0; k < 12; k++) state12Probs[i * 12 + k] = sigmoid(stLog[i * 12 + k]);
        let bestP = 0;
        let bestV = -Infinity;
        const rowOff = i * colsP;
        for (let j = 0; j < colsP; j++) {
          if (p2dLog[rowOff + j] > bestV) {
            bestV = p2dLog[rowOff + j];
            bestP = j;
          }
        }
        parent2dPred[i] = bestP - 1;
      }

      const scene12Probs = new Float32Array(12);
      softmaxRow(sLog, 0, 12, scene12Probs, 0);

      const edge10Probs = new Float32Array(e * 10);
      for (let i = 0; i < e * 10; i++) edge10Probs[i] = sigmoid(eLog[i]);

      const result: Cyclade1Perception = {
        numNodes: n,
        numEdges: eRaw,
        hTemporal: new Float32Array(out.h_temporal.data as Float32Array),
        role40Probs,
        scene12Probs,
        state12Probs,
        delta8Probs,
        edge10Probs,
        edgeSrc,
        edgeDst,
        readingScore: new Float32Array(out.reading_score.data as Float32Array),
        parent2dPred,
        region8Probs,
        anchor128: new Float32Array(out.anchor128.data as Float32Array),
        causal8Probs,
        iconAlign256: new Float32Array(out.icon_align256.data as Float32Array),
        webTokens: new Float32Array(out.web_tokens.data as Float32Array),
        inferMs,
        temporalMode: hasPrev,
      };
      reuse?.remember(input, result);
      return result;
    } finally {
      for (const t of Object.values(feeds)) {
        try { (t as { dispose?: () => void }).dispose?.(); } catch { /* ignore */ }
      }
      if (out) {
        for (const t of Object.values(out)) {
          try { (t as { dispose?: () => void }).dispose?.(); } catch { /* ignore */ }
        }
      }
    }
  }
}

/**
 * CYCLADE-1 ONNX INT8 RUNTIME (`@cyclade/engine`).
 *
 * Cœur neural natif du Navigateur Cyclade — modèle de fondation web multimodal
 * 10 têtes `Cyclade-1` (~28.4M params, ~29.7 MiB ONNX INT8, 0 Scatter, ~10.9 ms CPU) :
 *   1. Tokenisation multilingue Potion-101 (101 langues) + `url_path_tokens` sans fuite de domaine ;
 *   2. Construction sans Scatter des voisinages denses `K=12` ;
 *   3. Inférence `onnxruntime-node` unifiée `t=0` (statique) ET `t−1 → t` (`CrossTimeMagno`) ;
 *   4. Sortie directe des 10 têtes natives (`role40`, `scene12`, `region8`, `parent2d`, `reading_score`,
 *      `state12`, `edge10`, `causal8`, `delta8`, `anchor128`, `icon_align256`, `web_tokens`).
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import type * as OrtTypes from 'onnxruntime-node';
import { sanitizePerceptualText, type ChampPhysique } from '../retina/physics';
import type { GrapheGestalt, TenseursGraphe } from '../retina/gestalt';
import type { LiveFovealCropBatch } from '../retina/foveal-crops';

let cachedOrt: typeof OrtTypes | null = null;
function loadOnnxRuntime(): typeof OrtTypes {
  if (cachedOrt) return cachedOrt;
  try {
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

export const CYCLADE1_ROLE40_NAMES = [
  'NOISE', 'PROSE_BLOCK', 'HEADING_MAIN', 'HEADING_SECTION', 'TABLE_HEADER', 'TABLE_CELL',
  'FIELD_LABEL', 'METRIC_VALUE', 'PRICE_VALUE', 'RATING_BADGE', 'RESULT_COUNTER',
  'NAV_LINK', 'INLINE_LINK', 'BREADCRUMB', 'CARD_LINK', 'TAB', 'PAGINATION',
  'PRIMARY_CTA', 'COMMIT_CTA', 'ACTION_BUTTON', 'ICON_BUTTON', 'DISCLOSURE_TOGGLE', 'OBSTACLE_EXIT',
  'SEARCH_INPUT', 'TEXT_INPUT', 'PASSWORD_INPUT', 'NUMERIC_CURRENCY_INPUT', 'DATE_TIME_INPUT',
  'SELECT_DROPDOWN', 'COMBOBOX_ASYNC', 'CHECKBOX_SWITCH', 'RADIO_OPTION', 'RANGE_SLIDER',
  'STEPPER_CONTROL', 'FILE_UPLOAD', 'FILTER_GROUP', 'FILTER_OPTION', 'ALERT_ERROR',
  'MEDIA_HERO_PHOTO', 'MEDIA_AVATAR_LOGO',
] as const;

export const CYCLADE1_SCENE12_NAMES = [
  'SEARCH_RESULTS', 'PRODUCT_DETAIL', 'FORM_WIZARD', 'ARTICLE_DOC',
  'DASHBOARD_TABLE', 'HOME_PORTAL', 'LOGIN_WALL', 'MEDIA_GALLERY',
  'CHECKOUT_PAYMENT', 'SETTINGS_ACCOUNT', 'CALENDAR_BOOKING', 'INBOX_FEED',
] as const;

export const CYCLADE1_STATE12_NAMES = [
  'filled', 'dirty', 'valid', 'invalid', 'disabled_dom', 'disabled_visual',
  'selected', 'checked', 'expanded', 'focused', 'required', 'loading',
] as const;

export const CYCLADE1_DELTA8_NAMES = [
  'UNCHANGED', 'FIELD_FILLED', 'VALUE_REFORMATTED', 'STATE_UNLOCKED',
  'STATE_LOCKED', 'ERROR_APPEARED', 'ERROR_CLEARED', 'NODE_REVEALED',
] as const;

export const CYCLADE1_EDGE10_NAMES = [
  'HEADS_GROUP', 'LABELS_CONTROL', 'ERROR_OF_CONTROL', 'SAME_ENTITY', 'MEDIA_OF_CARD',
  'TEXT_OF_SECTION', 'VALUE_OF_LABEL', 'ENABLES_CONTROL', 'REVEALS_CONTROL', 'CONTROLS_TARGET',
] as const;

export const CYCLADE1_CAUSAL8_NAMES = [
  'NO_EFFECT', 'NAVIGATE', 'MUTATE_IN_PAGE', 'OPEN_OVERLAY',
  'DISMISS_OVERLAY', 'COMMIT_ACTION', 'UNLOCKS_CONTROLS', 'REVEALS_FIELDS',
] as const;

export const CYCLADE1_REGION8_NAMES = [
  'OVERLAY', 'POPOVER', 'TOP_BAR', 'LEFT_RAIL', 'MAIN_STAGE', 'RIGHT_RAIL', 'BOTTOM_BAR', 'PANEL',
] as const;

export type Cyclade1Role40 = (typeof CYCLADE1_ROLE40_NAMES)[number];
export type Cyclade1Scene12 = (typeof CYCLADE1_SCENE12_NAMES)[number];
export type Cyclade1State12 = (typeof CYCLADE1_STATE12_NAMES)[number];
export type Cyclade1Delta8 = (typeof CYCLADE1_DELTA8_NAMES)[number];
export type Cyclade1Region8 = (typeof CYCLADE1_REGION8_NAMES)[number];
export type Cyclade1Edge10 = (typeof CYCLADE1_EDGE10_NAMES)[number];
export type Cyclade1Causal8 = (typeof CYCLADE1_CAUSAL8_NAMES)[number];

export const CYCLADE1_ACTION_KIND_TO_ID: Record<string, number> = {
  none: 0,
  click: 1,
  fill: 2,
  toggle: 3,
  select: 4,
  blur: 5,
};

const NODE_DIM = 192;
const EDGE_DIM = 32;
const LOCAL_K = 12;
const TEXT_MAX_TOKENS = 16;
const URL_MAX_TOKENS = 8;
const D_MODEL = 384;

const TOKEN_SPLIT_RE = /[^\s/|_:\-.,;!?()[\]{}"']+|[€$£¥%@#+\-×÷=<>→←↑↓✓✕★☆]/g;
const URL_SLUG_SPLIT_RE = /[^a-zA-Z0-9\u00C0-\u024F\u3040-\u30FF\u4E00-\u9FFF]+/;
const URL_NOISE_SEG_RE = /^(?:\d+|[0-9a-f]{6,}|html?|php|aspx?|jsp|cgi|www|en|fr|de|es|ja|jp|us|uk|com|org|net|index)$/i;

function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  const buf = Buffer.from(s, 'utf8');
  for (let i = 0; i < buf.length; i++) {
    h ^= buf[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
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

export interface Cyclade1NodeTextInput {
  text?: string;
  placeholder?: string;
  ariaLabel?: string;
  liveValue?: string;
  domName?: string;
}

export interface Cyclade1InferInput {
  numNodes: number;
  nodeFeatures192: Float32Array;
  edgeSrc: Int32Array | number[];
  edgeDst: Int32Array | number[];
  edgeFeatures32: Float32Array;
  nodes: Cyclade1NodeTextInput[];
  url?: string;
  /** Optional pre-extracted [M, 3, 32, 32] float32 in [0..1] + nodeToCropSlot [N]. */
  cropPixels?: Float32Array;
  numCrops?: number;
  nodeToCropSlot?: Int32Array | Uint8Array;
  /** Optional previous frame h_temporal [N_prev * 384] for CrossTimeMagno `t-1 -> t`! */
  prevH?: Float32Array;
  prevNumNodes?: number;
  prevActionKind?: keyof typeof CYCLADE1_ACTION_KIND_TO_ID;
  prevTargetIdx?: number;
}

export interface Cyclade1Perception {
  numNodes: number;
  numEdges: number;
  hTemporal: Float32Array;       // [N * 384]
  role40Probs: Float32Array;     // [N * 40]
  scene12Probs: Float32Array;    // [12]
  state12Probs: Float32Array;    // [N * 12]
  delta8Probs: Float32Array;     // [N * 8]
  edge10Probs: Float32Array;     // [E * 10]
  edgeSrc: Int32Array;
  edgeDst: Int32Array;
  readingScore: Float32Array;    // [N]
  parent2dPred: Int32Array;      // [N] in -1..N-1
  region8Probs: Float32Array;    // [N * 8]
  anchor128: Float32Array;       // [N * 128] L2-normalized
  causal8Probs: Float32Array;    // [N * 8]
  iconAlign256: Float32Array;    // [N * 256] L2-normalized
  webTokens: Float32Array;       // [16 * 384]
  inferMs: number;
  temporalMode: boolean;
}

function fp16ToFp32(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

const UNIVERSAL_ICON_CONCEPTS: ReadonlyArray<readonly [string, string]> = [
  ['search', 'search find magnifying glass rechercher suchen'],
  ['menu', 'menu navigation hamburger drawer sidebar'],
  ['close', 'close dismiss cancel exit fermer schließen'],
  ['cart', 'shopping cart basket bag panier warenkorb'],
  ['user', 'user account profile avatar compte konto'],
  ['settings', 'settings gear preferences options paramètres einstellungen'],
  ['filter', 'filter funnel refine facets filtrer filtern'],
  ['share', 'share forward send social partager teilen'],
  ['download', 'download save export file télécharger herunterladen'],
  ['upload', 'upload attach file import téléverser hochladen'],
  ['delete', 'delete remove trash bin supprimer löschen'],
  ['edit', 'edit pencil modify write modifier bearbeiten'],
  ['add', 'add plus create new ajouter hinzufügen'],
  ['back', 'back previous return arrow retour zurück'],
  ['next', 'next forward continue arrow suivant weiter'],
  ['calendar', 'calendar date schedule event calendrier kalender'],
  ['notification', 'notification bell alert message'],
  ['bookmark', 'bookmark save favorite star favori'],
  ['favorite', 'favorite heart like love aimer'],
  ['home', 'home house start accueil startseite'],
  ['mail', 'mail email inbox envelope courrier'],
  ['help', 'help question support info aide hilfe'],
  ['play', 'play video audio start media lecture'],
  ['sort', 'sort order arrows rank trier sortieren'],
  ['lock', 'lock security privacy password verrouiller'],
  ['refresh', 'refresh reload sync update actualiser'],
  ['copy', 'copy clipboard duplicate copier kopieren'],
  ['print', 'print printer document imprimer drucken'],
  ['language', 'language globe translate locale langue sprache'],
  ['theme', 'dark mode light theme sun moon sombre'],
  ['chat', 'chat message comment support discussion'],
  ['expand', 'expand chevron dropdown accordion déplier'],
  ['more', 'more options dots ellipsis plus mehr'],
  ['login', 'sign in log in connexion anmelden'],
  ['logout', 'sign out log out déconnexion abmelden'],
  ['info', 'information details about tooltip'],
];

const ASCII_PUNCT_RE = /([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;
const STRIP_CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x8f\x9f]/g;
const REPLACE_SPACE_RE = /[\u200b-\u200f\ufeff\u2581\ufffd]/g;

/** Normaliseur SentencePiece `nmt_nfkc` + espacement ponctuation ASCII aligné bit-pour-bit avec Python `potion101_32k`. */
function normalizeForPotion101(raw: string): string {
  let s = String(raw || '').slice(0, 2048).trim().toLowerCase();
  if (!s) return '';
  // Préserver U+FF5E (`～`) à travers NFKC exactement comme la charsmap `nmt_nfkc` de SentencePiece
  s = s.includes('\uff5e')
    ? s.split('\uff5e').map((part) => part.normalize('NFKC')).join('\uff5e')
    : s.normalize('NFKC');
  s = s.replace(STRIP_CTRL_RE, '');
  s = s.replace(REPLACE_SPACE_RE, ' ');
  s = s.replace(ASCII_PUNCT_RE, ' $1 ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

const MAX_WORD_CACHE = 16_384;
const MAX_STR_CACHE = 4_096;
const MAX_PREFIX_CACHE = 1_024;
const SLOT_BIGINT: readonly bigint[] = [0n, 1n, 2n, 3n, 4n];

function lruGet<K, V>(map: Map<K, V>, key: K, maxSize: number): V | undefined {
  const v = map.get(key);
  if (v !== undefined && map.size > (maxSize * 3) >> 2) {
    map.delete(key);
    map.set(key, v);
  }
  return v;
}

function lruSet<K, V>(map: Map<K, V>, key: K, val: V, maxSize: number): void {
  if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

/**
 * SentencePiece Unigram Viterbi Tokenizer + Zero-Dependency FP16 Safetensors 256-D Encoder for Potion-101.
 *
 * Charge `potion101_vocab.json` (format compact `potion101-unigram-v1`, 100.0 % parité Python↔Node.js)
 * ou en repli legacy `tokenizer.json` + `potion101_32k_remap.json`.
 */
export class Potion101JsTokenizer {
  /** `piece -> packed 30-bit SMI` : `compactId = packed & 0x7FFF`, `scoreQ = -(packed >>> 15)`. */
  private readonly pieceTable = new Map<string, number>();
  /** Longueur maximale (en codepoints) des pièces commençant par un codepoint donné (élagage Viterbi exact). */
  private readonly firstCpMaxLen = new Map<number, number>();
  private readonly maxPieceCpLen: number = 32;
  /** `true` lorsqu'aucune pièce du vocabulaire ne contient `▁` interne et que `▁` est connu (factorisation exacte par mot). */
  private readonly canSplitByMetaspace: boolean = false;
  private readonly unkId: number = 1;
  private readonly unkScoreQ: number = -30365;
  private readonly _vocabSize: number = 32768;
  private readonly _loadedPack: boolean = false;
  private readonly safetensorsPath: string | null = null;
  private embF16: Uint16Array | null = null;
  private embLoadAttempted = false;
  private embDim: number = 256;
  /** Caches LRU bornés (100 % bit-exact) : évite de re-exécuter Viterbi sur les mots/libellés répétés. */
  private readonly wordCache = new Map<string, readonly number[]>();
  private readonly strCache = new Map<string, readonly number[]>();
  private readonly prefixCache = new Map<string, readonly number[]>();
  /** Tampons de travail réutilisés pour Viterbi (zéro allocation par mot). */
  private scratchCap = 256;
  private scratchCpOff = new Int32Array(257);
  private scratchBest = new Float64Array(257);
  private scratchPrev = new Int32Array(257);
  private scratchChosen = new Int32Array(257);
  private scratchFb = new Uint8Array(257);

  constructor(potionPackDir?: string) {
    if (!potionPackDir) return;
    const compactFile = path.join(potionPackDir, 'potion101_vocab.json');
    const tokFile = path.join(potionPackDir, 'tokenizer.json');
    const remapFile = path.join(potionPackDir, 'potion101_32k_remap.json');
    let maxCpLen = 1;
    let hasInternalMetaspace = false;

    const recordPiece = (piece: string, packed: number) => {
      this.pieceTable.set(piece, packed);
      if (!hasInternalMetaspace && piece.length > 1 && piece.indexOf('\u2581', 1) !== -1) {
        hasInternalMetaspace = true;
      }
      const cp0 = piece.codePointAt(0);
      if (cp0 !== undefined) {
        // UTF-16 length is always >= codepoint length (exact for BMP), avoiding 489k per-piece scans at load
        const upperCpLen = piece.length;
        if (upperCpLen > maxCpLen) maxCpLen = upperCpLen;
        const prev = this.firstCpMaxLen.get(cp0) ?? 0;
        if (upperCpLen > prev) this.firstCpMaxLen.set(cp0, upperCpLen);
      }
    };

    try {
      if (fs.existsSync(compactFile)) {
        const raw = JSON.parse(fs.readFileSync(compactFile, 'utf8')) as {
          vocab_size?: number;
          unk_id?: number;
          unk_score_q?: number;
          packed_tsv?: string;
        };
        this._vocabSize = raw.vocab_size ?? 32768;
        this.unkId = raw.unk_id ?? 1;
        this.unkScoreQ = raw.unk_score_q ?? -30365;
        const tsv = raw.packed_tsv ?? '';
        let pos = 0;
        const len = tsv.length;
        while (pos < len) {
          let nl = tsv.indexOf('\n', pos);
          if (nl < 0) nl = len;
          const tab = tsv.indexOf('\t', pos);
          if (tab > pos && tab < nl) {
            const piece = tsv.slice(pos, tab);
            const packed = Number.parseInt(tsv.slice(tab + 1, nl), 10);
            if (piece && Number.isFinite(packed)) {
              recordPiece(piece, packed);
            }
          }
          pos = nl + 1;
        }
        this.maxPieceCpLen = maxCpLen;
        this._loadedPack = this.pieceTable.size > 1000;
        this.canSplitByMetaspace = this._loadedPack && !hasInternalMetaspace && this.pieceTable.has('\u2581');
      } else if (fs.existsSync(tokFile) && fs.existsSync(remapFile)) {
        const remapJson = JSON.parse(fs.readFileSync(remapFile, 'utf8')) as {
          vocab_size?: number;
          orig_to_compact?: Record<string, number>;
        };
        const tokJson = JSON.parse(fs.readFileSync(tokFile, 'utf8')) as {
          model?: { vocab?: Array<[string, number]> };
        };
        this._vocabSize = remapJson.vocab_size ?? 32768;
        const o2c = remapJson.orig_to_compact ?? {};
        const vocab = tokJson.model?.vocab;
        if (Array.isArray(vocab)) {
          let minScore = 0;
          for (let origId = 0; origId < vocab.length; origId++) {
            const entry = vocab[origId];
            if (!Array.isArray(entry)) continue;
            const sf = Number(entry[1]);
            if (sf < minScore) minScore = sf;
            if (origId < 2) continue;
            const piece = String(entry[0] ?? '');
            if (!piece) continue;
            const scQ = Math.round(sf * 1000);
            const cid = o2c[String(origId)] ?? 1;
            const packed = ((-scQ) << 15) | (cid & 0x7fff);
            const existing = this.pieceTable.get(piece);
            if (existing === undefined || scQ > -(existing >>> 15)) {
              recordPiece(piece, packed);
            }
          }
          this.unkScoreQ = Math.round((minScore - 10) * 1000);
          this.maxPieceCpLen = maxCpLen;
          this._loadedPack = this.pieceTable.size > 1000;
          this.canSplitByMetaspace = this._loadedPack && !hasInternalMetaspace && this.pieceTable.has('\u2581');
        }
      }

      const stFile = path.join(potionPackDir, 'potion101_32k.safetensors');
      if (this._loadedPack && fs.existsSync(stFile)) {
        this.safetensorsPath = stFile;
      }
    } catch {
      this._loadedPack = false;
    }
  }

  get isLoaded(): boolean {
    return this._loadedPack;
  }

  get vocabSize(): number {
    return this._vocabSize;
  }

  /** Charge paresseusement la matrice FP16 [32768, 256] au premier besoin (évite ~180 ms au cold start). */
  private ensureEmbeddingsLoaded(): void {
    if (this.embLoadAttempted || !this._loadedPack || !this.safetensorsPath) return;
    this.embLoadAttempted = true;
    try {
      const raw = fs.readFileSync(this.safetensorsPath);
      if (raw.length > 16) {
        const hLen = Number(raw.readBigUInt64LE(0));
        const header = JSON.parse(raw.subarray(8, 8 + hLen).toString('utf8')) as {
          weight?: { dtype?: string; shape?: number[]; data_offsets?: [number, number] };
        };
        const w = header.weight;
        if (w && w.dtype === 'F16' && Array.isArray(w.shape) && w.shape.length === 2 && Array.isArray(w.data_offsets)) {
          const start = 8 + hLen + w.data_offsets[0];
          const byteLen = w.data_offsets[1] - w.data_offsets[0];
          if (start + byteLen <= raw.length) {
            const copy = new Uint8Array(byteLen);
            copy.set(raw.subarray(start, start + byteLen));
            this.embF16 = new Uint16Array(copy.buffer);
            this.embDim = w.shape[1] || 256;
          }
        }
      }
    } catch { /* fallback graceful */ }
  }

  /** Encodes a query (101 languages) into an L2-normalized 256-D Potion-101 / `iconAlign256` vector.
   * Skips unmapped `cid === 1` UNK-shadowing pieces during Viterbi so active subwords (e.g. JA "削除", ES "Eliminar") resolve cleanly. */
  encodeText256(query: string): Float32Array | null {
    this.ensureEmbeddingsLoaded();
    if (!this.embF16 || !this._loadedPack) return null;
    const ns = normalizeForPotion101(query);
    if (!ns) return null;
    const text = '\u2581' + ns.replace(/ /g, '\u2581');
    const toks = this.pieceTable.size > 0
      ? this.tokenizeChunkViterbi(text, true)
      : this.tokenizeStr(query);
    if (toks.length === 0) return null;
    const dim = this.embDim;
    const out = new Float32Array(dim);
    let count = 0;
    for (const id of toks) {
      if (id <= 1 || id >= this._vocabSize) continue;
      const off = id * dim;
      if (off + dim > this.embF16.length) continue;
      for (let d = 0; d < dim; d++) out[d] += fp16ToFp32(this.embF16[off + d]);
      count++;
    }
    if (count === 0) return null;
    let norm2 = 0;
    for (let d = 0; d < dim; d++) {
      out[d] /= count;
      norm2 += out[d] * out[d];
    }
    const inv = 1 / (Math.sqrt(norm2) + 1e-8);
    for (let d = 0; d < dim; d++) out[d] *= inv;
    return out;
  }

  /** Releases in-memory vocabulary maps, caches, and FP16 embeddings. */
  dispose(): void {
    this.pieceTable.clear();
    this.firstCpMaxLen.clear();
    this.wordCache.clear();
    this.strCache.clear();
    this.prefixCache.clear();
    this.embF16 = null;
  }

  private ensureScratch(minLen: number): void {
    if (minLen <= this.scratchCap) return;
    let cap = this.scratchCap;
    while (cap < minLen) cap *= 2;
    this.scratchCap = cap;
    this.scratchCpOff = new Int32Array(cap + 1);
    this.scratchBest = new Float64Array(cap + 1);
    this.scratchPrev = new Int32Array(cap + 1);
    this.scratchChosen = new Int32Array(cap + 1);
    this.scratchFb = new Uint8Array(cap + 1);
  }

  /** Runs exact Unigram Viterbi over a contiguous segment (`▁word` or full normalized string). */
  private tokenizeChunkViterbi(text: string, skipUnkPieces = false): number[] {
    this.ensureScratch(text.length);
    const cpOffsets = this.scratchCpOff;
    let m = 0;
    cpOffsets[0] = 0;
    for (let off = 0; off < text.length; ) {
      const cp = text.codePointAt(off)!;
      off += cp > 0xffff ? 2 : 1;
      m += 1;
      cpOffsets[m] = off;
    }
    const bestScore = this.scratchBest;
    const prevIdx = this.scratchPrev;
    const chosenId = this.scratchChosen;
    const isFallback = this.scratchFb;
    bestScore[0] = 0;
    prevIdx[0] = -1;
    for (let i = 1; i <= m; i++) {
      bestScore[i] = -Infinity;
      prevIdx[i] = -1;
    }

    for (let i = 0; i < m; i++) {
      const base = bestScore[i];
      if (!Number.isFinite(base)) continue;
      const startOff = cpOffsets[i];
      const cp0 = text.codePointAt(startOff)!;
      const capLen = this.firstCpMaxLen.get(cp0) ?? 0;
      const maxJ = Math.min(m, i + Math.min(this.maxPieceCpLen, capLen));
      let matchedSingle = false;
      for (let j = i + 1; j <= maxJ; j++) {
        const packed = this.pieceTable.get(text.slice(startOff, cpOffsets[j]));
        if (packed !== undefined) {
          const cid = packed & 0x7fff;
          if (skipUnkPieces && cid === this.unkId) continue;
          if (j === i + 1) matchedSingle = true;
          const scQ = -(packed >>> 15);
          const cand = base + scQ;
          if (cand > bestScore[j]) {
            bestScore[j] = cand;
            prevIdx[j] = i;
            chosenId[j] = cid;
            isFallback[j] = 0;
          }
        }
      }
      if (!matchedSingle) {
        const cand = base + this.unkScoreQ;
        if (cand > bestScore[i + 1]) {
          bestScore[i + 1] = cand;
          prevIdx[i + 1] = i;
          chosenId[i + 1] = this.unkId;
          isFallback[i + 1] = 1;
        }
      }
    }

    // Backtrack + fusion des étapes UNK de repli consécutives uniquement (parité exacte SentencePiece `fuse_unk`)
    const revIds: number[] = [];
    const revFb: number[] = [];
    for (let cur = m; cur > 0; ) {
      const p = prevIdx[cur];
      if (p < 0) break;
      revIds.push(chosenId[cur]);
      revFb.push(isFallback[cur]);
      cur = p;
    }
    const out: number[] = [];
    let prevWasFb = false;
    for (let k = revIds.length - 1; k >= 0; k--) {
      const fb = revFb[k] === 1;
      if (fb && prevWasFb) continue;
      const cid = revIds[k];
      if (cid > 0) out.push(cid);
      prevWasFb = fb;
    }
    return out;
  }

  /** Version interne (sans copie de retour) avec arrêt anticipé exact sur frontières `▁` et caches LRU mot+chaîne. */
  private tokenizeStrCached(raw: string, maxTokens?: number): readonly number[] {
    if (!raw) return [];
    if (this._loadedPack) {
      const hasBudget = maxTokens !== undefined && maxTokens > 0;
      const shortEnough = raw.length <= 160;
      const fullHit = shortEnough ? lruGet(this.strCache, raw, MAX_STR_CACHE) : undefined;
      if (fullHit !== undefined) {
        return hasBudget && fullHit.length > maxTokens! ? fullHit.slice(0, maxTokens!) : fullHit;
      }
      const prefKey = hasBudget && !shortEnough ? `${maxTokens}\0${raw}` : '';
      if (prefKey) {
        const prefHit = lruGet(this.prefixCache, prefKey, MAX_PREFIX_CACHE);
        if (prefHit !== undefined) return prefHit;
      }

      const ns = normalizeForPotion101(raw);
      if (!ns) {
        if (shortEnough) lruSet(this.strCache, raw, [], MAX_STR_CACHE);
        else if (prefKey) lruSet(this.prefixCache, prefKey, [], MAX_PREFIX_CACHE);
        return [];
      }

      if (this.canSplitByMetaspace) {
        // Factorisation mathématiquement exacte sur frontières `▁` : aucune pièce ne contient `▁` interne
        // et `▁` est présent dans `pieceTable` (donc jamais un pas UNK de repli).
        const out: number[] = [];
        const limit = hasBudget && !shortEnough ? maxTokens! : Infinity;
        let pos = 0;
        const len = ns.length;
        while (pos < len) {
          let sp = ns.indexOf(' ', pos);
          if (sp < 0) sp = len;
          if (sp > pos) {
            const word = '\u2581' + ns.slice(pos, sp);
            let wToks = lruGet(this.wordCache, word, MAX_WORD_CACHE);
            if (wToks === undefined) {
              wToks = this.tokenizeChunkViterbi(word);
              lruSet(this.wordCache, word, wToks, MAX_WORD_CACHE);
            }
            for (let k = 0; k < wToks.length; k++) {
              out.push(wToks[k]);
              if (out.length >= limit) break;
            }
            if (out.length >= limit) break;
          }
          pos = sp + 1;
        }
        if (shortEnough) {
          lruSet(this.strCache, raw, out, MAX_STR_CACHE);
          return hasBudget && out.length > maxTokens! ? out.slice(0, maxTokens!) : out;
        }
        if (prefKey) {
          lruSet(this.prefixCache, prefKey, out, MAX_PREFIX_CACHE);
        }
        return out;
      }

      const text = '\u2581' + ns.replace(/ /g, '\u2581');
      const out = this.tokenizeChunkViterbi(text);
      if (shortEnough) lruSet(this.strCache, raw, out, MAX_STR_CACHE);
      return hasBudget && out.length > maxTokens! ? out.slice(0, maxTokens!) : out;
    }

    const s = String(raw || '').slice(0, 240).trim().toLowerCase();
    if (!s) return [];
    const out: number[] = [];
    const matches = s.match(TOKEN_SPLIT_RE) ?? [];
    for (const tok of matches) {
      if (tok.length <= 6) {
        out.push(2 + (fnv1a32(tok) % (this._vocabSize - 2)));
      } else {
        out.push(2 + (fnv1a32(tok.slice(0, 5)) % (this._vocabSize - 2)));
        out.push(2 + (fnv1a32(tok.slice(-5)) % (this._vocabSize - 2)));
      }
      if (maxTokens !== undefined && maxTokens > 0 && out.length >= maxTokens) break;
    }
    return maxTokens !== undefined && maxTokens > 0 && out.length > maxTokens ? out.slice(0, maxTokens) : out;
  }

  tokenizeStr(raw: string): number[] {
    return this.tokenizeStrCached(raw).slice();
  }

  encodeNodes(nodes: Cyclade1NodeTextInput[]): { tokIds: BigInt64Array; slotIds: BigInt64Array } {
    const n = nodes.length;
    const tokIds = new BigInt64Array(n * TEXT_MAX_TOKENS);
    const slotIds = new BigInt64Array(n * TEXT_MAX_TOKENS);
    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      if (!nd) continue;
      const base = i * TEXT_MAX_TOKENS;
      let cursor = 0;

      const appendField = (val: string | undefined, slot: number, budget: number) => {
        if (cursor >= TEXT_MAX_TOKENS || !val) return;
        const maxNeed = Math.min(budget, TEXT_MAX_TOKENS - cursor);
        const toks = this.tokenizeStrCached(val, maxNeed);
        const take = Math.min(toks.length, maxNeed);
        const slotBi = SLOT_BIGINT[slot];
        for (let j = 0; j < take; j++) {
          tokIds[base + cursor] = BigInt(toks[j]);
          slotIds[base + cursor] = slotBi;
          cursor += 1;
        }
      };

      appendField(nd.text, 1, 10);
      appendField(nd.placeholder, 2, 4);
      appendField(nd.ariaLabel, 3, 4);
      appendField(nd.liveValue || nd.domName, 4, 3);
    }
    return { tokIds, slotIds };
  }

  encodeUrlPath(url: string): BigInt64Array {
    const ids = new BigInt64Array(URL_MAX_TOKENS);
    if (!url) return ids;
    try {
      const parsed = new URL(url);
      const parts: string[] = [];
      for (const rawSeg of (parsed.pathname || '').split(URL_SLUG_SPLIT_RE)) {
        const seg = rawSeg.trim().toLowerCase();
        if (seg.length < 2 || seg.length > 28 || URL_NOISE_SEG_RE.test(seg)) continue;
        parts.push(seg);
      }
      parsed.searchParams.forEach((_v, k) => {
        const kl = k.trim().toLowerCase();
        if (kl.length >= 2 && kl.length <= 20 && !URL_NOISE_SEG_RE.test(kl) && !kl.startsWith('utm_')) {
          parts.push(kl);
        }
      });
      if (!parts.length) return ids;
      const toks = this.tokenizeStr(parts.slice(0, 10).join(' '));
      const take = Math.min(toks.length, URL_MAX_TOKENS);
      for (let j = 0; j < take; j++) ids[j] = BigInt(toks[j]);
    } catch {
      /* ignore invalid URL */
    }
    return ids;
  }
}

export function buildDenseNeighbors(
  n: number,
  edgeSrc: Int32Array,
  edgeDst: Int32Array,
  edgeFeat: Float32Array,
): { nbrIdx: BigInt64Array; nbrMask: Uint8Array; nbrEdgeFeat: Float32Array } {
  const nbrIdx = new BigInt64Array(n * LOCAL_K);
  const nbrMask = new Uint8Array(n * LOCAL_K);
  const nbrEdgeFeat = new Float32Array(n * LOCAL_K * EDGE_DIM);

  const incoming: Array<Array<[number, number, number]>> = Array.from({ length: n }, () => []);
  const eCount = edgeSrc.length;
  for (let ei = 0; ei < eCount; ei++) {
    const s = edgeSrc[ei];
    const d = edgeDst[ei];
    if (s < 0 || s >= n || d < 0 || d >= n || s === d) continue;
    const base = ei * EDGE_DIM;
    // Bit-for-bit parity with `ml/train/dataset.py:90-97`:
    // 4.0 * ef[26] (W3C label) + 4.0 * ef[27] (W3C error) + 1.5 * ef[13] (sameBox)
    // + 1.0 * ef[24] (sameForm) + 1.0 * ef[25] (sameModal) - ef[12] (Euclidean dist)
    const prio =
      4.0 * (edgeFeat[base + 26] || 0) +
      4.0 * (edgeFeat[base + 27] || 0) +
      1.5 * (edgeFeat[base + 13] || 0) +
      1.0 * (edgeFeat[base + 24] || 0) +
      1.0 * (edgeFeat[base + 25] || 0) -
      (edgeFeat[base + 12] || 0);
    incoming[d].push([prio, s, ei]);
  }

  const cap = LOCAL_K - 1;
  for (let i = 0; i < n; i++) {
    const off = i * LOCAL_K;
    nbrIdx[off] = BigInt(i);
    nbrMask[off] = 1;
    const inc = incoming[i];
    if (inc.length > cap) inc.sort((a, b) => b[0] - a[0]);
    const take = Math.min(inc.length, cap);
    for (let k = 0; k < take; k++) {
      const [, src, ei] = inc[k];
      nbrIdx[off + 1 + k] = BigInt(src);
      nbrMask[off + 1 + k] = 1;
      const dstFeOff = (off + 1 + k) * EDGE_DIM;
      const srcFeOff = ei * EDGE_DIM;
      for (let d = 0; d < EDGE_DIM; d++) {
        nbrEdgeFeat[dstFeOff + d] = edgeFeat[srcFeOff + d];
      }
    }
  }
  return { nbrIdx, nbrMask, nbrEdgeFeat };
}

/** Canonical SHA-256 digest of the official Cyclade-1 v1.0.0 INT8 ONNX model (`cyclade-1-int8.onnx`). */
export const CANONICAL_CYCLADE1_ONNX_SHA256 =
  '4ff6de12d5b53e71b10ce0bd815f3c3fe484b4f1f8100d16dbbd419bf74dbc5b';

/** Self-contained ONNX Runtime session options (keeps public `.d.ts` free of transitive `onnxruntime-node` / `Buffer` leaks). */
export interface CycladeOnnxSessionOptions {
  executionProviders?: ReadonlyArray<string | Record<string, unknown>>;
  intraOpNumThreads?: number;
  interOpNumThreads?: number;
  graphOptimizationLevel?: 'disabled' | 'basic' | 'extended' | 'all';
  enableCpuMemArena?: boolean;
  enableMemPattern?: boolean;
  [key: string]: unknown;
}

export class Cyclade1OnnxEngine {
  private readonly session: OrtTypes.InferenceSession;
  private readonly ort: typeof OrtTypes;
  private readonly inputNames: Set<string>;
  private readonly tokenizer: Potion101JsTokenizer;
  private readonly iconPrototypes: Array<{ concept: string; vec: Float32Array }> = [];
  private iconPrototypesLoaded = false;
  private disposed = false;
  readonly modelPath: string;
  readonly potionPackDir: string | null;
  readonly potionLoaded: boolean;
  readonly vocabLoaded: boolean;
  readonly potionVocabSize: number;

  private constructor(ortMod: typeof OrtTypes, session: OrtTypes.InferenceSession, modelPath: string, potionPackDir?: string) {
    if (!ortMod || !session || !modelPath) {
      throw new TypeError('Use `await Cyclade1OnnxEngine.load()` instead of calling `new Cyclade1OnnxEngine()` directly.');
    }
    this.ort = ortMod;
    this.session = session;
    this.modelPath = modelPath;
    this.inputNames = new Set(session.inputNames);
    this.potionPackDir = potionPackDir ?? null;
    this.tokenizer = new Potion101JsTokenizer(potionPackDir);
    this.potionLoaded = this.tokenizer.isLoaded;
    this.vocabLoaded = this.tokenizer.isLoaded;
    this.potionVocabSize = this.tokenizer.vocabSize;
    // Load small `icon_prototypes.json` (< 100 KB) immediately if present; lazy otherwise
    const protoFile = path.join(path.dirname(modelPath), 'icon_prototypes.json');
    if (fs.existsSync(protoFile)) {
      this.ensureIconPrototypes();
    }
  }

  /** Releases the underlying ONNX Runtime native InferenceSession and tokenizer tables cleanly (idempotent). */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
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
    if (fs.existsSync(protoFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(protoFile, 'utf8')) as {
          concepts?: Record<string, number[]>;
        };
        if (raw?.concepts) {
          for (const [concept, arr] of Object.entries(raw.concepts)) {
            if (Array.isArray(arr) && arr.length === 256) {
              this.iconPrototypes.push({ concept, vec: Float32Array.from(arr) });
            }
          }
          if (this.iconPrototypes.length > 0) return;
        }
      } catch { /* fallback to Potion-101 FP16 */ }
    }
    // 2. Repli natif paresseux : précalculer les 36 concepts universels depuis `potion101_32k.safetensors`
    for (const [concept, phrase] of UNIVERSAL_ICON_CONCEPTS) {
      const vec = this.tokenizer.encodeText256(phrase);
      if (vec) this.iconPrototypes.push({ concept, vec });
    }
  }

  /** Encode n'importe quelle requête texte (101 langues) dans l'espace 256-D `iconAlign256`. */
  encodeText256(query: string): Float32Array | null {
    return this.tokenizer.encodeText256(query);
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
      if (opts.occludedMask?.[i]) continue;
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
      const candidate = path.join(cycladeHome, 'models', 'cyclade-1-int8.onnx');
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }

  static resolveDefaultPotionPackDir(): string | null {
    const explicitEnv = process.env.CYCLADE_POTION_DIR;
    if (explicitEnv) {
      const valid =
        fs.existsSync(path.join(explicitEnv, 'potion101_vocab.json')) ||
        (fs.existsSync(path.join(explicitEnv, 'tokenizer.json')) &&
          fs.existsSync(path.join(explicitEnv, 'potion101_32k_remap.json')));
      if (!valid) {
        throw new Error(
          `Configured CYCLADE_POTION_DIR="${explicitEnv}" does not exist or is missing potion101_vocab.json.`,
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
      cycladeHome ? path.join(cycladeHome, 'models', 'potion101_32k') : '',
      ...(explicitCycladeHome
        ? []
        : [
            path.join(process.cwd(), 'ml', 'train', 'artifacts', 'potion101_32k'),
            path.resolve(__dirname, '../../../../ml/train/artifacts/potion101_32k'),
          ]),
    ].filter(Boolean);
    for (const dir of candidates) {
      if (
        fs.existsSync(path.join(dir, 'potion101_vocab.json')) ||
        (fs.existsSync(path.join(dir, 'tokenizer.json')) && fs.existsSync(path.join(dir, 'potion101_32k_remap.json')))
      ) {
        return dir;
      }
    }
    return null;
  }

  static async load(opts: {
    /** Path to `cyclade-1-int8.onnx` (auto-resolved via `CYCLADE1_ONNX_PATH` or `~/.cyclade/models/cyclade-1-int8.onnx` when omitted). */
    onnxPath?: string;
    potionPackDir?: string;
    threads?: number;
    /** When true (or `CYCLADE_STRICT_VOCAB=1`), throws if `potion101_vocab.json` failed to load instead of falling back to FNV-1a hashing. */
    strictVocab?: boolean;
    /** Verify SHA-256 fail-closed against `expectedSha256`, sibling `manifest.json`, and canonical Cyclade-1 digest (default: `true`). */
    verifyIntegrity?: boolean;
    /** Optional explicit SHA-256 hex digest for custom/fine-tuned ONNX models (overrides canonical pin). */
    expectedSha256?: string;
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
    let manifestVocabSha: string | null = null;
    const modelDir = path.dirname(resolvedModelPath);
    if (safeOpts.verifyIntegrity !== false) {
      const baseName = path.basename(resolvedModelPath);
      const actualSha = crypto.createHash('sha256').update(fs.readFileSync(resolvedModelPath)).digest('hex').toLowerCase();
      const explicitSha = (safeOpts.expectedSha256 || process.env.CYCLADE1_ONNX_SHA256 || '').trim().toLowerCase();
      if (explicitSha) {
        if (!/^[a-f0-9]{64}$/.test(explicitSha)) {
          throw new Error(`Cyclade-1 ONNX integrity check failed: invalid expectedSha256 "${explicitSha}" (must be 64 hex chars).`);
        }
        if (actualSha !== explicitSha) {
          throw new Error(
            `Cyclade-1 ONNX integrity mismatch for "${resolvedModelPath}" (expected sha256=${explicitSha}, actual=${actualSha}). Re-run \`npx @cyclade/mcp pull --verify\`.`,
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
              `Cyclade-1 ONNX integrity check failed: corrupt manifest.json at "${manifestPath}" (${err instanceof Error ? err.message : String(err)}). Re-run \`npx @cyclade/mcp pull --verify\`.`,
            );
          }
          const entry = Array.isArray(manifest?.files) ? manifest.files.find((f) => f?.path === baseName) : undefined;
          if (!entry?.sha256 || !/^[a-f0-9]{64}$/i.test(entry.sha256)) {
            throw new Error(
              `Cyclade-1 ONNX integrity check failed: manifest.json at "${manifestPath}" is missing a valid sha256 entry for "${baseName}". Re-run \`npx @cyclade/mcp pull --verify\`.`,
            );
          }
          manifestSha = entry.sha256.toLowerCase();
          if (actualSha !== manifestSha) {
            throw new Error(
              `Cyclade-1 ONNX integrity mismatch for "${resolvedModelPath}" (expected sha256=${manifestSha}, actual=${actualSha}). Re-run \`npx @cyclade/mcp pull --verify\`.`,
            );
          }
          const vocabEntry = Array.isArray(manifest?.files)
            ? manifest.files.find((f) => f?.path === 'potion101_32k/potion101_vocab.json')
            : undefined;
          if (vocabEntry?.sha256 && /^[a-f0-9]{64}$/i.test(vocabEntry.sha256)) {
            manifestVocabSha = vocabEntry.sha256.toLowerCase();
          }
        }
        if (baseName === 'cyclade-1-int8.onnx') {
          if (actualSha !== CANONICAL_CYCLADE1_ONNX_SHA256) {
            throw new Error(
              `Cyclade-1 ONNX integrity mismatch for "${resolvedModelPath}" (expected canonical sha256=${CANONICAL_CYCLADE1_ONNX_SHA256}, actual=${actualSha}). Re-run \`npx @cyclade/mcp pull --verify\` or pass expectedSha256 for custom models.`,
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
    if (safeOpts.verifyIntegrity !== false && manifestVocabSha && resolvedPotionDir) {
      const siblingVocabDir = path.resolve(modelDir, 'potion101_32k');
      const vocabFile = path.join(path.resolve(resolvedPotionDir), 'potion101_vocab.json');
      if (path.resolve(resolvedPotionDir) === siblingVocabDir && fs.existsSync(vocabFile)) {
        const actualVocabSha = crypto.createHash('sha256').update(fs.readFileSync(vocabFile)).digest('hex').toLowerCase();
        if (actualVocabSha !== manifestVocabSha) {
          throw new Error(
            `Cyclade-1 Potion-101 vocabulary integrity mismatch for "${vocabFile}" (expected sha256=${manifestVocabSha}, actual=${actualVocabSha}). Re-run \`npx @cyclade/mcp pull --verify\`.`,
          );
        }
      }
    }
    const ortMod = loadOnnxRuntime();
    const session = await ortMod.InferenceSession.create(resolvedModelPath, {
      executionProviders: ['cpu'],
      intraOpNumThreads: safeOpts.threads ?? 4,
      interOpNumThreads: 1,
      graphOptimizationLevel: 'all',
      // Prevent unbounded CPU BFCArena growth across variable-N dense web pages (fixes ~800 MB unshrunk RSS retention).
      enableCpuMemArena: false,
      enableMemPattern: false,
      ...((safeOpts.onnxSessionOptions ?? {}) as OrtTypes.InferenceSession.SessionOptions),
    });
    const engine = new Cyclade1OnnxEngine(ortMod, session, resolvedModelPath, resolvedPotionDir);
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

  async infer(inp: Cyclade1InferInput): Promise<Cyclade1Perception> {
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

      return {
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

// ── Lightweight Zero-Mutation Live DOM Probe (100% bit-aligned with live-physics.ts [160..191] & edge [24..31]) ──

export interface LiveDomElementProbeLite {
  idxKey: number;
  rect: [number, number, number, number];
  tag: string;
  inputType: string;
  domName: string;
  ariaLabel: string;
  liveValue: string;
  placeholder: string;
  formIdx: number;
  formAttr?: string;
  f32: number[];
  isSubmit: boolean;
  isInvalid: boolean;
  isDomDisabled: boolean;
  isVisuallyDisabled: boolean;
  isIconOnly: boolean;
  /** `true` si le texte du contrôle est optiquement invisible (`font-size < 6px`, `color`/`-webkit-text-fill-color` transparent, `opacity < 0.25`, contraste `< 1.8`). */
  isTextHidden?: boolean;
}

export interface LiveDomPageProbeLite {
  url: string;
  elements: LiveDomElementProbeLite[];
  /** Pairs of `idxKey` for W3C `<label for>` / `aria-labelledby`. */
  labelPairs: Array<[number, number]>;
  /** Pairs of `idxKey` for W3C `aria-errormessage` / invalid `aria-describedby`. */
  errorPairs: Array<[number, number]>;
}

/** Fast (< 4 ms) zero-mutation browser expression matching `ml/data-factory/src/live-physics.ts` features `[160..191]`. */
export const LIVE_DOM_PROBE_LITE_EXPR = `(() => {
  const clamp01 = (v) => (Number.isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : 0);
  const parseRgb = (s) => {
    if (!s || typeof s !== 'string') return null;
    const m = s.match(/rgba?\\(\\s*(\\d+(?:\\.\\d+)?)[,\\s]+(\\d+(?:\\.\\d+)?)[,\\s]+(\\d+(?:\\.\\d+)?)(?:[,\\s/]+(\\d+(?:\\.\\d+)?))?/i);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1];
  };
  const relLum = (rgb) => {
    const lin = (c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  };
  const contrastRatio = (fg, bg) => {
    if (!fg || !bg) return 7;
    const l1 = relLum(fg), l2 = relLum(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const redScore = (rgb) => {
    if (!rgb || rgb[3] < 0.15) return 0;
    const diff = rgb[0] - Math.max(rgb[1], rgb[2]);
    return rgb[0] >= 150 && diff >= 45 ? clamp01((diff - 45) / 140) : 0;
  };
  const greenScore = (rgb) => {
    if (!rgb || rgb[3] < 0.15) return 0;
    const diff = rgb[1] - Math.max(rgb[0], rgb[2]);
    return rgb[1] >= 120 && diff >= 30 ? clamp01((diff - 30) / 120) : 0;
  };
  const sx = window.scrollX || 0, sy = window.scrollY || 0;
  const rectOf = (el) => {
    try {
      const r = el.getBoundingClientRect();
      if (!r || r.width < 2 || r.height < 2) return null;
      return [Math.round(r.left + sx), Math.round(r.top + sy), Math.round(r.width), Math.round(r.height)];
    } catch { return null; }
  };
  const forms = Array.from(document.forms || []);
  const registerForm = (f) => {
    if (!f) return -1;
    let idx = forms.indexOf(f);
    if (idx < 0) { idx = forms.length; forms.push(f); }
    return idx;
  };
  const resolveFormOf = (el) => {
    const fAttr = el.getAttribute && el.getAttribute('form');
    if (fAttr) {
      const rn = el.getRootNode ? el.getRootNode() : document;
      const byRoot = rn && typeof rn.getElementById === 'function' ? rn.getElementById(fAttr) : null;
      const byDoc = byRoot || document.getElementById(fAttr);
      if (byDoc && byDoc.tagName === 'FORM') return byDoc;
    }
    return el.form || (el.closest ? el.closest('form') : null);
  };
  const formIndexOf = (el) => registerForm(resolveFormOf(el));
  const effectiveBg = (el) => {
    let cur = el;
    for (let d = 0; d < 8 && cur && cur.nodeType === 1; d++) {
      const bg = parseRgb(getComputedStyle(cur).backgroundColor);
      if (bg && bg[3] >= 0.4) return bg;
      cur = cur.parentElement;
    }
    return [255, 255, 255, 1];
  };
  const effectiveOpacity = (el) => {
    let op = 1, cur = el;
    for (let d = 0; d < 6 && cur && cur.nodeType === 1; d++) {
      const o = parseFloat(getComputedStyle(cur).opacity);
      if (Number.isFinite(o)) op *= o;
      cur = cur.parentElement;
    }
    return clamp01(op);
  };
  const elements = [];
  const elToKey = new WeakMap();
  const seen = new Set();
  const isInteresting = (el, cs) => {
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'META' || tag === 'LINK' || tag === 'HEAD' || tag === 'HTML') return false;
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })) return false;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A' || tag === 'LABEL' || tag === 'SUMMARY') return true;
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (role && /^(button|link|textbox|searchbox|combobox|listbox|checkbox|radio|switch|tab|slider|spinbutton|alert|status|dialog|alertdialog|menuitem|option|progressbar)$/.test(role)) return true;
    if (el.isContentEditable || el.hasAttribute('aria-invalid') || el.hasAttribute('aria-expanded') || el.hasAttribute('aria-checked') || el.hasAttribute('aria-selected')) return true;
    if (cs.cursor === 'pointer' && el.children.length <= 4) return true;
    const txt = (el.childNodes.length <= 3 ? (el.innerText || el.textContent || '').trim() : '');
    if (txt.length >= 2 && txt.length <= 180) {
      const fg = parseRgb(cs.color);
      if (redScore(fg) > 0.35 || /error|invalid|alert|warn|status/i.test(String(el.className || '') + ' ' + String(el.id || ''))) return true;
    }
    return false;
  };
  const walkRoot = (root) => {
    if (!root) return;
    const all = root.querySelectorAll('*');
    for (let i = 0; i < all.length && elements.length < 1200; i++) {
      const el = all[i];
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.shadowRoot) walkRoot(el.shadowRoot);
      let cs;
      try { cs = getComputedStyle(el); } catch { continue; }
      if (!isInteresting(el, cs)) continue;
      const rect = rectOf(el);
      if (!rect) continue;
      const idxKey = elements.length;
      elToKey.set(el, idxKey);
      const tag = el.tagName;
      let proxyInput = null;
      if (tag === 'LABEL') {
        let cand = el.querySelector && el.querySelector('input[type="radio"], input[type="checkbox"]');
        if (!cand && el.htmlFor) {
          const rn = el.getRootNode ? el.getRootNode() : document;
          const byId = (rn && typeof rn.getElementById === 'function' ? rn.getElementById(el.htmlFor) : null) || document.getElementById(el.htmlFor);
          if (byId && byId.tagName === 'INPUT' && (byId.type === 'radio' || byId.type === 'checkbox')) cand = byId;
        }
        if (cand) {
          try {
            const pcs = getComputedStyle(cand);
            const pr = cand.getBoundingClientRect();
            if (parseFloat(pcs.opacity || '1') <= 0.08 || pr.width <= 2 || pr.height <= 2 || pr.left < -200 || pcs.appearance === 'none') proxyInput = cand;
          } catch {}
        }
      }
      const inputType = tag === 'INPUT' ? String(el.type || 'text').toLowerCase() : (proxyInput ? String(proxyInput.type || 'checkbox').toLowerCase() : '');
      const isPwd = inputType === 'password';
      const isBtnInput = tag === 'INPUT' && (inputType === 'submit' || inputType === 'button' || inputType === 'reset' || inputType === 'image');
      const isCtrl = (tag === 'INPUT' && !isBtnInput) || tag === 'TEXTAREA' || tag === 'SELECT';
      const roleAttrEarly = String(el.getAttribute('role') || '').toLowerCase();
      let rawVal = '';
      if (tag === 'SELECT') rawVal = el.selectedOptions && el.selectedOptions[0] ? String(el.selectedOptions[0].textContent || el.value || '').trim() : String(el.value || '');
      else if (tag === 'INPUT' && (inputType === 'checkbox' || inputType === 'radio')) rawVal = el.checked ? 'true' : 'false';
      else if (proxyInput) rawVal = proxyInput.checked ? 'true' : 'false';
      else if (isCtrl) rawVal = String(el.value || '');
      else if (roleAttrEarly === 'slider' || roleAttrEarly === 'spinbutton') rawVal = String(el.getAttribute('aria-valuetext') || el.getAttribute('aria-valuenow') || '');
      else if (el.isContentEditable) rawVal = String(el.innerText || '').trim();
      const liveValue = isPwd ? (rawVal ? '•••' : '') : rawVal.slice(0, 180);
      const placeholder = String(el.getAttribute('placeholder') || '').slice(0, 80);
      const hasVal = isCtrl ? (inputType === 'checkbox' || inputType === 'radio' ? (el.checked ? 1 : 0) : (rawVal.trim().length > 0 ? 1 : 0)) : (proxyInput ? (proxyInput.checked ? 1 : 0) : (el.isContentEditable && rawVal.length > 0 ? 1 : 0));
      const valLenNorm = clamp01(Math.log1p(rawVal.trim().length) / 6);
      const valDiffPh = hasVal && (!placeholder || rawVal.trim() !== placeholder.trim()) ? 1 : 0;
      const isDirty = isCtrl && inputType !== 'checkbox' && inputType !== 'radio' ? (String(el.value || '') !== String(el.defaultValue || '') ? 1 : 0) : (tag === 'INPUT' && (inputType === 'checkbox' || inputType === 'radio') ? (el.checked !== el.defaultChecked ? 1 : 0) : 0);
      const isFocused = document.activeElement === el ? 1 : 0;
      const isRequired = (el.required || el.getAttribute('aria-required') === 'true') ? 1 : 0;
      const isReadOnly = (el.readOnly || el.getAttribute('aria-readonly') === 'true') ? 1 : 0;
      const isCE = el.isContentEditable ? 1 : 0;
      const hasValidity = Boolean(el.validity && typeof el.validity.valid === 'boolean');
      const vValid = hasValidity ? (el.validity.valid ? 1 : 0) : 0;
      const vMissing = hasValidity && el.validity.valueMissing ? 1 : 0;
      const vType = hasValidity && el.validity.typeMismatch ? 1 : 0;
      const vPattern = hasValidity && (el.validity.patternMismatch || el.validity.rangeOverflow || el.validity.rangeUnderflow || el.validity.tooShort || el.validity.tooLong || el.validity.customError) ? 1 : 0;
      const hasValMsg = Boolean(el.validationMessage && String(el.validationMessage).trim().length > 0) ? 1 : 0;
      const ariaInv = el.getAttribute('aria-invalid') === 'true' ? 1 : 0;
      const isDomDisabled = (Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true' || Boolean(el.closest && el.closest('fieldset[disabled]'))) ? 1 : 0;
      const effOp = effectiveOpacity(el);
      const peNone = cs.pointerEvents === 'none' ? 1 : 0;
      const curNotAllowed = cs.cursor === 'not-allowed' ? 1 : 0;
      const fgRgb = parseRgb(cs.color);
      const tfcStr = cs.webkitTextFillColor || '';
      const effFgRgb = tfcStr ? parseRgb(tfcStr) : fgRgb;
      const bgRgb = effectiveBg(el);
      const rawCr = contrastRatio(effFgRgb, bgRgb);
      const crNorm = clamp01(Math.min(rawCr, 21) / 21);
      const fsRaw = parseFloat(cs.fontSize);
      const fsPx = Number.isFinite(fsRaw) ? fsRaw : 14;
      const hasBgImgCss = Boolean(cs.backgroundImage && cs.backgroundImage !== 'none');
      const isTextHidden = (fsPx < 6) || (effOp < 0.25) || (effFgRgb[3] < 0.25) || (!hasBgImgCss && rawCr < 1.8);
      const bdrTop = parseRgb(cs.borderTopColor), bdrBot = parseRgb(cs.borderBottomColor);
      const bdrW = parseFloat(cs.borderTopWidth || '0') + parseFloat(cs.borderBottomWidth || '0');
      const bdrRed = bdrW > 0.4 ? Math.max(redScore(bdrTop), redScore(bdrBot)) : 0;
      const bdrGreen = bdrW > 0.4 ? Math.max(greenScore(bdrTop), greenScore(bdrBot)) : 0;
      const ownBg = parseRgb(cs.backgroundColor);
      const bgRed = redScore(ownBg), bgGreen = greenScore(ownBg), txtRed = redScore(fgRgb);
      const roleAttr = String(el.getAttribute('role') || '').toLowerCase();
      const isControlOrBtn = tag === 'BUTTON' || isCtrl || /^(button|tab|menuitem|checkbox|radio|switch|combobox|listbox|slider|spinbutton)$/.test(roleAttr);
      const isInputLike = isCtrl || /^(textbox|searchbox|combobox|listbox|spinbutton)$/.test(roleAttr) || el.isContentEditable;
      const isInteractive = isControlOrBtn || tag === 'A' || roleAttr === 'link' || cs.cursor === 'pointer';
      const visText = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      const hasSvgOrIcon = Boolean(el.querySelector && el.querySelector('svg, i[class*="icon" i], span[class*="icon" i]'));
      const hasSmallImg = Boolean(el.querySelector && Array.from(el.querySelectorAll('img')).some((im) => {
        const ir = im.getBoundingClientRect();
        return ir.width >= 10 && ir.height >= 10 && ir.width <= 64 && ir.height <= 64;
      }));
      const aspect = rect[2] / Math.max(1, rect[3]);
      const isIconOnly = (isInteractive && effOp > 0.08 && visText.length === 0 && rect[2] >= 12 && rect[3] >= 12 && rect[2] <= 96 && rect[3] <= 96 && aspect >= 0.35 && aspect <= 3.0 && (hasSvgOrIcon || hasSmallImg)) ? 1 : 0;
      const clsStr = typeof el.className === 'string' ? el.className : '';
      const hasDisabledClass = /(?:^|\\s)(?:disabled|is-disabled|btn-disabled|mui-disabled|ant-btn-disabled)(?=\\s|$)/i.test(clsStr);
      const isVisDisabled = (!isDomDisabled && isControlOrBtn && effOp > 0.05 && (peNone === 1 || curNotAllowed === 1 || hasDisabledClass || (effOp < 0.55 && cs.cursor !== 'pointer' && !isInputLike))) ? 1 : 0;
      const hasSpinner = (el.getAttribute('aria-busy') === 'true' || Boolean(el.querySelector && el.querySelector('[role="progressbar"], [aria-busy="true"], [class*="spinner" i], [class*="loading" i]'))) ? 1 : 0;
      const isCheckedLive = (Boolean(el.checked) || Boolean(proxyInput && proxyInput.checked) || el.getAttribute('aria-checked') === 'true') ? 1 : 0;
      const isExpandedLive = (el.getAttribute('aria-expanded') === 'true' || (tag === 'DETAILS' && el.open)) ? 1 : 0;
      const isSelectedLive = (el.getAttribute('aria-selected') === 'true' || (el.getAttribute('aria-current') && el.getAttribute('aria-current') !== 'false')) ? 1 : 0;
      const inActiveModal = Boolean(el.closest && el.closest('[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]')) ? 1 : 0;
      const isTextOrNumField = isInputLike && inputType !== 'checkbox' && inputType !== 'radio' && tag !== 'SELECT';
      const userInvalid = typeof el.matches === 'function' && el.matches(':user-invalid');
      const isInvalid = Boolean(isInputLike && (ariaInv || userInvalid || (hasValidity && !el.validity.valid && ((isTextOrNumField && !el.validity.valueMissing && rawVal.trim().length > 0) || (isDirty === 1 && !el.validity.valueMissing))) || /(?:^|\\s)(?:is-invalid|has-error|field-error|input-error)(?=\\s|$)/i.test(clsStr) || (isTextOrNumField && bdrRed > 0.72 && (hasVal === 1 || isDirty === 1))));
      const fIdx = formIndexOf(el);
      const formAttr = String(el.getAttribute('form') || '').slice(0, 64);
      const isSubmit = Boolean((tag === 'BUTTON' && (String(el.type || '').toLowerCase() === 'submit' || (!el.getAttribute('type') && (fIdx >= 0 || Boolean(formAttr))))) || (tag === 'INPUT' && inputType === 'submit'));
      elements.push({
        idxKey, rect, tag, inputType,
        domName: String(el.getAttribute('name') || '').slice(0, 64),
        ariaLabel: String(el.getAttribute('aria-label') || el.getAttribute('title') || '').slice(0, 100),
        liveValue: isTextHidden ? '' : liveValue, placeholder: isTextHidden ? '' : placeholder, formIdx: fIdx, ...(formAttr ? { formAttr } : {}),
        f32: [hasVal, valLenNorm, valDiffPh, isDirty, isFocused, isRequired, isReadOnly, isCE, hasValidity ? 1 : 0, vValid, vMissing, vType, vPattern, hasValMsg, ariaInv, isDomDisabled, isVisDisabled, effOp, peNone, curNotAllowed, crNorm, bdrRed, bdrGreen, bgRed, bgGreen, txtRed, isIconOnly, hasSpinner, isCheckedLive, isExpandedLive, isSelectedLive, inActiveModal],
        isSubmit, isInvalid, isDomDisabled: isDomDisabled === 1, isVisuallyDisabled: isVisDisabled === 1, isIconOnly: isIconOnly === 1,
        ...(isTextHidden ? { isTextHidden: true } : {}),
      });
    }
  };
  walkRoot(document);
  const labelPairs = [], errorPairs = [];
  const pushPair = (arr, sEl, dEl, max) => {
    if (!sEl || !dEl || sEl === dEl || arr.length >= max) return;
    const sk = elToKey.get(sEl), dk = elToKey.get(dEl);
    if (sk !== undefined && dk !== undefined && sk !== dk) arr.push([sk, dk]);
  };
  for (const lbl of document.querySelectorAll('label')) {
    const f = lbl.getAttribute('for');
    const ctrl = f ? document.getElementById(f) : lbl.querySelector('input:not([type="hidden"]), select, textarea');
    if (ctrl) pushPair(labelPairs, lbl, ctrl, 120);
  }
  for (const ctrl of document.querySelectorAll('input, select, textarea, [role="textbox"], [role="combobox"], [role="checkbox"], [role="radio"]')) {
    const lby = ctrl.getAttribute('aria-labelledby');
    if (lby) for (const id of lby.trim().split(/\\s+/)) pushPair(labelPairs, document.getElementById(id), ctrl, 120);
    const errId = ctrl.getAttribute('aria-errormessage');
    if (errId) for (const id of errId.trim().split(/\\s+/)) pushPair(errorPairs, document.getElementById(id), ctrl, 60);
    const isInv = ctrl.getAttribute('aria-invalid') === 'true' || (ctrl.validity && !ctrl.validity.valid && ctrl.value !== '');
    const descId = ctrl.getAttribute('aria-describedby');
    if (descId && isInv) for (const id of descId.trim().split(/\\s+/)) pushPair(errorPairs, document.getElementById(id), ctrl, 60);
  }
  return { url: String(location.href || ''), elements, labelPairs, errorPairs };
})()`;

function rectIoULite(a: [number, number, number, number], b: [number, number, number, number]): number {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const iw = Math.max(0, x2 - x1);
  const ih = Math.max(0, y2 - y1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Builds a complete, deduplicated 192-D × 32-D Cyclade-1 input tensor from `ChampPhysique` +
 * `GrapheGestalt` + `TenseursGraphe`, enriched with optional `liveProbe` (bit-exact `[160..191]` &
 * W3C `edge[24..31]`) and real 32×32 `cropBatch`.
 */
export function buildCyclade1InputsFromGestalt(
  champ: ChampPhysique,
  graphe: GrapheGestalt,
  tens: TenseursGraphe,
  url: string,
  opts: {
    liveProbe?: LiveDomPageProbeLite | null;
    oopifProbes?: Map<string, LiveDomPageProbeLite> | null;
    cropBatch?: LiveFovealCropBatch | null;
  } = {},
): Cyclade1InferInput {
  const n = champ.atomes.length;
  const nf192 = new Float32Array(n * NODE_DIM);
  const matchedProbe: Array<LiveDomElementProbeLite | null> = new Array(n).fill(null);
  const probeKeyToAtom = new Map<number, number>();
  const oopifProbeKeyToAtom = new Map<string, Map<number, number>>();

  if (opts.liveProbe && opts.liveProbe.elements.length > 0) {
    for (const el of opts.liveProbe.elements) {
      const ex0 = el.rect[0];
      const ey0 = el.rect[1];
      const ex1 = ex0 + el.rect[2];
      const ey1 = ey0 + el.rect[3];
      const elTagU = el.tag.toUpperCase();
      let bestIdx = -1;
      let bestScore = 0;
      for (let i = 0; i < n; i++) {
        const a = champ.atomes[i];
        if (a.frameOrigin === 'cross-origin') continue;
        const ar = a.docRect;
        // Rejet spatial rapide exact : au-delà de 25 px en X ou Y, IoU == 0 et d² > 400
        if (ar[1] > ey1 + 25 || ar[1] + ar[3] < ey0 - 25 || ar[0] > ex1 + 25 || ar[0] + ar[2] < ex0 - 25) continue;
        const iou = rectIoULite(ar, el.rect);
        let score = iou;
        if (iou < 0.25) {
          const dx = ar[0] + ar[2] * 0.5 - (ex0 + el.rect[2] * 0.5);
          const dy = ar[1] + ar[3] * 0.5 - (ey0 + el.rect[3] * 0.5);
          const d2 = dx * dx + dy * dy;
          if (d2 > 400) continue;
          score = Math.max(0, 0.35 - Math.sqrt(d2) / 60);
        }
        if (a.tag.toUpperCase() === elTagU) score += 0.35;
        if (el.domName && a.domName === el.domName) score += 0.25;
        if (el.inputType && a.inputType === el.inputType) score += 0.15;
        if (score > bestScore && score >= 0.45) {
          bestScore = score;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0 && !matchedProbe[bestIdx]) {
        matchedProbe[bestIdx] = el;
        probeKeyToAtom.set(el.idxKey, bestIdx);
      }
    }
  }

  // Aligner les sondes live OOPIF (`frameSessionId`) en décalant `el.rect` par `a.frameOffset` :
  // donne aux iframes cross-origin (Stripe/Adyen/PayPal) 100 % des 32 features live-physics `[160..191]` + arêtes W3C !
  if (opts.oopifProbes && opts.oopifProbes.size > 0) {
    for (const [sid, oProbe] of opts.oopifProbes.entries()) {
      if (!oProbe || !oProbe.elements.length) continue;
      const keyMap = new Map<number, number>();
      oopifProbeKeyToAtom.set(sid, keyMap);
      for (const el of oProbe.elements) {
        let bestIdx = -1;
        let bestScore = 0;
        for (let i = 0; i < n; i++) {
          const a = champ.atomes[i];
          if (a.frameSessionId !== sid) continue;
          const ox = a.frameOffset?.[0] ?? 0;
          const oy = a.frameOffset?.[1] ?? 0;
          const shifted: [number, number, number, number] = [el.rect[0] + ox, el.rect[1] + oy, el.rect[2], el.rect[3]];
          const iou = rectIoULite(a.docRect, shifted);
          let score = iou;
          if (iou < 0.25) {
            const dx = a.docRect[0] + a.docRect[2] * 0.5 - (shifted[0] + shifted[2] * 0.5);
            const dy = a.docRect[1] + a.docRect[3] * 0.5 - (shifted[1] + shifted[3] * 0.5);
            const d2 = dx * dx + dy * dy;
            if (d2 > 400) continue;
            score = Math.max(0, 0.35 - Math.sqrt(d2) / 60);
          }
          if (a.tag.toUpperCase() === el.tag.toUpperCase()) score += 0.35;
          if (el.domName && a.domName === el.domName) score += 0.25;
          if (el.inputType && a.inputType === el.inputType) score += 0.15;
          if (score > bestScore && score >= 0.45) {
            bestScore = score;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0 && !matchedProbe[bestIdx]) {
          matchedProbe[bestIdx] = el;
          keyMap.set(el.idxKey, bestIdx);
        }
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const a = champ.atomes[i];
    const srcOff = i * 160;
    const dstOff = i * NODE_DIM;
    for (let d = 0; d < 160; d++) {
      const v = tens.nodeFeatures[srcOff + d];
      nf192[dstOff + d] = Number.isFinite(v) ? v : 0;
    }
    const probe = matchedProbe[i];
    const isBtnInput =
      a.tag === 'INPUT' &&
      (a.inputType === 'submit' || a.inputType === 'button' || a.inputType === 'reset' || a.inputType === 'image');

    if (probe && probe.f32.length === 32) {
      for (let k = 0; k < 32; k++) {
        const v = probe.f32[k];
        nf192[dstOff + 160 + k] = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
      }
      if (isBtnInput) {
        nf192[dstOff + 160] = 0;
        nf192[dstOff + 161] = 0;
        nf192[dstOff + 162] = 0;
        nf192[dstOff + 163] = 0;
      }
    } else {
      const hasVal = !isBtnInput && a.valeur && a.valeur.trim().length > 0 ? 1 : 0;
      nf192[dstOff + 160] = hasVal;
      nf192[dstOff + 161] = hasVal ? Math.min(1, Math.log1p(a.valeur.trim().length) / 6) : 0;
      nf192[dstOff + 162] = hasVal && a.valeur !== a.placeholder ? 1 : 0;
      nf192[dstOff + 165] = a.required ? 1 : 0;
      nf192[dstOff + 167] = a.isEditable && !a.isNativeInput ? 1 : 0;
      nf192[dstOff + 174] = a.invalid ? 1 : 0;
      nf192[dstOff + 175] = a.disabled ? 1 : 0;
      nf192[dstOff + 176] = !a.disabled && a.optique.opacity < 0.55 && !a.cursorPointer && a.isClickable ? 1 : 0;
      nf192[dstOff + 177] = Math.min(1, Math.max(0, a.optique.opacity));
      nf192[dstOff + 180] = Math.min(1, Math.max(0, a.optique.contrast / 21));
      nf192[dstOff + 185] = Math.min(1, Math.max(0, a.optique.redSalience));
      nf192[dstOff + 186] = a.isClickable && a.texte.trim().length === 0 && a.docRect[2] <= 84 && a.docRect[3] <= 84 ? 1 : 0;
      nf192[dstOff + 188] = a.checked === true ? 1 : 0;
      nf192[dstOff + 189] = a.expanded === true ? 1 : 0;
      nf192[dstOff + 190] = a.selected === true ? 1 : 0;
      nf192[dstOff + 191] = a.zPlane >= 1 ? 1 : 0;
    }
  }

  // Build W3C + Gestalt label/error lookup sets (integer keys s * stride + d, zero string allocations)
  const stride = Math.max(1, n);
  const labelPairSet = new Set<number>();
  const errorPairSet = new Set<number>();
  const injectedPairs: Array<[number, number, 'label' | 'error']> = [];
  if (opts.liveProbe) {
    for (const [sk, dk] of opts.liveProbe.labelPairs) {
      const s = probeKeyToAtom.get(sk);
      const d = probeKeyToAtom.get(dk);
      if (s !== undefined && d !== undefined && s !== d) {
        const k = s * stride + d;
        if (!labelPairSet.has(k)) {
          labelPairSet.add(k);
          injectedPairs.push([s, d, 'label']);
        }
      }
    }
    for (const [sk, dk] of opts.liveProbe.errorPairs) {
      const s = probeKeyToAtom.get(sk);
      const d = probeKeyToAtom.get(dk);
      if (s !== undefined && d !== undefined && s !== d) {
        const k = s * stride + d;
        if (!errorPairSet.has(k)) {
          errorPairSet.add(k);
          injectedPairs.push([s, d, 'error']);
        }
      }
    }
  }
  if (opts.oopifProbes && opts.oopifProbes.size > 0) {
    for (const [sid, oProbe] of opts.oopifProbes.entries()) {
      const keyMap = oopifProbeKeyToAtom.get(sid);
      if (!keyMap) continue;
      for (const [sk, dk] of oProbe.labelPairs) {
        const s = keyMap.get(sk);
        const d = keyMap.get(dk);
        if (s !== undefined && d !== undefined && s !== d) {
          const k = s * stride + d;
          if (!labelPairSet.has(k)) {
            labelPairSet.add(k);
            injectedPairs.push([s, d, 'label']);
          }
        }
      }
      for (const [sk, dk] of oProbe.errorPairs) {
        const s = keyMap.get(sk);
        const d = keyMap.get(dk);
        if (s !== undefined && d !== undefined && s !== d) {
          const k = s * stride + d;
          if (!errorPairSet.has(k)) {
            errorPairSet.add(k);
            injectedPairs.push([s, d, 'error']);
          }
        }
      }
    }
  }
  for (const l of graphe.liaisons) {
    if (l.sourceIdx < 0 || l.sourceIdx >= n || l.cibleIdx < 0 || l.cibleIdx >= n) continue;
    const k = l.sourceIdx * stride + l.cibleIdx;
    if (l.kind === 'label') labelPairSet.add(k);
    else if (l.kind === 'erreur') errorPairSet.add(k);
  }

  // Deduplicate (src, dst) pairs into a single flat buffer (zero per-edge Float32Array allocations!)
  const eRaw = tens.edgeSrc.length;
  const maxEdges = Math.max(1, eRaw + injectedPairs.length);
  const pairToSlot = new Map<number, number>();
  const edgeSrcBuf = new Int32Array(maxEdges);
  const edgeDstBuf = new Int32Array(maxEdges);
  const efBuf = new Float32Array(maxEdges * EDGE_DIM);
  let e = 0;

  for (let ei = 0; ei < eRaw; ei++) {
    const s = tens.edgeSrc[ei];
    const t = tens.edgeDst[ei];
    if (s < 0 || s >= n || t < 0 || t >= n || s === t) continue;
    const pk = s * stride + t;
    const existingSlot = pairToSlot.get(pk);
    const srcOff = ei * 24;
    if (existingSlot !== undefined) {
      const dstOff = existingSlot * EDGE_DIM;
      for (let d = 0; d < 10; d++) if (tens.edgeFeatures[srcOff + d] > 0.5) efBuf[dstOff + d] = 1;
      if (tens.edgeFeatures[srcOff + 20] > 0.5) efBuf[dstOff + 20] = 1;
      if (tens.edgeFeatures[srcOff + 21] > 0.5) efBuf[dstOff + 21] = 1;
      continue;
    }
    const dstOff = e * EDGE_DIM;
    for (let d = 0; d < 24; d++) {
      const v = tens.edgeFeatures[srcOff + d];
      efBuf[dstOff + d] = Number.isFinite(v) ? v : 0;
    }
    pairToSlot.set(pk, e);
    edgeSrcBuf[e] = s;
    edgeDstBuf[e] = t;
    e += 1;
  }

  const invVw = 1 / Math.max(1, champ.vw);
  const invVh = 1 / Math.max(1, champ.vh);
  const clampUnit = (v: number) => (v < -1 ? -1 : v > 1 ? 1 : v);
  for (const [s, t] of injectedPairs) {
    const pk = s * stride + t;
    if (pairToSlot.has(pk)) continue;
    const aS = champ.atomes[s];
    const aT = champ.atomes[t];
    if (!aS || !aT) continue;
    const dstOff = e * EDGE_DIM;
    const sr = aS.docRect;
    const dr = aT.docRect;
    const sCy = sr[1] + sr[3] * 0.5;
    const dCy = dr[1] + dr[3] * 0.5;
    const dx = clampUnit(((dr[0] + dr[2] * 0.5) - (sr[0] + sr[2] * 0.5)) * invVw);
    const dy = clampUnit((dCy - sCy) * invVh);
    const dirIdx = Math.abs(dy) >= Math.abs(dx) ? (dy >= 0 ? 1 : 0) : (dx >= 0 ? 3 : 2);
    efBuf[dstOff + dirIdx] = 1;
    efBuf[dstOff + 10] = dx;
    efBuf[dstOff + 11] = dy;
    efBuf[dstOff + 12] = Math.min(1, Math.hypot(dx, dy));
    efBuf[dstOff + 13] = aS.boiteParente >= 0 && aS.boiteParente === aT.boiteParente ? 1 : 0;
    efBuf[dstOff + 14] = aS.zPlane === aT.zPlane ? 1 : 0;
    efBuf[dstOff + 15] = Math.abs(sr[0] - dr[0]) <= 12 ? 1 : 0;
    efBuf[dstOff + 16] = Math.abs(sCy - dCy) <= 12 ? 1 : 0;
    efBuf[dstOff + 17] = clampUnit((aS.optique.fontSize - aT.optique.fontSize) / 14);
    efBuf[dstOff + 18] = clampUnit((aS.optique.fontWeight - aT.optique.fontWeight) / 500);
    efBuf[dstOff + 19] = clampUnit(Math.log2((sr[2] + 4) / (dr[2] + 4)) / 3);
    efBuf[dstOff + 22] = aS.isProseBlock || aT.isProseBlock ? 1 : 0;
    efBuf[dstOff + 23] = Boolean(aS.imgSrc) || Boolean(aT.imgSrc) ? 1 : 0;
    pairToSlot.set(pk, e);
    edgeSrcBuf[e] = s;
    edgeDstBuf[e] = t;
    e += 1;
  }

  for (let ei = 0; ei < e; ei++) {
    const s = edgeSrcBuf[ei];
    const t = edgeDstBuf[ei];
    const aS = champ.atomes[s];
    const aT = champ.atomes[t];
    const pS = matchedProbe[s];
    const pT = matchedProbe[t];
    const pk = s * stride + t;
    const dstOff = ei * EDGE_DIM;

    const sameForm =
      pS && pT && pS.formIdx >= 0 && pS.formIdx === pT.formIdx
        ? 1
        : aS && aT && aS.inForm && aT.inForm && aS.zPlane === aT.zPlane
          ? 1
          : 0;
    const sameModal = aS && aT && aS.zPlane >= 1 && aS.zPlane === aT.zPlane ? 1 : 0;
    const isW3cLabel = labelPairSet.has(pk) ? 1 : 0;
    const isW3cError = errorPairSet.has(pk) ? 1 : 0;
    const dstIsDisabled = (pT ? (pT.isDomDisabled || pT.isVisuallyDisabled) : aT?.disabled) ? 1 : 0;
    const srcIsInput = aS && (aS.isNativeInput || aS.isNativeSelect || aS.isNativeCheckRadio) ? 1 : 0;
    const dstIsSubmit = (pT ? pT.isSubmit : aT?.isSubmitButton || aT?.inputType === 'submit') ? 1 : 0;
    const dstIsInvalid = (pT ? pT.isInvalid : aT?.invalid) ? 1 : 0;

    efBuf[dstOff + 24] = sameForm;
    efBuf[dstOff + 25] = sameModal;
    efBuf[dstOff + 26] = isW3cLabel;
    efBuf[dstOff + 27] = isW3cError;
    efBuf[dstOff + 28] = dstIsDisabled;
    efBuf[dstOff + 29] = srcIsInput;
    efBuf[dstOff + 30] = dstIsSubmit;
    efBuf[dstOff + 31] = dstIsInvalid;
  }

  const edgeSrcOut = e === maxEdges ? edgeSrcBuf : edgeSrcBuf.subarray(0, e);
  const edgeDstOut = e === maxEdges ? edgeDstBuf : edgeDstBuf.subarray(0, e);
  const ef32 = e === maxEdges ? efBuf : efBuf.subarray(0, Math.max(1, e) * EDGE_DIM);

  const atomByFrameBid = new Map<string, (typeof champ.atomes)[number]>();
  for (let i = 0; i < n; i++) {
    const at = champ.atomes[i];
    if (at.backendId > 0) atomByFrameBid.set(`${at.frameSessionId || ''}:${at.backendId}`, at);
  }

  return {
    numNodes: n,
    nodeFeatures192: nf192,
    edgeSrc: edgeSrcOut,
    edgeDst: edgeDstOut,
    edgeFeatures32: ef32,
    nodes: champ.atomes.map((a, i) => {
      const p = matchedProbe[i];
      let rawAuditedText = a.texte;
      if (a.externalLabelBids && a.externalLabelBids.length > 0) {
        const fSid = a.frameSessionId || '';
        const visibleParts: string[] = [];
        for (const bid of a.externalLabelBids) {
          const src = atomByFrameBid.get(`${fSid}:${bid}`);
          if (
            !src ||
            src.occluded ||
            src.opticallyInvisible ||
            src.vpRect[2] < 2 ||
            src.vpRect[3] < 2 ||
            (a.inViewport && !src.inViewport)
          ) {
            continue;
          }
          const t = sanitizePerceptualText(src.texte).clean.trim();
          if (t) visibleParts.push(t);
        }
        rawAuditedText = visibleParts.join(' ');
      }
      const ctrlValueVisible =
        !p?.isTextHidden &&
        !a.occluded &&
        !a.opticallyInvisible &&
        a.inViewport &&
        a.vpRect[2] >= 16 &&
        a.vpRect[3] >= 8 &&
        a.optique.opacity >= 0.25 &&
        a.optique.fontSize >= 6 &&
        a.optique.fg[3] >= 0.25 &&
        (a.hasBgImage || a.optique.contrast >= 1.8);
      const isTextCtrlNode =
        a.tag === 'TEXTAREA' ||
        (a.isNativeInput && !/^(?:submit|button|reset|image|checkbox|radio)$/i.test(a.inputType)) ||
        (a.isEditable && !a.isNativeButton);
      const cleanText =
        isTextCtrlNode && !a.externalLabelBids?.length && !ctrlValueVisible
          ? ''
          : sanitizePerceptualText(rawAuditedText).clean;
      const cleanPh = ctrlValueVisible ? sanitizePerceptualText(p?.placeholder || a.placeholder || '').clean : '';
      const cleanVal = ctrlValueVisible ? sanitizePerceptualText(p?.liveValue ?? a.valeur ?? '').clean : '';
      const cleanDomName = sanitizePerceptualText(p?.domName || a.domName || '').clean;
      // Anti-poisoning sur slot 3 (`ariaLabel`) : si le nœud porte déjà un texte visible significatif
      // (ex. `<button aria-label="Close cookie banner">Pay $999</button>`), ne JAMAIS laisser un `aria-label`/`title`
      // invisible contradictoire empoisonner `Cyclade-1` !
      const hasVisibleText = cleanText.trim().length >= 3;
      const rawSlot3 = hasVisibleText ? (a.ariaValuetext || '') : (p?.ariaLabel || a.ariaValuetext || '');
      const cleanSlot3Raw = sanitizePerceptualText(rawSlot3).clean.replace(/[\r\n]+/g, ' ').trim();
      const isInteractiveNode =
        a.isNativeButton || a.isNativeLink || a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio || a.isEditable || a.isClickable;
      const cleanSlot3 =
        !isInteractiveNode && (cleanSlot3Raw.length > 64 || /[.!?]\s+\S/.test(cleanSlot3Raw))
          ? ''
          : cleanSlot3Raw.slice(0, 64);
      return {
        text: cleanText,
        placeholder: cleanPh,
        ariaLabel: cleanSlot3,
        liveValue: cleanVal,
        domName: cleanDomName,
      };
    }),
    url,
    ...(opts.cropBatch && opts.cropBatch.numCrops > 0
      ? {
          cropPixels: opts.cropBatch.cropPixels,
          numCrops: opts.cropBatch.numCrops,
          nodeToCropSlot: opts.cropBatch.nodeToCropSlot,
        }
      : {}),
  };
}

// ── Anchor 128-D, IconAlign 256-D, WebTokens & Pre-Action Causal Graph Helpers ──

export function cosineVec(
  a: ArrayLike<number>,
  aOff: number,
  b: ArrayLike<number>,
  bOff: number,
  dim: number,
): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let k = 0; k < dim; k++) {
    const va = a[aOff + k];
    const vb = b[bOff + k];
    dot += va * vb;
    na += va * va;
    nb += vb * vb;
  }
  const denom = Math.sqrt(na * nb);
  return denom > 1e-8 ? dot / denom : 0;
}

export function cosineAnchor128(
  a: ArrayLike<number>,
  aOff: number,
  b: ArrayLike<number>,
  bOff: number,
): number {
  return cosineVec(a, aOff, b, bOff, 128);
}

/**
 * Similarité cosinus entre deux empreintes globales `webTokens` `[16 × 384]` (moyenne des 16 slots).
 * Coût ~0.01 ms CPU : détecte instantanément un vrai changement sémantique de page SPA ou une boucle no-op !
 */
export function webTokenSimilarity(wtA: Float32Array | null | undefined, wtB: Float32Array | null | undefined): number {
  if (!wtA || !wtB || wtA.length < 384 || wtB.length < 384) return 0;
  const slots = Math.min(Math.floor(wtA.length / 384), Math.floor(wtB.length / 384));
  if (slots <= 0) return 0;
  const meanA = new Float32Array(384);
  const meanB = new Float32Array(384);
  for (let s = 0; s < slots; s++) {
    const off = s * 384;
    for (let d = 0; d < 384; d++) {
      meanA[d] += wtA[off + d];
      meanB[d] += wtB[off + d];
    }
  }
  const sim = cosineVec(meanA, 0, meanB, 0, 384);
  return Math.round(sim * 10000) / 10000;
}

/**
 * Trouve tous les éléments structurellement équivalents à un nœud de référence en combinant
 * le cosinus `anchor128`, les arêtes `edge10[SAME_ENTITY]` et l'alignement `role40` (0 CSS).
 */
export function findSimilarNodesByAnchor128(
  refIdx: number,
  perc: Cyclade1Perception,
  opts: {
    minSimilarity?: number;
    limit?: number;
    sameRoleOnly?: boolean;
    occludedMask?: readonly boolean[];
  } = {},
): Array<{ idx: number; similarity: number; role40: string }> {
  if (refIdx < 0 || refIdx >= perc.numNodes) return [];
  const minSim = opts.minSimilarity ?? 0.72;
  const limit = Math.max(1, Math.min(60, opts.limit ?? 20));
  const roleOf = (idx: number): string => {
    let br = 0; let brp = -1;
    for (let k = 0; k < 40; k++) {
      const v = perc.role40Probs[idx * 40 + k];
      if (v > brp) { brp = v; br = k; }
    }
    return CYCLADE1_ROLE40_NAMES[br];
  };
  const refRole = roleOf(refIdx);
  // Collecter les voisins `SAME_ENTITY` (edge10[3]) du nœud de référence pour détecter
  // les boutons/cartes frères même lorsque `anchor128` les sépare fortement en intra-page.
  const sameEntityMap = new Map<number, number>();
  for (let ei = 0; ei < perc.numEdges; ei++) {
    const s = perc.edgeSrc[ei];
    const d = perc.edgeDst[ei];
    if (s !== refIdx && d !== refIdx) continue;
    const other = s === refIdx ? d : s;
    const pSame = perc.edge10Probs[ei * 10 + 3];
    if (pSame > (sameEntityMap.get(other) ?? 0)) sameEntityMap.set(other, pSame);
  }
  const out: Array<{ idx: number; similarity: number; role40: string }> = [];
  for (let i = 0; i < perc.numNodes; i++) {
    if (i === refIdx || opts.occludedMask?.[i]) continue;
    const r = roleOf(i);
    if (opts.sameRoleOnly && r !== refRole) continue;
    const ancSim = cosineAnchor128(perc.anchor128, refIdx * 128, perc.anchor128, i * 128);
    const pSame = sameEntityMap.get(i) ?? 0;
    const fused = r === refRole && pSame >= 0.5
      ? Math.max(ancSim, 0.5 * pSame + 0.5 * Math.max(0, ancSim))
      : ancSim;
    if (fused >= minSim) {
      out.push({ idx: i, similarity: Math.round(fused * 10000) / 10000, role40: r });
    }
  }
  out.sort((a, b) => b.similarity - a.similarity);
  return out.slice(0, limit);
}

/** Construit les 4 ensembles prioritaires `RepFoveal-32` depuis `liveProbe` pour ne jamais rater icônes/erreurs/désactivés. */
export function buildCropPrioritySetsFromProbe(
  champ: ChampPhysique,
  liveProbe: LiveDomPageProbeLite | null | undefined,
): {
  iconOnlySet: Set<number>;
  invalidSet: Set<number>;
  visDisabledSet: Set<number>;
  submitSet: Set<number>;
} {
  const iconOnlySet = new Set<number>();
  const invalidSet = new Set<number>();
  const visDisabledSet = new Set<number>();
  const submitSet = new Set<number>();
  const n = champ.atomes.length;
  // Amorcer depuis les propriétés physiques déjà extraites dans `ChampPhysique` (fonctionne même sans `liveProbe`)
  for (let i = 0; i < n; i++) {
    const a = champ.atomes[i];
    if (!a || a.occluded) continue;
    const isInter = Boolean(a.isClickable || a.isNativeButton || a.isNativeLink || a.roleAttr === 'button');
    const w = a.vpRect[2];
    const h = a.vpRect[3];
    const aspect = w / Math.max(1, h);
    if (isInter && !a.texte.trim() && w >= 12 && h >= 12 && w <= 96 && h <= 96 && aspect >= 0.35 && aspect <= 3.0) {
      iconOnlySet.add(i);
    }
    if (a.invalid) invalidSet.add(i);
    if (a.disabled || (isInter && a.optique.opacity > 0.05 && a.optique.opacity < 0.55)) visDisabledSet.add(i);
    if (a.isSubmitButton || a.inputType === 'submit') submitSet.add(i);
  }
  if (!liveProbe || liveProbe.elements.length === 0) {
    return { iconOnlySet, invalidSet, visDisabledSet, submitSet };
  }
  for (const el of liveProbe.elements) {
    if (!el.isIconOnly && !el.isInvalid && !el.isVisuallyDisabled && !el.isSubmit) continue;
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < n; i++) {
      const a = champ.atomes[i];
      if (a.frameOrigin === 'cross-origin') continue;
      const iou = rectIoULite(a.docRect, el.rect);
      if (iou < 0.25) continue;
      const sc = iou + (a.tag.toUpperCase() === el.tag.toUpperCase() ? 0.3 : 0);
      if (sc > bestScore) { bestScore = sc; bestIdx = i; }
    }
    if (bestIdx >= 0) {
      if (el.isIconOnly) iconOnlySet.add(bestIdx);
      if (el.isInvalid) invalidSet.add(bestIdx);
      if (el.isVisuallyDisabled) visDisabledSet.add(bestIdx);
      if (el.isSubmit) submitSet.add(bestIdx);
    }
  }
  return { iconOnlySet, invalidSet, visDisabledSet, submitSet };
}

export interface Anchor128Match {
  idx: number;
  similarity: number;
  secondBest: number;
  margin: number;
  role40: string;
}

/** Finds the best matching node in `perc.anchor128` for a stored 128-D anchor embedding. */
export function findBestAnchor128Match(
  queryVec128: ArrayLike<number>,
  perc: Cyclade1Perception,
  opts: {
    minSimilarity?: number;
    expectedRole40?: string;
    occludedMask?: readonly boolean[];
  } = {},
): Anchor128Match | null {
  if (!queryVec128 || queryVec128.length < 128 || perc.numNodes <= 0) return null;
  const minSim = opts.minSimilarity ?? 0.68;
  let bestIdx = -1;
  let bestSim = -1;
  let secondSim = -1;

  for (let i = 0; i < perc.numNodes; i++) {
    if (opts.occludedMask?.[i]) continue;
    let sim = cosineAnchor128(queryVec128, 0, perc.anchor128, i * 128);
    if (opts.expectedRole40) {
      let br = 0;
      let brp = -1;
      for (let k = 0; k < 40; k++) {
        if (perc.role40Probs[i * 40 + k] > brp) {
          brp = perc.role40Probs[i * 40 + k];
          br = k;
        }
      }
      if (CYCLADE1_ROLE40_NAMES[br] === opts.expectedRole40) sim += 0.025;
    }
    if (sim > bestSim) {
      secondSim = bestSim;
      bestSim = sim;
      bestIdx = i;
    } else if (sim > secondSim) {
      secondSim = sim;
    }
  }

  if (bestIdx < 0 || bestSim < minSim) return null;
  let br = 0;
  let brp = -1;
  for (let k = 0; k < 40; k++) {
    if (perc.role40Probs[bestIdx * 40 + k] > brp) {
      brp = perc.role40Probs[bestIdx * 40 + k];
      br = k;
    }
  }
  const rawSim = cosineAnchor128(queryVec128, 0, perc.anchor128, bestIdx * 128);
  return {
    idx: bestIdx,
    similarity: Math.round(rawSim * 10000) / 10000,
    secondBest: Math.round(Math.max(0, secondSim) * 10000) / 10000,
    margin: Math.round(Math.max(0, bestSim - Math.max(0, secondSim)) * 10000) / 10000,
    role40: CYCLADE1_ROLE40_NAMES[br],
  };
}

export interface CausalGuardVerdict {
  nodeIdx: number;
  role40: string;
  roleConf: number;
  scene12: string;
  predictedCausal: string;
  causalConf: number;
  pCommitAction: number;
  pCommitCta: number;
  pDismissOverlay: number;
  pObstacleExit: number;
  isDisabled: boolean;
  isDisabledVisual: boolean;
  isInvalid: boolean;
  isLoading: boolean;
  requiresConfirmation: boolean;
  reason: string;
  enablesTargets: number[];
  revealsTargets: number[];
  controlsTargets: number[];
  boundErrorSources: number[];
}

export interface GuardEdgeIndex {
  readonly scene12: string;
  readonly enablesBySrc: Map<number, number[]>;
  readonly revealsBySrc: Map<number, number[]>;
  readonly controlsBySrc: Map<number, number[]>;
  readonly boundErrorsByDst: Map<number, number[]>;
}

/** Pré-indexe les arêtes `edge10` en une seule passe O(E) pour éviter un parcours O(N×E) dans `perceiveCycladeWorld`. */
export function buildGuardEdgeIndex(perc: Cyclade1Perception): GuardEdgeIndex {
  let bs = 5;
  let bsp = -1;
  for (let k = 0; k < 12; k++) {
    if (perc.scene12Probs[k] > bsp) { bsp = perc.scene12Probs[k]; bs = k; }
  }
  const enablesBySrc = new Map<number, number[]>();
  const revealsBySrc = new Map<number, number[]>();
  const controlsBySrc = new Map<number, number[]>();
  const boundErrorsByDst = new Map<number, number[]>();
  const add = (m: Map<number, number[]>, k: number, v: number) => {
    let arr = m.get(k);
    if (!arr) { arr = [v]; m.set(k, arr); } else arr.push(v);
  };
  for (let ei = 0; ei < perc.numEdges; ei++) {
    const s = perc.edgeSrc[ei];
    const d = perc.edgeDst[ei];
    const eOff = ei * 10;
    if (perc.edge10Probs[eOff + 7] >= 0.45) add(enablesBySrc, s, d);
    if (perc.edge10Probs[eOff + 8] >= 0.45) add(revealsBySrc, s, d);
    if (perc.edge10Probs[eOff + 9] >= 0.45) add(controlsBySrc, s, d);
    if (perc.edge10Probs[eOff + 2] >= 0.45) add(boundErrorsByDst, d, s);
  }
  return {
    scene12: CYCLADE1_SCENE12_NAMES[bs],
    enablesBySrc,
    revealsBySrc,
    controlsBySrc,
    boundErrorsByDst,
  };
}

/** Evaluates Cyclade-1's full pre-action causal, state12 & edge10 safety verdict for a target node. */
export function evaluateCausalGuard(
  perc: Cyclade1Perception,
  nodeIdx: number,
  edgeIndex?: GuardEdgeIndex,
  domTruth?: { disabled?: boolean; invalid?: boolean },
): CausalGuardVerdict | null {
  if (nodeIdx < 0 || nodeIdx >= perc.numNodes) return null;
  let br = 0;
  let brp = -1;
  const rBase = nodeIdx * 40;
  for (let k = 0; k < 40; k++) {
    const v = perc.role40Probs[rBase + k];
    if (v > brp) { brp = v; br = k; }
  }
  let bc = 0;
  let bcp = -1;
  const cBase = nodeIdx * 8;
  for (let k = 0; k < 8; k++) {
    const v = perc.causal8Probs[cBase + k];
    if (v > bcp) { bcp = v; bc = k; }
  }
  let scene12: string;
  let sceneConf = 0;
  {
    let bs = 5;
    let bsp = -1;
    for (let k = 0; k < 12; k++) {
      if (perc.scene12Probs[k] > bsp) { bsp = perc.scene12Probs[k]; bs = k; }
    }
    scene12 = edgeIndex ? edgeIndex.scene12 : CYCLADE1_SCENE12_NAMES[bs];
    sceneConf = bsp;
  }

  const stOff = nodeIdx * 12;
  // Deterministic DOM truth takes strict precedence over neural `state12.disabledDom` so active `<button type="submit">` controls are never falsely hard-blocked.
  const isDisabledDom = domTruth !== undefined ? Boolean(domTruth.disabled) : perc.state12Probs[stOff + 4] >= 0.55;
  const isDisabledVisual = perc.state12Probs[stOff + 5] >= (domTruth?.disabled === false ? 0.85 : 0.55);
  const isDisabled = isDisabledDom || isDisabledVisual;
  const pValid = perc.state12Probs[stOff + 2];
  const pInvalid = perc.state12Probs[stOff + 3];
  // Deterministic tri-state DOM truth (`aria-invalid="false"` / native valid constraint without error cue)
  // takes strict precedence over neural `state12.invalid` so valid sibling inputs never inherit a neighbor's error.
  const isInvalid =
    domTruth?.invalid !== undefined
      ? Boolean(domTruth.invalid)
      : pInvalid >= 0.55 && pInvalid > pValid;
  const isLoading = perc.state12Probs[stOff + 11] >= 0.65;

  const pCommitAction = perc.causal8Probs[cBase + 5];
  const pCommitCta = perc.role40Probs[rBase + 18];
  const pDismissOverlay = perc.causal8Probs[cBase + 4];
  const pObstacleExit = perc.role40Probs[rBase + 22];

  const role40 = CYCLADE1_ROLE40_NAMES[br];
  const isSensitiveScene =
    (sceneConf >= 0.35 &&
      (scene12 === 'CHECKOUT_PAYMENT' ||
        scene12 === 'SETTINGS_ACCOUNT' ||
        scene12 === 'FORM_WIZARD')) ||
    (sceneConf >= 0.45 && scene12 === 'LOGIN_WALL');
  const isPureNavRole =
    (role40 === 'NAV_LINK' ||
      role40 === 'INLINE_LINK' ||
      role40 === 'CARD_LINK' ||
      role40 === 'FILTER_OPTION' ||
      role40 === 'FILTER_GROUP' ||
      role40 === 'DISCLOSURE_TOGGLE' ||
      role40 === 'SELECT_DROPDOWN' ||
      role40 === 'COMBOBOX_ASYNC' ||
      role40 === 'RANGE_SLIDER' ||
      role40 === 'STEPPER_CONTROL' ||
      role40 === 'DATE_TIME_INPUT' ||
      role40 === 'SEARCH_INPUT' ||
      role40 === 'BREADCRUMB' ||
      role40 === 'TAB' ||
      role40 === 'PAGINATION' ||
      role40 === 'RADIO_OPTION' ||
      role40 === 'CHECKBOX_SWITCH' ||
      role40 === 'HEADING_SECTION') &&
    brp >= 0.35 &&
    pCommitCta < 0.12;
  const commitThr = isSensitiveScene && !isPureNavRole
    ? 0.36
    : isPureNavRole
      ? 0.85
      : pCommitCta >= 0.35
        ? 0.55
        : 0.82;
  const commitByRole = isSensitiveScene && !isPureNavRole
    ? pCommitCta >= 0.48
    : (pCommitCta >= 0.54 && pCommitAction >= 0.25) || pCommitCta >= 0.80;
  const isDismissStrong = pObstacleExit >= 0.45 || pDismissOverlay >= 0.50;
  const requiresConfirmation =
    !isDisabled &&
    (!isDismissStrong || pCommitCta >= 0.50 || pCommitAction >= 0.55) &&
    (pCommitAction >= commitThr || commitByRole);

  let enablesTargets: number[];
  let revealsTargets: number[];
  let controlsTargets: number[];
  let boundErrorSources: number[];
  if (edgeIndex) {
    enablesTargets = edgeIndex.enablesBySrc.get(nodeIdx) ?? [];
    revealsTargets = edgeIndex.revealsBySrc.get(nodeIdx) ?? [];
    controlsTargets = edgeIndex.controlsBySrc.get(nodeIdx) ?? [];
    boundErrorSources = edgeIndex.boundErrorsByDst.get(nodeIdx) ?? [];
  } else {
    enablesTargets = [];
    revealsTargets = [];
    controlsTargets = [];
    boundErrorSources = [];
    for (let ei = 0; ei < perc.numEdges; ei++) {
      const s = perc.edgeSrc[ei];
      const d = perc.edgeDst[ei];
      const eOff = ei * 10;
      if (s === nodeIdx) {
        if (perc.edge10Probs[eOff + 7] >= 0.45) enablesTargets.push(d);
        if (perc.edge10Probs[eOff + 8] >= 0.45) revealsTargets.push(d);
        if (perc.edge10Probs[eOff + 9] >= 0.45) controlsTargets.push(d);
      }
      if (d === nodeIdx && perc.edge10Probs[eOff + 2] >= 0.45) {
        boundErrorSources.push(s);
      }
    }
  }

  let reason = 'safe';
  if (isDisabled) reason = isDisabledVisual && !isDisabledDom ? 'visually_disabled' : 'dom_disabled';
  else if (isLoading) reason = 'loading_in_progress';
  else if (requiresConfirmation) {
    reason = `COMMIT_ACTION=${pCommitAction.toFixed(2)}, COMMIT_CTA=${pCommitCta.toFixed(2)} (scene=${scene12})`;
  }

  return {
    nodeIdx,
    role40: CYCLADE1_ROLE40_NAMES[br],
    roleConf: Math.round(brp * 1000) / 1000,
    scene12,
    predictedCausal: CYCLADE1_CAUSAL8_NAMES[bc],
    causalConf: Math.round(bcp * 1000) / 1000,
    pCommitAction: Math.round(pCommitAction * 1000) / 1000,
    pCommitCta: Math.round(pCommitCta * 1000) / 1000,
    pDismissOverlay: Math.round(pDismissOverlay * 1000) / 1000,
    pObstacleExit: Math.round(pObstacleExit * 1000) / 1000,
    isDisabled,
    isDisabledVisual,
    isInvalid,
    isLoading,
    requiresConfirmation,
    reason,
    enablesTargets,
    revealsTargets,
    controlsTargets,
    boundErrorSources,
  };
}

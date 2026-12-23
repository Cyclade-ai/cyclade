import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Worker } from "node:worker_threads";
import { PieceIndex } from "../piece-index";
import { TEXT_MAX_TOKENS, URL_MAX_TOKENS, type Cyclade1NodeTextInput } from "../cyclade1-types";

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

function fp16ToFp32(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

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
  private pieceTable: PieceIndex | Map<string, number> = new Map();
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

  constructor(potionPackDir?: string, vocabFileName?: string) {
    if (!potionPackDir) return;
    const prunedFile = path.join(potionPackDir, 'potion101_vocab_32k.json');
    const compactFile = vocabFileName
      ? path.join(potionPackDir, vocabFileName)
      : (fs.existsSync(prunedFile) ? prunedFile : path.join(potionPackDir, 'potion101_vocab.json'));
    const tokFile = path.join(potionPackDir, 'tokenizer.json');
    const remapFile = path.join(potionPackDir, 'potion101_32k_remap.json');
    let maxCpLen = 1;
    let hasInternalMetaspace = false;

    const recordPiece = (piece: string) => {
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
        this.pieceTable = new PieceIndex(raw.packed_tsv ?? '', recordPiece);
        this.maxPieceCpLen = maxCpLen;
        this._loadedPack = this.pieceTable.size > 1000;
        this.canSplitByMetaspace = this._loadedPack && !hasInternalMetaspace && this.pieceTable.get('\u2581') !== undefined;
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
          const legacy = new Map<string, number>();
          this.pieceTable = legacy;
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
            const existing = legacy.get(piece);
            if (existing === undefined || scQ > -(existing >>> 15)) {
              legacy.set(piece, packed);
              recordPiece(piece);
            }
          }
          this.unkScoreQ = Math.round((minScore - 10) * 1000);
          this.maxPieceCpLen = maxCpLen;
          this._loadedPack = this.pieceTable.size > 1000;
          this.canSplitByMetaspace = this._loadedPack && !hasInternalMetaspace && this.pieceTable.get('\u2581') !== undefined;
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

  /** @internal Used only by the single-use vocabulary worker. */
  transferBuffers(): ArrayBuffer[] {
    return this.pieceTable instanceof PieceIndex ? this.pieceTable.buffers() : [];
  }

  /** @internal Build the large local index while native ORT initializes. */
  static prepare(dir: string | undefined, threads: number, vocabFileName?: string): Promise<Potion101JsTokenizer | undefined> {
    const targetFile = vocabFileName
      ? path.join(dir || '', vocabFileName)
      : (dir && fs.existsSync(path.join(dir, 'potion101_vocab_32k.json'))
          ? path.join(dir, 'potion101_vocab_32k.json')
          : path.join(dir || '', 'potion101_vocab.json'));
    // On macOS, os.freemem() reports only strictly unallocated Mach pages (excluding reclaimable
    // inactive/file-cache pages), which routinely sits below 512 MiB on healthy 16–64 GiB Macs.
    const lowMemory =
      os.totalmem() < 1024 * 1024 * 1024 ||
      (process.platform !== 'darwin' && os.freemem() < 512 * 1024 * 1024);
    if (!dir || threads < 2 || os.availableParallelism() < 4 || lowMemory ||
        typeof __dirname === 'undefined' || !fs.existsSync(targetFile)) {
      return Promise.resolve(undefined);
    }
    return new Promise<Potion101JsTokenizer | undefined>(resolve => {
      const entry = path.join(__dirname, '..', 'vocabulary-worker.js');
      if (!fs.existsSync(entry)) return resolve(undefined);
      const worker = new Worker(entry, { workerData: { dir, vocabFileName }, env: {}, execArgv: [] });
      const timer = setTimeout(() => {
        void worker.terminate().catch(() => {});
        resolve(undefined);
      }, 5000);
      timer.unref();
      worker.once('error', () => resolve(undefined));
      worker.once('exit', () => { clearTimeout(timer); resolve(undefined); });
      worker.once('message', (tokenizer: Potion101JsTokenizer) => {
        if (!tokenizer._loadedPack || !tokenizer.pieceTable) return resolve(undefined);
        // Structured clone retains typed arrays and maps but drops class prototypes.
        Object.setPrototypeOf(tokenizer.pieceTable, PieceIndex.prototype);
        Object.setPrototypeOf(tokenizer, Potion101JsTokenizer.prototype);
        resolve(tokenizer);
      });
    }).catch(() => undefined);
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
            // fs.readFileSync owns this buffer. A view keeps the matrix alive without a second 16 MiB allocation.
            const offset = raw.byteOffset + start;
            if (start < 0 || byteLen < 0 || byteLen % 2 !== 0) return;
            this.embF16 = offset % 2 === 0
              ? new Uint16Array(raw.buffer, offset, byteLen / 2)
              : new Uint16Array(Uint8Array.from(raw.subarray(start, start + byteLen)).buffer);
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
    this.pieceTable = new Map();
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
        const packed = this.pieceTable instanceof PieceIndex
          ? this.pieceTable.get(text, startOff, cpOffsets[j])
          : this.pieceTable.get(text.slice(startOff, cpOffsets[j]));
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
    const empty: readonly number[] = [];
    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      if (!nd) continue;
      const base = i * TEXT_MAX_TOKENS;

      const txt = nd.text || '';
      const ph = nd.placeholder || '';
      // Bit-exact anti-poisoning parity with `ml/train/tokenizer.py:encode_node_fields`:
      // mask slot 3 (`ariaLabel`) whenever visible text has >= 3 chars so hidden labels never poison slot 3!
      const aria = txt.trim().length >= 3 ? '' : (nd.ariaLabel || '');
      const val = nd.liveValue || nd.domName || '';

      // Dynamic 16-token packing (bit-exact with `ml/train/tokenizer.py:encode_node_fields`):
      // secondary slots reserve only what they actually use; `slot 1 (text)` expands up to 16 tokens!
      const toksPh = ph ? this.tokenizeStrCached(ph, 4) : empty;
      const toksAria = aria ? this.tokenizeStrCached(aria, 4) : empty;
      const toksVal = val ? this.tokenizeStrCached(val, 3) : empty;
      const secNeed = Math.min(4, toksPh.length) + Math.min(4, toksAria.length) + Math.min(3, toksVal.length);
      const textBudget = Math.max(10, TEXT_MAX_TOKENS - secNeed);
      const toksTxt = txt ? this.tokenizeStrCached(txt, Math.min(textBudget, TEXT_MAX_TOKENS)) : empty;

      let cursor = 0;
      const emit = (toks: readonly number[], slot: number, cap: number) => {
        if (cursor >= TEXT_MAX_TOKENS || toks.length === 0) return;
        const take = Math.min(toks.length, cap, TEXT_MAX_TOKENS - cursor);
        const slotBi = SLOT_BIGINT[slot];
        for (let j = 0; j < take; j++) {
          tokIds[base + cursor] = BigInt(toks[j]);
          slotIds[base + cursor] = slotBi;
          cursor += 1;
        }
      };

      emit(toksTxt, 1, textBudget);
      emit(toksPh, 2, 4);
      emit(toksAria, 3, 4);
      emit(toksVal, 4, 3);
    }
    return { tokIds, slotIds };
  }

  encodeUrlPath(url: string): BigInt64Array {
    const ids = new BigInt64Array(URL_MAX_TOKENS);
    if (!url) return ids;
    try {
      const parsed = new URL(url);
      let decodedPath = parsed.pathname || '';
      try { decodedPath = decodeURIComponent(decodedPath); } catch { /* keep raw if malformed % */ }
      const parts: string[] = [];
      for (const rawSeg of decodedPath.split(URL_SLUG_SPLIT_RE)) {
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

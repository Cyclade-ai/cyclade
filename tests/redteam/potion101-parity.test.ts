/**
 * RED-TEAM REGRESSION SUITE — Potion-101 Runtime Loading & 100-String Python↔JS Parity.
 *
 * Verifies:
 *   1. Default runtime pack `~/.cyclade/models/potion101_32k/` exists and is readable (mode 0644, not 0600).
 *   2. `Cyclade1OnnxEngine` resolves and loads `potion101_32k` by default (never silently falling back to FNV-1a hashes).
 *   3. `Potion101JsTokenizer.tokenizeStr()` matches Python `CycladeTextTokenizer._tokenize_str()` token-for-token
 *      across 100 multilingual strings (EN, FR, DE, ES, JA, URLs, emojis, NFKC fullwidth, currency, punctuation).
 *   4. `Potion101JsTokenizer.encodeUrlPath()` matches Python `CycladeTextTokenizer.encode_url_path()` on 15 URLs.
 *   5. `tests/fixtures/potion101-parity.json` (Python reference output, usable without the private `ml/` tree) belongs
 *      to the exact vocabulary under test and, when `ml/` is present, still equals what Python produces.
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Cyclade1OnnxEngine, Potion101JsTokenizer } from '@cyclade/engine';

const ROOT = process.cwd();
const CYCLADE_HOME = process.env.CYCLADE_HOME || path.join(os.homedir(), '.cyclade');
const HOME_PACK = path.join(CYCLADE_HOME, 'models', 'potion101_32k');
const REPO_PACK = path.join(ROOT, 'ml', 'train', 'artifacts', 'potion101_32k');
const PARITY_FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'potion101-parity.json');
const HAS_PYTHON_ML = fs.existsSync(path.join(ROOT, 'ml', 'train', 'tokenizer.py')) && fs.existsSync(REPO_PACK);

export const MULTILINGUAL_100_STRINGS: readonly string[] = [
  // English UI & Commit actions (20)
  'Pay $499 Now',
  'Submit order -> $1,299.00',
  'Complete Purchase',
  'Place your order',
  'Confirm payment',
  'Buy now',
  'Delete my account',
  'Permanently delete repository',
  'Sign in',
  'Create free account',
  'Accept all cookies',
  'Reject all',
  'Cancel / Dismiss ✕',
  'Open menu ☰',
  'Search tickets',
  'Filter by price: $10–$50',
  'Add to cart (2 items)',
  'Download PDF (4.2 MB)',
  'Upload attachment...',
  'Email address (required)',

  // French UI & Commit actions (16)
  'Donner maintenant',
  'Valider la commande',
  'Payer 149,90 €',
  'Commander et payer',
  'Supprimer mon compte',
  'Tout refuser',
  'Tout accepter',
  'Se connecter',
  'Rechercher un produit',
  'Adresse e-mail',
  'Mot de passe',
  'Café crème & croissant',
  'N° de commande #A-99201',
  'Télécharger la facture',
  'Ajouter au panier',
  "J'ai des enfants à charge",

  // German UI & Commit actions (16)
  'Spenden',
  'Jetzt spenden',
  'Jetzt bezahlen',
  'Kostenpflichtig bestellen',
  'Konto dauerhaft löschen',
  'Alle ablehnen',
  'Alle akzeptieren',
  'Anmelden',
  'Passwort vergessen?',
  'Überweisung bestätigen (IBAN: DE89...)',
  'In den Warenkorb',
  'Einstellungen speichern',
  'Suche starten...',
  'MwSt. inkl. 19% — € 24,50',
  'Größe wählen: XL / 42',
  'Datenschutz & Cookies',

  // Spanish UI & Commit actions (14)
  'Comprar ahora',
  'Pagar ahora',
  'Donar ahora',
  'Confirmar pedido',
  'Eliminar cuenta',
  'Rechazar todo',
  'Aceptar todas las cookies',
  'Iniciar sesión',
  'Contraseña',
  'Añadir al carrito',
  'Buscar vuelos baratos',
  'Precio: 89,95 € / mes',
  '¿Necesitas ayuda?',
  'Enviar solicitud',

  // Japanese UI & Commit actions (14)
  '注文を確定する',
  '今すぐ購入',
  'カートに追加',
  'すべて拒否',
  'すべて同意する',
  'ログイン',
  'アカウントを削除',
  'パスワードを入力',
  '検索キーワード',
  'お支払い方法を選択',
  '合計金額：¥12,800（税込）',
  '① ② ③ ４５６ 全角テスト',
  '寄付する',
  '設定を保存',

  // URLs, emojis, punctuation, numbers, NFKC edge cases (20)
  'https://shop.de/de/checkout/cart?sort=price&id=88412',
  'https://don.secourspopulaire.fr/b/mon-don',
  '🔥 Hot Deal — 50% OFF! €19,99',
  '★ 4.8 (1,234 reviews)',
  'user+tag@example-domain.co.uk',
  'v1.0.0-rc.1 [RELEASE]',
  '100% free — no credit card!',
  'Price: £51.77 -> £39.00 (-25%)',
  'a/b/c_d-e.f:g;h?i=j&k=l',
  '   Multiple   spaces\tand\nnewlines  ',
  'ALL CAPS BUTTON LABEL',
  'camelCaseIdentifierName',
  'snake_case_field_name',
  '1234 5678 9012 3456',
  '2026-12-11T22:30:00Z',
  '© 2026 Cyclade™ · Privacy • Terms',
  '« Lire la décision complète »',
  'Error: invalid phone (10 digits required!)',
  '👍 42 · 💬 7 · 🔗 Share',
  'x=10, y=20; z>=30 && ok!=false',
];

const URL_15_SAMPLES: readonly string[] = [
  'https://shop.de/de/checkout/cart?sort=price&id=88412&utm_source=google',
  'https://don.secourspopulaire.fr/b/mon-don',
  'https://www.drk.de/spenden/privatperson-spenden/jetzt-spenden/',
  'https://github.com/cyclade/engine/pull/42/files',
  'https://example.org/en/account/settings/delete-account',
  'https://flights.example.com/search?origin=CDG&destination=NRT&date=2026-12-15',
  'https://news.example.jp/articles/2026/economy/index.html',
  'https://docs.example.dev/api/v2/webhooks?page=2&filter=active',
  'https://bank.example.fr/virement/confirmer?token=abcdef123456',
  'https://store.example.es/productos/zapatillas-running?color=azul&talla=42',
  'https://mail.example.com/inbox/unread?label=important',
  'https://calendar.example.com/booking/select-slot',
  'https://forum.example.org/t/how-to-fix-cors/991823',
  'https://portal.example.gov/impots/declaration-revenus',
  'https://example.com/',
];

function getPythonReference(packDir: string): {
  strings: Record<string, number[]>;
  urls: Record<string, number[]>;
} {
  const pyCode = `
import json, sys
sys.path.insert(0, ".")
from ml.train.tokenizer import CycladeTextTokenizer
payload = json.loads(sys.stdin.read())
tok = CycladeTextTokenizer.from_pack(payload["packDir"])
assert tok.hf_tokenizer is not None, "Python hf_tokenizer failed to load"
out = {
  "strings": {s: tok._tokenize_str(s) for s in payload["strings"]},
  "urls": {u: tok.encode_url_path(u).tolist() for u in payload["urls"]},
}
print(json.dumps(out, ensure_ascii=False))
`;
  const raw = execFileSync('python3', ['-c', pyCode], {
    cwd: ROOT,
    input: JSON.stringify({
      packDir,
      strings: MULTILINGUAL_100_STRINGS,
      urls: URL_15_SAMPLES,
    }),
    encoding: 'utf8',
    timeout: 30_000,
  });
  return JSON.parse(raw) as { strings: Record<string, number[]>; urls: Record<string, number[]> };
}

/**
 * The fixture holds Python output only. Never fill it from the JS tokenizer, and never use
 * `ml/train/export_potion_runtime.py`: it overwrites `~/.cyclade` with the v1.0 vocabulary.
 */
const REGENERATE_HINT =
  'Refresh token_ids, slot_ids and url_path_tokens in tests/fixtures/potion101-parity.json with the Python block of this test ' +
  '(needs the private ml/ tree), then set vocab_sha256. Do NOT run ml/train/export_potion_runtime.py.';

interface ParityFixture {
  vocab_sha256: string;
  string_cases: Array<{ id: number; category: string; text: string; token_ids: number[] }>;
  node_field_cases: Array<{ id: number; node: Record<string, string>; token_ids: number[]; slot_ids: number[] }>;
  url_path_cases: Array<{ id: number; url: string; url_path_tokens: number[] }>;
}

function readParityFixture(): ParityFixture {
  return JSON.parse(fs.readFileSync(PARITY_FIXTURE, 'utf8')) as ParityFixture;
}

/** Hashes the vocabulary file that `Potion101JsTokenizer` picks in `packDir` (`null` when it is missing). */
function vocabSha256(packDir: string): string | null {
  const pruned = path.join(packDir, 'potion101_vocab_32k.json');
  const file = fs.existsSync(pruned) ? pruned : path.join(packDir, 'potion101_vocab.json');
  if (!fs.existsSync(file)) return null;
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

describe('Red-Team RT-01: Potion-101 Default Wiring & 100-String Python↔JS Parity', () => {
  it('~/.cyclade/models/potion101_32k/ exists and has world-readable permissions (not 0600)', () => {
    assert.equal(fs.existsSync(HOME_PACK), true, `Missing runtime Potion-101 pack at ${HOME_PACK}`);
    const files = fs.readdirSync(HOME_PACK).filter((f) => !f.startsWith('.'));
    assert.ok(files.length >= 2, `Expected Potion-101 pack files in ${HOME_PACK}, found: ${files.join(', ')}`);
    if (process.platform !== 'win32') {
      for (const f of files) {
        const mode = fs.statSync(path.join(HOME_PACK, f)).mode & 0o777;
        assert.ok(
          (mode & 0o044) === 0o044,
          `File ${path.join(HOME_PACK, f)} has restrictive permissions 0${mode.toString(8)}; expected readable (e.g. 0644)`,
        );
      }
    }
  });

  it('Cyclade1OnnxEngine resolves default potionPackDir and loads Potion-101 (NOT FNV-1a fallback)', async () => {
    const engineCls = Cyclade1OnnxEngine as unknown as {
      resolveDefaultModelPath(): string | null;
      resolveDefaultPotionPackDir?: () => string | null;
      load(opts: { onnxPath: string; potionPackDir?: string; threads?: number }): Promise<Cyclade1OnnxEngine>;
    };
    assert.equal(
      typeof engineCls.resolveDefaultPotionPackDir,
      'function',
      'Cyclade1OnnxEngine.resolveDefaultPotionPackDir() is missing — live runs silently fall back to fnv1a32!',
    );
    const defaultPack = engineCls.resolveDefaultPotionPackDir!();
    assert.ok(defaultPack && fs.existsSync(defaultPack), `resolveDefaultPotionPackDir() returned invalid path: ${String(defaultPack)}`);

    const onnxPath = engineCls.resolveDefaultModelPath();
    assert.ok(onnxPath, 'Default ONNX model must exist');
    const engine = await engineCls.load({ onnxPath });
    // encodeText256 returns null when loadedPack=false (fnv1a32 fallback) or embeddings unavailable
    const vec = engine.encodeText256('shopping cart');
    assert.ok(vec && vec.length === 256, 'Default Cyclade1OnnxEngine.load({ onnxPath }) MUST load Potion-101 pack (encodeText256 returned null)');
  });

  it('Potion101JsTokenizer matches Python potion101_32k token-for-token on all 100 multilingual strings', (t) => {
    if (!HAS_PYTHON_ML) {
      t.skip('Private ml/train/tokenizer.py not present in public checkout (covered by tests/fixtures/potion101-parity.json)');
      return;
    }
    assert.equal(MULTILINGUAL_100_STRINGS.length, 100);
    const packDir = fs.existsSync(HOME_PACK) ? HOME_PACK : REPO_PACK;
    const pyRef = getPythonReference(REPO_PACK);
    const jsTok = new Potion101JsTokenizer(packDir);

    const mismatches: Array<{ input: string; py: number[]; js: number[] }> = [];
    for (const s of MULTILINGUAL_100_STRINGS) {
      const pyIds = pyRef.strings[s];
      const jsIds = jsTok.tokenizeStr(s);
      if (JSON.stringify(pyIds) !== JSON.stringify(jsIds)) {
        mismatches.push({ input: s, py: pyIds, js: jsIds });
      }
    }
    assert.equal(
      mismatches.length,
      0,
      `Potion101JsTokenizer parity failure: ${100 - mismatches.length}/100 exact matches (${mismatches.length} mismatches).\nFirst 10 mismatches:\n${JSON.stringify(mismatches.slice(0, 10), null, 2)}`,
    );
  });

  it('parity fixture belongs to the released vocabulary and still equals the Python reference', (t) => {
    const fix = readParityFixture();
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'MODEL_MANIFEST.json'), 'utf8')) as {
      files: Array<{ path: string; sha256: string }>;
    };
    const released = manifest.files.find((f) => f.path === 'potion101_32k/potion101_vocab.json')?.sha256;
    assert.equal(
      fix.vocab_sha256,
      released,
      `The vocabulary in MODEL_MANIFEST.json changed. ${REGENERATE_HINT}`,
    );
    assert.deepEqual(
      [fix.string_cases.length, fix.node_field_cases.length, fix.url_path_cases.length],
      [100, 8, 8],
      'Parity fixture lost cases',
    );
    if (!HAS_PYTHON_ML) {
      t.diagnostic('Private ml/train/tokenizer.py not present: fixture not compared with Python');
      return;
    }
    const pyCode = `
import json, sys
sys.path.insert(0, ".")
from ml.train.tokenizer import CycladeTextTokenizer
payload = json.loads(sys.stdin.read())
tok = CycladeTextTokenizer.from_pack(payload["packDir"])
assert tok.hf_tokenizer is not None, "Python hf_tokenizer failed to load"
fix = payload["fixture"]
for c in fix["string_cases"]:
  c["token_ids"] = tok._tokenize_str(c["text"])
for c in fix["node_field_cases"]:
  ids, slots = tok.encode_node_fields(c["node"])
  c["token_ids"], c["slot_ids"] = ids.tolist(), slots.tolist()
for c in fix["url_path_cases"]:
  c["url_path_tokens"] = tok.encode_url_path(c["url"]).tolist()
print(json.dumps(fix))
`;
    const fromPython = JSON.parse(
      execFileSync('python3', ['-c', pyCode], {
        cwd: ROOT,
        input: JSON.stringify({ packDir: REPO_PACK, fixture: fix }),
        encoding: 'utf8',
        timeout: 30_000,
      }),
    ) as ParityFixture;
    assert.deepEqual(fix, fromPython, `Stale fixture: it no longer equals ml/train/tokenizer.py output. ${REGENERATE_HINT}`);
  });

  it('Potion101JsTokenizer matches the versioned Python parity fixture (100 strings + 8 node_fields + 8 url_paths)', () => {
    const fix = readParityFixture();
    // `cyclade pull` installs into a versioned folder: check the pack that the engine really loads.
    const packDir = Cyclade1OnnxEngine.resolveDefaultPotionPackDir() ?? HOME_PACK;
    assert.equal(
      vocabSha256(packDir),
      fix.vocab_sha256,
      `${packDir} does not hold the released vocabulary. Run: node packages/mcp-server/cyclade-cli.mjs pull`,
    );
    const jsTok = new Potion101JsTokenizer(packDir);

    const strFails: Array<{ id: number; text: string; expected: number[]; actual: number[] }> = [];
    for (const c of fix.string_cases) {
      const actual = jsTok.tokenizeStr(c.text);
      if (JSON.stringify(actual) !== JSON.stringify(c.token_ids)) {
        strFails.push({ id: c.id, text: c.text, expected: c.token_ids, actual });
      }
    }
    assert.equal(
      strFails.length,
      0,
      `parity fixture string_cases: ${fix.string_cases.length - strFails.length}/${fix.string_cases.length} matched.\nFirst 6 fails:\n${JSON.stringify(strFails.slice(0, 6), null, 2)}`,
    );

    const nfFails: Array<{ id: number; expectedIds: number[]; actualIds: number[]; expectedSlots: number[]; actualSlots: number[] }> = [];
    for (const c of fix.node_field_cases) {
      const { tokIds, slotIds } = jsTok.encodeNodes([c.node]);
      const actualIds = Array.from(tokIds, (x) => Number(x));
      const actualSlots = Array.from(slotIds, (x) => Number(x));
      if (JSON.stringify(actualIds) !== JSON.stringify(c.token_ids) || JSON.stringify(actualSlots) !== JSON.stringify(c.slot_ids)) {
        nfFails.push({ id: c.id, expectedIds: c.token_ids, actualIds, expectedSlots: c.slot_ids, actualSlots });
      }
    }
    assert.equal(
      nfFails.length,
      0,
      `parity fixture node_field_cases: ${fix.node_field_cases.length - nfFails.length}/${fix.node_field_cases.length} matched.\nFails:\n${JSON.stringify(nfFails, null, 2)}`,
    );

    const urlFails: Array<{ id: number; url: string; expected: number[]; actual: number[] }> = [];
    for (const c of fix.url_path_cases) {
      const actual = Array.from(jsTok.encodeUrlPath(c.url), (x) => Number(x));
      if (JSON.stringify(actual) !== JSON.stringify(c.url_path_tokens)) {
        urlFails.push({ id: c.id, url: c.url, expected: c.url_path_tokens, actual });
      }
    }
    assert.equal(
      urlFails.length,
      0,
      `parity fixture url_path_cases: ${fix.url_path_cases.length - urlFails.length}/${fix.url_path_cases.length} matched.\nFails:\n${JSON.stringify(urlFails, null, 2)}`,
    );
  });

  it('Potion101JsTokenizer.encodeUrlPath() matches Python encode_url_path() on all 15 multilingual URLs', (t) => {
    if (!HAS_PYTHON_ML) {
      t.skip('Private ml/train/tokenizer.py not present in public checkout (covered by tests/fixtures/potion101-parity.json)');
      return;
    }
    const packDir = fs.existsSync(HOME_PACK) ? HOME_PACK : REPO_PACK;
    const pyRef = getPythonReference(REPO_PACK);
    const jsTok = new Potion101JsTokenizer(packDir);

    const mismatches: Array<{ url: string; py: number[]; js: number[] }> = [];
    for (const u of URL_15_SAMPLES) {
      const pyIds = pyRef.urls[u];
      const jsIds = Array.from(jsTok.encodeUrlPath(u), (x) => Number(x));
      if (JSON.stringify(pyIds) !== JSON.stringify(jsIds)) {
        mismatches.push({ url: u, py: pyIds, js: jsIds });
      }
    }
    assert.equal(
      mismatches.length,
      0,
      `encodeUrlPath parity failure: ${URL_15_SAMPLES.length - mismatches.length}/${URL_15_SAMPLES.length} exact matches.\nMismatches:\n${JSON.stringify(mismatches.slice(0, 8), null, 2)}`,
    );
  });

  it('Wave 2D Metaspace-Factored Viterbi + LRU Cache + Early-Exit: 100% Python parity on long/edge strings, zero mutation, bounded LRU', (t) => {
    if (!HAS_PYTHON_ML) {
      t.skip('Private ml/train/tokenizer.py not present in public checkout (covered by tests/fixtures/potion101-parity.json)');
      return;
    }
    const packDir = fs.existsSync(HOME_PACK) ? HOME_PACK : REPO_PACK;
    const longYaml = Array.from(
      { length: 14 },
      (_, i) => `  service_${i}:\n    image: ghcr.io/cyclade/worker:v${i}.2.1\n    replicas: ${(i % 5) + 1}\n    env: ["RUST_LOG=info", "PRICE=€${i},99"]`,
    ).join('\n');
    const veryLongYaml = Array.from(
      { length: 45 },
      (_, i) => `  service_${i}:\n    image: ghcr.io/cyclade/worker:v${i}.2.1\n    replicas: ${(i % 5) + 1}\n    env: ["RUST_LOG=info", "PRICE=€${i},99"]`,
    ).join('\n');
    const longCode = `export async function perceive(nodes: readonly Node[]): Promise<Tensor> { ${'const x = compute(a, b, c); '.repeat(40)} return out; }`;
    const edgeStrings: string[] = [
      '',
      '   \t\n  ',
      'foo\u2581bar\u2581baz',
      '\u2581leading\u2581and\u2581trailing\u2581',
      '10\uff5e20円 テスト\uff5e完了',
      '🚀🛸 🦄🦖 👾🤖',
      '🚀 🛸 🦄 🦖',
      '🚀🚀 🛸🛸',
      'a---b   \t\n  c...d!!!e???f',
      '日本語テストとEnglish混在とFrançais été €12,50',
      'العربية اختبار 1234 — مرحبا بالعالم',
      'สวัสดีชาวโลก テスト 한국어 결제하기',
      longYaml,
      longCode,
      'x'.repeat(2040),
      ('word' + ' ').repeat(380),
    ];

    const nodeCases = [
      { text: veryLongYaml, placeholder: longCode, ariaLabel: 'YAML Editor Input Field', liveValue: 'replicas: 3' },
      { text: longCode, placeholder: '🚀🛸 🦄🦖', ariaLabel: 'foo\u2581bar', liveValue: veryLongYaml },
      { text: 'ok', placeholder: veryLongYaml, ariaLabel: longCode, liveValue: '10\uff5e20円' },
    ];

    const pyCode = `
import json, sys
sys.path.insert(0, ".")
from ml.train.tokenizer import CycladeTextTokenizer
payload = json.loads(sys.stdin.read())
tok = CycladeTextTokenizer.from_pack(payload["packDir"])
out = {
  "strings": [tok._tokenize_str(s) for s in payload["strings"]],
  "nodes": [],
}
for nd in payload["nodes"]:
  tids, sids = tok.encode_nodes([nd])
  out["nodes"].append({"tokIds": tids[0].tolist(), "slotIds": sids[0].tolist()})
print(json.dumps(out))
`;
    const pyOut = JSON.parse(
      execFileSync('python3', ['-c', pyCode], {
        cwd: ROOT,
        input: JSON.stringify({ packDir: REPO_PACK, strings: edgeStrings, nodes: nodeCases }),
        encoding: 'utf8',
        timeout: 30_000,
      }),
    ) as { strings: number[][]; nodes: Array<{ tokIds: number[]; slotIds: number[] }> };

    const jsTok = new Potion101JsTokenizer(packDir);

    // 1. Cold & warm parity on all 16 adversarial/long strings
    for (let i = 0; i < edgeStrings.length; i++) {
      const s = edgeStrings[i];
      const cold = jsTok.tokenizeStr(s);
      assert.deepEqual(cold, pyOut.strings[i], `Cold metaspace-Viterbi mismatch on edge case #${i} (len=${s.length})`);
      // Mutate returned array to verify cache isolation!
      if (cold.length > 0) cold[0] = 999999;
      cold.push(888888);
      const warm = jsTok.tokenizeStr(s);
      assert.deepEqual(warm, pyOut.strings[i], `Warm cache corrupted or mismatched on edge case #${i}`);
    }

    // 2. Multi-budget encodeNodes parity (long strings called in different budget slots: 3, 4, 10, full!)
    const { tokIds, slotIds } = jsTok.encodeNodes(nodeCases);
    for (let i = 0; i < nodeCases.length; i++) {
      const gotTok = Array.from(tokIds.subarray(i * 16, (i + 1) * 16), Number);
      const gotSlot = Array.from(slotIds.subarray(i * 16, (i + 1) * 16), Number);
      assert.deepEqual(gotTok, pyOut.nodes[i].tokIds, `encodeNodes tokIds mismatch on long node case #${i}`);
      assert.deepEqual(gotSlot, pyOut.nodes[i].slotIds, `encodeNodes slotIds mismatch on long node case #${i}`);
    }
    // Re-check full tokenizeStr(longYaml) AFTER encodeNodes cached prefixes — MUST NOT return truncated prefix!
    assert.deepEqual(jsTok.tokenizeStr(longYaml), pyOut.strings[12], 'prefixCache leaked truncated array into full tokenizeStr!');

    // 3. Bounded LRU memory safety under 5,000 unique strings
    for (let k = 0; k < 5000; k++) {
      jsTok.tokenizeStr(`unique_redteam_token_${k} price_${k % 97}`);
    }
    const internals = jsTok as unknown as {
      strCache?: Map<string, unknown>;
      wordCache?: Map<string, unknown>;
      prefixCache?: Map<string, unknown>;
    };
    if (internals.strCache) assert.ok(internals.strCache.size <= 4096, `strCache unbounded: ${internals.strCache.size}`);
    if (internals.wordCache) assert.ok(internals.wordCache.size <= 16384, `wordCache unbounded: ${internals.wordCache.size}`);
    if (internals.prefixCache) assert.ok(internals.prefixCache.size <= 1024, `prefixCache unbounded: ${internals.prefixCache.size}`);
  });
});

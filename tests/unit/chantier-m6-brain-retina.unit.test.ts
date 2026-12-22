import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CANONICAL_CYCLADE1_ONNX_SHA256,
  CANONICAL_ICON_PROTOTYPES_SHA256,
  Cyclade1OnnxEngine as PublicCyclade1OnnxEngine,
  Potion101JsTokenizer as PublicPotion101JsTokenizer,
  suggestedEnablers,
  type Cyclade1InferInput,
} from '@cyclade/engine';
import { suggestedEnablers as handsSuggestedEnablers } from '@cyclade/engine/hands';
import {
  UNIVERSAL_ICON_CONCEPTS,
  type Cyclade1OnnxEngine,
} from '../../packages/engine/src/brain/cyclade1';
import { checkIconSuggestions } from '../../packages/engine/src/brain/icon-evidence';
import {
  checkTitles,
  dimmedActions,
  foldedLabels,
  tileChecks,
  unrenderedFields,
} from '../../packages/engine/src/retina/control-identity';
import { getAtomEvidence, getFrameEvidence } from '../../packages/engine/src/retina/evidence-store';
import { modalScope } from '../../packages/engine/src/retina/modal-scope';
import { attestCaption, matchesCaption, registerCaption } from '../../packages/engine/src/retina/rendered-text';
import type { ChampPhysique } from '../../packages/engine/src/retina/physics-types';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';

const REPO_ROOT = path.resolve(__dirname, '../..');
const ENGINE_SRC = path.join(REPO_ROOT, 'packages', 'engine', 'src');

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTsFiles(full, out);
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(path.relative(ENGINE_SRC, full));
    }
  }
  return out;
}

test('Chantier M6: 0-cycle DAG, zero cross-layer inversions, and < 1,000 LOC in brain/retina', () => {
  const files = walkTsFiles(ENGINE_SRC);
  const fileSet = new Set(files);
  const resolveImport = (from: string, spec: string): string | null => {
    if (!spec.startsWith('.')) return null;
    const base = path.normalize(path.join(path.dirname(from), spec));
    for (const cand of [`${base}.ts`, path.join(base, 'index.ts'), base]) {
      if (fileSet.has(cand)) return cand;
    }
    return null;
  };

  const adj = new Map<string, string[]>();
  const forbidden: Array<[string, string]> = [
    ['retina/', 'brain/'],
    ['retina/', 'commit-gate/'],
    ['retina/', 'hands/'],
    ['retina/', 'lens/'],
    ['retina/', 'browser/'],
    ['retina/', 'webmcp/'],
    ['brain/', 'commit-gate/'],
    ['brain/', 'hands/'],
    ['brain/', 'lens/'],
    ['brain/', 'browser/'],
    ['brain/', 'webmcp/'],
    ['commit-gate/', 'browser/action-reviews.ts'],
    ['hands/', 'browser/action-reviews.ts'],
  ];
  const violations: string[] = [];
  const oversized: string[] = [];

  for (const f of files) {
    const src = fs.readFileSync(path.join(ENGINE_SRC, f), 'utf8');
    if (f.startsWith('retina/') || f.startsWith('brain/')) {
      const lc = src.split('\n').length;
      if (lc >= 1000) oversized.push(`${f}:${lc}`);
    }
    const deps = new Set<string>();
    for (const m of src.matchAll(/(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]/g)) {
      const target = resolveImport(f, m[1]);
      if (target && target !== f) {
        deps.add(target);
        for (const [srcPrefix, dstPrefix] of forbidden) {
          if (f.startsWith(srcPrefix) && target.startsWith(dstPrefix)) {
            violations.push(`${f} -> ${target}`);
          }
        }
      }
    }
    adj.set(f, [...deps]);
  }

  // Tarjan strongly connected components across the entire @cyclade/engine source graph
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];
  const strongConnect = (v: string) => {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }
    if (lowlink.get(v) === indices.get(v)) {
      const comp: string[] = [];
      for (;;) {
        const w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length > 1) sccs.push(comp.sort());
    }
  };
  for (const f of files) if (!indices.has(f)) strongConnect(f);

  assert.deepEqual(sccs, [], `Expected 0 import cycles in @cyclade/engine, found: ${JSON.stringify(sccs)}`);
  assert.deepEqual(violations, [], `Found forbidden cross-layer imports: ${violations.join(', ')}`);
  assert.deepEqual(oversized, [], `Found oversized brain/retina files >= 1000 LOC: ${oversized.join(', ')}`);
});

test('Chantier M6: evidence-store consolidates control-identity, modal-scope, and rendered-text into 2 WeakMaps', () => {
  const controlIdentitySrc = fs.readFileSync(path.join(ENGINE_SRC, 'retina', 'control-identity.ts'), 'utf8');
  assert.doesNotMatch(controlIdentitySrc, /new Weak(?:Map|Set)\s*</, 'control-identity.ts must delegate to evidence-store.ts');

  const atom = makeBaseAtom(0, {
    tag: 'BUTTON',
    texte: 'Save',
    docRect: [10, 10, 80, 32],
    isNativeButton: true,
    inViewport: true,
  });
  assert.equal(getAtomEvidence(atom), undefined);
  assert.equal(checkTitles.has(atom), false);
  assert.equal(tileChecks.has(atom), false);

  // Explicit null must be distinct from absent (`has() === true`, `get() === null`)
  checkTitles.set(atom, null);
  assert.equal(checkTitles.has(atom), true);
  assert.equal(checkTitles.get(atom), null);
  assert.equal(getAtomEvidence(atom)?.checkTitle, null);

  tileChecks.set(atom, 42);
  dimmedActions.add(atom);
  foldedLabels.set(atom, 'Visible Label');
  assert.equal(tileChecks.get(atom), 42);
  assert.equal(dimmedActions.has(atom), true);
  assert.equal(foldedLabels.get(atom), 'Visible Label');
  assert.equal(getAtomEvidence(atom)?.dimmedActions, true);
  assert.equal(getAtomEvidence(atom)?.foldedLabel, 'Visible Label');

  // Rendered caption stored in the same AtomEvidence record
  registerCaption(atom, 1, 'Save', undefined, () => true);
  assert.equal(matchesCaption(atom, 'button'), false);
  attestCaption(atom);
  assert.equal(matchesCaption(atom, 'button'), true);
  assert.equal(getAtomEvidence(atom)?.renderedCaption?.painted, true);

  // Deleting a field removes has() ownership cleanly
  assert.equal(checkTitles.delete(atom), true);
  assert.equal(checkTitles.has(atom), false);
  assert.equal(dimmedActions.delete(atom), true);
  assert.equal(dimmedActions.has(atom), false);

  // Frame-level evidence consolidated into FrameEvidence
  const champ = {
    vw: 1280, vh: 800, scrollX: 0, scrollY: 0, docWidth: 1280, docHeight: 800,
    pageBg: [255, 255, 255, 1], atomes: [atom], boites: [], scrim: null, plansZ: [0], dureeMs: 1,
  } as ChampPhysique;
  assert.equal(getFrameEvidence(champ), undefined);
  unrenderedFields.set(champ, new Map([[10, 1]]));
  modalScope.set(champ, new Set([100]));
  assert.equal(unrenderedFields.get(champ)?.get(10), 1);
  assert.equal(modalScope.get(champ)?.has(100), true);
  assert.equal(getFrameEvidence(champ)?.unrenderedFields?.get(10), 1);
  assert.equal(getFrameEvidence(champ)?.modalScope?.has(100), true);
});

test('Chantier M6: UNIVERSAL_ICON_CONCEPTS synced to 81 concepts & icon_prototypes.json SHA-256 verified fail-closed', async (t) => {
  assert.equal(UNIVERSAL_ICON_CONCEPTS.length, 81);
  const keys = UNIVERSAL_ICON_CONCEPTS.map(([k]) => k);
  assert.equal(new Set(keys).size, 81, 'Duplicate concept key in UNIVERSAL_ICON_CONCEPTS');

  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'MODEL_MANIFEST.json'), 'utf8')) as {
    files: Array<{ path: string; sha256: string }>;
  };
  const iconEntry = manifest.files.find((f) => f.path === 'icon_prototypes.json');
  assert.ok(iconEntry, 'MODEL_MANIFEST.json must include icon_prototypes.json');
  assert.equal(CANONICAL_ICON_PROTOTYPES_SHA256, iconEntry.sha256);

  const modelPath = PublicCyclade1OnnxEngine.resolveDefaultModelPath();
  if (modelPath) {
    const protoPath = path.join(path.dirname(modelPath), 'icon_prototypes.json');
    if (fs.existsSync(protoPath)) {
      const proto = JSON.parse(fs.readFileSync(protoPath, 'utf8')) as { concepts: Record<string, number[]> };
      assert.deepEqual(
        Object.keys(proto.concepts).sort(),
        [...keys].sort(),
        'UNIVERSAL_ICON_CONCEPTS must match icon_prototypes.json 1:1',
      );
    }

    // Fail-closed test 1: tampered sibling icon_prototypes.json next to canonical ONNX MUST throw
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-m6-icon-sha-'));
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const linkModel = path.join(tmpDir, 'cyclade-1-int8.onnx');
    fs.symlinkSync(modelPath, linkModel);
    const tamperedJson = JSON.stringify({ dim: 256, concepts: { evil_pwn: new Array(256).fill(0.5) } });
    const tamperedSha = require('node:crypto').createHash('sha256').update(tamperedJson).digest('hex');
    fs.writeFileSync(path.join(tmpDir, 'icon_prototypes.json'), tamperedJson);
    await assert.rejects(
      PublicCyclade1OnnxEngine.load({ onnxPath: linkModel, verifyIntegrity: true }),
      /icon_prototypes\.json integrity mismatch/,
    );

    // Fail-closed test 2: unsigned local manifest.json MUST NOT override canonical icon_prototypes pin
    fs.writeFileSync(
      path.join(tmpDir, 'manifest.json'),
      JSON.stringify({
        files: [
          { path: 'cyclade-1-int8.onnx', sha256: CANONICAL_CYCLADE1_ONNX_SHA256 },
          { path: 'icon_prototypes.json', sha256: tamperedSha },
        ],
      }),
    );
    await assert.rejects(
      PublicCyclade1OnnxEngine.load({ onnxPath: linkModel, verifyIntegrity: true }),
      /icon_prototypes\.json integrity mismatch/,
    );

    // Fail-closed test 3: explicit expectedIconPrototypesSha256 validated even when icon_prototypes.json is absent
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-m6-icon-absent-'));
    t.after(() => fs.rmSync(emptyDir, { recursive: true, force: true }));
    const linkModel2 = path.join(emptyDir, 'cyclade-1-int8.onnx');
    fs.symlinkSync(modelPath, linkModel2);
    await assert.rejects(
      PublicCyclade1OnnxEngine.load({ onnxPath: linkModel2, verifyIntegrity: true, expectedIconPrototypesSha256: 'NOT_HEX' }),
      /invalid expectedIconPrototypesSha256/,
    );
    await assert.rejects(
      PublicCyclade1OnnxEngine.load({ onnxPath: linkModel2, verifyIntegrity: true, expectedIconPrototypesSha256: 'a'.repeat(64) }),
      /icon_prototypes\.json missing/,
    );

    // Fail-closed test 4: TOCTOU defense — dropping tampered icon_prototypes.json AFTER load() MUST NOT be read lazily
    const engineNoProto = await PublicCyclade1OnnxEngine.load({ onnxPath: linkModel2, verifyIntegrity: true });
    t.after(() => engineNoProto.dispose());
    fs.writeFileSync(path.join(emptyDir, 'icon_prototypes.json'), tamperedJson);
    assert.equal(engineNoProto.iconQueryConcept('evil_pwn'), null, 'Post-load dropped icon_prototypes.json must never load');

    // Fail-closed test 5: non-canonical custom model + verifyIntegrity:true MUST reject unpinned sibling icon_prototypes.json
    const customDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-m6-icon-custom-'));
    t.after(() => fs.rmSync(customDir, { recursive: true, force: true }));
    const customModel = path.join(customDir, 'custom-model.onnx');
    const customBytes = Buffer.from('non-canonical-custom-model-bytes');
    const customSha = require('node:crypto').createHash('sha256').update(customBytes).digest('hex');
    fs.writeFileSync(customModel, customBytes);
    fs.writeFileSync(path.join(customDir, 'icon_prototypes.json'), tamperedJson);
    await assert.rejects(
      PublicCyclade1OnnxEngine.load({
        onnxPath: customModel,
        verifyIntegrity: true,
        expectedSha256: customSha,
      }),
      /icon_prototypes\.json integrity check failed: missing manifest\.json entry/,
    );

    // Fail-closed test 6: malformed icon_prototypes.json entry in manifest.json MUST throw
    const badManifestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-m6-icon-badmanifest-'));
    t.after(() => fs.rmSync(badManifestDir, { recursive: true, force: true }));
    const badManifestModel = path.join(badManifestDir, 'custom-model.onnx');
    fs.writeFileSync(badManifestModel, customBytes);
    fs.writeFileSync(
      path.join(badManifestDir, 'manifest.json'),
      JSON.stringify({
        files: [
          { path: 'custom-model.onnx', sha256: customSha },
          { path: 'icon_prototypes.json', sha256: 'not-a-sha256' },
        ],
      }),
    );
    await assert.rejects(
      PublicCyclade1OnnxEngine.load({ onnxPath: badManifestModel, verifyIntegrity: true }),
      /invalid sha256 entry for "icon_prototypes\.json"/,
    );
  }

  // Worker path & default potion pack resolution after brain/cyclade1/ move
  const potionDir = PublicCyclade1OnnxEngine.resolveDefaultPotionPackDir();
  if (potionDir) {
    const workerTok = await PublicPotion101JsTokenizer.prepare(potionDir, 4);
    assert.ok(workerTok && workerTok.isLoaded, 'Potion101JsTokenizer.prepare() must locate ../vocabulary-worker.js');
    workerTok.dispose();
  }
});

test('Chantier M6: checkIconSuggestions is tag-agnostic while preserving dual-polarity consensus', async () => {
  const menuItemIcon = makeBaseAtom(0, {
    tag: 'DIV',
    roleAttr: 'menuitem',
    texte: '',
    isNativeButton: false,
    isNativeLink: false,
    isClickable: true,
    cursorPointer: true,
    inViewport: true,
    docRect: [10, 10, 36, 36],
  });
  const spanIcon = makeBaseAtom(1, {
    tag: 'SPAN',
    roleAttr: '',
    texte: '',
    isNativeButton: false,
    isNativeLink: false,
    isClickable: true,
    hasListener: true,
    inViewport: true,
    docRect: [60, 10, 32, 32],
  });
  const sliderThumb = makeBaseAtom(2, {
    tag: 'DIV',
    roleAttr: 'slider',
    texte: '',
    isClickable: true,
    cursorPointer: true,
    inViewport: true,
    docRect: [110, 10, 20, 20],
  });
  const decorativeImg = makeBaseAtom(3, {
    tag: 'IMG',
    roleAttr: '',
    texte: '',
    isNativeButton: false,
    isNativeLink: false,
    isClickable: false,
    cursorPointer: false,
    hasListener: false,
    pointerNone: true,
    inViewport: true,
    docRect: [150, 10, 32, 32],
  });
  const nodes = [
    makeNode(0, menuItemIcon, { role40: 'ICON_BUTTON', iconConcept: 'search', iconScore: 0.72, iconConsistent: false }),
    makeNode(1, spanIcon, { role40: 'ICON_BUTTON', iconConcept: 'settings', iconScore: 0.68, iconConsistent: false }),
    makeNode(2, sliderThumb, { role40: 'ICON_BUTTON', interactive: true, iconConcept: 'add', iconScore: 0.85, iconConsistent: false }),
    makeNode(3, decorativeImg, { role40: 'ICON_BUTTON', interactive: true, iconConcept: 'search', iconScore: 0.88, iconConsistent: false }),
  ];
  const { perception } = makeSyntheticWorld(nodes);
  const embeddings = new Float32Array(4 * 256);
  embeddings[0] = 1;
  embeddings[257] = 1;
  embeddings[514] = 1;
  embeddings[771] = 1;

  // Alternate polarity agrees on nodes 0, 2, 3; disagrees on node 1 ('bookmark' != 'settings')
  const engine = {
    infer: async () => ({ iconAlign256: embeddings, inferMs: 1 }),
    classifyIcon256: (_: unknown, idx: number) =>
      idx === 1 ? { concept: 'bookmark', score: 0.65 } : { concept: nodes[idx].iconConcept!, score: 0.75 },
  } as unknown as Cyclade1OnnxEngine;

  const input = {
    cropPixels: new Float32Array(4 * 3 * 32 * 32),
    nodeToCropSlot: new Int32Array([1, 2, 3, 4]),
  } as Cyclade1InferInput;

  await checkIconSuggestions(engine, input, perception, null, nodes, () => '');
  assert.equal(nodes[0].iconConsistent, true, 'Tag-agnostic <div role="menuitem"> icon must pass dual-polarity agreement');
  assert.equal(nodes[1].iconConsistent, false, 'Tag-agnostic clickable <span> icon must still fail on polarity disagreement');
  assert.equal(nodes[2].iconConsistent, false, 'ARIA form control role="slider" must never become an icon suggestion');
  assert.equal(nodes[3].iconConsistent, false, 'Non-clickable pointer-events:none decorative image must never become an icon suggestion');
});

test('Chantier M6: suggestedEnablers lives in commit-gate/hands and filters commit-gated enablers', () => {
  assert.equal(suggestedEnablers, handsSuggestedEnablers);
  const safeCheck = makeNode(
    0,
    makeBaseAtom(0, { tag: 'INPUT', inputType: 'checkbox', isNativeCheckRadio: true, texte: 'Accept terms', docRect: [10, 10, 20, 20], inViewport: true }),
    { role40: 'CHECKBOX_SWITCH', interactive: true },
  );
  const commitAtom = makeBaseAtom(1, { tag: 'BUTTON', isNativeButton: true, texte: 'Pay $50 Now', docRect: [10, 50, 140, 36], inViewport: true });
  const commitBtn = makeNode(
    1,
    commitAtom,
    { role40: 'COMMIT_CTA', interactive: true, guard: { ...makeNode(1, commitAtom).guard, requiresConfirmation: true, pCommitAction: 0.9, pCommitCta: 0.9 } },
  );
  const target = makeNode(
    2,
    makeBaseAtom(2, { tag: 'BUTTON', isNativeButton: true, texte: 'Continue', docRect: [10, 100, 120, 36], disabled: true, inViewport: true }),
    { role40: 'PRIMARY_CTA', interactive: true },
  );
  const world = makeSyntheticWorld([safeCheck, commitBtn, target]);
  world.edges.enables.set(0, [2]);
  world.edges.enables.set(1, [2]);
  world.edges.unlockedBy.set(2, [0, 1]);

  assert.deepEqual(suggestedEnablers(world, 2), [0], 'Only non-commit-gated enablers may be suggested');
});

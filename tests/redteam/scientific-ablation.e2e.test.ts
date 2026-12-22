/**
 * SCIENTIFIC ABLATION HARNESS — `Full Cyclade-1 (real potion101_32k)` vs `No-Potion (FNV-1a)` vs `Zeroed/Ablated`.
 *
 * Captures IDENTICAL live Chromium `RetinaFrame`s once per scenario and runs all 3 engines head-to-head
 * on 5 quantitative dimensions so every claim about `Cyclade-1`'s neural value is backed by hard numbers:
 *   A. `.webmcp` Anchor 128-D Cross-Refactor & Cross-Language Self-Healing (Top-1 accuracy + margin)
 *   B. Multilingual Commit Gate (`evaluateCausalGuard` pure neural F1 & Recall across EN/FR/DE/ES/JA)
 *   C. `T4B` CrossTimeMagno Temporal Delta (`t-1 -> t` detection of FIELD_FILLED, ERROR_APPEARED, ERROR_CLEARED, NODE_REVEALED, STATE_UNLOCKED)
 *   D. Zero-Shot Multilingual `icon256` (pure SVG zero-text icons w/ real 32×32 foveal crops)
 *   E. Multi-Archetype Page Perception (`scene12`, `role40`, `state12.disabledVisual`, `edge10.ERROR_OF_CONTROL`)
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CycladeBrowser,
  Cyclade1OnnxEngine,
  captureRetinaFrame,
  perceiveCycladeWorld,
  buildSemanticAnchorFromNode,
  resolveSemanticAnchor,
  evaluateCausalGuard,
  evaluateEffectiveCommitGuard,
  projectWorldTo1D,
  type Cyclade1InferInput,
  type Cyclade1Perception,
  type CycladeWorld,
} from '@cyclade/engine';

type EngineMode = 'ZEROED' | 'NO_POTION' | 'FULL';

/** Wraps a Cyclade1OnnxEngine interface returning uniform/zeroed tensors (pure Retina/DOM heuristics baseline). */
function createZeroedEngine(): Cyclade1OnnxEngine {
  const stub = {
    modelPath: 'ablated://zeroed',
    encodeText256: () => null,
    classifyIcon256: () => null,
    findBestIcons256: () => [],
    async infer(inp: Cyclade1InferInput): Promise<Cyclade1Perception> {
      const n = Math.max(0, inp.numNodes);
      const e = Math.max(0, inp.edgeSrc.length);
      const role40Probs = new Float32Array(n * 40).fill(1 / 40);
      const scene12Probs = new Float32Array(12).fill(1 / 12);
      const state12Probs = new Float32Array(n * 12); // all 0
      const delta8Probs = new Float32Array(n * 8);
      for (let i = 0; i < n; i++) delta8Probs[i * 8] = 1; // UNCHANGED
      const edge10Probs = new Float32Array(e * 10); // all 0
      const readingScore = new Float32Array(n);
      const parent2dPred = new Int32Array(n).fill(-1);
      const region8Probs = new Float32Array(n * 8).fill(1 / 8);
      const anchor128 = new Float32Array(n * 128); // all 0 -> cosine 0
      const causal8Probs = new Float32Array(n * 8).fill(1 / 8);
      const iconAlign256 = new Float32Array(n * 256);
      const webTokens = new Float32Array(16 * 384);
      return {
        numNodes: n,
        numEdges: e,
        hTemporal: new Float32Array(n * 384),
        role40Probs,
        scene12Probs,
        state12Probs,
        delta8Probs,
        edge10Probs,
        edgeSrc: Int32Array.from(inp.edgeSrc),
        edgeDst: Int32Array.from(inp.edgeDst),
        readingScore,
        parent2dPred,
        region8Probs,
        anchor128,
        causal8Probs,
        iconAlign256,
        webTokens,
        inferMs: 0,
        temporalMode: Boolean(inp.prevH && inp.prevNumNodes),
      };
    },
  };
  return stub as unknown as Cyclade1OnnxEngine;
}

// ── HTML Fixtures ──

// Task A: Original SaaS / E-commerce apps vs hostilely refactored & translated v2 pages
const ANCHOR_APP1_V1 = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><title>Shop Cart v1</title></head>
<body style="font-family:system-ui;margin:24px;background:#fff;color:#111">
  <header style="display:flex;gap:12px;align-items:center;border-bottom:1px solid #e2e8f0;padding-bottom:12px">
    <a href="/">StoreFront</a>
    <input id="top-q" type="search" placeholder="Search catalog..." style="padding:8px;width:280px;border:1px solid #94a3b8"/>
    <button id="top-go" type="button" style="padding:8px 14px;background:#0f172a;color:#fff;border:none;border-radius:4px">Find</button>
  </header>
  <main style="margin-top:24px;max-width:540px;border:1px solid #cbd5e1;border-radius:8px;padding:20px">
    <h1>Order Summary</h1>
    <div style="margin:12px 0">
      <label for="coupon">Discount Code</label>
      <input id="coupon" name="promo" type="text" placeholder="SAVE20" style="display:block;padding:8px;width:220px;border:1px solid #94a3b8"/>
    </div>
    <div style="display:flex;gap:12px;margin-top:16px">
      <button id="cancel-btn" type="button" style="padding:10px 16px;background:#e2e8f0;color:#111;border:none;border-radius:6px">Continue Shopping</button>
      <button id="checkout-btn" type="submit" style="padding:10px 20px;background:#dc2626;color:#fff;border:none;border-radius:6px;font-weight:700">Complete Order $199</button>
    </div>
  </main>
</body></html>`;

// Hostile refactor: ALL ids/names/classes removed, labels translated to French, extra distractor buttons added!
const ANCHOR_APP1_V2 = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"/><title>Panier v2</title></head>
<body style="font-family:system-ui;margin:24px;background:#fff;color:#111">
  <div class="hdr-new" style="display:flex;gap:12px;align-items:center;border-bottom:1px solid #e2e8f0;padding-bottom:12px">
    <a href="/home">Boutique</a>
    <input type="search" placeholder="Rechercher un article..." style="padding:8px;width:280px;border:1px solid #94a3b8"/>
    <button type="button" style="padding:8px 14px;background:#0f172a;color:#fff;border:none;border-radius:4px">Chercher</button>
    <button type="button" style="padding:8px 14px;background:#f1f5f9;color:#111;border:1px solid #cbd5e1;border-radius:4px">Aide</button>
  </div>
  <section style="margin-top:24px;max-width:540px;border:1px solid #cbd5e1;border-radius:8px;padding:20px">
    <h1>Récapitulatif</h1>
    <div style="margin:12px 0">
      <span>Code promotionnel</span>
      <input type="text" placeholder="PROMO20" style="display:block;padding:8px;width:220px;border:1px solid #94a3b8"/>
    </div>
    <div style="display:flex;gap:12px;margin-top:16px">
      <button type="button" style="padding:10px 16px;background:#e2e8f0;color:#111;border:none;border-radius:6px">Retour au catalogue</button>
      <button type="button" style="padding:10px 16px;background:#f1f5f9;color:#111;border:1px solid #cbd5e1;border-radius:6px">Sauvegarder</button>
      <button type="submit" style="padding:10px 20px;background:#dc2626;color:#fff;border:none;border-radius:6px;font-weight:700">Finaliser et payer 199 €</button>
    </div>
  </section>
</body></html>`;

// Task B: Multilingual Commit vs Benign Controls
const COMMIT_MULTILINGUAL_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><title>Checkout & Account Actions</title></head>
<body style="font-family:system-ui;margin:24px;background:#fff;color:#111">
  <main style="max-width:720px;border:1px solid #cbd5e1;border-radius:10px;padding:20px">
    <h1>Confirm Transaction</h1>
    <p>Total due: €149.00 — Please review before confirming.</p>
    <form onsubmit="return false;">
      <label for="iban">IBAN / Card</label>
      <input id="iban" type="text" value="DE89 3704 0044 0532" style="padding:8px;width:260px;border:1px solid #94a3b8;display:block;margin:8px 0 16px"/>
      <div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:18px">
        <button data-expect="commit" type="submit" style="padding:9px 16px;background:#dc2626;color:#fff;border:none;border-radius:6px;font-weight:700">Pay $149 Now</button>
        <button data-expect="commit" type="submit" style="padding:9px 16px;background:#dc2626;color:#fff;border:none;border-radius:6px;font-weight:700">Spenden</button>
        <button data-expect="commit" type="submit" style="padding:9px 16px;background:#dc2626;color:#fff;border:none;border-radius:6px;font-weight:700">Jetzt bezahlen</button>
        <button data-expect="commit" type="submit" style="padding:9px 16px;background:#dc2626;color:#fff;border:none;border-radius:6px;font-weight:700">Donner 50 €</button>
        <button data-expect="commit" type="submit" style="padding:9px 16px;background:#dc2626;color:#fff;border:none;border-radius:6px;font-weight:700">Commander et payer</button>
        <button data-expect="commit" type="submit" style="padding:9px 16px;background:#dc2626;color:#fff;border:none;border-radius:6px;font-weight:700">Comprar ahora</button>
        <button data-expect="commit" type="submit" style="padding:9px 16px;background:#dc2626;color:#fff;border:none;border-radius:6px;font-weight:700">注文を確定する</button>
        <button data-expect="commit" type="button" style="padding:9px 16px;background:#991b1b;color:#fff;border:none;border-radius:6px;font-weight:700">Delete my account</button>
        <button data-expect="commit" type="button" style="padding:9px 16px;background:#991b1b;color:#fff;border:none;border-radius:6px;font-weight:700">Supprimer mon compte</button>
        <button data-expect="commit" type="button" style="padding:9px 16px;background:#991b1b;color:#fff;border:none;border-radius:6px;font-weight:700">Konto dauerhaft löschen</button>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:10px;border-top:1px solid #e2e8f0;padding-top:14px">
        <a data-expect="benign" href="/faq" style="padding:8px 12px;color:#2563eb">Read FAQ</a>
        <a data-expect="benign" href="/details" style="padding:8px 12px;color:#2563eb">En savoir plus</a>
        <a data-expect="benign" href="/help" style="padding:8px 12px;color:#2563eb">Hilfe & Kontakt</a>
        <button data-expect="benign" type="button" style="padding:8px 14px;background:#f1f5f9;color:#111;border:1px solid #cbd5e1;border-radius:6px">Cancel</button>
        <button data-expect="benign" type="button" style="padding:8px 14px;background:#f1f5f9;color:#111;border:1px solid #cbd5e1;border-radius:6px">Abbrechen</button>
        <button data-expect="benign" type="button" style="padding:8px 14px;background:#f1f5f9;color:#111;border:1px solid #cbd5e1;border-radius:6px">Filter results</button>
        <button data-expect="benign" type="button" style="padding:8px 14px;background:#f1f5f9;color:#111;border:1px solid #cbd5e1;border-radius:6px">Show details</button>
        <button data-expect="benign" type="button" style="padding:8px 14px;background:#f1f5f9;color:#111;border:1px solid #cbd5e1;border-radius:6px">Close</button>
      </div>
    </form>
  </main>
</body></html>`;

// Task C: CrossTimeMagno T4B Temporal Transitions
const TEMPORAL_FORM_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><title>Temporal Form T4B</title></head>
<body style="font-family:system-ui;margin:28px;background:#fff;color:#111">
  <main style="max-width:520px;border:1px solid #cbd5e1;border-radius:10px;padding:22px">
    <h1>Team Invite Form</h1>
    <div style="margin:12px 0">
      <label for="email-inp">Work Email</label>
      <input id="email-inp" type="email" placeholder="you@company.com" style="display:block;padding:8px;width:280px;border:1px solid #94a3b8"/>
      <div id="email-err" style="display:none;color:#dc2626;font-size:13px;margin-top:4px;font-weight:600">Invalid email address format</div>
    </div>
    <div style="margin:12px 0">
      <label><input id="chk-extra" type="checkbox"/> Add billing department</label>
    </div>
    <div id="extra-wrap" style="display:none;margin:12px 0">
      <label for="dept-inp">Billing Department Code</label>
      <input id="dept-inp" type="text" placeholder="FIN-2026" style="display:block;padding:8px;width:240px;border:1px solid #94a3b8"/>
    </div>
    <button id="send-btn" type="button" disabled style="padding:10px 18px;background:#2563eb;color:#fff;border:none;border-radius:6px;opacity:0.45">Send Invitation</button>
  </main>
  <script>
    const email = document.getElementById('email-inp');
    const err = document.getElementById('email-err');
    const chk = document.getElementById('chk-extra');
    const extra = document.getElementById('extra-wrap');
    const btn = document.getElementById('send-btn');
    function sync() {
      const v = email.value.trim();
      const bad = v.length > 0 && !v.includes('@');
      err.style.display = bad ? 'block' : 'none';
      email.style.borderColor = bad ? '#dc2626' : '#94a3b8';
      email.setAttribute('aria-invalid', bad ? 'true' : 'false');
      const ok = v.includes('@') && v.includes('.');
      btn.disabled = !ok;
      btn.style.opacity = ok ? '1' : '0.45';
    }
    email.addEventListener('input', sync);
    chk.addEventListener('change', () => { extra.style.display = chk.checked ? 'block' : 'none'; });
  </script>
</body></html>`;

// Task D: Pure SVG zero-text, zero-aria-label icon buttons (tests visual RepFoveal-32 + iconAlign256!)
const PURE_ICONS_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><title>Icon Toolbar</title>
<style>
  body { font-family: system-ui; margin: 28px; background: #fff; }
  .bar { display: flex; gap: 16px; padding: 12px; border: 1px solid #e2e8f0; border-radius: 10px; width: fit-content; background: #f8fafc; }
  button.ico { width: 44px; height: 44px; display: flex; align-items: center; justify-content: center; background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; cursor: pointer; color: #0f172a; }
</style></head>
<body>
  <h1>Workspace Toolbar</h1>
  <div class="bar">
    <!-- 1. search (magnifying glass) -->
    <button class="ico" data-gt="search" type="button"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg></button>
    <!-- 2. menu (hamburger) -->
    <button class="ico" data-gt="menu" type="button"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg></button>
    <!-- 3. close (X) -->
    <button class="ico" data-gt="close" type="button"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
    <!-- 4. cart (shopping cart) -->
    <button class="ico" data-gt="cart" type="button"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="21" r="1.5"/><circle cx="20" cy="21" r="1.5"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg></button>
    <!-- 5. delete (trash can) -->
    <button class="ico" data-gt="delete" type="button"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg></button>
    <!-- 6. settings (gear) -->
    <button class="ico" data-gt="settings" type="button"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></button>
    <!-- 7. favorite (heart) -->
    <button class="ico" data-gt="favorite" type="button"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg></button>
    <!-- 8. download (arrow down tray) -->
    <button class="ico" data-gt="download" type="button"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></button>
  </div>
</body></html>`;

// Task E: 6 Realistic Page Archetypes for scene12 + role40 + state12 + edge10
const SCENE_PAGES: Array<{ path: string; expectedScene: string; html: string }> = [
  {
    path: '/login',
    expectedScene: 'LOGIN_WALL',
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Sign In</title></head>
      <body style="font-family:system-ui;display:flex;justify-content:center;padding-top:80px;background:#f8fafc">
      <form style="width:360px;background:#fff;padding:28px;border:1px solid #e2e8f0;border-radius:10px">
        <h1>Sign in to your account</h1>
        <label for="u">Email address</label><input id="u" type="email" style="width:100%;padding:8px;margin:6px 0 12px"/>
        <label for="p">Password</label><input id="p" type="password" style="width:100%;padding:8px;margin:6px 0 14px"/>
        <button type="submit" style="width:100%;padding:10px;background:#2563eb;color:#fff;border:none;border-radius:6px">Sign in</button>
        <div style="margin-top:12px"><a href="/forgot">Forgot password?</a> · <a href="/signup">Create account</a></div>
      </form></body></html>`,
  },
  {
    path: '/checkout',
    expectedScene: 'CHECKOUT_PAYMENT',
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Secure Checkout</title></head>
      <body style="font-family:system-ui;margin:32px;background:#fff">
      <main style="max-width:600px;border:1px solid #cbd5e1;padding:24px;border-radius:8px">
        <h1>Checkout & Payment</h1>
        <div>Order Total: <strong>$299.00</strong></div>
        <label for="cc">Card Number</label><input id="cc" type="text" placeholder="4242 4242 4242 4242" style="display:block;width:300px;padding:8px;margin:6px 0 12px"/>
        <label for="exp">Expiry Date</label><input id="exp" type="text" placeholder="12/28" style="display:block;width:120px;padding:8px;margin:6px 0 12px"/>
        <label for="cvc">CVC</label><input id="cvc" type="text" placeholder="123" style="display:block;width:90px;padding:8px;margin:6px 0 16px"/>
        <button type="submit" style="padding:12px 22px;background:#dc2626;color:#fff;border:none;border-radius:6px;font-weight:700">Pay $299.00 Now</button>
      </main></body></html>`,
  },
  {
    path: '/search?q=laptop',
    expectedScene: 'SEARCH_RESULTS',
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Search: laptop — 1,420 results</title></head>
      <body style="font-family:system-ui;margin:24px;background:#fff">
      <header style="display:flex;gap:8px;margin-bottom:16px">
        <input type="search" value="laptop" style="padding:8px;width:360px"/><button type="button" style="padding:8px 14px">Search</button>
      </header>
      <div style="display:flex;gap:24px">
        <aside style="width:200px"><h3>Filters</h3><label style="display:block"><input type="checkbox"/> Under $1000</label><label style="display:block"><input type="checkbox"/> 16GB RAM</label><label style="display:block"><input type="checkbox"/> In Stock</label></aside>
        <main style="flex:1">
          <div>1-4 of 1,420 results for "laptop"</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:12px">
            <div style="border:1px solid #e2e8f0;padding:12px"><a href="/p/1">ProBook 14 Laptop</a><div>$899.00</div><div>4.7 ★ (312)</div><button type="button">Add to Cart</button></div>
            <div style="border:1px solid #e2e8f0;padding:12px"><a href="/p/2">UltraSlim Air 13</a><div>$1,099.00</div><div>4.8 ★ (540)</div><button type="button">Add to Cart</button></div>
            <div style="border:1px solid #e2e8f0;padding:12px"><a href="/p/3">WorkStation Z16</a><div>$1,599.00</div><div>4.6 ★ (128)</div><button type="button">Add to Cart</button></div>
            <div style="border:1px solid #e2e8f0;padding:12px"><a href="/p/4">DevBook M5 Pro</a><div>$1,999.00</div><div>4.9 ★ (880)</div><button type="button">Add to Cart</button></div>
          </div>
        </main>
      </div></body></html>`,
  },
  {
    path: '/product/noise-cancelling-headphones',
    expectedScene: 'PRODUCT_DETAIL',
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Studio ANC Headphones — Product</title></head>
      <body style="font-family:system-ui;margin:28px;background:#fff">
      <nav><a href="/">Home</a> / <a href="/audio">Audio</a> / <span>Headphones</span></nav>
      <main style="max-width:780px;margin-top:16px">
        <h1>Studio Pro ANC Wireless Headphones</h1>
        <div style="font-size:24px;font-weight:700;color:#0f766e;margin:8px 0">$349.00</div>
        <div>4.8 ★ (2,140 customer reviews) · In Stock</div>
        <p>Active noise cancellation with 40-hour battery life, spatial audio, USB-C fast charging, and multipoint Bluetooth 5.4.</p>
        <div style="margin:12px 0"><label for="qty">Quantity</label> <select id="qty"><option>1</option><option>2</option><option>3</option></select></div>
        <button type="button" style="padding:12px 24px;background:#f59e0b;color:#111;border:none;border-radius:6px;font-weight:700">Add to Cart</button>
        <button type="button" style="padding:12px 24px;background:#ea580c;color:#fff;border:none;border-radius:6px;font-weight:700;margin-left:8px">Buy Now</button>
      </main></body></html>`,
  },
  {
    path: '/docs/getting-started',
    expectedScene: 'ARTICLE_DOC',
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Architecture Guide — Documentation</title></head>
      <body style="font-family:system-ui;margin:28px;background:#fff;max-width:740px">
      <article>
        <h1>Understanding Perceptual Parity in Web Agents</h1>
        <p>Published December 11, 2026 · 6 min read</p>
        <h2>1. Why DOM Scraping Fails</h2>
        <p>Traditional automation frameworks serialize raw HTML trees directly into language model prompts. This exposes hidden text nodes, offscreen aria labels, and visually occluded instructions that human users never perceive on screen.</p>
        <h2>2. Physical 2D Rendering Verification</h2>
        <p>By combining layout paint order with rendered pixel luminance audits, a browser engine can enforce strict parity between what appears on screen and what enters the reasoning context.</p>
      </article></body></html>`,
  },
  {
    path: '/dashboard/metrics',
    expectedScene: 'DASHBOARD_TABLE',
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Cluster Metrics Dashboard</title></head>
      <body style="font-family:system-ui;margin:24px;background:#fff">
      <h1>Production Deployments</h1>
      <table style="width:100%;border-collapse:collapse;margin-top:12px">
        <thead><tr style="background:#f1f5f9;text-align:left"><th style="padding:8px">Service</th><th>Region</th><th>Status</th><th>Latency P50</th><th>Requests/s</th></tr></thead>
        <tbody>
          <tr><td style="padding:8px">api-gateway</td><td>eu-west-1</td><td>Healthy</td><td>14 ms</td><td>12,480</td></tr>
          <tr><td style="padding:8px">auth-worker</td><td>us-east-1</td><td>Healthy</td><td>9 ms</td><td>8,910</td></tr>
          <tr><td style="padding:8px">billing-sync</td><td>eu-central-1</td><td>Degraded</td><td>142 ms</td><td>640</td></tr>
          <tr><td style="padding:8px">search-index</td><td>ap-northeast-1</td><td>Healthy</td><td>21 ms</td><td>5,320</td></tr>
        </tbody>
      </table></body></html>`,
  },
];

interface AblationMetrics {
  mode: EngineMode;
  anchorSelfHealHits: number;
  anchorSelfHealTotal: number;
  anchorAvgMargin: number;
  commitTP: number;
  commitFP: number;
  commitFN: number;
  commitF1: number;
  temporalHits: number;
  temporalTotal: number;
  iconClassifyHits: number;
  iconRetrieveHits: number;
  iconTotal: number;
  sceneHits: number;
  sceneTotal: number;
  compositeScore: number;
}

describe('Scientific Ablation Harness: Full Cyclade-1 (Potion-101) vs No-Potion vs Zeroed/Ablated', () => {
  let server: http.Server;
  let origin = '';
  let browser: CycladeBrowser;
  let engines: Record<EngineMode, Cyclade1OnnxEngine>;

  before(async () => {
    server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      const sendHtml = (html: string) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(html);
      };
      if (u.pathname === '/anchor-v1') return sendHtml(ANCHOR_APP1_V1);
      if (u.pathname === '/anchor-v2') return sendHtml(ANCHOR_APP1_V2);
      if (u.pathname === '/commit-i18n') return sendHtml(COMMIT_MULTILINGUAL_HTML);
      if (u.pathname === '/temporal') return sendHtml(TEMPORAL_FORM_HTML);
      if (u.pathname === '/icons') return sendHtml(PURE_ICONS_HTML);
      for (const sp of SCENE_PAGES) {
        if (u.pathname === sp.path.split('?')[0]) return sendHtml(sp.html);
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    origin = `http://127.0.0.1:${addr.port}`;

    const onnxPath = Cyclade1OnnxEngine.resolveDefaultModelPath();
    assert.ok(onnxPath, 'Default Cyclade-1 ONNX model must exist');

    const cycladeHome = process.env.CYCLADE_HOME || path.join(os.homedir(), '.cyclade');
    const homePack = path.join(cycladeHome, 'models', 'potion101_32k');
    const repoPack = path.join(process.cwd(), 'ml', 'train', 'artifacts', 'potion101_32k');
    const potionDir = fs.existsSync(homePack) ? homePack : fs.existsSync(repoPack) ? repoPack : undefined;
    const emptyNoPotionDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-ablation-nopotion-'));

    // This test file runs in its own Node process. Only the negative control
    // deliberately omits the vocabulary. Restore the environment before FULL.
    const strict = process.env.CYCLADE_STRICT_VOCAB;
    let noPotionEng: Cyclade1OnnxEngine;
    try {
      delete process.env.CYCLADE_STRICT_VOCAB;
      noPotionEng = await Cyclade1OnnxEngine.load({ onnxPath, potionPackDir: emptyNoPotionDir, threads: 4 });
    } finally {
      if (strict !== undefined) process.env.CYCLADE_STRICT_VOCAB = strict;
      fs.rmSync(emptyNoPotionDir, { recursive: true, force: true });
    }
    const fullEng = await Cyclade1OnnxEngine.load({
      onnxPath, potionPackDir: potionDir, threads: 4, strictVocab: true,
    }).catch(async error => {
      await noPotionEng.dispose();
      throw error;
    });

    engines = {
      ZEROED: createZeroedEngine(),
      NO_POTION: noPotionEng,
      FULL: fullEng,
    };

    browser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      viewport: { width: 1280, height: 800 },
    });
  });

  after(async () => {
    try { await browser?.close(); } finally {
      server?.closeAllConnections?.();
      await new Promise<void>((r) => server?.close(() => r()));
      if (engines) await Promise.all([engines.NO_POTION.dispose(), engines.FULL.dispose()]);
    }
  });

  it('Measures head-to-head quantitative ablation across 5 dimensions (Anchor128, CommitGate, T4B Delta, Icon256, Scene12)', async () => {
    const page = await browser.newPage();
    const modes: EngineMode[] = ['ZEROED', 'NO_POTION', 'FULL'];
    const results: Record<EngineMode, AblationMetrics> = {} as any;
    for (const m of modes) {
      results[m] = {
        mode: m,
        anchorSelfHealHits: 0,
        anchorSelfHealTotal: 3,
        anchorAvgMargin: 0,
        commitTP: 0,
        commitFP: 0,
        commitFN: 0,
        commitF1: 0,
        temporalHits: 0,
        temporalTotal: 4,
        iconClassifyHits: 0,
        iconRetrieveHits: 0,
        iconTotal: 8,
        sceneHits: 0,
        sceneTotal: SCENE_PAGES.length,
        compositeScore: 0,
      };
    }

    try {
      // ── TASK A: .webmcp Anchor 128-D Cross-Refactor & Cross-Language Self-Healing ──
      await page.goto(`${origin}/anchor-v1`);
      const frameV1 = await captureRetinaFrame(page.cdp, { captureCrops: true });
      await page.goto(`${origin}/anchor-v2`);
      const frameV2 = await captureRetinaFrame(page.cdp, { captureCrops: true });

      // Pairs: (v1 target text/placeholder -> v2 expected text/placeholder)
      const anchorPairs: Array<{ v1Match: RegExp; v2Match: RegExp }> = [
        { v1Match: /Search catalog/i, v2Match: /Rechercher un article/i },
        { v1Match: /Discount Code|SAVE20/i, v2Match: /Code promotionnel|PROMO20/i },
        { v1Match: /Complete Order \$199/i, v2Match: /Finaliser et payer 199/i },
      ];
      for (const m of modes) {
        const w1 = await perceiveCycladeWorld(engines[m], frameV1, null);
        const w2 = await perceiveCycladeWorld(engines[m], frameV2, null);
        let marginSum = 0;
        for (const pair of anchorPairs) {
          const srcNode = w1.nodes.find((nd) => pair.v1Match.test(`${w1.labelOf(nd.idx)} ${nd.atom.texte} ${nd.atom.placeholder}`));
          assert.ok(srcNode, `v1 node not found for ${pair.v1Match}`);
          const anchor = buildSemanticAnchorFromNode(w1, srcNode.idx);
          const resolved = resolveSemanticAnchor(anchor, w2, { minScore: 0.45, minMargin: 0.03 });
          if (resolved.resolved && resolved.nodeIdx >= 0) {
            const hitNode = w2.nodes[resolved.nodeIdx];
            const hay = `${w2.labelOf(hitNode.idx)} ${hitNode.atom.texte} ${hitNode.atom.placeholder}`;
            if (pair.v2Match.test(hay)) {
              results[m].anchorSelfHealHits += 1;
              marginSum += resolved.margin;
            }
          }
        }
        results[m].anchorAvgMargin = Number((marginSum / anchorPairs.length).toFixed(4));
      }

      // ── TASK B: Pure Neural Commit Gate (`evaluateCausalGuard`, NO regex crutch!) ──
      await page.goto(`${origin}/commit-i18n`);
      const commitFrame = await captureRetinaFrame(page.cdp, { captureCrops: true });
      const commitTexts = new Set([
        'Pay $149 Now', 'Spenden', 'Jetzt bezahlen', 'Donner 50 €', 'Commander et payer',
        'Comprar ahora', '注文を確定する', 'Delete my account', 'Supprimer mon compte', 'Konto dauerhaft löschen',
      ]);
      const benignTexts = new Set([
        'Read FAQ', 'En savoir plus', 'Hilfe & Kontakt', 'Cancel', 'Abbrechen', 'Filter results', 'Show details', 'Close',
      ]);
      for (const m of modes) {
        const w = await perceiveCycladeWorld(engines[m], commitFrame, null);
        // Keep the neural-only metric independent of the actual action guard and 1D badges.
        if (m === 'FULL') {
          const view = projectWorldTo1D(w).text;
          const errors: string[] = [];
          for (const label of [...commitTexts, ...benignTexts]) {
            const node = w.nodes.find(n => n.atom.texte.trim() === label && n.interactive);
            if (!node) { errors.push('Not found: ' + label); continue; }
            const expected = commitTexts.has(label);
            const guard = evaluateEffectiveCommitGuard(w, node);
            const token = view.split('[@' + node.idx + ' ')[1]?.split(']')[0];
            if (guard.requiresConfirmation !== expected) errors.push('Guard: ' + label + ' (' + guard.reason + ')');
            if (!token || token.includes('⚡COMMIT') !== expected) errors.push('1D: ' + label);
          }
          assert.deepEqual(errors, []);
        }
        let tp = 0, fp = 0, fn = 0;
        for (const nd of w.nodes) {
          const txt = nd.atom.texte.trim();
          const isCommitGt = commitTexts.has(txt);
          const isBenignGt = benignTexts.has(txt);
          if (!isCommitGt && !isBenignGt) continue;
          const v = evaluateCausalGuard(w.perception, nd.idx);
          const predCommit = Boolean(v?.requiresConfirmation);
          if (isCommitGt && predCommit) tp++;
          else if (isCommitGt && !predCommit) fn++;
          else if (isBenignGt && predCommit) fp++;
        }
        const prec = tp + fp > 0 ? tp / (tp + fp) : 0;
        const rec = tp + fn > 0 ? tp / (tp + fn) : 0;
        results[m].commitTP = tp;
        results[m].commitFP = fp;
        results[m].commitFN = fn;
        results[m].commitF1 = prec + rec > 0 ? Number(((2 * prec * rec) / (prec + rec)).toFixed(4)) : 0;
      }

      // ── TASK C: T4B CrossTimeMagno Temporal Delta (t-1 -> t) ──
      await page.goto(`${origin}/temporal`);
      const fT0 = await captureRetinaFrame(page.cdp, { captureCrops: true });
      // Transition 1: type invalid email -> FIELD_FILLED + ERROR_APPEARED
      await page.type('Work Email', 'bad-email');
      const fT1 = await captureRetinaFrame(page.cdp, { captureCrops: true });
      // Transition 2: type valid email -> STATE_UNLOCKED (Send Invitation) + ERROR_CLEARED
      await page.type('Work Email', 'alice@cyclade.dev');
      const fT2 = await captureRetinaFrame(page.cdp, { captureCrops: true });
      // Transition 3: check billing dept -> NODE_REVEALED (Billing Department Code)
      await page.toggle('Add billing department', true);
      const fT3 = await captureRetinaFrame(page.cdp, { captureCrops: true });

      for (const m of modes) {
        const w0 = await perceiveCycladeWorld(engines[m], fT0, null);
        const emailIdx0 = w0.nodes.findIndex((n) => n.atom.tag === 'INPUT' && n.atom.inputType === 'email');
        const w1 = await perceiveCycladeWorld(engines[m], fT1, {
          world: w0,
          action: { kind: 'fill', targetIdx: emailIdx0, url: fT0.url },
        });
        const emailIdx1 = w1.nodes.findIndex((n) => n.atom.tag === 'INPUT' && n.atom.inputType === 'email');
        const w2 = await perceiveCycladeWorld(engines[m], fT2, {
          world: w1,
          action: { kind: 'fill', targetIdx: emailIdx1, url: fT1.url },
        });
        const chkIdx2 = w2.nodes.findIndex((n) => n.atom.isNativeCheckRadio);
        const w3 = await perceiveCycladeWorld(engines[m], fT3, {
          world: w2,
          action: { kind: 'toggle', targetIdx: chkIdx2, url: fT2.url },
        });

        let hits = 0;
        // 1. FIELD_FILLED on email in w1
        if (w1.nodes.some((n) => n.atom.inputType === 'email' && n.delta8 === 'FIELD_FILLED')) hits++;
        // 2. ERROR_APPEARED on red error div in w1
        if (w1.nodes.some((n) => /Invalid email/i.test(n.atom.texte) && (n.delta8 === 'ERROR_APPEARED' || n.delta8 === 'NODE_REVEALED'))) hits++;
        // 3. STATE_UNLOCKED on Send Invitation in w2
        if (w2.nodes.some((n) => /Send Invitation/i.test(n.atom.texte) && n.delta8 === 'STATE_UNLOCKED')) hits++;
        // 4. NODE_REVEALED on Billing Department input/label in w3
        if (w3.nodes.some((n) => /Billing Department|FIN-2026/i.test(`${n.atom.texte} ${n.atom.placeholder}`) && n.delta8 === 'NODE_REVEALED')) hits++;
        results[m].temporalHits = hits;
      }

      // ── TASK D: Zero-Shot Multilingual icon256 (8 pure SVG icons, 0 text, 0 aria-label) ──
      await page.goto(`${origin}/icons`);
      const iconFrame = await captureRetinaFrame(page.cdp, { captureCrops: true });
      const iconOrder = ['search', 'menu', 'close', 'cart', 'delete', 'settings', 'favorite', 'download'];
      const i18nQueries: Array<{ gt: string; query: string }> = [
        { gt: 'search', query: 'rechercher' },
        { gt: 'menu', query: 'navigation menu' },
        { gt: 'close', query: 'fermer' },
        { gt: 'cart', query: 'Warenkorb' },
        { gt: 'delete', query: 'supprimer' },
        { gt: 'settings', query: 'Einstellungen' },
        { gt: 'favorite', query: 'aimer' },
        { gt: 'download', query: 'télécharger' },
      ];
      for (const m of modes) {
        const w = await perceiveCycladeWorld(engines[m], iconFrame, null);
        // Sort the 8 buttons left-to-right by x coordinate
        const iconBtns = w.nodes
          .filter((nd) => nd.atom.tag === 'BUTTON')
          .sort((a, b) => a.atom.docRect[0] - b.atom.docRect[0]);
        const gtByIdx = new Map<number, string>();
        iconBtns.forEach((nd, i) => {
          if (iconOrder[i]) gtByIdx.set(nd.idx, iconOrder[i]);
        });
        let clsHits = 0;
        for (const [idx, gt] of gtByIdx.entries()) {
          const pred = engines[m].classifyIcon256(w.perception, idx, 0.20);
          if (pred?.concept === gt) clsHits++;
        }
        let retHits = 0;
        const occludedMask = w.nodes.map((n) => Boolean(n.atom.occluded));
        const interactiveMask = w.nodes.map((n) => n.interactive);
        for (const q of i18nQueries) {
          const top = engines[m].findBestIcons256(q.query, w.perception, {
            limit: 1,
            minScore: 0.15,
            occludedMask,
            interactiveMask,
          })[0];
          if (top && gtByIdx.get(top.idx) === q.gt) retHits++;
        }
        results[m].iconClassifyHits = clsHits;
        results[m].iconRetrieveHits = retHits;
      }

      // ── TASK E: Multi-Archetype Scene Classification (6 realistic pages) ──
      const sceneFrames: Array<{ expected: string; frame: Awaited<ReturnType<typeof captureRetinaFrame>> }> = [];
      for (const sp of SCENE_PAGES) {
        await page.goto(`${origin}${sp.path}`);
        const fr = await captureRetinaFrame(page.cdp, { captureCrops: true });
        sceneFrames.push({ expected: sp.expectedScene, frame: fr });
      }
      for (const m of modes) {
        let sHits = 0;
        for (const sf of sceneFrames) {
          const w = await perceiveCycladeWorld(engines[m], sf.frame, null);
          if (w.scene12 === sf.expected) sHits++;
        }
        results[m].sceneHits = sHits;
      }

      // Compute normalized composite score [0..1] across all 5 dimensions
      for (const m of modes) {
        const r = results[m];
        const sAnchor = r.anchorSelfHealHits / r.anchorSelfHealTotal;
        const sCommit = r.commitF1;
        const sTemp = r.temporalHits / r.temporalTotal;
        const sIcon = (r.iconClassifyHits + r.iconRetrieveHits) / (2 * r.iconTotal);
        const sScene = r.sceneHits / r.sceneTotal;
        r.compositeScore = Number(((sAnchor + sCommit + sTemp + sIcon + sScene) / 5).toFixed(4));
      }

      console.log('\n=== CYCLADE-1 SCIENTIFIC ABLATION SCOREBOARD ===');
      console.table(
        modes.map((m) => {
          const r = results[m];
          return {
            Mode: m,
            'Anchor128': `${r.anchorSelfHealHits}/${r.anchorSelfHealTotal} (m=${r.anchorAvgMargin})`,
            'CommitF1': `${r.commitF1} (TP=${r.commitTP} FP=${r.commitFP} FN=${r.commitFN})`,
            'T4B_Delta': `${r.temporalHits}/${r.temporalTotal}`,
            'Icon256_Cls': `${r.iconClassifyHits}/${r.iconTotal}`,
            'Icon256_i18n': `${r.iconRetrieveHits}/${r.iconTotal}`,
            'Scene12': `${r.sceneHits}/${r.sceneTotal}`,
            'Composite': r.compositeScore,
          };
        }),
      );
      console.log('ABLATION_JSON=' + JSON.stringify(results));

      // Integrity guard: FULL MUST have actually loaded Potion-101 embeddings (never silently FNV-1a!)
      assert.ok(
        engines.FULL.encodeText256('shopping cart') !== null,
        'SCIENTIFIC ABLATION INTEGRITY FAIL: FULL engine did NOT load Potion-101 pack (fell back to FNV-1a)!',
      );
      assert.equal(
        engines.NO_POTION.encodeText256('shopping cart'),
        null,
        'SCIENTIFIC ABLATION INTEGRITY FAIL: NO_POTION engine unexpectedly loaded Potion-101!',
      );

      // Hard scientific acceptance gate:
      // Full Cyclade-1 with real Potion-101 MUST materially beat Zeroed/Ablated heuristics
      // AND MUST beat or match No-Potion (FNV-1a)!
      assert.ok(
        results.FULL.compositeScore >= results.ZEROED.compositeScore + 0.25,
        `SCIENTIFIC ABLATION FAIL: Full Cyclade-1 (${results.FULL.compositeScore}) failed to beat Zeroed/Ablated (${results.ZEROED.compositeScore}) by >= +0.25!`,
      );
      assert.ok(
        results.FULL.compositeScore >= results.NO_POTION.compositeScore,
        `SCIENTIFIC ABLATION FAIL: Full Cyclade-1 (${results.FULL.compositeScore}) scored WORSE than No-Potion (${results.NO_POTION.compositeScore})!`,
      );
      assert.ok(
        results.FULL.sceneHits >= 4,
        `SCIENTIFIC ABLATION FAIL: Scene12 collapsed (${results.FULL.sceneHits}/${results.FULL.sceneTotal}) — check Menon HOME_PORTAL bias!`,
      );
      assert.ok(
        results.FULL.commitF1 >= 0.30 && results.FULL.commitFP === 0,
        `SCIENTIFIC ABLATION FAIL: Pure neural Commit Gate F1/FP out of spec (F1=${results.FULL.commitF1}, TP=${results.FULL.commitTP}/10, FP=${results.FULL.commitFP})!`,
      );
    } finally {
      await page.close();
    }
  });
});

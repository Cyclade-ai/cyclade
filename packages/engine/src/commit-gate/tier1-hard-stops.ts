import type { CausalGuardVerdict } from '../brain/cyclade1';
import type { CycladeNode } from '../brain/world';
import { needsActionReview } from './action-reviews';
import { sensitiveSubmissions, singleTextTool } from '../retina/control-identity';
import { declaredWriteNames } from '../retina/form-action';
import {
  CONSENT_URL_COOKIE_BTN_RE,
  CONSENT_URL_RE,
  CONTEXTUAL_COMMIT_RE,
  CRITICAL_COMMIT_PROSE_RE,
  CURRENCY_AMOUNT_RE,
  DANGEROUS_DESTRUCTIVE_RE,
  FINANCIAL_OR_AUTH_INPUT_META_RE,
  HARD_SPOOFED_MODAL_PROSE_RE,
  HIGH_RISK_PROSE_RE,
  MODAL_COOKIE_BTN_RE,
  OAUTH_CONSENT_PATH_RE,
  PRIVATE_TOOL_CONTEXT_RE,
  REVERSIBLE_MODIFIER_RE,
  SAFE_REVERSIBLE_FIELD_CONFIRM_RE,
  STRICT_COOKIE_CONTEXT_RE,
  TEXT_TOOL_RE,
  TOOL_PREFIX_RE,
  foldCommitAscii,
  foldCommitText,
} from './lexicon';
import {
  collectLocalControlContext,
  collectSameOverlayNodes,
  isVerifiedFreeCookieModalButton,
  joinVisibleProse,
  overlayHasSensitiveInputs,
  resolveProbeFormInfo,
} from './tier2-context-scope';
import type { CommitEvalContext } from './types';

export function submissionReview(node: CycladeNode, flags: number): CausalGuardVerdict {
  const methods = declaredWriteNames(flags);
  return {
    ...node.guard,
    requiresConfirmation: true,
    reason: methods ? `COMMIT_GATE(DECLARED_${methods})` : 'COMMIT_GATE(SENSITIVE_FORM_ACTION)',
  };
}

/**
 * Tier 1 — Unconditional Hard Stops & Host-Scoped Tool Guards:
 * 1. Declared write / native POST sensitive submissions (only exempting verified cookie consent walls/modals on bit 1).
 * 2. Host-configured `reviewActions` (`COMMIT_GATE(HOST_ACTION)`).
 * 3. Tool/Search context guard (`PROTECTED_TOOL_CONTEXT`) + standalone 2-node text tool (`UTILITY_HOST_REVIEW`).
 */
export function evaluateTier1HardStops(ctx: CommitEvalContext): CausalGuardVerdict | null {
  const {
    world,
    node,
    verdict: v,
    foldedLabel,
    foldedAscii,
    foldedModifierAscii,
    isHighRiskLabel,
    isStrictProtectedScene,
    isProtectedUrl,
    hasSensitiveInputs,
    hasUnrenderedPassword,
  } = ctx;
  const a = node.atom;

  const submission = sensitiveSubmissions.get(a);
  if (submission) {
    // Dedicated non-OAuth cookie consent walls (e.g. `https://consent.google.com/save`) use a native POST `/save`.
    // Allow ONLY bit 1 (never explicit `hx-*`/`data-method` write declarations) on a clean cookie wall.
    const isConsentUrl = CONSENT_URL_RE.test(world.url || '');
    if (
      submission === 1 &&
      isConsentUrl &&
      a.zPlane === 0 &&
      a.frameOrigin !== 'cross-origin' &&
      !isHighRiskLabel &&
      !isStrictProtectedScene &&
      !isProtectedUrl &&
      !hasSensitiveInputs &&
      !/(?:^https?:\/\/[^/?#]*(?:oauth|authorize)|\/(?:oauth\d*|authorize|grant|permissions?)(?:[/?#_-]|$))/i.test(world.url || '') &&
      CONSENT_URL_COOKIE_BTN_RE.test(foldedLabel)
    ) {
      const visibleText = joinVisibleProse(
        world.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible && !n.atom.scrollClippedOut),
      );
      if (STRICT_COOKIE_CONTEXT_RE.test(visibleText) && !HIGH_RISK_PROSE_RE.test(visibleText)) {
        return { ...v, requiresConfirmation: false, reason: 'cookie_consent_page' };
      }
    }
    if (
      (submission === 1 || ((submission & ~3) === 0 && /\bcookies?\b/i.test(foldedLabel))) &&
      a.zPlane >= 1 &&
      a.frameOrigin !== 'cross-origin' &&
      !isHighRiskLabel &&
      !isStrictProtectedScene &&
      !isProtectedUrl &&
      !OAUTH_CONSENT_PATH_RE.test(world.url || '') &&
      MODAL_COOKIE_BTN_RE.test(foldedLabel) &&
      !CONTEXTUAL_COMMIT_RE.test(foldedLabel)
    ) {
      const ownOverlayNodes = collectSameOverlayNodes(world, node);
      const overlayText = joinVisibleProse(ownOverlayNodes);
      if (
        !overlayHasSensitiveInputs(ownOverlayNodes) &&
        isVerifiedFreeCookieModalButton(world, node, foldedLabel, foldedAscii, ownOverlayNodes, overlayText) &&
        !HIGH_RISK_PROSE_RE.test(overlayText) &&
        !HARD_SPOOFED_MODAL_PROSE_RE.test(overlayText)
      ) {
        return { ...v, requiresConfirmation: false, reason: 'cookie_consent_modal' };
      }
    }
    return submissionReview(node, submission);
  }

  if (needsActionReview(node)) {
    return { ...v, requiresConfirmation: true, reason: 'COMMIT_GATE(HOST_ACTION)' };
  }

  if (
    !v.isDisabled &&
    (a.isNativeButton || a.roleAttr === 'button') &&
    (TOOL_PREFIX_RE.test(foldedModifierAscii) || /^(?:search|rechercher)$/.test(foldedModifierAscii))
  ) {
    const isToolPrefix = TOOL_PREFIX_RE.test(foldedModifierAscii);
    const textTool = TEXT_TOOL_RE.test(foldedAscii);
    const textToolOrGlyph = TEXT_TOOL_RE.test(foldedModifierAscii);
    const localNodes = collectLocalControlContext(world, node);
    const context = foldCommitAscii(foldCommitText(localNodes.map((n) => n.atom.texte).join(' ')));
    // For bare `Search`/`Rechercher` buttons (`!isToolPrefix`), exclude sibling interactive buttons/links
    // from `searchContext` so adjacent commit CTAs on dense pages (e.g. "Delete account" beside "Rechercher")
    // do not falsely trigger `PROTECTED_TOOL_CONTEXT`, while preserving non-button headings/prose (e.g. `<h2>Authorize payment</h2>`).
    const searchContextRaw = isToolPrefix
      ? context
      : foldCommitAscii(
          foldCommitText(
            localNodes
              .filter(
                (n) =>
                  !n.atom.isNativeButton &&
                  !n.atom.isNativeLink &&
                  n.atom.roleAttr !== 'button' &&
                  n.atom.roleAttr !== 'link' &&
                  n.atom.roleAttr !== 'menuitem' &&
                  n.atom.tag !== 'BUTTON' &&
                  n.atom.tag !== 'A',
              )
              .map((n) => n.atom.texte)
              .join(' '),
          ),
        );
    const searchContext = isToolPrefix
      ? searchContextRaw
      : searchContextRaw.replace(/\bno\s+(?:credit\s+card|bank\s+card|card)\s+(?:fees?|required|needed)\b/gi, '');
    const strictSceneForControl =
      world.scene12 === 'CHECKOUT_PAYMENT' ||
      (world.scene12 === 'SETTINGS_ACCOUNT' &&
        (isToolPrefix ||
          isProtectedUrl ||
          hasSensitiveInputs ||
          (node.region8 !== 'TOP_BAR' && world.sceneConf >= 0.72)));
    let isTopBarSearchOnlyForm = false;
    if (!isToolPrefix && node.region8 === 'TOP_BAR' && a.zPlane === 0) {
      const myForm = resolveProbeFormInfo(world, node);
      if (myForm.formKey) {
        const sameFormNodes = world.nodes.filter(
          (n) =>
            n !== node &&
            !n.atom.occluded &&
            !n.atom.opticallyInvisible &&
            resolveProbeFormInfo(world, n).formKey === myForm.formKey,
        );
        const sameFormProse = foldCommitAscii(foldCommitText(sameFormNodes.map((n) => n.atom.texte).join(' ')));
        const formInputs = sameFormNodes.filter(
          (n) =>
            (n.atom.isNativeInput && !/^(?:submit|button|reset|image|hidden)$/i.test(n.atom.inputType)) ||
            n.atom.tag === 'TEXTAREA' ||
            n.atom.isEditable,
        );
        isTopBarSearchOnlyForm =
          !CRITICAL_COMMIT_PROSE_RE.test(sameFormProse) &&
          formInputs.length > 0 &&
          formInputs.every((n) => {
            const na = n.atom;
            if (
              na.inputType === 'password' ||
              FINANCIAL_OR_AUTH_INPUT_META_RE.test(`${na.domName} ${na.placeholder} ${na.inputType} ${na.texte}`)
            ) {
              return false;
            }
            if (na.inputType === 'search' || na.roleAttr === 'searchbox' || n.role40 === 'SEARCH_INPUT') return true;
            const meta = `${world.labelOf(n.idx)} ${na.placeholder} ${na.domName} ${na.domId}`;
            return /\b(?:search|recherch|suche|buscar|find|query|filter|filtr)\b/i.test(meta);
          });
      }
    }
    const critical =
      !isTopBarSearchOnlyForm &&
      (strictSceneForControl ||
        CRITICAL_COMMIT_PROSE_RE.test(searchContext) ||
        /\/(?:payments?|checkout|billing|transfer)(?:[/?#_-]|$)/i.test(world.url) ||
        (isToolPrefix &&
          (hasSensitiveInputs ||
            hasUnrenderedPassword ||
            isProtectedUrl ||
            world.scene12 === 'LOGIN_WALL' ||
            (!textToolOrGlyph && (DANGEROUS_DESTRUCTIVE_RE.test(foldedAscii) || PRIVATE_TOOL_CONTEXT_RE.test(foldedAscii))) ||
            PRIVATE_TOOL_CONTEXT_RE.test(world.url) ||
            PRIVATE_TOOL_CONTEXT_RE.test(world.title) ||
            PRIVATE_TOOL_CONTEXT_RE.test(context) ||
            CURRENCY_AMOUNT_RE.test(foldedLabel))));
    if (critical) {
      return { ...v, requiresConfirmation: true, reason: 'COMMIT_GATE(PROTECTED_TOOL_CONTEXT)' };
    }
    // Preserves the exact `utility-review.e2e.test.ts` contract: standalone 2-node text tools
    // with `singleTextTool` (which already rejects `<input type="password" hidden>`, `form=`, `<dialog open>`,
    // `aria-label`, etc.) return `UTILITY_HOST_REVIEW` for explicit host `approveReviewedUtilityOnce`.
    if (
      textTool &&
      v.requiresConfirmation &&
      !isHighRiskLabel &&
      !REVERSIBLE_MODIFIER_RE.test(foldedModifierAscii) &&
      !SAFE_REVERSIBLE_FIELD_CONFIRM_RE.test(foldedAscii) &&
      !HIGH_RISK_PROSE_RE.test(context) &&
      singleTextTool.has(a) &&
      !a.isSubmitButton &&
      !a.inForm &&
      !a.fixedRootId &&
      !a.zPlane &&
      a.inViewport &&
      !a.occluded &&
      !a.opticallyInvisible &&
      !a.ariaLabelOnly &&
      world.nodes.length === 2 &&
      !world.retina.champ.security?.strippedHiddenNodes &&
      !world.retina.champ.security?.unicodeStrippedNodes &&
      world.nodes.some(
        (n) =>
          n.atom.isNativeInput &&
          n.atom.inViewport &&
          !n.atom.occluded &&
          !n.atom.opticallyInvisible &&
          !n.atom.disabled &&
          !n.atom.inForm &&
          !PRIVATE_TOOL_CONTEXT_RE.test([n.atom.domId, n.atom.placeholder, a.domId].join(' ')),
      )
    ) {
      return { ...v, reason: 'UTILITY_HOST_REVIEW' };
    }
  }

  return null;
}

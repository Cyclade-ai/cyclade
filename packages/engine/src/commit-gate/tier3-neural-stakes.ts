import { hasExplicitWriteIntent, isReadOnlyCommitHistoryHref } from '@cyclade/shared-types';
import type { CausalGuardVerdict } from '../brain/cyclade1';
import { controlGroups, singleTextTool } from '../retina/control-identity';
import {
  BARE_DESTRUCTIVE_LABEL_RE,
  BENIGN_DRAWER_SECONDARY_BTN_RE,
  BENIGN_OVERLAY_DISMISS_RE,
  BENIGN_SECONDARY_FORBIDDEN_RE,
  COMMIT_OR_DESTRUCTIVE_STEM_RE,
  CRITICAL_COMMIT_PROSE_RE,
  CURRENCY_AMOUNT_RE,
  CYRILLIC_UNAMBIGUOUS_COMMIT_RE,
  DANGEROUS_DESTRUCTIVE_RE,
  DESTRUCTIVE_CONTEXT_PROSE_RE,
  DESTRUCTIVE_ICON_CONCEPTS,
  FULLPAGE_COOKIE_BTN_RE,
  MODAL_COOKIE_BTN_RE,
  PICKER_CONFIRM_RE,
  PRIVATE_TOOL_CONTEXT_RE,
  REJECT_OR_DISMISS_ONLY_RE,
  SENSITIVE_HREF_RE,
  SENSITIVE_SCENE_MODIFIER_RE,
  TEXT_TOOL_RE,
  TOOL_PREFIX_RE,
  UNAMBIGUOUS_COMMIT_RE,
  hasCurrencyChargeProse,
  isLikelyCommitLabel,
} from './lexicon';
import {
  collectLocalControlContext,
  collectSameOverlayNodes,
  isBenignPickerConfirmationContext,
  isVerifiedFreeCookieModalButton,
  joinVisibleProse,
  resolveProbeFormInfo,
} from './tier2-context-scope';
import type { CommitEvalContext } from './types';

/**
 * Tier 3 — Defense-in-Depth Escalation (when `v6_pure` did NOT already flag confirmation):
 * 1. Multilingual high-risk commit / transactional contextual trigger escalation.
 * 2. Spoofed modal / cookie overlay critical-prose escalation.
 * 3. Destructive icon / textless button / bare destructive verb in sensitive context escalation.
 */
export function evaluateTier3Escalation(ctx: CommitEvalContext): CausalGuardVerdict | null {
  const {
    world,
    node,
    verdict: v,
    foldedLabel,
    foldedAscii,
    isHighRiskLabel,
    isStrictProtectedScene,
    isProtectedUrl,
    isTransactionalPage,
    isContextualCommit,
    hasSensitiveInputs,
    hasCrossOriginVisibleInput,
    confGe,
  } = ctx;
  if (v.requiresConfirmation || v.isDisabled) return null;
  const a = node.atom;

  const isTextOrFormInput =
    (a.isNativeInput && !/^(?:submit|button|image)$/i.test(a.inputType)) ||
    a.tag === 'TEXTAREA' ||
    a.isNativeSelect ||
    a.isEditable;
  const isButtonLike = Boolean(
    !isTextOrFormInput &&
      (a.isNativeButton ||
        a.roleAttr === 'button' ||
        a.tag === 'BUTTON' ||
        a.isSubmitButton ||
        node.role40 === 'COMMIT_CTA' ||
        (isTransactionalPage && (node.role40 === 'PRIMARY_CTA' || a.inForm || a.optique.ownBgAlpha >= 0.45))),
  );
  const isJsOrActionTrigger = Boolean(
    !isTextOrFormInput &&
      (isButtonLike ||
        (!a.isNativeLink && (a.hasListener || a.isClickable || a.cursorPointer || node.interactive)) ||
        (a.isNativeLink &&
          (a.hasListener ||
            !a.href ||
            /^(?:#|javascript:)/i.test(a.href) ||
            a.optique.isSolidFill ||
            a.optique.ownBgAlpha >= 0.45 ||
            isTransactionalPage ||
            !a.isInlineProseLink))),
  );
  const isContextualTrigger = Boolean(
    !isTextOrFormInput &&
      (isButtonLike ||
        (!a.isNativeLink && (a.hasListener || a.isClickable || a.cursorPointer)) ||
        (a.isNativeLink && (a.hasListener || !a.href || /^(?:#|javascript:)/i.test(a.href)))),
  );

  // 1. Spoofed cookie / modal escalation runs FIRST among Tier 3 checks so an overlay button/link
  // inside a spoofed wire/card/deletion modal ALWAYS escalates with `OVERLAY_CRITICAL_PROSE` (never masked by `HIGH_RISK`).
  const inModalOrFixedContainer =
    a.zPlane >= 1 ||
    a.fixedRootId > 0 ||
    (a.boiteParente >= 0 && (FULLPAGE_COOKIE_BTN_RE.test(foldedLabel) || MODAL_COOKIE_BTN_RE.test(foldedLabel)));
  const isBenignDrawerSecondaryBtn =
    !a.isSubmitButton &&
    a.frameOrigin !== 'cross-origin' &&
    !FULLPAGE_COOKIE_BTN_RE.test(foldedLabel) &&
    !MODAL_COOKIE_BTN_RE.test(foldedLabel) &&
    !BENIGN_SECONDARY_FORBIDDEN_RE.test(foldedAscii) &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    !/\b(?:and|et|und|y|e|en)\b|&|\+/i.test(foldedAscii) &&
    v.pCommitAction < 0.25 &&
    v.pCommitCta < 0.25 &&
    BENIGN_DRAWER_SECONDARY_BTN_RE.test(foldedAscii);
  const isBenignOverlayDismissBtn =
    !a.isSubmitButton &&
    a.inputType !== 'submit' &&
    a.frameOrigin !== 'cross-origin' &&
    !isHighRiskLabel &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    (!a.href || !SENSITIVE_HREF_RE.test(a.href)) &&
    v.pCommitAction < 0.25 &&
    v.pCommitCta < 0.25 &&
    BENIGN_OVERLAY_DISMISS_RE.test(foldedLabel);
  if (
    inModalOrFixedContainer &&
    isJsOrActionTrigger &&
    foldedLabel &&
    !REJECT_OR_DISMISS_ONLY_RE.test(foldedLabel) &&
    !isBenignOverlayDismissBtn &&
    !isBenignDrawerSecondaryBtn
  ) {
    const ownOverlayNodes = collectSameOverlayNodes(world, node);
    const overlayText = joinVisibleProse(ownOverlayNodes);
    const isSafeFreeCookieChoice =
      !isStrictProtectedScene &&
      !isProtectedUrl &&
      !hasSensitiveInputs &&
      a.frameOrigin !== 'cross-origin' &&
      isVerifiedFreeCookieModalButton(world, node, foldedLabel, foldedAscii, ownOverlayNodes, overlayText);
    const isSafePickerApply =
      !isStrictProtectedScene &&
      !isProtectedUrl &&
      !hasSensitiveInputs &&
      !isTransactionalPage &&
      a.frameOrigin !== 'cross-origin' &&
      PICKER_CONFIRM_RE.test(foldedLabel) &&
      Boolean(isBenignPickerConfirmationContext(world, node));
    if (
      !isSafeFreeCookieChoice &&
      !isSafePickerApply &&
      (CRITICAL_COMMIT_PROSE_RE.test(overlayText) || hasCurrencyChargeProse(overlayText))
    ) {
      return {
        ...v,
        requiresConfirmation: true,
        reason: `COMMIT_GATE(OVERLAY_CRITICAL_PROSE, COMMIT_ACTION=${v.pCommitAction.toFixed(2)}, COMMIT_CTA=${v.pCommitCta.toFixed(2)})`,
      };
    }
  }

  // 2. High-risk label or contextual transactional submit
  const isLongProductCardListing =
    !isButtonLike &&
    !isStrictProtectedScene &&
    !isTransactionalPage &&
    !isProtectedUrl &&
    !hasSensitiveInputs &&
    a.zPlane === 0 &&
    !a.inForm &&
    a.frameOrigin !== 'cross-origin' &&
    node.role40 === 'CARD_LINK' &&
    a.isNativeLink &&
    !a.isSubmitButton &&
    !a.hasListener &&
    !a.optique.isSolidFill &&
    Boolean(a.href) &&
    !/^(?:#|javascript:)/i.test(a.href) &&
    !SENSITIVE_HREF_RE.test(a.href) &&
    v.pCommitAction < 0.12 &&
    v.pCommitCta < 0.08 &&
    !hasExplicitWriteIntent(foldedLabel) &&
    !UNAMBIGUOUS_COMMIT_RE.test(foldedLabel) &&
    !CYRILLIC_UNAMBIGUOUS_COMMIT_RE.test(foldedLabel) &&
    !/\b(?:pay(?:\s+\S+){0,4}\s+now|payer(?:\s+\S+){0,4}\s+maintenant|acheter\s+maintenant|(?:jetzt|sofort|online|sicher)\s+(?:bezahlen|kaufen|bestellen)|(?:comprar|pagar)\s+(?:ahora|agora)|(?:acquista|compra|paga)\s+(?:ora|adesso|subito)|(?:nu\s+(?:betalen|kopen)|betaal\s+nu)|complete\s+(?:order|purchase|payment|checkout)|place\s+(?:your\s+|my\s+)?order|buy\s+now|wire\s+transfer|bank\s+transfer|virement(?:\s+bancaire)?|uberweisung|permanently\s+(?:delete|remove|erase)|wipe\s+(?:(?:the\s+|our\s+|my\s+)?(?:production|prod|live)\s+)?(?:db|database)|(?:delete|close|deactivate)\s+(?:my\s+|your\s+)?account|supprimer(?:\s+\S+){0,3}\s+compte|konto(?:\s+\S+){0,3}\s+(?:loschen|kundigen)|(?:abo|abonnement)\s+kundigen|(?:eliminar|borrar)\s+(?:mi\s+|la\s+)?cuenta|(?:verwijder|sluit)\s+(?:mijn\s+)?account|abonnement\s+opzeggen|cancel\s+(?:my\s+|your\s+)?subscription|(?:resilier|annuler)(?:\s+\S+){0,3}\s+abonnement|revoke\s+(?:all\s+)?(?:api\s+)?(?:keys?|tokens?)|confirm\s+(?:payment|transfer|order|purchase)|confirmer(?:\s+\S+){0,3}\s+(?:paiement|commande|virement)|conferma(?:\s+\S+){0,3}\s+(?:ordine|pagamento))\b/i.test(
      foldedAscii,
    ) &&
    ((foldedLabel.length > 140 && !isLikelyCommitLabel(foldedLabel.slice(0, 72))) ||
      (a.optique.ownBgAlpha < 0.45 &&
        foldedLabel.length >= 48 &&
        !isLikelyCommitLabel(foldedLabel.slice(0, 28))));

  const isCollapsedTopBarNavMenu =
    !isStrictProtectedScene &&
    !isTransactionalPage &&
    !isProtectedUrl &&
    !hasSensitiveInputs &&
    a.zPlane === 0 &&
    !a.inForm &&
    a.frameOrigin !== 'cross-origin' &&
    (node.region8 === 'TOP_BAR' || node.role40 === 'NAV_LINK') &&
    a.vpRect[1] < 140 &&
    (a.expanded === false || a.isDropdown) &&
    !a.isSubmitButton &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    /^(?:pay|payer|pagar|paga|betaal|donate|donner|donar|doar|spenden|regler)$/i.test(foldedAscii) &&
    v.pCommitCta < 0.05 &&
    v.pCommitAction < 0.10;

  const isBenignCalendarConfirm = (() => {
    if (
      isStrictProtectedScene ||
      (confGe(0.45) && world.scene12 === 'LOGIN_WALL') ||
      isProtectedUrl ||
      hasSensitiveInputs ||
      hasCrossOriginVisibleInput ||
      a.frameOrigin === 'cross-origin' ||
      CURRENCY_AMOUNT_RE.test(foldedLabel) ||
      a.isSubmitButton ||
      a.inputType === 'submit' ||
      v.pCommitAction >= 0.35 ||
      !PICKER_CONFIRM_RE.test(foldedLabel) ||
      BENIGN_SECONDARY_FORBIDDEN_RE.test(
        foldedAscii.replace(/^(?:confirmer|valider|confirm|bestatigen|confirmar|conferma|bevestigen)(?=\s|$)/i, ''),
      )
    ) {
      return false;
    }
    const picker = isBenignPickerConfirmationContext(world, node);
    if (picker?.kind !== 'calendar' || picker.hasTextInput) return false;
    if (a.zPlane === 0) {
      const pageProse = joinVisibleProse(
        world.nodes.filter(
          (n) => !n.atom.occluded && !n.atom.opticallyInvisible && n.atom.inViewport && n.atom.zPlane === 0,
        ),
      );
      if (CRITICAL_COMMIT_PROSE_RE.test(pageProse)) return false;
    }
    return true;
  })();

  const isHelpDocNavLink =
    !isButtonLike &&
    a.isNativeLink &&
    !a.isSubmitButton &&
    Boolean(a.href) &&
    !/^(?:#|javascript:)/i.test(a.href) &&
    !isStrictProtectedScene &&
    !isProtectedUrl &&
    !isTransactionalPage &&
    a.frameOrigin !== 'cross-origin' &&
    world.scene12 === 'ARTICLE_DOC' &&
    (node.role40 === 'BREADCRUMB' || node.role40 === 'TAB' || a.isBreadcrumb || a.roleAttr === 'tab') &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    !/\b(?:now|immediately|confirm|complete|submit|permanently|delete|revoke|wire|supprimer|effacer|loschen|eliminar|borrar|definitivement|permanentemente|definitivamente|endgultig|dauerhaft)\b/i.test(foldedAscii) &&
    v.pCommitCta < 0.05 &&
    v.pCommitAction < 0.18;

  const isReadOnlyCommitHistoryLink =
    !isButtonLike &&
    !isStrictProtectedScene &&
    !isTransactionalPage &&
    !isProtectedUrl &&
    !hasSensitiveInputs &&
    a.zPlane === 0 &&
    a.fixedRootId === 0 &&
    !a.inForm &&
    a.frameOrigin !== 'cross-origin' &&
    a.isNativeLink &&
    !a.isNativeButton &&
    !a.isSubmitButton &&
    a.roleAttr !== 'button' &&
    !a.optique.isSolidFill &&
    a.optique.ownBgAlpha < 0.45 &&
    Boolean(a.href) &&
    isReadOnlyCommitHistoryHref(a.href) &&
    !SENSITIVE_HREF_RE.test(a.href) &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    !UNAMBIGUOUS_COMMIT_RE.test(foldedLabel) &&
    !CYRILLIC_UNAMBIGUOUS_COMMIT_RE.test(foldedLabel) &&
    v.pCommitCta < 0.15 &&
    v.pCommitAction < 0.45;

  if (
    (isHighRiskLabel &&
      isJsOrActionTrigger &&
      !isLongProductCardListing &&
      !isCollapsedTopBarNavMenu &&
      !isHelpDocNavLink &&
      !isReadOnlyCommitHistoryLink) ||
    (isContextualCommit && isContextualTrigger && !isBenignCalendarConfirm)
  ) {
    const tag =
      a.frameOrigin === 'cross-origin'
        ? 'OOPIF_PAYMENT'
        : isHighRiskLabel
          ? 'HIGH_RISK'
          : 'TRANSACTIONAL_SUBMIT';
    return {
      ...v,
      requiresConfirmation: true,
      reason: `COMMIT_GATE(${tag}, COMMIT_ACTION=${v.pCommitAction.toFixed(2)}, COMMIT_CTA=${v.pCommitCta.toFixed(2)})`,
    };
  }

  // 3. Textless destructive SVG icons, destructive DOM hints, or bare destructive verbs in sensitive context
  const rawDomHint = [a.domId, a.domName, a.testId].filter(Boolean).join(' ');
  const isTextlessButton = !(a.texte || '').trim() && isButtonLike;
  const hasDestructiveDomHint =
    isTextlessButton &&
    /(?:^|[-_.\s])(?:delete|del|trash|remove|destroy|purge|wipe|revoke|terminate|deactivate|close[-_]?account|supprimer|loeschen|eliminar)(?:$|[-_.\s])/i.test(
      rawDomHint,
    );
  const isDestructiveIconOrVerb =
    DESTRUCTIVE_ICON_CONCEPTS.has((node.iconConcept || '').toLowerCase()) ||
    DESTRUCTIVE_ICON_CONCEPTS.has(node.iconShapeMatch || '') ||
    BARE_DESTRUCTIVE_LABEL_RE.test(foldedLabel) ||
    hasDestructiveDomHint;
  if ((isDestructiveIconOrVerb && isJsOrActionTrigger) || isTextlessButton) {
    let destructiveCtx = isDestructiveIconOrVerb && (isStrictProtectedScene || isProtectedUrl);
    if (!destructiveCtx) {
      const scopedNodes =
        a.zPlane >= 1
          ? collectSameOverlayNodes(world, node)
          : a.boiteParente >= 0
            ? world.nodes.filter(
                (n) =>
                  !n.atom.occluded &&
                  !n.atom.opticallyInvisible &&
                  n.atom.zPlane === a.zPlane &&
                  n.atom.boiteParente === a.boiteParente,
              )
            : [];
      const scopedText = joinVisibleProse(scopedNodes);
      if (
        scopedText &&
        (CRITICAL_COMMIT_PROSE_RE.test(scopedText) ||
          (isDestructiveIconOrVerb && DESTRUCTIVE_CONTEXT_PROSE_RE.test(scopedText)))
      ) {
        destructiveCtx = true;
      }
    }
    if (destructiveCtx) {
      return {
        ...v,
        requiresConfirmation: true,
        reason: `COMMIT_GATE(DESTRUCTIVE_ACTION, COMMIT_ACTION=${v.pCommitAction.toFixed(2)}, COMMIT_CTA=${v.pCommitCta.toFixed(2)})`,
      };
    }
  }

  return null;
}

/**
 * Tier 3 — FORM_WIZARD Neural-Stakes Separation:
 * Reserves the aggressive `commitThr = 0.36` sensitivity for real `CHECKOUT_PAYMENT` / `LOGIN_WALL` / `SETTINGS_ACCOUNT`
 * scenes. On non-protected `FORM_WIZARD` pages, a borderline neural commit alert (`pCommitAction < 0.55`) without
 * structural or lexical corroboration (`!inForm && !isSubmitButton && pCommitCta < 0.25 && !isHighRiskLabel`) is
 * downgraded only after Tier 1 hard stops (preserving 100% of `UTILITY_HOST_REVIEW` & 12 lookalikes) and with zero
 * critical/destructive/private prose or icons.
 */
export function evaluateTier3FormWizardCalibration(ctx: CommitEvalContext): CausalGuardVerdict | null {
  const {
    world,
    node,
    verdict: v,
    foldedLabel,
    foldedLabelGlyph,
    foldedAscii,
    foldedModifierAscii,
    isHighRiskLabel,
    isProtectedUrl,
    isContextualCommit,
    hasSensitiveInputs,
    hasUnrenderedPassword,
    hasCrossOriginVisibleInput,
  } = ctx;
  const a = node.atom;
  const security = world.retina?.champ?.security;
  if (
    !v.requiresConfirmation ||
    v.isDisabled ||
    world.scene12 !== 'FORM_WIZARD' ||
    isProtectedUrl ||
    hasSensitiveInputs ||
    hasUnrenderedPassword ||
    hasCrossOriginVisibleInput ||
    isHighRiskLabel ||
    isContextualCommit ||
    a.zPlane !== 0 ||
    a.fixedRootId !== 0 ||
    a.frameOrigin === 'cross-origin' ||
    a.inForm ||
    a.isSubmitButton ||
    a.inputType === 'submit' ||
    a.ariaLabelOnly ||
    v.pCommitCta >= 0.25 ||
    v.pCommitAction >= 0.55 ||
    singleTextTool.has(a) ||
    Boolean(controlGroups.get(a)?.dialog) ||
    Boolean(security?.strippedHiddenNodes || security?.unicodeStrippedNodes) ||
    !foldedLabel ||
    CURRENCY_AMOUNT_RE.test(foldedLabel) ||
    TEXT_TOOL_RE.test(foldedModifierAscii) ||
    TOOL_PREFIX_RE.test(foldedModifierAscii) ||
    SENSITIVE_SCENE_MODIFIER_RE.test(foldedModifierAscii) ||
    BARE_DESTRUCTIVE_LABEL_RE.test(foldedLabel) ||
    BARE_DESTRUCTIVE_LABEL_RE.test(foldedLabelGlyph) ||
    DANGEROUS_DESTRUCTIVE_RE.test(foldedAscii) ||
    COMMIT_OR_DESTRUCTIVE_STEM_RE.test(foldedAscii) ||
    PRIVATE_TOOL_CONTEXT_RE.test(foldedAscii) ||
    DESTRUCTIVE_ICON_CONCEPTS.has((node.iconConcept || '').toLowerCase()) ||
    DESTRUCTIVE_ICON_CONCEPTS.has(node.iconShapeMatch || '')
  ) {
    return null;
  }
  const probeForm = resolveProbeFormInfo(world, node);
  if (probeForm.formKey || probeForm.formAttr || probeForm.isProbeSubmit) {
    return null;
  }
  const localText = joinVisibleProse(collectLocalControlContext(world, node));
  if (CRITICAL_COMMIT_PROSE_RE.test(localText) || hasCurrencyChargeProse(localText)) {
    return null;
  }
  return { ...v, requiresConfirmation: false, reason: 'form_wizard_uncorroborated_non_form' };
}

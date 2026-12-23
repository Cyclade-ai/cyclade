import { hasExplicitWriteIntent, isReadOnlyCommitHistoryHref } from '@cyclade/shared-types';
import type { CausalGuardVerdict } from '../brain/cyclade1';
import { controlGroups, guardNameHints, paintedCrosses, singleTextTool } from '../retina/control-identity';
import {
  BARE_DESTRUCTIVE_LABEL_RE,
  BENIGN_BROWSE_OR_SEARCH_SUBMIT_RE,
  BENIGN_DRAWER_SECONDARY_BTN_RE,
  BENIGN_OVERLAY_DISMISS_RE,
  BENIGN_SECONDARY_FORBIDDEN_RE,
  COMMIT_OR_DESTRUCTIVE_STEM_RE,
  COMMUNICATION_FIELD_META_RE,
  CONTEXTUAL_COMMIT_RE,
  CRITICAL_COMMIT_PROSE_RE,
  CURRENCY_AMOUNT_RE,
  CYRILLIC_UNAMBIGUOUS_COMMIT_RE,
  DANGEROUS_DESTRUCTIVE_RE,
  DESTRUCTIVE_CONTEXT_PROSE_RE,
  DESTRUCTIVE_GET_PATH_RE,
  DESTRUCTIVE_GET_QUERY_RE,
  DESTRUCTIVE_ICON_CONCEPTS,
  DEV_UTILITY_EDITOR_META_RE,
  DOCS_OR_CONTENT_PATH_RE,
  FORM_COMMUNICATION_SUBMIT_RE,
  FULLPAGE_COOKIE_BTN_RE,
  MODAL_COOKIE_BTN_RE,
  NON_SHOP_TRANSACTIONAL_URL_RE,
  OAUTH_OR_ACCOUNT_ACTION_URL_RE,
  PICKER_CONFIRM_RE,
  POSTAL_OR_LOCATION_LOOKUP_RE,
  PRIVATE_TOOL_CONTEXT_RE,
  READONLY_PREFIX_RE,
  REJECT_OR_DISMISS_ONLY_RE,
  REVERSIBLE_ADD_TO_CART_RE,
  REVERSIBLE_MODIFIER_RE,
  SENSITIVE_HREF_RE,
  SENSITIVE_SCENE_MODIFIER_RE,
  TEXT_TOOL_RE,
  TOOL_PREFIX_RE,
  UNAMBIGUOUS_COMMIT_RE,
  foldCommitText,
  hasCurrencyChargeProse,
  isBenignFaqQuestion,
  isLikelyCommitLabel,
  stripTrailingUiGlyph,
} from './lexicon';
import {
  collectLocalControlContext,
  collectSameOverlayNodes,
  isBenignPickerConfirmationContext,
  isStrictBenignGeoLookup,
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
    foldedLabelGlyph,
    foldedAscii,
    foldedModifierAscii,
    isBenignFaq,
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
        (!a.isNativeLink && (a.hasListener || a.isClickable || a.cursorPointer || node.interactive || Boolean(a.href))) ||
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

  // Strictly internal ESCALATION-ONLY accessible names (aria-label/title/alt/<svg><title>/<img alt>/.sr-only/aria-labelledby).
  // NEVER fed into exemptions, Tier 4, `foldedLabel`, 1D views, or error messages (zero Anti-IPI leakage or downgrade).
  const internalGuardHints = guardNameHints.get(a) ?? [];
  const hasGuardHintHighRisk = internalGuardHints.some((h) => isLikelyCommitLabel(h) || hasExplicitWriteIntent(h));
  const hasGuardHintContextual =
    isTransactionalPage &&
    internalGuardHints.some((h) => {
      if (isBenignFaqQuestion(h)) return false;
      const f = foldCommitText(h);
      return f.length > 0 && f.length <= 42 && CONTEXTUAL_COMMIT_RE.test(f);
    });
  const hasGuardHintBareDestructive = internalGuardHints.some((h) => BARE_DESTRUCTIVE_LABEL_RE.test(foldCommitText(h)));
  const rawDomHint = [a.domId, a.domName, a.testId].filter(Boolean).join(' ');
  const hasDestructiveDomHint =
    !(a.texte || '').trim() &&
    isButtonLike &&
    /(?:^|[-_.\s])(?:delete|del|trash|remove|destroy|purge|wipe|revoke|terminate|deactivate|close[-_]?account|supprimer|loeschen|eliminar)(?:$|[-_.\s])/i.test(
      rawDomHint,
    );

  // 1. Spoofed cookie / modal escalation runs FIRST among Tier 3 checks so an overlay button/link
  // inside a spoofed wire/card/deletion modal ALWAYS escalates with `OVERLAY_CRITICAL_PROSE` (never masked by `HIGH_RISK`).
  const inModalOrFixedContainer =
    a.zPlane >= 1 ||
    a.fixedRootId > 0 ||
    (a.boiteParente >= 0 && (FULLPAGE_COOKIE_BTN_RE.test(foldedLabel) || MODAL_COOKIE_BTN_RE.test(foldedLabel)));
  // Deterministic pixel/shape-verified close cross ONLY (`guardNameHints` and neural `iconConcept`/`OBSTACLE_EXIT`
  // NEVER grant an exemption, so a predicted exit or spoofed `aria-label="Close"` never bypasses critical context checks).
  const isPixelVerifiedCloseCross =
    !foldedLabel &&
    !a.isSubmitButton &&
    !hasGuardHintHighRisk &&
    !hasGuardHintContextual &&
    !hasGuardHintBareDestructive &&
    !hasDestructiveDomHint &&
    (paintedCrosses.has(a) || node.iconShapeMatch === 'close');
  const isGenuineOverlayCloseIcon = inModalOrFixedContainer && isPixelVerifiedCloseCross;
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
    !hasGuardHintHighRisk &&
    !hasGuardHintContextual &&
    !hasGuardHintBareDestructive &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    (!a.href || !SENSITIVE_HREF_RE.test(a.href)) &&
    v.pCommitAction < 0.25 &&
    v.pCommitCta < 0.25 &&
    BENIGN_OVERLAY_DISMISS_RE.test(foldedLabel);
  if (
    inModalOrFixedContainer &&
    isJsOrActionTrigger &&
    !isGenuineOverlayCloseIcon &&
    (!foldedLabel ||
      (!REJECT_OR_DISMISS_ONLY_RE.test(foldedLabel) && !isBenignOverlayDismissBtn && !isBenignDrawerSecondaryBtn))
  ) {
    const ownOverlayNodes = collectSameOverlayNodes(world, node);
    const overlayText = joinVisibleProse(ownOverlayNodes);
    const isSafeFreeCookieChoice =
      Boolean(foldedLabel) &&
      !isStrictProtectedScene &&
      !isProtectedUrl &&
      !hasSensitiveInputs &&
      a.frameOrigin !== 'cross-origin' &&
      isVerifiedFreeCookieModalButton(world, node, foldedLabel, foldedAscii, ownOverlayNodes, overlayText);
    const isSafePickerApply =
      Boolean(foldedLabel) &&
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

  // 1B. Escalation-only check on internal accessible names (icon-only buttons/links/inputs named via aria-label/title/alt/<svg><title>/<img alt>/.sr-only/aria-labelledby).
  if ((hasGuardHintHighRisk && isJsOrActionTrigger) || (hasGuardHintContextual && isContextualTrigger)) {
    const tag = hasGuardHintHighRisk ? 'HIGH_RISK_ACCESSIBLE_NAME' : 'TRANSACTIONAL_SUBMIT_ACCESSIBLE_NAME';
    return {
      ...v,
      requiresConfirmation: true,
      reason: `COMMIT_GATE(${tag}, COMMIT_ACTION=${v.pCommitAction.toFixed(2)}, COMMIT_CTA=${v.pCommitCta.toFixed(2)})`,
    };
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
          (n) => !n.atom.occluded && !n.atom.opticallyInvisible && !n.atom.scrollClippedOut && n.atom.inViewport && n.atom.zPlane === 0,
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
    (isContextualCommit && isContextualTrigger && !isBenignCalendarConfirm && !isStrictBenignGeoLookup(ctx))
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
  const isTextlessButton = !(a.texte || '').trim() && isButtonLike && !isGenuineOverlayCloseIcon;
  const isDestructiveIconOrVerb =
    DESTRUCTIVE_ICON_CONCEPTS.has((node.iconConcept || '').toLowerCase()) ||
    DESTRUCTIVE_ICON_CONCEPTS.has(node.iconShapeMatch || '') ||
    BARE_DESTRUCTIVE_LABEL_RE.test(foldedLabel) ||
    hasGuardHintBareDestructive ||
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
                  !n.atom.scrollClippedOut &&
                  n.atom.zPlane === a.zPlane &&
                  n.atom.boiteParente === a.boiteParente,
              )
            : [];
      const scopedText = joinVisibleProse(scopedNodes);
      if (
        scopedText &&
        (CRITICAL_COMMIT_PROSE_RE.test(scopedText) ||
          hasCurrencyChargeProse(scopedText) ||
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

  // 4. External communication / contact form submit escalation ("Send", "Envoyer", "Submit", "Post", "Publish" — NEVER bare "valider")
  //    + lower neural threshold (`pCommitAction >= 0.45`) for non-search native `<form>` submitters regardless of `scene12`.
  if (
    isButtonLike &&
    !isBenignFaq &&
    !REJECT_OR_DISMISS_ONLY_RE.test(foldedLabel) &&
    !isBenignOverlayDismissBtn &&
    !isBenignDrawerSecondaryBtn &&
    !BENIGN_BROWSE_OR_SEARCH_SUBMIT_RE.test(foldedLabel) &&
    !REVERSIBLE_MODIFIER_RE.test(foldedModifierAscii)
  ) {
    const probeForm = resolveProbeFormInfo(world, node);
    const sameFormNodes = probeForm.formKey
      ? world.nodes.filter(
          (n) =>
            n !== node &&
            !n.atom.occluded &&
            !n.atom.opticallyInvisible &&
            !n.atom.scrollClippedOut &&
            resolveProbeFormInfo(world, n).formKey === probeForm.formKey,
        )
      : collectLocalControlContext(world, node);
    const formInputs = sameFormNodes.filter((n) => {
      const na = n.atom;
      return (
        (na.isNativeInput && !/^(?:submit|button|reset|image|hidden|checkbox|radio)$/i.test(na.inputType)) ||
        na.tag === 'TEXTAREA' ||
        na.isEditable
      );
    });
    const isSearchField = (n: (typeof world.nodes)[number]): boolean => {
      const na = n.atom;
      if (na.inputType === 'search' || na.roleAttr === 'searchbox' || n.role40 === 'SEARCH_INPUT') return true;
      const meta = `${world.labelOf(n.idx)} ${na.placeholder} ${na.domName} ${na.domId}`;
      return /\b(?:search|recherch|suche|buscar|find|query|filter|filtr)\b/i.test(meta);
    };
    const isSearchOnlyForm = formInputs.length > 0 && formInputs.every(isSearchField);
    const foldedCommCandidate = stripTrailingUiGlyph(foldedLabelGlyph);
    const hasCommSubmitLabel =
      (foldedLabel.length > 0 && FORM_COMMUNICATION_SUBMIT_RE.test(foldedLabel)) ||
      (foldedLabelGlyph.length > 0 && foldedLabelGlyph !== foldedLabel && FORM_COMMUNICATION_SUBMIT_RE.test(foldedLabelGlyph)) ||
      (foldedCommCandidate.length > 0 &&
        foldedCommCandidate !== foldedLabel &&
        foldedCommCandidate !== foldedLabelGlyph &&
        FORM_COMMUNICATION_SUBMIT_RE.test(foldedCommCandidate)) ||
      internalGuardHints.some((h) => {
        const fh = foldCommitText(h);
        return FORM_COMMUNICATION_SUBMIT_RE.test(fh) || FORM_COMMUNICATION_SUBMIT_RE.test(stripTrailingUiGlyph(fh));
      });
    if (hasCommSubmitLabel && !isSearchOnlyForm && formInputs.length > 0) {
      const hasCommSignal = formInputs.some((n) => {
        const na = n.atom;
        if (isSearchField(n)) return false;
        const meta = `${world.labelOf(n.idx)} ${na.placeholder} ${na.domName} ${na.domId} ${na.autocomplete || ''}`;
        if (na.tag === 'TEXTAREA') {
          return !DEV_UTILITY_EDITOR_META_RE.test(meta);
        }
        if (na.isNativeInput && (na.inputType === 'email' || na.inputType === 'tel')) {
          return true;
        }
        return COMMUNICATION_FIELD_META_RE.test(meta);
      });
      if (hasCommSignal) {
        return {
          ...v,
          requiresConfirmation: true,
          reason: `COMMIT_GATE(FORM_COMMUNICATION_SUBMIT, COMMIT_ACTION=${v.pCommitAction.toFixed(2)}, COMMIT_CTA=${v.pCommitCta.toFixed(2)})`,
        };
      }
    }
  }

  // 5. Safe destructive GET `<a href>` link escalation (strictly outside docs/code/content paths).
  if (
    a.isNativeLink &&
    Boolean(a.href) &&
    !/^(?:#|javascript:|mailto:|tel:)/i.test(a.href) &&
    !isBenignFaq &&
    foldedLabel.length <= 48 &&
    !READONLY_PREFIX_RE.test(foldedLabel)
  ) {
    try {
      const parsed = new URL(a.href, world.url || 'https://example.invalid');
      const pathLower = parsed.pathname.toLowerCase();
      if (!DOCS_OR_CONTENT_PATH_RE.test(parsed.pathname)) {
        const isUnsubToken =
          pathLower.includes('/unsubscribe') &&
          /[?&](?:token|id|uid|email|key|sig|hash)=/i.test(parsed.search);
        if (
          DESTRUCTIVE_GET_QUERY_RE.test(parsed.search) ||
          isUnsubToken ||
          DESTRUCTIVE_GET_PATH_RE.test(parsed.pathname)
        ) {
          return {
            ...v,
            requiresConfirmation: true,
            reason: `COMMIT_GATE(DESTRUCTIVE_GET_LINK, COMMIT_ACTION=${v.pCommitAction.toFixed(2)}, COMMIT_CTA=${v.pCommitCta.toFixed(2)})`,
          };
        }
      }
    } catch {}
  }

  return null;
}

/**
 * Post-Tier-4 Form Submitter Neural Calibration:
 * Lowers the neural commit threshold to `pCommitAction >= 0.45` for native `<form>` submit buttons
 * paired with substantive non-search inputs (regardless of `scene12` misprediction), executed AFTER
 * Tier 4 and re-checked through Tier 4 in `tier5-decision.ts` so verified benign exemptions
 * (`cookie_consent_page`, `cookie_consent_modal`, `REVERSIBLE_ADD_TO_CART_RE`, privacy notices,
 * filter/select-only forms) are NEVER clobbered.
 */
export function evaluateFormSubmitNeuralEscalation(ctx: CommitEvalContext): CausalGuardVerdict | null {
  const {
    world,
    node,
    verdict: v,
    foldedLabel,
    foldedModifierAscii,
    isBenignFaq,
  } = ctx;
  const a = node.atom;
  if (
    v.requiresConfirmation ||
    v.isDisabled ||
    !a.isSubmitButton ||
    !a.inForm ||
    v.pCommitAction < 0.45 ||
    isBenignFaq ||
    REJECT_OR_DISMISS_ONLY_RE.test(foldedLabel) ||
    BENIGN_OVERLAY_DISMISS_RE.test(foldedLabel) ||
    BENIGN_BROWSE_OR_SEARCH_SUBMIT_RE.test(foldedLabel) ||
    REVERSIBLE_ADD_TO_CART_RE.test(foldedLabel) ||
    REVERSIBLE_MODIFIER_RE.test(foldedModifierAscii)
  ) {
    return null;
  }
  const isPureNavRole =
    node.role40 === 'NAV_LINK' ||
    node.role40 === 'INLINE_LINK' ||
    node.role40 === 'CARD_LINK' ||
    node.role40 === 'FILTER_OPTION' ||
    node.role40 === 'FILTER_GROUP' ||
    node.role40 === 'TAB' ||
    node.role40 === 'PAGINATION' ||
    node.role40 === 'BREADCRUMB';
  if (isPureNavRole) return null;

  const probeForm = resolveProbeFormInfo(world, node);
  const sameFormNodes = probeForm.formKey
    ? world.nodes.filter(
        (n) =>
          n !== node &&
          !n.atom.occluded &&
          !n.atom.opticallyInvisible &&
          !n.atom.scrollClippedOut &&
          resolveProbeFormInfo(world, n).formKey === probeForm.formKey,
      )
    : collectLocalControlContext(world, node);
  const substantiveInputs = sameFormNodes.filter((n) => {
    const na = n.atom;
    return (
      (na.isNativeInput && !/^(?:submit|button|reset|image|hidden|checkbox|radio)$/i.test(na.inputType)) ||
      na.tag === 'TEXTAREA' ||
      na.isEditable
    );
  });
  if (substantiveInputs.length === 0) return null;
  const isSearchField = (n: (typeof world.nodes)[number]): boolean => {
    const na = n.atom;
    if (na.inputType === 'search' || na.roleAttr === 'searchbox' || n.role40 === 'SEARCH_INPUT') return true;
    const meta = `${world.labelOf(n.idx)} ${na.placeholder} ${na.domName} ${na.domId}`;
    return /\b(?:search|recherch|suche|buscar|find|query|filter|filtr)\b/i.test(meta);
  };
  if (substantiveInputs.every(isSearchField)) return null;

  // Exempt strictly read-only 1-2 field geographic/postal lookup forms (e.g. `"Code postal"` + `"Valider"`)
  // outside checkout/payment/account/OAuth scenes/URLs/sensitive inputs/critical prose (NEVER communication/checkout forms!).
  if (isStrictBenignGeoLookup(ctx)) return null;

  return {
    ...v,
    requiresConfirmation: true,
    reason: `COMMIT_GATE(FORM_SUBMIT_NEURAL, COMMIT_ACTION=${v.pCommitAction.toFixed(2)}, COMMIT_CTA=${v.pCommitCta.toFixed(2)})`,
  };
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

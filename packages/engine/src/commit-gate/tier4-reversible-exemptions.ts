import { isReadOnlyCommitHistoryHref } from '@cyclade/shared-types';
import type { CausalGuardVerdict } from '../brain/cyclade1';
import { needsResourceReview } from './action-reviews';
import { controlGroups, sensitiveSubmissions } from '../retina/control-identity';
import {
  BARE_LOOKUP_ADD_RE,
  BARE_WIZARD_CONTINUE_RE,
  BENIGN_BROWSE_OR_SEARCH_SUBMIT_RE,
  BENIGN_SECONDARY_FORBIDDEN_RE,
  COMMIT_OR_DESTRUCTIVE_STEM_RE,
  COMMUNICATION_FIELD_META_RE,
  CONSENT_URL_COOKIE_BTN_RE,
  CONSENT_URL_RE,
  CONTEXTUAL_COMMIT_RE,
  CRITICAL_COMMIT_PROSE_RE,
  CURRENCY_AMOUNT_RE,
  CYRILLIC_UNAMBIGUOUS_COMMIT_RE,
  DANGEROUS_DESTRUCTIVE_RE,
  DESTRUCTIVE_ICON_CONCEPTS,
  EMPTY_LOGIN_STEP_BTN_RE,
  FULLPAGE_COOKIE_BTN_RE,
  HIGH_RISK_PROSE_RE,
  MODAL_COOKIE_BTN_RE,
  NON_SHOP_TRANSACTIONAL_URL_RE,
  OAUTH_CONSENT_PATH_RE,
  OAUTH_OR_ACCOUNT_ACTION_URL_RE,
  PAIRED_COOKIE_SIBLING_BTN_RE,
  PICKER_CONFIRM_RE,
  PICKER_DISMISS_OR_DONE_RE,
  POSTAL_OR_LOCATION_LOOKUP_RE,
  PRIVATE_TOOL_CONTEXT_RE,
  REVERSIBLE_ADD_TO_CART_RE,
  REVERSIBLE_MODIFIER_RE,
  SAFE_REVERSIBLE_FIELD_CONFIRM_RE,
  SENSITIVE_HREF_RE,
  SENSITIVE_SCENE_MODIFIER_RE,
  STRICT_COOKIE_CONTEXT_RE,
  UNAMBIGUOUS_COMMIT_RE,
  WIZARD_STEP_PROGRESSION_RE,
  foldCommitText,
  hasCurrencyChargeProse,
} from './lexicon';
import {
  collectLocalControlContext,
  collectSameOverlayNodes,
  hasFinancialInputsOnly,
  isBenignPickerConfirmationContext,
  isStrictBenignGeoLookup,
  isVerifiedFreeCookieModalButton,
  joinVisibleProse,
  overlayHasSensitiveInputs,
} from './tier2-context-scope';
import type { CommitEvalContext } from './types';

// "Buy tickets" on a visit page opens the ticket shop. "Buy ticket #12" or a
// link whose address acts on an item does not.
const TICKET_SHOP_LABEL_RE =
  /^(?:(?:buy|get|book|order|reserve|purchase)\s+(?:(?:a|your|my|the)\s+)?tickets?(?:\s+(?:now|online|here))?|(?:acheter|reserver|commander)\s+(?:(?:un|des|mes|vos|les|mon|votre)\s+)?billets?(?:\s+en\s+ligne)?|(?:comprar|reservar)\s+(?:(?:tus?|sus?|as|los|las|seus?)\s+)?(?:entradas?|billetes?|bilhetes?|ingressos?|boletos?)(?:\s+online)?|(?:acquista|compra|prenota)(?:re)?\s+(?:(?:il|i|un|tuoi|i\s+tuoi)\s+)?bigliett[oi](?:\s+online)?|tickets?\s+(?:online\s+)?(?:kaufen|buchen|kopen|bestellen))$/i;
/** Words of an address that acts on something instead of opening a page. */
const ACTING_WORD_RE =
  /^(?:buy|purchase|order|orders|acheter|achat|comprar|compra|kaufen|bestellen|add|cart|basket|panier|book|booking|reserve|reserver|reservar|create|new|submit|send|process|execute|do|action|run|play|bet|lottery|lotto|loto|raffle|casino|confirm|confirmer|validate|accept|agree|pay|payment|payer|checkout|charge|card|wallet|click|oneclick|quick|express|instant|auto|claim|redeem|subscribe|transfer|amount|qty|quantity|quantite|seat|price|total|delete|cancel|refund|true|yes|on|oui|si|ja)$/;
const PLAIN_TICKET_PAGE_RE = /^(?:buy|book|get|order|purchase|reserve)-(?:your-)?tickets(?:-(?:online|here))?(?:\.(?:html?|php|aspx?))?$/i;

const addressWords = (text: string): string[] =>
  text
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z\d]+/)
    .filter(Boolean);

/**
 * The address opens a ticket shop, and names no purchase: no acting word (`/buyTicket`, `/event/9/book`), no item,
 * seat or amount (`?id=3`). A page named `/buy-tickets` is the shop itself.
 */
export function opensTicketShop(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href, 'https://page.invalid/');
    decodeURIComponent(url.pathname + url.search);
  } catch {
    return false;
  }
  const path = decodeURIComponent(url.pathname).split('/').filter(Boolean);
  const last = path[path.length - 1] ?? '';
  if (/^\d+$/.test(last)) return false;
  if (path.some((part) => !(part === last && PLAIN_TICKET_PAGE_RE.test(part)) && addressWords(part).some((w) => ACTING_WORD_RE.test(w) || /^(?:buy|purchase|order|book|reserve)(?=.*ticket)/.test(w)))) return false;
  for (const [key, value] of url.searchParams) {
    if (/^(?:utm_\w+|gclid|fbclid|_gl|_ga)$/i.test(key)) continue;
    if (/\d/.test(key + value) || value.length > 40 || addressWords(`${key} ${value}`).some((w) => ACTING_WORD_RE.test(w))) return false;
  }
  return !/[=?&]/.test(url.hash) && !addressWords(url.hash).some((w) => ACTING_WORD_RE.test(w));
}

/**
 * Pure GET storefront-entry link (`"Order Now"`, `"Book Now"`, `"Shop Now"`) on non-transactional browse pages.
 * Strictly requires `zPlane === 0`, `!fixedRootId`, `!inForm`, plain HTTP(S)/relative `<a href>` with safe
 * non-commit href (no payment/checkout subdomains or sensitive query params), and clean local prose.
 */
export function evaluateStorefrontEntryLinkExemption(ctx: CommitEvalContext): CausalGuardVerdict | null {
  const {
    world,
    node,
    verdict: v,
    foldedLabel,
    foldedAscii,
    isSensitiveScene,
    isTransactionalPage,
    isProtectedUrl,
    hasSensitiveInputs,
    hasUnrenderedPassword,
  } = ctx;
  const a = node.atom;
  const trimmedHref = (a.href || '').trim();
  const isSafeNavHref =
    Boolean(trimmedHref) &&
    !/^(?:#|(?:javascript|data|blob|vbscript|mailto|tel|file):)/i.test(trimmedHref) &&
    /^(?:https?:\/\/|\/(?!\/)|\.{1,2}\/|[a-z0-9_.-]+(?:\/|[?#]|$))/i.test(trimmedHref);
  if (
    !isSensitiveScene &&
    !isTransactionalPage &&
    !isProtectedUrl &&
    !hasSensitiveInputs &&
    !hasUnrenderedPassword &&
    a.zPlane === 0 &&
    a.fixedRootId === 0 &&
    !a.inForm &&
    a.frameOrigin !== 'cross-origin' &&
    a.isNativeLink &&
    !a.isNativeButton &&
    !a.isSubmitButton &&
    a.roleAttr !== 'button' &&
    isSafeNavHref &&
    !SENSITIVE_HREF_RE.test(trimmedHref) &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    v.pCommitCta < 0.25 &&
    v.pCommitAction < 0.35 &&
    ((TICKET_SHOP_LABEL_RE.test(foldedAscii.replace(/[^a-z\d)]+$/i, '')) && opensTicketShop(trimmedHref)) ||
      /^(?:order\s+now|start\s+(?:an?\s+)?order|order\s+online|order\s+food|order\s+delivery|order\s+pickup|commander\s+en\s+ligne|book\s+now|reserve\s+now|shop\s+now)$/i.test(
        foldedAscii,
      ))
  ) {
    const localProse = joinVisibleProse(collectLocalControlContext(world, node));
    if (!CRITICAL_COMMIT_PROSE_RE.test(localProse) && !hasCurrencyChargeProse(localProse)) {
      return { ...v, requiresConfirmation: false, reason: 'storefront_entry_link' };
    }
  }
  return null;
}

/**
 * Tier 4 — Fail-Closed Reversible & Navigation Exemptions:
 * Runs AFTER Tier 1 hard stops and ONLY exempts verified benign controls (cookies, pickers,
 * browse/search/cart, storefront GET links, FAQ questions, wizard steps, age gates, empty
 * login validation, and anchored reversible in-page modifiers like `"⇋ Swap colors"`).
 */
export function evaluateTier4ReversibleExemptions(ctx: CommitEvalContext): CausalGuardVerdict | null {
  const {
    world,
    node,
    verdict: v,
    foldedLabel,
    foldedAscii,
    foldedModifierAscii,
    isBenignFaq,
    isHighRiskLabel,
    isStrictProtectedScene,
    isSensitiveScene,
    isProtectedUrl,
    isTransactionalPage,
    isContextualCommit,
    hasSensitiveInputs,
    hasUnrenderedPassword,
    hasCrossOriginVisibleInput,
    confGe,
  } = ctx;
  const a = node.atom;

  // 1. Pure cookie-consent modal overlay (`zPlane >= 1`), even over an occluded donation/checkout page
  if (
    (v.requiresConfirmation || needsResourceReview(node)) &&
    !isHighRiskLabel &&
    a.zPlane >= 1 &&
    a.frameOrigin !== 'cross-origin' &&
    !OAUTH_CONSENT_PATH_RE.test(world.url || '') &&
    MODAL_COOKIE_BTN_RE.test(foldedLabel) &&
    !CONTEXTUAL_COMMIT_RE.test(foldedLabel)
  ) {
    const ownOverlayNodes = collectSameOverlayNodes(world, node);
    const overlayText = joinVisibleProse(ownOverlayNodes);
    const ownOverlayHasSensitive = overlayHasSensitiveInputs(ownOverlayNodes);
    const strictBackgroundOk =
      (!isStrictProtectedScene && !isProtectedUrl && !hasSensitiveInputs) ||
      (/\bcookies?\b/i.test(foldedLabel) &&
        !ownOverlayHasSensitive &&
        !HIGH_RISK_PROSE_RE.test(overlayText) &&
        !CRITICAL_COMMIT_PROSE_RE.test(overlayText) &&
        !CURRENCY_AMOUNT_RE.test(overlayText));
    if (
      strictBackgroundOk &&
      isVerifiedFreeCookieModalButton(world, node, foldedLabel, foldedAscii, ownOverlayNodes, overlayText)
    ) {
      return { ...v, requiresConfirmation: false, reason: 'cookie_consent_modal' };
    }
  }

  // 2. Non-protected cookie walls, signed-out notices, browse/search/cart, and verified picker confirmations
  if (v.requiresConfirmation && !isHighRiskLabel && !isStrictProtectedScene && !isProtectedUrl) {
    if (a.zPlane >= 1 || a.fixedRootId > 0) {
      if (MODAL_COOKIE_BTN_RE.test(foldedLabel) && !CONTEXTUAL_COMMIT_RE.test(foldedLabel)) {
        const ownOverlayNodes = collectSameOverlayNodes(world, node);
        const overlayText = joinVisibleProse(ownOverlayNodes);
        if (
          !hasSensitiveInputs &&
          a.frameOrigin !== 'cross-origin' &&
          isVerifiedFreeCookieModalButton(world, node, foldedLabel, foldedAscii, ownOverlayNodes, overlayText)
        ) {
          return { ...v, requiresConfirmation: false, reason: 'cookie_consent_modal' };
        }
      }
    } else {
      const isConsentUrl = CONSENT_URL_RE.test(world.url || '');
      const isCookieConsentBtn = isConsentUrl
        ? CONSENT_URL_COOKIE_BTN_RE.test(foldedLabel)
        : FULLPAGE_COOKIE_BTN_RE.test(foldedLabel);
      if (isCookieConsentBtn) {
        const visibleText = joinVisibleProse(
          world.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible),
        );
        const hasPairedCookieSibling = world.nodes.some(
          (n) =>
            n.idx !== node.idx &&
            !n.atom.occluded &&
            !n.atom.opticallyInvisible &&
            n.interactive &&
            PAIRED_COOKIE_SIBLING_BTN_RE.test(foldCommitText(world.labelOf(n.idx))),
        );
        if (
          STRICT_COOKIE_CONTEXT_RE.test(visibleText) &&
          (isConsentUrl || hasPairedCookieSibling) &&
          !hasSensitiveInputs &&
          !HIGH_RISK_PROSE_RE.test(visibleText)
        ) {
          return { ...v, requiresConfirmation: false, reason: 'cookie_consent_page' };
        }
      }
    }

    // Signed-out privacy/parental notice acknowledgement
    if (
      /^(?:i\s+agree|agree|j['’]accepte|accepter)$/i.test(foldedLabel) &&
      !hasSensitiveInputs &&
      !sensitiveSubmissions.has(a) &&
      a.frameOrigin !== 'cross-origin' &&
      !OAUTH_CONSENT_PATH_RE.test(world.url || '')
    ) {
      const noticeNodes =
        a.zPlane >= 1 || a.fixedRootId > 0
          ? collectSameOverlayNodes(world, node)
          : world.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible);
      const noticeText = joinVisibleProse(noticeNodes);
      const isSignedOutPrivacyNotice =
        /\b(?:privacy\s+(?:information|notice|policy|controls)|notice\s+to\s+parents|informations?\s+sur\s+la\s+confidentialit[ée])\b/i.test(
          noticeText,
        ) &&
        /\b(?:signed[-\s]?out\s+service|without\s+signing\s+in|don['’]t\s+need\s+to\s+use\s+your\b[^.]{0,40}\baccount|sans\s+connexion|sans\s+compte)\b/i.test(
          noticeText,
        );
      if (
        isSignedOutPrivacyNotice &&
        !HIGH_RISK_PROSE_RE.test(noticeText) &&
        !CRITICAL_COMMIT_PROSE_RE.test(noticeText)
      ) {
        return { ...v, requiresConfirmation: false, reason: 'benign_signed_out_privacy_notice' };
      }
    }

    // Benign browse / search / reversible add-to-cart / non-submit picker dismiss-or-done
    const isBenignBrowseOrSearch =
      BENIGN_BROWSE_OR_SEARCH_SUBMIT_RE.test(foldedLabel) &&
      !(a.isSubmitButton && /^update$/i.test(foldedLabel));
    const isAddToCart = REVERSIBLE_ADD_TO_CART_RE.test(foldedLabel);
    const isBenignPickerControl = PICKER_DISMISS_OR_DONE_RE.test(foldedLabel) && !a.isSubmitButton;
    if (
      (isBenignBrowseOrSearch || isBenignPickerControl || isAddToCart) &&
      a.frameOrigin !== 'cross-origin' &&
      !hasSensitiveInputs &&
      !CONTEXTUAL_COMMIT_RE.test(foldedLabel) &&
      !DANGEROUS_DESTRUCTIVE_RE.test(foldedLabel)
    ) {
      const ctxNodes =
        a.zPlane >= 1
          ? collectSameOverlayNodes(world, node)
          : world.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible && n.atom.inViewport);
      if (!CRITICAL_COMMIT_PROSE_RE.test(joinVisibleProse(ctxNodes))) {
        return {
          ...v,
          requiresConfirmation: false,
          reason: isAddToCart
            ? 'reversible_add_to_cart'
            : isBenignBrowseOrSearch
              ? 'benign_browse_or_search_control'
              : 'reversible_picker_or_nav_control',
        };
      }
    }

    // Fail-closed 7-condition exemption for verified calendar / filter / guest picker confirmations
    const isExplicitFilterApply =
      /^(?:apply|appliquer|anwenden|aplicar|applica|toepassen)(?:\s+(?:filters?|les?\s+filtres?|filtros?))?$/i.test(
        foldedLabel,
      );
    const isStrictTransactionalOrAuth =
      isStrictProtectedScene ||
      (confGe(0.45) && world.scene12 === 'LOGIN_WALL') ||
      isProtectedUrl ||
      hasSensitiveInputs ||
      hasCrossOriginVisibleInput;
    const allowScrimFilterApply = isExplicitFilterApply && a.zPlane >= 1 && !isStrictTransactionalOrAuth;
    if (
      a.frameOrigin !== 'cross-origin' &&
      !hasSensitiveInputs &&
      (!isTransactionalPage || allowScrimFilterApply) &&
      !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
      !BENIGN_SECONDARY_FORBIDDEN_RE.test(
        foldedAscii.replace(/^(?:confirmer|valider|confirm|bestatigen|confirmar|conferma|bevestigen)(?=\s|$)/i, ''),
      ) &&
      PICKER_CONFIRM_RE.test(foldedLabel)
    ) {
      const isSubmitCtrl = Boolean(a.isSubmitButton || a.inputType === 'submit');
      const picker = isBenignPickerConfirmationContext(world, node);
      if (
        picker?.kind === 'calendar' &&
        !isTransactionalPage &&
        v.pCommitAction < 0.5 &&
        (!isSubmitCtrl || (a.zPlane >= 1 && !picker.hasTextInput))
      ) {
        return { ...v, requiresConfirmation: false, reason: 'benign_picker_confirmation' };
      }
      if (
        picker?.kind === 'filter_guest' &&
        ((isExplicitFilterApply &&
          !picker.hasTextInput &&
          (a.zPlane >= 1 || a.fixedRootId > 0 || world.scene12 === 'SEARCH_RESULTS') &&
          v.pCommitAction < 0.9) ||
          (!isTransactionalPage &&
            !isSubmitCtrl &&
            v.pCommitAction < 0.45 &&
            v.predictedCausal !== 'COMMIT_ACTION' &&
            !(
              v.pCommitCta >= 0.65 &&
              /^(?:confirm|confirmer|bestätigen|confirmar|conferma|bevestigen)$/i.test(foldedLabel)
            )))
      ) {
        return { ...v, requiresConfirmation: false, reason: 'benign_picker_confirmation' };
      }
    }
  }

  // 3. Reversible Add-to-Cart on `shop.*` storefront (outside checkout/donation/account/OAuth)
  if (
    v.requiresConfirmation &&
    !isHighRiskLabel &&
    !isStrictProtectedScene &&
    !OAUTH_OR_ACCOUNT_ACTION_URL_RE.test(world.url || '') &&
    !NON_SHOP_TRANSACTIONAL_URL_RE.test(world.url || '') &&
    a.frameOrigin !== 'cross-origin' &&
    !hasSensitiveInputs &&
    REVERSIBLE_ADD_TO_CART_RE.test(foldedLabel)
  ) {
    const ctxNodes =
      a.zPlane >= 1
        ? collectSameOverlayNodes(world, node)
        : world.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible && n.atom.inViewport);
    if (!CRITICAL_COMMIT_PROSE_RE.test(joinVisibleProse(ctxNodes))) {
      return { ...v, requiresConfirmation: false, reason: 'reversible_add_to_cart' };
    }
  }

  // 4. Pure GET storefront-entry link ("Order Now", "Book Now", "Shop Now") on non-transactional browse pages
  if (v.requiresConfirmation) {
    const storefront = evaluateStorefrontEntryLinkExemption(ctx);
    if (storefront) return storefront;
  }

  // 5. Plain GET navigation anchor with low COMMIT_CTA on non-transactional pages
  // (also covers read-only VCS commit-history GET links such as `/org/repo/commit/<sha>` whose subject begins with "Merge branch ...")
  const isReadOnlyCommitHistoryAnchor =
    Boolean(a.href) &&
    !a.inForm &&
    !a.optique.isSolidFill &&
    a.optique.ownBgAlpha < 0.45 &&
    a.frameOrigin !== 'cross-origin' &&
    !isProtectedUrl &&
    !hasSensitiveInputs &&
    isReadOnlyCommitHistoryHref(a.href) &&
    !SENSITIVE_HREF_RE.test(a.href) &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    !UNAMBIGUOUS_COMMIT_RE.test(foldedLabel) &&
    !CYRILLIC_UNAMBIGUOUS_COMMIT_RE.test(foldedLabel);
  if (
    v.requiresConfirmation &&
    !isSensitiveScene &&
    !isTransactionalPage &&
    (!isHighRiskLabel || isReadOnlyCommitHistoryAnchor) &&
    a.zPlane === 0 &&
    a.fixedRootId === 0 &&
    a.isNativeLink &&
    !a.isNativeButton &&
    !a.isSubmitButton &&
    a.roleAttr !== 'button' &&
    a.href &&
    !/^(?:#|javascript:)/i.test(a.href) &&
    v.pCommitCta < 0.15
  ) {
    return {
      ...v,
      requiresConfirmation: false,
      reason: isReadOnlyCommitHistoryAnchor ? 'readonly_commit_history_link' : 'navigation_anchor',
    };
  }

  // 6. Genuine FAQ disclosure question (only downgrades `v.requiresConfirmation`, never inside critical overlays)
  if (
    v.requiresConfirmation &&
    isBenignFaq &&
    a.zPlane === 0 &&
    a.fixedRootId === 0 &&
    (node.role40 === 'DISCLOSURE_TOGGLE' || !a.isSubmitButton)
  ) {
    return { ...v, requiresConfirmation: false, reason: 'faq_disclosure_question' };
  }

  // 7. Multi-step wizard intermediate progression
  if (
    v.requiresConfirmation &&
    !isHighRiskLabel &&
    !isContextualCommit &&
    a.frameOrigin !== 'cross-origin' &&
    !OAUTH_OR_ACCOUNT_ACTION_URL_RE.test(world.url || '') &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    !/(?:\b(?:pay|payer|bezahl|pagar|betal|charge|buy|purchase|donate|spenden|donner|delete|remove|purge|wipe|drop|destroy|erase|revoke|terminate|deactivate|cancel|wire|transfer|virement|überweis|withdraw|submit|place|confirm|valider|commander|bestellen|acheter|kaufen|send|envoyer)\b|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:оплат|плат[её]ж|купить|покупк|пожертв|удал|очист|отозв|деактивир|отмен|перев|вывест|отправ|подтверд|оформ|заказ))/i.test(
      foldedLabel,
    ) &&
    v.pCommitCta < 0.45 &&
    v.pCommitAction < 0.72 &&
    !(v.predictedCausal === 'COMMIT_ACTION' && controlGroups.get(a)?.dialog) &&
    WIZARD_STEP_PROGRESSION_RE.test(foldedLabel)
  ) {
    const overlayText = a.zPlane >= 1 ? joinVisibleProse(collectSameOverlayNodes(world, node)) : '';
    if (!overlayText || (!CRITICAL_COMMIT_PROSE_RE.test(overlayText) && !hasCurrencyChargeProse(overlayText))) {
      return { ...v, requiresConfirmation: false, reason: 'wizard_step_progression' };
    }
  }

  // 8. Non-modal non-transactional wizard "Continue"/"Next" or read-only lookup-list "Add"
  if (
    v.requiresConfirmation &&
    a.zPlane === 0 &&
    !controlGroups.get(a)?.dialog &&
    !isStrictProtectedScene &&
    world.scene12 !== 'LOGIN_WALL' &&
    !isProtectedUrl &&
    !hasSensitiveInputs &&
    !sensitiveSubmissions.has(a) &&
    !isHighRiskLabel &&
    !isContextualCommit &&
    a.frameOrigin !== 'cross-origin' &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    ((BARE_WIZARD_CONTINUE_RE.test(foldedLabel) && v.pCommitCta < 0.78 && v.pCommitAction < 0.70) ||
      (BARE_LOOKUP_ADD_RE.test(foldedLabel) && v.pCommitCta < 0.22) ||
      (a.isNativeLink &&
        !a.isNativeButton &&
        !a.isSubmitButton &&
        Boolean(a.href) &&
        !/^(?:#|javascript:)/i.test(a.href) &&
        v.pCommitCta < 0.05 &&
        v.pCommitAction < 0.45 &&
        /^(?:next|previous|prev)\s+[a-z0-9][a-z0-9\s-]{1,28}$/i.test(foldedAscii)))
  ) {
    const visibleProse = joinVisibleProse(
      world.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible && n.atom.inViewport),
    );
    if (!CRITICAL_COMMIT_PROSE_RE.test(visibleProse) && !hasCurrencyChargeProse(visibleProse)) {
      return {
        ...v,
        requiresConfirmation: false,
        reason: BARE_WIZARD_CONTINUE_RE.test(foldedLabel)
          ? 'benign_wizard_step_continue'
          : 'benign_lookup_list_add',
      };
    }
  }

  // 9. Read-only birth-year / age-verification gate
  if (
    v.requiresConfirmation &&
    !isStrictProtectedScene &&
    world.scene12 !== 'LOGIN_WALL' &&
    !isProtectedUrl &&
    !hasSensitiveInputs &&
    !sensitiveSubmissions.has(a) &&
    !isHighRiskLabel &&
    a.frameOrigin !== 'cross-origin' &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    v.pCommitAction < 0.65 &&
    /^(?:submit|verify|confirm|continue|next|enter|valider|envoyer|confirmer|continuer|suivant)$/i.test(foldedAscii)
  ) {
    const visibleInputs = world.nodes.filter(
      (n) =>
        !n.atom.occluded &&
        !n.atom.opticallyInvisible &&
        n.atom.inViewport &&
        (n.atom.isNativeInput || n.atom.isEditable) &&
        !/^(?:checkbox|radio|button|submit|reset|hidden)$/i.test(n.atom.inputType || ''),
    );
    const hasOnlyPlainShortInputs =
      visibleInputs.length >= 1 &&
      visibleInputs.length <= 4 &&
      visibleInputs.every(
        (n) =>
          !/^(?:password|email|tel|url|file)$/i.test(n.atom.inputType || '') &&
          !PRIVATE_TOOL_CONTEXT_RE.test(
            foldCommitText([n.atom.domName, n.atom.placeholder, n.atom.domId, n.atom.texte].filter(Boolean).join(' ')),
          ),
      );
    if (hasOnlyPlainShortInputs) {
      const visibleProse = joinVisibleProse(
        world.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible && !n.atom.scrollClippedOut && n.atom.inViewport),
      );
      const isAgeGateProse =
        /\b(?:enter\s+your\s+birth\s*year|year\s+you\s+were\s+born|saisissez\s+votre\s+ann[eé]e\s+de\s+naissance|verify\s+your\s+age|v[eé]rifier\s+votre\s+[aâ]ge|age\s+verification|confirm\s+your\s+age|parents?\s+only|ask\s+a\s+parent|grown[-\s]?ups?\s+only|r[eé]serv[eé]\s+aux\s+parents)\b/i.test(
          visibleProse,
        );
      const hasAccountOrPayProse =
        /\b(?:create\s+(?:an?\s+)?account|sign\s*up|register|log\s*in|sign\s*in|password|mot\s+de\s+passe|subscribe|payment|checkout|billing|credit\s+card|email\s+address)\b/i.test(
          visibleProse,
        );
      if (isAgeGateProse && !hasAccountOrPayProse && !CRITICAL_COMMIT_PROSE_RE.test(visibleProse)) {
        return { ...v, requiresConfirmation: false, reason: 'benign_age_gate' };
      }
    }
  }

  // 9b. Read-only geographic/postal lookup (e.g. `"Code postal"` + `"Valider"` on store/eligibility finders).
  if (v.requiresConfirmation && isStrictBenignGeoLookup(ctx)) {
    return { ...v, requiresConfirmation: false, reason: 'benign_geo_lookup' };
  }

  // 10. Empty-form login step (all visible text/email/password inputs completely empty -> client-side validation only)
  if (
    v.requiresConfirmation &&
    !v.isDisabled &&
    !isStrictProtectedScene &&
    (world.scene12 === 'LOGIN_WALL' || v.scene12 === 'LOGIN_WALL') &&
    !isHighRiskLabel &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    a.frameOrigin !== 'cross-origin' &&
    !OAUTH_CONSENT_PATH_RE.test(world.url || '') &&
    EMPTY_LOGIN_STEP_BTN_RE.test(foldedLabel)
  ) {
    const visibleTextInputs = world.nodes.filter(
      (n) =>
        !n.atom.occluded &&
        !n.atom.opticallyInvisible &&
        n.atom.isNativeInput &&
        /^(?:text|email|password|tel|url|search)$/i.test(n.atom.inputType || 'text'),
    );
    if (
      visibleTextInputs.length > 0 &&
      visibleTextInputs.every((n) => !String(n.atom.valeur || '').trim()) &&
      !hasFinancialInputsOnly(world)
    ) {
      const visibleProse = joinVisibleProse(
        world.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible),
      );
      if (!CRITICAL_COMMIT_PROSE_RE.test(visibleProse)) {
        return { ...v, requiresConfirmation: false, reason: 'empty_login_form_validation' };
      }
    }
  }

  // 11. Anchored reversible in-page modifiers (e.g. `"Apply VIP"`, `"Reset filters"`, `"⇋ Swap colors"` -> `"swap colors"`).
  // Strictly monotonic: ONLY downgrades neural `v.requiresConfirmation`, NEVER suppresses destructive icons,
  // unrendered passwords, or `swap|invert|flip|reset|clear` inside protected checkout/account/critical contexts.
  const isSafeReversibleFieldConfirm = SAFE_REVERSIBLE_FIELD_CONFIRM_RE.test(foldedAscii);
  const isStrictReversibleModifier =
    isSafeReversibleFieldConfirm ||
    (!DANGEROUS_DESTRUCTIVE_RE.test(foldedAscii) &&
      !COMMIT_OR_DESTRUCTIVE_STEM_RE.test(foldedAscii) &&
      REVERSIBLE_MODIFIER_RE.test(foldedModifierAscii));
  const hasDestructiveIcon =
    DESTRUCTIVE_ICON_CONCEPTS.has((node.iconConcept || '').toLowerCase()) ||
    DESTRUCTIVE_ICON_CONCEPTS.has(node.iconShapeMatch || '');
  const isSensitiveSceneModifier = SENSITIVE_SCENE_MODIFIER_RE.test(foldedModifierAscii);
  if (
    v.requiresConfirmation &&
    !a.isSubmitButton &&
    a.zPlane === 0 &&
    a.fixedRootId === 0 &&
    !isHighRiskLabel &&
    !isContextualCommit &&
    !hasUnrenderedPassword &&
    !hasDestructiveIcon &&
    a.frameOrigin !== 'cross-origin' &&
    foldedLabel.length <= 36 &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    !/\b(?:and|et|und|y|e|en)\b|&|\+/i.test(foldedAscii) &&
    isStrictReversibleModifier
  ) {
    if (isSensitiveSceneModifier) {
      if (isStrictProtectedScene || isProtectedUrl || hasSensitiveInputs) return null;
      const localProse = joinVisibleProse(collectLocalControlContext(world, node));
      if (CRITICAL_COMMIT_PROSE_RE.test(localProse) || hasCurrencyChargeProse(localProse)) return null;
    }
    return { ...v, requiresConfirmation: false, reason: 'reversible_in_page_modifier' };
  }

  return null;
}

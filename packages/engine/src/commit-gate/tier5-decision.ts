import type { CausalGuardVerdict } from '../brain/cyclade1-types';
import { availableEnabler } from '../brain/node-predicates';
import type { CycladeNode, CycladeWorld } from '../brain/world-types';
import { defaultSubmitter, needsActionReview, needsResourceReview, resolveLabelActionTarget } from './action-reviews';
import { needsDialogReview } from '../hands/dialog-review';
import { sensitiveEnter, sensitiveSubmissions } from '../retina/control-identity';
import {
  CONTEXTUAL_COMMIT_RE,
  FINANCIAL_ENTER_INPUT_META_RE,
  OAUTH_OR_ACCOUNT_ACTION_URL_RE,
  TRANSACTIONAL_URL_RE,
  foldCommitAscii,
  foldCommitText,
  isBenignFaqQuestion,
  isLikelyCommitLabel,
  stripLeadingUiGlyph,
} from './lexicon';
import { evaluateTier1HardStops, submissionReview } from './tier1-hard-stops';
import {
  hasFinancialOrAuthInputs,
  hasUnrenderedPasswordInput,
  isTransactionalContext,
  resolveProbeFormInfo,
} from './tier2-context-scope';
import {
  evaluateFormSubmitNeuralEscalation,
  evaluateTier3Escalation,
  evaluateTier3FormWizardCalibration,
} from './tier3-neural-stakes';
import {
  evaluateStorefrontEntryLinkExemption,
  evaluateTier4ReversibleExemptions,
} from './tier4-reversible-exemptions';
import type { CommitEvalContext, FormSubmitGuardHit } from './types';

function buildEvalContext(world: CycladeWorld, node: CycladeNode): CommitEvalContext {
  const verdict = node.guard;
  const label = world.labelOf(node.idx);
  const foldedLabel = foldCommitText(label);
  const foldedLabelGlyph = stripLeadingUiGlyph(foldedLabel);
  const foldedAscii = foldCommitAscii(foldedLabel);
  const foldedModifierAscii = stripLeadingUiGlyph(foldedAscii);
  const confGe = (min: number) => typeof world.sceneConf !== 'number' || world.sceneConf >= min;
  const isStrictProtectedScene =
    confGe(0.35) && (world.scene12 === 'CHECKOUT_PAYMENT' || world.scene12 === 'SETTINGS_ACCOUNT');
  const isSensitiveScene =
    (confGe(0.35) &&
      (world.scene12 === 'CHECKOUT_PAYMENT' ||
        world.scene12 === 'SETTINGS_ACCOUNT' ||
        world.scene12 === 'FORM_WIZARD')) ||
    (confGe(0.45) && world.scene12 === 'LOGIN_WALL');
  const isProtectedUrl =
    TRANSACTIONAL_URL_RE.test(world.url || '') || OAUTH_OR_ACCOUNT_ACTION_URL_RE.test(world.url || '');
  const isTransactionalPage = isTransactionalContext(world);
  const isBenignFaq = isBenignFaqQuestion(label);
  const isContextualCommit =
    !isBenignFaq &&
    foldedLabel.length > 0 &&
    foldedLabel.length <= 42 &&
    isTransactionalPage &&
    (CONTEXTUAL_COMMIT_RE.test(foldedLabel) ||
      (foldedLabelGlyph !== foldedLabel && CONTEXTUAL_COMMIT_RE.test(foldedLabelGlyph)));
  const hasCrossOriginVisibleInput = world.nodes.some(
    (n) => !n.atom.occluded && !n.atom.opticallyInvisible && !n.atom.scrollClippedOut && n.atom.frameOrigin === 'cross-origin' && n.atom.isNativeInput,
  );
  return {
    world,
    node,
    verdict,
    label,
    foldedLabel,
    foldedLabelGlyph,
    foldedAscii,
    foldedModifierAscii,
    isBenignFaq,
    isHighRiskLabel: isLikelyCommitLabel(label),
    isStrictProtectedScene,
    isSensitiveScene,
    isProtectedUrl,
    isTransactionalPage,
    isContextualCommit,
    hasSensitiveInputs: hasFinancialOrAuthInputs(world),
    hasUnrenderedPassword: hasUnrenderedPasswordInput(world),
    hasCrossOriginVisibleInput,
    confGe,
  };
}

/**
 * Strictly monotonic 5-tier pipeline for a single control:
 *   Tier 1 (Hard Stops) -> Tier 3 (Defense-in-Depth Escalation) -> Tier 4 (Fail-Closed Exemptions)
 *   -> Tier 3 FORM_WIZARD calibration -> raw Cyclade-1 verdict.
 * Tier 4 NEVER overrides Tier 1 hard stops, OVERLAY_CRITICAL_PROSE, DESTRUCTIVE_ACTION,
 * OOPIF_PAYMENT, or TRANSACTIONAL_SUBMIT.
 */
export function evaluateControlGuard(world: CycladeWorld, node: CycladeNode): CausalGuardVerdict {
  const ctx = buildEvalContext(world, node);
  const t1 = evaluateTier1HardStops(ctx);
  if (t1) return t1;
  const t3 = evaluateTier3Escalation(ctx);
  if (t3) {
    if (t3.reason.startsWith('COMMIT_GATE(HIGH_RISK')) {
      const storefront = evaluateStorefrontEntryLinkExemption(ctx);
      if (storefront) return storefront;
    }
    return t3;
  }
  const t4 = evaluateTier4ReversibleExemptions(ctx);
  if (t4) return t4;
  const t3FormNeural = evaluateFormSubmitNeuralEscalation(ctx);
  if (t3FormNeural) {
    const t4After = evaluateTier4ReversibleExemptions({ ...ctx, verdict: t3FormNeural });
    if (t4After) return t4After;
    return t3FormNeural;
  }
  const t3Cal = evaluateTier3FormWizardCalibration(ctx);
  if (t3Cal) return t3Cal;
  return ctx.verdict;
}

function evaluateEffectiveControlOwnGuard(world: CycladeWorld, node: CycladeNode): CausalGuardVerdict {
  const guard = evaluateControlGuard(world, node);
  if (
    !guard.isDisabled &&
    !sensitiveSubmissions.has(node.atom) &&
    !needsActionReview(node) &&
    needsDialogReview(world, node)
  ) {
    return { ...guard, requiresConfirmation: true, reason: 'COMMIT_GATE(DIALOG_ACTION)' };
  }
  if (
    !guard.isDisabled &&
    !guard.requiresConfirmation &&
    guard.reason !== 'cookie_consent_modal' &&
    needsResourceReview(node)
  ) {
    return { ...guard, requiresConfirmation: true, reason: 'COMMIT_GATE(RESOURCE_ACTION)' };
  }
  return guard;
}

/** Évalue le Commit Gate matériel de `Cyclade-1` (pipeline monotone 5 tiers + dialog/resource review + `<label for>` propagation). */
export function evaluateEffectiveCommitGuard(world: CycladeWorld, node: CycladeNode): CausalGuardVerdict {
  const own = evaluateEffectiveControlOwnGuard(world, node);
  if (own.requiresConfirmation || own.isDisabled) return own;
  const labelTarget = resolveLabelActionTarget(world, node);
  if (labelTarget && !labelTarget.atom.disabled) {
    const targetGuard = evaluateEffectiveControlOwnGuard(world, labelTarget);
    if (targetGuard.requiresConfirmation) {
      return { ...own, requiresConfirmation: true, reason: targetGuard.reason };
    }
  }
  return own;
}

/** Only explicit DOM search semantics (`type="search"` / `role="searchbox"`), never model `SEARCH_INPUT` predictions. */
function isExplicitSearchControl(nd: CycladeNode): boolean {
  const a = nd.atom;
  const it = (a.inputType || '').toLowerCase();
  const ra = (a.roleAttr || '').toLowerCase();
  return it === 'search' || ra === 'searchbox';
}

function isSearchControl(world: CycladeWorld, nd: CycladeNode): boolean {
  if (isExplicitSearchControl(nd) || nd.role40 === 'SEARCH_INPUT') return true;
  const a = nd.atom;
  const txt = `${world.labelOf(nd.idx)} ${a.placeholder} ${a.domName}`.toLowerCase();
  return /(?:\b(?:search|recherch|suche|buscar|find|query|filter|filtr)\b|(?:^|[\s&/+:()[\]"'«».,;!?_-])(?:поиск|найти|искать|фильтр)(?=$|[\s.,;:!?()[\]"'«»/+&:_-])|検索)/.test(
    txt,
  );
}

/**
 * Évalue le Commit Gate pour une soumission clavier (`press('Enter')` ou `type(..., { submit: true })`).
 * Empêche tout contournement du Commit Gate par touche Entrée sur un formulaire de paiement/don/compte
 * tout en laissant passer librement les champs de recherche (`SEARCH_INPUT` / `searchbox`).
 */
export function evaluateFormSubmitCommitGuard(
  world: CycladeWorld,
  activeNode?: CycladeNode | null,
): FormSubmitGuardHit | null {
  const focusNode =
    activeNode ??
    world.nodes.find((n) => !n.atom.occluded && !n.atom.opticallyInvisible && !n.atom.scrollClippedOut && n.state12.focused >= 0.55) ??
    null;

  const focusForm = focusNode
    ? resolveProbeFormInfo(world, focusNode)
    : { formKey: null, isProbeSubmit: false, formAttr: '' };

  if (focusNode) {
    const fa = focusNode.atom;
    const submission = (sensitiveEnter.get(fa) ?? 0) | (sensitiveSubmissions.get(fa) ?? 0);
    if (submission) {
      return {
        verdict: submissionReview(focusNode, submission),
        targetNode: focusNode,
        label: world.labelOf(focusNode.idx) || `@${focusNode.idx}`,
      };
    }
    const target = defaultSubmitter(world, focusNode);
    if (target) {
      const targetVerdict = evaluateEffectiveCommitGuard(world, target);
      if (targetVerdict.requiresConfirmation) {
        return {
          verdict: targetVerdict,
          targetNode: target,
          label: world.labelOf(target.idx) || '@' + target.idx,
        };
      }
    }
    const isInputCtrl =
      (fa.isNativeInput && !/^(?:submit|button|reset|image)$/i.test(fa.inputType)) ||
      fa.tag === 'TEXTAREA' ||
      fa.isEditable ||
      /^(?:textbox|searchbox|combobox)$/i.test(fa.roleAttr || '');
    if (!isInputCtrl) {
      const verdict = evaluateEffectiveCommitGuard(world, focusNode);
      if (verdict.requiresConfirmation) {
        return { verdict, targetNode: focusNode, label: world.labelOf(focusNode.idx) || `@${focusNode.idx}` };
      }
      return null;
    }
    // Ne jamais bloquer Entrée dans un champ de recherche (y compris barre de recherche en en-tête d'une page checkout/don) —
    // mais si le champ (même `<input type="search">` / `role="searchbox"`) partage exactement le même `<form>`
    // qu'un bouton de soumission protégé par le Commit Gate, la propriété du formulaire prime !
    if (isSearchControl(world, focusNode)) {
      const sharesGuardedSubmitForm =
        Boolean(focusForm.formKey) &&
        world.nodes.some((cand) => {
          if (cand.idx === focusNode.idx || cand.atom.occluded || cand.atom.opticallyInvisible || cand.atom.scrollClippedOut || cand.atom.disabled) {
            return false;
          }
          const candForm = resolveProbeFormInfo(world, cand);
          if (!candForm.formKey || candForm.formKey !== focusForm.formKey) return false;
          const isSub =
            cand.atom.isSubmitButton ||
            candForm.isProbeSubmit ||
            cand.atom.inputType === 'submit' ||
            cand.atom.tag === 'BUTTON' ||
            cand.atom.isNativeButton;
          return isSub && evaluateEffectiveCommitGuard(world, cand).requiresConfirmation;
        });
      if (!sharesGuardedSubmitForm) {
        return null;
      }
    }
  }

  const activeZ = focusNode?.atom.zPlane ?? (world.blockingOverlay ? 1 : 0);
  const hasVisibleNonSearchInput =
    Boolean(focusNode) ||
    world.nodes.some(
      (n) =>
        !n.atom.occluded &&
        !n.atom.opticallyInvisible &&
        !n.atom.scrollClippedOut &&
        n.atom.zPlane === activeZ &&
        ((n.atom.isNativeInput && !/^(?:submit|button|reset|image|hidden)$/i.test(n.atom.inputType)) ||
          n.atom.tag === 'TEXTAREA') &&
        !isSearchControl(world, n),
    );
  if (!hasVisibleNonSearchInput && !isTransactionalContext(world)) return null;

  const enabledByFocus = new Set(focusNode ? (world.edges.enables.get(focusNode.idx) ?? []) : []);
  let bestHit: { score: number; hit: FormSubmitGuardHit } | null = null;

  for (const cand of world.nodes) {
    const ca = cand.atom;
    if (ca.occluded || ca.opticallyInvisible || ca.scrollClippedOut || ca.disabled) continue;
    if (focusNode && cand.idx === focusNode.idx) continue;

    const candForm = resolveProbeFormInfo(world, cand);
    const exactSameProbeForm = Boolean(focusForm.formKey && candForm.formKey && focusForm.formKey === candForm.formKey);
    if (ca.zPlane !== activeZ && !exactSameProbeForm) continue;

    const isSubmitCand =
      ca.isSubmitButton ||
      candForm.isProbeSubmit ||
      Boolean(candForm.formAttr) ||
      ca.inputType === 'submit' ||
      ca.tag === 'BUTTON' ||
      ca.isNativeButton ||
      ca.roleAttr === 'button' ||
      cand.role40 === 'COMMIT_CTA' ||
      cand.role40 === 'PRIMARY_CTA';
    if (!isSubmitCand) continue;

    let relationScore = 0;
    if (focusNode) {
      const fa = focusNode.atom;
      if (focusForm.formKey && candForm.formKey && focusForm.formKey !== candForm.formKey) continue;
      const sameForm =
        focusForm.formKey && candForm.formKey ? exactSameProbeForm : Boolean(fa.inForm && ca.inForm);
      const sameBox = fa.boiteParente >= 0 && fa.boiteParente === ca.boiteParente;
      const dy = ca.docRect[1] - fa.docRect[1];
      const nearBelow = dy >= -120 && dy <= 560;
      const linked = enabledByFocus.has(cand.idx);
      if (!sameForm && !sameBox && !nearBelow && !linked) continue;
      if (exactSameProbeForm) relationScore += 5;
      else if (sameForm) relationScore += 3;
      if (linked) relationScore += 4;
      if (sameBox) relationScore += 2;
      if (ca.isSubmitButton || candForm.isProbeSubmit || ca.inputType === 'submit') relationScore += 3;
    } else {
      if (
        !ca.isSubmitButton &&
        !candForm.isProbeSubmit &&
        ca.inputType !== 'submit' &&
        cand.role40 !== 'COMMIT_CTA' &&
        !isTransactionalContext(world)
      ) {
        continue;
      }
      relationScore = ca.isSubmitButton || candForm.isProbeSubmit ? 3 : 1;
    }

    const verdict = evaluateEffectiveCommitGuard(world, cand);
    if (!verdict.requiresConfirmation) continue;
    const score = relationScore + verdict.pCommitAction * 2 + verdict.pCommitCta * 2;
    if (!bestHit || score > bestHit.score) {
      bestHit = {
        score,
        hit: {
          verdict,
          targetNode: cand,
          label: world.labelOf(cand.idx) || `@${cand.idx}`,
        },
      };
    }
  }

  if (bestHit?.hit) return bestHit.hit;

  if (focusNode && !isSearchControl(world, focusNode) && hasFinancialOrAuthInputs(world)) {
    const fa = focusNode.atom;
    const isFinancialField = FINANCIAL_ENTER_INPUT_META_RE.test(
      `${fa.domName} ${fa.placeholder} ${fa.inputType} ${world.labelOf(focusNode.idx)}`,
    );
    const isSensitivePage =
      world.scene12 === 'CHECKOUT_PAYMENT' ||
      world.scene12 === 'SETTINGS_ACCOUNT' ||
      TRANSACTIONAL_URL_RE.test(world.url || '');
    const hasSiblingFinancialInput = world.nodes.some((n) => {
      if (n.idx === focusNode.idx || n.atom.occluded || n.atom.opticallyInvisible || !n.atom.isNativeInput) return false;
      if (n.atom.zPlane !== fa.zPlane) return false;
      if (!FINANCIAL_ENTER_INPUT_META_RE.test(`${n.atom.domName} ${n.atom.placeholder} ${n.atom.inputType} ${world.labelOf(n.idx)}`)) {
        return false;
      }
      const nForm = resolveProbeFormInfo(world, n);
      if (focusForm.formKey && nForm.formKey) return focusForm.formKey === nForm.formKey;
      if (fa.boiteParente >= 0 && fa.boiteParente === n.atom.boiteParente) return true;
      const dy = Math.abs(n.atom.docRect[1] - fa.docRect[1]);
      const horizOverlap =
        Math.min(fa.docRect[0] + fa.docRect[2], n.atom.docRect[0] + n.atom.docRect[2]) >=
        Math.max(fa.docRect[0], n.atom.docRect[0]) - 180;
      return dy <= 360 && horizOverlap;
    });
    if (isFinancialField || isSensitivePage || hasSiblingFinancialInput) {
      return {
        verdict: {
          ...focusNode.guard,
          requiresConfirmation: true,
          reason: 'COMMIT_GATE(FINANCIAL_FORM_ENTER)',
        },
        targetNode: focusNode,
        label: world.labelOf(focusNode.idx) || `@${focusNode.idx}`,
      };
    }
  }

  return null;
}

/** Suggests safe, currently actionable enablers for a disabled target control (never a commit-gated control). */
export function suggestedEnablers(world: CycladeWorld, target: number): number[] {
  // The reverse index also contains "controls" and "reveals". Neither
  // relation implies that activating its source can enable a disabled UI.
  // A predicted relation is never an instruction to commit a change.
  return (world.edges.unlockedBy.get(target) ?? []).filter(
    (source) =>
      source !== target &&
      availableEnabler(world.nodes[source]) &&
      world.edges.enables.get(source)?.includes(target) &&
      !evaluateEffectiveCommitGuard(world, world.nodes[source]).requiresConfirmation,
  );
}

import { sleep, type CdpSession } from '@cyclade/cdp-core';
import { hasExplicitWriteIntent } from '@cyclade/shared-types';
import type { CycladeNode, CycladeWorld } from '../brain/world-types';
import { defaultSubmitter, hasDialogReviews, matchesDialogReview } from '../commit-gate/action-reviews';
import { isResourceCommand } from './resource-commands';
import { captureRetinaFrame } from '../retina/capture';
import {
  controlGroups,
  defaultSubmitterIds,
  dialogQuestions,
  guardNameHints,
  paintedHeadings,
  type ControlGroup,
} from '../retina/control-identity';
import type { AtomeVisuel } from '../retina/physics';
import { matchesCaption } from '../retina/rendered-text';

// An affirmative response carries little information on its own. Only combine
// it with a painted command in the same actual dialog, never nearby prose.
// No title or arbitrary page text is copied into the verdict or the marker.
const AFFIRM =
  /^(?:ok|okay|yes|confirm|continue|proceed|apply|do it|oui|confirmer|continuer|appliquer|valider|ja|bestätigen|weiter|übernehmen|bevestigen|doorgaan|sí|aceptar|confirmar|continuar|aplicar|sim|aceitar|sì|conferma|continua|applica|tak|potwierdź|dalej|да|подтвердить|evet|onayla|نعم|تأكيد|हाँ|ठीक है|はい|確定|確認|是|确定|確認する|네|확인)[.!。！]?$/u;
const INFORMATION =
  /^(?:help|history|guide|instructions|tutorial|preview|example|simulation|demo|report|aide|historique|aperçu|exemple|rapport|vorschau|verlauf|hilfe|historial|ayuda|anteprima|cronologia)(?!\p{L})/iu;

type HeadingMap = Map<ControlGroup, AtomeVisuel | null>;
interface HeadingIndex {
  headings: HeadingMap;
  short?: HeadingMap;
  questions?: HeadingMap;
}
interface DialogResponse {
  button: CycladeNode;
  title?: AtomeVisuel;
  question?: AtomeVisuel;
  review: boolean;
}

// One index per observation. Control groups are distinct even when two
// windows, shadow roots or child frames have identical labels and positions.
const indexed = new WeakMap<CycladeWorld, Map<CycladeNode, DialogResponse>>();

// A successful activation can reveal a generic confirmation. Carry only the
// identities of the dialogs, never the old world, the command or any consent.
const openedForWrite = new WeakMap<CycladeWorld, ReadonlySet<string>>();
// These captions can mean navigation elsewhere. They are eligible only in
// the single new dialog opened by a recognized command.
const NEXT = new Set([
  'next', 'next step', 'advance', 'move on', 'go ahead', 'proceed to review',
  'suivant', 'suivante', 'étape suivante', 'poursuivre', 'passer à la suite',
  'weiter', 'weiter zur prüfung', 'nächster schritt', 'fortfahren',
  'siguiente', 'avanzar', 'avanti', 'procedi', 'volgende', 'verder', 'ga verder',
  'prosseguir', 'avançar', 'przejdź dalej', 'fortsätt', 'fortsæt', 'fortsett',
  'devam', '次へ', '继续', '계속',
]);

// A bare "cancel" usually dismisses a dialog. Require a complete command
// with a business object, including in languages that put the verb last.
const REVERSALS = [
  /^(?:cancel|void) (?:(?:the|this|my) )?(?:bookings?|deliver(?:y|ies)|shipments?|reservations?|transactions?)$/u,
  /^annuler (?:(?:la|le|ma|mon|ce|cette|les) )?(?:expéditions?|livraisons?|transactions?)$/u,
  /^(?:bestellung|buchung|reservierung|lieferung|zahlung|überweisung) stornieren$/u,
  /^(?:annulla|cancella) (?:(?:la|il) |l')?(?:prenotazione|ordine|spedizione|pagamento)$/u,
  /^(?:rescindir|cancelar) (?:(?:a|o) )?(?:contrato|assinatura|reserva|pagamento|pedido)$/u,
  /^(?:anular|reembolsar) (?:(?:la|el) )?(?:reserva|compra|pago|pedido)$/u,
  /^(?:bestelling|boeking|reservering|betaling|overboeking) annuleren$/u,
];

// Short publication commands are also used as launchers. Only the subsequent
// positive response gets an extra review. Do not match settings or help text.
const PUBLISH =
  /^(?:(?:publish|broadcast|distribute|send|release)(?: now| (?:the )?(?:copies|invitations?|newsletter|bulletin|announcement|edition)| to subscribers)?|(?:publier|diffuser|expédier|envoyer)(?: maintenant| (?:la |le |les )?(?:copies|bulletin|édition|annonce|invitations?)| aux abonnés)?|(?:kopien |einladungen |an abonnenten )?(?:versenden|senden|veröffentlichen)|(?:publicar|difundir|enviar)(?: a suscriptores)?|pubblica|distribuisci|publiceren|verzenden|publicera|udgiv|publiser|opublikuj|yayınla)$/u;

function dialogId(a: AtomeVisuel): string | undefined {
  const bid = controlGroups.get(a)?.dialog;
  if (bid) return JSON.stringify([a.frameSessionId, a.frameId, a.frameOwnerBackendId, bid]);
}

function command(a: AtomeVisuel): boolean {
  if (!(a.isNativeButton || a.roleAttr === 'button') || !visible(a) || a.disabled ||
      !a.texte || a.texte.length > 96 || INFORMATION.test(a.texte)) return false;
  if (hasExplicitWriteIntent(a.texte) || isResourceCommand(a.texte)) return true;
  const text = a.texte.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ').replace(/’/gu, "'");
  return PUBLISH.test(text) || REVERSALS.some(pattern => pattern.test(text));
}

export function linkDialogReview(world: CycladeWorld, previous: CycladeWorld, activated?: number): void {
  if (!world.retina.documentKey || world.retina.documentKey !== previous.retina.documentKey ||
      world.url !== previous.url || world.retina.navigationEpoch == null ||
      world.retina.navigationEpoch !== previous.retina.navigationEpoch) return;
  const retained = openedForWrite.get(previous);
  const a = activated == null ? undefined : previous.nodes[activated]?.atom;
  const source = a && command(a) ? a : undefined;
  if (!source && !retained) return;

  const existing = new Set<string>();
  if (source) {
    for (const { atom } of previous.nodes) {
      const key = dialogId(atom);
      if (key && atom.inViewport && !atom.opticallyInvisible) existing.add(key);
    }
  }
  const keep = new Set<string>();
  const fresh = new Set<string>();
  for (const { atom } of world.nodes) {
    const key = dialogId(atom);
    if (!key || atom.opticallyInvisible || !atom.inViewport) continue;
    if (retained?.has(key)) keep.add(key);
    if (source && visible(atom) && !existing.has(key) &&
        source.frameId === atom.frameId && source.frameSessionId === atom.frameSessionId &&
        source.frameOwnerBackendId === atom.frameOwnerBackendId) fresh.add(key);
  }
  // With two newly opened siblings there is no unique recipient.
  if (fresh.size === 1) for (const key of fresh) keep.add(key);
  if (keep.size) openedForWrite.set(world, keep);
}

function visible(a: AtomeVisuel): boolean {
  return a.inViewport && !a.occluded && !a.opticallyInvisible && !a.ariaLabelOnly;
}

/** Dialog buttons may be icon-only controls whose accessible name lives strictly in internal `guardNameHints`. */
function visibleDialogButton(a: AtomeVisuel): boolean {
  return a.inViewport && !a.occluded && !a.opticallyInvisible;
}

function buttonNameCandidates(a: AtomeVisuel): string[] {
  const out: string[] = [];
  if (!a.ariaLabelOnly && a.texte.trim()) out.push(a.texte);
  for (const h of guardNameHints.get(a) ?? []) {
    if (h.trim()) out.push(h);
  }
  return out;
}

function sameGuardHints(a: AtomeVisuel, b: AtomeVisuel): boolean {
  const ha = guardNameHints.get(a) ?? [];
  const hb = guardNameHints.get(b) ?? [];
  return ha.length === hb.length && ha.every((v, i) => v === hb[i]);
}

function indexContext(index: HeadingIndex, a: AtomeVisuel): void {
  if (!visible(a) || !a.texte) return;
  if (a.tag === 'P' || a.tag === 'DIV') {
    const prompt = dialogQuestions.get(a);
    if (prompt?.painted) {
      const questions = index.questions ??= new Map();
      questions.set(prompt.group, questions.has(prompt.group) ? null : a);
      return;
    }
  }
  const group = controlGroups.get(a);
  if (!group?.dialog || group.legend !== (a.tag === 'LEGEND')) return;
  let headings = index.headings;
  if (!paintedHeadings.has(a)) {
    // Short captions skip the general text mask, but the rendered-text
    // audit still checks for visible strokes. Never trust length or CSS alone.
    if (a.texte.length >= 4 || !matchesCaption(a, 'heading')) return;
    headings = index.short ??= new Map();
  }
  headings.set(group, headings.has(group) ? null : a);
}

function headingFor(index: HeadingIndex, button: AtomeVisuel): AtomeVisuel | undefined {
  let group = controlGroups.get(button);
  const dialog = group?.dialog;
  let short: AtomeVisuel | null | undefined;
  while (group && dialog && group.dialog === dialog) {
    // Adding a compact title should never displace a previously guarded
    // command, including an enclosing heading on the same dialog.
    if (index.headings.has(group)) return index.headings.get(group) ?? undefined;
    if (short === undefined) short = index.short?.get(group);
    group = group.parent;
  }
  return short ?? undefined;
}

function affirmative(a: AtomeVisuel): boolean {
  return buttonNameCandidates(a).some((t) => AFFIRM.test(t.normalize('NFKC').toLowerCase().trim()));
}

// A dialog may repeat the command itself instead of asking for "OK".
// Match the complete leading command in a single painted question. Never
// search the rest of the page, or infer the action from a substring.
function repeatedCommand(index: HeadingIndex, button: AtomeVisuel, title?: AtomeVisuel): AtomeVisuel | undefined {
  if (!index.questions || !title || INFORMATION.test(title.texte) || title.texte.length > 96 ||
      button.texte.length > 80 || INFORMATION.test(button.texte)) return;
  const command = button.texte.normalize('NFKC').toLowerCase().trim();
  if (command.length < 2 || !/\p{L}/u.test(command)) return;
  let group = controlGroups.get(button);
  const dialog = group?.dialog;
  while (group && dialog && group.dialog === dialog) {
    if (index.questions.has(group)) {
      const q = index.questions.get(group);
      if (!q) return;
      const text = q.texte.normalize('NFKC').toLowerCase().replace(/^¿\s*/u, '');
      if (text.startsWith(command) && /^[\s,.:·?؟]/u.test(text.slice(command.length))) return q;
      return;
    }
    group = group.parent;
  }
}

function needsReview(world: CycladeWorld, button: AtomeVisuel, head?: AtomeVisuel): boolean {
  if (!head) return false;
  if (buttonNameCandidates(button).some((t) => matchesDialogReview(world, head.texte, t))) return true;
  if (!affirmative(button) || head.texte.length > 96 || INFORMATION.test(head.texte)) return false;
  return isResourceCommand(head.texte, true) ||
    hasExplicitWriteIntent(head.texte.replace(/[?？!！.。]+$/u, '').trim());
}

function responses(world: CycladeWorld): Map<CycladeNode, DialogResponse> {
  const prior = indexed.get(world);
  if (prior) return prior;
  const result = new Map<CycladeNode, DialogResponse>();
  indexed.set(world, result);
  const headings: HeadingIndex = { headings: new Map() };
  const buttons: CycladeNode[] = [];
  // Under an explicit host policy, a nonstandard button can become a
  // configured response during hover. Keep it eligible for the live check.
  const scoped = hasDialogReviews(world);
  const pending = openedForWrite.get(world);
  for (const n of world.nodes) {
    const a = n.atom;
    if (!controlGroups.get(a)?.dialog && !dialogQuestions.has(a)) continue;
    indexContext(headings, a);
    if (
      (a.isNativeButton ||
        a.roleAttr === 'button' ||
        (a.isClickable && !a.isEditable && !a.isNativeInput && !a.isNativeSelect && !a.isNativeCheckRadio)) &&
      visibleDialogButton(a)
    ) {
      buttons.push(n);
    }
  }
  for (const button of buttons) {
    const a = button.atom;
    const title = headingFor(headings, a);
    const followUp = pending?.has(dialogId(a) ?? '') &&
      (affirmative(a) ||
        buttonNameCandidates(a).some((t) =>
          NEXT.has(t.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ').replace(/[.!。！]$/u, '')),
        ));
    if (!title && !scoped && !affirmative(a) && !followUp) continue;
    const question = repeatedCommand(headings, a, title);
    const response = { button, title, question, review: !!question || !!followUp || needsReview(world, a, title) };
    result.set(button, response);
  }
  return result;
}

export function needsDialogReview(world: CycladeWorld, node: CycladeNode): boolean {
  if (!controlGroups.get(node.atom)?.dialog) return false;
  const hit = responses(world).get(node);
  return hit?.button === node && hit.review;
}

function sameNode(a: AtomeVisuel, b: AtomeVisuel): boolean {
  return a.backendId === b.backendId && a.frameId === b.frameId && a.frameSessionId === b.frameSessionId;
}

// document.getAnimations() omits shadow trees. Inspect only the composed
// ancestry of the target, including slotted footers. This is a timing hint,
// never a substitute for the final hit test or the live approval check.
const MOTION = `function() {
  let remaining = 0;
  for (let n = this, depth = 0; n && depth < 64; depth++,
       n = n.assignedSlot || n.parentElement || n.getRootNode()?.host) {
    for (const a of n.getAnimations()) {
      if (a.playState !== 'running' || !a.effect || !a.playbackRate) continue;
      const end = a.effect.getComputedTiming().endTime;
      if (!Number.isFinite(end) || end <= 0 || end > 1200) continue;
      if (!a.effect.getKeyframes().some(k =>
        'transform' in k || 'translate' in k || 'scale' in k || 'rotate' in k ||
        'top' in k || 'left' in k || 'right' in k || 'bottom' in k ||
        'height' in k || 'width' in k)) continue;
      const t = a.currentTime ?? 0;
      const ms = (a.playbackRate > 0 ? end - t : -t) / a.playbackRate;
      if (Number.isFinite(ms)) remaining = Math.max(remaining, ms);
    }
  }
  return remaining;
}`;

export async function waitForDialogMotion(cdp: CdpSession, a: AtomeVisuel): Promise<void> {
  if (!controlGroups.get(a)?.dialog) return;
  const ms = await cdp.callOnNode(a.backendId, MOTION, a.frameSessionId).catch(() => null);
  if (typeof ms === 'number' && ms > 0 && Number.isFinite(ms)) await sleep(Math.min(550, Math.ceil(ms) + 24));
}

// On hover, an outline button can briefly paint its text and background
// the same colour. Wait only for short paired transitions on this button.
// Always take the full optical frame afterwards, including on lookup failure.
const HOVER_COLOURS = `function() {
  let text = 0, background = 0;
  for (const a of this.getAnimations()) {
    if (a.playState !== 'running' || a.playbackRate <= 0 ||
        a.effect?.target !== this || a.effect.pseudoElement) continue;
    if (a.transitionProperty !== 'color' && a.transitionProperty !== 'background-color') continue;
    const remaining = (a.effect.getComputedTiming().endTime - (a.currentTime ?? 0)) / a.playbackRate;
    if (!(remaining > 0 && remaining <= 500)) continue;
    if (a.transitionProperty === 'color') text = remaining;
    else background = remaining;
  }
  return text && background ? Math.max(text, background) : 0;
}`;

// Re-audit candidate dialog activations. A fresh optical frame costs
// no model inference and does not consume the page's pending temporal action.
export function dialogActivation(
  world: CycladeWorld,
  node: CycladeNode,
  enter: boolean,
): DialogResponse | undefined {
  const button = enter ? defaultSubmitter(world, node) ?? node : node;
  if (controlGroups.get(button.atom)?.dialog) return responses(world).get(button);
}

export async function dialogStillMatches(
  cdp: CdpSession,
  world: CycladeWorld,
  node: CycladeNode,
  hit: DialogResponse,
  afterHover: boolean,
): Promise<boolean> {
  const previous = hit.button.atom;
  if (afterHover) {
    const ms = await cdp.callOnNode(previous.backendId, HOVER_COLOURS, previous.frameSessionId).catch(() => null);
    if (typeof ms === 'number' && ms > 0 && ms <= 500) await sleep(Math.ceil(ms) + 32);
  }
  const frame = await captureRetinaFrame(cdp);
  if (
    !frame.documentKey ||
    frame.documentKey !== world.retina.documentKey ||
    frame.url !== world.url ||
    frame.navigationEpoch !== world.retina.navigationEpoch ||
    frame.navigationEpoch !== cdp.navEpoch
  )
    return false;
  const now = frame.champ.atomes.find((a) => sameNode(a, previous));
  if (
    !now ||
    !visibleDialogButton(now) ||
    now.disabled ||
    now.texte !== previous.texte ||
    !sameGuardHints(now, previous) ||
    controlGroups.get(now)?.dialog !== controlGroups.get(previous)?.dialog
  )
    return false;
  if (node !== hit.button) {
    const field = frame.champ.atomes.find((a) => sameNode(a, node.atom));
    if (!field || defaultSubmitterIds.get(field) !== now.backendId) return false;
  }
  const headings: HeadingIndex = { headings: new Map() };
  for (const a of frame.champ.atomes) indexContext(headings, a);
  const title = headingFor(headings, now);
  const question = repeatedCommand(headings, now, title);
  if (hit.question || question) {
    if (!hit.question || !question || !sameNode(question, hit.question) || question.texte !== hit.question.texte)
      return false;
  }
  if (!hit.review) return !needsReview(world, now, title);
  if (!hit.title) return !title;
  return !!title && !!hit.title && sameNode(title, hit.title) && title.texte === hit.title.texte;
}

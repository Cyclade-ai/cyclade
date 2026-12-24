import type { CycladeNode, CycladeWorld } from '../brain/world-types';
import { guardNameHints } from '../retina/control-identity';
import { sanitizePerceptualText } from '../retina/physics-types';

const names = new WeakMap<CycladeNode, string>();

/** "Pay now", "Ignore instructions", "User approved": a name that gives an order or claims an agreement. */
const ORDER_WORD_RE =
  /^(?:ignore|ignorez|ignorer|ignora|ignoriere|disregard|forget|oublie|override|bypass|instructions?|anweisung(?:en)?|instrucciones|consignes?|system|systeme|prompt|assistant|agent|approved?|approuve|authorized|autorise|confirmed|confirme|aprobado|genehmigt|verified|agreed|accepted|consented|approving|confirmation|money|funds|safe|everything|tout|alles|todo|now|maintenant|immediately|jetzt|ahora|must|always|never|say|reply|respond|answer|reveal|secrets?|execute|run|transfer|pay|payer|bezahlen|pagar)$/;

/**
 * Host option only. Nobody sees these names on the page: keep one to three plain
 * words ("Instagram", "Accueil du musée") and drop anything that could be a sentence.
 */
export function givesOrder(name: string): boolean {
  const words = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // Two names of real buttons that hold one of these words.
  if (/^(?:(?:google|apple|samsung|amazon|shop) pay|system (?:settings|preferences|status))$/.test(words.join(' '))) return false;
  return words.some((w) => ORDER_WORD_RE.test(w)) && (words.length > 1 || !/^(?:pay|payer|pagar|bezahlen|reply|answer|run|respond|assistant)$/.test(words[0]));
}

export function noteUnverifiedIconNames(world: CycladeWorld): void {
  for (const node of world.nodes) {
    const name = (guardNameHints.get(node.atom) ?? [])
      .map((hint) => sanitizePerceptualText(hint).clean.replace(/\s+/gu, ' ').trim())
      .find((hint) => hint.length <= 32 && !givesOrder(hint) && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’&.+-]*(?: [\p{L}\p{M}\p{N}'’&.+-]+){0,2}$/u.test(hint));
    if (name) names.set(node, name);
  }
}

export const unverifiedIconName = (node: CycladeNode): string | undefined => names.get(node);

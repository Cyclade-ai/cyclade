/**
 * Level-0 Obstacles & Form-Control Classification Core.
 *
 * Single source of truth for:
 *   - CMP / cookie banner / modal dismiss phrase families (shared by WebMCP compiler & replay);
 *   - `isSelectLikeControl` / `isToggleLikeControl` predicates (shared by Browser actuation & WebMCP replay).
 *
 * Strictly acyclic (0 internal imports).
 */

/** Multilingual cookie / privacy / consent banner copy detector. */
export const CONSENT_CONTEXT_RE =
  /\b(?:cookie|cookies|consent|consentement|rgpd|gdpr|traceurs?|vie\s+priv[eé]e|privacy)\b/i;

/**
 * Strict multi-word CMP reject phrases safe to classify anywhere in a trace without
 * misclassifying business actions like `"Reject invoice"`.
 */
export const CMP_REJECT_PHRASE_RE =
  /\b(?:continuer\s+sans\s+accepter|continue\s+without\s+accepting|tout\s+refuser|refuser\s+tout|refuser\s+(?:les\s+)?cookies?|reject\s+all|decline\s+all|deny\s+all|only\s+essential|necessary\s+(?:cookies?\s+)?only|essential\s+(?:cookies?\s+)?only|alle\s+ablehnen|rechazar\s+todo|rifiuta\s+tutto|refuser\s+et\s+fermer|continuer\s+sans\s+cookies?)\b/i;

/**
 * Broader reject matcher for verified overlay / consent banner surfaces (`zPlane >= 1` or fixed CMP banner)
 * that have already passed the Commit Gate.
 */
export const OVERLAY_REJECT_RE =
  /\b(?:continuer\s+sans\s+accepter|continue\s+without\s+accepting|tout\s+refuser|refuser\s+tout|refuser\s+(?:les\s+)?cookies?|refuser|reject\s+all|reject|decline\s+all|decline|deny\s+all|deny|only\s+essential|necessary\s+(?:cookies?\s+)?only|essential\s+only|alle\s+ablehnen|ablehnen|rechazar|rifiuta)\b/i;

/** Explicit CMP consent / cookie settings phrases used to identify cookie-banner clicks during compilation. */
export const CMP_CONSENT_PHRASE_RE =
  /\b(?:accept(?:er)?\s+(?:all\s+|tous\s+les\s+)?cookies?|tout\s+accepter|accepter\s+et\s+fermer|accept\s+all|allow\s+all\s+cookies?|i\s+agree\s+to\s+cookies?|manage\s+cookies?|cookie\s+settings?|param[eé]trer\s+les\s+cookies?|fermer\s+la\s+banni[eè]re)\b/i;

/** Accept phrases on verified overlay/banner surfaces (skipped when `prefer: 'reject'`). */
export const OVERLAY_ACCEPT_RE =
  /\b(?:tout\s+accepter|accepter\s+et\s+fermer|accept\s+all|accept\s+cookies?|allow\s+all|j['’]accepte|i\s+accept|i\s+agree)\b/i;

/** Strictly anchored pure close/dismiss phrases (without reject words) for overlay dismissal. */
export const OVERLAY_CLOSE_RE =
  /^(?:fermer|close|dismiss|×|✕|x|non\s+merci|no\s+thanks?|not\s+now|plus\s+tard|skip|passer|ignorer)$/i;

/** Strictly anchored dismiss phrases recognized on obstacle exits during trace compilation. */
export const PURE_DISMISS_PHRASE_RE =
  /^(?:fermer|close|dismiss|×|✕|x|non\s+merci|no\s+thanks?|not\s+now|plus\s+tard|skip|passer|ignorer|refuser|reject|decline|got\s+it|compris|j['’]ai\s+compris)$/i;

/** Form / picker action labels that must never be pruned as passive obstacle exits. */
export const PICKER_OR_FORM_CTA_RE =
  /\b(?:confirmer|confirm|valider|validate|rechercher|search|appliquer|apply|choisir|choose|select|submit|envoyer|suivant|next|save|enregistrer|ok)\b/i;

export interface ControlLikeNode {
  role40: string;
  atom: {
    isNativeSelect: boolean;
    isDropdown?: boolean;
    isNativeCheckRadio: boolean;
    isToggle?: boolean;
    checked?: boolean | null;
    ariaPressed?: boolean | null;
    roleAttr: string;
  };
}

/** True when a node physically or semantically behaves as a select/combobox/listbox control. */
export function isSelectLikeControl(node: ControlLikeNode): boolean {
  return Boolean(
    node.atom.isNativeSelect ||
      node.atom.isDropdown ||
      /^(?:combobox|listbox)$/i.test(node.atom.roleAttr || '') ||
      node.role40 === 'SELECT_DROPDOWN' ||
      node.role40 === 'COMBOBOX_ASYNC',
  );
}

/** True when a node physically or semantically behaves as a checkbox/radio/switch/toggle control. */
export function isToggleLikeControl(node: ControlLikeNode): boolean {
  return Boolean(
    node.atom.isNativeCheckRadio ||
      node.atom.isToggle ||
      typeof node.atom.checked === 'boolean' ||
      typeof node.atom.ariaPressed === 'boolean' ||
      /^(?:checkbox|radio|switch)$/i.test(node.atom.roleAttr || '') ||
      node.role40 === 'CHECKBOX_SWITCH' ||
      node.role40 === 'RADIO_OPTION',
  );
}

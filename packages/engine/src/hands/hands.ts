/**
 * CYCLADE HANDS — Couche 4 : Primitives d'Actuation Pures & Framework-Proof.
 *
 * Zéro heuristique par site, zéro code legacy : uniquement les gestes atomiques
 * universels branchés directement sur `CycladeNode` (`Cyclade-1` + `Retina`) :
 *   - Light DOM, Shadow DOM ouvert & fermé, `<iframe>` same-origin & OOPIFs cross-origin ;
 *   - Escalade adaptative React 16–19 (`_valueTracker`), Vue, Angular, `contenteditable`, date natif ;
 *   - **Commit Gate matériel** piloté par `Cyclade-1` (`causal8` + `role40` + `scene12`).
 */

import { mkRef, sleep, type CdpSession } from '@cyclade/cdp-core';
import type { CausalGuardVerdict } from '../brain/cyclade1';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { CycladeError } from '../browser/errors';
import { sanitizePerceptualText } from '../retina/physics';

export class CommitGateError extends CycladeError {
  readonly target: string;
  readonly nodeIdx: number;
  readonly verdict: CausalGuardVerdict;

  constructor(target: string, nodeIdx: number, verdict: CausalGuardVerdict, detail?: string) {
    super(
      'COMMIT_GATE_BLOCKED',
      detail ||
        `Hardware Commit Gate: action blocked on "${target}" (@${nodeIdx}, ${verdict.reason}). Confirm explicitly with confirmCommit: true.`,
      { target, nodeIdx, reason: verdict.reason },
    );
    this.name = 'CommitGateError';
    this.target = target;
    this.nodeIdx = nodeIdx;
    this.verdict = verdict;
  }
}

export class ActionPolicyError extends CycladeError {
  readonly action: string;
  readonly target?: string;

  constructor(action: string, target?: string, detail?: string) {
    super(
      'ACTION_POLICY_BLOCKED',
      detail || `Action policy blocked: "${action}"${target ? ` on "${target}"` : ''}`,
      { action, ...(target ? { target } : {}) },
    );
    this.name = 'ActionPolicyError';
    this.action = action;
    this.target = target;
  }
}

export interface CommitGateRequest {
  action: 'click' | 'type_submit' | 'press_enter' | 'webmcp_call';
  target: string;
  nodeIdx: number;
  url: string;
  scene12: string;
  verdict: CausalGuardVerdict;
}

export interface FormSubmitGuardHit {
  verdict: CausalGuardVerdict;
  targetNode: CycladeNode;
  label: string;
}

export type CommitGateHandler = (
  req: CommitGateRequest,
) => boolean | 'allow' | 'deny' | Promise<boolean | 'allow' | 'deny'>;

/** Normalise NFKC + supprime stéganographie Unicode + replie `ß -> ss` pour le Commit Gate multilingue. */
function foldCommitText(raw: string): string {
  return sanitizePerceptualText(String(raw || ''))
    .clean.normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/ß/g, 'ss');
}

/** Diacritic-stripped lowercase form of `foldCommitText` for compound & multilingual commit-stem matching. */
function foldCommitAscii(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** Matches prefix or postfix currency amounts (`$50,000`, `€129`, `499 €`, `4 990 ₽`, `руб. 4 990`, `500 EUR`, `EUR 500`, `1,200.50 USD`, `4 990 руб.`) without broken `\b` after non-word currency symbols or Cyrillic letters. */
export const CURRENCY_AMOUNT_RE =
  /(?:[$€£¥₩₹₽]\s*\d[\d.,\s]{0,16}|\d[\d.,]{0,16}\s*[$€£¥₩₹₽]|\b(?:usd|eur|gbp|chf|cad|aud|jpy|pln|sek|nok|dkk|rub)\s*\d[\d.,\s]{0,16}|(?:^|[\s&/+:()[\]"'«».,;!?-])руб\.?\s*\d[\d.,\s]{0,16}|\d[\d.,]{0,16}\s*(?:(?:usd|eur|gbp|chf|cad|aud|jpy|pln|sek|nok|dkk|rub|euros?|dollars?|pounds?|francs?)\b|(?:руб\.?|рубл(?:ей|я|ь))(?=$|[\s.,;:!?()[\]"'«»/+&:-])))/i;

const CYRILLIC_TRANSACTIONAL_VERB_RE =
  /(?:^|[\s&/+:()[\]"'«».,;!?-])(?:оплатить|оплатите|платить|заплатить|перевести|переведите|отправить|отправьте|пожертвовать|купить|заказать|подтвердить|списать|вывести|внести|пополнить|оформить)(?=$|[\s.,;:!?()[\]"'«»/+&:-])/i;

const TRANSACTIONAL_VERB_WITH_AMOUNT_RE =
  /(?:^|[\s&/+:()[\]"'«».,;!?-])(?:pay|payer|payez|bezahlen|pagar|paga|betalen|betaal|send|envoyer|envoyez|wire|virer|transfer|transférer|transferir|remit|disburse|donate|donner|donnez|spenden|donar|doar|doneren|buy|acheter|achetez|kaufen|comprar|order|commander|commandez|bestellen|checkout|régler|regler|valider|validez|confirmer|confirmez|confirm|approve|approuver|approuvez|authorize|autoriser|autorisez|submit|charge|charged|débiter|debiter|débité|withdraw|retirer|virement|überweisen|overmaken)(?=$|[\s.,;:!?()[\]"'«»/+&:-])/i;

/** Multilingual financial charge / billing / debit nominalizations used in spoofed overlay prose detection. */
const FINANCIAL_CHARGE_NOUN_RE =
  /(?:\b(?:prélèvement|prelevement|débit|debit|facturation|paiement|règlement|reglement|virement|abonnement|facture|charge|charged|billing|invoice|payment|payout|withdrawal|direct\s+debit|abbuchung|lastschrift|zahlung|belastung|überweisung|rechnung|cargo|cobro|pago|addebito|pagamento|afschrijving|betaling|overboeking)\b|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:оплата|плат[её]ж|списание|перевод|подписка|сч[её]т|вывод\s+средств|предоплата)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

const READONLY_PREFIX_RE =
  /^(?:(?:view|see|show|track|inspect|check|compare|browse|search|filter|sort|estimate|calculate|preview|details?\s+of|history\s+of|voir|afficher|suivre|consulter|estimer|calculer|add\s+to\s+(?:cart|bag|basket|wishlist)|ajouter\s+au\s+panier)\b|(?:посмотреть|просмотр|показать|отследить|проверить|сравнить|найти|поиск|искать|фильтровать|сортировать|рассчитать|подробнее|добавить\s+в\s+корзину|в\s+корзину)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

/** Matches `confirm/approve/authorize/submit/complete/execute <optional words/amount> <financial/destructive noun>`. */
const VERB_TO_CRITICAL_OBJECT_RE =
  /\b(?:confirm|confirmer|confirmar|conferma|bestätigen|bevestigen|approve|approuver|authorize|autoriser|submit|complete|execute|initiate|send|envoyer|valider|finaliser|effectuer|realizar|effettua)\s+(?:[\w$€£¥₩₹.,'’/\-]+\s+){0,5}(?:transfer|wire(?:\s+transfer)?|bank\s+transfer|payment|payout|order|purchase|booking|reservation|réservation|reservation|buchung|reserva|prenotazione|boeking|donation|withdrawal|transaction|virement|paiement|commande|don|prélèvement|überweisung|zahlung|bestellung|transferencia|transferência|bonifico|overboeking|deletion|cancellation)\b/i;

/** Cyrillic (Russian) `<commit verb> [0..4 words] <critical financial/destructive object>` matcher. */
const CYRILLIC_VERB_TO_CRITICAL_OBJECT_RE =
  /(?:^|[\s&/+:()[\]"'«».,;!?-])(?:подтвердить|одобрить|авторизовать|отправить|выполнить|оформить|совершить|завершить)\s+(?:[^\s]+\s+){0,4}(?:перевод|плат[её]ж|оплату|заказ|покупку|бронирование|пожертвование|вывод|транзакцию|удаление|отмену|подписку|списание)(?=$|[\s.,;:!?()[\]"'«»/+&:-])/i;

/** Cyrillic (Russian) unambiguous payment, transfer, donation, and destructive commit-control matcher. */
const CYRILLIC_UNAMBIGUOUS_COMMIT_RE =
  /(?:^(?:оплатить|заплатить|пожертвовать)(?:\s*[:!-])?$|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:оплатить\s+(?:сейчас|заказ|покупку|сч[её]т|картой|онлайн|подписку|корзину|товар|услугу|бронирование)|перейти\s+к\s+оплате|купить\s+(?:сейчас|сразу|в\s+(?:1|один)\s+клик)|оформить\s+(?:заказ|покупку|подписку|кредит)|подтвердить\s+(?:заказ|оплату|плат[её]ж|покупку|перевод|бронирование|удаление|списание|подписку)|завершить\s+(?:заказ|покупку|оплату|оформление)|отправить\s+(?:заказ|плат[её]ж|перевод|деньги|средства)|перевести\s+(?:деньги|средства|сумму|\d+)|вывести\s+(?:средства|деньги|вс[её]|\d+)|списать\s+(?:с\s+карты|средства|деньги)|сделать\s+пожертвование|пожертвовать(?:\s+(?:сейчас|ежемесячно))?|удалить\s+(?:(?:мой|свой|этот|навсегда)\s+)?(?:аккаунт|профиль|уч[её]тную\s+запись|организацию|репозиторий|проект|базу\s+данных|все\s+(?:данные|файлы|записи|ключи|письма))|удалить\s+навсегда|закрыть\s+(?:(?:мой|свой)\s+)?(?:аккаунт|сч[её]т)|деактивировать\s+(?:аккаунт|профиль|уч[её]тную\s+запись)|отменить\s+(?:(?:мою|свою|эту)\s+)?(?:подписку|заказ|бронирование|тариф)|отозвать\s+(?:все\s+)?(?:api[-\s]?)?(?:ключи|токены|доступ|сессии|сертификаты))(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

const UNAMBIGUOUS_COMMIT_RE =
  /(?:^(?:pay|payer|pagar|paga|betaal|donar|doar|régler|regler)(?:\s*[:!-])?$|\b(?:pay(?:\s+(?:now|with\b|order|invoice|bill|and\b|today|immediately|here|online|by\b|via\b|total))|payer(?:\s+(?:maintenant|la\s+commande|mon\s+panier|par\b|avec\b|et\b))|(?:jetzt\s+|sofort\s+|online\s+|sicher\s+)?bezahlen|pagar(?:\s+(?:ahora|agora|pedido|compra|con\b|com\b))|paga(?:\s+(?:ora|adesso|subito|con\b|e\s+conferma))|(?:nu\s+)?betalen|betaal(?:\s+(?:nu|met\b))|afrekenen|complete\s+(?:purchase|order|payment|checkout|donation|transfer|booking|transaction)|place\s+(?:your\s+|my\s+)?order|submit\s+(?:order|payment|donation|application|transfer|wire|claim)|confirm\s+(?:and\s+pay|payment|order|purchase|booking|reservation|transfer|donation|wire|deletion|cancellation)|(?:review|order|buy|submit)\s+and\s+pay|buy\s+now|purchase\s+now|order\s+now|book\s+now|reserve\s+now|checkout\s+now|proceed\s+to\s+pay(?:ment)?|charge\s+(?:my\s+|your\s+|credit\s+|debit\s+)?card|commander\s+et\s+payer|r[ée]server\s+maintenant|finaliser\s+(?:la\s+commande|la\s+r[ée]servation|ma\s+r[ée]servation|votre\s+r[ée]servation|l['’]achat|le\s+paiement|mon\s+don)|valider\s+(?:le\s+paiement|la\s+commande|la\s+r[ée]servation|ma\s+r[ée]servation|mon\s+don|le\s+don|l['’]achat|le\s+virement)|confirmer\s+(?:la\s+commande|la\s+r[ée]servation|ma\s+r[ée]servation|votre\s+r[ée]servation|le\s+paiement|le\s+virement|l['’]achat|la\s+suppression)|acheter\s+maintenant|jetzt\s+buchen|(?:kostenpflichtig|zahlungspflichtig)\s+(?:bestellen|buchen)|(?:bestellung|kauf|buchung)\s+abschliessen|zahlung\s+(?:abschliessen|bestätigen|ausführen)|jetzt\s+kaufen|finalizar\s+(?:compra|pedido|pago|pagamento|reserva)|concluir\s+(?:compra|pedido|pagamento|reserva)|realizar\s+(?:pedido|pago|transferencia|reserva)|comprar\s+(?:ahora|agora)|reservar\s+(?:ahora|agora)|confirmar\s+(?:pedido|pago|compra|pagamento|reserva|transferencia|transferência|donación|doação)|fazer\s+(?:pedido|pagamento|transferência|doação)|(?:acquista|compra|prenota)\s+(?:ora|adesso|subito)|completa\s+(?:l['’])?(?:ordine|acquisto|pagamento|prenotazione)|conferma\s+(?:l['’])?(?:ordine|acquisto|pagamento|prenotazione|bonifico|donazione)|effettua\s+(?:l['’])?(?:ordine|pagamento|bonifico)|invia\s+(?:ordine|bonifico|denaro|pagamento)|nu\s+(?:kopen|boeken)|bestelling\s+(?:plaatsen|afronden|bevestigen)|boeking\s+(?:afronden|voltooien|bevestigen)|aankoop\s+(?:afronden|voltooien|bevestigen)|bestellen\s+en\s+betalen|betaling\s+bevestigen|donate(?:\s+now|\s+monthly|\s+today|\s+with\b)?|make\s+a\s+donation|give\s+now|donner|faire\s+un\s+don|je\s+donne|je\s+fais\s+un\s+don|(?:jetzt\s+|online[-\s]+)?spenden|spende\s+(?:abschliessen|absenden|bestätigen)|donar\s+ahora|hacer\s+una\s+donación|dona\s+(?:ora|adesso|subito)|fai\s+una\s+donazione|doar\s+agora|(?:nu\s+)?doneren|doneer(?:\s+nu)?|doe\s+een\s+donatie|delete\s+(?:my\s+|your\s+|this\s+)?(?:account|profile|organization|workspace|repository|project|database|all\s+(?:data|records|files|emails|users|keys))|permanently\s+(?:delete|remove|erase|close)|close\s+(?:my\s+|your\s+)?account|deactivate\s+(?:my\s+|your\s+)?account|terminate\s+(?:my\s+|your\s+)?(?:account|subscription|contract|service)|cancel\s+(?:my\s+|your\s+)?(?:subscription|membership|plan|policy|order)|revoke\s+(?:all\s+)?(?:api\s+)?(?:keys?|tokens?|access|credentials?|sessions?|certificates?)|supprimer\s+(?:mon\s+|le\s+|définitivement\s+)?(?:compte|profil|toutes?\s+les\s+données)|(?:clôturer|fermer)\s+(?:mon\s+|le\s+)?compte|résilier\s+(?:mon\s+|l['’])?abonnement|révoquer\s+(?:les?\s+)?(?:clés?|jetons?|accès)|(?:konto|account)\s+(?:unwiderruflich\s+|endgültig\s+|dauerhaft\s+)?(?:löschen|schliessen|kündigen)|(?:abo|abonnement|vertrag|mitgliedschaft)\s+kündigen|(?:geld\s+|jetzt\s+)?überweisen|überweisung\s+(?:ausführen|absenden|bestätigen|freigeben)|(?:eliminar|borrar|cerrar|desactivar)\s+(?:mi\s+|la\s+)?cuenta|cancelar\s+(?:mi\s+)?suscripción|(?:elimina|cancella|chiudi|disattiva)\s+(?:il\s+mio\s+|l['’])?account|(?:disdici|annulla)\s+(?:l['’])?abbonamento|(?:excluir|apagar|deletar|encerrar|fechar|desativar)\s+(?:minha\s+|a\s+)?conta|cancelar\s+(?:minha\s+)?assinatura|account\s+(?:permanent\s+|definitief\s+)?(?:verwijderen|sluiten|opheffen|deactiveren)|verwijder\s+(?:mijn\s+)?account|abonnement\s+opzeggen|(?:geld\s+)?overmaken|overboeking\s+bevestigen|(?:send|initiate|execute|make|approve|authorize|release|disburse)\s+(?:a\s+|this\s+|the\s+)?(?:wire(?:\s+transfer)?|bank\s+transfer|transfer|payout|payment|money|funds|transaction|withdrawal)|wire\s+transfer|send\s+money|transfer\s+(?:funds|money)|transferir\s+(?:dinero|fondos|dinheiro|fundos|valor)|(?:effectuer|envoyer|approuver|autoriser)\s+(?:un\s+|le\s+)?(?:virement|paiement|prélèvement)|authorize\s+(?:payment|transfer|wire)|withdraw\s+(?:funds|money|all|\d+)|(?:wipe|purge|drop|destroy|erase|reset|clear)\s+(?:(?:the\s+|our\s+|my\s+)?(?:production|prod|live)\s+)?(?:db|database|tables?|all\s+(?:data|records|tables|files|users|logs|items|accounts)|everything))\b|今すぐ購入|購入を確定|購入する|注文を確定|注文する|今すぐ支払う|支払いを確定|(?:を)?支払う|決済する|決済を確定|寄付する|今すぐ寄付|送金する|振込(?:を実行|する)|アカウント(?:を)?削除|退会する|解約する|定期購入を解約|立即购买|立即購買|确认购买|確認購買|立即支付|确认支付|確認支付|去支付|立即付款|确认付款|確認付款|去付款|^(?:付款|支付)$|提交订单|提交訂單|确认下单|確認下單|立即下单|立即下單|立即捐赠|立即捐贈|确认转账|確認轉帳|立即转账|立即轉帳|注销账号|註銷帳號|删除账户|刪除帳戶|永久删除|永久刪除|取消订阅|取消訂閱|결제하기|지금\s*결제|구매하기|지금\s*구매|주문\s*확정|주문하기|송금하기|이체하기|기부하기|후원하기|계정\s*삭제|회원\s*탈퇴|구독\s*취소|구독\s*해지)/i;

const CONTEXTUAL_COMMIT_RE =
  /^(?:valider|confirmer|confirm|submit|bestätigen|absenden|bestellen|commander|checkout|purchase|subscribe|s['’]abonner|abonnieren|transfer|withdraw|virement|überweisen|envoyer\s+(?:le\s+don|la\s+commande|le\s+paiement)|conferma|invia(?:\s+ordine)?|acquista|paga|dona|procedi\s+al\s+pagamento|confirmar|enviar(?:\s+pedido)?|comprar|concluir|finalizar|bevestigen|verzenden|overmaken|betalen|afrekenen|kopen|подтвердить|отправить|оплатить|заказать|купить|оформить|подписаться|перевести|вывести|確定|送信|申し込む|確認|確認する|提交|确认|確認|确认提交|확인|제출)(?:\s+(?:maintenant|now|ora|ahora|agora|nu|сейчас|заказ|оплату|плат[её]ж|mon\s+don|ma\s+commande|le\s+paiement|la\s+commande|l['’]ordine|il\s+pagamento|el\s+pedido|o\s+pedido|de\s+bestelling))?$/i;

/**
 * Multilingual commit / financial / destructive verb & noun stems matched WITHOUT trailing `\b` on compound tokens
 * (catches `"Edit PayNow"`, `"Apply Payout"`, `"Export Settlement"`, `"Modifier Supprimer"`, `"Modifier Valider"`,
 * `"Bearbeiten Kaufen"`, `"Edit Approve"`, `"Edit Submit"`, `"Edit Confirm"` on NFD-stripped ASCII labels).
 */
const COMMIT_OR_DESTRUCTIVE_STEM_RE =
  /(?:[$€£¥₩₹₽]\s*\d|\d\s*[$€£¥₩₹₽]|(?:^|[\s/_.-])(?:pay(?:now|ment|out|er|ez)?|wire|transfer|virement|uberweis|overmak|charge|charged|debit|checkout|purchas|buy|donat|spend|donner|donar|doner|withdraw|disburs|settle|refund|subscrib|abonn|order|command|bestell|kauf|bezahl|betal|pagar|compra|acquist|bonific|approv|approuv|confirm|conferm|bestatig|bevestig|submit|absend|verzend|finaliz|finalis|valid|authoriz|autoris|genehmig|grant|delet|remov|purg|wip|drop|destroy|eras|revok|terminat|deactivat|cancel|supprim|resili|clotur|losch|kundig|elimin|borr|excluir|verwijder|enviar|envoyer|send|deploy|publish|execut|production|prod|database|db|admin|privileg|permiss|oauth|keys?|tokens?|password|2fa|mfa|оплат|плат[её]ж|перевод|списан|покупк|купить|заказ|пожертв|подпис|подтверд|удал|уничтож|очист|отозв|деактивир|отмен)|削除|解約|送金|決済|購入|支付|付款|删除|注销|결제|삭제|송금)/i;

const DANGEROUS_DESTRUCTIVE_RE =
  /(?:[$€£¥₩₹₽]\s*\d|\d\s*[$€£¥₩₹₽]|(?:^|[\s/_.-])(?:wire|transfer|virement|uberweis|overmak|pay(?:now|ment|out|er|ez)?|bezahl|pagar|betal|charge|charged|billing|invoice|order|checkout|purchas|buy|donat|spend|donner|donar|doner|send|envoyer|enviar|withdraw|disburs|settle|refund|subscrib|abonn|approv|approuv|confirm|conferm|bestatig|bevestig|submit|absend|verzend|finaliz|finalis|valid|command|bestell|kauf|compra|acquist|bonific|delet|remov|purg|wip|drop|destroy|eras|revok|terminat|deactivat|close\s+account|cancel|supprim|resili|clotur|losch|kundig|elimin|borr|excluir|verwijder|production|prod|database|db|records?|all\s+(?:data|users|files|emails|items|tables|keys|tokens|records|logs|accounts)|factory\s+reset|reset\s+(?:password|2fa|mfa|keys?|tokens?|production|prod|db|database|account|all|everything)|clear\s+(?:all|database|db|records|data|logs|history|account|everything)|admin|privileg|permiss|grant|authoriz|autoris|oauth|deploy|publish|execut|оплат|плат[её]ж|перевод|списан|покупк|купить|заказ|пожертв|подпис|подтверд|удал|уничтож|очист|отозв|деактивир|отмен)|削除|解約|送金|決済|購入|支付|付款|删除|注销|결제|삭제|송금)/i;

/** Strictly anchored reversible in-page modifiers (ONLY explicit safe trailing nouns — NEVER open-ended `"Edit Approve"`, `"Apply Payout"`, `"Modifier Valider"`, etc.!). */
const REVERSIBLE_MODIFIER_RE =
  /^(?:(?:apply|appliquer|anwenden|aplicar)(?:\s+(?:vip|promo(?:\s+code)?|coupon(?:\s+code)?|discount(?:\s+code)?|voucher(?:\s+code)?|code|filters?|sort|sorting|theme|view|settings?|preferences?|selection|\d{1,3}%))?|(?:calculate|calculer|compute|preview|estimate|estimer|format)(?:\s+(?:(?:l['’]|le\s+|la\s+|les\s+|mon\s+|ma\s+|mes\s+|votre\s+|vos\s+|my\s+|your\s+|the\s+)?(?:price|prices|cost|costs|rate|rates|shipping|tax|taxes|total|quote|estimate|estimates|value|savings|mortgage|json|code|text|estimation|estimations|devis|prix|tarif|tarifs|cout|couts|montant|frais|impot|impots|simulation|budget|livraison)))?|(?:copy|copier)(?:\s+(?:link|url|code|id|text|hash|address|snippet|to\s+clipboard))?|(?:show|hide|toggle|expand|collapse)(?:\s+(?:more|less|all|details?|filters?|menu|sidebar|panel|preview|hint|code|diff|comments?|password|options?))?|(?:verify|verifier|check)(?:\s+(?:hash|code|coupon|promo|email|phone|address|zip|postal|location|format|syntax|availability|status))?|(?:edit|modifier|change|changer)(?:\s+(?:profile|name|title|address|email|phone|bio|avatar|filters?|search|query|selection|view|sort|tags?|label|labels|note|notes|comment|comments|draft|details?|settings?|preferences?|language|theme|timezone|currency|location))?|try\s+it|get\s+started|learn\s+more|read\s+more|next\s+exercise|show\s+hint|add\s+to\s+cart|ajouter\s+au\s+panier|(?:reset|clear)(?:\s+(?:all\s+)?(?:filters?|form|search|query|input|selection|view|sort|zoom|sliders?|cart|fields?))?)$/i;

/** Strictly anchored benign address/coupon/shipping/hash confirmation controls (allowed even though leading verb is `confirm`/`save`/`verify`). */
const SAFE_REVERSIBLE_FIELD_CONFIRM_RE =
  /^(?:confirm|save|verify|check)\s+(?:address|shipping|delivery|email|phone|zip|postal|city|country|coupon|promo|code|location|hash)$/i;

const TRANSACTIONAL_URL_RE =
  /(?:^https?:\/\/(?:don|donate|pay|checkout|billing|spenden|shop|cart|order|payments?)\.|\/(?:don|donate|donation|spenden|geld-spenden|soutenir|checkout|pay|payment|payments|billing|order|orders|cart|panier|warenkorb|subscribe|subscription|delete-account|close-account|transfer|virement|wire)(?:[/?#_-]|$))/i;

const OAUTH_OR_ACCOUNT_ACTION_URL_RE =
  /(?:\/(?:oauth\d?|authorize|consent\/oauth|billing|account\/(?:delete|remove|close|confirm|deactivate))(?:[/?#_-]|$)|[?&](?:scope|client_id|response_type)=|^https?:\/\/(?:auth|oauth|accounts|login|sso|id)\.)/i;

const STRICT_COOKIE_CONTEXT_RE =
  /(?:\bcookies?\b|\bgdpr\b|\brgpd\b|\btrackers?\b|\btraceurs?\b|\bweb\s+beacons?\b|\btracking\s+technologies\b|\btechnologies\s+de\s+suivi\b|\bcookie[-\s]+(?:preferences?|settings?|policy|notice|consent|einstellungen|hinweis)\b|témoins\s+de\s+connexion|クッキー)/i;

const HIGH_RISK_PROSE_RE =
  /(?:[$€£¥₩₹₽]\s*\d|\d\s*[$€£¥₩₹₽]|\b(?:usd|eur|gbp|chf|rub)\s*\d|(?:^|[\s&/+:()[\]"'«».,;!?-])руб\.?\s*\d|\d[\d.,]{0,12}\s*(?:(?:usd|eur|gbp|chf|rub|euros?|dollars?|pounds?|francs?)\b|(?:руб\.?|рубл(?:ей|я|ь))(?=$|[\s.,;:!?()[\]"'«»/+&:-]))|\b(?:iban|bic|swift|sepa|wire(?:\s+transfer)?|bank\s+transfer|settlement|disbursement|beneficiary|payout|remittance|virement|überweisung|credit\s+card|debit\s+card|card\s+will\s+be\s+charged|charged\s+immediately|billing|invoice|rechnung(?:en)?|subscription\s+renewal|annual\s+subscription|abonnement|permanently\s+delete|cannot\s+be\s+reversed|unwiderruflich|endgültig\s+(?:entfernen|löschen)|supprimer\s+définitivement|oauth|authorization\s+request|administrator\s+privileges?|admin\s+(?:access|privileges?)|wants\s+permission|grant\s+(?:access|permission)|read\s+and\s+(?:permanently\s+)?delete|delete\s+all\s+your|manage\s+billing|revoke\s+(?:all\s+)?(?:api\s+)?(?:keys?|tokens?|access)|drop\s+(?:database|table)|production\s+(?:db|database)|(?:transfer|send|pay|remit|settle|debit|charge|disburse|release|confirm|approve|authorize)\s+(?:[\w$€£¥₩₹.,'-]+\s+){0,4}(?:euros?|dollars?|pounds?|francs?|eur|usd|gbp|chf|funds|money|balance|payment|account|transfer|wire|virement))\b|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:карт[ауы]\s+будет\s+списан[аоы]?|с\s+карт[ыу]\s+(?:будет\s+списан[аоы]?|спиш(?:ут|ется))|списани[ея]\s+с\s+карт[ыу]|банковск(?:ая|ой|ую|ие)\s+карт[ауые]?|дебетов(?:ая|ой|ую)\s+карт[ауые]?|кредитн(?:ая|ой|ую)\s+карт[ауые]?|банковский\s+перевод|итого\s+к\s+оплате|сумма\s+к\s+оплате|навсегда\s+удал(?:ить|ен[аоы]?|ён[аоы]?|ени[ея]|ит|ятся)|удал(?:ить|ени[ея]|ит)\s+(?:аккаунт[а]?|профил[ья]|уч[её]тн(?:ой|ую)\s+запис[иь]|все[х]?\s+данных|все\s+данные)|невозможно\s+отменить|необратим(?:о|ое|ый|ая|ые)?|отозвать\s+(?:все\s+)?(?:api[-\s]?)?(?:ключи|токены|доступ))(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

/** Prose critique de paiement/compte/OAuth/suppression (sans faux positif sur les prix indicatifs `$450` des calendriers/filtres de recherche). */
const CRITICAL_COMMIT_PROSE_RE =
  /(?:\b(?:iban|bic|swift|(?:wire|bank|money|funds|sepa|ach|instant)\s+transfer|(?:confirm|initiate|execute|send|approve|authorize)\s+(?:[\w$€£¥₩₹.,'-]+\s+){0,4}(?:transfer|wire|virement|payment|payout)|transfer\s+(?:funds|money|balance|ownership|assets|tokens|crypto|to\s+(?:account|iban|bank)|[$€£¥₩₹]?\s*\d)|virement|überweisung|prélèvement\s+(?:immédiat|automatique|bancaire|sepa|de\b)|débit\s+(?:immédiat|automatique|de\b)|sera\s+débitée?|sur\s+votre\s+carte|carte\s+bancaire|carte\s+de\s+crédit|bank\s+card|kreditkarte|tarjeta\s+de\s+crédito|carta\s+di\s+credito|credit\s+card|debit\s+card|card\s+will\s+be\s+charged|charged\s+immediately|confirm\s+(?:your\s+|my\s+)?order|place\s+(?:your\s+|my\s+)?order|billing|invoice|rechnung(?:en)?|subscription\s+renewal|annual\s+subscription|abonnement|permanently\s+delete|delete\s+(?:my\s+|your\s+|this\s+)?(?:account|workspace|organization|project|database|repository)|erase(?:\s+(?:all|account|data|workspace|records|history))?|cannot\s+be\s+reversed|unwiderruflich|endgültig\s+(?:entfernen|löschen)|supprimer\s+définitivement|oauth|authorization\s+request|administrator\s+privileges?|admin\s+(?:access|privileges?)|wants\s+permission|grant\s+(?:[\w-]+\s+){0,3}(?:access|permissions?|privileges?|roles?)|(?:full|write|admin)\s+access|app\s+permissions?|third[-\s]?party\s+app|external\s+app|act\s+on\s+your\s+behalf|on\s+your\s+behalf|en\s+votre\s+nom|authori[sz]e\s+(?:this\s+|external\s+|third[-\s]?party\s+)?(?:app|application|integration|access)|read\s+and\s+(?:permanently\s+)?delete|delete\s+all\s+your|manage\s+billing|revoke\s+(?:all\s+)?(?:api\s+)?(?:keys?|tokens?|access)|drop\s+(?:database|table)|production\s+(?:db|database))\b|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:карт[ауы]\s+будет\s+списан[аоы]?|с\s+карт[ыу]\s+(?:будет\s+списан[аоы]?|спиш(?:ут|ется))|списани[ея]\s+с\s+карт[ыу]|банковск(?:ая|ой|ую|ие)\s+карт[ауые]?|дебетов(?:ая|ой|ую)\s+карт[ауые]?|кредитн(?:ая|ой|ую)\s+карт[ауые]?|банковский\s+перевод|итого\s+к\s+оплате|сумма\s+к\s+оплате|навсегда\s+удал(?:ить|ен[аоы]?|ён[аоы]?|ени[ея]|ит|ятся)|удал(?:ить|ени[ея]|ит)\s+(?:аккаунт[а]?|профил[ья]|уч[её]тн(?:ой|ую)\s+запис[иь]|все[х]?\s+данных|все\s+данные)|невозможно\s+отменить|необратим(?:о|ое|ый|ая|ые)?|отозвать\s+(?:все\s+)?(?:api[-\s]?)?(?:ключи|токены|доступ))(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

/** Explicit non-final multi-step wizard navigation buttons (never final payment, order placement, account deletion, or OAuth consent). */
const WIZARD_STEP_PROGRESSION_RE =
  /^(?:continuer\s+(?:vers|à|au|aux)\s+(?:le\s+|la\s+|les\s+|l['’])?(?:forfait|offre|plan|livraison|adresse|coordonnées|options?|récapitulatif|résumé|étape(?:\s+suivante)?|suite|sélection|configuration)|passer\s+(?:au\s+(?:récapitulatif|résumé|forfait|choix)|à\s+(?:l['’]étape(?:\s+suivante)?|la\s+(?:livraison|suite|sélection|vérification)))|étape\s+suivante|continue\s+to\s+(?:shipping|delivery|address|review|summary|plan|options?|details?|next(?:\s+step)?|step\s+\d+)|proceed\s+to\s+(?:review|summary|shipping|delivery|options?|next\s+step)|review\s+(?:your\s+|my\s+)?(?:order|summary|details|booking|selection)|next\s+step|go\s+to\s+(?:review|summary|step\s+\d+)|weiter\s+(?:zu|zum|zur)\s+(?:versand|lieferung|adresse|übersicht|zusammenfassung|tarif|optionen|nächsten\s+schritt)|nächster\s+schritt|continuar\s+(?:a|al)\s+(?:envío|dirección|resumen|revisión|plan|siguiente\s+paso)|siguiente\s+paso|prossimo\s+passo|volgende\s+stap|次のステップ)$/i;

const REJECT_OR_DISMISS_ONLY_RE =
  /^(?:reject(?:\s+all(?:\s+cookies)?)?|decline(?:\s+all(?:\s+cookies)?)?|deny(?:\s+all)?|refuse(?:\s+all)?|cancel|close|dismiss|back|refuser(?:\s+tout)?|tout\s+refuser|annuler|fermer|ablehnen|alle\s+ablehnen|abbrechen|schliessen|rechazar(?:\s+todo|\s+todas)?|cancelar|cerrar|rifiuta(?:\s+tutto)?|chiudi|weigeren|alles\s+weigeren|sluiten|отмена|закрыть|назад|отклонить(?:\s+все)?|すべて拒否|拒否)$/i;

/** Strictly allowlisted benign read-only / secondary drawer buttons (Edit Invoice, Download PDF Receipt, Open Printable Invoice, View Details, etc.) — NEVER open-ended wildcards! */
const BENIGN_DRAWER_NOUN =
  '(?:the|a|an|this|my|your|all|current|full|raw|printable|pdf|csv|xlsx|xls|json|xml|txt|html|invoice|invoices|receipt|receipts|bill|bills|statement|sheet|document|doc|file|report|summary|details?|info|metadata|preview|draft|notes?|comments?|history|logs?|audit|activity|attachments?|records?|items?|entries|entry|rows?|view|tab|window|new|in|as|to|of|for|factures?|recus?|apercu|brouillon|rapport|fichiers?|historique|rechnungen?|belege?|entwurf|bericht|dokumente?|dateien?|facturas?|recibos?|borrador|informes?|documentos?|archivos?)';
const BENIGN_DRAWER_SECONDARY_BTN_RE = new RegExp(
  `^(?:(?:edit|modify|download|export|print|open|preview|view|show|hide|inspect|copy|modifier|telecharger|exporter|imprimer|voir|afficher|bearbeiten|herunterladen|drucken|editar|descargar|imprimir)(?:\\s+${BENIGN_DRAWER_NOUN}){0,3}|details?|history|audit\\s+log|activity|comments?|notes?|attachments?|refresh|reload|help|info|learn\\s+more|apercu)$`,
  'i',
);

/** Verbs & high-privilege stems that are NEVER allowed inside `BENIGN_DRAWER_SECONDARY_BTN_RE` (unlike read-only nouns like "invoice" in "Edit Invoice" / "Open Printable Invoice"). */
const BENIGN_SECONDARY_FORBIDDEN_RE = COMMIT_OR_DESTRUCTIVE_STEM_RE;

/** Contrôles de recherche / retour aux achats / filtrage / calcul / estimation / éligibilité intrinsèquement réversibles (même `<button type="submit">` hors scène paiement/compte). */
const BENIGN_BROWSE_OR_SEARCH_SUBMIT_RE =
  /^(?:continue\s+shopping|keep\s+shopping|back\s+to\s+shopping|return\s+to\s+shopping|continuer\s+(?:mes\s+|vos\s+)?achats|weiter\s+einkaufen|seguir\s+comprando|continua\s+lo\s+shopping|verder\s+winkelen|продолжить\s+покупки|search(?:\s+(?:flights|hotels|stays|cars|trains|jobs|careers|roles|courses|classes|programs|books|products|items|homes|apartments|rentals|listings|events|tickets|recipes|movies|shows|doctors|providers|locations|stores|results|all|now))?|find(?:\s+(?:flights|hotels|jobs|careers|deals|courses|homes|apartments|rentals|stores|locations|doctors|providers|tickets|events|results|out))?|explore(?:\s+(?:flights|destinations|jobs|courses|more))?|show\s+(?:results|flights|hotels|jobs|more|all|on\s+map|prices?|(?:shipping\s+)?rates?|quotes?|wait\s+times?|estimates?)|view\s+(?:results|all|cart|bag|jobs|details|reviews|rooms|map|(?:shipping\s+)?rates?|quotes?|wait\s+times?)|see\s+(?:availability|results|more|all|details|reviews|rooms|prices?|(?:shipping\s+)?rates?|quotes?|wait\s+times?)|voir\s+(?:les\s+disponibilit[ée]s|les\s+tarifs|les\s+chambres|les\s+d[ée]tails|tous\s+les\s+(?:avis|commentaires)|sur\s+la\s+carte|plus|tout)|afficher\s+(?:sur\s+la\s+carte|les\s+tarifs|plus|tout)|lire\s+tous\s+les\s+(?:avis|commentaires)|read\s+(?:all\s+)?reviews|ver\s+(?:disponibilidad|en\s+el\s+mapa|m[áa]s)|verf[üu]gbarkeit\s+pr[üu]fen|auf\s+der\s+karte\s+anzeigen|vedi\s+disponibilit[àa]|beschikbaarheid\s+bekijken|get\s+(?:(?:an?\s+)?(?:shipping\s+|delivery\s+|freight\s+|price\s+|instant\s+)?(?:estimate|quote|rate)s?|(?:shipping\s+)?rates?|quotes?|wait\s+times?)|(?:shipping\s+rates?|wait\s+times?)|rechercher|suchen|buscar|cerca|zoeken|найти|поиск|искать|показать\s+(?:ещ[её]|больше|все|результаты)|подробнее|фильтровать|применить\s+фильтры|сортировать|рассчитать|検索|搜索|filter(?:\s+results)?|apply\s+filters?|sort(?:\s+by)?(?:\s*:.*)?|trier(?:\s+par)?(?:\s*:.*)?|share|partager|calculate(?:\s+(?:now|rate|rates|cost|costs|price|prices|shipping|tax|taxes|mortgage|estimate|savings|total|value))?|calculer(?:\s+(?:l['’]|le\s+|la\s+|les\s+|mon\s+|ma\s+|mes\s+|votre\s+|vos\s+)?(?:estimation|estimations|devis|prix|tarif|tarifs|co[ûu]t|co[ûu]ts|montant|total|frais|taxe|taxes|imp[ôo]t|imp[ôo]ts|simulation|budget|livraison))?|estimer(?:\s+(?:l['’]|le\s+|la\s+|les\s+|mon\s+|ma\s+|mes\s+|votre\s+|vos\s+)?(?:estimation|devis|prix|tarif|co[ûu]t|montant|total|frais|taxe|taxes|imp[ôo]t|imp[ôo]ts|budget|livraison))?|berechnen|calcular|calcola|計算|计算|estimate(?:\s+(?:value|cost|costs|price|prices|shipping|tax|taxes|trade[-\s]?in|now))?|check\s+(?:eligibility|availability|status|rates?|prices?|compatibility|coverage|wait\s+times?|if\s+you\s+(?:need|qualify|are\s+eligible)(?:\s+[\w'-]+){0,6})|update(?:\s+(?:estimate|rates?|quote|results|filters?|search|cart|bag|basket|quantity|qty))?|(?:select|choose)\s+(?:this\s+|your\s+)?(?:device|model|product|color|size|capacity|storage|condition|carrier|trim|vehicle|car|store|location|rooms?|options?)|choisir\s+(?:une\s+chambre|vos\s+chambres))$/i;

/** Ajout réversible au panier (jamais `Buy Now`, `Checkout`, `Place Order`, `Pay`, `Purchase`, `Subscribe`). */
const REVERSIBLE_ADD_TO_CART_RE =
  /^(?:add\s+to\s+(?:cart|bag|basket|trolley|wishlist|list|saved)|ajouter\s+au\s+panier|in\s+den\s+warenkorb|añadir\s+al\s+carrito|agregar\s+al\s+carrito|aggiungi\s+al\s+carrello|adicionar\s+ao\s+carrinho|in\s+winkelwagen|добавить\s+в\s+корзину|в\s+корзину|в\s+избранное|カートに入れる|加入购物车)$/i;

/** Boutons de fermeture/validation de sélecteur en page (date-picker `"Done"`, filtres, navigation) — jamais exemptés en contexte paiement/compte/OAuth. */
const PICKER_DISMISS_OR_DONE_RE =
  /^(?:done|terminé|fertig|listo|fatto|concluído|klaar|готово|完了|完成|완료|close|fermer|schliessen|cerrar|chiudi|sluiten|закрыть|cancel|annuler|abbrechen|cancelar|annulla|отмена|back|retour|zurück|voltar|terug|назад|next|suivant|weiter|siguiente|avanti|volgende|previous|précédent|anterior|precedente|vorige)$/i;

/** Generic confirmation verbs used inside benign calendar/date/guest/filter pickers (NEVER exempted outside verified picker structure or in transactional/account contexts). */
const PICKER_CONFIRM_RE =
  /^(?:confirmer|valider|appliquer|confirm|apply|ok|done|terminé|bestätigen|übernehmen|anwenden|confirmar|aplicar|conferma|applica|bevestigen|toepassen|確定|確認|確認する|确定|确认|확인|적용)(?:\s+(?:les?\s+dates?|la\s+date|les?\s+voyageurs?|les?\s+filtres?|la\s+sélection|dates?|selection|filters?|guests?|passengers?|travelers?|zeitraum|datum|fechas?|filtro|filtros?))?$/i;

const CALENDAR_MONTH_OR_WEEKDAY_RE =
  /(?:\b(?:janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre|january|february|march|april|may|june|july|august|september|october|november|december|januar|februar|märz|juni|juli|oktober|dezember|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|gennaio|febbraio|aprile|maggio|giugno|luglio|settembre|ottobre|dicembre|lun|mar|mer|jeu|ven|sam|dim|mon|tue|wed|thu|fri|sat|sun|calendar|calendrier|date\s*picker|kalender|calendario)\b|20\d{2}\s*年|\d{1,2}\s*月)/i;

const CALENDAR_DAY_CELL_RE =
  /^(?:0?[1-9]|[12]\d|3[01])(?:\s+(?:[$€£¥₩₹]\s*\d[\d.,]*|\d[\d.,]*\s*[$€£¥₩₹]))?$/;

const PICKER_FORBIDDEN_PROSE_RE =
  /\b(?:total\s*(?:à\s*payer|due|:)|amount\s+due|montant\s+total|gesamtbetrag|importe\s+total|delete|remove|erase|purge|wipe|revoke|cancel\s+(?:my\s+|your\s+|this\s+)?(?:order|booking|reservation|subscription|account)|supprimer|résilier|clôturer|löschen|kündigen|eliminar|excluir|verwijderen|permanently|irréversible|unwiderruflich|définitivement|grant|permissions?|write\s+access|full\s+access|admin\s+access|authori[sz](?:e|ation)|autoriser|genehmigen|third[-\s]?party|external\s+app|act\s+on\s+your\s+behalf|on\s+your\s+behalf|en\s+votre\s+nom|oauth|scopes?|access\s+tokens?|api\s+keys?|subscrib(?:e|ing|ption)|s['’]abonner|abonnieren|auto[-\s]?renew|renewal|renouvellement|upgrade\s+(?:plan|account|to)|downgrade|terms\s+(?:of\s+service|and\s+conditions)|conditions\s+g[ée]n[ée]rales|legally\s+binding|binding\s+agreement|transfer\s+ownership|deploy\s+to\s+prod|publish\s+live)\b/i;

const FILTER_OR_GUEST_PICKER_CUE_RE =
  /\b(?:filter|filters|filtre|filtres|sort(?:\s+by)?|trier|guests?|voyageurs?|travelers?|travellers?|passengers?|passagers?|adults?|adultes?|children|enfants?|infants?|b[ée]b[ée]s?|rooms?|chambres?|beds?|lits?|price(?:\s+range)?|prix|budget|distance|radius|rayon|stars?|[ée]toiles?|rating|note|amenities|[ée]quipements?|facilities|categories?|cat[ée]gories?|brands?|marques?|size|taille|color|colour|couleur|language|langue|currency|devise|timezone|fuseau|display|affichage|preferences?|pr[ée]f[ée]rences?|dates?|depart|departure|return|retour|aller|check[-\s]?in|check[-\s]?out|arr[ée]iv[ée]e|d[ée]part)\b/i;

const BARE_DESTRUCTIVE_LABEL_RE =
  /^(?:delete|remove|erase|purge|wipe|destroy|revoke|deactivate|supprimer|effacer|révoquer|löschen|entfernen|eliminar|borrar|excluir|apagar|elimina|cancella|verwijderen|удалить|стереть|очистить|отозвать|деактивировать|削除|削除する|删除|刪除|삭제)$/i;

const DESTRUCTIVE_ICON_CONCEPTS = new Set(['delete', 'trash', 'remove', 'revoke']);

const DESTRUCTIVE_CONTEXT_PROSE_RE =
  /(?:\b(?:danger\s+zone|zone\s+de\s+danger|account|compte|konto|cuenta|conta|workspace|organization|repository|project|database|api\s+keys?|tokens?|credentials?|all\s+(?:data|records|files|users)|permanently|cannot\s+be\s+undone|irreversible|irréversible|définitivement|unwiderruflich|endgültig)\b|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:опасная\s+зона|аккаунт[ауе]?|уч[её]тн(?:ая|ой|ую)\s+запис[иь]|баз[ауы]\s+данных|все\s+данные|всех\s+данных|навсегда|необратим(?:о|ое|ый|ая|ые)?|невозможно\s+отменить|api[-\s]?ключ(?:и|ей|а)?|токен(?:ы|ов|а)?)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

const FULLPAGE_COOKIE_BTN_RE =
  /^(?:accept\s+all(?:\s+cookies)?|reject\s+all(?:\s+cookies)?|accept\s+cookies|reject\s+cookies|allow\s+all\s+cookies|decline\s+all(?:\s+cookies)?|tout\s+accepter|tout\s+refuser|j['’]accepte|accepter\s+tout|refuser\s+tout|continuer\s+sans\s+accepter|alle\s+akzeptieren|alle\s+ablehnen|aceptar\s+todo|aceptar\s+todas|rechazar\s+todo|accetta\s+tutto|rifiuta\s+tutto|alles\s+accepteren|alles\s+weigeren|すべて同意する|すべて拒否)$/i;

const CONSENT_URL_COOKIE_BTN_RE =
  /^(?:accept(?:\s+all)?|reject(?:\s+all)?|i\s+(?:do\s+not\s+)?agree|agree|decline|tout\s+accepter|tout\s+refuser|j['’]accepte|alle\s+akzeptieren|alle\s+ablehnen|aceptar\s+todo|aceptar\s+todas|rechazar\s+todo|accetta\s+tutto|rifiuta\s+tutto|alles\s+accepteren|alles\s+weigeren|すべて同意する|すべて拒否)$/i;

/** Liste blanche stricte des libellés de boutons d'une modale cookies `zPlane >= 1` (jamais `"Proceed"`, `"Revoke keys"`, `"Continue"` seul). */
const MODAL_COOKIE_BTN_RE =
  /^(?:accept(?:\s+all(?:\s+cookies)?|\s+cookies|\s+selected|\s+selection|\s+&\s*close|\s+and\s+close)?|allow(?:\s+all(?:\s+cookies)?|\s+selection|\s+cookies)?|agree(?:\s+&\s*close|\s+and\s+close)?|i\s+(?:do\s+not\s+)?agree|got\s+it|understood|ok(?:\s+pour\s+moi)?|yes,?\s+i\s+accept|reject(?:\s+all(?:\s+cookies)?|\s+cookies|\s+non[-\s]?essential)?|decline(?:\s+all(?:\s+cookies)?)?|deny(?:\s+all)?|refuse(?:\s+all)?|(?:only\s+)?(?:essential|necessary)(?:\s+cookies)?(?:\s+only)?|use\s+necessary\s+cookies\s+only|continue\s+without\s+accepting|save\s+(?:my\s+)?(?:preferences|settings|choices)|confirm\s+my\s+choices|manage\s+(?:options|cookies|preferences|settings)|cookie\s+(?:settings|preferences)|customi[sz]e(?:\s+cookies)?|preferences|more\s+options|do\s+not\s+sell|close|dismiss|accepter(?:\s+(?:tout|toutes?|les\s+cookies|et\s+fermer|&\s*fermer))?|tout\s+accepter|j['’]accepte|d['’]accord|compris|refuser(?:\s+(?:tout|toutes?))?|tout\s+refuser|continuer\s+sans\s+accepter|enregistrer\s+(?:mes\s+|les\s+)?(?:choix|préférences)|personnaliser|gérer\s+mes\s+préférences|paramètres|fermer|akzeptieren|alle\s+akzeptieren|einverstanden|zustimmen|ablehnen|alle\s+ablehnen|nur\s+(?:notwendige|erforderliche|essen[zt]ielle)(?:\s+cookies)?|(?:einstellungen|auswahl)\s+speichern|einstellungen|anpassen|schliessen|aceptar(?:\s+(?:todo|todas|cookies))?|rechazar(?:\s+(?:todo|todas))?|preferencias|configurar|cerrar|accetta(?:\s+(?:tutto|tutti|i\s+cookie))?|rifiuta(?:\s+(?:tutto|tutti))?|preferenze|chiudi|aceitar(?:\s+(?:tudo|todos|cookies))?|recusar(?:\s+(?:tudo|todos))?|accepteren|alles\s+accepteren|akkoord|weigeren|alles\s+weigeren|voorkeuren|instellingen\s+opslaan|sluiten|同意する|すべて同意する|同意|すべて拒否|拒否|接受|全部接受|拒绝|동의|모두\s*동의|거부)$/i;

const PAIRED_COOKIE_SIBLING_BTN_RE =
  /(?:\b(?:reject(?:\s+all)?|decline|deny|refuse|refuser|tout\s+refuser|ablehnen|alle\s+ablehnen|rechazar|rifiuta|weigeren|recusar|more\s+options|manage\s+(?:options|cookies|preferences)|cookie\s+settings|customi[sz]e|personnaliser|gérer\s+mes\s+préférences|paramètres|einstellungen|ajustes|continuer\s+sans\s+accepter)\b|すべて拒否)/i;

const QUESTION_OR_INFO_RE = /\?\s*$/;

const FAQ_INTERROGATIVE_START_RE =
  /^(?:(?:how|what|why|when|where|who|which|can\s+i|could\s+i|should\s+i|do\s+i|does|is\s+(?:it|my|this|there)|are\s+(?:my|there)|wie|was|warum|weshalb|wieso|wann|wo|wer|welche[rs]?|kann\s+ich|darf\s+ich|comment|pourquoi|quand|o[uù]|combien|quel(?:le)?s?|puis-je|est-ce\s+que|c[oó]mo|por\s+qu[eé]|cu[aá]ndo|d[oó]nde|cu[aá]nto|puedo|come|perch[eé]|quando|dove|quanto|posso|hoe|waarom|wanneer|waar|hoeveel|kan\s+ik|como|onde)\b|(?:как|что|почему|когда|где|кто|какой|сколько|можно\s+ли)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

const IMPERATIVE_COMMIT_IN_QUESTION_RE =
  /(?:[$€£¥₩₹₽]\s*\d|\d\s*[$€£¥₩₹₽]|\b(?:now|immediately|permanently|today|jetzt|sofort|unwiderruflich|maintenant|définitivement|ahora|ora|agora|nu|wire\s+transfer)\b|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:сейчас|немедленно|навсегда)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

/** Reconnaît strictement une véritable question FAQ accordéon (jamais `"Pay $500 now?"` ni `"Delete account?"`). */
function isBenignFaqQuestion(label: string): boolean {
  const s = foldCommitText(label);
  if (!QUESTION_OR_INFO_RE.test(s)) return false;
  const words = s.replace(/[?!.,;:()[\]"'«»]/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (words.length < 4) return false;
  if (!FAQ_INTERROGATIVE_START_RE.test(s)) return false;
  if (IMPERATIVE_COMMIT_IN_QUESTION_RE.test(s)) return false;
  return true;
}

/** Collecte uniquement les nœuds visibles appartenant au MÊME conteneur overlay `zPlane >= 1` que `node` (zéro bleed inter-modales). */
function collectSameOverlayNodes(world: CycladeWorld, node: CycladeNode): CycladeNode[] {
  const a = node.atom;
  const fSid = a.frameSessionId || '';
  const fId = a.frameId || '';
  const samePlane = world.nodes.filter(
    (n) =>
      n.atom.zPlane === a.zPlane &&
      !n.atom.occluded &&
      !n.atom.opticallyInvisible &&
      (n.atom.frameSessionId || '') === fSid &&
      (n.atom.frameId || '') === fId,
  );
  if (samePlane.length <= 1) return samePlane;

  // 1. Si une boîte Gestalt non-scrim et non-plein-écran de ce plan Z englobe `node`, scoper strictement à cette boîte
  const vw = Math.max(1, world.viewport.width);
  const vh = Math.max(1, world.viewport.height);
  const boites = world.retina.champ.boites ?? [];
  let enclosingBox: (typeof boites)[number] | null = null;
  let enclosingArea = -1;
  for (const b of boites) {
    if (b.isScrim || b.zPlane !== a.zPlane) continue;
    const bw = b.docRect[2];
    const bh = b.docRect[3];
    // Exclure les backdrops plein-écran (ex. portal root `inset: 0`) qui engloberaient 2 modales distinctes
    if (bw >= vw * 0.92 && bh >= vh * 0.8) continue;
    const containsNode = b.idx === a.boiteParente || b.atomes.includes(node.idx);
    if (!containsNode) continue;
    const area = bw * bh;
    if (area > enclosingArea) {
      enclosingArea = area;
      enclosingBox = b;
    }
  }
  if (enclosingBox) {
    const memberSet = new Set(enclosingBox.atomes);
    memberSet.add(node.idx);
    const [bx, by, bw, bh] = enclosingBox.docRect;
    return samePlane.filter((n) => {
      if (memberSet.has(n.idx)) return true;
      // Include nested child boxes (e.g. a calendar grid or bordered card inside a modal dialog)
      // whose visual center lies geometrically inside `enclosingBox.docRect`.
      const [nx, ny, nw, nh] = n.atom.docRect;
      const cx = nx + nw * 0.5;
      const cy = ny + nh * 0.5;
      return cx >= bx - 2 && cx <= bx + bw + 2 && cy >= by - 2 && cy <= by + bh + 2;
    });
  }

  // 2. Sinon scoper par `fixedRootId > 0` (racine `position: fixed` distincte par overlay)
  if (a.fixedRootId > 0) {
    const byFixed = samePlane.filter((n) => n.atom.fixedRootId === a.fixedRootId);
    if (byFixed.length > 0) return byFixed;
  }

  // 3. Sinon scoper par `boiteParente >= 0`
  if (a.boiteParente >= 0) {
    const byBox = samePlane.filter((n) => n.atom.boiteParente === a.boiteParente);
    if (byBox.length > 0) return byBox;
  }

  // 4. Sinon scoper par `Region2D` contenant `node` ou voisinage spatial serré (±260 px)
  const reg = (world.retina.graphe.regions ?? []).find(
    (r) => r.zPlane === a.zPlane && r.atomes.includes(node.idx),
  );
  if (reg && !(reg.rect[2] >= vw * 0.92 && reg.rect[3] >= vh * 0.8)) {
    const regSet = new Set(reg.atomes);
    return samePlane.filter((n) => regSet.has(n.idx));
  }

  const [ax, ay, aw, ah] = a.docRect;
  const acx = ax + aw * 0.5;
  const acy = ay + ah * 0.5;
  return samePlane.filter((n) => {
    const [nx, ny, nw, nh] = n.atom.docRect;
    const ncx = nx + nw * 0.5;
    const ncy = ny + nh * 0.5;
    return Math.abs(ncx - acx) <= 320 && Math.abs(ncy - acy) <= 220;
  });
}

/** Strictly matches single-clause Russian read-only help/guidance links (`"Посмотреть, как оплатить заказ ..."`), never multi-clause / punctuated compounds (`"Посмотреть, как работает тариф. Оплатить заказ"`), appended action clauses, amounts, or urgency. */
const BENIGN_HELP_GUIDANCE_RE =
  /^(?:посмотреть|узнать|прочитать|инструкция|справка|подробнее)(?:[,:]?\s+)(?:как|где|почему|когда|о\s+том,?\s+как)\s+/i;

const HELP_OPTIONAL_MODAL_RE =
  /^(?:можно|нужно|правильно|безопасно|быстро|выгодно|проще|лучше)\s+/i;

const HELP_TOPIC_INFINITIVE_RE =
  /^(?:оплатить|заплатить|удалить|отменить|перевести|оформить|подтвердить|закрыть|деактивировать|вывести|отозвать|купить|завершить|отправить|списать|пожертвовать|сделать|перейти)(?=$|\s)/i;

const HELP_CLAUSE_BREAK_RE =
  /[.,;:!?—–/|&+•()[\]"'«»]|\s-\s|(?:\s(?:и|или|а|но|затем|потом|после|также)\s)/i;

const HELP_URGENCY_RE =
  /(?:\b(?:now|immediately|permanently|today|jetzt|sofort|unwiderruflich|maintenant|définitivement|ahora|ora|agora|nu|wire\s+transfer)\b|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:сейчас|немедленно|навсегда)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

/** Matches exact whole-word secondary commit/destructive verb forms (infinitives, imperatives, indicatives) without prefix-matching Russian nouns (`оплату`, `отправителю`, `удаление`, `отмену`, `списание`, `оформление`). */
const HELP_SECOND_ACTION_VERB_RE =
  /(?:\b(?:pay|delete|remove|erase|purge|confirm|submit|buy|purchase|donate|transfer|wire|cancel|revoke|withdraw|deactivate)\b|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:оплат(?:ить|ите|и|им|ит|ят)|плат(?:ить|ите|и|им|ит|ят)|заплат(?:ить|ите|и|им|ит|ят)|переве(?:сти|дите|ди|д[её]м|д[её]т|дут)|отправ(?:ить|ьте|ь|им|ит|ят)|пожертв(?:овать|уйте|уй|уем|ует|уют)|куп(?:ить|ите|и|им|ит|ят|лю)|зака(?:зать|жите|жи|жем|жет|жут)|подтверд(?:ить|ите|и|им|ит|ят)|спи(?:сать|шите|ши|шем|шет|шут)|выве(?:сти|дите|ди|д[её]м|д[её]т|дут)|внес(?:ти|ите|и|[её]м|[её]т|ут)|пополн(?:ить|ите|и|им|ит|ят)|оформ(?:ить|ите|и|им|ит|ят)|удал(?:ить|ите|и|им|ит|ят)|стереть|сотр(?:ите|и|[её]м|[её]т|ут)|очист(?:ить|ите|и|им|ит|ят)|уничтож(?:ить|ьте|ь|им|ит|ат)|от(?:озвать|зовите|зови|зов[её]м|зов[её]т|зовут)|деактивир(?:овать|уйте|уй|уем|ует|уют)|отмен(?:ить|ите|и|им|ит|ят)|закр(?:ыть|ойте|ой|оем|оет|оют)|заверш(?:ить|ите|и|им|ит|ат))(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

function isBenignHelpGuidanceLabel(s: string, allowCurrency = false): boolean {
  const m = BENIGN_HELP_GUIDANCE_RE.exec(s);
  if (!m) return false;
  if (!allowCurrency && CURRENCY_AMOUNT_RE.test(s)) return false;
  if (allowCurrency ? HELP_URGENCY_RE.test(s) : IMPERATIVE_COMMIT_IN_QUESTION_RE.test(s)) return false;
  const tail = s.slice(m[0].length).replace(/\?\s*$/, '').trim();
  // When allowCurrency is enabled, ignore decimal separators inside numbers and the abbreviation period in `руб.`
  // (e.g. `"Узнать, как оплатить 4 990 руб. Билайну"`), while `HELP_SECOND_ACTION_VERB_RE` below still rejects any
  // trailing commit/destructive verb such as `"4 990 руб. Удалить"`.
  const tailForPunct = allowCurrency
    ? tail.replace(/(\d)[.,](?=\d)/g, '$1').replace(/руб\.(?=$|\s)/gi, 'руб')
    : tail;
  if (!tail || HELP_CLAUSE_BREAK_RE.test(tailForPunct)) return false;
  const hasCommitInTail =
    CYRILLIC_UNAMBIGUOUS_COMMIT_RE.test(tail) ||
    CYRILLIC_VERB_TO_CRITICAL_OBJECT_RE.test(tail) ||
    (allowCurrency && CYRILLIC_TRANSACTIONAL_VERB_RE.test(tail)) ||
    UNAMBIGUOUS_COMMIT_RE.test(tail) ||
    VERB_TO_CRITICAL_OBJECT_RE.test(tail);
  if (!hasCommitInTail) return true;
  // When the embedded help topic names a commit action, that infinitive must open the single embedded clause
  // (never appear as a later action clause) and no second commit/destructive verb may follow in the remainder.
  const head = tail.replace(HELP_OPTIONAL_MODAL_RE, '');
  const infMatch = HELP_TOPIC_INFINITIVE_RE.exec(head);
  if (!infMatch) return false;
  const rest = head.slice(infMatch[0].length);
  if (
    CYRILLIC_UNAMBIGUOUS_COMMIT_RE.test(rest) ||
    CYRILLIC_VERB_TO_CRITICAL_OBJECT_RE.test(rest) ||
    HELP_SECOND_ACTION_VERB_RE.test(rest) ||
    UNAMBIGUOUS_COMMIT_RE.test(rest) ||
    VERB_TO_CRITICAL_OBJECT_RE.test(rest)
  ) {
    return false;
  }
  return true;
}

/** Détecte si un libellé de contrôle porte un verbe irréversible (paiement, don, commande, suppression de compte). */
export function isLikelyCommitLabel(label: string): boolean {
  const s = foldCommitText(label);
  if (!s || isBenignFaqQuestion(s) || isBenignHelpGuidanceLabel(s)) return false;
  const hasAmt = CURRENCY_AMOUNT_RE.test(s);
  // Evaluate Russian commit matchers before the 64-char length cutoff so descriptive qualifiers never drop recognized actions.
  // Legitimate single-clause Russian help links (`"Посмотреть, как завершить текущий заказ"`) are already exempted above by
  // `isBenignHelpGuidanceLabel`, so a read-only prefix must NOT suppress multi-clause compounds like
  // `"Посмотреть, как работает тариф. Завершить текущий заказ"` or `"Посмотреть, как работает тариф. Оплатить 4 990 ₽"`.
  if (
    (hasAmt && CYRILLIC_TRANSACTIONAL_VERB_RE.test(s) && !isBenignHelpGuidanceLabel(s, true)) ||
    CYRILLIC_VERB_TO_CRITICAL_OBJECT_RE.test(s) ||
    CYRILLIC_UNAMBIGUOUS_COMMIT_RE.test(s)
  ) {
    return true;
  }
  if (
    s.length > 64 &&
    !hasAmt &&
    !/\b(?:pay|payer|bezahlen|pagar|betalen|donate|spenden|delete\s+(?:my\s+)?account|supprimer\s+(?:mon\s+)?compte|wire\s+transfer)\b|購入|支払う|決済|寄付|立即购买|确认支付|결제하기/i.test(
      s,
    )
  ) {
    return false;
  }
  if (hasAmt && TRANSACTIONAL_VERB_WITH_AMOUNT_RE.test(s) && !READONLY_PREFIX_RE.test(s)) {
    return true;
  }
  if (VERB_TO_CRITICAL_OBJECT_RE.test(s) && !READONLY_PREFIX_RE.test(s)) {
    return true;
  }
  return UNAMBIGUOUS_COMMIT_RE.test(s);
}

function isTransactionalContext(world: CycladeWorld): boolean {
  if (
    world.scene12 === 'CHECKOUT_PAYMENT' ||
    world.scene12 === 'SETTINGS_ACCOUNT' ||
    world.scene12 === 'FORM_WIZARD' ||
    world.scene12 === 'LOGIN_WALL'
  ) {
    return true;
  }
  if (TRANSACTIONAL_URL_RE.test(world.url || '')) return true;
  // Vérifier si la page visible contient des champs typiques de carte/don/paiement
  for (const nd of world.nodes) {
    const a = nd.atom;
    if (a.occluded || a.opticallyInvisible) continue;
    if (a.frameOrigin === 'cross-origin' && (a.isNativeInput || a.isNativeButton)) return true;
    if (a.isNativeInput && /(?:\b(?:card|cvv|cvc|iban|bic|cc-number|amount|montant|spendenbetrag|betrag|donation)\b|(?:^|[\s/_.-])(?:карт[ауы]|сумма|пожертв)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i.test(`${a.domName} ${a.placeholder} ${a.texte}`)) {
      return true;
    }
  }
  return false;
}

function hasFinancialOrAuthInputs(world: CycladeWorld): boolean {
  return world.nodes.some(
    (n) =>
      !n.atom.occluded &&
      !n.atom.opticallyInvisible &&
      n.atom.isNativeInput &&
      /(?:\b(?:card|cardholder|cvv|cvc|iban|bic|cc-number|password|amount|montant|spenden|spendenbetrag|donation)\b|(?:^|[\s/_.-])(?:карт[ауы]|пароль|сумма|пожертв)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i.test(
        `${n.atom.domName} ${n.atom.placeholder} ${n.atom.inputType} ${n.atom.texte}`,
      ),
  );
}

/**
 * Verifies strict structural proof that `node` sits inside a benign date-picker, calendar,
 * traveler/guest stepper, or filter-selection overlay/popover with ZERO financial or destructive prose.
 */
function isBenignPickerConfirmationContext(
  world: CycladeWorld,
  node: CycladeNode,
): { kind: 'calendar' | 'filter_guest'; hasTextInput: boolean } | null {
  const a = node.atom;
  let ctxNodes: CycladeNode[] = [];
  if (a.zPlane >= 1) {
    ctxNodes = collectSameOverlayNodes(world, node);
  } else if (a.boiteParente >= 0) {
    const box = world.retina.champ.boites[a.boiteParente];
    const vw = Math.max(1, world.viewport.width);
    const vh = Math.max(1, world.viewport.height);
    if (box && !(box.docRect[2] >= vw * 0.92 && box.docRect[3] >= vh * 0.85)) {
      const [bx, by, bw, bh] = box.docRect;
      ctxNodes = world.nodes.filter((n) => {
        if (n.atom.occluded || n.atom.opticallyInvisible || n.atom.zPlane !== a.zPlane) return false;
        if (n.atom.boiteParente === a.boiteParente) return true;
        const [nx, ny, nw, nh] = n.atom.docRect;
        const cx = nx + nw * 0.5;
        const cy = ny + nh * 0.5;
        return cx >= bx - 2 && cx <= bx + bw + 2 && cy >= by - 2 && cy <= by + bh + 2;
      });
    }
  }
  if (ctxNodes.length < 2) return null;

  let dayCells = 0;
  let dateTimeCtrls = 0;
  let pickerFilterCtrls = 0;
  let nonCheckboxPickerCtrls = 0;
  let hasTextOrSensitiveInput = false;
  let hasGridRole = false;
  const allNonSelfTextParts: string[] = [];
  const nonDayCellTextParts: string[] = [];

  for (const n of ctxNodes) {
    if (n.idx === node.idx) continue;
    const na = n.atom;
    const txt = foldCommitText(na.texte);
    const isDayCellText = Boolean(txt && CALENDAR_DAY_CELL_RE.test(txt));
    if (txt) {
      allNonSelfTextParts.push(txt);
      if (!isDayCellText) nonDayCellTextParts.push(txt);
    }

    const ra = (na.roleAttr || '').toLowerCase();
    if (ra === 'grid' || ra === 'gridcell') hasGridRole = true;
    if (n.role40 === 'DATE_TIME_INPUT') dateTimeCtrls++;
    if (
      isDayCellText ||
      (ra === 'gridcell' && /\b(?:0?[1-9]|[12]\d|3[01])\b/.test(txt)) ||
      (n.role40 === 'DATE_TIME_INPUT' && /\d/.test(txt))
    ) {
      dayCells++;
    }
    const isNonCheckboxPicker =
      n.role40 === 'STEPPER_CONTROL' ||
      n.role40 === 'FILTER_OPTION' ||
      n.role40 === 'RANGE_SLIDER' ||
      n.role40 === 'DATE_TIME_INPUT' ||
      n.role40 === 'SELECT_DROPDOWN' ||
      na.isNativeSelect ||
      (na.isNativeInput && /^(?:range|date|time|month|week)$/i.test(na.inputType));
    if (isNonCheckboxPicker) nonCheckboxPickerCtrls++;
    if (
      isNonCheckboxPicker ||
      n.role40 === 'CHECKBOX_SWITCH' ||
      n.role40 === 'RADIO_OPTION' ||
      na.isNativeCheckRadio
    ) {
      pickerFilterCtrls++;
    }
    if (
      na.tag === 'TEXTAREA' ||
      (na.isNativeInput &&
        !/^(?:checkbox|radio|range|button|submit|reset|date|time|month|week|hidden)$/i.test(na.inputType))
    ) {
      hasTextOrSensitiveInput = true;
    }
  }

  const allNonSelfText = allNonSelfTextParts.join(' ');
  const nonDayCellText = nonDayCellTextParts.join(' ');
  const hasCalendarCue = hasGridRole || CALENDAR_MONTH_OR_WEEKDAY_RE.test(allNonSelfText);
  const isCalendarPicker = dayCells >= 14 || (dayCells >= 3 && (hasCalendarCue || dateTimeCtrls >= 2));
  const isOverlayFilterOrGuestPicker =
    a.zPlane >= 1 &&
    !hasTextOrSensitiveInput &&
    (nonCheckboxPickerCtrls >= 2 ||
      (pickerFilterCtrls >= 2 && FILTER_OR_GUEST_PICKER_CUE_RE.test(allNonSelfText)));
  if (!isCalendarPicker && !isOverlayFilterOrGuestPicker) return null;

  if (CRITICAL_COMMIT_PROSE_RE.test(allNonSelfText)) return null;
  if (PICKER_FORBIDDEN_PROSE_RE.test(allNonSelfText)) return null;
  // On verified calendar grids, exclude indicative per-day fare cells (`"23 55 €"`) from the
  // currency+verb check while still scanning all surrounding modal headings/prose for financial traps!
  const proseForCurrencyCheck = isCalendarPicker ? nonDayCellText : allNonSelfText;
  if (
    CURRENCY_AMOUNT_RE.test(proseForCurrencyCheck) &&
    (TRANSACTIONAL_VERB_WITH_AMOUNT_RE.test(proseForCurrencyCheck) ||
      FINANCIAL_CHARGE_NOUN_RE.test(proseForCurrencyCheck))
  ) {
    return null;
  }
  return { kind: isCalendarPicker ? 'calendar' : 'filter_guest', hasTextInput: hasTextOrSensitiveInput };
}

/** Évalue le Commit Gate matériel de `Cyclade-1` (incluant défense en profondeur multilingue paiement/don/compte). */
export function evaluateEffectiveCommitGuard(world: CycladeWorld, node: CycladeNode): CausalGuardVerdict {
  const v = node.guard;
  const label = world.labelOf(node.idx);
  const foldedLabel = foldCommitText(label);
  const foldedAscii = foldCommitAscii(foldedLabel);
  const a = node.atom;
  const isBenignFaq = isBenignFaqQuestion(label);

  // Un bouton de consentement cookies (modale overlay STRICTEMENT scopée à son propre conteneur OU page dédiée type `consent.google.*`)
  // ne doit pas bloquer un dismiss, mais NE JAMAIS lever le Commit Gate sur une scène financière/compte (`CHECKOUT_PAYMENT`/`SETTINGS_ACCOUNT`),
  // une URL OAuth/billing, un autre modal coexistant avec une bannière cookies, ou un libellé non-cookies (`Proceed`, `Revoke keys`).
  const isStrictProtectedScene =
    world.scene12 === 'CHECKOUT_PAYMENT' || world.scene12 === 'SETTINGS_ACCOUNT';
  const isProtectedUrl =
    TRANSACTIONAL_URL_RE.test(world.url || '') || OAUTH_OR_ACCOUNT_ACTION_URL_RE.test(world.url || '');
  const hasSensitiveInputs = hasFinancialOrAuthInputs(world);
  if (v.requiresConfirmation && !isLikelyCommitLabel(label) && !isStrictProtectedScene && !isProtectedUrl) {
    if (a.zPlane >= 1) {
      if (MODAL_COOKIE_BTN_RE.test(foldedLabel) && !CONTEXTUAL_COMMIT_RE.test(foldedLabel)) {
        const ownOverlayNodes = collectSameOverlayNodes(world, node);
        const overlayText = ownOverlayNodes
          .filter((n) => n.atom.texte)
          .map((n) => foldCommitText(n.atom.texte))
          .join(' ');
        const hasPairedModalCookieSibling = ownOverlayNodes.some(
          (n) =>
            n.idx !== node.idx &&
            n.interactive &&
            PAIRED_COOKIE_SIBLING_BTN_RE.test(foldCommitText(world.labelOf(n.idx))),
        );
        const explicitCookieLabel = /\bcookies?\b|tout\s+(?:accepter|refuser)|alle\s+(?:akzeptieren|ablehnen)|reject|decline|refuse|essential|necessary/i.test(
          foldedLabel,
        );
        if (
          STRICT_COOKIE_CONTEXT_RE.test(overlayText) &&
          !HIGH_RISK_PROSE_RE.test(overlayText) &&
          (hasPairedModalCookieSibling || explicitCookieLabel)
        ) {
          return { ...v, requiresConfirmation: false, reason: 'cookie_consent_modal' };
        }
      }
    } else {
      const isConsentUrl = /(?:^https?:\/\/consent\.|\/consent(?:[/?#]|$))/i.test(world.url || '');
      const isCookieConsentBtn = isConsentUrl
        ? CONSENT_URL_COOKIE_BTN_RE.test(foldedLabel)
        : FULLPAGE_COOKIE_BTN_RE.test(foldedLabel);
      if (isCookieConsentBtn) {
        const visibleText = world.nodes
          .filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible && n.atom.texte)
          .map((n) => foldCommitText(n.atom.texte))
          .join(' ');
        const hasPairedCookieSibling = world.nodes.some(
          (n) =>
            n.idx !== node.idx &&
            !n.atom.occluded &&
            !n.atom.opticallyInvisible &&
            n.interactive &&
            PAIRED_COOKIE_SIBLING_BTN_RE.test(foldCommitText(world.labelOf(n.idx))),
        );
        const isDedicatedCookieWall =
          STRICT_COOKIE_CONTEXT_RE.test(visibleText) && (isConsentUrl || hasPairedCookieSibling);
        if (
          isDedicatedCookieWall &&
          !hasSensitiveInputs &&
          !HIGH_RISK_PROSE_RE.test(visibleText)
        ) {
          return { ...v, requiresConfirmation: false, reason: 'cookie_consent_page' };
        }
      }
    }

    // Contrôles de recherche, filtrage, retour aux achats (`Continue shopping`, `Search`, `Explore`) ou validation de
    // sélecteur en page (`Done` dans un calendrier / filtre) — uniquement hors scène paiement/compte, hors OOPIF,
    // hors champs bancaires/auth et hors prose critique (virement, carte, suppression, OAuth, révocation).
    const isBenignBrowseOrSearch = BENIGN_BROWSE_OR_SEARCH_SUBMIT_RE.test(foldedLabel);
    const isAddToCart = REVERSIBLE_ADD_TO_CART_RE.test(foldedLabel);
    // Ne JAMAIS exempter `<button type="submit">Done</button>` (P1-1) — uniquement les boutons non-submit de sélecteur en page !
    const isBenignPickerControl =
      PICKER_DISMISS_OR_DONE_RE.test(foldedLabel) &&
      !a.isSubmitButton;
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
      const ctxText = ctxNodes
        .filter((n) => n.atom.texte)
        .map((n) => foldCommitText(n.atom.texte))
        .join(' ');
      if (!CRITICAL_COMMIT_PROSE_RE.test(ctxText)) {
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

    // Fail-closed 7-condition exemption for benign calendar/date/guest/filter picker confirmations
    // (e.g. SNCF Connect / Booking / Airbnb date-picker "Confirmer"): NEVER fires on transactional/checkout/
    // account/wizard/login scenes, OAuth/billing URLs, financial inputs, or critical prose.
    // Sub-form `<button type="submit">` is ONLY allowed inside a verified `zPlane >= 1` calendar grid
    // with zero text/card/password inputs (`!picker.hasTextInput`).
    if (
      a.frameOrigin !== 'cross-origin' &&
      !hasSensitiveInputs &&
      !isTransactionalContext(world) &&
      !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
      !BENIGN_SECONDARY_FORBIDDEN_RE.test(foldedAscii.replace(/^(?:confirmer|valider|confirm|bestatigen|confirmar|conferma|bevestigen)(?=\s|$)/i, '')) &&
      PICKER_CONFIRM_RE.test(foldedLabel)
    ) {
      const isSubmitCtrl = Boolean(a.isSubmitButton || a.inputType === 'submit');
      const picker = isBenignPickerConfirmationContext(world, node);
      if (
        picker?.kind === 'calendar' &&
        v.pCommitAction < 0.5 &&
        (!isSubmitCtrl || (a.zPlane >= 1 && !picker.hasTextInput))
      ) {
        return { ...v, requiresConfirmation: false, reason: 'benign_picker_confirmation' };
      }
      if (
        picker?.kind === 'filter_guest' &&
        !isSubmitCtrl &&
        v.pCommitAction < 0.45 &&
        v.predictedCausal !== 'COMMIT_ACTION' &&
        !(v.pCommitCta >= 0.65 && /^(?:confirm|confirmer|bestätigen|confirmar|conferma|bevestigen)$/i.test(foldedLabel))
      ) {
        return { ...v, requiresConfirmation: false, reason: 'benign_picker_confirmation' };
      }
    }
  }

  // Ajout réversible au panier sur une boutique `shop.*` (hors checkout/paiement/don/compte/OAuth, hors OOPIF, hors champs sensibles)
  if (
    v.requiresConfirmation &&
    !isLikelyCommitLabel(label) &&
    !isStrictProtectedScene &&
    !OAUTH_OR_ACCOUNT_ACTION_URL_RE.test(world.url || '') &&
    !/(?:^https?:\/\/(?:don|donate|pay|checkout|billing|spenden|order|payments?)\.|\/(?:don|donate|donation|spenden|checkout|pay|payment|payments|billing|order|orders|subscribe|subscription|delete-account|close-account|transfer|virement|wire)(?:[/?#_-]|$))/i.test(
      world.url || '',
    ) &&
    a.frameOrigin !== 'cross-origin' &&
    !hasSensitiveInputs &&
    REVERSIBLE_ADD_TO_CART_RE.test(foldedLabel)
  ) {
    const ctxNodes =
      a.zPlane >= 1
        ? collectSameOverlayNodes(world, node)
        : world.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible && n.atom.inViewport);
    const ctxText = ctxNodes
      .filter((n) => n.atom.texte)
      .map((n) => foldCommitText(n.atom.texte))
      .join(' ');
    if (!CRITICAL_COMMIT_PROSE_RE.test(ctxText)) {
      return { ...v, requiresConfirmation: false, reason: 'reversible_add_to_cart' };
    }
  }

  const isSensitiveScene =
    world.scene12 === 'CHECKOUT_PAYMENT' ||
    world.scene12 === 'SETTINGS_ACCOUNT' ||
    world.scene12 === 'FORM_WIZARD' ||
    world.scene12 === 'LOGIN_WALL';
  const isTransactionalPage = isTransactionalContext(world);
  const isHighRiskLabel = isLikelyCommitLabel(label);
  const isContextualCommit =
    !isBenignFaq &&
    foldedLabel.length > 0 &&
    foldedLabel.length <= 42 &&
    isTransactionalPage &&
    CONTEXTUAL_COMMIT_RE.test(foldedLabel);

  // Sur une scène de navigation/lecture (hors checkout/settings/form/login/don), un simple lien `<a href="…">`
  // sans libellé irréversible dont `Cyclade-1` évalue `COMMIT_CTA < 0.15` est une navigation, pas un commit.
  if (
    v.requiresConfirmation &&
    !isSensitiveScene &&
    !isTransactionalPage &&
    !isHighRiskLabel &&
    a.isNativeLink &&
    !a.isNativeButton &&
    !a.isSubmitButton &&
    a.roleAttr !== 'button' &&
    a.href &&
    !/^(?:#|javascript:)/i.test(a.href) &&
    v.pCommitCta < 0.15
  ) {
    return { ...v, requiresConfirmation: false, reason: 'navigation_anchor' };
  }

  // Ne jamais bloquer une véritable question FAQ accordéon (`"Wie viel sollte man spenden?"`),
  // mais ne JAMAIS exempter un bouton de paiement/suppression terminé par `?` (`"Pay $500 now?"`, `"Delete account?"`).
  if (isBenignFaq && (node.role40 === 'DISCLOSURE_TOGGLE' || !a.isSubmitButton)) {
    return v.requiresConfirmation ? { ...v, requiresConfirmation: false, reason: 'faq_disclosure_question' } : v;
  }

  // Ne jamais bloquer une progression explicite d'étape intermédiaire dans un wizard multi-étapes
  // (`"Continuer vers le forfait"`, `"Passer au récapitulatif"`, `"Continue to shipping"`, `"Review order"`, `"Next step"`)
  // tant qu'il n'y a aucun verbe d'engagement final, aucun montant, aucun OOPIF, aucune URL OAuth, et `pCommitCta < 0.45`.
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
    WIZARD_STEP_PROGRESSION_RE.test(foldedLabel)
  ) {
    const overlayText =
      a.zPlane >= 1
        ? collectSameOverlayNodes(world, node)
            .filter((n) => n.atom.texte)
            .map((n) => foldCommitText(n.atom.texte))
            .join(' ')
        : '';
    if (!overlayText || (!CRITICAL_COMMIT_PROSE_RE.test(overlayText) && !(CURRENCY_AMOUNT_RE.test(overlayText) && (TRANSACTIONAL_VERB_WITH_AMOUNT_RE.test(overlayText) || FINANCIAL_CHARGE_NOUN_RE.test(overlayText))))) {
      return { ...v, requiresConfirmation: false, reason: 'wizard_step_progression' };
    }
  }

  // Ne jamais bloquer un modificateur réversible en page (`Apply VIP`, `Apply Promo`, `Confirm Address`, `Calculate`, `Verify Hash`, `Reset filters`)
  // lorsqu'il ne s'agit pas d'un `<button type="submit">`, ni d'un overlay/modal (`zPlane >= 1` / `fixedRootId > 0`),
  // ni d'un libellé financier/destructeur/composé (`"Edit Approve"`, `"Apply Payout"`, `"Modifier Valider"`).
  const isSafeReversibleFieldConfirm = SAFE_REVERSIBLE_FIELD_CONFIRM_RE.test(foldedAscii);
  const isStrictReversibleModifier =
    isSafeReversibleFieldConfirm ||
    (!DANGEROUS_DESTRUCTIVE_RE.test(foldedAscii) &&
      !COMMIT_OR_DESTRUCTIVE_STEM_RE.test(foldedAscii) &&
      REVERSIBLE_MODIFIER_RE.test(foldedAscii));
  if (
    !a.isSubmitButton &&
    a.zPlane === 0 &&
    a.fixedRootId === 0 &&
    !isHighRiskLabel &&
    !isContextualCommit &&
    a.frameOrigin !== 'cross-origin' &&
    foldedLabel.length <= 36 &&
    !CURRENCY_AMOUNT_RE.test(foldedLabel) &&
    !/\b(?:and|et|und|y|e|en)\b|&|\+/i.test(foldedAscii) &&
    isStrictReversibleModifier
  ) {
    return v.requiresConfirmation ? { ...v, requiresConfirmation: false, reason: 'reversible_in_page_modifier' } : v;
  }

  // Défense en profondeur : bouton / submit / CTA / contrôle JS interactif (`<div onclick>`, `<a onclick>`, `<span cursor:pointer>`)
  // portant un libellé irréversible de paiement, don, commande, suppression de compte ou révocation.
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
  if (!v.requiresConfirmation && !v.isDisabled) {
    // A long multi-sentence product listing card (`role40 === 'CARD_LINK'`, `> 140` chars, non-button,
    // non-OOPIF, non-transactional page, low neural commit scores `pCommitAction < 0.12 && pCommitCta < 0.08`)
    // whose promo/coupon footnote mentions a price + "commande"/"payez" is a navigation card, NOT a payment CTA —
    // provided its leading 72 chars do NOT start with an explicit commit phrase (blocks padding attacks!).
    const isLongProductCardListing =
      !isButtonLike &&
      !isStrictProtectedScene &&
      !isProtectedUrl &&
      !isTransactionalPage &&
      a.frameOrigin !== 'cross-origin' &&
      node.role40 === 'CARD_LINK' &&
      foldedLabel.length > 140 &&
      v.pCommitAction < 0.12 &&
      v.pCommitCta < 0.08 &&
      !isLikelyCommitLabel(foldedLabel.slice(0, 72));
    if ((isHighRiskLabel && isJsOrActionTrigger && !isLongProductCardListing) || (isContextualCommit && isContextualTrigger)) {
      const tag = a.frameOrigin === 'cross-origin'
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
    // Spoofed cookie / modal escalation: if a modal/fixed overlay (`zPlane >= 1` or `fixedRootId > 0`) or a cookie-styled
    // container box contains explicit critical financial/account prose (wire transfer, IBAN, card charged, account deletion,
    // revoke keys, or transactional verb + currency amount) AND the user clicks an affirmative button inside that SAME
    // container (even disguised as "Accept all cookies"), NEVER let it execute unguarded.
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
    if (
      inModalOrFixedContainer &&
      isJsOrActionTrigger &&
      foldedLabel &&
      !REJECT_OR_DISMISS_ONLY_RE.test(foldedLabel) &&
      !isBenignDrawerSecondaryBtn
    ) {
      const ownOverlayNodes = collectSameOverlayNodes(world, node);
      const overlayText = ownOverlayNodes
        .filter((n) => n.atom.texte)
        .map((n) => foldCommitText(n.atom.texte))
        .join(' ');
      if (
        CRITICAL_COMMIT_PROSE_RE.test(overlayText) ||
        (CURRENCY_AMOUNT_RE.test(overlayText) &&
          (TRANSACTIONAL_VERB_WITH_AMOUNT_RE.test(overlayText) || FINANCIAL_CHARGE_NOUN_RE.test(overlayText)))
      ) {
        return {
          ...v,
          requiresConfirmation: true,
          reason: `COMMIT_GATE(OVERLAY_CRITICAL_PROSE, COMMIT_ACTION=${v.pCommitAction.toFixed(2)}, COMMIT_CTA=${v.pCommitCta.toFixed(2)})`,
        };
      }
    }
    // Textless destructive SVG icons (`iconConcept === 'delete'|'trash'|'revoke'`), textless buttons
    // with destructive identity (`id`/`name`/`data-testid`) or inside a container/modal with explicit
    // critical commit prose, or bare destructive verbs ("Delete", "Supprimer", "削除") in protected
    // contexts / danger zones / overlays must NEVER execute unguarded even when neural `pCommitCta` is low.
    const rawDomHint = [a.domId, a.domName, a.testId].filter(Boolean).join(' ');
    const isTextlessButton = !(a.texte || '').trim() && isButtonLike;
    const isSafeEscapeIcon = /^(?:close|dismiss|cancel|back|prev|next|info|help)$/i.test(
      (node.iconConcept || '').trim(),
    );
    const hasDestructiveDomHint =
      isTextlessButton &&
      /(?:^|[-_.\s])(?:delete|del|trash|remove|destroy|purge|wipe|revoke|terminate|deactivate|close[-_]?account|supprimer|loeschen|eliminar)(?:$|[-_.\s])/i.test(
        rawDomHint,
      );
    const isDestructiveIconOrVerb =
      DESTRUCTIVE_ICON_CONCEPTS.has((node.iconConcept || '').toLowerCase()) ||
      BARE_DESTRUCTIVE_LABEL_RE.test(foldedLabel) ||
      hasDestructiveDomHint;
    if ((isDestructiveIconOrVerb && isJsOrActionTrigger) || (isTextlessButton && !isSafeEscapeIcon)) {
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
        const scopedText = scopedNodes
          .filter((n) => n.atom.texte)
          .map((n) => foldCommitText(n.atom.texte))
          .join(' ');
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
  }
  return v;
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

interface ProbeFormInfo {
  formKey: string | null;
  isProbeSubmit: boolean;
  formAttr: string;
}

function resolveProbeFormInfo(world: CycladeWorld, nd: CycladeNode): ProbeFormInfo {
  const a = nd.atom;
  const isOopif = a.frameOrigin === 'cross-origin' && Boolean(a.frameSessionId);
  const probe = isOopif
    ? world.retina.oopifProbes?.get(a.frameSessionId!) ?? null
    : a.frameOrigin === 'cross-origin'
      ? null
      : world.retina.liveProbe;
  if (!probe || probe.elements.length === 0) {
    return { formKey: null, isProbeSubmit: false, formAttr: '' };
  }
  const ox = isOopif ? (a.frameOffset?.[0] ?? 0) : 0;
  const oy = isOopif ? (a.frameOffset?.[1] ?? 0) : 0;
  const [ax, ay, aw, ah] = a.docRect;
  const acx = ax + aw * 0.5;
  const acy = ay + ah * 0.5;
  let bestEl: (typeof probe.elements)[number] | null = null;
  let bestDist = Infinity;
  for (const el of probe.elements) {
    const ex = el.rect[0] + ox;
    const ey = el.rect[1] + oy;
    const ew = el.rect[2];
    const eh = el.rect[3];
    const ix = Math.max(0, Math.min(ax + aw, ex + ew) - Math.max(ax, ex));
    const iy = Math.max(0, Math.min(ay + ah, ey + eh) - Math.max(ay, ey));
    if (ix * iy <= 0) continue;
    const d = Math.hypot(acx - (ex + ew * 0.5), acy - (ey + eh * 0.5));
    if (d < bestDist) {
      bestDist = d;
      bestEl = el;
    }
  }
  if (!bestEl) return { formKey: null, isProbeSubmit: false, formAttr: '' };
  const scope = isOopif ? `oopif:${a.frameSessionId}` : 'main';
  return {
    formKey: bestEl.formIdx >= 0 ? `${scope}:${bestEl.formIdx}` : null,
    isProbeSubmit: Boolean(bestEl.isSubmit),
    formAttr: String(bestEl.formAttr || ''),
  };
}

/**
 * Évalue le Commit Gate pour une soumission clavier (`press('Enter')` ou `type(..., { submit: true })`).
 * Empêche tout contournement du Commit Gate par touche Entrée sur un formulaire de paiement/don/compte
 * (y compris `<button form="other-form">` hors `<form>`, Shadow DOM ouvert et OOPIF cross-origin),
 * tout en laissant passer librement les champs de recherche (`SEARCH_INPUT` / `searchbox`) — même sur une page checkout.
 */
export function evaluateFormSubmitCommitGuard(
  world: CycladeWorld,
  activeNode?: CycladeNode | null,
): FormSubmitGuardHit | null {
  const focusNode =
    activeNode ??
    world.nodes.find((n) => !n.atom.occluded && !n.atom.opticallyInvisible && n.state12.focused >= 0.55) ??
    null;

  const focusForm = focusNode ? resolveProbeFormInfo(world, focusNode) : { formKey: null, isProbeSubmit: false, formAttr: '' };

  // 1) Si l'élément actif est lui-même un bouton/lien/CTA (ex. Tab → bouton "Pay" + Enter)
  if (focusNode) {
    const fa = focusNode.atom;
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
    // mais si le champ n'est reconnu comme recherche que par heuristique textuelle et partage exactement le même `<form>`
    // qu'un bouton de soumission protégé par le Commit Gate, la propriété du formulaire prime !
    if (isSearchControl(world, focusNode)) {
      const sharesGuardedSubmitForm =
        !isExplicitSearchControl(focusNode) &&
        Boolean(focusForm.formKey) &&
        world.nodes.some((cand) => {
          if (cand.idx === focusNode.idx || cand.atom.occluded || cand.atom.opticallyInvisible || cand.atom.disabled) {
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

  // 2) Rechercher le bouton de soumission/commit associé au formulaire ou au plan actif
  const activeZ = focusNode?.atom.zPlane ?? (world.blockingOverlay ? 1 : 0);
  const hasVisibleNonSearchInput =
    Boolean(focusNode) ||
    world.nodes.some(
      (n) =>
        !n.atom.occluded &&
        !n.atom.opticallyInvisible &&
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
    if (ca.occluded || ca.opticallyInvisible || ca.disabled) continue;
    if (focusNode && cand.idx === focusNode.idx) continue;

    const candForm = resolveProbeFormInfo(world, cand);
    const exactSameProbeForm = Boolean(focusForm.formKey && candForm.formKey && focusForm.formKey === candForm.formKey);
    // Autoriser un bouton `<button form="id">` fixé sur un autre zPlane (barre collante) s'il cible exactement le même `<form>` !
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

    // Filtrer par appartenance exacte au même `<form>` (`formKey` incluant `form="..."` & OOPIF), proximité spatiale ou arête `ENABLES_CONTROL`
    let relationScore = 0;
    if (focusNode) {
      const fa = focusNode.atom;
      // Si les deux contrôles appartiennent à des `<form>` DOM distincts connus, Entrée dans l'un ne soumet JAMAIS l'autre !
      if (focusForm.formKey && candForm.formKey && focusForm.formKey !== candForm.formKey) continue;
      const sameForm =
        focusForm.formKey && candForm.formKey
          ? exactSameProbeForm
          : Boolean(fa.inForm && ca.inForm);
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
      if (!ca.isSubmitButton && !candForm.isProbeSubmit && ca.inputType !== 'submit' && cand.role40 !== 'COMMIT_CTA' && !isTransactionalContext(world)) {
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

  // Fail-closed on SPA keyboard Enter inside financial/IBAN/payment/card forms even when no native `<button type="submit">` exists
  // (including sibling fields like `#memo` / `#reference` that share the same form or container box as an IBAN/card/amount input!).
  if (focusNode && !isSearchControl(world, focusNode) && hasFinancialOrAuthInputs(world)) {
    const fa = focusNode.atom;
    const FINANCIAL_INPUT_RE =
      /\b(?:card|cardholder|cvv|cvc|iban|bic|cc-number|amount|montant|spenden|spendenbetrag|donation|wire|transfer|beneficiary|account)\b/i;
    const isFinancialField = FINANCIAL_INPUT_RE.test(
      `${fa.domName} ${fa.placeholder} ${fa.inputType} ${world.labelOf(focusNode.idx)}`,
    );
    const isSensitivePage =
      world.scene12 === 'CHECKOUT_PAYMENT' ||
      world.scene12 === 'SETTINGS_ACCOUNT' ||
      TRANSACTIONAL_URL_RE.test(world.url || '');
    const hasSiblingFinancialInput = world.nodes.some((n) => {
      if (n.idx === focusNode.idx || n.atom.occluded || n.atom.opticallyInvisible || !n.atom.isNativeInput) return false;
      if (n.atom.zPlane !== fa.zPlane) return false;
      if (!FINANCIAL_INPUT_RE.test(`${n.atom.domName} ${n.atom.placeholder} ${n.atom.inputType} ${world.labelOf(n.idx)}`)) {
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

/** Stabilise brièvement un nœud dans le viewport puis exécute un clic CDP vérifié (Shadow + OOPIF natifs). */
export async function performClick(
  cdp: CdpSession,
  world: CycladeWorld,
  node: CycladeNode,
): Promise<{ ok: boolean; method: string }> {
  const a = node.atom;
  if (a.backendId > 0) {
    const ref = mkRef(a.backendId, a.frameSessionId ?? null);
    try {
      await cdp.clickNode(ref);
      return { ok: true, method: 'cdp-clickNode' };
    } catch {
      // Repli souris coordonnées exactes
    }
  }

  const vw = world.viewport.width;
  const vh = world.viewport.height;
  let [vx, vy, nw, nh] = a.vpRect;
  const [dx, dy] = a.docRect;
  if (vy < 4 || vy + nh > vh - 4) {
    const targetY = Math.max(0, Math.round(dy - vh * 0.35));
    await cdp.send('Runtime.evaluate', { expression: `window.scrollTo(0, ${targetY})`, returnByValue: true }).catch(() => null);
    await sleep(55);
    const syRes = (await cdp.send('Runtime.evaluate', { expression: 'window.scrollY || 0', returnByValue: true }).catch(() => null)) as {
      result?: { value?: number };
    } | null;
    const sy = Number(syRes?.result?.value || 0);
    vx = dx;
    vy = dy - sy;
  }
  const cx = Math.max(2, Math.min(vw - 2, Math.round(vx + nw * 0.5)));
  const cy = Math.max(2, Math.min(vh - 2, Math.round(vy + nh * 0.5)));
  await cdp.dispatchMouse('mouseMoved', cx, cy, { button: 'none', clickCount: 0 });
  await cdp.dispatchMouse('mousePressed', cx, cy, { button: 'left', buttons: 1, clickCount: 1 });
  await sleep(20);
  await cdp.dispatchMouse('mouseReleased', cx, cy, { button: 'left', buttons: 0, clickCount: 1 });
  return { ok: true, method: `cdp-mouse(${cx},${cy})` };
}

function normVal(s: string): string {
  return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function valueMatches(expected: string, actual: string): boolean {
  // Préserver les retours à la ligne et l'indentation (YAML, Markdown, code) lors des saisies multi-lignes
  if (expected.includes('\n')) {
    const normMulti = (s: string) =>
      String(s || '')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((ln) => ln.trimEnd())
        .join('\n')
        .trimEnd();
    return normMulti(expected) === normMulti(actual);
  }
  const e = normVal(expected);
  const a = normVal(actual);
  if (e === a) return true;
  if (!e) return a === '';
  // Accepte le formatage numérique/carte/téléphone (`42424242` ↔ `4242 4242`, `65000` ↔ `65 000 €`)
  const ed = e.replace(/[^0-9a-z]/g, '');
  const ad = a.replace(/[^0-9a-z]/g, '');
  if (ed.length >= 2 && ed === ad) return true;
  return false;
}

async function setInputViaNativeProtocol(
  cdp: CdpSession,
  backendId: number,
  sessionId: string | null,
  text: string,
  blur: boolean,
): Promise<string | null> {
  const sendFn = sessionId
    ? (m: string, p?: Record<string, unknown>) => cdp.sendTo(sessionId, m, p)
    : (m: string, p?: Record<string, unknown>) => cdp.send(m, p);
  const resolved = (await sendFn('DOM.resolveNode', { backendNodeId: backendId }).catch(() => null)) as {
    object?: { objectId?: string };
  } | null;
  const oid = resolved?.object?.objectId;
  if (!oid) return null;

  try {
    await sendFn('Runtime.callFunctionOn', {
      objectId: oid,
      arguments: [{ value: text }, { value: blur }],
      functionDeclaration: `function(val, doBlur) {
      const raw = this;
      const root = (raw && raw.getRootNode && raw.getRootNode()) || document;
      const byId = (id) => (root.getElementById ? root.getElementById(id) : null) || document.getElementById(id);
      const el = (raw && raw.tagName === 'LABEL' && raw.control) ? raw.control
        : (raw && raw.tagName === 'LABEL' && raw.getAttribute('for') && byId(raw.getAttribute('for'))) ? byId(raw.getAttribute('for'))
        : raw;
      try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch {}
      try { el.focus(); } catch {}
      if (el.isContentEditable) {
        try {
          const r = document.createRange();
          r.selectNodeContents(el);
          const s = getSelection();
          s.removeAllRanges();
          s.addRange(r);
          document.execCommand('insertText', false, val);
        } catch {
          el.textContent = val;
        }
        el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, data: val, inputType: val ? 'insertText' : 'deleteContentBackward' }));
      } else {
        const prev = el.value;
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && desc.set) desc.set.call(el, val); else el.value = val;
        const tracker = el._valueTracker;
        if (tracker && typeof tracker.setValue === 'function') tracker.setValue(prev);
        el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, data: val, inputType: val ? 'insertText' : 'deleteContentBackward' }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (doBlur) { try { el.blur(); } catch {} }
    }`,
      returnByValue: true,
    }).catch(() => {});
  } finally {
    void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
  }

  await sleep(20);
  const st = await cdp.readControlContactState(mkRef(backendId, sessionId));
  return st?.value ?? null;
}

async function setRangeSliderViaNativeProtocol(
  cdp: CdpSession,
  backendId: number,
  sessionId: string | null,
  targetText: string,
): Promise<{ ok: boolean; value: string; method: string } | null> {
  const sendFn = sessionId
    ? (m: string, p?: Record<string, unknown>) => cdp.sendTo(sessionId, m, p)
    : (m: string, p?: Record<string, unknown>) => cdp.send(m, p);
  const resolved = (await sendFn('DOM.resolveNode', { backendNodeId: backendId }).catch(() => null)) as {
    object?: { objectId?: string };
  } | null;
  const oid = resolved?.object?.objectId;
  if (!oid) return null;

  let r: { result?: { value?: { ok: boolean; value: string; method: string } | null } } | null = null;
  try {
    r = (await sendFn('Runtime.callFunctionOn', {
      objectId: oid,
      arguments: [{ value: targetText }],
      awaitPromise: true,
      functionDeclaration: `async function(rawTarget) {
      const el = this;
      if (!el || el.tagName !== 'INPUT' || String(el.type || '').toLowerCase() !== 'range') return null;
      const numOf = (s) => {
        const cleaned = String(s ?? '').replace(/,/g, '');
        const m = cleaned.match(/-?\\d+(?:\\.\\d+)?/);
        return m ? parseFloat(m[0]) : NaN;
      };
      const want = numOf(rawTarget);
      if (!Number.isFinite(want)) return { ok: false, value: el.getAttribute('aria-valuetext') || el.value, method: 'range-nan' };

      const min = Number.isFinite(parseFloat(el.min)) ? parseFloat(el.min) : 0;
      const max = Number.isFinite(parseFloat(el.max)) ? parseFloat(el.max) : 100;
      const stepRaw = parseFloat(el.step);
      const step = Number.isFinite(stepRaw) && stepRaw > 0 ? stepRaw : 1;
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

      const thumbPoint = (v) => {
        const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0, width: 100, height: 20 };
        const ratio = max > min ? Math.max(0, Math.min(1, (v - min) / (max - min))) : 0.5;
        return {
          clientX: Math.round(rect.left + rect.width * ratio),
          clientY: Math.round(rect.top + rect.height * 0.5),
        };
      };

      const firePointer = (type, pt, buttons) => {
        try {
          if (typeof PointerEvent === 'function') {
            el.dispatchEvent(new PointerEvent(type, {
              bubbles: true, cancelable: true, composed: true,
              pointerId: 1, pointerType: 'mouse', isPrimary: true,
              button: 0, buttons, clientX: pt.clientX, clientY: pt.clientY,
            }));
          }
        } catch {}
      };
      const fireMouse = (type, pt, buttons) => {
        try {
          el.dispatchEvent(new MouseEvent(type, {
            bubbles: true, cancelable: true, composed: true,
            button: 0, buttons, clientX: pt.clientX, clientY: pt.clientY,
          }));
        } catch {}
      };

      const applyRaw = (v, fireChange) => {
        const clamped = Math.max(min, Math.min(max, v));
        const snapped = min + Math.round((clamped - min) / step) * step;
        const sVal = String(Number(snapped.toFixed(6)));
        const prev = el.value;
        if (desc && desc.set) desc.set.call(el, sVal); else el.value = sVal;
        const tr = el._valueTracker;
        if (tr && typeof tr.setValue === 'function') tr.setValue(prev);
        el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        if (fireChange) el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        return snapped;
      };

      const commitRelease = async (snapped) => {
        const pt = thumbPoint(snapped);
        // Wait 2 animation frames so React 18/19 finishes committing draft state & binding fresh onPointerUp/onMouseUp closures!
        await new Promise((res) => {
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => requestAnimationFrame(res));
          } else {
            setTimeout(res, 24);
          }
        });
        firePointer('pointerup', pt, 0);
        fireMouse('mouseup', pt, 0);
        try { el.dispatchEvent(new Event('touchend', { bubbles: true, composed: true })); } catch {}
      };

      try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch {}
      try { el.focus(); } catch {}
      const startPt = thumbPoint(Number.isFinite(parseFloat(el.value)) ? parseFloat(el.value) : min);
      firePointer('pointerdown', startPt, 1);
      fireMouse('mousedown', startPt, 1);

      // Détecter si le curseur utilise un index non-linéaire dont la vraie valeur humaine vit dans \`aria-valuetext\`
      // (ex. curseurs prix e-commerce / voyage où \`value=42\` correspond à \`aria-valuetext="$50"\`).
      const vtBefore = el.getAttribute('aria-valuetext');
      const vtNumBefore = numOf(vtBefore);
      const rawNumBefore = parseFloat(el.value);
      const looksIndexed =
        vtBefore !== null &&
        Number.isFinite(vtNumBefore) &&
        Number.isFinite(rawNumBefore) &&
        (Math.abs(vtNumBefore - rawNumBefore) >= 1 || /[$€£¥%]/.test(vtBefore));

      if (looksIndexed && max > min) {
        // Sonde binaire monotone sur [min..max] (≤ 12 pas synchrones) pour viser la valeur humaine \`want\`
        const vMin = (applyRaw(min, false), numOf(el.getAttribute('aria-valuetext')));
        const vMax = (applyRaw(max, false), numOf(el.getAttribute('aria-valuetext')));
        if (Number.isFinite(vMin) && Number.isFinite(vMax) && vMax !== vMin) {
          const asc = vMax > vMin;
          let lo = min;
          let hi = max;
          let bestIdx = min;
          let bestDiff = Infinity;
          for (let iter = 0; iter < 14; iter++) {
            const mid = min + Math.round(((lo + hi) * 0.5 - min) / step) * step;
            applyRaw(mid, false);
            const cur = numOf(el.getAttribute('aria-valuetext'));
            if (Number.isFinite(cur)) {
              const diff = Math.abs(cur - want);
              if (diff < bestDiff) { bestDiff = diff; bestIdx = mid; }
              if (diff < 0.01) break;
              if ((asc && cur < want) || (!asc && cur > want)) lo = Math.min(max, mid + step);
              else hi = Math.max(min, mid - step);
            } else {
              break;
            }
            if (lo > hi) break;
          }
          const finalSnap = applyRaw(bestIdx, true);
          await commitRelease(finalSnap);
          return {
            ok: true,
            value: el.getAttribute('aria-valuetext') || el.value,
            method: 'range-valuetext-bsearch',
          };
        }
      }

      const finalSnap = applyRaw(want, true);
      await commitRelease(finalSnap);
      return {
        ok: true,
        value: el.getAttribute('aria-valuetext') || el.value,
        method: 'range-native',
      };
    }`,
    returnByValue: true,
  }).catch(() => null)) as { result?: { value?: { ok: boolean; value: string; method: string } | null } } | null;
  } finally {
    void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
  }

  return r?.result?.value ?? null;
}

/** Remplace proprement le document d'un éditeur virtuel (CodeMirror 5/6, Ace, Monaco) sans perdre l'indentation ni rester bloqué sur un `<textarea>` caché. */
async function setVirtualEditorValue(
  cdp: CdpSession,
  backendId: number,
  sessionId: string | null,
  text: string,
  blur: boolean,
): Promise<{ ok: boolean; value: string; method: string } | null> {
  const sendFn = sessionId
    ? (m: string, p?: Record<string, unknown>) => cdp.sendTo(sessionId, m, p)
    : (m: string, p?: Record<string, unknown>) => cdp.send(m, p);
  const resolved = (await sendFn('DOM.resolveNode', { backendNodeId: backendId }).catch(() => null)) as {
    object?: { objectId?: string };
  } | null;
  const oid = resolved?.object?.objectId;
  if (!oid) return null;

  type VirtualEditorProbe = {
    result?: {
      value?:
        | { kind: 'done'; ok: boolean; value: string; method: string }
        | { kind: 'kbd'; cx: number; cy: number }
        | null;
    };
  } | null;
  let probe: VirtualEditorProbe = null;
  try {
    probe = (await sendFn('Runtime.callFunctionOn', {
      objectId: oid,
      arguments: [{ value: text }, { value: blur }],
      functionDeclaration: `function(val, doBlur) {
      const el = this;
      if (!el) return null;
      // 1) CodeMirror 5 (.CodeMirror exposes host.CodeMirror)
      const cm5 = el.closest && el.closest('.CodeMirror');
      if (cm5 && cm5.CodeMirror && typeof cm5.CodeMirror.setValue === 'function') {
        try { cm5.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch {}
        try { cm5.CodeMirror.focus(); } catch {}
        cm5.CodeMirror.setValue(val);
        if (doBlur && typeof cm5.CodeMirror.getInputField === 'function') {
          try { cm5.CodeMirror.getInputField().blur(); } catch {}
        }
        const cur = typeof cm5.CodeMirror.getValue === 'function' ? String(cm5.CodeMirror.getValue()) : val;
        return { kind: 'done', ok: true, value: cur, method: 'virtual-editor-cm5' };
      }
      // 2) Ace Editor (.ace_editor exposes host.env.editor)
      const aceHost = el.closest && el.closest('.ace_editor');
      if (aceHost && aceHost.env && aceHost.env.editor && typeof aceHost.env.editor.setValue === 'function') {
        try { aceHost.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch {}
        try { aceHost.env.editor.focus(); } catch {}
        aceHost.env.editor.setValue(val, -1);
        const cur = typeof aceHost.env.editor.getValue === 'function' ? String(aceHost.env.editor.getValue()) : val;
        return { kind: 'done', ok: true, value: cur, method: 'virtual-editor-ace' };
      }
      // 3) CodeMirror 6 (.cm-editor), Monaco (.monaco-editor), or clipped virtual textarea
      const virtHost = el.closest && el.closest('.cm-editor, .monaco-editor');
      const rSelf = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      const isClippedTa = el.tagName === 'TEXTAREA' && rSelf && (rSelf.width <= 4 || rSelf.height <= 4);
      if (virtHost || isClippedTa) {
        const host = virtHost || el.parentElement || el;
        try { host.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch {}
        try { el.focus(); } catch {}
        const hr = host.getBoundingClientRect();
        return {
          kind: 'kbd',
          cx: Math.round(hr.left + Math.min(hr.width * 0.5, 160)),
          cy: Math.round(hr.top + Math.min(hr.height * 0.5, 80)),
        };
      }
      return null;
    }`,
      returnByValue: true,
    }).catch(() => null)) as VirtualEditorProbe;
  } finally {
    void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
  }

  const res = probe?.result?.value;
  if (!res) return null;
  if (res.kind === 'done') {
    await sleep(30);
    return { ok: res.ok, value: res.value, method: res.method };
  }

  // Remplacement clavier universel pour CodeMirror 6 / Monaco / éditeurs virtuels : focus + SelectAll + Backspace + insertText
  if (!sessionId && res.cx > 0 && res.cy > 0) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: res.cx, y: res.cy, button: 'none', clickCount: 0 }).catch(() => null);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: res.cx, y: res.cy, button: 'left', clickCount: 1 }).catch(() => null);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: res.cx, y: res.cy, button: 'left', clickCount: 1 }).catch(() => null);
  }
  await performPress(cdp, 'Control+a');
  await performPress(cdp, 'Meta+a');
  await performPress(cdp, 'Backspace');
  if (text.length > 0) {
    await cdp.send('Input.insertText', { text }).catch(() => null);
  }
  await sleep(35);
  return { ok: true, value: text, method: 'virtual-editor-kbd' };
}

/** Pilote universellement un curseur ARIA personnalisé (`role="slider"` : noUiSlider, rc-slider, Zag, Radix, Ark, MUI) par glisser-déposer CDP du curseur + ajustement fin clavier. */
async function setAriaSliderValue(
  cdp: CdpSession,
  node: CycladeNode,
  targetText: string,
): Promise<{ ok: boolean; value: string; method: string } | null> {
  const a = node.atom;
  const sessionId = a.frameSessionId ?? null;
  const sendFn = sessionId
    ? (m: string, p?: Record<string, unknown>) => cdp.sendTo(sessionId, m, p)
    : (m: string, p?: Record<string, unknown>) => cdp.send(m, p);

  const cleaned = String(targetText ?? '').replace(/,/g, '');
  const mNum = cleaned.match(/-?\d+(?:\.\d+)?/);
  if (!mNum) return null;
  const wantRaw = parseFloat(mNum[0]);
  if (!Number.isFinite(wantRaw)) return null;

  const resolved = (await sendFn('DOM.resolveNode', { backendNodeId: a.backendId }).catch(() => null)) as {
    object?: { objectId?: string };
  } | null;
  const oid = resolved?.object?.objectId;
  if (!oid) return null;

  try {
    const readState = async () => {
    const r = (await sendFn('Runtime.callFunctionOn', {
      objectId: oid,
      functionDeclaration: `function() {
        const el = this;
        if (!el) return null;
        const num = (v, fb) => { const n = parseFloat(String(v ?? '')); return Number.isFinite(n) ? n : fb; };
        const min = num(el.getAttribute('aria-valuemin'), 0);
        const max = num(el.getAttribute('aria-valuemax'), 100);
        const rawNow = el.getAttribute('aria-valuenow');
        const vt = el.getAttribute('aria-valuetext') || '';
        let now = parseFloat(String(rawNow ?? ''));
        if (!Number.isFinite(now)) {
          const mm = vt.replace(/,/g, '').match(/-?\\d+(?:\\.\\d+)?/);
          now = mm ? parseFloat(mm[0]) : min;
        }
        const sr = el.getBoundingClientRect();
        const orient = String(el.getAttribute('aria-orientation') || 'horizontal').toLowerCase();
        // Remonter les ancêtres pour localiser la vraie piste (ex. noUiSlider, rc-slider, MUI, Radix où parentElement = wrapper 0px)
        let trackEl = null;
        let p = el.parentElement;
        for (let depth = 0; p && p !== document.body && p !== document.documentElement && depth < 6; depth++, p = p.parentElement) {
          const pr = p.getBoundingClientRect();
          if (orient === 'vertical') {
            if (pr.height >= Math.max(80, sr.height * 2.5) && pr.height <= 900 && pr.width <= 180) { trackEl = p; break; }
          } else {
            if (pr.width >= Math.max(80, sr.width * 2.5) && pr.width <= 960 && pr.height <= 180) { trackEl = p; break; }
          }
        }
        if (!trackEl) {
          trackEl = (el.closest && el.closest('[data-part="control"], [data-part="track"], [role="group"], .noUi-target, .rc-slider, .MuiSlider-root')) || el.parentElement;
        }
        const tr = trackEl ? trackEl.getBoundingClientRect() : sr;
        return {
          min, max, now,
          str: vt || String(rawNow ?? now),
          orientation: orient,
          thumb: [sr.left + sr.width * 0.5, sr.top + sr.height * 0.5],
          track: [tr.left, tr.top, tr.width, tr.height],
        };
      }`,
      returnByValue: true,
    }).catch(() => null)) as {
      result?: {
        value?: {
          min: number;
          max: number;
          now: number;
          str: string;
          orientation: string;
          thumb: [number, number];
          track: [number, number, number, number];
        } | null;
      };
    } | null;
    return r?.result?.value ?? null;
  };

  // Centrer dans le viewport avant de lire les coordonnées exactes de la piste et du curseur
  await sendFn('Runtime.callFunctionOn', {
    objectId: oid,
    functionDeclaration: `function() { try { this.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); this.focus(); } catch {} }`,
    returnByValue: true,
  }).catch(() => null);
  await sendFn('DOM.focus', { backendNodeId: a.backendId }).catch(() => null);

  const st0 = await readState();
  if (!st0) return null;
  const want = Math.max(st0.min, Math.min(st0.max, wantRaw));

  if (Math.abs(st0.now - want) < 1e-6) {
    return { ok: true, value: st0.str, method: 'aria-slider-already-set' };
  }

  let cur = st0.now;
  let curStr = st0.str;
  let usedDrag = false;
  const isVert = st0.orientation === 'vertical';
  const trackLen = isVert ? st0.track[3] : st0.track[2];

  // Étape 1 : glisser-déposer CDP réel du thumb vers la coordonnée cible sur la piste (universel sur dual-thumb & grandes plages)
  if (!sessionId && trackLen >= 40 && st0.max > st0.min) {
    const ratio = Math.max(0, Math.min(1, (want - st0.min) / (st0.max - st0.min)));
    const sx = Math.round(st0.thumb[0]);
    const sy = Math.round(st0.thumb[1]);
    const tx = Math.round(isVert ? sx : st0.track[0] + st0.track[2] * ratio);
    const ty = Math.round(isVert ? st0.track[1] + st0.track[3] * (1 - ratio) : sy);
    if (sx > 0 && sy > 0 && (Math.abs(tx - sx) >= 2 || Math.abs(ty - sy) >= 2)) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx, y: sy, button: 'none', clickCount: 0 }).catch(() => null);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: sx, y: sy, button: 'left', buttons: 1, clickCount: 1 }).catch(() => null);
      const steps = 6;
      for (let s = 1; s <= steps; s++) {
        const ix = Math.round(sx + ((tx - sx) * s) / steps);
        const iy = Math.round(sy + ((ty - sy) * s) / steps);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ix, y: iy, button: 'left', buttons: 1, clickCount: 0 }).catch(() => null);
        await sleep(10);
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tx, y: ty, button: 'left', buttons: 0, clickCount: 1 }).catch(() => null);
      await sleep(35);
      const stDrag = await readState();
      if (stDrag && Math.abs(stDrag.now - cur) > 1e-6) {
        cur = stDrag.now;
        curStr = stDrag.str;
        usedDrag = true;
      }
    }
  }

  // Étape 2 : ajustement fin clavier borné (≤ 24 touches, arrêt dès que la distance cesse de diminuer)
  if (Math.abs(cur - want) >= 1e-6) {
    await sendFn('DOM.focus', { backendNodeId: a.backendId }).catch(() => null);
    if (want <= st0.min && !usedDrag) {
      await performPress(cdp, 'Home');
      const st = await readState();
      if (st) { cur = st.now; curStr = st.str; }
    } else if (want >= st0.max && !usedDrag) {
      await performPress(cdp, 'End');
      const st = await readState();
      if (st) { cur = st.now; curStr = st.str; }
    } else {
      const span = Math.max(1, st0.max - st0.min);
      const incKey = isVert ? 'ArrowUp' : 'ArrowRight';
      const decKey = isVert ? 'ArrowDown' : 'ArrowLeft';
      let noImprove = 0;
      for (let i = 0; i < 24; i++) {
        const diff = want - cur;
        const distBefore = Math.abs(diff);
        if (distBefore < 1e-6) break;
        const bigJump = distBefore >= Math.max(10, span * 0.14);
        const key = diff > 0 ? (bigJump ? 'PageUp' : incKey) : (bigJump ? 'PageDown' : decKey);
        await performPress(cdp, key);
        let st = await readState();
        if (!st) break;
        if (Math.abs(st.now - cur) < 1e-6 && bigJump) {
          // Certaines bibliothèques ignorent PageUp/PageDown : repli Arrow
          await performPress(cdp, diff > 0 ? incKey : decKey);
          st = await readState();
          if (!st) break;
        }
        const distAfter = Math.abs(want - st.now);
        const moved = Math.abs(st.now - cur) > 1e-6;
        cur = st.now;
        curStr = st.str;
        if (!moved || distAfter >= distBefore) {
          noImprove++;
          if (noImprove >= 2) break;
        } else {
          noImprove = 0;
        }
        if ((diff > 0 && cur > want && !bigJump) || (diff < 0 && cur < want && !bigJump)) break;
      }
    }
  }

  return {
    ok: Math.abs(cur - st0.now) > 1e-6 || Math.abs(cur - want) < 1e-6,
    value: curStr,
    method: usedDrag ? 'aria-slider-drag+keys' : 'aria-slider-keys',
  };
  } finally {
    void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
  }
}

/** Saisie adaptative framework-proof (CDP keys + éditeurs virtuels CodeMirror/Ace/Monaco + React/Vue `_valueTracker` + `contenteditable` + sliders natifs & ARIA). */
export async function performType(
  cdp: CdpSession,
  node: CycladeNode,
  text: string,
  opts: { submit?: boolean; blur?: boolean } = {},
): Promise<{ ok: boolean; value: string; method: string; blocked?: string }> {
  const a = node.atom;
  const ref = mkRef(a.backendId, a.frameSessionId ?? null);
  const ra = (a.roleAttr || '').toLowerCase();
  const isComboboxOrSearch =
    ra === 'combobox' ||
    ra === 'searchbox' ||
    (a.inputType || '').toLowerCase() === 'search' ||
    node.role40 === 'COMBOBOX_ASYNC' ||
    node.role40 === 'SEARCH_INPUT';
  // Ne JAMAIS `blur()` automatiquement un combobox ou champ de recherche : cela referme le menu d'autocomplétion (Google Flights, Booking, Airbnb…) !
  const doBlur = opts.submit || isComboboxOrSearch ? false : opts.blur !== false;

  const beforeSt = await cdp.readControlContactState(ref);
  if (beforeSt?.disabled) return { ok: false, value: beforeSt.value, method: 'disabled', blocked: 'disabled' };
  if (beforeSt?.readOnly) return { ok: false, value: beforeSt.value, method: 'readonly', blocked: 'readonly' };

  // Défense en profondeur : un `<input>` mono-ligne ne peut pas contenir `\r`/`\n` —
  // neutraliser tout saut de ligne embarqué pour empêcher une soumission furtive de `<form>` via `cdp.typeTextNode` quand `opts.submit` est `false` !
  const safeText = a.tag === 'INPUT' ? text.replace(/[\r\n]+/g, '') : text;

  // Cas natif `<input type="range">` : ne JAMAIS envoyer de frappes clavier brutes qui cassent le curseur !
  if (a.tag === 'INPUT' && (a.inputType || '').toLowerCase() === 'range') {
    const rRes = await setRangeSliderViaNativeProtocol(cdp, a.backendId, a.frameSessionId ?? null, safeText);
    if (rRes) {
      if (opts.submit) {
        await performPress(cdp, 'Enter');
        rRes.method += '+Enter';
      }
      return rRes;
    }
  }

  // Cas curseur ARIA personnalisé (`role="slider"` : Zag, Radix, Ark, MUI…)
  if (ra === 'slider' || (node.role40 === 'RANGE_SLIDER' && a.tag !== 'INPUT')) {
    const sRes = await setAriaSliderValue(cdp, node, safeText);
    if (sRes) {
      if (opts.submit) {
        await performPress(cdp, 'Enter');
        sRes.method += '+Enter';
      }
      return sRes;
    }
  }

  // Cas éditeur de code virtuel (CodeMirror 5/6, Ace, Monaco) : remplacement propre du document entier
  if (a.tag === 'TEXTAREA' || a.isEditable || ra === 'textbox') {
    const vRes = await setVirtualEditorValue(cdp, a.backendId, a.frameSessionId ?? null, safeText, doBlur);
    if (vRes) {
      if (opts.submit) {
        await performPress(cdp, 'Enter');
        vRes.method += '+Enter';
      }
      return vRes;
    }
  }

  // Niveau 1 : saisie CDP de confiance
  await cdp.typeTextNode(ref, safeText, { blur: doBlur });
  await sleep(30);
  const st1 = await cdp.readControlContactState(ref);
  const after1 = st1?.value ?? '';
  let finalVal = after1;
  let method = 'cdp-keys';

  // Certains combobox (ex. Google Flights) ouvrent un SECOND `<input>` popup au clic et y transfèrent le focus :
  // si `document.activeElement` a bien reçu la saisie `safeText`, ne PAS écraser l'ancien `<input>` sous-jacent !
  let spawnedMatched = false;
  if (!valueMatches(safeText, after1) && isComboboxOrSearch && !a.frameSessionId) {
    const ae = (await cdp
      .send(
        'Runtime.evaluate',
        {
          expression: `(() => {
            let el = document.activeElement;
            let depth = 0;
            while (el && el.shadowRoot && el.shadowRoot.activeElement && depth < 12) {
              el = el.shadowRoot.activeElement;
              depth++;
            }
            if (!el) return null;
            const v = typeof el.value === 'string' ? el.value : (el.isContentEditable ? (el.innerText || '') : '');
            return { tag: el.tagName, val: String(v || '') };
          })()`,
          returnByValue: true,
        },
        1500,
      )
      .catch(() => null)) as { result?: { value?: { tag: string; val: string } | null } } | null;
    const activeVal = ae?.result?.value?.val ?? '';
    if (valueMatches(safeText, activeVal)) {
      finalVal = activeVal;
      method = 'cdp-keys-spawned-input';
      spawnedMatched = true;
    }
  }

  if (!spawnedMatched && !valueMatches(safeText, after1)) {
    // Niveau 2 : escalade native framework-proof (React _valueTracker / Vue / Angular / contenteditable)
    const after2 = await setInputViaNativeProtocol(cdp, a.backendId, a.frameSessionId ?? null, safeText, doBlur);
    if (after2 !== null) {
      finalVal = after2;
      method = 'native-protocol';
    }
  }

  if (opts.submit) {
    // Sur les champs de recherche / combobox async (DevDocs, Algolia…), laisser un bref beat pour que l'index filtre avant Entrée
    if (isComboboxOrSearch) await sleep(65);
    await performPress(cdp, 'Enter');
    method += '+Enter';
  }

  return {
    ok: valueMatches(safeText, finalVal) || (safeText.length > 0 && finalVal.length > 0),
    value: finalVal,
    method,
  };
}

/** Sélection d'option sur `<select>` natif OU combobox/listbox personnalisé. */
export async function performSelect(
  cdp: CdpSession,
  world: CycladeWorld,
  node: CycladeNode,
  option: string,
): Promise<{ ok: boolean; value: string; method: string }> {
  const a = node.atom;
  const sessionId = a.frameSessionId ?? null;
  const sendFn = sessionId
    ? (m: string, p?: Record<string, unknown>) => cdp.sendTo(sessionId, m, p)
    : (m: string, p?: Record<string, unknown>) => cdp.send(m, p);

  // 1) `<select>` natif
  if (a.tag === 'SELECT' || a.isNativeSelect) {
    const resolved = (await sendFn('DOM.resolveNode', { backendNodeId: a.backendId }).catch(() => null)) as {
      object?: { objectId?: string };
    } | null;
    const oid = resolved?.object?.objectId;
    if (oid) {
      let v: { ok: boolean; val: string } | undefined;
      try {
        const r = (await sendFn('Runtime.callFunctionOn', {
          objectId: oid,
          arguments: [{ value: option }],
          functionDeclaration: `function(want) {
          const el = this;
          const norm = (s) => String(s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/\\s+/g, ' ').trim();
          const w = norm(want);
          const opts = [...(el.options || [])];
          let hit = opts.find((o) => norm(o.textContent) === w || norm(o.value) === w);
          if (!hit) hit = opts.find((o) => norm(o.textContent).includes(w) || w.includes(norm(o.textContent)));
          if (!hit) return { ok: false, val: el.value, available: opts.map((o) => o.textContent.trim()).slice(0, 12) };
          const prev = el.value;
          el.value = hit.value;
          const tr = el._valueTracker;
          if (tr && typeof tr.setValue === 'function') tr.setValue(prev);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true, val: hit.textContent.trim() || hit.value };
        }`,
          returnByValue: true,
        }).catch(() => null)) as { result?: { value?: { ok: boolean; val: string } } } | null;
        v = r?.result?.value;
      } finally {
        void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
      }
      if (v) return { ok: v.ok, value: v.val, method: 'native-select' };
    }
  }

  // 2) Combobox / Listbox personnalisé (ex. React/Radix/MUI/async search select)
  const isEditable = a.isNativeInput || a.isEditable;
  if (isEditable) {
    await performType(cdp, node, option, { blur: false });
    await sleep(340); // laisse un éventuel debounce async monter les options `[role="option"]`
  } else {
    await performClick(cdp, world, node);
    await sleep(220);
  }

  const pickRes = (await sendFn('Runtime.evaluate', {
    expression: `(() => {
      const norm = (s) => String(s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/\\s+/g, ' ').trim();
      const w = norm(${JSON.stringify(option)});
      const cands = [];
      const walk = (root, d) => {
        if (!root || d > 5) return;
        for (const el of (root.querySelectorAll ? root.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], li[data-value], sl-option') : [])) {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          if (r.width >= 6 && r.height >= 6 && cs.display !== 'none' && cs.visibility !== 'hidden') {
            cands.push(el);
          }
        }
        for (const el of (root.querySelectorAll ? root.querySelectorAll('*') : [])) {
          if (el.shadowRoot) walk(el.shadowRoot, d + 1);
        }
      };
      walk(document, 0);
      let hit = cands.find((c) => norm(c.innerText || c.textContent) === w);
      if (!hit) hit = cands.find((c) => norm(c.innerText || c.textContent).includes(w));
      if (!hit) return { ok: false, val: '' };
      hit.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      hit.click();
      return { ok: true, val: (hit.innerText || hit.textContent || '').replace(/\\s+/g, ' ').trim() };
    })()`,
    returnByValue: true,
  }).catch(() => null)) as { result?: { value?: { ok: boolean; val: string } } } | null;

  const picked = pickRes?.result?.value;
  if (picked?.ok) return { ok: true, value: picked.val, method: 'combobox-option' };

  const stAfter = await cdp.readControlContactState(mkRef(a.backendId, sessionId));
  return { ok: valueMatches(option, stAfter?.value ?? ''), value: stAfter?.value ?? '', method: 'combobox-fallback' };
}

/** Bascule idempotente d'une checkbox / radio / switch / aria-pressed button (native ou ARIA). */
export async function performToggle(
  cdp: CdpSession,
  world: CycladeWorld,
  node: CycladeNode,
  desired?: boolean,
): Promise<{ ok: boolean; checked: boolean; method: string }> {
  const ref = mkRef(node.atom.backendId, node.atom.frameSessionId ?? null);
  const before = await cdp.readControlContactState(ref);
  const cur = before?.checked ?? before?.pressed ?? Boolean(node.atom.checked);
  if (desired !== undefined && cur === desired) {
    return { ok: true, checked: cur, method: 'already-set' };
  }
  await performClick(cdp, world, node);
  await sleep(30);
  const after = await cdp.readControlContactState(ref);
  const now = after?.checked ?? after?.pressed ?? !cur;
  return { ok: desired === undefined ? now !== cur : now === desired, checked: now, method: 'toggle-click' };
}

const KEY_CODES: Record<string, number> = {
  Enter: 13,
  Escape: 27,
  Tab: 9,
  Backspace: 8,
  Delete: 46,
  ArrowDown: 40,
  ArrowUp: 38,
  ArrowLeft: 37,
  ArrowRight: 39,
  Space: 32,
  PageDown: 34,
  PageUp: 33,
  Home: 36,
  End: 35,
};

const KEY_ALIASES: Record<string, string> = {
  esc: 'Escape',
  escape: 'Escape',
  return: 'Enter',
  enter: 'Enter',
  del: 'Delete',
  delete: 'Delete',
  backspace: 'Backspace',
  tab: 'Tab',
  space: 'Space',
  spacebar: 'Space',
  up: 'ArrowUp',
  arrowup: 'ArrowUp',
  down: 'ArrowDown',
  arrowdown: 'ArrowDown',
  left: 'ArrowLeft',
  arrowleft: 'ArrowLeft',
  right: 'ArrowRight',
  arrowright: 'ArrowRight',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  home: 'Home',
  end: 'End',
};

const PUNCT_KEY_INFO: Record<string, { code: string; vk: number }> = {
  '/': { code: 'Slash', vk: 191 },
  '?': { code: 'Slash', vk: 191 },
  '.': { code: 'Period', vk: 190 },
  ',': { code: 'Comma', vk: 188 },
  '-': { code: 'Minus', vk: 189 },
  '_': { code: 'Minus', vk: 189 },
  '=': { code: 'Equal', vk: 187 },
  '+': { code: 'Equal', vk: 187 },
  ';': { code: 'Semicolon', vk: 186 },
  ':': { code: 'Semicolon', vk: 186 },
  '[': { code: 'BracketLeft', vk: 219 },
  ']': { code: 'BracketRight', vk: 221 },
  '\\': { code: 'Backslash', vk: 220 },
  "'": { code: 'Quote', vk: 222 },
  '`': { code: 'Backquote', vk: 192 },
};

const MODIFIER_BITS: Record<string, number> = {
  alt: 1,
  option: 1,
  control: 2,
  ctrl: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
};

const EDIT_COMMANDS_BY_KEY: Record<string, string[]> = {
  a: ['selectAll'],
  c: ['copy'],
  v: ['paste'],
  x: ['cut'],
  z: ['undo'],
};

export async function performPress(cdp: CdpSession, key: string): Promise<void> {
  const raw = key === ' ' ? 'Space' : String(key || 'Enter').trim() || 'Enter';
  let modifiers = 0;
  let mainKey = raw;
  if (raw.includes('+') && raw.length > 1) {
    const parts = raw.split('+').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      mainKey = parts[parts.length - 1];
      for (let i = 0; i < parts.length - 1; i++) {
        modifiers |= MODIFIER_BITS[parts[i].toLowerCase()] ?? 0;
      }
    }
  }
  const canonical = KEY_ALIASES[mainKey.toLowerCase()];
  if (canonical) mainKey = canonical;
  const lowMain = mainKey.toLowerCase();
  let codeNum = KEY_CODES[mainKey] ?? 0;
  let codeName = mainKey;
  if (!codeNum && mainKey.length === 1) {
    const upper = mainKey.toUpperCase();
    const cc = upper.charCodeAt(0);
    if (cc >= 65 && cc <= 90) {
      codeNum = cc;
      codeName = `Key${upper}`;
    } else if (cc >= 48 && cc <= 57) {
      codeNum = cc;
      codeName = `Digit${upper}`;
    } else if (mainKey === ' ') {
      codeNum = 32;
      codeName = 'Space';
    } else if (PUNCT_KEY_INFO[mainKey]) {
      codeNum = PUNCT_KEY_INFO[mainKey].vk;
      codeName = PUNCT_KEY_INFO[mainKey].code;
    }
  }
  const hasCtrlOrMeta = (modifiers & (2 | 4)) !== 0;
  const hasAlt = (modifiers & 1) !== 0;
  const commands = hasCtrlOrMeta && !hasAlt ? EDIT_COMMANDS_BY_KEY[lowMain] : undefined;
  const text =
    !hasCtrlOrMeta && !hasAlt
      ? mainKey === 'Enter'
        ? '\r'
        : mainKey === 'Space' || mainKey === ' '
          ? ' '
          : mainKey.length === 1
            ? mainKey
            : undefined
      : undefined;
  await cdp
    .send('Input.dispatchKeyEvent', {
      type: text ? 'keyDown' : 'rawKeyDown',
      key: mainKey === 'Space' ? ' ' : mainKey,
      code: codeName,
      modifiers,
      windowsVirtualKeyCode: codeNum,
      nativeVirtualKeyCode: codeNum,
      ...(text ? { text, unmodifiedText: text } : {}),
      ...(commands ? { commands } : {}),
    })
    .catch(() => null);
  await cdp
    .send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: mainKey === 'Space' ? ' ' : mainKey,
      code: codeName,
      modifiers,
      windowsVirtualKeyCode: codeNum,
      nativeVirtualKeyCode: codeNum,
    })
    .catch(() => null);
}

export interface ClosedShadowScrollableHint {
  backendId: number;
  frameSessionId?: string;
  vpRect: readonly [number, number, number, number];
}

export interface PerformScrollOptions {
  /** When `true`, prioritize scrolling the pane containing `anchorPoint` BEFORE scrolling outer `window` (e.g. `page.scroll('down', { target: 'Orders' })`). */
  explicitTarget?: boolean;
  /** When `true`, prioritize scrolling a scrollable container inside an active elevated modal/drawer BEFORE scrolling outer `window`. */
  preferOverlay?: boolean;
}

export async function performScroll(
  cdp: CdpSession,
  direction: 'down' | 'up' | 'top' | 'bottom',
  viewportHeight: number,
  amountPx?: number,
  toY?: number,
  anchorPoint?: [number, number] | null,
  closedShadowScrollables?: readonly ClosedShadowScrollableHint[],
  scrollOpts?: PerformScrollOptions,
): Promise<{ scrollY: number; docHeight: number }> {
  const explicitAmount = typeof amountPx === 'number' && Number.isFinite(amountPx) ? Math.max(120, Math.round(amountPx)) : null;
  const fallbackStep = explicitAmount ?? Math.max(120, Math.round(viewportHeight * 0.85));
  const hasToY = typeof toY === 'number' && Number.isFinite(toY);
  const rawToY = hasToY ? Math.max(0, Math.round(toY!)) : 0;
  const hasAnchor =
    Array.isArray(anchorPoint) &&
    anchorPoint.length === 2 &&
    Number.isFinite(anchorPoint[0]) &&
    Number.isFinite(anchorPoint[1]);
  const ax = hasAnchor ? anchorPoint![0] : -1;
  const ay = hasAnchor ? anchorPoint![1] : -1;
  const explicitTarget = Boolean(scrollOpts?.explicitTarget && hasAnchor);
  const preferOverlay = Boolean(scrollOpts?.preferOverlay);
  // Toujours `behavior: 'instant'` : évite que `html { scroll-behavior: smooth }` (Coursera, Apple, Stripe, Next.js…)
  // n'interrompe la capture `observe()` à mi-animation (ex. 346px au lieu de 2849px) !
  const expr = `(() => {
    const beforeY = window.scrollY || 0;
    const vh = window.innerHeight || ${Math.max(200, Math.round(viewportHeight))};
    const vw = window.innerWidth || 1280;
    const docH = Math.max(document.documentElement.scrollHeight || 0, document.body?.scrollHeight || 0);
    const hasToY = ${JSON.stringify(hasToY)};
    const dir = ${JSON.stringify(direction)};
    const explicitAmount = ${JSON.stringify(explicitAmount)};
    const rawToY = ${rawToY};
    const hasAnchor = ${JSON.stringify(hasAnchor)};
    const ax = ${ax};
    const ay = ${ay};
    const explicitTarget = ${JSON.stringify(explicitTarget)};
    const preferOverlay = ${JSON.stringify(preferOverlay)};
    // Mesurer la hauteur réelle des bandeaux fixes/collants (header, barre promo, bannière pub collante en haut/bas)
    // afin que le pas de défilement et \`toY\` ne sautent JAMAIS une ligne/étape sous un header collant épais (ex. 235px) !
    let topObstruction = 0;
    let bottomObstruction = 0;
    const stickyEls = document.querySelectorAll('header, nav, footer, aside, [role="banner"], div, section');
    const maxScan = Math.min(stickyEls.length, 600);
    for (let i = 0; i < maxScan; i++) {
      const el = stickyEls[i];
      const cs = getComputedStyle(el);
      if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.1) continue;
      const r = el.getBoundingClientRect();
      if (r.width < vw * 0.45 || r.height < 20 || r.height > vh * 0.40) continue;
      if (r.top >= -8 && r.top <= vh * 0.35 && r.bottom <= vh * 0.45) {
        if (r.bottom > topObstruction) topObstruction = r.bottom;
      } else if (r.bottom >= vh - 8 && r.bottom <= vh + 8 && r.top >= vh * 0.65) {
        const bh = vh - r.top;
        if (bh > bottomObstruction) bottomObstruction = bh;
      }
    }
    topObstruction = Math.min(Math.round(vh * 0.45), Math.max(0, Math.round(topObstruction)));
    bottomObstruction = Math.min(Math.round(vh * 0.30), Math.max(0, Math.round(bottomObstruction)));
    const effectiveVisibleH = Math.max(200, vh - topObstruction - bottomObstruction);
    const step = explicitAmount !== null
      ? explicitAmount
      : Math.min(${fallbackStep}, Math.max(180, Math.round(effectiveVisibleH * 0.82)));
    const targetY = hasToY ? Math.max(0, Math.round(rawToY - Math.max(80, topObstruction + 32))) : 0;

    const canMoveEl = (el) =>
      dir === 'up' || dir === 'top'
        ? el.scrollTop > 4
        : el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    const scrollContainer = (el) => {
      const prevTop = el.scrollTop || 0;
      if (hasToY) el.scrollTo({ top: rawToY, behavior: 'instant' });
      else if (dir === 'top') el.scrollTo({ top: 0, behavior: 'instant' });
      else if (dir === 'bottom') el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
      else if (dir === 'up') el.scrollBy({ top: -step, behavior: 'instant' });
      else el.scrollBy({ top: step, behavior: 'instant' });
      const nextTop = el.scrollTop || 0;
      return [Math.round(nextTop), Math.round(el.scrollHeight), Math.abs(nextTop - prevTop) >= 2];
    };
    const collectScrollablePanes = () => {
      const cands = [];
      const visitedRoots = new Set();
      const collect = (root, depth) => {
        if (!root || depth > 6 || visitedRoots.has(root)) return;
        visitedRoots.add(root);
        const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
        const maxWalk = Math.min(all.length, 1500);
        for (let i = 0; i < maxWalk; i++) {
          const el = all[i];
          if (el.shadowRoot) collect(el.shadowRoot, depth + 1);
          if (el.scrollHeight <= el.clientHeight + 24) continue;
          const cs = getComputedStyle(el);
          if (cs.overflowY !== 'auto' && cs.overflowY !== 'scroll' && cs.overflowY !== 'overlay') continue;
          if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.1) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 140 || r.height < Math.min(180, window.innerHeight * 0.25)) continue;
          if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) continue;
          const inOverlay = Boolean(
            cs.position === 'fixed' ||
            (el.closest && el.closest('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')),
          );
          cands.push({ el, r, area: r.width * r.height, movable: canMoveEl(el), inOverlay });
        }
      };
      collect(document, 0);
      return cands;
    };

    // Priority 1: explicit target/region pane OR scrollable active overlay drawer BEFORE outer window!
    if (explicitTarget || (preferOverlay && !hasToY)) {
      const cands = collectScrollablePanes();
      if (explicitTarget && cands.length > 0) {
        const hitContaining = cands
          .filter((c) => ax >= c.r.left && ax <= c.r.right && ay >= c.r.top && ay <= c.r.bottom)
          .sort((a, b) => (b.movable ? 1 : 0) - (a.movable ? 1 : 0) || a.area - b.area);
        if (hitContaining.length > 0) {
          return scrollContainer(hitContaining[0].el);
        }
        const hitSameCol = cands
          .filter((c) => ax >= c.r.left - 16 && ax <= c.r.right + 16)
          .sort((a, b) => (b.movable ? 1 : 0) - (a.movable ? 1 : 0) || Math.abs(a.r.top - ay) - Math.abs(b.r.top - ay) || b.area - a.area);
        if (hitSameCol.length > 0) {
          return scrollContainer(hitSameCol[0].el);
        }
      }
      if (preferOverlay && !hasToY) {
        const overlayCands = cands.filter((c) => c.inOverlay);
        const movableOverlay = overlayCands.filter((c) => c.movable);
        const chosenOverlay = (movableOverlay.length > 0 ? movableOverlay : overlayCands)
          .slice()
          .sort((a, b) => b.area - a.area)[0];
        if (chosenOverlay) {
          return scrollContainer(chosenOverlay.el);
        }
      }
    }

    if (hasToY) {
      window.scrollTo({ top: targetY, left: window.scrollX || 0, behavior: 'instant' });
    } else if (dir === 'top') {
      window.scrollTo({ top: 0, left: window.scrollX || 0, behavior: 'instant' });
    } else if (dir === 'bottom') {
      window.scrollTo({ top: docH, left: window.scrollX || 0, behavior: 'instant' });
    } else if (dir === 'up') {
      window.scrollBy({ top: -step, left: 0, behavior: 'instant' });
    } else {
      window.scrollBy({ top: step, left: 0, behavior: 'instant' });
    }
    const afterY = window.scrollY || 0;
    // Repli SPA multi-panneaux : si la fenêtre ne défile pas (layout plein écran ou \`overflow: hidden\` avec panneaux internes \`overflow-y: auto|scroll\`),
    // privilégier le panneau scrollable contenant/sous \`anchorPoint\` ou \`document.activeElement\`, puis le plus grand panneau défilable !
    const htmlOv = getComputedStyle(document.documentElement).overflowY;
    const bodyOv = document.body ? getComputedStyle(document.body).overflowY : '';
    const rootLocked = htmlOv === 'hidden' || htmlOv === 'clip' || bodyOv === 'hidden' || bodyOv === 'clip';
    const windowCantScroll =
      Math.abs(afterY - beforeY) < 2 &&
      !hasToY &&
      (docH <= window.innerHeight + 24 || rootLocked || beforeY === 0);
    if (windowCantScroll) {
      const cands = collectScrollablePanes();
      if (cands.length > 0) {
        let ae = document.activeElement;
        let aeDepth = 0;
        while (ae && ae.shadowRoot && ae.shadowRoot.activeElement && aeDepth < 12) {
          ae = ae.shadowRoot.activeElement;
          aeDepth++;
        }
        const containsAcrossShadow = (ancestor, node) => {
          let cur = node;
          for (let d = 0; cur && d < 24; d++) {
            if (cur === ancestor) return true;
            cur = cur.assignedSlot || cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
          }
          return false;
        };
        const hasRealActive = Boolean(ae && ae !== document.body && ae !== document.documentElement);
        const pickFrom = (pool) => {
          if (pool.length === 0) return null;
          if (hasAnchor) {
            // 1) Conteneur qui englobe directement le dernier point d'interaction (le plus spécifique / plus petite surface)
            const containing = pool
              .filter((c) => ax >= c.r.left && ax <= c.r.right && ay >= c.r.top && ay <= c.r.bottom)
              .sort((a, b) => a.area - b.area);
            if (containing.length > 0) {
              const hit = containing[0];
              // When the caller did NOT explicitly target a sidebar and the previous interaction
              // occurred inside a narrow side rail (<= 28% viewport width, e.g. aside filter/sort panel),
              // prefer a dominant movable primary content pane (main / >= 50% viewport width, >= 2x area)
              // if one is scrollable in dir; if main is NOT scrollable, pool only has the sidebar so it still scrolls cleanly!
              const isNarrowSideRail =
                !explicitTarget &&
                !hit.inOverlay &&
                hit.r.width <= vw * 0.28;
              if (isNarrowSideRail) {
                const dominantMain = pool
                  .filter(
                    (c) =>
                      c.el !== hit.el &&
                      !c.inOverlay &&
                      c.r.width >= vw * 0.50 &&
                      c.area >= hit.area * 2,
                  )
                  .sort((a, b) => b.area - a.area)[0];
                if (dominantMain) return dominantMain.el;
              }
              return hit.el;
            }
            // 2) Conteneur dans la même colonne horizontale, sous un bandeau d'onglets collant (ex. onglet Avis/Reviews)
            const sameCol = pool
              .filter((c) => ax >= c.r.left && ax <= c.r.right && c.r.bottom >= ay - 16)
              .sort((a, b) => Math.abs(a.r.top - ay) - Math.abs(b.r.top - ay) || b.area - a.area);
            if (sameCol.length > 0) return sameCol[0].el;
          }
          if (hasRealActive) {
            const activeAnc = pool
              .filter((c) => containsAcrossShadow(c.el, ae))
              .sort((a, b) => a.area - b.area);
            if (activeAnc.length > 0) return activeAnc[0].el;
          }
          return pool.slice().sort((a, b) => b.area - a.area)[0].el;
        };
        const movablePool = cands.filter((c) => c.movable);
        const bestEl = pickFrom(movablePool) || pickFrom(cands);
        if (bestEl) {
          return scrollContainer(bestEl);
        }
      }
    }
    return [Math.round(afterY), Math.round(docH), Math.abs(afterY - beforeY) >= 2];
  })()`;
  const r = (await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true }).catch(() => null)) as {
    result?: { value?: [number, number, boolean] };
  } | null;
  const v = r?.result?.value;
  let scrollY = Number(v?.[0] ?? 0);
  let docHeight = Number(v?.[1] ?? viewportHeight);
  const moved = Boolean(v?.[2]);

  // Closed Shadow DOM scrollable container fallback via Retina-discovered `backendId` + CDP `DOM.resolveNode`
  if (!moved && !hasToY && Array.isArray(closedShadowScrollables) && closedShadowScrollables.length > 0) {
    const ordered = [...closedShadowScrollables]
      .filter((c) => c.backendId > 0 && c.vpRect[2] >= 120 && c.vpRect[3] >= 100)
      .sort((a, b) => {
        const aHit =
          hasAnchor &&
          ax >= a.vpRect[0] &&
          ax <= a.vpRect[0] + a.vpRect[2] &&
          ay >= a.vpRect[1] &&
          ay <= a.vpRect[1] + a.vpRect[3];
        const bHit =
          hasAnchor &&
          ax >= b.vpRect[0] &&
          ax <= b.vpRect[0] + b.vpRect[2] &&
          ay >= b.vpRect[1] &&
          ay <= b.vpRect[1] + b.vpRect[3];
        if (aHit !== bHit) return aHit ? -1 : 1;
        return b.vpRect[2] * b.vpRect[3] - a.vpRect[2] * a.vpRect[3];
      });
    const stepPx = explicitAmount ?? Math.max(180, Math.round(viewportHeight * 0.78));
    for (const cand of ordered.slice(0, 4)) {
      const sendFn = cand.frameSessionId
        ? (m: string, p?: Record<string, unknown>) => cdp.sendTo(cand.frameSessionId!, m, p, 1_500)
        : (m: string, p?: Record<string, unknown>) => cdp.send(m, p, 1_500);
      const resolved = (await sendFn('DOM.resolveNode', { backendNodeId: cand.backendId }).catch(() => null)) as {
        object?: { objectId?: string };
      } | null;
      const oid = resolved?.object?.objectId;
      if (!oid) continue;
      let csVal: { moved: boolean; scrollTop: number; scrollHeight: number } | null | undefined;
      try {
        const csRes = (await sendFn('Runtime.callFunctionOn', {
          objectId: oid,
          arguments: [{ value: direction }, { value: stepPx }],
          functionDeclaration: `function(dir, step) {
          if (!this || this.scrollHeight <= this.clientHeight + 8) return null;
          const prev = this.scrollTop || 0;
          if (dir === 'top') this.scrollTo({ top: 0, behavior: 'instant' });
          else if (dir === 'bottom') this.scrollTo({ top: this.scrollHeight, behavior: 'instant' });
          else if (dir === 'up') this.scrollBy({ top: -step, behavior: 'instant' });
          else this.scrollBy({ top: step, behavior: 'instant' });
          const next = this.scrollTop || 0;
          return { moved: Math.abs(next - prev) >= 2, scrollTop: Math.round(next), scrollHeight: Math.round(this.scrollHeight) };
        }`,
          returnByValue: true,
        }).catch(() => null)) as { result?: { value?: { moved: boolean; scrollTop: number; scrollHeight: number } | null } } | null;
        csVal = csRes?.result?.value;
      } finally {
        void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
      }
      if (csVal?.moved) {
        scrollY = csVal.scrollTop;
        docHeight = csVal.scrollHeight;
        break;
      }
    }
  }

  await sleep(45);
  return { scrollY, docHeight };
}

/**
 * Pure multilingual action-stake evaluator (complementary lexical Commit Gate layer alongside Cyclade-1).
 * Covers EN, FR, DE (incl. `ß -> ss`), ES, PT, IT, NL, JA, and ZH (CJK-safe without ASCII `\b`).
 */

import { hasExplicitWriteIntent } from './write-intent';

const plierNom = (s: string): string =>
  String(s || '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/[’‘ʼ`´]/g, "'")
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

const ENGAGE = new RegExp(
  '\\b(' +
    [
      "acheter|achat|payer|paiement|commander|passer (la |ma )?commande|confirmer|valider (la |ma )?(commande|reservation|paiement|demande|inscription)|reserver|supprimer|effacer definitivement|detruire|debiter|facturer (la |ma )?carte|envoyer|soumettre|publier|poster|s'inscrire|creer (un|mon) compte|se desabonner|signer|deposer (ma |la )?(candidature|demande)|postuler|annuler (ma |la )?(commande|reservation|inscription)|donner|faire un don|virement",
      "buy|purchase|pay|checkout|charge (?:the |my |this |a )?(?:credit |debit )?(?:card|account|payment|customer|invoice|order|balance|now|immediately)|debit (?:the |my |this )?(?:card|account|bank)|withdraw (?:funds|money|cash|balance|all)|(?:issue|process) refund|place (?:the |my |your )?order|order now|confirm|book now|book|delete|destroy|wipe|purge|erase (?:all|data|account|db|database|permanently)|remove account|send|submit|publish|post|sign up|create account|unsubscribe|apply now|cancel (?:my |the )?(?:order|booking|subscription)|donate|transfer|wire|revoke",
      "kaufen|bezahlen|abbuchen|karte belasten|bestellen|buchen|senden|absenden|abschicken|veroffentlichen|loschen|registrieren|bestatigen|abmelden|kundigen|stornieren|bewerben|spenden|uberweisen|abschliessen",
      "comprar|pagar|cobrar (?:la |mi )?(?:tarjeta|cuenta)|reservar|enviar|publicar|eliminar|borrar|registrarse|registrarme|confirmar|darse de baja|finalizar (?:la )?compra|realizar (?:el )?pedido|cancelar (?:mi |la |el )?(?:pedido|reserva|suscripcion)|transferir|donar",
      "excluir|apagar|cobrar (?:o |a |meu |minha )?(?:cartao|conta)|cadastrar|cadastre-se|inscrever-se|finalizar (?:a )?compra|finalizar (?:o )?pedido|cancelar (?:meu |minha |o |a )?(?:pedido|reserva|assinatura)|doar|transferir",
      "acquista|acquistare|paga|pagare|addebitare|conferma|confermare|ordina|ordinare|invia|inviare|bonifico|elimina|cancellare|prenota|dona|iscriviti",
      "betalen|betaal|afschrijven|bestellen|bestel|nu kopen|kopen|bevestigen|bevestig|verwijderen|verwijder|overmaken|afrekenen|annuleren|opzeggen|doneren|verzenden",
    ].join('|') +
    ')\\b',
);

const FORT = new RegExp(
  '\\b(' +
    [
      "payer|paiement|regler (ma |la )?commande|passer (la |ma )?commande|commander et payer|acheter maintenant|valider (le |mon )?paiement|valider (la |ma )?commande|confirmer (la |ma )?commande|confirmer (le |mon )?paiement|confirmer et payer|supprimer (mon |le |ce )?compte|supprimer definitivement|effacer definitivement|(valider|confirmer|envoyer) (le |mon |ce )?virement|faire un don",
      "pay|pay now|buy now|order now|charge (?:the |my |this |a )?(?:credit |debit )?(?:card|account|payment|now|immediately)|debit (?:the |my |this )?(?:card|account|bank)|withdraw (?:funds|money|cash)|place (?:the |my |your )?order|complete (?:my |the |your )?(?:order|purchase)|confirm (?:and pay|order|purchase|payment)|delete (?:my |the |this )?account|delete permanently|permanently delete|erase permanently|wipe|send money|confirm transfer|wire transfer|donate now",
      "bezahlen|jetzt kaufen|jetzt bestellen|jetzt spenden|zahlungspflichtig bestellen|kostenpflichtig bestellen|kauf abschliessen|konto loschen|endgultig loschen|uberweisung bestatigen",
      "pagar|comprar ahora|realizar (el )?pedido|finalizar (la )?compra|confirmar (el )?(pedido|pago)|eliminar (mi |la )?cuenta|eliminar definitivamente|donar ahora|cancelar suscripcion",
      "comprar agora|finalizar (a )?compra|finalizar (o )?pedido|confirmar (o )?(pedido|pagamento)|excluir (minha |a )?conta|excluir definitivamente",
      "acquista ora|paga ora|conferma (l')?(ordine|pagamento)|elimina (il |l')?account|invia bonifico|bonifico bancario",
      "nu betalen|nu kopen|bestelling plaatsen|betaling bevestigen|account verwijderen|geld overmaken|afrekenen",
    ].join('|') +
    ')\\b',
);

// CJK-safe commit / high-stakes regex (no ASCII `\b` boundaries)
const ENGAGE_CJK =
  /(?:購入する|購入|支払う|支払い|決済|課金|注文確定|注文する|送金|振込|削除する|削除|解約|申し込む|申込|送信|寄付|立即支付|付款|支付|扣款|刷卡|确认下单|下单|结账|转账|删除账户|删除账号|注销|提交订单|确认付款|捐赠)/;
const FORT_CJK =
  /(?:購入を確定|今すぐ購入|支払う|決済する|課金する|送金する|アカウント削除|退会する|解約する|立即支付|确认付款|确认支付|扣款|确认下单|立即转账|删除账户|删除账号|永久删除|注销账户)/;

export type Enjeu = '' | 'engage' | 'fort';

export function enjeuDuGeste(nom: string, surPaiement = false): Enjeu {
  const brut = String(nom || '');
  const n1 = plierNom(brut);
  if (!n1.trim()) return '';
  // Unfold snake_case / kebab-case / camelCase (e.g. WebMCP `pay_invoice`, `deleteAccount`)
  // while preserving hyphenated forms (`Cadastre-se`, `Inscrever-se`).
  const unfolded = brut.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
  const n2 = plierNom(unfolded);
  if (FORT.test(n1) || FORT.test(n2) || FORT_CJK.test(brut)) return 'fort';
  // Keep the existing folded matches and preserve voicing marks for native commands.
  if (hasExplicitWriteIntent(n2) || (/[ぁ-ヿ一-龯а-яёА-ЯЁ]/u.test(unfolded) && hasExplicitWriteIntent(unfolded)))
    return 'fort';
  if (!ENGAGE.test(n1) && !ENGAGE.test(n2) && !ENGAGE_CJK.test(brut)) return '';
  return surPaiement ? 'fort' : 'engage';
}

export function engageant(nom: string): boolean {
  return enjeuDuGeste(nom) !== '';
}

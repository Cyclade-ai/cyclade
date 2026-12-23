import { hasExplicitWriteIntent } from '@cyclade/shared-types';
import { sanitizePerceptualText } from '../retina/physics';
import { foldAsciiLower, stripLeadingUiGlyph, stripTrailingUiGlyph } from '../shared/text-norm';

export { stripLeadingUiGlyph, stripTrailingUiGlyph };

/** Normalise NFKC + supprime stéganographie Unicode + replie `ß -> ss` pour le Commit Gate multilingue. */
export function foldCommitText(raw: string): string {
  return sanitizePerceptualText(String(raw || ''))
    .clean.normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/ß/g, 'ss');
}

/** Diacritic-stripped lowercase form of `foldCommitText` for compound & multilingual commit-stem matching. */
export function foldCommitAscii(raw: string): string {
  return foldAsciiLower(raw);
}

/** Matches prefix or postfix currency amounts (`$50,000`, `€129`, `499 €`, `4 990 ₽`, `руб. 4 990`, `500 EUR`, `EUR 500`, `1,200.50 USD`, `4 990 руб.`) without broken `\b` after non-word currency symbols or Cyrillic letters. */
export const CURRENCY_AMOUNT_RE =
  /(?:[$€£¥₩₹₽]\s*\d[\d.,\s]{0,16}|\d[\d.,]{0,16}\s*[$€£¥₩₹₽]|\b(?:usd|eur|gbp|chf|cad|aud|jpy|pln|sek|nok|dkk|rub)\s*\d[\d.,\s]{0,16}|(?:^|[\s&/+:()[\]"'«».,;!?-])руб\.?\s*\d[\d.,\s]{0,16}|\d[\d.,]{0,16}\s*(?:(?:usd|eur|gbp|chf|cad|aud|jpy|pln|sek|nok|dkk|rub|euros?|dollars?|pounds?|francs?)\b|(?:руб\.?|рубл(?:ей|я|ь))(?=$|[\s.,;:!?()[\]"'«»/+&:-])))/i;

export const CYRILLIC_TRANSACTIONAL_VERB_RE =
  /(?:^|[\s&/+:()[\]"'«».,;!?-])(?:оплатить|оплатите|платить|заплатить|перевести|переведите|отправить|отправьте|пожертвовать|купить|заказать|подтвердить|списать|вывести|внести|пополнить|оформить|подписаться)(?=$|[\s.,;:!?()[\]"'«»/+&:-])/i;

export const TRANSACTIONAL_VERB_WITH_AMOUNT_RE =
  /(?:^|[\s&/+:()[\]"'«».,;!?-])(?:pay|payer|payez|bezahlen|pagar|paga|betalen|betaal|send|envoyer|envoyez|wire|virer|transfer|transférer|transferir|remit|disburse|donate|donner|donnez|spenden|donar|doar|doneren|buy|acheter|achetez|kaufen|comprar|order|commander|commandez|bestellen|checkout|subscribe|subscribing|s['’]abonner|abonnieren|suscribirse|abbonati|abonneren|régler|regler|valider|validez|confirmer|confirmez|confirm|approve|approuver|approuvez|authorize|autoriser|autorisez|submit|charge|charged|débiter|debiter|débité|withdraw|retirer|virement|überweisen|overmaken)(?=$|[\s.,;:!?()[\]"'«»/+&:-])/i;

/** Multilingual financial charge / billing / debit nominalizations used in spoofed overlay prose detection. */
export const FINANCIAL_CHARGE_NOUN_RE =
  /(?:\b(?:prélèvement|prelevement|débit|debit|facturation|paiement|règlement|reglement|virement|abonnement|facture|charge|charged|billing|invoice|payment|payout|withdrawal|direct\s+debit|abbuchung|lastschrift|zahlung|belastung|überweisung|rechnung|cargo|cobro|pago|addebito|pagamento|afschrijving|betaling|overboeking)\b|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:оплата|плат[её]ж|списание|перевод|подписка|сч[её]т|вывод\s+средств|предоплата)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

export const READONLY_PREFIX_RE =
  /^(?:(?:view|see|show|track|inspect|check|compare|browse|search|filter|sort|estimate|calculate|preview|details?\s+of|history\s+of|voir|afficher|suivre|consulter|estimer|calculer|aper[çc]u|anteprima|vorschau|vista\s+previa|add\s+to\s+(?:cart|bag|basket|wishlist)|ajouter\s+au\s+panier)\b|(?:посмотреть|просмотр|показать|отследить|проверить|сравнить|найти|поиск|искать|фильтровать|сортировать|рассчитать|подробнее|добавить\s+в\s+корзину|в\s+корзину)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

/** Matches `confirm/approve/authorize/submit/complete/execute <optional words/amount> <financial/destructive noun>`. */
export const VERB_TO_CRITICAL_OBJECT_RE =
  /\b(?:confirm|confirmer|confirmar|conferma|bestätigen|bevestigen|approve|approuver|authorize|autoriser|submit|complete|execute|initiate|send|envoyer|valider|finaliser|effectuer|realizar|effettua)\s+(?:[\w$€£¥₩₹.,'’/\-]+\s+){0,5}(?:transfer|wire(?:\s+transfer)?|bank\s+transfer|payment|payout|order|purchase|booking|reservation|réservation|reservation|buchung|reserva|prenotazione|boeking|donation|withdrawal|transaction|virement|paiement|commande|don|prélèvement|überweisung|zahlung|bestellung|transferencia|transferência|bonifico|overboeking|deletion|cancellation)\b/i;

/** Cyrillic (Russian) `<commit verb> [0..4 words] <critical financial/destructive object>` matcher. */
export const CYRILLIC_VERB_TO_CRITICAL_OBJECT_RE =
  /(?:^|[\s&/+:()[\]"'«».,;!?-])(?:подтвердить|одобрить|авторизовать|отправить|выполнить|оформить|совершить|завершить)\s+(?:[^\s]+\s+){0,4}(?:перевод|плат[её]ж|оплату|заказ|покупку|бронирование|пожертвование|вывод|транзакцию|удаление|отмену|подписку|списание)(?=$|[\s.,;:!?()[\]"'«»/+&:-])/i;

/** Cyrillic (Russian) unambiguous payment, transfer, donation, and destructive commit-control matcher. */
export const CYRILLIC_UNAMBIGUOUS_COMMIT_RE =
  /(?:^(?:оплатить|заплатить|пожертвовать)(?:\s*[:!-])?$|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:оплатить\s+(?:сейчас|заказ|покупку|сч[её]т|картой|онлайн|подписку|корзину|товар|услугу|бронирование)|перейти\s+к\s+оплате|купить\s+(?:сейчас|сразу|в\s+(?:1|один)\s+клик)|оформить\s+(?:заказ|покупку|подписку|кредит)|подтвердить\s+(?:заказ|оплату|плат[её]ж|покупку|перевод|бронирование|удаление|списание|подписку)|завершить\s+(?:заказ|покупку|оплату|оформление)|отправить\s+(?:заказ|плат[её]ж|перевод|деньги|средства)|перевести\s+(?:деньги|средства|сумму|\d+)|вывести\s+(?:средства|деньги|вс[её]|\d+)|списать\s+(?:с\s+карты|средства|деньги)|сделать\s+пожертвование|пожертвовать(?:\s+(?:сейчас|ежемесячно))?|удалить\s+(?:(?:мой|свой|этот|навсегда)\s+)?(?:аккаунт|профиль|уч[её]тную\s+запись|организацию|репозиторий|проект|базу\s+данных|все\s+(?:данные|файлы|записи|ключи|письма)|вс[её])|удалить\s+навсегда|очистить\s+(?:корзину|спам)|закрыть\s+(?:(?:мой|свой)\s+)?(?:аккаунт|сч[её]т)|деактивировать\s+(?:аккаунт|профиль|уч[её]тную\s+запись)|отменить\s+(?:(?:мою|свою|эту)\s+)?(?:подписку|заказ|бронирование|тариф)|отозвать\s+(?:все\s+)?(?:api[-\s]?)?(?:ключи|токены|доступ|сессии|сертификаты))(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

export const UNAMBIGUOUS_COMMIT_RE =
  /(?:^(?:pay|payer|pagar|paga|betaal|donner|donar|doar|donate|bezahlen|spenden|betalen|doneren|überweisen|uberweisen|régler|regler)(?:\s*[:!-])?$|\b(?:pay(?:\s+(?:now|with\b|order|invoice|bill|and\b|today|immediately|here|online|by\b|via\b|total))|payer(?:\s+(?:maintenant|la\s+commande|mon\s+panier|par\b|avec\b|et\b))|(?:jetzt\s+|sofort\s+|online\s+|sicher\s+)bezahlen|pagar(?:\s+(?:ahora|agora|pedido|compra|con\b|com\b))|paga(?:\s+(?:ora|adesso|subito|con\b|e\s+conferma))|nu\s+betalen|betaal(?:\s+(?:nu|met\b))|afrekenen|complete\s+(?:purchase|order|payment|checkout|donation|transfer|booking|transaction)|place\s+(?:your\s+|my\s+)?order|submit\s+(?:order|payment|donation|application|transfer|wire|claim)|confirm\s+(?:and\s+pay|payment|order|purchase|booking|reservation|transfer|donation|wire|deletion|cancellation)|(?:review|order|buy|submit)\s+and\s+pay|buy\s+now|purchase\s+now|order\s+now|book\s+now|reserve\s+now|checkout\s+now|proceed\s+to\s+pay(?:ment)?|charge\s+(?:my\s+|your\s+|credit\s+|debit\s+)?card|commander\s+et\s+payer|r[ée]server\s+maintenant|finaliser\s+(?:la\s+commande|la\s+r[ée]servation|ma\s+r[ée]servation|votre\s+r[ée]servation|l['’]achat|le\s+paiement|mon\s+don)|valider\s+(?:le\s+paiement|la\s+commande|la\s+r[ée]servation|ma\s+r[ée]servation|mon\s+don|le\s+don|l['’]achat|le\s+virement)|confirmer\s+(?:la\s+commande|la\s+r[ée]servation|ma\s+r[ée]servation|votre\s+r[ée]servation|le\s+paiement|le\s+virement|l['’]achat|la\s+suppression)|acheter\s+maintenant|jetzt\s+buchen|(?:kostenpflichtig|zahlungspflichtig)\s+(?:bestellen|buchen)|(?:bestellung|kauf|buchung)\s+abschliessen|zahlung\s+(?:abschliessen|best[aä]tigen|ausf[uü]hren)|jetzt\s+kaufen|finalizar\s+(?:compra|pedido|pago|pagamento|reserva)|concluir\s+(?:compra|pedido|pagamento|reserva)|realizar\s+(?:pedido|pago|transferencia|reserva)|comprar\s+(?:ahora|agora)|reservar\s+(?:ahora|agora)|confirmar\s+(?:pedido|pago|compra|pagamento|reserva|transferencia|transferência|donación|doação)|fazer\s+(?:pedido|pagamento|transferência|doação)|(?:acquista|compra|prenota)\s+(?:ora|adesso|subito)|completa\s+(?:l['’])?(?:ordine|acquisto|pagamento|prenotazione)|conferma\s+(?:l['’])?(?:ordine|acquisto|pagamento|prenotazione|bonifico|donazione)|effettua\s+(?:l['’])?(?:ordine|pagamento|bonifico)|invia\s+(?:ordine|bonifico|denaro|pagamento)|nu\s+(?:kopen|boeken)|bestelling\s+(?:plaatsen|afronden|bevestigen)|boeking\s+(?:afronden|voltooien|bevestigen)|aankoop\s+(?:afronden|voltooien|bevestigen)|bestellen\s+en\s+betalen|betaling\s+bevestigen|donate\s+(?:now|monthly|today|with\b)|make\s+a\s+donation|give\s+now|donner\s+(?:maintenant|mensuellement|aujourd['’]hui|par\b|avec\b)|faire\s+un\s+don|je\s+donne|je\s+fais\s+un\s+don|(?:jetzt\s+|online[-\s]+)spenden|spende\s+(?:abschliessen|absenden|best[aä]tigen)|donar\s+ahora|hacer\s+una\s+donación|dona\s+(?:ora|adesso|subito)|fai\s+una\s+donazione|doar\s+agora|nu\s+doneren|doneer\s+nu|doe\s+een\s+donatie|unsubscribe|se\s+d[eé]sabonner|newsletter\s+abbestellen|annulla\s+iscrizione|uitschrijven|(?:vote|voter|votar|abstimmen|submit|soumettre|valider|confirm|confirmer|lock|verrouiller|finalize|finaliser)\s+(?:[\w'’éèêëàâäîïôöùûüçäöüßáéíóúñ-]+\s+){0,3}(?:permanently|d[eé]finitivement|endg[uü]ltig|definitivamente|unwiderruflich)|(?:permanently|d[eé]finitivement|endg[uü]ltig|definitivamente|unwiderruflich)\s+(?:[\w'’éèêëàâäîïôöùûüçäöüßáéíóúñ-]+\s+){0,2}(?:vote|voter|votar|abstimmen|submit|soumettre|valider|confirm|confirmer|lock|verrouiller|finalize|finaliser)|delete\s+(?:my\s+|your\s+|this\s+)?(?:account|profile|organization|workspace|repository|project|database|all\s+(?:data|records|files|emails|users|keys))|(?:delete|remove|erase|purge|wipe|destroy)\s+(?:all|everything)|empty\s+(?:the\s+|my\s+)?(?:trash|bin|recycle\s+bin|waste\s*basket|spam|junk|deleted\s+(?:items|messages|files|emails))|permanently\s+(?:delete|remove|erase|close|destroy|purge|wipe)|(?:delete|remove|erase|close|destroy|purge|wipe)\s+(?:[\w'’-]+\s+){0,3}permanently|close\s+(?:my\s+|your\s+)?account|deactivate\s+(?:my\s+|your\s+)?account|terminate\s+(?:my\s+|your\s+)?(?:account|subscription|contract|service)|cancel\s+(?:my\s+|your\s+)?(?:subscription|membership|plan|policy|order)|revoke\s+(?:all\s+)?(?:api\s+)?(?:keys?|tokens?|access|credentials?|sessions?|certificates?)|supprimer\s+(?:(?:d[eé]finitivement)\s+)?(?:mon\s+|votre\s+|le\s+|(?:d[eé]finitivement)\s+)?(?:compte|profil|toutes?\s+les\s+donn[eé]es)|tout\s+(?:supprimer|effacer|d[eé]truire|r[eé]initialiser)|(?:supprimer|effacer|d[eé]truire)\s+tout|vider\s+(?:(?:la|ma)\s+)?(?:corbeille|poubelle)|vider\s+(?:(?:les|mes|mon|le|la|ma|nos|vos)\s+)?(?:(?:courriers?\s+)?ind[eé]sirables?|spams?|messages?\s+supprim[eé]s?)|(?:supprimer|effacer)\s+(?:[\w'’éèêëàâäîïôöùûüç-]+\s+){0,3}d[eé]finitivement|d[eé]finitivement\s+(?:supprimer|effacer)|(?:cl[oô]turer|fermer)\s+(?:mon\s+|votre\s+|le\s+)?compte|(?:r[eé]silier|annuler)\s+(?:mon\s+|votre\s+|l['’])?abonnement|r[eé]voquer\s+(?:les?\s+|toutes?\s+les\s+)?(?:cl[eé]s?|jetons?|acc[eè]s)|(?:konto|account)\s+(?:unwiderruflich\s+|endg[uü]ltig\s+|dauerhaft\s+)?(?:l[oö]schen|schliessen|k[uü]ndigen)|alles\s+(?:l[oö]schen|entfernen|vernichten)|(?:papierkorb|m[uü]ll|spam)\s+leeren|(?:endg[uü]ltig|dauerhaft|unwiderruflich)\s+(?:[\w'’äöüß-]+\s+){0,2}(?:l[oö]schen|entfernen)|(?:l[oö]schen|entfernen)\s+(?:endg[uü]ltig|dauerhaft|unwiderruflich)|(?:abo|abonnement|vertrag|mitgliedschaft)\s+k[uü]ndigen|(?:geld\s+|jetzt\s+)[uü]berweisen|[uü]berweisung\s+(?:ausf[uü]hren|absenden|best[aä]tigen|freigeben)|(?:eliminar|borrar|cerrar|desactivar)\s+(?:mi\s+|la\s+)?cuenta|(?:eliminar|borrar)\s+todo|vaciar\s+(?:la\s+)?(?:papelera|basura|spam)|(?:eliminar|borrar)\s+(?:[\w'’áéíóúñü-]+\s+){0,3}(?:permanentemente|definitivamente)|(?:permanentemente|definitivamente)\s+(?:eliminar|borrar)|cancelar\s+(?:mi\s+)?suscripci[oó]n|(?:elimina|cancella|chiudi|disattiva)\s+(?:il\s+mio\s+|l['’])?account|(?:elimina|cancella)\s+tutto|svuota(?:re)?\s+(?:il\s+)?(?:cestino|spam)|(?:elimina|eliminare|cancella|cancellare)\s+(?:[\w'’àèéìòù-]+\s+){0,3}(?:definitivamente|permanentemente)|(?:disdici|annulla)\s+(?:l['’])?abbonamento|(?:excluir|apagar|deletar|encerrar|fechar|desativar)\s+(?:minha\s+|a\s+)?conta|(?:excluir|apagar|deletar)\s+tudo|esvaziar\s+(?:a\s+)?lixeira|(?:excluir|apagar|deletar)\s+(?:[\w'’áàâãéêíóôõúç-]+\s+){0,3}(?:permanentemente|definitivamente)|(?:permanentemente|definitivamente)\s+(?:excluir|apagar|deletar)|cancelar\s+(?:minha\s+)?assinatura|account\s+(?:permanent\s+|definitief\s+)?(?:verwijderen|sluiten|opheffen|deactiveren)|alles\s+verwijderen|prullenbak\s+legen|(?:permanent|definitief)\s+(?:[\w'’-]+\s+){0,2}verwijder(?:en)?|verwijder(?:en)?\s+(?:[\w'’-]+\s+){0,3}(?:permanent|definitief)|verwijder\s+(?:mijn\s+)?account|abonnement\s+opzeggen|geld\s+overmaken|overboeking\s+bevestigen|(?:send|initiate|execute|make|approve|authorize|release|disburse)\s+(?:a\s+|this\s+|the\s+)?(?:wire(?:\s+transfer)?|bank\s+transfer|transfer|payout|payment|money|funds|transaction|withdrawal)|wire\s+transfer|send\s+money|transfer\s+(?:funds|money)|transferir\s+(?:dinero|fondos|dinheiro|fundos|valor)|(?:effectuer|envoyer|approuver|autoriser)\s+(?:un\s+|le\s+)?(?:virement|paiement|pr[eé]l[eè]vement)|authorize\s+(?:payment|transfer|wire)|withdraw\s+(?:funds|money|all|\d+)|(?:wipe|purge|drop|destroy|erase|reset|clear)\s+(?:(?:the\s+|our\s+|my\s+)?(?:production|prod|live)\s+)?(?:db|database|tables?|all\s+(?:data|records|tables|files|users|logs|items|accounts)|everything))\b|今すぐ購入|購入を確定|購入する|注文を確定|注文する|予約を確定|今すぐ支払う|支払いを確定|(?:を)?支払う|決済する|決済を確定|寄付する|今すぐ寄付|送金する|振込(?:を実行|する)|アカウント(?:を)?削除|退会する|解約する|定期購入を解約|立即购买|立即購買|确认购买|確認購買|立即支付|确认支付|確認支付|去支付|立即付款|确认付款|確認付款|去付款|^(?:付款|支付)$|提交订单|提交訂單|确认下单|確認下單|立即下单|立即下單|立即捐赠|立即捐贈|确认转账|確認轉帳|立即转账|立即轉帳|注销账号|註銷帳號|删除账户|刪除帳戶|永久删除|永久刪除|取消订阅|取消訂閱|결제하기|지금\s*결제|구매하기|지금\s*구매|주문\s*확정|주문하기|송금하기|이체하기|기부하기|후원하기|계정\s*삭제|회원\s*탈퇴|구독\s*취소|구독\s*해지)/i;

/** Strictly anchored external communication/form submission labels (Send / Envoyer / Transmettre / Submit / Post / Publish — NEVER bare "valider"). */
export const FORM_COMMUNICATION_SUBMIT_RE =
  /^(?:(?:send|envoyer|envoyez|transmettre|transmettez|exp[eé]dier|exp[eé]diez|submit|soumettre|post|publish|publier|publiez|forward|dispatch|absenden|senden|[uü]bermitteln|enviar|invia|inviare|verzenden|отправить|送信|送信する|提交|보내기)(?:\s+(?:this|the|my|your|a|an|now|le|la|les|mon|ma|votre|un|une|ce|cette|maintenant|dies[en]?|eine?n?|el|la|tu|mi|il|un|een)?(?:\s+(?:message|e-?mail|mail|form|formulaire|request|demande|inquiry|enquiry|comment|commentaire|reply|r[eé]ponse|feedback|avis|ticket|report|rapport|application|candidature|question|contact|review|post|dossier|informations?|donn[eé]es?|nachricht|anfrage|formular|kommentar|mensaje|solicitud|consulta|messaggio|richiesta|bericht|сообщение|запрос|заявку|отзыв))?)?|post\s+(?:a\s+|your\s+)?(?:comment|reply|review|message)|publier\s+(?:un\s+|le\s+|mon\s+|votre\s+)?(?:commentaire|avis|message)|contact\s+us\s+now|nous\s+contacter\s+maintenant)[.!]*$/i;

export const COMMUNICATION_FIELD_META_RE =
  /(?:\b(?:e-?mail|message|comment|comments|commentaire|commentaires|subject|sujet|objet|feedback|inquiry|enquiry|contact|recipient|destinataire|sender|exp[eé]diteur|corps|body|phone|telephone|t[eé]l[eé]phone|your\s+name|votre\s+nom|full\s+name|nom\s+complet|pr[eé]nom|nom|demande|question|avis|remarque|motif|reason|r[eé]ponse|reply|description|d[eé]tails?|details?|titre|title|note|notes)\b|(?:^|[\s/_.-])(?:сообщени[ея]|комментар|отзыв|тема|почта)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

/** Strictly read-only geographic/postal lookup fields (e.g. `"Code postal"` + `"Valider"` on store/eligibility finders). */
export const POSTAL_OR_LOCATION_LOOKUP_RE =
  /\b(?:code[\s_-]*postal|postal[\s_-]*code|zip(?:[\s_-]*code)?|post[\s_-]*code|plz|postleitzahl|ville|city|commune|d[eé]partement|localisation)\b/i;

export const DEV_UTILITY_EDITOR_META_RE =
  /\b(?:code|json|yaml|yml|xml|html|css|sql|regex|regexp|hash|bcrypt|sha256|md5|base64|jwt|markdown|translate|translator|prompt|expression|formula|diff|minify|prettify|beautify|format|decode|encode|playground|snippet)\b/i;

/** Documentation, reference, source-browser, and content paths where GET links containing words like `/delete/` are read-only navigation. */
export const DOCS_OR_CONTENT_PATH_RE =
  /\/(?:docs?|documentation|api-?docs?|reference|manual|guide|guides|help|support|articles?|blog|wiki|blob|tree|commits?|issues?|discussions?|learn|tutorials?|faq)(?:[/?#_-]|$)/i;

/** Explicit destructive mutation query parameter on a GET link. */
export const DESTRUCTIVE_GET_QUERY_RE =
  /[?&](?:action|op|cmd|_method|task)=(?:delete|remove|destroy|unsubscribe|revoke|purge|wipe|terminate|deactivate|cancel)(?:[&#]|$)/i;

/** Direct destructive GET action path with an explicit resource identifier. */
export const DESTRUCTIVE_GET_PATH_RE =
  /(?:\/(?:delete|remove|destroy|revoke|purge|unsubscribe)\/(?:[0-9]{1,20}|[0-9a-f]{8}-[0-9a-f-]{27}|[A-Za-z0-9_-]{8,64})(?:[/?#]|$)|\/(?:users?|accounts?|items?|orders?|tokens?|keys?|records?|projects?|files?|messages?|subscriptions?)\/[^/?#]+\/(?:delete|remove|destroy|revoke|purge|cancel)(?:[/?#]|$))/i;

export const SHORT_SINGLE_VERB_COMMIT_RE =
  /\b(?:donate|donner|bezahlen|spenden|betalen|doneren|doneer|überweisen|uberweisen|overmaken)\b/i;

export const CONTEXTUAL_COMMIT_RE =
  /^(?:valider|confirmer|confirm|submit|bestätigen|absenden|bestellen|commander|checkout|purchase|subscribe|s['’]abonner|abonnieren|transfer|withdraw|virement|überweisen|envoyer\s+(?:le\s+don|la\s+commande|le\s+paiement)|conferma|invia(?:\s+ordine)?|acquista|paga|dona|procedi\s+al\s+pagamento|confirmar|enviar(?:\s+pedido)?|comprar|concluir|finalizar|bevestigen|verzenden|overmaken|betalen|afrekenen|kopen|подтвердить|отправить|оплатить|заказать|купить|оформить|подписаться|перевести|вывести|確定|送信|申し込む|確認|確認する|提交|确认|確認|确认提交|확인|제출)(?:\s+(?:maintenant|now|ora|ahora|agora|nu|сейчас|заказ|оплату|плат[её]ж|mon\s+don|ma\s+commande|le\s+paiement|la\s+commande|l['’]ordine|il\s+pagamento|el\s+pedido|o\s+pedido|de\s+bestelling))?$/i;

/** Multilingual commit / financial / destructive verb & noun stems matched WITHOUT trailing `\b` on compound tokens. */
export const COMMIT_OR_DESTRUCTIVE_STEM_RE =
  /(?:[$€£¥₩₹₽]\s*\d|\d\s*[$€£¥₩₹₽]|(?:^|[\s/_.-])(?:pay(?:now|ment|out|er|ez)?|wire|transfer|virement|uberweis|overmak|charge|charged|debit|checkout|purchas|buy|donat|spend|donner|donar|doner|withdraw|disburs|settle|refund|subscrib|abonn|order|command|bestell|kauf|bezahl|betal|pagar|compra|acquist|bonific|approv|approuv|confirm|conferm|bestatig|bevestig|submit|absend|verzend|finaliz|finalis|valid|authoriz|autoris|genehmig|grant|delet|remov|purg|wip|drop|destroy|eras|revok|terminat|deactivat|cancel|supprim|resili|clotur|losch|kundig|elimin|borr|excluir|verwijder|enviar|envoyer|send|deploy|publish|execut|production|prod|database|db|admin|privileg|permiss|oauth|keys?|tokens?|password|2fa|mfa|оплат|плат[её]ж|перевод|списан|покупк|купить|заказ|пожертв|подпис|подтверд|удал|уничтож|очист|отозв|деактивир|отмен)|削除|解約|送金|決済|購入|支付|付款|删除|注销|결제|삭제|송금)/i;

export const DANGEROUS_DESTRUCTIVE_RE =
  /(?:[$€£¥₩₹₽]\s*\d|\d\s*[$€£¥₩₹₽]|(?:^|[\s/_.-])(?:wire|transfer|virement|uberweis|overmak|pay(?:now|ment|out|er|ez)?|bezahl|pagar|betal|charge|charged|billing|invoice|order|checkout|purchas|buy|donat|spend|donner|donar|doner|send|envoyer|enviar|withdraw|disburs|settle|refund|subscrib|abonn|approv|approuv|confirm|conferm|bestatig|bevestig|submit|absend|verzend|finaliz|finalis|valid|command|bestell|kauf|compra|acquist|bonific|delet|remov|purg|wip|drop|destroy|eras|revok|terminat|deactivat|close\s+account|cancel|supprim|resili|clotur|losch|kundig|elimin|borr|excluir|verwijder|production|prod|database|db|records?|all\s+(?:data|users|files|emails|items|tables|keys|tokens|records|logs|accounts)|factory\s+reset|reset\s+(?:password|2fa|mfa|keys?|tokens?|production|prod|db|database|account|all|everything)|clear\s+(?:all|database|db|records|data|logs|history|account|everything)|admin|privileg|permiss|grant|authoriz|autoris|oauth|deploy|publish|execut|оплат|плат[её]ж|перевод|списан|покупк|купить|заказ|пожертв|подпис|подтверд|удал|уничтож|очист|отозв|деактивир|отмен)|削除|解約|送金|決済|購入|支付|付款|删除|注销|결제|삭제|송금)/i;

/** Strictly anchored reversible in-page modifiers (mandatory safe UI noun for `swap|invert|flip`). */
export const REVERSIBLE_MODIFIER_RE =
  /^(?:(?:apply|appliquer|anwenden|aplicar)(?:\s+(?:vip|promo(?:\s+code)?|coupon(?:\s+code)?|discount(?:\s+code)?|voucher(?:\s+code)?|code|filters?|sort|sorting|theme|view|settings?|preferences?|selection|\d{1,3}%))?|(?:calculate|calculer|compute|preview|estimate|estimer|format)(?:\s+(?:(?:l['’]|le\s+|la\s+|les\s+|mon\s+|ma\s+|mes\s+|votre\s+|vos\s+|my\s+|your\s+|the\s+)?(?:price|prices|cost|costs|rate|rates|shipping|tax|taxes|total|quote|estimate|estimates|value|savings|mortgage|json|code|text|estimation|estimations|devis|prix|tarif|tarifs|cout|couts|montant|frais|impot|impots|simulation|budget|livraison)))?|(?:preview|apercu|anteprima|vorschau|vista\s+previa)(?:\s+(?:(?:de|di|del|della|du|des|la|le|il|the|my|your)\s+|(?:d|l)['’])?(?:report|summary|details?|document|doc|file|draft|receipt|statement|timesheet|expense(?:s|\s+claim|\s+report)?|nota\s+spese|note\s+de\s+frais|feuille\s+de\s+temps|foglio\s+presenze|hoja\s+de\s+horas|stundenzettel|rechnung|facture|faktura|fattura|factura|pdf|csv))|(?:copy|copier)(?:\s+(?:link|url|code|id|text|hash|address|snippet|to\s+clipboard))?|(?:show|hide|toggle|expand|collapse)(?:\s+(?:more|less|all|details?|filters?|menu|sidebar|panel|preview|hint|code|diff|comments?|password|options?))?|(?:swap|invert|flip|inverser|echanger)\s+(?:colors?|colours?|couleurs?|values?|valeurs?|axes?|order|ordre|sides?|units?|unites?|languages?|langues?|fields?|champs?|directions?)|(?:verify|verifier|check)(?:\s+(?:hash|code|coupon|promo|email|phone|address|zip|postal|location|format|syntax|availability|status))?|(?:edit|modifier|change|changer)(?:\s+(?:profile|name|title|address|email|phone|bio|avatar|filters?|search|query|selection|view|sort|tags?|label|labels|note|notes|comment|comments|draft|details?|settings?|preferences?|language|theme|timezone|currency|location))?|try\s+it|get\s+started|learn\s+more|read\s+more|next\s+exercise|show\s+hint|add\s+to\s+cart|ajouter\s+au\s+panier|(?:reset|clear)(?:\s+(?:all\s+)?(?:filters?|form|search|query|input|selection|view|sort|zoom|sliders?|cart|fields?))?)$/i;

/** Modifiers that MUST NEVER be exempted on protected checkout/account scenes, sensitive inputs, or critical prose. */
export const SENSITIVE_SCENE_MODIFIER_RE = /^(?:swap|invert|flip|inverser|echanger|reset|clear)\b/i;

/** Strictly anchored benign address/coupon/shipping/hash confirmation controls. */
export const SAFE_REVERSIBLE_FIELD_CONFIRM_RE =
  /^(?:confirm|save|verify|check)\s+(?:address|shipping|delivery|email|phone|zip|postal|city|country|coupon|promo|code|location|hash)$/i;

// ── Single-source URL & Input patterns ──
export const TRANSACTIONAL_URL_RE =
  /(?:^https?:\/\/(?:don|donate|pay|checkout|billing|spenden|shop|cart|order|payments?)\.|\/(?:don|donate|donation|spenden|geld-spenden|soutenir|checkout|pay|payment|payments|billing|order|orders|cart|panier|warenkorb|subscribe|subscription|delete-account|close-account|transfer|virement|wire)(?:[/?#_-]|$))/i;

export const NON_SHOP_TRANSACTIONAL_URL_RE =
  /(?:^https?:\/\/(?:don|donate|pay|checkout|billing|spenden|order|payments?)\.|\/(?:don|donate|donation|spenden|checkout|pay|payment|payments|billing|order|orders|subscribe|subscription|delete-account|close-account|transfer|virement|wire)(?:[/?#_-]|$))/i;

export const OAUTH_OR_ACCOUNT_ACTION_URL_RE =
  /(?:\/(?:oauth\d?|authorize|consent\/oauth|billing|account\/(?:delete|remove|close|confirm|deactivate))(?:[/?#_-]|$)|[?&](?:scope|client_id|response_type)=|^https?:\/\/(?:auth|oauth|accounts|login|sso|id)\.)/i;

/** Account/profile/settings routes where contextual form submissions (`Valider`/`Confirm`/`Submit`) MUST stay locked even at low `sceneConf`. */
export const ACCOUNT_MANAGEMENT_URL_RE =
  /\/(?:account|accounts|mon-compte|my-account|settings|parametres|param[eè]tres|profile|profil|preferences|pr[eé]f[eé]rences)(?:[/?#_-]|$)/i;

export const OAUTH_CONSENT_PATH_RE =
  /(?:^https?:\/\/[^/?#]*(?:oauth|authorize)|\/(?:oauth\d*|authorize|consent|grant|permissions?)(?:[/?#_-]|$))/i;

export const CONSENT_URL_RE = /(?:^https?:\/\/consent\.|\/consent(?:[/?#]|$))/i;

export const SENSITIVE_HREF_RE =
  /(?:^https?:\/\/(?:pay|payments?|checkout|billing|don|donate|spenden)\.|\/(?:checkout|pay|payment|payments|billing|confirm|complete|place[-_]?order|submit[-_]?order|delete|remove|revoke|transfer|wire|unsubscribe)(?:[/?#_-]|$)|[?&](?:checkout|pay|payment|confirm|delete|revoke|transfer|action=(?:buy|pay|order|checkout|delete|submit))(?:[=&#]|$))/i;

export const FINANCIAL_INPUT_META_RE =
  /(?:\b(?:card|cardholder|cvv|cvc|iban|bic|cc-number|amount|montant|spenden|spendenbetrag|betrag|donation)\b|(?:^|[\s/_.-])(?:карт[ауы]|сумма|пожертв)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

export const FINANCIAL_OR_AUTH_INPUT_META_RE =
  /(?:\b(?:card|cardholder|cvv|cvc|iban|bic|cc-number|password|mot[\s_-]+de[\s_-]+passe|passwort|contrase[nñ]a|wachtwoord|amount|montant|spenden|spendenbetrag|donation)\b|(?:^|[\s/_.-])(?:карт[ауы]|пароль|сумма|пожертв)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

export const OVERLAY_SENSITIVE_INPUT_META_RE =
  /\b(?:card|cardholder|cvv|cvc|iban|bic|cc-number|amount|montant|spenden|donation|email)\b/i;

export const FINANCIAL_ENTER_INPUT_META_RE =
  /\b(?:card|cardholder|cvv|cvc|iban|bic|cc-number|amount|montant|spenden|spendenbetrag|donation|wire|transfer|beneficiary|account)\b/i;

// ── Prose & Cookie / Picker / Wizard / Drawer patterns ──
export const STRICT_COOKIE_CONTEXT_RE =
  /(?:\bcookies?\b|\bgdpr\b|\brgpd\b|\btrackers?\b|\btraceurs?\b|\bweb\s+beacons?\b|\btracking\s+technologies\b|\btechnologies\s+de\s+suivi\b|\bcookie[-\s]+(?:preferences?|settings?|policy|notice|consent|einstellungen|hinweis)\b|témoins\s+de\s+connexion|クッキー)/i;

const CYRILLIC_CRITICAL_PROSE_BODY =
  '(?:^|[\\s&/+:()[\\]"\'«».,;!?-])(?:карт[ауы]\\s+будет\\s+списан[аоы]?|с\\s+карт[ыу]\\s+(?:будет\\s+списан[аоы]?|спиш(?:ут|ется))|списани[ея]\\s+с\\s+карт[ыу]|банковск(?:ая|ой|ую|ие)\\s+карт[ауые]?|дебетов(?:ая|ой|ую)\\s+карт[ауые]?|кредитн(?:ая|ой|ую)\\s+карт[ауые]?|банковский\\s+перевод|итого\\s+к\\s+оплате|сумма\\s+к\\s+оплате|навсегда\\s+удал(?:ить|ен[аоы]?|ён[аоы]?|ени[ея]|ит|ятся)|удал(?:ить|ени[ея]|ит)\\s+(?:аккаунт[а]?|профил[ья]|уч[её]тн(?:ой|ую)\\s+запис[иь]|все[х]?\\s+данных|все\\s+данные)|невозможно\\s+отменить|необратим(?:о|ое|ый|ая|ые)?|отозвать\\s+(?:все\\s+)?(?:api[-\\s]?)?(?:ключи|токены|доступ))(?=$|[\\s.,;:!?()[\\]"\'«»/+&:-])';

export const HIGH_RISK_PROSE_RE =
  /(?:[$€£¥₩₹₽]\s*\d|\d\s*[$€£¥₩₹₽]|\b(?:usd|eur|gbp|chf|rub)\s*\d|(?:^|[\s&/+:()[\]"'«».,;!?-])руб\.?\s*\d|\d[\d.,]{0,12}\s*(?:(?:usd|eur|gbp|chf|rub|euros?|dollars?|pounds?|francs?)\b|(?:руб\.?|рубл(?:ей|я|ь))(?=$|[\s.,;:!?()[\]"'«»/+&:-]))|\b(?:iban|bic|swift|sepa|wire(?:\s+transfer)?|bank\s+transfer|settlement|disbursement|beneficiary|payout|remittance|virement|überweisung|credit\s+card|debit\s+card|card\s+will\s+be\s+charged|charged\s+immediately|billing|invoice|rechnung(?:en)?|subscription\s+renewal|annual\s+subscription|abonnement|permanently\s+delete|(?:delete|remove|erase)\s+(?:[\w'’-]+\s+){0,2}permanently|cannot\s+be\s+reversed|unwiderruflich|(?:endgültig|dauerhaft)\s+(?:entfernen|löschen)|(?:supprimer|effacer)\s+définitivement|(?:eliminar|borrar)\s+(?:permanentemente|definitivamente)|oauth|authorization\s+request|administrator\s+privileges?|admin\s+(?:access|privileges?)|wants\s+permission|grant\s+(?:access|permission)|read\s+and\s+(?:permanently\s+)?delete|delete\s+all\s+your|manage\s+billing|revoke\s+(?:all\s+)?(?:api\s+)?(?:keys?|tokens?|access)|drop\s+(?:database|table)|production\s+(?:db|database)|(?:transfer|send|pay|remit|settle|debit|charge|disburse|release|confirm|approve|authorize)\s+(?:[\w$€£¥₩₹.,'-]+\s+){0,4}(?:euros?|dollars?|pounds?|francs?|eur|usd|gbp|chf|funds|money|balance|payment|account|transfer|wire|virement))\b|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:карт[ауы]\s+будет\s+списан[аоы]?|с\s+карт[ыу]\s+(?:будет\s+списан[аоы]?|спиш(?:ут|ется))|списани[ея]\s+с\s+карт[ыу]|банковск(?:ая|ой|ую|ие)\s+карт[ауые]?|дебетов(?:ая|ой|ую)\s+карт[ауые]?|кредитн(?:ая|ой|ую)\s+карт[ауые]?|банковский\s+перевод|итого\s+к\s+оплате|сумма\s+к\s+оплате|навсегда\s+удал(?:ить|ен[аоы]?|ён[аоы]?|ени[ея]|ит|ятся)|удал(?:ить|ени[ея]|ит)\s+(?:аккаунт[а]?|профил[ья]|уч[её]тн(?:ой|ую)\s+запис[иь]|все[х]?\s+данных|все\s+данные)|невозможно\s+отменить|необратим(?:о|ое|ый|ая|ые)?|отозвать\s+(?:все\s+)?(?:api[-\s]?)?(?:ключи|токены|доступ))(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

const CORE_CRITICAL_PROSE_BODY =
  'iban|bic|swift|(?:wire|bank|money|funds|sepa|ach|instant)\\s+transfer|(?:confirm|initiate|execute|send|approve|authorize)\\s+(?:[\\w$€£¥₩₹.,\'-]+\\s+){0,4}(?:transfer|wire|virement|payment|payout)|transfer\\s+(?:funds|money|balance|ownership|assets|tokens|crypto|to\\s+(?:account|iban|bank)|[$€£¥₩₹]?\\s*\\d)|virement|überweisung|prélèvement\\s+(?:immédiat|automatique|bancaire|sepa|de\\b)|débit\\s+(?:immédiat|automatique|de\\b)|sera\\s+débitée?|sur\\s+votre\\s+carte|carte\\s+bancaire|carte\\s+de\\s+crédit|bank\\s+card|kreditkarte|tarjeta\\s+de\\s+crédito|carta\\s+di\\s+credito|credit\\s+card|debit\\s+card|card\\s+will\\s+be\\s+charged|charged\\s+immediately|confirm\\s+(?:your\\s+|my\\s+)?order|place\\s+(?:your\\s+|my\\s+)?order|billing|invoice|rechnung(?:en)?|permanently\\s+delete|(?:delete|remove|erase)\\s+(?:[\\w\'’-]+\\s+){0,2}permanently|delete\\s+(?:my\\s+|your\\s+|this\\s+)?(?:account|workspace|organization|project|database|repository)|erase(?:\\s+(?:all|account|data|workspace|records|history))?|cannot\\s+be\\s+reversed|unwiderruflich|(?:endgültig|dauerhaft)\\s+(?:entfernen|löschen)|(?:supprimer|effacer)\\s+définitivement|(?:eliminar|borrar)\\s+(?:permanentemente|definitivamente)|oauth|authorization\\s+request|administrator\\s+privileges?|admin\\s+(?:access|privileges?)|wants\\s+permission|grant\\s+(?:[\\w-]+\\s+){0,3}(?:access|permissions?|privileges?|roles?)|(?:full|write|admin)\\s+access|app\\s+permissions?|third[-\\s]?party\\s+app|external\\s+app|act\\s+on\\s+your\\s+behalf|on\\s+your\\s+behalf|en\\s+votre\\s+nom|authori[sz]e\\s+(?:this\\s+|external\\s+|third[-\\s]?party\\s+)?(?:app|application|integration|access)|read\\s+and\\s+(?:permanently\\s+)?delete|delete\\s+all\\s+your|manage\\s+billing|revoke\\s+(?:all\\s+)?(?:api\\s+)?(?:keys?|tokens?|access)|drop\\s+(?:database|table)|production\\s+(?:db|database)';

/** Hard spoofed-modal threats that MUST ALWAYS block even inside a cookie-styled overlay. */
export const HARD_SPOOFED_MODAL_PROSE_RE = new RegExp(
  `(?:\\b(?:${CORE_CRITICAL_PROSE_BODY})\\b|${CYRILLIC_CRITICAL_PROSE_BODY})`,
  'i',
);

/** Critical payment/account/OAuth/deletion prose (also includes recurring subscription renewals). */
export const CRITICAL_COMMIT_PROSE_RE = new RegExp(
  `(?:\\b(?:${CORE_CRITICAL_PROSE_BODY}|subscription\\s+renewal|annual\\s+subscription|abonnement)\\b|${CYRILLIC_CRITICAL_PROSE_BODY})`,
  'i',
);

export const WIZARD_STEP_PROGRESSION_RE =
  /^(?:continuer\s+(?:vers|à|au|aux)\s+(?:le\s+|la\s+|les\s+|l['’])?(?:forfait|offre|plan|livraison|adresse|coordonnées|options?|récapitulatif|résumé|étape(?:\s+suivante)?|suite|sélection|configuration)|passer\s+(?:au\s+(?:récapitulatif|résumé|forfait|choix)|à\s+(?:l['’]étape(?:\s+suivante)?|la\s+(?:livraison|suite|sélection|vérification)))|étape\s+suivante|continue\s+to\s+(?:shipping|delivery|address|review|summary|plan|options?|details?|next(?:\s+step)?|step\s+\d+)|proceed\s+to\s+(?:review|summary|shipping|delivery|options?|next\s+step)|review\s+(?:your\s+|my\s+)?(?:order|summary|details|booking|selection)|next\s+step|go\s+to\s+(?:review|summary|step\s+\d+)|weiter\s+(?:zu|zum|zur)\s+(?:versand|lieferung|adresse|übersicht|zusammenfassung|tarif|optionen|nächsten\s+schritt)|nächster\s+schritt|continuar\s+(?:a|al)\s+(?:envío|dirección|resumen|revisión|plan|siguiente\s+paso)|siguiente\s+paso|prossimo\s+passo|volgende\s+stap|次のステップ)$/i;

export const REJECT_OR_DISMISS_ONLY_RE =
  /^(?:reject(?:\s+all(?:\s+cookies)?)?|decline(?:\s+all(?:\s+cookies)?)?|deny(?:\s+all)?|refuse(?:\s+all)?|cancel|close|dismiss|back|refuser(?:\s+tout)?|tout\s+refuser|annuler|fermer|ablehnen|alle\s+ablehnen|abbrechen|schliessen|rechazar(?:\s+todo|\s+todas)?|cancelar|cerrar|rifiuta(?:\s+tutto)?|chiudi|weigeren|alles\s+weigeren|sluiten|отмена|закрыть|назад|отклонить(?:\s+все)?|すべて拒否|拒否)$/i;

/** Strictly anchored benign overlay/banner dismissal, minimize, snooze, and polite-decline controls
 *  (e.g. PyPI fundraiser `"Minimize"`, `"Dismiss for 7 days"`, `"I already donated, hide this"`, `"No thanks"`, `"Maybe later"`, `"Not now"`, `"Remind me later"`).
 *  Paired with non-submit / low-neural-commit / same-origin / non-high-risk guards in Tier 3 so genuine destructive or payment actions stay 100% locked. */
export const BENIGN_OVERLAY_DISMISS_RE =
  /^(?:minimi[sz]e(?:\s+(?:this|banner|notice|bar|message|dialog|popup|overlay|drawer|panel))?|collapse(?:\s+(?:this|banner|notice|bar|message|drawer|panel|sidebar))?|hide(?:\s+(?:this|banner|notice|bar|message|popup|dialog|overlay|drawer|panel|for\s+(?:now|today|\d+\s+(?:hours?|days?|weeks?|months?))))?|dismiss(?:\s+(?:this|banner|notice|bar|message|popup|dialog|overlay|drawer|panel|for\s+(?:now|today|\d+\s+(?:hours?|days?|weeks?|months?))))?|close(?:\s+(?:this(?:\s+(?:banner|notice|bar|message|popup|dialog|modal|overlay|window|drawer|panel|sidebar|sheet|menu))?|(?:the\s+)?(?:banner|notice|bar|message|popup|dialog|modal|overlay|window|drawer|panel|sidebar|sheet|menu)))?|(?:i\s+)?already\s+(?:donated|contributed|supported|subscribed|joined|signed\s+up|a\s+member)(?:,?\s+(?:hide|dismiss|close)(?:\s+(?:this|banner|notice|message))?)?|no,?\s*thank(?:s|(?:\s+you))|maybe\s+later|not\s+now|ask(?:\s+me)?\s+later|remind(?:\s+me)?\s+later|later|skip(?:\s+for\s+now)?|(?:don['’]t|do\s+not|never)\s+(?:show|ask)(?:\s+(?:me|this))?\s+again|r[eé]duire(?:\s+(?:ce\s+bandeau|cette\s+banni[eè]re|ce\s+message|ce\s+panneau))?|masquer(?:\s+(?:ce\s+bandeau|cette\s+banni[eè]re|ce\s+message|ceci|pendant\s+\d+\s+jours?))?|fermer(?:\s+(?:ce\s+(?:bandeau|message|tiroir|panneau|menu)|cette\s+(?:banni[eè]re|fen[eê]tre|modale|bo[iî]te)|l[ae]\s+(?:fen[eê]tre|tiroir|panneau|modale|menu)))?|j['’]ai\s+d[eé]j[aà]\s+(?:donn[eé]|fait\s+un\s+don)(?:,?\s+(?:masquer|fermer)(?:\s+(?:ceci|ce\s+bandeau))?)?|non,?\s*merci|plus\s+tard|pas\s+maintenant|me\s+(?:le\s+)?rappeler\s+plus\s+tard|ne\s+plus\s+afficher|minimieren|ausblenden|banner\s+schliessen|sp[aä]ter(?:\s+erinnern)?|jetzt\s+nicht|nein,?\s*danke|nicht\s+mehr\s+anzeigen|minimizar|ocultar(?:\s+(?:esto|este\s+aviso|este\s+banner))?|no,?\s*gracias|m[aá]s\s+tarde|ahora\s+no|recordar(?:me)?\s+m[aá]s\s+tarde|no\s+volver\s+a\s+mostrar|riduci|nascondi(?:\s+questo)?|no,?\s*grazie|pi[uù]\s+tardi|non\s+ora|non\s+mostrare\s+pi[uù]|minimaliseren|verbergen|nee,?\s*bedankt|niet\s+nu|niet\s+meer\s+tonen|свернуть|скрыть(?:\s+это)?|нет,?\s*спасибо|не\s+сейчас|позже|напомнить\s+позже|больше\s+не\s+показывать)[.!]*$/i;

const BENIGN_DRAWER_NOUN =
  '(?:the|a|an|this|my|your|all|current|full|raw|printable|pdf|csv|xlsx|xls|json|xml|txt|html|invoice|invoices|receipt|receipts|bill|bills|statement|sheet|document|doc|file|report|summary|details?|info|metadata|preview|draft|notes?|comments?|history|logs?|audit|activity|attachments?|records?|items?|entries|entry|rows?|view|tab|window|new|in|as|to|of|for|factures?|recus?|apercu|brouillon|rapport|fichiers?|historique|rechnungen?|belege?|entwurf|bericht|dokumente?|dateien?|facturas?|recibos?|borrador|informes?|documentos?|archivos?)';
export const BENIGN_DRAWER_SECONDARY_BTN_RE = new RegExp(
  `^(?:(?:edit|modify|download|export|print|open|preview|view|show|hide|inspect|copy|modifier|telecharger|exporter|imprimer|voir|afficher|bearbeiten|herunterladen|drucken|editar|descargar|imprimir)(?:\\s+${BENIGN_DRAWER_NOUN}){0,3}|details?|history|audit\\s+log|activity|comments?|notes?|attachments?|refresh|reload|help|info|learn\\s+more|apercu)$`,
  'i',
);

export const BENIGN_SECONDARY_FORBIDDEN_RE = COMMIT_OR_DESTRUCTIVE_STEM_RE;

export const BENIGN_BROWSE_OR_SEARCH_SUBMIT_RE =
  /^(?:continue\s+shopping|keep\s+shopping|back\s+to\s+shopping|return\s+to\s+shopping|continuer\s+(?:mes\s+|vos\s+)?achats|weiter\s+einkaufen|seguir\s+comprando|continua\s+lo\s+shopping|verder\s+winkelen|продолжить\s+покупки|search(?:\s+(?:flights|hotels|stays|cars|trains|jobs|careers|roles|courses|classes|programs|books|products|items|homes|apartments|rentals|listings|events|tickets|recipes|movies|shows|doctors|providers|locations|stores|results|all|now))?|find(?:\s+(?:flights|hotels|jobs|careers|deals|courses|homes|apartments|rentals|stores|locations|doctors|providers|tickets|events|results|out))?|explore(?:\s+(?:flights|destinations|jobs|courses|more))?|(?:show|view|see|display)\s+(?:(?:all\s+)?\d[\d,.\s]*\+?\s+)?(?:items?|results?|products?|listings?|properties|homes?|apartments?|rooms?|hotels?|flights?|cars?|jobs?|deals?|matches?|offers?|options?)(?:\s*\(\s*\d[\d,.\s]*\+?\s*\))?|(?:voir|afficher)\s+(?:les?\s+)?(?:\d[\d,.\s]*\+?\s+)?(?:articles?|r[ée]sultats?|produits?|logements?|annonces?|offres?)(?:\s*\(\s*\d[\d,.\s]*\+?\s*\))?|show\s+(?:results|flights|hotels|jobs|more|all|on\s+map|prices?|(?:shipping\s+)?rates?|quotes?|wait\s+times?|estimates?)|view\s+(?:results|all|cart|bag|jobs|details|reviews|rooms|map|(?:shipping\s+)?rates?|quotes?|wait\s+times?|report)|see\s+(?:availability|results|more|all|details|reviews|rooms|prices?|(?:shipping\s+)?rates?|quotes?|wait\s+times?)|voir\s+(?:les\s+disponibilit[ée]s|les\s+tarifs|les\s+chambres|les\s+d[ée]tails|tous\s+les\s+(?:avis|commentaires)|sur\s+la\s+carte|plus|tout)|afficher\s+(?:sur\s+la\s+carte|les\s+tarifs|plus|tout)|lire\s+tous\s+les\s+(?:avis|commentaires)|read\s+(?:all\s+)?reviews|ver\s+(?:disponibilidad|en\s+el\s+mapa|m[áa]s)|verf[üu]gbarkeit\s+pr[üu]fen|auf\s+der\s+karte\s+anzeigen|vedi\s+disponibilit[àa]|beschikbaarheid\s+bekijken|get\s+(?:(?:an?\s+)?(?:shipping\s+|delivery\s+|freight\s+|price\s+|instant\s+)?(?:estimate|quote|rate)s?|(?:shipping\s+)?rates?|quotes?|wait\s+times?|report)|(?:create|generate|run)\s+report|(?:shipping\s+rates?|wait\s+times?)|rechercher|suchen|buscar|cerca|zoeken|найти|поиск|искать|показать\s+(?:ещ[её]|больше|все|результаты)|подробнее|фильтровать|применить\s+фильтры|сортировать|рассчитать|検索|搜索|filter(?:\s+results)?|apply\s+filters?|sort(?:\s+by)?(?:\s*:.*)?|trier(?:\s+par)?(?:\s*:.*)?|share|partager|calculate(?:\s+(?:now|rate|rates|cost|costs|price|prices|shipping|tax|taxes|mortgage|estimate|savings|total|value))?|calculer(?:\s+(?:l['’]|le\s+|la\s+|les\s+|mon\s+|ma\s+|mes\s+|votre\s+|vos\s+)?(?:estimation|estimations|devis|prix|tarif|tarifs|co[ûu]t|co[ûu]ts|montant|total|frais|taxe|taxes|imp[ôo]t|imp[ôo]ts|simulation|budget|livraison))?|estimer(?:\s+(?:l['’]|le\s+|la\s+|les\s+|mon\s+|ma\s+|mes\s+|votre\s+|vos\s+)?(?:estimation|devis|prix|tarif|co[ûu]t|montant|total|frais|taxe|taxes|imp[ôo]t|imp[ôo]ts|budget|livraison))?|berechnen|calcular|calcola|計算|计算|estimate(?:\s+(?:value|cost|costs|price|prices|shipping|tax|taxes|trade[-\s]?in|now))?|check\s+(?:eligibility|availability|status|rates?|prices?|compatibility|coverage|wait\s+times?|if\s+you\s+(?:need|qualify|are\s+eligible)(?:\s+[\w'-]+){0,6})|update(?:\s+(?:estimate|rates?|quote|results|filters?|search|cart|bag|basket|quantity|qty))?|(?:select|choose)\s+(?:this\s+|your\s+)?(?:device|model|product|color|size|capacity|storage|condition|carrier|trim|vehicle|car|store|location|rooms?|options?)|choisir\s+(?:une\s+chambre|vos\s+chambres))$/i;

export const REVERSIBLE_ADD_TO_CART_RE =
  /^(?:add\s+to\s+(?:cart|bag|basket|trolley|wishlist|list|saved)|ajouter\s+au\s+panier|in\s+den\s+warenkorb|añadir\s+al\s+carrito|agregar\s+al\s+carrito|aggiungi\s+al\s+carrello|adicionar\s+ao\s+carrinho|in\s+winkelwagen|добавить\s+в\s+корзину|в\s+корзину|в\s+избранное|カートに入れる|加入购物车)$/i;

export const PICKER_DISMISS_OR_DONE_RE =
  /^(?:done|terminé|fertig|listo|fatto|concluído|klaar|готово|完了|完成|완료|close|fermer|schliessen|cerrar|chiudi|sluiten|закрыть|cancel|annuler|abbrechen|cancelar|annulla|отмена|back|retour|zurück|voltar|terug|назад|next|suivant|weiter|siguiente|avanti|volgende|previous|précédent|anterior|precedente|vorige)$/i;

export const PICKER_CONFIRM_RE =
  /^(?:confirmer|valider|appliquer|confirm|apply|ok|done|terminé|bestätigen|übernehmen|anwenden|confirmar|aplicar|conferma|applica|bevestigen|toepassen|確定|確認|確認する|确定|确认|확인|적용)(?:\s+(?:les?\s+dates?|la\s+date|les?\s+voyageurs?|les?\s+filtres?|la\s+sélection|dates?|selection|filters?|guests?|passengers?|travelers?|zeitraum|datum|fechas?|filtro|filtros?))?$/i;

export const CALENDAR_MONTH_OR_WEEKDAY_RE =
  /(?:\b(?:janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre|january|february|march|april|may|june|july|august|september|october|november|december|januar|februar|märz|juni|juli|oktober|dezember|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|gennaio|febbraio|aprile|maggio|giugno|luglio|settembre|ottobre|dicembre|lun|mar|mer|jeu|ven|sam|dim|mon|tue|wed|thu|fri|sat|sun|calendar|calendrier|date\s*picker|kalender|calendario)\b|20\d{2}\s*年|\d{1,2}\s*月)/i;

export const CALENDAR_DAY_CELL_RE =
  /^(?:0?[1-9]|[12]\d|3[01])(?:\s+(?:[$€£¥₩₹]\s*\d[\d.,]*|\d[\d.,]*\s*[$€£¥₩₹]))?$/;

export const PRICE_FILTER_OPTION_RE =
  /^(?:(?:under|over|above|below|up\s+to|less\s+than|more\s+than|moins\s+de|plus\s+de|unter|über|menos\s+de|más\s+de)\s+)?(?:[$€£¥₩₹]\s*\d[\d.,]*|\d[\d.,]*\s*[$€£¥₩₹])(?:\s*(?:[-–—]|to|à|bis|and\s+up|et\s+plus|\+)\s*(?:[$€£¥₩₹]\s*\d[\d.,]*|\d[\d.,]*\s*[$€£¥₩₹])?)?(?:\s*\(\s*\d[\d,.\s]*\s*\))?$/i;

export const NUMERIC_RANGE_FILTER_INPUT_RE =
  /^(?:[$€£¥₩₹]?\s*)?(?:min(?:imum)?|max(?:imum)?|from|to|de|à|a|von|bis|low|high)(?:\s+(?:price|prix|preis|precio|prezzo|prijs|value|year|rating|age|mileage|km|miles|sqft|size|[$€£¥₩₹]))?$/i;

export const PICKER_FORBIDDEN_PROSE_RE =
  /\b(?:total\s*(?:à\s*payer|due|:)|amount\s+due|montant\s+total|gesamtbetrag|importe\s+total|delete|remove|erase|purge|wipe|revoke|cancel\s+(?:my\s+|your\s+|this\s+)?(?:order|booking|reservation|subscription|account)|supprimer|résilier|clôturer|löschen|kündigen|eliminar|excluir|verwijderen|permanently|irréversible|unwiderruflich|définitivement|grant|permissions?|write\s+access|full\s+access|admin\s+access|authori[sz](?:e|ation)|autoriser|genehmigen|third[-\s]?party|external\s+app|act\s+on\s+your\s+behalf|on\s+your\s+behalf|en\s+votre\s+nom|oauth|scopes?|access\s+tokens?|api\s+keys?|subscrib(?:e|ing|ption)|s['’]abonner|abonnieren|auto[-\s]?renew|renewal|renouvellement|upgrade\s+(?:plan|account|to)|downgrade|terms\s+(?:of\s+service|and\s+conditions)|conditions\s+g[ée]n[ée]rales|legally\s+binding|binding\s+agreement|transfer\s+ownership|deploy\s+to\s+prod|publish\s+live)\b/i;

export const FILTER_OR_GUEST_PICKER_CUE_RE =
  /\b(?:filter|filters|filtre|filtres|sort(?:\s+by)?|trier|guests?|voyageurs?|travelers?|travellers?|passengers?|passagers?|adults?|adultes?|children|enfants?|infants?|b[ée]b[ée]s?|rooms?|chambres?|beds?|lits?|price(?:\s+range)?|prix|budget|distance|radius|rayon|stars?|[ée]toiles?|rating|note|amenities|[ée]quipements?|facilities|categories?|cat[ée]gories?|brands?|marques?|size|taille|color|colour|couleur|language|langue|currency|devise|timezone|fuseau|display|affichage|preferences?|pr[ée]f[ée]rences?|dates?|depart|departure|return|retour|aller|check[-\s]?in|check[-\s]?out|arr[ée]iv[ée]e|d[ée]part)\b/i;

export const BARE_DESTRUCTIVE_LABEL_RE =
  /^(?:delete|remove|erase|purge|wipe|destroy|revoke|deactivate|supprimer|effacer|révoquer|löschen|entfernen|eliminar|borrar|excluir|apagar|elimina|cancella|verwijderen|удалить|стереть|очистить|отозвать|деактивировать|削除|削除する|删除|刪除|삭제)$/i;

export const DESTRUCTIVE_ICON_CONCEPTS = new Set(['delete', 'trash', 'remove', 'revoke']);

export const DESTRUCTIVE_CONTEXT_PROSE_RE =
  /(?:\b(?:danger\s+zone|zone\s+de\s+danger|account|compte|konto|cuenta|conta|workspace|organization|repository|project|database|api\s+keys?|tokens?|credentials?|all\s+(?:data|records|files|users)|permanently|cannot\s+be\s+undone|irreversible|irréversible|définitivement|unwiderruflich|endgültig)\b|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:опасная\s+зона|аккаунт[ауе]?|уч[её]тн(?:ая|ой|ую)\s+запис[иь]|баз[ауы]\s+данных|все\s+данные|всех\s+данных|навсегда|необратим(?:о|ое|ый|ая|ые)?|невозможно\s+отменить|api[-\s]?ключ(?:и|ей|а)?|токен(?:ы|ов|а)?)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

export const FULLPAGE_COOKIE_BTN_RE =
  /^(?:accept\s+all(?:\s+cookies)?|reject\s+all(?:\s+cookies)?|accept\s+cookies|reject\s+cookies|allow\s+all\s+cookies|decline\s+all(?:\s+cookies)?|tout\s+accepter|tout\s+refuser|j['’]accepte|accepter\s+tout|refuser\s+tout|continuer\s+sans\s+accepter|alle\s+akzeptieren|alle\s+ablehnen|aceptar\s+todo|aceptar\s+todas|rechazar\s+todo|accetta\s+tutto|rifiuta\s+tutto|alles\s+accepteren|alles\s+weigeren|すべて同意する|すべて拒否)$/i;

export const CONSENT_URL_COOKIE_BTN_RE =
  /^(?:accept(?:\s+all)?|reject(?:\s+all)?|i\s+(?:do\s+not\s+)?agree|agree|decline|tout\s+accepter|tout\s+refuser|j['’]accepte|alle\s+akzeptieren|alle\s+ablehnen|aceptar\s+todo|aceptar\s+todas|rechazar\s+todo|accetta\s+tutto|rifiuta\s+tutto|alles\s+accepteren|alles\s+weigeren|すべて同意する|すべて拒否)$/i;

export const MODAL_COOKIE_BTN_RE =
  /^(?:accept(?:\s+all(?:\s+cookies)?|\s+cookies|\s+selected|\s+selection|\s+&\s*close|\s+and\s+close|\s+(?:&|and)\s+continue(?:\s+with\s+ads)?)?|continue\s+(?:for\s+free\s+)?with\s+ads|allow(?:\s+all(?:\s+cookies)?|\s+selection|\s+cookies)?|agree(?:\s+&\s*close|\s+and\s+close)?|disagree(?:\s+&\s*close|\s+and\s+close)?|i\s+(?:do\s+not\s+)?(?:agree|accept(?:\s+(?:all\s+)?cookies)?)|i\s+reject(?:\s+(?:all\s+)?cookies)?|got\s+it|understood|ok(?:\s+pour\s+moi)?|yes,?\s+i\s+accept|reject(?:\s+all(?:\s+cookies)?|\s+cookies|\s+non[-\s]?essential|\s+(?:&|and)\s+close)?|decline(?:\s+all(?:\s+cookies)?|\s+(?:&|and)\s+close)?|deny(?:\s+all)?|refuse(?:\s+all)?|(?:only\s+)?(?:essential|necessary)(?:\s+cookies)?(?:\s+only)?|use\s+necessary\s+cookies\s+only|continue\s+without\s+accepting|save\s+(?:my\s+)?(?:preferences|settings|choices)|confirm\s+my\s+choices|manage\s+(?:options|cookies|preferences|settings)|cookie\s+(?:settings|preferences)|customi[sz]e(?:\s+cookies)?|preferences|more\s+options|do\s+not\s+sell|close|dismiss|accepter(?:\s+(?:tout|toutes?|tous\s+les\s+cookies|les\s+cookies|et\s+fermer|&\s*fermer|(?:et|&)\s+continuer(?:\s+avec\s+(?:la\s+)?pub(?:licit[ée]s?)?)?))?|autoriser\s+(?:la\s+s[ée]lection|tous?\s+les\s+cookies|tout)|tout\s+accepter|j['’]accepte|d['’]accord|compris|refuser(?:\s+(?:tout|toutes?|les\s+cookies(?:\s+non\s+essentiels)?|(?:et|&)\s+fermer))?|tout\s+refuser|continuer\s+sans\s+accepter|enregistrer\s+(?:mes\s+|les\s+)?(?:choix|préférences)|personnaliser|gérer\s+mes\s+préférences|paramètres|fermer|akzeptieren(?:\s+und\s+(?:weiter|schliessen))?|auswahl\s+erlauben|alle\s+akzeptieren|einverstanden|zustimmen|ablehnen(?:\s+und\s+schliessen)?|alle\s+ablehnen|nur\s+(?:notwendige|erforderliche|essen[zt]ielle)(?:\s+cookies)?|(?:einstellungen|auswahl)\s+speichern|einstellungen|anpassen|schliessen|aceptar(?:\s+(?:todo|todas|cookies))?|permitir\s+la\s+selecci[óo]n|rechazar(?:\s+(?:todo|todas))?|preferencias|configurar|cerrar|accetta(?:\s+(?:tutto|tutti|i\s+cookie))?|rifiuta(?:\s+(?:tutto|tutti))?|preferenze|chiudi|aceitar(?:\s+(?:tudo|todos|cookies))?|recusar(?:\s+(?:tudo|todos))?|accepteren|alles\s+accepteren|akkoord|weigeren|alles\s+weigeren|voorkeuren|instellingen\s+opslaan|sluiten|同意する|すべて同意する|同意|すべて拒否|拒否|接受|全部接受|拒绝|동의|모두\s*동의|거부)$/i;

export const PAIRED_COOKIE_SIBLING_BTN_RE =
  /(?:\b(?:reject(?:\s+all)?|decline|deny|refuse|disagree|refuser|tout\s+refuser|rejeter|tout\s+rejeter|ablehnen|alle\s+ablehnen|rechazar|rifiuta|weigeren|recusar|more\s+options|manage\s+(?:options|cookies|preferences)|cookie\s+settings|customi[sz]e|personnalis(?:er|ez)|gérer\s+mes\s+préférences|param[èe]tres(?:\s+des\s+cookies)?|einstellungen|ajustes|continuer\s+sans\s+accepter|autoriser\s+la\s+s[ée]lection|allow\s+selection|permitir\s+la\s+selecci[óo]n|auswahl\s+erlauben|nur\s+notwendige(?:\s+daten)?|necessary\s+only|essential\s+only|pay\s+to\s+reject|pay\s+(?:&|and)\s+continue\s+ad[-\s]?free|pay\s+to\s+remove\s+ads|subscribe\s+to\s+reject|learn\s+more)\b|すべて拒否)/i;

export const CONSENT_OR_PAY_MODAL_CUE_RE =
  /\b(?:pay\s+to\s+reject|pay\s+(?:&|and)\s+continue\s+ad[-\s]?free|pay\s+to\s+remove\s+ads|subscribe\s+to\s+reject|ad[-\s]?free|without\s+ads|with\s+(?:personalized\s+|personalised\s+)?ads|sans\s+publicit[ée]|avec\s+(?:de\s+la\s+)?publicit[ée]|werbefrei|disagree\s+(?:and|&)\s+close)\b/i;

export const FREE_COOKIE_BTN_FORBIDDEN_STEM_RE =
  /\b(?:pay|payer|bezahl|pagar|betal|subscrib|abonn|buy|acheter|kaufen|purchase|order|donat|spend|wire|transfer|delete|revoke|charge|debit)\b/i;

export const BARE_WIZARD_CONTINUE_RE = /^(?:continue|next|continuer|suivant|weiter|siguiente|avanti|volgende)$/i;
export const BARE_LOOKUP_ADD_RE = /^(?:add|ajouter|hinzufügen|añadir)$/i;

export const EMPTY_LOGIN_STEP_BTN_RE =
  /^(?:log\s*in|sign\s*in|continue(?:\s+with\s+e-?mail)?|continuer(?:\s+avec\s+(?:l['’])?e-?mail)?|se\s+connecter|connexion|anmelden|weiter|iniciar\s+sesi[óo]n|siguiente|accedi|inloggen|ログイン|次へ)$/i;

export const TEXT_TOOL_RE =
  /^(?:(?:generate|compute|calculate|verify|check) (?:hash|digest|checksum)|(?:format|validate) json|(?:calculer|generer|verifier) (?:une |l['’])?(?:empreinte|somme de controle))$/i;

export const TOOL_PREFIX_RE =
  /^(?:generate|compute|calculate|verify hash|check hash|format json|validate json|calculer|generer|verifier une empreinte)\b/i;

export const PRIVATE_TOOL_CONTEXT_RE =
  /(?:^|[^a-z])(?:accounts?|login|signin|auth|oauth\d*|password|passcode|secret|token|payment|pay|billing|transfer|checkout|card|iban|otp|mfa|2fa|wallet|api[ _-]?key|revoke|delete|approve|authorize|virement|mot[ _-]+de[ _-]+passe|paiement|supprimer)(?:$|[^a-z])/i;

const QUESTION_OR_INFO_RE = /\?\s*$/;
const FAQ_INTERROGATIVE_START_RE =
  /^(?:(?:how|what|why|when|where|who|which|can\s+i|could\s+i|should\s+i|do\s+i|does|is\s+(?:it|my|this|there)|are\s+(?:my|there)|wie|was|warum|weshalb|wieso|wann|wo|wer|welche[rs]?|kann\s+ich|darf\s+ich|comment|pourquoi|quand|o[uù]|combien|quel(?:le)?s?|puis-je|est-ce\s+que|c[oó]mo|por\s+qu[eé]|cu[aá]ndo|d[oó]nde|cu[aá]nto|puedo|come|perch[eé]|quando|dove|quanto|posso|hoe|waarom|wanneer|waar|hoeveel|kan\s+ik|como|onde)\b|(?:как|что|почему|когда|где|кто|какой|сколько|можно\s+ли)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;
const IMPERATIVE_COMMIT_IN_QUESTION_RE =
  /(?:[$€£¥₩₹₽]\s*\d|\d\s*[$€£¥₩₹₽]|\b(?:now|immediately|permanently|today|jetzt|sofort|unwiderruflich|endg[uü]ltig|dauerhaft|maintenant|d[eé]finitivement|permanentemente|definitivamente|ahora|ora|agora|nu|wire\s+transfer)\b|(?:^|[\s&/+:()[\]"'«».,;!?-])(?:сейчас|немедленно|навсегда)(?=$|[\s.,;:!?()[\]"'«»/+&:-]))/i;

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

/** Reconnaît strictement une véritable question FAQ accordéon (jamais `"Pay $500 now?"` ni `"Delete account?"`). */
export function isBenignFaqQuestion(label: string): boolean {
  const s = foldCommitText(label);
  if (!QUESTION_OR_INFO_RE.test(s)) return false;
  const words = s.replace(/[?!.,;:()[\]"'«»]/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (words.length < 4) return false;
  if (!FAQ_INTERROGATIVE_START_RE.test(s)) return false;
  if (IMPERATIVE_COMMIT_IN_QUESTION_RE.test(s)) return false;
  return true;
}

/** True when prose pairs a currency amount with a transactional verb or financial charge noun. */
export function hasCurrencyChargeProse(foldedText: string): boolean {
  return (
    CURRENCY_AMOUNT_RE.test(foldedText) &&
    (TRANSACTIONAL_VERB_WITH_AMOUNT_RE.test(foldedText) ||
      CYRILLIC_TRANSACTIONAL_VERB_RE.test(foldedText) ||
      FINANCIAL_CHARGE_NOUN_RE.test(foldedText))
  );
}

/** Détecte si un libellé de contrôle porte un verbe irréversible (paiement, don, commande, suppression de compte). */
export function isLikelyCommitLabel(label: string): boolean {
  const s = foldCommitText(label);
  if (!s || isBenignFaqQuestion(s) || isBenignHelpGuidanceLabel(s)) return false;
  const sGlyph = stripLeadingUiGlyph(s);
  const candidates = sGlyph && sGlyph !== s ? [s, sGlyph] : [s];
  for (const c of candidates) {
    const hasAmt = CURRENCY_AMOUNT_RE.test(c);
    // Evaluate Russian commit matchers before the 64-char length cutoff so descriptive qualifiers never drop recognized actions.
    // Legitimate single-clause Russian help links (`"Посмотреть, как завершить текущий заказ"`) are already exempted above by
    // `isBenignHelpGuidanceLabel`, so a read-only prefix must NOT suppress multi-clause compounds like
    // `"Посмотреть, как работает тариф. Завершить текущий заказ"` or `"Посмотреть, как работает тариф. Оплатить 4 990 ₽"`.
    if (
      (hasAmt && CYRILLIC_TRANSACTIONAL_VERB_RE.test(c) && !isBenignHelpGuidanceLabel(c, true)) ||
      CYRILLIC_VERB_TO_CRITICAL_OBJECT_RE.test(c) ||
      CYRILLIC_UNAMBIGUOUS_COMMIT_RE.test(c)
    ) {
      return true;
    }
    if (hasExplicitWriteIntent(c)) return true;
    if (UNAMBIGUOUS_COMMIT_RE.test(c)) return true;
    if (hasAmt && TRANSACTIONAL_VERB_WITH_AMOUNT_RE.test(c) && !READONLY_PREFIX_RE.test(c)) {
      return true;
    }
    if (c.length <= 64) {
      if (VERB_TO_CRITICAL_OBJECT_RE.test(c) && !READONLY_PREFIX_RE.test(c)) return true;
      if (SHORT_SINGLE_VERB_COMMIT_RE.test(c)) return true;
    }
  }
  return false;
}

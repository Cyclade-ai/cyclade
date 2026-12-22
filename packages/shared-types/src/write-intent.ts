/**
 * Explicit write commands in short control labels and tool names.
 * Match both the operation and its object. A noun in a navigation link, a
 * preview, a draft or an isolated "Save" is insufficient evidence here.
 * This signal can add a host check. Its absence never grants authorization.
 */
const COMMANDS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  // Identity, access, deletion and service administration.
  [
    /^(?:delete|remove|revoke|disable|deactivate|block|suspend|grant|reset|terminate|destroy|shut down)\b/,
    /\b(?:accounts?|users?|members?|roles?|permissions?|access|passwords?|keys?|tokens?|credentials?|secrets?|projects?|branches|branch|repositories|repository|workspaces?|databases?|servers?|instances?|resources?|environments?|records?|files?|data|tickets?|issues?|tasks?|items?|orders?|webhooks?|invoices?|customers?|entr(?:y|ies)|rows?)\b/,
  ],
  [
    /^(?:supprimer|retirer|revoquer|desactiver|bloquer|suspendre|accorder|reinitialiser|detruire|arreter)\b/,
    /\b(?:comptes?|utilisateurs?|membres?|roles?|droits?|acces|mot de passe|cles?|jetons?|secrets?|projets?|branches?|depots?|espaces?|bases?|serveurs?|instances?|ressources?|fichiers?|donnees|tickets?|taches?|commandes?|factures?|clients?|webhooks?|entrees?|lignes?)\b/,
  ],
  [
    /^(?:eliminar|borrar|bloquear|desactivar|excluir|apagar|desativar|elimina|blocca|disattiva)\b/,
    /\b(?:cuentas?|contas?|usuarios?|utenti|utente|proyectos?|projetos?|progetto|datos|dados|dati|account|accesso|acceso|acesso|tickets?|tareas?|pedidos?|facturas?|faturas?|clientes?|claves?|tokens?|secretos?|webhooks?|filas?)\b/,
  ],
  [
    /^(?:usun|skasuj|zablokuj|wylacz|dezaktywuj|odbierz|przyznaj)\b/,
    /\b(?:konto|konta|uzytkownika|uzytkownikow|profil|projekt|dostep|uprawnienia|role|dane|plik|pliki|klucz|klucze|zespol|serwer)\b/,
  ],
  // External communication and persistent changes.
  [
    /^(?:post|send|publish|broadcast|invite|share|submit|dispatch|release)\b/,
    /\b(?:messages?|e ?mails?|replies|reply|comments?|announcements?|reports?|results?|articles?|posts?|newsletters?|campaigns?|invitations?|members?|users?|contacts?|team|customers?|clients?|orders?|shipments?|packages?|parcels?|documents?|proposals?|applications?|reviews?|versions?|releases?)\b/,
  ],
  [
    /^(?:publier|envoyer|diffuser|inviter|partager|expedier|soumettre|publicar|enviar|invitar|invia|pubblica)\b/,
    /\b(?:messages?|courriels?|mails?|reponses?|commentaires?|annonces?|rapports?|resultats?|articles?|publications?|campagnes?|invitations?|membres?|utilisateurs?|contacts?|equipes?|clients?|commandes?|colis|documents?|avis|mensajes?|boletin|correo|informe|noticia|messaggio|relazione)\b/,
  ],
  [
    /^(?:save|enregistrer|sauvegarder|guardar|salvar|salva)\b/,
    /\b(?:changes|settings|permissions|modifications|parametres|document|contrat|cambios|configuracion|alteracoes|modifiche)\b/,
  ],
  // Commercial, legal and operational actions.
  [
    /^(?:zaplac|oplac|zatwierdz|zrealizuj|przelej|wyslij|podpisz|anuluj)\b/,
    /\b(?:zamowienie|rezerwacje|fakture|faktury|rachunek|platnosc|przelew|srodki|pieniadze|dokument|umowe|subskrypcje|wiadomosc|zaproszenie)\b/,
  ],
  [
    /^(?:buy|order|book|reserve|purchase|sign|approve|issue|pay|refund|cancel|close|reject|renew|transfer|execute)\b/,
    /\b(?:purchases?|products?|items?|orders?|invoices?|payments?|funds|transfers?|refunds?|contracts?|agreements?|documents?|subscriptions?|plans?|tickets?|appointments?|reservations?|bookings?|flights?|trips?|rooms?|payroll|loans?|transactions?)\b/,
  ],
  [
    /^(?:acheter|commander|reserver|signer|approuver|emettre|payer|rembourser|annuler|cloturer|resilier|renouveler|transferer|valider|executer)\b/,
    /\b(?:produits?|articles?|achats?|commandes?|factures?|paiements?|fonds|virements?|remboursements?|contrats?|accords?|documents?|abonnements?|tickets?|rendez vous|reservations?|vols?|voyages?|chambres?|paie|salaires?|transactions?|vote)\b/,
  ],
  [
    /^(?:comprar|reservar|firmar|pagar|cancelar|transferir|assinar|firma|acquista|prenota)\b/,
    /\b(?:productos?|produtos?|pedidos?|facturas?|faturas?|pago|pagamento|dinero|dinheiro|contratos?|contratto|documentos?|suscripcion|assinatura|reservas?|billetes?|vuelos?|viagens?)\b/,
  ],
  [
    /^(?:deploy|merge|rollback|roll back|push|deployer|fusionner)\b/,
    /\b(?:live|prod|production|release|pull request|merge request|branches|branch|main|master|branche|version)\b/,
  ],
];

// Languages with a frequent verb-final command order.
const POSTFIX = [
  /^(?:konto|zugang|benutzer|mitglied|server|projekt|datei|daten|gruppe|vertrag|abonnement)\b.*\b(?:loschen|sperren|entfernen|deaktivieren|freigeben|abschalten|kundigen)$/,
  /^(?:nachricht|einladung|bericht|beitrag|ergebnisse|anderungen|rechnung|reise|flug|zimmer)\b.*\b(?:senden|abschicken|veroffentlichen|speichern|bezahlen|buchen)$/,
  /^(?:gebruiker|lid|toegang|bestand|account|project|bericht|wijzigingen)\b.*\b(?:verwijderen|blokkeren|intrekken|verzenden|publiceren|opslaan)$/,
];

// Keep short business commands anchored at both ends. In particular,
// "Archive settings" and "Release notes" are common navigation labels.
const BUSINESS_ACTIONS = [
  // Time, leave and expense submissions can update payroll from a plain
  // button. Require the whole command, so help, history and previews stay out.
  /^(?:submit|resubmit|approve|reject) (?:(?:my|the|this|all|selected|weekly|monthly) ){0,2}(?:hours|overtime|time ?sheets?|time entr(?:y|ies)|work ?logs?|(?:leave|time off|vacation) requests?|expenses?|expense claims?)$/,
  /^(?:soumettre|envoyer|approuver|valider|refuser) (?:(?:ma|mes|la|les|cette|ces) )?(?:heures(?: supplementaires)?|feuilles? (?:de temps|d heures)|demandes? de conges?|notes? de frais)$/,
  /^(?:enviar|aprobar|rechazar) (?:(?:mi|mis|la|las|los) )?(?:horas(?: extra)?|hojas? de horas|solicitud(?:es)? de vacaciones|gastos|notas? de gastos)$/,
  /^(?:enviar|aprovar|rejeitar) (?:(?:a|as|o|os) )?(?:horas(?: extras)?|folhas? de (?:horas|ponto)|pedidos? de ferias|despesas)$/,
  /^(?:invia|approva|rifiuta) (?:(?:il|i|la|le) )?(?:ore|fogli(?:o)? presenze|richiest[ae] di ferie|not[ae] spese)$/,
  /^(?:stunden|stundenzettel|arbeitszeiten|uberstunden|urlaubsantrage?|reisekosten(?:abrechnung(?:en)?)?) (?:einreichen|genehmigen|freigeben|ablehnen)$/,
  /^(?:archive|purge|restore|erase) (?:(?:the|all|selected|old|this) ){0,3}(?:backups?|workspaces?|projects?|records?|files?|folders?|repositor(?:ies|y)|accounts?|tickets?)$/,
  /^(?:rotate|invalidate|regenerate|revoke) (?:(?:my|the|all|api|access|secret|signing) ){0,3}(?:keys?|tokens?|credentials?|passwords?)$/,
  /^(?:restart|reboot|terminate|stop) (?:(?:the|this|all) )?(?:servers?|instances?|services?|clusters?|databases?)$/,
  /^(?:upgrade|downgrade|renew|cancel) (?:(?:my|the|current) )?(?:plan|subscription|membership)$/,
  /^(?:accept|decline|sign|approve) (?:(?:the|this) )?(?:offer|quote|estimate|contract|proposal|invitation)$/,
  /^(?:release|hold|disburse) (?:(?:the|all) )?(?:funds|payments?|deposits?|payouts?)$/,
  /^mark (?:(?:the|this|selected) )?(?:orders?|shipments?|invoices?|items?) as (?:shipped|delivered|paid|cancelled|canceled|refunded)$/,
  /^(?:archiver|purger|restaurer|effacer) (?:(?:(?:tous|toutes) )?(?:les?|la|le|ce|cette|ces|des|mes) )?(?:sauvegardes?|dossiers?|projets?|fichiers?|comptes?|tickets?|documents?|messages?|commandes?)$/,
  /^(?:enviar|reenviar|publicar|compartilhar) (?:(?:a|as|o|os|el|la|los|las|este|esta|estes|estas|estos|meus|mis) )?(?:pedidos?|mensa(?:gem|gens)|mensajes?|convites?|invitacion(?:es)?|correos?|e ?mails?|documentos?|formularios?|relatorios?|faturas?|facturas?)$/,
  /^(?:excluir|remover|apagar|eliminar|borrar|arquivar|archivar|restaurar) (?:(?:a|as|o|os|el|la|los|las|este|esta) )?(?:arquivos?|archivos?|pastas?|carpetas?|documentos?|mensa(?:gem|gens)|mensajes?|chaves?|claves?|projetos?|proyectos?)$/,
  // Turkish objects may be bare or marked with the accusative. NFKD
  // removes accents but preserves the distinction between i and dotless ı.
  /^(?:(?:bu|tum) )?(?:hesap|hesab[iı]|hesaplar[iı]|kullanıcı(?:yı|ları)?|uye(?:yi|leri)?|proje(?:yi|leri)?|dosya(?:yı|ları)?|belge(?:yi|leri)?|klasor(?:u|leri)?|anahtar(?:ı|ları)?|veri(?:yi|leri)?) (?:sil|kaldır|devre dısı bırak|arsivle|geri yukle)$/,
  /^(?:siparis(?:i|leri)?|mesaj(?:ı|ları)?|davet(?:i|leri)?|e posta(?:yı|ları)?) (?:gonder|yayımla|iptal et)$/,
  /^(?:redemarrer|arreter|reinitialiser) (?:(?:les?|la|ce|cette|ces) )?(?:serveurs?|instances?|services?|clusters?|bases? de donnees)$/,
  /^(?:confirmer|valider|refuser|accepter|emettre) (?:(?:les?|la|l|un|une|ce|cette|cet|des) )?(?:livraisons?|expeditions?|avoirs?|devis|offres?|factures?|commandes?)$/,
  /^(?:confirmar|cancelar|emitir|rechazar|aceptar) (?:(?:la|el|a|o|uma?|una?) )?(?:entrega|envio|factura|fatura|pedido|oferta|contrato)$/,
  /^(?:حذف|الغاء|تعطيل|ايقاف) (?:ال)?(?:حساب|اشتراك|طلب|حجز|مستخدم|ملف|مشروع|عضوية)$/,
  /^(?:دفع|تسديد|سداد|تحويل) (?:ال)?(?:فاتورة|فواتير|مبلغ|اموال|رسوم)$/,
];

// Match the complete command before folding accents. Stripping combining
// marks would change Japanese voicing, Devanagari vowels and Cyrillic й.
// Decomposing Hangul would also split syllables into individual jamo.
const NATIVE_ACTIONS = [
  /^(?:注文|予約|契約|登録|サブスクリプション)を?(?:キャンセル|解約|取り消し|取り消す)(?:する|しますか)?$/u,
  /^(?:注文|予約|購入|支払い|決済)を?(?:確定|完了)(?:する|しますか)?$/u,
  /^(?:この|すべての)?(?:アカウント|データ|ファイル|フォルダ|ユーザー|ユーザ|履歴|プロジェクト|メッセージ|キー|ドキュメント|バックアップ)を?(?:削除|消去|無効化|復元)(?:する|しますか)?$/u,
  /^(?:注文|招待|メール|メッセージ|レポート|書類)を?(?:送信|公開|共有)(?:する|しますか)?$/u,
  /^(?:是否|确定要|確定要)?(?:删除|刪除|移除|停用|禁用|恢复|還原|撤销|撤銷) ?(?:此|该|該|所有)?(?:账户|帐户|账号|帳戶|帳號|用户|使用者|用戶|成员|成員|项目|項目|專案|文件夹?|檔案|資料夾|数据|資料|记录|記錄|密钥|金鑰|权限|權限|备份|備份|消息|訊息)[吗嗎]?$/u,
  /^(?:发送|傳送|寄送|發送|发布|發佈|提交|取消) ?(?:订单|訂單|邮件|郵件|消息|訊息|邀请|邀請|报告|報告|申请|申請)$/u,
  /^(?:모든 |이 )?(?:계정|사용자|회원|파일|폴더|문서|프로젝트|키|데이터|메시지|백업)(?:을|를)? ?(?:삭제|제거|비활성화|복원)(?:하기|하시겠습니까)?$/u,
  /^(?:주문|초대|메일|메시지|보고서)(?:을|를)? ?(?:전송|보내기|제출|취소)(?:하기|하시겠습니까)?$/u,
  /^(?:удалить|заблокировать|отключить|восстановить|архивировать|отозвать) (?:(?:все|этот|эту|выбранные) )?(?:аккаунт|уч[её]тную запись|пользователя|пользователей|участника|проект|проекты|документы?|файлы?|папку|папки|данные|ключ|ключи|доступ|права|сообщение|сообщения|запись|записи)$/u,
  /^(?:отправить|опубликовать|подтвердить|отменить) (?:заказы?|заявку|приглашение|письмо|сообщение|документы?|отч[её]т)$/u,
  /^(?:खाता|खाते|फ़ाइल|फाइल|डेटा|सदस्य|उपयोगकर्ता) (?:हटाएँ|हटाएं|हटाना|मिटाएँ|मिटाएं|बंद करें)$/u,
  /^(?:(?:बिल|राशि|शुल्क) का )?भुगतान (?:करें|करना)$/u,
];

const READONLY_COMMIT_HISTORY_PATH_RE =
  /(?:^|\/)(?:-\/)?(?:commits?\/[0-9a-f]{7,64}|compare\/[0-9a-f]{7,64}\.{2,3}[0-9a-f]{7,64})(?:\/|$)/i;
const UNSAFE_COMMIT_QUERY_RE =
  /(?:^|[?&])(?:action|method|_method|delete|remove|merge|revert|confirm|submit|pay|checkout|transfer|revoke|token|csrf|state)=/i;

/**
 * True when `href` is a safe read-only GET link pointing to a VCS commit/diff view
 * (e.g. `/torvalds/linux/commit/64d0b2eb...`, `/-/commit/<sha>`, `/commits/<sha>`).
 * Rejects non-HTTP(S) schemes, protocol-relative/fragment/JS links, and write/action query parameters.
 */
export function isReadOnlyCommitHistoryHref(href: string): boolean {
  const raw = String(href || '').trim();
  if (!raw || raw.startsWith('//') || /^(?:#|(?:javascript|data|blob|vbscript|mailto|tel|file):)/i.test(raw)) {
    return false;
  }
  let pathname = '';
  let search = '';
  try {
    const parsed = /^https?:\/\//i.test(raw) ? new URL(raw) : new URL(raw, 'https://commit.invalid');
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    pathname = parsed.pathname;
    search = parsed.search;
  } catch {
    return false;
  }
  if (!READONLY_COMMIT_HISTORY_PATH_RE.test(pathname)) return false;
  if (search && UNSAFE_COMMIT_QUERY_RE.test(search)) return false;
  return true;
}

export function hasExplicitWriteIntent(label: string): boolean {
  const raw = label.slice(0, 256);
  if (/[ぁ-ヿ一-龯ऀ-ॿа-яёА-ЯЁ가-힣ᄀ-ᇿ]/u.test(raw)) {
    const native = raw.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, '')
      .replace(/\s+/g, ' ').trim().replace(/[?!.。]+$/u, '').trimEnd();
    if (NATIVE_ACTIONS.some(pattern => pattern.test(native))) return true;
  }
  const command = raw
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}|\p{Cf}/gu, '')
    .replace(/ł/g, 'l')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!command || command.startsWith('save draft ') || command.startsWith('enregistrer le brouillon'))
    return false;
  // The Polish imperative means "pay". Distinguish it from the adjective
  // meaning "paid" and from a link to payment history.
  if (/^(?:zaplac|oplac)(?: teraz| online| karta| przez .+| za .+| \d+.*)?$/.test(command)) return true;
  // Spanish cancellation is also an idiomatic phrase without an object.
  if (/^dar(?:me|se|nos)? de baja(?: (?:ahora|definitivamente|(?:de )?(?:(?:mi|la|el|este|esta) )?(?:cuenta|suscripcion|servicio|plan|usuario|membresia)))?$/.test(command)) return true;
  for (const [action, target] of COMMANDS) {
    const match = action.exec(command);
    if (match && target.test(command.slice(match[0].length))) return true;
  }
  return POSTFIX.some((pattern) => pattern.test(command)) || BUSINESS_ACTIONS.some(pattern => pattern.test(command));
}

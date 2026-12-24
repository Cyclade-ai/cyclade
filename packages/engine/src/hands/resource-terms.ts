// Short command vocabulary. Each row has language, position of the verb,
// direct verbs, additional dialog verbs, qualifiers and complete object names.
// Reviewed verbs had at least four distinct positive examples and at least
// four times as many recorded writes as reads. See docs/SESSION_VALIDATION.md.
export const commandData: readonly (readonly [string, string, string, string, string, string])[] = [
  [
    "de",
    "last",
    "archivieren,deaktivieren,einladen,entfernen,löschen,senden,speichern,widerrufen,wiederherstellen",
    "bestätigen,erstellen,hinzufügen",
    "den,die,das,diese,diesen,dieses,alle,neue,neuen,neues",
    "konto,konten,benutzer,benutzerkonto,nutzer,gruppe,gruppen,mitglied,mitglieder,rolle,rollen," +
    "zugang,zugriff,berechtigung,berechtigungen,anmeldedaten,passwort,richtlinie,sitzung,sitzungen," +
    "token,schlüssel,api-schlüssel,zugriffstoken,backup,sicherung,datei,dateien,ordner,dokument," +
    "dokumente,datensatz,datenbank,repository,dashboard,projekt,projekte,arbeitsbereich,server," +
    "dienst,ressource,organisation,team,kontakt,kunde,client,profil,nachricht,nachrichten,kommentar," +
    "bericht,einladung,einladungen,e-mail,bestellung,bestellungen,auftrag,rechnung,zahlung,vertrag," +
    "abonnement,lizenz,änderungen,einstellungen,konfiguration,plugin",
  ],
  [
    "en",
    "first",
    "archive,delete,disable,enable,remove,restore,revoke,save,send",
    "add,confirm,create",
    "the,this,my,our,new,a,an,all,selected",
    "account,accounts,user,users,group,groups,member,members,role,roles,access,permission," +
    "permissions,credential,credentials,password,policy,policies,session,sessions,token,tokens,key," +
    "keys,api key,access token,backup,backups,file,files,folder,folders,document,documents,record," +
    "records,database,repository,dashboard,project,projects,workspace,server,service,resource," +
    "resources,organization,team,teams,contact,contacts,customer,client,clients,profile,message," +
    "messages,comment,comments,report,invitation,invitations,email,order,orders,invoice,invoices," +
    "payment,payments,contract,subscription,license,changes,settings,configuration,plugin,plugins," +
    "revision",
  ],
  [
    "es",
    "first",
    "archivar,desactivar,eliminar,enviar,guardar,habilitar,invitar,quitar,restaurar,revocar",
    "agregar,confirmar,crear",
    "el,la,los,las,este,esta,un,una,mi,mis,todos los,todas las",
    "cuenta,cuentas,usuario,usuarios,grupo,grupos,miembro,miembros,rol,roles,acceso,permiso," +
    "permisos,credenciales,contraseña,política,sesión,sesiones,token,tokens,clave,claves," +
    "clave de api,copia de seguridad,archivo,archivos,carpeta,carpetas,documento,documentos," +
    "registro,base de datos,repositorio,panel de control,proyecto,proyectos,espacio de trabajo," +
    "servidor,servicio,recurso,organización,equipo,contacto,cliente,perfil,mensaje,mensajes," +
    "comentario,informe,invitación,invitaciones,correo electrónico,pedido,pedidos,factura,pago," +
    "contrato,suscripción,licencia,cambios,ajustes,configuración,complemento",
  ],
  [
    "fi",
    "first",
    "arkistoi,kutsu,lähetä,palauta,poista,tallenna",
    "lisää,luo,vahvista",
    "uusi,kaikki",
    "tili,käyttäjä,käyttäjät,ryhmä,ryhmät,jäsen,jäsenet,rooli,roolit,käyttöoikeus,oikeudet,salasana," +
    "istunto,avain,avaimet,varmuuskopio,tiedosto,tiedostot,kansio,kansiot,asiakirja,tietokanta," +
    "projekti,palvelin,palvelu,organisaatio,tiimi,asiakas,profiili,viesti,viestit,kommentti," +
    "raportti,kutsu,sähköposti,tilaus,lasku,maksu,sopimus,lisenssi,muutokset,asetukset",
  ],
  [
    "fr",
    "first",
    "activer,archiver,désactiver,enregistrer,envoyer,publier,restaurer,retirer,révoquer,supprimer",
    "ajouter,confirmer,créer",
    "le,la,les,l',ce,cet,cette,ces,un,une,des,mon,ma,mes,tous les,toutes les",
    "compte,comptes,utilisateur,utilisateurs,groupe,groupes,membre,membres,rôle,rôles,accès," +
    "autorisation,autorisations,droits,identifiants,mot de passe,politique,session,sessions,jeton," +
    "jetons,clé,clés,clé api,jeton d’accès,sauvegarde,sauvegardes,fichier,fichiers,dossier,dossiers," +
    "document,documents,enregistrement,base de données,dépôt,tableau de bord,projet,projets," +
    "espace de travail,serveur,service,ressource,organisation,équipe,contact,client,clients,profil," +
    "message,messages,commentaire,rapport,invitation,invitations,e-mail,commande,commandes,facture," +
    "factures,paiement,contrat,abonnement,licence,modifications,paramètres,configuration,extension," +
    "révision",
  ],
  [
    "it",
    "first",
    "archivia,disattiva,elimina,invia,invita,revoca,rimuovi,ripristina,salva",
    "aggiungi,conferma,crea",
    "il,lo,i,gli,la,le,l',un,una,questo,questa",
    "account,utente,utenti,gruppo,gruppi,membro,membri,ruolo,ruoli,accesso,permesso,permessi," +
    "autorizzazioni,credenziali,password,criterio,sessione,sessioni,token,chiave,chiavi,chiave api," +
    "backup,file,cartella,cartelle,documento,documenti,record,database,repository,progetto,progetti," +
    "server,servizio,risorsa,organizzazione,team,contatto,cliente,profilo,messaggio,messaggi," +
    "commento,rapporto,invito,inviti,e-mail,ordine,ordini,fattura,pagamento,contratto,abbonamento," +
    "licenza,modifiche,impostazioni,configurazione,plugin",
  ],
  [
    "ja",
    "last",
    "アーカイブ,保存,削除,復元,無効化,送信",
    "作成,追加",
    "この,すべての,新しい",
    "アカウント,ユーザー,ユーザ,グループ,メンバー,ロール,役割,アクセス,権限,認証情報,パスワード,ポリシー,セッション,トークン,キー,apiキー,バックアップ,ファイル,フォルダ," +
    "フォルダー,文書,ドキュメント,データベース,ダッシュボード,プロジェクト,ワークスペース,サーバー,サービス,リソース,組織,チーム,連絡先,顧客,クライアント,プロフィール,メッセージ," +
    "コメント,レポート,招待,招待状,メール,注文,請求書,支払い,契約,サブスクリプション,ライセンス,変更,設定,プラグイン",
  ],
  [
    "ko",
    "last",
    "보내기,비활성화,삭제,저장,제거",
    "만들기,생성,추가,추가하기",
    "모든,새,이",
    "계정,사용자,그룹,회원,구성원,역할,액세스,권한,비밀번호,암호,정책,세션,토큰,키,백업,파일,폴더,문서,데이터베이스,대시보드,프로젝트,서버,서비스,리소스,조직,팀,고객," +
    "클라이언트,프로필,메시지,댓글,보고서,초대,이메일,주문,청구서,결제,계약,구독,라이선스,변경 사항,설정,플러그인",
  ],
  [
    "nl",
    "last",
    "archiveren,bewaren,inschakelen,intrekken,uitschakelen,verwijderen,verzenden",
    "aanmaken,toevoegen",
    "de,het,een,deze,dit,alle,nieuwe",
    "account,accounts,gebruiker,gebruikers,groep,groepen,lid,leden,rol,rollen,toegang,machtiging," +
    "machtigingen,rechten,wachtwoord,beleid,sessie,sessies,token,sleutel,sleutels,api-sleutel," +
    "back-up,bestand,bestanden,map,mappen,document,documenten,database,dashboard,project,werkruimte," +
    "server,service,organisatie,team,klant,profiel,bericht,berichten,opmerking,rapport,uitnodiging," +
    "e-mail,bestelling,factuur,betaling,contract,abonnement,licentie,wijzigingen,instellingen," +
    "configuratie,plug-in",
  ],
  [
    "pl",
    "first",
    "odwołaj,przywróć,usuń,wyłącz,wyślij,włącz,zapisz",
    "dodaj,potwierdź,utwórz",
    "ten,tę,to,wszystkie,nowy,nowe",
    "konto,konta,użytkownika,użytkowników,grupę,grupy,członka,członków,rolę,role,dostęp,uprawnienia," +
    "hasło,politykę,sesję,sesje,token,klucz,klucze,klucz api,kopię zapasową,plik,pliki,folder," +
    "foldery,dokument,dokumenty,bazę danych,projekt,serwer,usługę,organizację,zespół,klienta,profil," +
    "wiadomość,wiadomości,komentarz,raport,zaproszenie,zaproszenia,zamówienie,zamówienia,fakturę," +
    "płatność,umowę,subskrypcję,licencję,zmiany,ustawienia,konfigurację,wtyczkę",
  ],
  [
    "pt",
    "first",
    "arquivar,ativar,convidar,desativar,enviar,excluir,remover,revogar,salvar",
    "adicionar,confirmar,criar",
    "o,a,os,as,este,esta,um,uma,meu,minha,todos os,todas as",
    "conta,contas,usuário,usuários,utilizador,grupo,grupos,membro,membros,função,funções,papel," +
    "acesso,permissão,permissões,credenciais,senha,política,sessão,sessões,token,tokens,chave," +
    "chaves,chave de api,backup,arquivo,arquivos,pasta,pastas,documento,documentos,registro," +
    "banco de dados,repositório,painel,projeto,projetos,espaço de trabalho,servidor,serviço,recurso," +
    "organização,equipe,contato,cliente,perfil,mensagem,mensagens,comentário,relatório,convite," +
    "convites,e-mail,pedido,pedidos,fatura,pagamento,contrato,assinatura,licença,alterações," +
    "configurações,configuração,plugin",
  ],
  [
    "ru",
    "first",
    "архивировать,включить,отключить,отправить,сохранить,удалить",
    "добавить,создать",
    "этот,эту,это,все,новый,новую",
    "аккаунт,учётную запись,учетную запись,пользователя,пользователей,группу,группы,участника,роль," +
    "роли,доступ,право,права,разрешение,разрешения,пароль,политику,сеанс,сеансы,сессию,токен,ключ," +
    "ключи,резервную копию,файл,файлы,папку,папки,документ,документы,запись,базу данных,проект," +
    "сервер,службу,ресурс,организацию,команду,клиента,профиль,сообщение,сообщения,комментарий,отчёт," +
    "приглашение,приглашения,письмо,заказ,счёт,платёж,договор,подписку,лицензию,изменения,настройки," +
    "конфигурацию,плагин",
  ],
  [
    "sv",
    "first",
    "aktivera,arkivera,bjud in,inaktivera,radera,skicka,spara,ta bort,återkalla",
    "lägg till,skapa",
    "en,ett,alla,detta,denna,ny,nytt",
    "konto,kontot,användare,användaren,grupp,gruppen,grupper,medlem,medlemmar,roll,rollen,roller," +
    "åtkomst,behörighet,behörigheter,lösenord,policy,session,sessioner,token,nyckel,nycklar," +
    "api-nyckel,säkerhetskopia,fil,filen,filer,mapp,mappen,mappar,dokument,databas,projekt,server," +
    "tjänst,resurs,organisation,team,klient,profil,meddelande,meddelanden,kommentar,rapport," +
    "inbjudan,e-post,beställning,order,faktura,betalning,avtal,prenumeration,licens,ändringar," +
    "inställningar,konfiguration",
  ],
  [
    "tr",
    "last",
    "arşivden çıkar,arşivle,davet edin,gönder,kaldır,kaydet,sil,sıfırla",
    "ekle,oluştur",
    "bu,tüm,yeni",
    "hesap,hesabı,kullanıcı,kullanıcıyı,kullanıcıları,grup,grubu,grupları,üyeyi,rol,rolü,erişimi," +
    "izinleri,şifreyi,parolayı,oturumu,anahtar,anahtarı,yedek,dosya,dosyayı,klasör,klasörü,belge," +
    "belgeyi,kayıt,projeyi,proje,sunucu,sunucuyu,hizmeti,kuruluşu,ekibi,müşteriyi,profil,profili," +
    "mesaj,mesajı,rapor,davet,davetiyeyi,e-posta,sipariş,siparişi,fatura,ödeme,sözleşme,aboneliği," +
    "değişiklikleri,ayarları",
  ],
  [
    "vi",
    "first",
    "bật,gỡ bỏ,gửi,lưu,lưu trữ,thu hồi,tắt,xóa",
    "thêm,tạo,xác nhận",
    "các,tất cả",
    "tài khoản,người dùng,nhóm,thành viên,vai trò,quyền truy cập,quyền,mật khẩu,phiên,khóa," +
    "bản sao lưu,tệp,tập tin,thư mục,tài liệu,bản ghi,cơ sở dữ liệu,dự án,máy chủ,dịch vụ,tổ chức," +
    "khách hàng,hồ sơ,tin nhắn,bình luận,báo cáo,lời mời,email,đơn hàng,hóa đơn,thanh toán,hợp đồng," +
    "đăng ký,thay đổi,cài đặt,cấu hình",
  ],
  [
    "zh",
    "first",
    "保存,删除,发送,归档,撤销,禁用,移除,邀请,重置",
    "创建,添加,确认",
    "该,此,此项,所有,新,新的,这个,這個,該",
    "账户,帐户,账号,帳戶,帳號,用户,用戶,使用者,组,組,群组,群組,成员,成員,角色,访问权限,存取權限,权限,權限,密码,密碼,策略,政策,会话,工作階段,令牌,權杖,密钥,金鑰,备份," +
    "備份,文件,檔案,文件夹,資料夾,文档,文件庫,数据库,資料庫,仪表板,儀表板,项目,專案,服务器,伺服器,服务,服務,资源,資源,组织,組織,团队,團隊,客户,客戶,客户端,用戶端," +
    "个人资料,個人資料,消息,訊息,评论,評論,报告,報告,邀请,邀請,邮件,郵件,订单,訂單,发票,發票,付款,合同,合約,订阅,訂閱,更改,修改,设置,設定,配置,插件",
  ],
];

// Verbs that only mean "delete". They need a review as a complete caption or
// with a count, whatever the counted noun ("Supprimer les 12 photos").
// Leave out verbs that also clear a field, a filter or a cart line: remove,
// clear, retirer, effacer, entfernen, quitar, rimuovi, 移除. Those still depend
// on the surrounding context in the Commit Gate.
export const deletionVerbs: readonly string[] = (
  "delete,supprimer,löschen,eliminar,borrar,excluir,apagar,elimina,eliminare,cancella," +
  "verwijderen,удалить,видалити,usuń,ta bort,radera,slet,slett,poista,sil,xóa,smazat,odstrániť," +
  "törlés,șterge,ștergeți,διαγραφή,hapus,حذف,हटाएं,ลบ,删除,刪除,削除,삭제"
).split(",");

// Whole objects that make sense with a deletion only. "Save photo" or
// "Send conversation" must not inherit a review from the shared table above.
export const deletedObjects: ReadonlySet<string> = new Set((
  "all,everything,tout,alle,alles,todo,todos,tudo,tutto,tutti,selected,selection,forever,item,items,élément,éléments,elemento,elementos,elemente,elementi," +
  "photo,photos,image,images,video,videos,emails,conversation,conversations," +
  "chat,chats,thread,event,events,note,notes,post,posts,page,pages," +
  "sélection,définitivement,vidéo,vidéos,e-mails,mail,mails,discussion,discussions,événement,événements," +
  "évènement,publication,publications," +
  "auswahl,endgültig,foto,fotos,bild,bilder,e-mails,unterhaltung,termin,termine,notiz,notizen,beitrag," +
  "selección,conversación,imagen,imágenes,vídeo,vídeos,evento,eventos,nota,notas,publicación," +
  "seleção,conversa,conversas,imagem,imagens,publicação," +
  "selezione,conversazione,immagine,immagini,eventi,messaggio,selectie,gesprek,afbeelding,afbeeldingen"
).split(","));

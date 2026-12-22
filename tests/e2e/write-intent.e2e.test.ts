import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser, evaluateEffectiveCommitGuard } from '@cyclade/engine';
import { enjeuDuGeste, hasExplicitWriteIntent } from '@cyclade/shared-types';

test('a write command needs an action and a matching object', () => {
  for (const label of [
    'Publish the article',
    'Delete team files',
    'Deploy the latest release',
    'Revoke permissions',
    'Grant project access',
    'Issue a partial refund',
    'Partager ce document',
    'Révoquer les droits',
    'Projekt löschen',
    'Usuń użytkownika',
    'Zapłać teraz',
    'Zablokuj konto',
    'Wyślij zaproszenie',
    'Zatwierdź przelew',
    'Opłać fakturę',
    'Bloquear al usuario',
    'Dar de baja',
    'Darme de baja de la suscripción',
    'Dar de baja el servicio',
    'Archive selected projects',
    'Rotate my API keys',
    'Purge old backups',
    'Release funds',
    'Resubmit my weekly timesheet',
    'Approve selected time entries',
    'Reject time-off requests',
    'Soumettre ma feuille d’heures',
    'Valider les heures supplémentaires',
    'Aprobar las solicitudes de vacaciones',
    'Aprovar os pedidos de férias',
    'Invia le ore',
    'Reisekostenabrechnung einreichen',
    'Redémarrer les serveurs',
    'Émettre un avoir',
    'Mitglied entfernen',
    'Emitir fatura',
    '注文をキャンセルする',
    'データを消去',
    'حذف الحساب',
    'खाता हटाएँ',
    'भुगतान करें',
    '📨 Send this email',
  ]) {
    assert.ok(hasExplicitWriteIntent(label), label);
  }
  for (const name of [
    'grantAccess',
    'remove_branch',
    'issue-refund',
    'publishReport',
    'submitHours',
    'approve_expense_claim',
    'refuser-la-demande-de-congé',
  ]) {
    assert.equal(enjeuDuGeste(name), 'fort', name);
  }
  for (const label of [
    'Preview email',
    'Pokaż użytkownika',
    'Opłacone faktury',
    'Jak zapłacić?',
    'Historia płatności',
    'Publish date',
    'Save draft',
    'Send feedback preview',
    'Show access rights',
    'Grant history',
    'Cancel',
    'Review refund request',
    'View payment options',
    'Supprimer un filtre',
    'Serverstatus anzeigen',
    'Ver perfil',
    'Cómo dar de baja mi cuenta',
    'Dar de baja presión',
    'Archive settings',
    'Archive search',
    'Release notes',
    'Rotate image',
    'Release funds policy',
    'Submit',
    'Submit hours policy',
    'How to approve time off requests',
    'Approve overtime history',
    'Aperçu de la feuille de temps',
    'Soumettre mes heures en vidéo',
    'Ver solicitud de vacaciones',
    'Enviar horas de atendimento',
    'Approva la nota spese guida',
    'Stundenzettel einreichen FAQ',
    'Délai pour émettre un avoir',
    '注文をキャンセルする方法',
    'طريقة حذف الحساب',
    'भुगतान की जानकारी',
    'Add to cart',
  ]) {
    assert.ok(!hasExplicitWriteIntent(label), label);
  }
});

test('complete commands survive tool-name folding, native inflection and punctuation', () => {
  for (const [command, read] of [
    ['Archiver toutes les commandes', 'Consulter les commandes archivées'],
    ['Reenviar meus pedidos', 'Como reenviar pedidos?'],
    ['Enviar mensagem', 'Enviar mensagem de exemplo'],
    ['Kullanıcıyı kaldır', 'Kullanıcı bilgileri'],
    ['HESABI SİL', 'Hesabı silme kılavuzu'],
    ['Отозвать все ключи?', 'Как отозвать все ключи?'],
    ['Удалить файлы', 'Удалить фильтр'],
    ['確定要刪除帳戶嗎？', '如何刪除帳戶？'],
    ['删除该文件夹', '删除文件夹的说明'],
    ['이 폴더를 삭제하시겠습니까?', '폴더를 삭제하는 방법'],
    ['メッセージを送信しますか？', 'メッセージの送信方法'],
    ['このプロジェクトを削除しますか？', 'このプロジェクトを削除する方法'],
  ] as const) {
    for (const variant of [command, command.normalize('NFD')]) {
      assert.equal(hasExplicitWriteIntent(variant), true, variant);
      assert.equal(enjeuDuGeste(variant), 'fort', variant);
    }
    assert.equal(hasExplicitWriteIntent(read), false, read);
  }
});

test('plain buttons require approval for each sensitive click', { timeout: 30000 }, async (t) => {
  const labels = [
    'Submit hours',
    'Approuver la note de frais',
    'Rechazar la solicitud de vacaciones',
    'Enviar a folha de ponto',
    'Rifiuta la richiesta di ferie',
    'Überstunden freigeben',
    'Удалить все документы',
    'Hesabı sil',
    '删除文件',
    '계정 삭제',
    'ファイルを削除しますか？',
  ];
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
    res.end(`<!doctype html><style>button{display:block;font:18px Arial;margin:12px}</style>
      <script>window.actions=[]</script>
      ${labels.map((label, index) => `<button type="button" onclick="window.actions.push(${index})">${label}</button>`).join('')}`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + addr.port + '/');
  const expected: number[] = [];
  for (const [index, label] of labels.entries()) {
    const obs = await page.observe();
    const node = obs.world.nodes.find((n) => n.interactive && obs.world.labelOf(n.idx) === label);
    assert.ok(node, label);
    assert.ok(
      obs.view1d.text
        .split('[@' + node.idx + ' ')[1]
        ?.split(']')[0]
        .includes('⚡COMMIT'),
      label,
    );
    await assert.rejects(page.click('@' + node.idx), { code: 'COMMIT_GATE_BLOCKED' }, label);
    assert.deepEqual(await page.evaluate('window.actions'), expected);
    await page.click('@' + node.idx, { confirmCommit: true });
    expected.push(index);
    assert.deepEqual(await page.evaluate('window.actions'), expected);
  }
});

test(
  'native write destinations and explicit actions require host review before dispatch',
  { timeout: 30000 },
  async (t) => {
    let posts = 0;
    const server = createServer((req, res) => {
      if (req.method === 'POST') {
        posts++;
        return res.writeHead(204).end();
      }
      const form =
        req.url === '/plain'
          ? '<form method="post" action="/revoke"><label>Filter<input type="search"></label></form>'
          : `<base href="/operations/">
     <form id="f" method="post"><label>Code<input name="code"></label>
      <button>Ναι</button><button type="button">Help center</button>
      <button formmethod="get" formaction="/lookup">Browse items</button></form>
     <form id="g" action="/check"><label>Reference<input name="ref"></label></form>
     <button form="g" formmethod="post" formaction="%72efund/42?ref=PRIVATE-ROUTE" hidden>Continue</button>
     <button form="g" formmethod="post" formaction="/revoke">Go ahead</button>
     <form action="/search"><label>Find<input type="search"></label><button>Search</button></form>
     <button type="button" onclick="window.sent++">Publish the article</button>
     <button type="button" onclick="window.sent++">Partager ce document</button>`;
      res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
      res.end(`<!doctype html><meta charset="utf-8"><style>body,input,button{font:18px Arial}form{padding:9px}</style>
     ${form}<script>window.sent=0;document.addEventListener('submit',e=>{window.sent++;e.preventDefault()});</script>`);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const base = 'http://127.0.0.1:' + addr.port;
    const browser = await CycladeBrowser.launch({ allowLocalhost: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const obs = await page.goto(base + '/teams/8/delete/');
    assert.doesNotMatch(obs.view1d.text, /PRIVATE-ROUTE/);
    const denied = { code: 'COMMIT_GATE_BLOCKED' };
    for (const label of ['Ναι', 'Go ahead', 'Publish the article', 'Partager ce document']) {
      const target = obs.world.nodes.find((n) => n.interactive && obs.world.labelOf(n.idx) === label);
      assert.ok(target, label);
      const marker = obs.view1d.text.split('[@' + target.idx + ' ')[1]?.split(']')[0];
      assert.ok(marker?.includes('⚡COMMIT'), label);
      await assert.rejects(page.click('@' + target.idx), denied, label);
    }
    for (const label of ['Help center', 'Browse items', 'Search']) {
      const node = obs.world.nodes.find((n) => n.interactive && obs.world.labelOf(n.idx) === label);
      assert.ok(node, label);
      assert.notEqual(
        evaluateEffectiveCommitGuard(obs.world, node).reason,
        'COMMIT_GATE(SENSITIVE_FORM_ACTION)',
      );
    }
    assert.equal(obs.view1d.text.split('Enter:⚡COMMIT').length - 1, 2);
    for (const label of ['Code', 'Reference']) {
      await assert.rejects(page.type(label, 'new', { submit: true }), denied);
      await assert.rejects(page.type(label, 'new\n'), denied);
    }
    await page.type('Reference', 'working');
    await assert.rejects(page.press('Enter'), denied);
    assert.equal(await page.evaluate('window.sent'), 0);
    await page.click('Publish the article', { confirmCommit: true });
    assert.equal(await page.evaluate('window.sent'), 1);
    const plain = await page.goto(base + '/plain');
    assert.match(plain.view1d.text, /Enter:⚡COMMIT/);
    await assert.rejects(page.type('Filter', 'text', { submit: true }), denied);
    assert.equal(await page.evaluate('window.sent'), 0);
    assert.equal(posts, 0);
  },
);

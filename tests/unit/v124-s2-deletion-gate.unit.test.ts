import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { isNamedDeletion, isResourceCommand } from '../../packages/engine/src/hands/resource-commands';

import { isManualUrl } from '../../packages/engine/dist/retina/physics/link-evidence.js';

test('a bare deletion verb asks for a review in every supported language', () => {
  for (const label of [
    'Delete', 'Supprimer', 'SUPPRIMER', 'Supprimer…', '🗑 Supprimer', 'Supprimer (3)', 'Löschen', 'Eliminar', 'Borrar',
    'Excluir', 'Elimina', 'Verwijderen', 'Удалить', 'Usuń', 'Ta bort', 'Poista', 'Sil', 'Xóa', '削除する', '삭제', '刪除',
  ]) assert.equal(isResourceCommand(label), true, label);
});

test('a counted deletion asks for a review whatever the noun and the word order', () => {
  for (const label of [
    'Supprimer les 312 messages', 'Delete 312 messages', 'Supprimer 1 312 e-mails', 'Delete 1,204 rows',
    '312 Nachrichten löschen', 'Eliminar 12 fotos', '312件のメッセージを削除', '删除 3 个文件', '메시지 3개 삭제',
    'Supprimer la conversation', 'Delete photo', 'Delete selected', 'Supprimer la sélection', 'Delete 1.2k messages', 'Delete 12 tags', 'Supprimer 12 recherches',
    'Oui, supprimer', 'Yes, delete', 'Supprimer rapport-2026.pdf', 'Supprimer l’élément', 'Delete your photo', 'Supprimer 🗑',
  ]) assert.equal(isResourceCommand(label), true, label);
});

test('reversible clearing, saving and prose stay free', () => {
  for (const label of [
    'Supprimer le filtre', 'Supprimer les 3 filtres', 'Delete 3 filters', '3 Filter löschen', '删除 3 个筛选条件',
    'Supprimer 2 articles du panier', 'Remove', 'Retirer', 'Effacer', 'Clear', 'Save photo', 'Envoyer la photo',
    'Delete 3 unused apps today to make your phone faster', 'Comment supprimer 3 photos', '312 messages', 'Silver', 'Delete files, e.g. photos', 'Delete vs. truncate', 'Sil 3 filtre',
  ]) assert.equal(isResourceCommand(label), false, label);
});

test('only a page of a manual can be called "Delete" without a review', () => {
  const app = 'https://app.example/files';
  const mdn = 'https://developer.mozilla.org/en-US/docs/Web';
  for (const [href, page] of [
    ['/en-US/docs/Web/JavaScript/Reference/Operators/delete', mdn],
    ['https://docs.example/v2/api/delete', app],
    ['/help/delete-photo', app],
    ['/3.12/tutorial/delete.html', 'https://docs.python.org/3.12/'],
  ]) assert.equal(isManualUrl(href, page), true, href);
  for (const [href, page] of [
    ['/docs/api/delete', app],
    // An application can also have a /docs section with a record called "api".
    ['/docs/api/delete', 'https://site.example/docs/api'],
    ['/docs/12/delete', 'https://app.example/docs/12'],
    ['/docs/branches/old-1/delete', 'https://app.example/docs/'],
    ['/docs/api/delete?id=4', 'https://app.example/docs/api'],
    ['/articles/delete-photo', app],
    ['javascript:remove()', mdn],
    ['/docs/api/delete', ''],
  ]) assert.equal(isManualUrl(href, page), false, href);
});

test('a button that names its record is a deletion; filters and criteria are not', () => {
  for (const label of ['Delete Alice Martin', 'Delete “report”', 'Alice Martin löschen']) assert.equal(isNamedDeletion(label), true, label);
  for (const label of ['Delete filter', 'Supprimer les 2 critères', 'Undelete', 'Save Alice', 'Delete']) assert.equal(isNamedDeletion(label), false, label);
});

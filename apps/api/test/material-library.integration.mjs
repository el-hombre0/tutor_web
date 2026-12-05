import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mock } from 'node:test';

/** Checks the visibility and sharing rules through the material routes in a running API. */
export async function checkMaterialLibrary({ db, base, ownerToken, studentToken, otherStudentToken, studentSession, student, group, first, pdf }) {
  function api(path, { token = studentToken, method = 'GET', body } = {}) {
    return fetch(base + '/materials' + path, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function json(path, options, status = 200) {
    const response = await api(path, options);
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  async function create(title, body, token) {
    return json('', { token, method: 'POST', body: { title, body } }, 201);
  }
  const visible = await create('Общий конспект', 'Квантор %', studentToken);
  const hidden = await create('Закрытый конспект', 'Квантор %', ownerToken);
  const hiddenPath = '/' + hidden.materialId;
  const filePath = '/' + first.materialId;
  const linkPath = filePath + '/file/link';
  const firstVersionPath = filePath + '/versions/' + first.versionId + '/file';
  const redeem = (url, options) => api(url.slice('/materials'.length), options);
  async function expectClosed(response, status) {
    assert.equal(response.status, status);
    assert.equal(response.headers.get('content-disposition'), null);
    assert.equal(Buffer.from(await response.arrayBuffer()).includes(pdf), false);
  }
  const grant = (material, target, id, action, method = 'PUT', token = ownerToken) =>
    api(`${material}/grants/${target}/${id}/${action}`, { token, method });

  const textCard = await json('/' + visible.materialId);
  assert.equal(textCard.title, 'Общий конспект');
  assert.equal(textCard.currentVersion.body, 'Квантор %');
  assert.equal(textCard.currentVersion.id, visible.versionId);
  assert.equal(textCard.currentVersion.file, null);
  const list = await json('?limit=1');
  assert.equal(list.total, 1);
  assert.deepEqual(list.materials.map(item => item.id), [visible.materialId]);
  assert.deepEqual(await json('?limit=1&offset=1'), { materials: [], total: 1 });
  for (const q of ['КВАНТОР', '%', 'КОНСПЕКТ']) {
    const result = await json('?q=' + encodeURIComponent(q));
    assert.equal(result.total, 1);
    assert.deepEqual(result.materials.map(item => item.id), [visible.materialId]);
  }
  assert.deepEqual(await json('?q=' + encodeURIComponent('Закрытый')), { materials: [], total: 0 });
  assert.equal((await api(hiddenPath)).status, 403);
  assert.equal((await api('/' + randomUUID())).status, 404);
  assert.equal((await api(linkPath)).status, 403);
  assert.equal((await api(filePath + '/versions/' + randomUUID() + '/file/link')).status, 403);
  assert.equal((await api('/' + randomUUID() + '/file/link')).status, 404);
  assert.equal((await api(linkPath, { token: '' })).status, 401);
  assert.equal((await api(hiddenPath + '/file/link', { token: ownerToken })).status, 404);
  assert.equal((await api('?limit=0')).status, 400);
  assert.equal((await api('', { method: 'POST', body: { title: '   ', body: 'Текст' } })).status, 400);

  await db.query('INSERT INTO class_students (class_id, student_id) VALUES ($1,$2)', [group, student]);
  assert.equal((await grant(hiddenPath, 'group', group, 'read')).status, 204);
  assert.equal((await api(hiddenPath)).status, 200);
  assert.equal((await json('?q=' + encodeURIComponent('квантор'))).total, 2);
  assert.equal((await grant(hiddenPath, 'user', student, 'comment')).status, 204);
  assert.equal((await grant(hiddenPath, 'user', student, 'comment')).status, 204);
  assert.equal((await grant(filePath, 'user', student, 'read')).status, 204);
  assert.equal((await grant(hiddenPath, 'user', student, 'delete')).status, 400);
  assert.equal((await grant(hiddenPath, 'user', randomUUID(), 'read')).status, 404);
  assert.equal((await grant(hiddenPath, 'user', student, 'download', 'PUT', studentToken)).status, 403);
  assert.equal((await api(hiddenPath + '/grants')).status, 403);
  const grants = await json(hiddenPath + '/grants', { token: ownerToken });
  assert.deepEqual(grants, [{ target: 'group', id: group, action: 'read' }, { target: 'user', id: student, action: 'comment' }]);
  assert.equal((await api(hiddenPath)).status, 200);
  assert.equal((await json('?q=' + encodeURIComponent('квантор'))).total, 2);
  assert.equal((await api(linkPath)).status, 403);
  const fileCard = await json(filePath);
  assert.equal(fileCard.currentVersion.file.mediaType, 'application/pdf');
  assert.equal(fileCard.currentVersion.file.sizeBytes, pdf.length);
  assert.equal(JSON.stringify(fileCard).includes('storageKey'), false);
  assert.equal((await grant(filePath, 'group', group, 'download')).status, 204);
  const issued = await api(linkPath);
  assert.equal(issued.status, 200);
  assert.equal(issued.headers.get('cache-control'), 'no-store');
  const { url, expiresAt } = await issued.json();
  const signedUrl = new URL(url, base);
  assert.equal(signedUrl.pathname, '/materials' + filePath + '/versions/' + fileCard.currentVersion.id + '/file');
  assert.ok(Date.parse(expiresAt) > Date.now() && Date.parse(expiresAt) <= Date.now() + 120_000);
  const download = await redeem(url);
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /^attachment/);
  assert.equal(download.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), pdf);
  const historyLink = await json(firstVersionPath + '/link');
  const previous = await redeem(historyLink.url);
  assert.equal(previous.status, 200);
  assert.deepEqual(Buffer.from(await previous.arrayBuffer()), pdf);
  assert.equal((await api(filePath + '/versions/' + visible.versionId + '/file/link')).status, 404);
  await expectClosed(await api(filePath + '/file'), 404);
  await expectClosed(await api(firstVersionPath), 403);
  await expectClosed(await redeem(url, { token: '' }), 401);
  await expectClosed(await redeem(url, { token: ownerToken }), 403);
  await expectClosed(await redeem(url, { token: otherStudentToken }), 403);
  await expectClosed(await api(firstVersionPath + signedUrl.search), 403);
  signedUrl.searchParams.set('expires', String(Date.parse(expiresAt) + 60_000));
  await expectClosed(await redeem(signedUrl.pathname + signedUrl.search), 403);

  const expiredClock = mock.method(Date, 'now', () => Date.parse(expiresAt));
  try {
    await expectClosed(await redeem(url), 403);
  } finally {
    expiredClock.mock.restore();
  }
  assert.equal((await grant(filePath, 'group', group, 'download', 'DELETE')).status, 204);
  await expectClosed(await redeem(url), 403);
  assert.equal((await grant(filePath, 'group', group, 'download')).status, 204);

  await db.query('DELETE FROM class_students WHERE class_id=$1 AND student_id=$2', [group, student]);
  assert.equal((await api(hiddenPath)).status, 200);
  assert.equal((await json('?q=' + encodeURIComponent('Закрытый'))).total, 1);
  assert.equal((await api(filePath)).status, 200);
  assert.equal((await api(linkPath)).status, 403);
  await expectClosed(await redeem(url), 403);

  assert.equal((await grant(hiddenPath, 'user', student, 'comment', 'DELETE')).status, 204);
  assert.equal((await grant(hiddenPath, 'user', student, 'comment', 'DELETE')).status, 204);
  assert.equal((await api(hiddenPath)).status, 403);
  assert.deepEqual(await json('?q=' + encodeURIComponent('Закрытый')), { materials: [], total: 0 });

  assert.equal((await grant(filePath, 'user', student, 'download')).status, 204);
  assert.deepEqual(Buffer.from(await (await redeem(url)).arrayBuffer()), pdf);
  await db.query('UPDATE refresh_sessions SET revoked_at=now() WHERE id=$1', [studentSession]);
  await expectClosed(await redeem(url), 401);
}

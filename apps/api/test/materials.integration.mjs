import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';

/** Exercises the library constraints against PostgreSQL after the stage-three upgrade. */
export async function checkMaterials(db, ownerId, readerId, classId) {
  async function createMaterial(title) {
    const versionId = randomUUID();
    return db.transaction(async manager => {
      const [material] = await manager.query(
        'INSERT INTO materials (owner_id, title, current_version_id) VALUES ($1,$2,$3) RETURNING id',
        [ownerId, title, versionId],
      );
      await manager.query(
        'INSERT INTO material_versions (id, material_id, author_id, version_number, body) VALUES ($1,$2,$3,1,$4)',
        [versionId, material.id, ownerId, title],
      );
      return { id: material.id, versionId };
    });
  }

  const first = await createMaterial('Lesson');
  const second = await createMaterial('Notes');
  const missing = randomUUID();
  await assert.rejects(db.query('UPDATE materials SET current_version_id=$1 WHERE id=$2', [second.versionId, first.id]), { code: '23503' });
  await assert.rejects(db.query('UPDATE materials SET owner_id=$1 WHERE id=$2', [missing, first.id]), { code: '23503' });
  await assert.rejects(db.query('DELETE FROM material_versions WHERE id=$1', [first.versionId]), { code: '23503' });

  const [file] = await db.query(
    'INSERT INTO material_files (storage_key, original_name, media_type, size_bytes) VALUES ($1,$2,$3,$4) RETURNING id',
    ['private/file', 'lesson.pdf', 'application/pdf', 100],
  );
  const versionSql = 'INSERT INTO material_versions (material_id, author_id, version_number, body, file_id) VALUES ($1,$2,$3,$4,$5) RETURNING id';
  await assert.rejects(db.query(versionSql, [first.id, ownerId, 2, null, null]), { code: '23514' });
  await assert.rejects(db.query(versionSql, [first.id, ownerId, 2, 'text', file.id]), { code: '23514' });
  await assert.rejects(db.query(versionSql, [first.id, ownerId, 2, null, missing]), { code: '23503' });
  await assert.rejects(db.query(versionSql, [first.id, missing, 2, 'text', null]), { code: '23503' });
  const [v2] = await db.query(versionSql, [first.id, ownerId, 2, null, file.id]);
  await assert.rejects(db.query(versionSql, [first.id, ownerId, 2, 'duplicate', null]), { code: '23505' });
  await db.query('UPDATE materials SET current_version_id=$1 WHERE id=$2', [v2.id, first.id]);

  const grantSql = 'INSERT INTO material_grants (material_id, user_id, class_id, action) VALUES ($1,$2,$3,$4)';
  for (const [user, group] of [[readerId, null], [null, classId]]) {
    await db.query(grantSql, [first.id, user, group, 'read']);
    await assert.rejects(db.query(grantSql, [first.id, user, group, 'read']), { code: '23505' });
  }
  for (const action of ['delete', 'manageAccess']) {
    await assert.rejects(db.query(grantSql, [first.id, readerId, null, action]), { code: '23514' });
  }
  for (const targets of [[null, null], [readerId, classId]]) {
    await assert.rejects(db.query(grantSql, [first.id, ...targets, 'read']), { code: '23514' });
  }
  for (const targets of [[missing, readerId, null], [first.id, missing, null], [first.id, null, missing]]) {
    await assert.rejects(db.query(grantSql, [...targets, 'read']), { code: '23503' });
  }
  const historySql = `SELECT v.version_number FROM material_versions v JOIN material_grants g ON g.material_id=v.material_id
    WHERE v.material_id=$1 AND g.user_id=$2 AND g.action='read' ORDER BY v.version_number`;
  assert.deepEqual(await db.query(historySql, [first.id, readerId]), [{ version_number: 1 }, { version_number: 2 }]);
  await db.query('DELETE FROM material_grants WHERE material_id=$1 AND user_id=$2', [first.id, readerId]);
  assert.deepEqual(await db.query(historySql, [first.id, readerId]), []);

  const commentSql = 'INSERT INTO material_comments (material_id, author_id, body) VALUES ($1,$2,$3) RETURNING id';
  await assert.rejects(db.query(commentSql, [missing, ownerId, 'Test']), { code: '23503' });
  await assert.rejects(db.query(commentSql, [first.id, missing, 'Test']), { code: '23503' });
  const [comment] = await db.query(commentSql, [first.id, ownerId, 'Test']);
  const mentionSql = 'INSERT INTO material_mentions (comment_id, user_id) VALUES ($1,$2)';
  await assert.rejects(db.query(mentionSql, [comment.id, missing]), { code: '23503' });
  await assert.rejects(db.query(mentionSql, [missing, readerId]), { code: '23503' });
  await db.query(mentionSql, [comment.id, readerId]);
  await assert.rejects(db.query(mentionSql, [comment.id, readerId]), { code: '23505' });
  await db.query('DELETE FROM materials WHERE id=$1', [first.id]);
  assert.deepEqual(await db.query('SELECT id FROM material_versions WHERE material_id=$1', [first.id]), []);
  assert.deepEqual(await db.query('SELECT user_id FROM material_mentions WHERE comment_id=$1', [comment.id]), []);
}

import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../dist/auth/auth.module.js';
import { MaterialsModule } from '../dist/materials/materials.module.js';
import { materialUploadConfigToken } from '../dist/materials/material-upload-config.js';
import { checkMaterialLibrary } from './material-library.integration.mjs';

/** Exercises streaming uploads through the guarded HTTP API using real PostgreSQL and a private filesystem. */
export async function checkMaterialUploads(db, owner, student, group) {
  const root = await mkdtemp(join(tmpdir(), 'tutor-material-upload-'));
  let app;
  try {
    const module = await Test.createTestingModule({
      imports: [TypeOrmModule.forRoot({ ...db.options, migrationsRun: false }), AuthModule, MaterialsModule],
    }).overrideProvider(materialUploadConfigToken()).useValue({
      directory: root, maxBytes: 32, allowedTypes: ['application/pdf'],
    }).compile();
    app = module.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    const jwt = new JwtService();
    async function token(user) {
      const session = randomUUID();
      await db.query(
        "INSERT INTO refresh_sessions (id,user_id,token_hash,expires_at) VALUES ($1,$2,$3,now()+interval '1 hour')",
        [session, user, randomUUID()],
      );
      return jwt.sign({ sub: user, sid: session }, { secret: process.env.JWT_ACCESS_SECRET, expiresIn: '10m' });
    }
    const ownerToken = await token(owner);
    const studentToken = await token(student);
    const otherStudentToken = await token(student);
    const { sid: studentSession } = jwt.decode(studentToken);
    const pdf = Buffer.from('%PDF-1.7\n' + ' '.repeat(17) + '%%EOF\n');
    assert.equal(pdf.length, 32);
    function headers(auth = ownerToken, name = 'lesson.pdf', type = 'application/pdf') {
      return {
        authorization: `Bearer ${auth}`,
        'content-type': 'application/octet-stream',
        'x-file-name': encodeURIComponent(name),
        'x-file-type': type,
      };
    }
    function post(path, body = pdf, extra = {}) {
      return fetch(base + path, { method: 'POST', headers: { ...headers(), ...extra }, body });
    }
    const created = await post('/materials/files', pdf, { 'x-material-title': encodeURIComponent('Урок') });
    assert.equal(created.status, 201);
    const first = await created.json();
    assert.deepEqual(Object.keys(first).sort(), ['materialId', 'versionId', 'versionNumber']);
    assert.equal(first.versionNumber, 1);
    const path = `/materials/${first.materialId}/versions/files`;
    const current = async () => (await db.query('SELECT current_version_id, title FROM materials WHERE id=$1', [first.materialId]))[0];
    const original = await current();
    assert.deepEqual(original, { current_version_id: first.versionId, title: 'Урок' });
    const [key] = await readdir(root);
    assert.match(key, /^[\da-f-]{36}$/);
    assert.deepEqual(await readFile(join(root, key)), pdf);
    assert.equal((await stat(root)).mode & 0o777, 0o700);
    assert.equal((await stat(join(root, key))).mode & 0o777, 0o600);
    assert.equal((await fetch(base + '/materials/files/' + key)).status, 404);
    assert.equal((await fetch(base + '/.material-objects/' + key)).status, 404);

    async function* chunked(body) {
      yield body.subarray(0, 3);
      await delay(15);
      yield body.subarray(3);
    }
    const oversizedStatus = await new Promise((resolve, reject) => {
      const oversized = request(base + path, { method: 'POST', headers: headers() }, response => {
        response.resume();
        resolve(response.statusCode);
      });
      oversized.on('error', reject);
      oversized.setTimeout(3000, () => oversized.destroy(new Error('Upload limit did not stop the request')));
      // Leave the request open so the API must reject the extra byte before EOF.
      oversized.write(Buffer.concat([pdf, Buffer.from(' ')]));
    });
    assert.equal(oversizedStatus, 413);
    assert.equal((await post(path, Buffer.from('GIF89a'), headers(ownerToken, 'lesson.gif', 'image/gif'))).status, 415);
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    assert.equal((await post(path, png)).status, 415);
    assert.equal((await post(path, png, headers(ownerToken, 'lesson.png', 'image/png'))).status, 415);
    assert.equal((await post(path, pdf, headers(ownerToken, 'lesson.png'))).status, 415);
    assert.equal((await post(path, pdf, { authorization: '' })).status, 401);
    assert.equal((await post(path, pdf, headers(studentToken))).status, 403);
    assert.equal((await post(path, Buffer.from('%PDF'))).status, 415);

    const interrupted = request(base + path, { method: 'POST', headers: headers() });
    interrupted.on('error', () => {});
    interrupted.write(pdf.subarray(0, 12));
    try {
      await waitFor(async () => {
        const files = await readdir(root);
        const pending = files.find(file => file !== key);
        return pending && (await stat(join(root, pending))).size === 12;
      });
      assert.deepEqual(await current(), original);
    } finally {
      interrupted.destroy();
    }
    await waitFor(async () => (await readdir(root)).length === 1);
    assert.deepEqual(await readdir(root), [key]);
    assert.deepEqual(await current(), original);

    await db.query("ALTER TABLE material_files ADD CHECK (original_name <> 'fail.pdf')");
    assert.equal((await post(path, pdf, headers(ownerToken, 'fail.pdf'))).status, 500);
    assert.deepEqual(await readdir(root), [key]);
    assert.deepEqual(await current(), original);
    assert.deepEqual(await db.query('SELECT version_number FROM material_versions WHERE material_id=$1', [first.materialId]), [
      { version_number: 1 },
    ]);
    assert.deepEqual(await db.query('SELECT size_bytes, media_type, original_name FROM material_files WHERE storage_key=$1', [key]), [
      { size_bytes: '32', media_type: 'application/pdf', original_name: 'lesson.pdf' },
    ]);

    await db.query('INSERT INTO class_students (class_id, student_id) VALUES ($1,$2)', [group, student]);
    await db.query("INSERT INTO material_grants (material_id, class_id, action) VALUES ($1,$2,'edit')", [first.materialId, group]);
    const [left, right] = await Promise.all([post(path), fetch(base + path, {
      method: 'POST', headers: headers(studentToken, 'конспект.pdf'), duplex: 'half', body: chunked(pdf),
    })]);
    assert.equal(left.status, 201);
    assert.equal(right.status, 201);
    const versions = [await left.json(), await right.json()].sort((a, b) => a.versionNumber - b.versionNumber);
    assert.deepEqual(versions.map(v => v.versionNumber), [2, 3]);
    assert.equal((await current()).current_version_id, versions[1].versionId);
    await db.query('DELETE FROM class_students WHERE class_id=$1 AND student_id=$2', [group, student]);
    assert.equal((await post(path, pdf, headers(studentToken))).status, 403);
    await checkMaterialLibrary({ db, base, ownerToken, studentToken, otherStudentToken, studentSession, student, group, first, pdf });
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function waitFor(probe) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await probe()) return;
    await delay(20);
  }
  assert.fail('Timed out waiting for upload storage');
}

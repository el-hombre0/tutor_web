import { strict as assert } from 'node:assert';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AccessTokenGuard } from '../dist/auth/access-token.guard.js';
import { ArgonPasswordHasher, AuthService } from '../dist/auth/auth.service.js';
import { UsersController } from '../dist/users/users.controller.js';
import { UsersService } from '../dist/users/users.service.js';

/** Exercises the account registry through HTTP against a migrated PostgreSQL schema. */
export async function checkUserManagement(db, auth, fixtures) {
  const users = new UsersService(db, new ArgonPasswordHasher());
  const credentials = (name) => ({ email: name + '@example.test', password: 'Example123', fullName: name });
  await db.query("INSERT INTO users (email, password_hash, full_name) VALUES ('Mixed@example.test', 'hash', 'Existing')");
  await assert.rejects(users.bootstrapAdmin(credentials('mixed')), { status: 409 });
  const first = credentials('first-admin');
  const attempts = await Promise.all([users.bootstrapAdmin(first), users.bootstrapAdmin(first)]);
  assert.equal(attempts.filter(Boolean).length, 1);
  assert.equal(await users.bootstrapAdmin(credentials('second-admin')), false);
  const root = await auth.login(first);
  const app = (await Test.createTestingModule({
    controllers: [UsersController],
    providers: [
      { provide: UsersService, useValue: users },
      { provide: AuthService, useValue: auth },
      { provide: APP_GUARD, useClass: AccessTokenGuard },
    ],
  }).compile()).createNestApplication();
  await app.init();
  try {
    const api = request(app.getHttpServer());
    const bearer = (session) => ({ Authorization: 'Bearer ' + session.accessToken });
    const asRoot = bearer(root);
    const create = async (name, actor) =>
      (await api.post('/users').set(actor).send(credentials(name)).expect(201)).body;

    await api.get('/users').expect(401);
    await api.head('/users').expect(401);
    await api.head('/users').set(asRoot).expect(200).expect('Cache-Control', 'no-store');
    const operator = await create('operator', asRoot);
    assert.deepEqual(operator.roles, ['tutor']);
    const ordinaryTutor = bearer(await auth.login(credentials('operator')));
    await api.get('/users').set(ordinaryTutor).expect(403);
    await api.head('/users').set(ordinaryTutor).expect(403);
    await api.get('/users/' + operator.id).set(ordinaryTutor).expect(403);
    await api.post('/users').set(ordinaryTutor).send(credentials('denied')).expect(403);

    const roleUrl = (id, role) => '/users/' + id + '/roles/' + role;
    await api.put(roleUrl(operator.id, 'tech_admin')).set(asRoot).expect(204);
    const asTech = ordinaryTutor;
    await api.head('/users').set(asTech).expect(200);
    const tutor = await create('managed-tutor', asTech);
    assert.deepEqual(Object.keys(tutor).sort(), ['email', 'fullName', 'id', 'status']);
    await api.post('/users').set(asTech).send({ ...credentials('escalation'), roles: ['admin'] }).expect(400);
    await api.post('/users').set(asRoot).send({ ...credentials('escalation'), role: 'admin' }).expect(400);
    await api.post('/users').set(asRoot).send(credentials('operator')).expect(409);
    await api.post('/users').set(asRoot).send(credentials('mixed')).expect(409);
    const techList = (await api.get('/users').set(asTech).expect(200)).body;
    for (const id of [fixtures[0].id, fixtures[1].id, tutor.id]) {
      assert.ok(techList.some((row) => row.id === id));
      const card = (await api.get('/users/' + id).set(asTech).expect(200)).body;
      assert.deepEqual(Object.keys(card).sort(), ['email', 'fullName', 'id', 'status']);
    }
    assert.ok(techList.every((row) => Object.keys(row).sort().join(',') === 'email,fullName,id,status'));
    assert.ok(!techList.some((row) => row.id === fixtures[2].id));
    await api.get('/users/' + fixtures[2].id).set(asTech).expect(403);
    const adminList = (await api.get('/users').set(asRoot).expect(200)).body;
    assert.ok(adminList.some((row) => row.id === fixtures[2].id && row.roles.includes('student')));
    assert.ok(!JSON.stringify(adminList).match(/password|connectionCode|tokenHash/i));
    await api.get('/users/00000000-0000-4000-8000-000000000000').set(asRoot).expect(404);
    const rootId = (await auth.authenticate(asRoot.Authorization)).userId;
    await api.put(roleUrl(rootId.toUpperCase(), 'admin')).set(asRoot).expect(403);
    await api.get('/users/' + fixtures[2].id).set(asRoot).expect(200);
    for (const role of ['admin', 'tech_admin']) {
      await api.put(roleUrl(tutor.id, role)).set(asTech).expect(403);
      await api.delete(roleUrl(tutor.id, role)).set(asTech).expect(403);
      await api.put(roleUrl(rootId, role)).set(asRoot).expect(403);
      await api.delete(roleUrl(rootId, role)).set(asRoot).expect(403);
    }
    await api.put(roleUrl(tutor.id, 'student')).set(asRoot).expect(400);
    await api.put(roleUrl(operator.id, 'admin')).set(asRoot).expect(204);
    const elevated = bearer(await auth.login(credentials('operator')));
    await api.put(roleUrl(tutor.id, 'tech_admin')).set(elevated).expect(204);
    await api.delete(roleUrl(tutor.id, 'tech_admin')).set(elevated).expect(204);
    await api.delete(roleUrl(operator.id, 'admin')).set(asRoot).expect(204);
    await api.put(roleUrl(tutor.id, 'admin')).set(elevated).expect(403);
    await api.get('/users/' + tutor.id).set(elevated).expect({ ...tutor });
    await api.delete(roleUrl(operator.id, 'tech_admin')).set(asRoot).expect(204);
    await api.get('/users').set(elevated).expect(403);
    await api.head('/users').set(elevated).expect(403);

    const blockedUrl = (id) => '/users/' + id + '/block';
    await api.put(roleUrl(operator.id, 'tech_admin')).set(asRoot).expect(204);
    await api.put(blockedUrl(tutor.id)).set(asTech).expect(403);
    await api.delete(blockedUrl(tutor.id)).set(asTech).expect(403);
    await api.put(blockedUrl(rootId)).set(asRoot).expect(403);
    const session = await auth.login(credentials('managed-tutor'));
    await api.put(blockedUrl(tutor.id)).set(asRoot).expect(204);
    await assert.rejects(auth.authenticate(bearer(session).Authorization), { status: 401 });
    await assert.rejects(auth.refresh(session), { status: 401 });
    await assert.rejects(auth.login(credentials('managed-tutor')), { status: 401 });
    await api.get('/users').set(bearer(session)).expect(401);
    const code = await db.query('SELECT connection_code FROM users WHERE id = $1', [tutor.id]);
    await assert.rejects(auth.register({
      ...credentials('blocked-invitation'), role: 'student', code: code[0].connection_code, consent: true,
    }), { status: 400 });
    const blocked = (await api.get('/users/' + tutor.id).set(asTech).expect(200)).body;
    assert.equal(blocked.status, 'blocked');
    await api.delete(blockedUrl(tutor.id)).set(asRoot).expect(204);
    await assert.rejects(auth.authenticate(bearer(session).Authorization), { status: 401 });
    await auth.login(credentials('managed-tutor'));
    const [pending] = await db.query("SELECT id FROM users WHERE email = 'parent@example.test'");
    await api.put(blockedUrl(pending.id)).set(asRoot).expect(204);
    await api.delete(blockedUrl(pending.id)).set(asRoot).expect(204);
    const inactive = (await api.get('/users/' + pending.id).set(asRoot).expect(200)).body;
    assert.equal(inactive.status, 'inactive');
    await assert.rejects(auth.login(credentials('parent')), { status: 401 });
  } finally {
    await app.close();
  }
}

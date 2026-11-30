import { strict as assert } from 'node:assert';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AccessTokenGuard } from '../dist/auth/access-token.guard.js';
import { ArgonPasswordHasher, AuthService } from '../dist/auth/auth.service.js';
import { AuditController } from '../dist/audit/audit.controller.js';
import { AccountWorkflows } from '../dist/auth/account-workflows.js';
import { AccountWorkflowsController } from '../dist/auth/account-workflows.controller.js';
import { UsersService } from '../dist/users/users.service.js';

/** Exercises audited workflows and the journal's independent permission against PostgreSQL. */
export async function checkAudit(db, auth, classId) {
  const password = 'Example123';
  const newPassword = 'ChangedPassword123';
  const root = await auth.login({ email: 'first-admin@example.test', password });
  const { userId: rootId } = await auth.authenticate('Bearer ' + root.accessToken);
  const users = new UsersService(db, new ArgonPasswordHasher());
  const student = await auth.login({ email: 'new@example.test', password });
  const { userId: studentId } = await auth.authenticate('Bearer ' + student.accessToken);
  const workflows = new AccountWorkflows(db, new ArgonPasswordHasher());
  const app = (await Test.createTestingModule({
    controllers: [AuditController, AccountWorkflowsController],
    providers: [
      { provide: DataSource, useValue: db },
      { provide: AuthService, useValue: auth },
      { provide: AccountWorkflows, useValue: workflows },
      { provide: APP_GUARD, useClass: AccessTokenGuard },
    ],
  }).overrideGuard(ThrottlerGuard).useValue({ canActivate: () => true }).compile()).createNestApplication();
  await app.init();
  try {
    const api = request(app.getHttpServer());
    const bearer = (session) => ({ Authorization: 'Bearer ' + session.accessToken });
    const parent = (await db.query("SELECT rr.id, rr.user_id, rr.owner_id FROM registration_requests rr JOIN users u ON u.id=rr.user_id WHERE u.email='parent@example.test'"))[0];
    await api.get('/audit').expect(401);
    await api.get('/audit').set(bearer(root)).expect(403);
    const other = await users.createTutor(rootId, { email: 'audited@example.test', password, fullName: 'Tutor' });
    const otherSession = await auth.login({ email: other.email, password });
    await db.query('INSERT INTO audit_readers (user_id) VALUES ($1)', [other.id]);
    await api.head('/audit').set(bearer(otherSession)).expect(200);
    await api.get('/audit?limit=101').set(bearer(otherSession)).expect(400);
    await api.get('/audit?beforeId=9223372036854775808').set(bearer(otherSession)).expect(400);
    const initial = (await api.get('/audit?limit=1').set(bearer(otherSession)).expect(200)).body;
    assert.equal(initial.events.length, 1);
    await assert.rejects(workflows.reviewRegistration(studentId, parent.id, 'approve'), { status: 403 });

    const originalStudent = await users.get(rootId, parent.owner_id);
    await db.query('UPDATE users SET password_hash=$2 WHERE id=$1', [originalStudent.id, await new ArgonPasswordHasher().hash(password)]);
    const originalSession = await auth.login({ email: originalStudent.email, password });
    const decision = '/registration-requests/' + parent.id + '/approve';
    const visibleRequests = (await api.get('/registration-requests').set(bearer(originalSession)).expect(200)).body;
    assert.ok(visibleRequests.some((item) => item.id === parent.id && item.ownerId === parent.owner_id));
    await api.post(decision).set(bearer(originalSession)).expect(204);
    await api.post(decision).set(bearer(originalSession)).expect(409);
    assert.deepEqual(await db.query('SELECT parent_id, student_id FROM parent_students WHERE parent_id=$1', [parent.user_id]),
      [{ parent_id: parent.user_id, student_id: parent.owner_id }]);
    const parentSession = await auth.login({ email: 'parent@example.test', password });
    await api.post('/registration-requests/' + parent.id + '/reject').set(bearer(parentSession)).expect(403);
    const [legacy] = await db.query("SELECT rr.id, rr.user_id FROM registration_requests rr JOIN users u ON u.id=rr.user_id WHERE u.email='legacy@example.test'");
    await api.post('/registration-requests/' + legacy.id + '/reject').set(bearer(root)).expect(204);
    await assert.rejects(auth.login({ email: 'legacy@example.test', password }), { status: 401 });
    const [existing] = await db.query('SELECT id, owner_id FROM registration_requests WHERE user_id = $1', [studentId]);
    await db.query('INSERT INTO tutor_students (tutor_id, student_id) VALUES ($1, $2)', [existing.owner_id, studentId]);
    await api.post('/registration-requests/' + existing.id + '/approve').set(bearer(root)).expect(204);
    const relationPath = '/relationships/parents/' + parent.user_id + '/students/' + parent.owner_id;
    await api.delete(relationPath).set(bearer(root)).expect(204);
    assert.deepEqual(await db.query('SELECT parent_id FROM parent_students WHERE parent_id=$1', [parent.user_id]), []);
    const membership = '/classes/' + classId + '/students/' + parent.owner_id;
    await api.delete(membership).set(bearer(root)).expect(204);
    await api.put(membership).set(bearer(root)).expect(204);

    await users.setRole(rootId, other.id, 'tech_admin', true);
    await assert.rejects(users.setRole(other.id, rootId, 'admin', false), { status: 403 });
    await api.post('/users/' + other.id + '/password-recovery').set(bearer(root)).expect(403);
    await db.query(`ALTER TABLE audit_events ADD CONSTRAINT test_failed_audit
      CHECK (action <> 'account.blocked' OR result <> 'success') NOT VALID`);
    try {
      await assert.rejects(users.setBlocked(rootId, other.id, true));
      assert.equal((await users.get(rootId, other.id)).status, 'active');
      await auth.authenticate(bearer(otherSession).Authorization);
    } finally {
      await db.query('ALTER TABLE audit_events DROP CONSTRAINT test_failed_audit');
    }
    await users.setBlocked(rootId, other.id, true);
    await api.get('/audit').set(bearer(otherSession)).expect(401);
    await users.setBlocked(rootId, other.id, false);
    const recoveryPath = '/users/' + parent.user_id + '/password-recovery';
    await api.post(recoveryPath).set(bearer(student)).expect(403);
    const { body: recovery } = await api.post(recoveryPath).set(bearer(root)).expect(201).expect('Cache-Control', 'no-store');
    const redeem = () => api.post('/auth/password-recovery').send({ token: recovery.token, password: newPassword });
    const redemption = await Promise.all([redeem(), redeem()]);
    assert.deepEqual(redemption.map((response) => response.status).sort((a, b) => a - b), [204, 401]);
    await assert.rejects(auth.refresh(parentSession), { status: 401 });
    await assert.rejects(auth.login({ email: 'parent@example.test', password }), { status: 401 });
    await auth.login({ email: 'parent@example.test', password: newPassword });

    const protectedRecovery = await workflows.issueRecovery(null, other.id);
    await api.post('/auth/password-recovery').send({ token: protectedRecovery.token, password: newPassword }).expect(204);
    const auditor = await auth.login({ email: other.email, password: newPassword });
    const { body: journal } = await api.get('/audit').set(bearer(auditor)).expect(200).expect('Cache-Control', 'no-store');
    const { events } = journal;
    assert.ok(events.some((event) => event.id.length > 1));
    assert.ok(events.every((event, index) => index === 0 || BigInt(events[index - 1].id) > BigInt(event.id)));
    assert.ok(events.some((event) => event.action === 'registration.approved' && event.actorId === parent.owner_id && event.objectId === parent.id && event.result === 'success'));
    assert.ok(events.some((event) => event.action === 'registration.rejected' && event.actorId === rootId && event.objectId === legacy.id && event.result === 'success'));
    assert.ok(events.some((event) => event.action === 'registration.approved' && event.objectId === parent.id && event.result === 'conflict'));
    assert.ok(events.some((event) => event.action === 'registration.approved' && event.objectId === existing.id && event.result === 'success'));
    assert.ok(!events.some((event) => event.action === 'relationship.added' && event.objectType === 'tutor_student' && event.relatedId === studentId));
    assert.ok(events.some((event) => event.action === 'relationship.added' && event.objectType === 'parent_student' && event.objectId === parent.user_id && event.relatedId === parent.owner_id));
    assert.ok(events.some((event) => event.action === 'relationship.removed' && event.objectType === 'parent_student'));
    assert.ok(events.some((event) => event.action === 'relationship.added' && event.objectType === 'class_student'));
    assert.ok(events.some((event) => event.action === 'role.assigned' && event.objectId === other.id && event.role === 'tech_admin' && event.actorId === rootId));
    assert.ok(events.some((event) => event.action === 'role.removed' && event.actorId === other.id && event.result === 'denied'));
    assert.ok(events.some((event) => event.action === 'account.blocked' && event.objectId === other.id && event.actorId === rootId && event.result === 'success'));
    assert.ok(events.some((event) => event.action === 'account.blocked' && event.objectId === other.id && event.result === 'failed'));
    assert.ok(events.some((event) => event.action === 'password.recovery_issued' && event.objectId === parent.user_id && event.actorId === rootId));
    assert.ok(events.some((event) => event.action === 'password.recovery_issued' && event.objectId === other.id && event.actorKind === 'deployment'));
    assert.ok(events.some((event) => event.action === 'password.recovered' && event.objectId === parent.user_id && event.actorId === parent.user_id));
    assert.ok(events.some((event) => event.action === 'session.revoked' && event.relatedId === parent.user_id));
    assert.ok(events.every((event) => !Number.isNaN(Date.parse(event.occurredAt))));
    const { code } = await auth.getOwnCode(parent.owner_id);
    const stored = JSON.stringify(await db.query('SELECT * FROM audit_events'));
    for (const secret of [password, newPassword, code, 'TUT-LEGACY', recovery.token, protectedRecovery.token, parentSession.accessToken, parentSession.refreshToken]) {
      assert.ok(!stored.includes(secret));
    }
    const firstPage = (await api.get('/audit?limit=2').set(bearer(auditor)).expect(200)).body;
    const nextPage = (await api.get('/audit?limit=2&beforeId=' + firstPage.nextBeforeId).set(bearer(auditor)).expect(200)).body;
    assert.deepEqual([...firstPage.events, ...nextPage.events], events.slice(0, 4));
    await db.query('DELETE FROM audit_readers WHERE user_id = $1', [other.id]);
    await api.get('/audit').set(bearer(auditor)).expect(403);
  } finally {
    await app.close();
  }
}

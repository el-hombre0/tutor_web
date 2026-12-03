import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AccessTokenGuard } from '../dist/auth/access-token.guard.js';
import { ArgonPasswordHasher, AuthService } from '../dist/auth/auth.service.js';
import { AccountWorkflows } from '../dist/auth/account-workflows.js';
import { AccountWorkflowsController } from '../dist/auth/account-workflows.controller.js';
import { ThrottlerGuard } from '@nestjs/throttler';
import { StudentsController } from '../dist/students/students.controller.js';
import { StudentsService } from '../dist/students/students.service.js';

/** Checks the pupil directory against migrated PostgreSQL and real sessions. */
export async function checkStudents(db, auth) {
  const hasher = new ArgonPasswordHasher();
  const password = 'Example123';
  const hash = await hasher.hash(password);
  async function account(name, role) {
    const email = randomUUID() + '@students.example.test';
    const [user] = await db.query(
      'INSERT INTO users (full_name, email, password_hash) VALUES ($1, $2, $3) RETURNING id',
      [name, email, hash],
    );
    await db.query('INSERT INTO user_roles SELECT $1, id FROM roles WHERE name=$2', [user.id, role]);
    return { ...user, email };
  }
  const tutor = await account('Tutor', 'tutor');
  const other = await account('Other', 'tutor');
  const parent = await account('Parent', 'parent');
  const otherParent = await account('Other Parent', 'parent');
  const direct = await account('Ученик Прямой', 'student');
  const groupOnly = await account('Ученик Групповой', 'student');
  const both = await account('Ученик Двойной', 'student');
  const foreign = await account('Ученик Чужой', 'student');
  const admin = await account('Admin', 'admin');
  const tech = await account('Tech', 'tech_admin');
  const [group, hiddenGroup, emptyGroup] = await db.query("INSERT INTO classes (name) VALUES ('Видимая'), ('Чужая'), ('Пустая') RETURNING id");
  await db.query('INSERT INTO class_tutors (class_id, tutor_id) VALUES ($1,$2),($3,$4),($5,$2)', [group.id, tutor.id, hiddenGroup.id, other.id, emptyGroup.id]);
  await db.query('INSERT INTO class_students (class_id, student_id) VALUES ($1,$2),($1,$3),($4,$2),($4,$5)', [group.id, groupOnly.id, both.id, hiddenGroup.id, direct.id]);
  await db.query('INSERT INTO tutor_students (tutor_id, student_id) VALUES ($1,$2),($1,$3),($4,$5),($4,$2)', [tutor.id, direct.id, both.id, other.id, foreign.id]);
  await db.query('INSERT INTO parent_students (parent_id, student_id) VALUES ($1,$2),($1,$3),($4,$2)', [parent.id, direct.id, groupOnly.id, otherParent.id]);
  const app = (await Test.createTestingModule({
    controllers: [StudentsController, AccountWorkflowsController],
    providers: [StudentsService, { provide: DataSource, useValue: db },
      { provide: AccountWorkflows, useValue: new AccountWorkflows(db, hasher) },
      { provide: AuthService, useValue: auth }, { provide: APP_GUARD, useClass: AccessTokenGuard }],
  }).overrideGuard(ThrottlerGuard).useValue({ canActivate: () => true }).compile()).createNestApplication();
  await app.init();
  try {
    const api = request(app.getHttpServer());
    async function bearer({ email }) {
      return { Authorization: 'Bearer ' + (await auth.login({ email, password })).accessToken };
    }
    const tutorHeaders = await bearer(tutor);
    const adminHeaders = await bearer(admin);
    const parentHeaders = await bearer(parent);
    const sorted = (values) => values.toSorted((left, right) => left.localeCompare(right));
    const ids = ({ body }) => sorted(body.students.map(({ id }) => id));
    await api.get('/students').expect(401);
    const techHeaders = await bearer(tech);
    await api.head('/students').set(tutorHeaders).expect(200);
    await api.head('/students').set(techHeaders).expect(403);
    await api.get('/students').set(techHeaders).expect(403);
    const list = await api.get('/students?q=УЧЕНИК').set(tutorHeaders).expect(200).expect('Cache-Control', 'no-store');
    assert.deepEqual(ids(list), sorted([direct.id, groupOnly.id, both.id]));
    assert.deepEqual(list.body.groups, [{ id: group.id, name: 'Видимая' }, { id: emptyGroup.id, name: 'Пустая' }]);
    assert.deepEqual(ids(await api.get('/students?q=%25').set(tutorHeaders).expect(200)), []);
    assert.deepEqual(ids(await api.get('/students?q=чужой').set(tutorHeaders).expect(200)), []);
    assert.deepEqual(ids(await api.get('/students?groupId=' + group.id).set(tutorHeaders).expect(200)), sorted([both.id, groupOnly.id]));
    assert.deepEqual(ids(await api.get('/students?groupId=' + hiddenGroup.id).set(tutorHeaders).expect(200)), []);
    assert.deepEqual(ids(await api.get('/students?q=ученик').set(adminHeaders).expect(200)), sorted([direct.id, groupOnly.id, both.id, foreign.id]));
    assert.deepEqual(ids(await api.get('/students').set(parentHeaders).expect(200)), sorted([direct.id, groupOnly.id]));
    assert.deepEqual(ids(await api.get('/students').set(await bearer(direct)).expect(200)), [direct.id]);
    await api.get('/students/' + foreign.id).set(tutorHeaders).expect(403);
    await api.get('/students/' + foreign.id).set(adminHeaders).expect(200);
    await api.get('/students/' + randomUUID()).set(tutorHeaders).expect(404);
    await api.get('/students/bad').set(tutorHeaders).expect(400);
    await api.get('/students?status=unknown').set(tutorHeaders).expect(400);
    await api.get('/students?q=%00').set(tutorHeaders).expect(400);
    const { body: card } = await api.get('/students/' + groupOnly.id).set(tutorHeaders).expect(200);
    assert.deepEqual(card, { id: groupOnly.id, fullName: 'Ученик Групповой', status: 'active',
      parents: [{ id: parent.id, fullName: 'Parent' }], tutors: [], groups: [{ id: group.id, name: 'Видимая' }],
      groupTutors: [{ id: tutor.id, fullName: 'Tutor', groups: [{ id: group.id, name: 'Видимая' }] }],
      addableGroups: [], canManageRelationships: false });
    const directCard = (await api.get('/students/' + direct.id).set(tutorHeaders).expect(200)).body;
    assert.deepEqual(directCard.tutors, [{ id: tutor.id, fullName: 'Tutor' }]);
    assert.deepEqual(directCard.groupTutors, []);
    const parentCard = (await api.get('/students/' + direct.id).set(parentHeaders).expect(200)).body;
    assert.deepEqual(parentCard.parents, [{ id: parent.id, fullName: 'Parent' }]);
    assert.deepEqual(sorted(parentCard.tutors.map(({ id }) => id)), sorted([tutor.id, other.id]));
    assert.deepEqual(parentCard.groupTutors, [{ id: other.id, fullName: 'Other', groups: [{ id: hiddenGroup.id, name: 'Чужая' }] }]);

    await db.query('UPDATE users SET student_archived_at = now() WHERE id = $1', [groupOnly.id]);
    assert.deepEqual(ids(await api.get('/students?status=archived').set(tutorHeaders).expect(200)), [groupOnly.id]);
    assert.deepEqual(ids(await api.get('/students?groupId=' + group.id).set(tutorHeaders).expect(200)), [both.id]);
    assert.deepEqual(ids(await api.get('/students?status=all&groupId=' + group.id).set(tutorHeaders).expect(200)), sorted([both.id, groupOnly.id]));
    assert.equal((await api.get('/students/' + groupOnly.id).set(tutorHeaders).expect(200)).body.status, 'archived');
    await api.put(`/classes/${emptyGroup.id}/students/${groupOnly.id}`).set(adminHeaders).expect(400);

    const email = 'approved@students.example.test';
    await auth.register({ email, password, fullName: 'Новая заявка', role: 'student', code: (await auth.getOwnCode(tutor.id)).code, consent: true });
    const [pending] = await db.query('SELECT rr.id, rr.user_id FROM registration_requests rr JOIN users u ON u.id=rr.user_id WHERE u.email=$1', [email]);
    await api.get('/students/' + pending.user_id).set(adminHeaders).expect(404);
    await api.head('/registration-requests').set(tutorHeaders).expect(200);
    await api.head('/registration-requests').set(parentHeaders).expect(403);
    await api.put(`/relationships/tutors/${tutor.id}/students/${pending.user_id}`).set(adminHeaders).expect(400);
    await api.post(`/registration-requests/${pending.id}/approve`).set(tutorHeaders).expect(204);
    assert.deepEqual(ids(await api.get('/students?q=Новая').set(tutorHeaders).expect(200)), [pending.user_id]);

    await db.query('DELETE FROM class_tutors WHERE class_id=$1 AND tutor_id=$2', [group.id, tutor.id]);
    await api.get('/students/' + groupOnly.id).set(tutorHeaders).expect(403);
    await api.get('/students/' + both.id).set(tutorHeaders).expect(200);
    await api.put(`/classes/${group.id}/tutors/${tutor.id}`).set(adminHeaders).expect(204);

    const parentLink = `/relationships/parents/${parent.id}/students/${direct.id}`;
    await api.get('/students/' + direct.id).set(parentHeaders).expect(200);
    await api.get('/students/' + groupOnly.id).set(parentHeaders).expect(200);
    await api.delete(parentLink).set(techHeaders).expect(403);
    await api.delete(parentLink).set(adminHeaders).expect(204);
    await api.get('/students/' + direct.id).set(parentHeaders).expect(403);
    await api.get('/students/' + groupOnly.id).set(parentHeaders).expect(200);
    assert.deepEqual(ids(await api.get('/students?status=all').set(parentHeaders).expect(200)), [groupOnly.id]);
    await api.put(parentLink).set(techHeaders).expect(403);
    await api.put(`/relationships/parents/${tutor.id}/students/${direct.id}`).set(adminHeaders).expect(400);
    await api.put(`/relationships/parents/${parent.id}/students/${tutor.id}`).set(adminHeaders).expect(400);
    await api.put(`/relationships/parents/${randomUUID()}/students/${direct.id}`).set(adminHeaders).expect(404);
    await Promise.all([api.put(parentLink).set(adminHeaders).expect(204), api.put(parentLink).set(adminHeaders).expect(204)]);
    await api.get('/students/' + direct.id).set(parentHeaders).expect(200);
    const [linkCount] = await db.query('SELECT count(*)::int AS count FROM parent_students WHERE parent_id=$1 AND student_id=$2', [parent.id, direct.id]);
    assert.equal(linkCount.count, 1);
    const [auditCount] = await db.query("SELECT count(*)::int AS count FROM audit_events WHERE action='relationship.added' AND result='success' AND object_type='parent_student' AND object_id=$1 AND related_id=$2", [parent.id, direct.id]);
    assert.equal(auditCount.count, 1);

    const bothPath = '/students/' + both.id;
    const tutorLink = `/relationships/tutors/${tutor.id}/students/${both.id}`;
    const targetGroup = `/classes/${emptyGroup.id}/students/${both.id}`;
    const before = (await api.get(bothPath).set(tutorHeaders).expect(200)).body;
    assert.deepEqual(before.tutors, [{ id: tutor.id, fullName: 'Tutor' }]);
    assert.deepEqual(before.addableGroups, [{ id: emptyGroup.id, name: 'Пустая' }]);
    await api.delete(tutorLink).set(adminHeaders).expect(204);
    const after = (await api.get(bothPath).set(tutorHeaders).expect(200)).body;
    assert.deepEqual(after.tutors, []);
    assert.deepEqual(after.groupTutors, before.groupTutors);
    assert.equal(after.groupTutors[0].id, tutor.id);
    assert.deepEqual(after.addableGroups, []);
    await api.put(targetGroup).set(tutorHeaders).expect(403);
    await api.put(tutorLink).set(adminHeaders).expect(204);
    await api.put(targetGroup).set(tutorHeaders).expect(204);
  } finally {
    await app.close();
  }
}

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
import { StudentEducationService } from '../dist/students/student-education.service.js';
import { GroupsController } from '../dist/groups/groups.controller.js';
import { GroupsService } from '../dist/groups/groups.service.js';
import { SubjectModulesController } from '../dist/subject-modules/subject-modules.controller.js';
import { SubjectModules } from '../dist/subject-modules/subject-modules.service.js';
import { LessonsController } from '../dist/subject-modules/lessons.controller.js';
import { ModuleLessons } from '../dist/subject-modules/lessons.service.js';
import { checkLessons } from './lessons.integration.mjs';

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
    controllers: [StudentsController, GroupsController, AccountWorkflowsController, LessonsController, SubjectModulesController],
    providers: [StudentsService, StudentEducationService, GroupsService, SubjectModules, ModuleLessons, { provide: DataSource, useValue: db },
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
      addableGroups: [], canManageRelationships: false, canFinishEducation: false });
    const directCard = (await api.get('/students/' + direct.id).set(tutorHeaders).expect(200)).body;
    assert.deepEqual(directCard.tutors, [{ id: tutor.id, fullName: 'Tutor' }]);
    assert.deepEqual(directCard.groupTutors, []);
    const parentCard = (await api.get('/students/' + direct.id).set(parentHeaders).expect(200)).body;
    assert.deepEqual(parentCard.parents, [{ id: parent.id, fullName: 'Parent' }]);
    assert.deepEqual(sorted(parentCard.tutors.map(({ id }) => id)), sorted([tutor.id, other.id]));
    assert.deepEqual(parentCard.groupTutors, [{ id: other.id, fullName: 'Other', groups: [{ id: hiddenGroup.id, name: 'Чужая' }] }]);

    const otherHeaders = await bearer(other);
    const enrolledHeaders = await bearer(groupOnly);
    const creationPath = '/modules/creation-options';
    await api.get(creationPath).expect(401);
    await api.get(creationPath).set(parentHeaders).expect(403);
    await api.get(creationPath).set(enrolledHeaders).expect(403);
    assert.deepEqual((await api.get(creationPath).set(tutorHeaders).expect(200).expect('Cache-Control', 'no-store')).body, {
      defaultTeacherId: tutor.id, canAssignTeacher: false, teachers: [{ id: tutor.id, fullName: 'Tutor' }],
    });
    await db.query('UPDATE users SET is_active=false WHERE id=$1', [other.id]);
    try {
      for (const [headers, actor] of [[adminHeaders, admin], [techHeaders, tech]]) {
        const { body: options } = await api.get(creationPath).set(headers).expect(200);
        assert.equal(options.defaultTeacherId, actor.id);
        assert.equal(options.canAssignTeacher, true);
        assert.ok(options.teachers.some(({ id }) => id === tutor.id));
        assert.ok(options.teachers.some(({ id }) => id === actor.id));
        assert.ok(options.teachers.every(({ id }) => ![other.id, groupOnly.id, parent.id].includes(id)));
      }
    } finally {
      await db.query('UPDATE users SET is_active=true WHERE id=$1', [other.id]);
    }
    const moduleInput = { subject: 'Алгебра', semester: 1, year: 2026 };
    await api.post('/modules').set(tutorHeaders).send({ ...moduleInput, semester: 3 }).expect(400);
    await api.post('/modules').set(tutorHeaders).send({ subject: 'Алгебра', semester: 1 }).expect(400);
    await api.post('/modules').set(parentHeaders).send(moduleInput).expect(403);
    await api.post('/modules').set(enrolledHeaders).send(moduleInput).expect(403);
    await api.post('/modules').set(tutorHeaders).send({ ...moduleInput, teacherId: other.id }).expect(403);
    const { body: createdModule } = await api.post('/modules').set(tutorHeaders).send(moduleInput).expect(201);
    const { body: createdStaffModule } = await api.post('/modules').set(techHeaders)
      .send({ subject: 'Геометрия', period: '2 семестр 2026', teacherId: other.id }).expect(201);
    const { body: createdAdminModule } = await api.post('/modules').set(adminHeaders).send({ ...moduleInput, subject: 'История' }).expect(201);
    const summary = ({ id, subject, period, teacher }) => ({ id, subject, period, teacher });
    const [module, staffModule, adminModule] = [createdModule, createdStaffModule, createdAdminModule].map(summary);
    assert.equal(createdStaffModule.createdById, tech.id);
    assert.equal(adminModule.teacher.id, admin.id);
    const { body: techModule } = await api.post('/modules').set(techHeaders).send(moduleInput).expect(201);
    assert.equal(techModule.teacher.id, tech.id);
    const modulePath = '/modules/' + module.id;
    await api.put(modulePath + '/groups/' + group.id).set(tutorHeaders).expect(204);
    await api.put(modulePath + '/groups/' + emptyGroup.id).set(tutorHeaders).expect(204);
    await api.put(modulePath + '/groups/' + hiddenGroup.id).set(tutorHeaders).expect(403);
    await api.put(modulePath + '/students/' + foreign.id).set(tutorHeaders).expect(403);
    await api.put(modulePath + '/students/' + direct.id).set(tutorHeaders).expect(204);
    await api.put('/modules/' + staffModule.id + '/students/' + groupOnly.id).set(techHeaders).expect(204);
    await api.put('/modules/' + adminModule.id + '/groups/' + hiddenGroup.id).set(adminHeaders).expect(204);
    await api.put(modulePath + '/teacher/' + other.id).set(tutorHeaders).expect(403);
    await api.put('/modules/' + techModule.id + '/teacher/' + other.id).set(techHeaders).expect(204);
    const reassigned = (await api.get('/modules/' + techModule.id).set(otherHeaders).expect(200)).body;
    assert.equal(reassigned.teacher.id, other.id);
    assert.equal(reassigned.createdById, tech.id);
    const enrolledModule = (await api.get(modulePath).set(enrolledHeaders).expect(200)).body;
    assert.deepEqual(enrolledModule.groups, []);
    assert.equal(enrolledModule.showGroupmates, true);
    for (const headers of [tutorHeaders, adminHeaders, techHeaders]) {
      assert.equal((await api.get(modulePath).set(headers).expect(200)).body.showGroupmates, false);
    }
    await db.query("INSERT INTO user_roles SELECT $1,id FROM roles WHERE name='tutor'", [groupOnly.id]);
    try {
      const { body: dualRoleModule } = await api.get(modulePath).set(enrolledHeaders).expect(200);
      assert.equal(dualRoleModule.canEdit, false);
      assert.equal(dualRoleModule.showGroupmates, false);
    } finally {
      await db.query("DELETE FROM user_roles WHERE user_id=$1 AND role_id=(SELECT id FROM roles WHERE name='tutor')", [groupOnly.id]);
    }
    const { body: roster } = await api.get(modulePath + '/roster').set(enrolledHeaders).expect(200);
    assert.deepEqual(roster, { participants: [{ fullName: 'Ученик Двойной' }, { fullName: 'Ученик Прямой' }],
      groupmates: [{ fullName: 'Ученик Двойной' }] });
    const directHeaders = await bearer(direct);
    await checkLessons(api, module.id, { tutor: tutorHeaders, admin: adminHeaders, learner: enrolledHeaders, peer: directHeaders, outsider: parentHeaders });
    const emptyModulesHeaders = await bearer(foreign);
    await api.head('/modules').expect(401);
    await api.head('/modules').set(parentHeaders).expect(403);
    await api.head('/modules').set(enrolledHeaders).expect(200).expect('Cache-Control', 'no-store');
    await api.head('/modules').set(emptyModulesHeaders).expect(200);
    assert.deepEqual((await api.get('/modules').set(emptyModulesHeaders).expect(200)).body, []);
    const moduleIds = ({ body }) => sorted(body.map(({ id }) => id));
    assert.deepEqual(moduleIds(await api.get('/modules').set(enrolledHeaders).expect(200).expect('Cache-Control', 'no-store')),
      sorted([module.id, staffModule.id, adminModule.id]));
    assert.deepEqual((await api.get(modulePath + '/roster').set(directHeaders).expect(200)).body, {
      participants: [{ fullName: 'Ученик Групповой' }, { fullName: 'Ученик Двойной' }], groupmates: [],
    });
    for (const headers of [parentHeaders, otherHeaders]) {
      await api.get(modulePath).set(headers).expect(403);
      await api.get(modulePath + '/roster').set(headers).expect(403);
    }
    const profilePath = '/students/' + groupOnly.id + '/modules';
    await api.get(profilePath).expect(401);
    await api.get('/students/' + groupOnly.id).set(techHeaders).expect(403);
    await api.head('/students/modules/access').set(techHeaders).expect(200);
    await api.head('/students/modules/access').set(parentHeaders).expect(403);
    const withAccess = (modules, open = modules) => modules.map(item => ({ ...item, canOpen: open.includes(item) }));
    for (const [headers, open] of [
      [tutorHeaders, [module]], [otherHeaders, [staffModule]], [parentHeaders, []],
      [enrolledHeaders, [module, staffModule, adminModule]],
      [adminHeaders, [module, staffModule, adminModule]], [techHeaders, [module, staffModule, adminModule]],
    ]) {
      const { body } = await api.get(profilePath).set(headers).expect(200).expect('Cache-Control', 'no-store');
      assert.deepEqual(body, withAccess([module, staffModule, adminModule], open));
    }
    await api.get(profilePath).set(await bearer(otherParent)).expect(403);
    const directProfile = '/students/' + direct.id + '/modules';
    assert.deepEqual((await api.get(directProfile).set(parentHeaders).expect(200)).body, withAccess([module, adminModule], []));
    assert.deepEqual((await api.get(directProfile).set(tutorHeaders).expect(200)).body, withAccess([module, adminModule], [module]));
    for (const headers of [adminHeaders, techHeaders]) {
      assert.deepEqual((await api.get(directProfile).set(headers).expect(200)).body, withAccess([module, adminModule]));
    }
    await api.get(directProfile).set(await bearer(foreign)).expect(403);
    await api.get('/students/' + direct.id + '/modules').set(enrolledHeaders).expect(403);
    await api.get('/students/' + randomUUID() + '/modules').set(techHeaders).expect(404);
    await db.query('DELETE FROM parent_students WHERE parent_id=$1 AND student_id=$2', [parent.id, groupOnly.id]);
    await api.get(profilePath).set(parentHeaders).expect(403);
    await db.query('INSERT INTO parent_students (parent_id,student_id) VALUES ($1,$2)', [parent.id, groupOnly.id]);
    const firstMembership = `/classes/${group.id}/students/${groupOnly.id}`;
    const secondMembership = `/classes/${emptyGroup.id}/students/${groupOnly.id}`;
    const duplicateMembership = `/classes/${emptyGroup.id}/students/${both.id}`;
    await api.put(secondMembership).set(adminHeaders).expect(204);
    await api.put(duplicateMembership).set(adminHeaders).expect(204);
    assert.deepEqual((await api.get(modulePath + '/roster').set(enrolledHeaders).expect(200)).body, roster);
    await api.delete(firstMembership).set(adminHeaders).expect(204);
    assert.deepEqual((await api.get(profilePath).set(enrolledHeaders).expect(200)).body, withAccess([module, staffModule, adminModule]));
    await api.get(modulePath).set(enrolledHeaders).expect(200);
    assert.deepEqual((await api.get(modulePath + '/roster').set(enrolledHeaders).expect(200)).body, roster);
    await api.delete(secondMembership).set(adminHeaders).expect(204);
    await api.get(profilePath).set(tutorHeaders).expect(403);
    await api.get(modulePath).set(enrolledHeaders).expect(403);
    await api.get(modulePath + '/roster').set(enrolledHeaders).expect(403);
    assert.deepEqual((await api.get(profilePath).set(enrolledHeaders).expect(200)).body, withAccess([staffModule, adminModule]));
    assert.deepEqual(moduleIds(await api.get('/modules').set(enrolledHeaders).expect(200)), sorted([staffModule.id, adminModule.id]));
    await api.put(firstMembership).set(adminHeaders).expect(204);
    await api.delete(duplicateMembership).set(adminHeaders).expect(204);
    assert.deepEqual(await db.query(`SELECT actor_id, related_id FROM audit_events
      WHERE action='module.created' AND object_id=$1 AND result='success'`, [staffModule.id]),
    [{ actor_id: tech.id, related_id: other.id }]);
    assert.deepEqual(await db.query(`SELECT actor_id, related_id FROM audit_events
      WHERE action='module.student_added' AND object_id=$1 AND result='success'`, [staffModule.id]),
    [{ actor_id: tech.id, related_id: groupOnly.id }]);

    const spring = (await api.post('/modules').set(tutorHeaders).send({ ...moduleInput, semester: 2 }).expect(201)).body;
    assert.notEqual(spring.id, module.id);
    assert.equal(spring.semester, 2);
    assert.equal(spring.year, 2026);
    assert.equal(spring.createdById, tutor.id);
    const springPath = '/modules/' + spring.id;
    await Promise.all([
      api.put(modulePath + '/groups/' + group.id).set(tutorHeaders).expect(204),
      api.put(springPath + '/groups/' + group.id).set(tutorHeaders).expect(204),
    ]);
    const moduleCard = (await api.get(modulePath).set(tutorHeaders).expect(200)).body;
    assert.equal(moduleCard.semester, 1);
    assert.deepEqual(sorted(moduleCard.groups.filter(({ type }) => type === 'regular').map(({ id }) => id)), sorted([group.id, emptyGroup.id]));
    const tutorModules = (await api.get('/modules').set(tutorHeaders).expect(200)).body;
    assert.deepEqual(sorted(tutorModules.map(({ id }) => id)), sorted([module.id, spring.id]));
    assert.ok((await api.get('/modules').set(enrolledHeaders).expect(200)).body.some(({ id }) => id === spring.id));
    await api.get('/modules').set(parentHeaders).expect(403);

    await Promise.all([
      api.put(modulePath + '/students/' + both.id).set(tutorHeaders).expect(204),
      api.put(modulePath + '/students/' + both.id).set(tutorHeaders).expect(204),
      api.put(springPath + '/students/' + both.id).set(adminHeaders).expect(204),
      api.put(springPath + '/students/' + both.id).set(tutorHeaders).expect(204),
    ]);
    await api.put(springPath + '/students/' + both.id).set(tutorHeaders).expect(204);
    const individualGroups = await db.query('SELECT id FROM classes WHERE individual_student_id=$1', [both.id]);
    assert.equal(individualGroups.length, 1);
    const [{ id: individualId }] = individualGroups;
    assert.deepEqual(await db.query('SELECT module_id FROM module_groups WHERE class_id=$1 ORDER BY module_id', [individualId]),
      sorted([module.id, spring.id]).map(module_id => ({ module_id })));
    const individualPath = '/classes/' + individualId;
    const individual = (await api.get(individualPath).set(adminHeaders).expect(200)).body;
    assert.equal(individual.type, 'individual');
    assert.deepEqual(individual.students.map(({ id }) => id), [both.id]);
    assert.deepEqual(individual.studentCandidates, []);
    await api.put(individualPath + '/students/' + direct.id).set(adminHeaders).expect(400);
    await api.delete(individualPath + '/students/' + both.id).set(adminHeaders).expect(400);
    await api.delete(individualPath).set(adminHeaders).expect(400);
    await assert.rejects(db.query('INSERT INTO class_students VALUES ($1,$2)', [individualId, direct.id]), { code: '23514' });
    await assert.rejects(db.query('DELETE FROM class_students WHERE class_id=$1', [individualId]), { code: '23503' });
    await api.delete(modulePath + '/groups/' + individualId).set(tutorHeaders).expect(204);
    await api.delete(springPath + '/groups/' + group.id).set(tutorHeaders).expect(204);
    assert.deepEqual(await db.query('SELECT module_id FROM module_groups WHERE class_id=$1', [individualId]), [{ module_id: spring.id }]);
    assert.deepEqual(await db.query('SELECT student_id FROM class_students WHERE class_id=$1', [individualId]), [{ student_id: both.id }]);
    assert.deepEqual(await db.query('SELECT module_id FROM module_groups WHERE class_id=$1', [group.id]), [{ module_id: module.id }]);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM class_students WHERE class_id=$1', [group.id]))[0].count, 2);
    await api.delete(springPath + '/students/' + both.id).set(tutorHeaders).expect(204);
    await api.get(springPath).set(await bearer(both)).expect(403);

    const participantsPath = springPath + '/participants';
    const candidates = (await api.get(participantsPath).set(tutorHeaders).expect(200).expect('Cache-Control', 'no-store')).body;
    assert.deepEqual(sorted(candidates.students.candidates.map(({ id }) => id)), sorted([direct.id, both.id]));
    assert.deepEqual(sorted(candidates.groups.candidates.map(({ id }) => id)), sorted([group.id, emptyGroup.id]));
    for (const headers of [adminHeaders, techHeaders]) {
      const { body } = await api.get(participantsPath).set(headers).expect(200);
      assert.ok(body.students.candidates.some(({ id }) => id === foreign.id));
      assert.ok(body.groups.candidates.some(({ id }) => id === hiddenGroup.id));
    }
    await api.get(modulePath + '/participants').set(enrolledHeaders).expect(403);
    await api.get(participantsPath).set(otherHeaders).expect(403);
    await api.put(springPath + '/students/' + direct.id).set(tutorHeaders).expect(204);
    await api.patch(springPath + '/students/' + direct.id).set(tutorHeaders).send({ replacementId: foreign.id }).expect(403);
    await api.patch(springPath + '/students/' + direct.id).set(tutorHeaders).send({ replacementId: direct.id }).expect(400);
    assert.deepEqual((await api.get(participantsPath).set(tutorHeaders).expect(200)).body.students.linked.map(({ id }) => id), [direct.id]);
    await api.patch(springPath + '/students/' + direct.id).set(tutorHeaders).send({ replacementId: both.id }).expect(204);
    await api.patch(springPath + '/students/' + direct.id).set(adminHeaders).send({ replacementId: foreign.id }).expect(409);
    assert.deepEqual((await api.get(participantsPath).set(tutorHeaders).expect(200)).body.students.linked.map(({ id }) => id), [both.id]);
    assert.deepEqual(await db.query('SELECT id FROM classes WHERE individual_student_id=$1', [foreign.id]), []);
    await api.get(modulePath).set(directHeaders).expect(200);
    await api.get(springPath).set(directHeaders).expect(403);
    await api.delete(springPath + '/students/' + both.id).set(techHeaders).expect(204);

    await api.put(springPath + '/groups/' + group.id).set(adminHeaders).expect(204);
    await api.put(springPath + '/groups/' + hiddenGroup.id).set(techHeaders).expect(204);
    await api.patch(springPath + '/groups/' + group.id).set(adminHeaders).send({ replacementId: hiddenGroup.id }).expect(409);
    await api.patch(springPath + '/groups/' + group.id).set(techHeaders).send({ replacementId: emptyGroup.id }).expect(204);
    const edited = (await api.get(participantsPath).set(techHeaders).expect(200)).body;
    assert.deepEqual(sorted(edited.groups.linked.map(({ id }) => id)), sorted([emptyGroup.id, hiddenGroup.id]));
    assert.deepEqual(edited.students.linked, []);
    assert.deepEqual(await db.query('SELECT module_id FROM module_groups WHERE class_id=$1', [group.id]), [{ module_id: module.id }]);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM class_students WHERE class_id=$1', [group.id]))[0].count, 2);
    await api.delete(springPath + '/groups/' + emptyGroup.id).set(tutorHeaders).expect(204);
    await api.delete(springPath + '/groups/' + hiddenGroup.id).set(adminHeaders).expect(204);

    const { body: editable } = await api.post('/modules').set(tutorHeaders).send({ ...moduleInput, subject: 'Редактируемый модуль' }).expect(201);
    const editPath = '/modules/' + editable.id;
    await api.put(editPath + '/groups/' + group.id).set(tutorHeaders).expect(204);
    await api.put(editPath + '/teacher/' + other.id).set(adminHeaders).expect(204);
    assert.equal((await api.get(editPath).set(tutorHeaders).expect(200)).body.canEdit, true);
    assert.equal((await api.get(editPath).set(otherHeaders).expect(200)).body.canEdit, false);
    assert.equal((await api.get(editPath).set(enrolledHeaders).expect(200)).body.canEdit, false);
    assert.ok(moduleIds(await api.get('/modules').set(tutorHeaders).expect(200)).includes(editable.id));
    await api.get(editPath + '/roster').set(tutorHeaders).expect(403);
    const changes = { subject: ' Алгебра и геометрия ', semester: 2, year: 2027 };
    await api.patch(editPath).send(changes).expect(401);
    await api.patch(editPath).set(otherHeaders).send(changes).expect(403);
    await api.patch(editPath).set(enrolledHeaders).send(changes).expect(403);
    await api.patch(editPath).set(parentHeaders).send(changes).expect(403);
    await api.patch(editPath).set(tutorHeaders).send({ ...changes, teacherId: tutor.id }).expect(403);
    await api.patch(editPath).set(tutorHeaders).send({ ...changes, year: 999 }).expect(400);
    await api.patch(editPath).set(tutorHeaders).send(changes).expect(204);
    const { body: editedModule } = await api.get(editPath).set(enrolledHeaders).expect(200);
    assert.equal(editedModule.subject, changes.subject.trim());
    assert.equal(editedModule.period, '2 семестр 2027');
    assert.equal(editedModule.createdById, tutor.id);
    assert.equal(editedModule.teacher.id, other.id);
    await api.patch(editPath).set(adminHeaders).send({ ...changes, teacherId: groupOnly.id }).expect(400);
    await api.patch(editPath).set(adminHeaders).send({ ...changes, subject: 'Изменено администратором' }).expect(204);
    await api.patch(editPath).set(techHeaders).send({ ...changes, subject: 'Изменено техадминистратором', teacherId: tutor.id }).expect(204);
    const { body: afterEdit } = await api.get(editPath).set(adminHeaders).expect(200);
    assert.equal(afterEdit.subject, 'Изменено техадминистратором');
    assert.equal(afterEdit.teacher.id, tutor.id);
    assert.equal(afterEdit.createdById, tutor.id);
    assert.deepEqual(afterEdit.groups.map(({ id }) => id), [group.id]);
    assert.deepEqual(await db.query("SELECT actor_id FROM audit_events WHERE action='module.updated' AND object_id=$1 AND result='success' ORDER BY id", [editable.id]),
      [tutor, admin, tech].map(({ id }) => ({ actor_id: id })));
    await api.delete(editPath + '/groups/' + group.id).set(tutorHeaders).expect(204);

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

    await api.head('/classes').set(techHeaders).expect(403);
    await api.head('/classes').set(parentHeaders).expect(200);
    assert.deepEqual((await api.get('/classes').set(tutorHeaders).expect(200)).body.groups.map(({ id }) => id), [group.id, emptyGroup.id]);
    await api.get('/classes/' + hiddenGroup.id).set(tutorHeaders).expect(403);
    const activeRoster = (await api.get('/classes/' + group.id).set(tutorHeaders).expect(200)).body;
    assert.deepEqual(activeRoster.students.map(({ id }) => id), [both.id]);
    await api.post('/classes').set(parentHeaders).send({ name: 'Группа' }).expect(403);
    await api.post('/classes').set(tutorHeaders).send({ name: 'Группа', tutorId: other.id }).expect(403);
    await api.post('/classes').set(tutorHeaders).send({ name: ' ' }).expect(400);
    await api.post('/classes').set(adminHeaders).send({ name: 'Без преподавателя' }).expect(400);
    await api.post('/classes').set(adminHeaders).send({ name: 'Неверная роль', tutorId: direct.id }).expect(400);
    assert.ok((await api.get('/classes').set(adminHeaders).expect(200)).body.tutorCandidates.some(({ id }) => id === other.id));

    const { body: created } = await api.post('/classes').set(tutorHeaders).send({ name: ' Новая группа ' }).expect(201);
    const path = '/classes/' + created.id;
    assert.equal(created.name, 'Новая группа');
    let details = (await api.get(path).set(tutorHeaders).expect(200)).body;
    assert.deepEqual(details.tutors, [{ id: tutor.id, fullName: 'Tutor' }]);
    assert.deepEqual(details.students, []);
    assert.equal(details.canManage, true);
    assert.ok(details.studentCandidates.some(({ id }) => id === direct.id));
    assert.ok(details.studentCandidates.every(({ id }) => id !== groupOnly.id && id !== foreign.id));
    await api.get('/classes/' + randomUUID()).set(tutorHeaders).expect(404);
    await api.patch('/classes/' + hiddenGroup.id).set(tutorHeaders).send({ name: 'Чужое имя' }).expect(403);
    await api.delete('/classes/' + hiddenGroup.id).set(tutorHeaders).expect(403);
    await api.put(`/classes/${hiddenGroup.id}/students/${direct.id}`).set(tutorHeaders).expect(403);
    await api.put(`${path}/students/${foreign.id}`).set(tutorHeaders).expect(403);
    await api.put(`${path}/tutors/${other.id}`).set(tutorHeaders).expect(403);
    await api.patch(path).set(tutorHeaders).send({ name: 'Переименована' }).expect(204);
    await api.put(`${path}/students/${direct.id}`).set(tutorHeaders).expect(204);
    details = (await api.get(path).set(tutorHeaders).expect(200)).body;
    assert.equal(details.name, 'Переименована');
    assert.deepEqual(details.students.map(({ id }) => id), [direct.id]);
    assert.ok(details.studentCandidates.every(({ id }) => id !== direct.id));
    const studentHeaders = await bearer(direct);
    for (const headers of [studentHeaders, parentHeaders]) {
      assert.ok((await api.get('/classes').set(headers).expect(200)).body.groups.some(({ id }) => id === created.id));
      const readOnly = (await api.get(path).set(headers).expect(200)).body;
      assert.deepEqual(readOnly.tutors, details.tutors);
      assert.deepEqual(readOnly.students, []);
      assert.deepEqual(readOnly.studentCandidates, []);
      assert.equal(readOnly.canManage, false);
      await api.get('/classes/' + emptyGroup.id).set(headers).expect(403);
    }
    await api.delete(`${path}/students/${direct.id}`).set(tutorHeaders).expect(204);
    await api.get(path).set(studentHeaders).expect(403);
    await api.get('/students/' + direct.id).set(tutorHeaders).expect(200);
    await api.delete(path).set(tutorHeaders).expect(204);
    await api.get(path).set(adminHeaders).expect(404);

    const adminGroup = (await api.post('/classes').set(adminHeaders).send({ name: 'Общая', tutorId: other.id }).expect(201)).body;
    const adminPath = '/classes/' + adminGroup.id;
    await api.put(`${adminPath}/tutors/${tutor.id}`).set(adminHeaders).expect(204);
    await api.put(`${adminPath}/students/${foreign.id}`).set(adminHeaders).expect(204);
    await api.delete(`${adminPath}/tutors/${tutor.id}`).set(adminHeaders).expect(204);
    await api.get(adminPath).set(tutorHeaders).expect(403);
    await api.put(`${adminPath}/tutors/${tutor.id}`).set(adminHeaders).expect(204);
    assert.equal((await api.get(adminPath).set(adminHeaders).expect(200)).body.tutors.length, 2);
    await api.get('/students/' + foreign.id).set(tutorHeaders).expect(200);
    await api.delete(`${adminPath}/students/${foreign.id}`).set(tutorHeaders).expect(204);
    await api.get('/students/' + foreign.id).set(tutorHeaders).expect(403);
    await api.put(`${adminPath}/students/${foreign.id}`).set(adminHeaders).expect(204);
    await api.delete(`${adminPath}/students/${foreign.id}`).set(adminHeaders).expect(204);
    await api.put(`${adminPath}/students/${foreign.id}`).set(adminHeaders).expect(204);
    await api.put(`${adminPath}/students/${direct.id}`).set(adminHeaders).expect(204);
    await api.patch(adminPath).set(adminHeaders).send({ name: 'Общая группа' }).expect(204);
    await api.delete(adminPath).set(adminHeaders).expect(204);
    await api.get(adminPath).set(tutorHeaders).expect(404);
    await api.get(adminPath).set(studentHeaders).expect(404);
    assert.ok((await api.get('/classes').set(parentHeaders).expect(200)).body.groups.every(({ id }) => id !== adminGroup.id));
    await api.get('/students/' + foreign.id).set(tutorHeaders).expect(403);
    await api.get('/students/' + foreign.id).set(await bearer(other)).expect(200);
    const preserved = (await api.get('/students/' + direct.id).set(tutorHeaders).expect(200)).body;
    assert.deepEqual(preserved.tutors, directCard.tutors);
    assert.ok(preserved.groups.every(({ id }) => id !== adminGroup.id));
    await api.get('/students/' + direct.id).set(parentHeaders).expect(200);
    await checkEducation({ api, db, auth, password, account, bearer, adminHeaders, tutorHeaders, parentHeaders, techHeaders, tutor, other, parent, admin });
  } finally {
    await app.close();
  }
}

async function checkEducation({ api, db, auth, password, account, bearer, adminHeaders, tutorHeaders, parentHeaders, techHeaders, tutor, other, parent, admin }) {
  const third = await account('Third tutor', 'tutor');
  const inactive = await account('Inactive recipient', 'tutor');
  const finish = await account('Завершение', 'student');
  const archive = await account('Архивирование', 'student');
  const transfer = await account('Передача', 'student');
  const race = await account('Конкурентная передача', 'student');
  await db.query('UPDATE users SET is_active = false WHERE id = $1', [inactive.id]);
  const [solo, shared] = await db.query("INSERT INTO classes (name) VALUES ('Индивидуальная'), ('Совместная') RETURNING id");
  await db.query('INSERT INTO class_tutors VALUES ($1,$3),($2,$3),($2,$4)', [solo.id, shared.id, tutor.id, other.id]);
  for (const student of [finish, archive, transfer, race]) {
    await db.query('INSERT INTO class_students VALUES ($1,$3),($2,$3)', [solo.id, shared.id, student.id]);
    await db.query('INSERT INTO tutor_students (tutor_id, student_id) VALUES ($1,$3),($2,$3)', [tutor.id, third.id, student.id]);
    await db.query('INSERT INTO parent_students VALUES ($1,$2)', [parent.id, student.id]);
  }
  const otherHeaders = await bearer(other);
  const thirdHeaders = await bearer(third);
  const card = (student, headers = adminHeaders) => api.get('/students/' + student.id).set(headers);
  const run = (student, operation, preview, headers, body = {}) =>
    api.post(`/students/${student.id}/${operation}${preview ? '/preview' : ''}`).set(headers).send(body);
  const effects = (plan) => Object.fromEntries(plan.groups.map(({ id, effect }) => [id, effect]));
  const snapshot = async (student) => ({
    tutors: await db.query('SELECT tutor_id FROM tutor_students WHERE student_id = $1 ORDER BY tutor_id', [student.id]),
    groups: await db.query('SELECT class_id FROM class_students WHERE student_id = $1 ORDER BY class_id', [student.id]),
    parents: await db.query('SELECT parent_id FROM parent_students WHERE student_id = $1 ORDER BY parent_id', [student.id]),
  });
  const transferInput = (targetTutorId) => ({ sourceTutorId: tutor.id, targetTutorId });
  const finishBefore = await snapshot(finish);
  await run(finish, 'finish', true, otherHeaders).expect(403);
  assert.equal((await card(finish, tutorHeaders).expect(200)).body.canFinishEducation, true);
  const finishPlan = (await run(finish, 'finish', true, tutorHeaders).expect(200)).body;
  assert.equal(finishPlan.sourceTutor.id, tutor.id);
  assert.deepEqual(effects(finishPlan), { [solo.id]: 'leave', [shared.id]: 'keep' });
  assert.equal(finishPlan.groups.find(({ id }) => id === shared.id).tutors.length, 2);
  assert.deepEqual(await snapshot(finish), finishBefore);
  await run(finish, 'finish', false, tutorHeaders, { revision: finishPlan.revision }).expect(204);
  assert.deepEqual(await snapshot(finish), {
    tutors: [{ tutor_id: third.id }], groups: [{ class_id: shared.id }], parents: finishBefore.parents,
  });
  await run(finish, 'finish', false, tutorHeaders, { revision: finishPlan.revision }).expect(403);
  assert.equal((await card(finish, tutorHeaders).expect(200)).body.canFinishEducation, false);
  await card(finish, thirdHeaders).expect(200);
  await card(finish, parentHeaders).expect(200);

  const archiveSession = await auth.login({ email: archive.email, password });
  const archiveHeaders = { Authorization: 'Bearer ' + archiveSession.accessToken };
  for (const headers of [tutorHeaders, parentHeaders, archiveHeaders, techHeaders]) {
    await run(archive, 'archive', true, headers).expect(403);
    await run(archive, 'archive', false, headers, { revision: '0'.repeat(64) }).expect(403);
  }
  const archiveBefore = await snapshot(archive);
  const archivePlan = (await run(archive, 'archive', true, adminHeaders).expect(200)).body;
  assert.deepEqual(effects(archivePlan), { [solo.id]: 'hide-from-roster', [shared.id]: 'hide-from-roster' });
  assert.ok(archivePlan.groups.every(({ students }) => students.some(({ id }) => id === archive.id)));
  await run(archive, 'archive', false, adminHeaders, { revision: archivePlan.revision }).expect(204);
  await run(archive, 'archive', false, adminHeaders, { revision: archivePlan.revision }).expect(409);
  assert.deepEqual(await snapshot(archive), archiveBefore);
  assert.equal((await card(archive).expect(200)).body.status, 'archived');
  assert.deepEqual((await card(archive).expect(200)).body.addableGroups, []);
  await card(archive, archiveHeaders).expect(200);
  await auth.refresh({ refreshToken: archiveSession.refreshToken });
  await card(archive, parentHeaders).expect(200);
  const archived = (await api.get('/students?status=archived&q=Архивирование').set(adminHeaders).expect(200)).body.students;
  assert.deepEqual(archived.map(({ id }) => id), [archive.id]);
  const roster = (await api.get('/classes/' + shared.id).set(adminHeaders).expect(200)).body;
  assert.ok(!roster.students.some(({ id }) => id === archive.id));
  assert.ok(!roster.studentCandidates.some(({ id }) => id === archive.id));

  await run(transfer, 'transfer', true, tutorHeaders, transferInput(other.id)).expect(403);
  await run(transfer, 'transfer', true, adminHeaders, transferInput(inactive.id)).expect(400);
  await run(transfer, 'transfer', true, adminHeaders, transferInput(tutor.id)).expect(400);
  await run(transfer, 'transfer', false, adminHeaders, transferInput(other.id)).expect(400);
  const transferBefore = await snapshot(transfer);
  const input = transferInput(third.id);
  const plan = (await run(transfer, 'transfer', true, adminHeaders, input).expect(200)).body;
  assert.equal(plan.alreadyLinked, true);
  assert.equal(plan.targetTutor.id, third.id);
  assert.deepEqual(effects(plan), { [solo.id]: 'leave', [shared.id]: 'keep' });

  const rollbackInput = transferInput(other.id);
  const rollbackPlan = (await run(transfer, 'transfer', true, adminHeaders, rollbackInput).expect(200)).body;
  assert.equal(rollbackPlan.alreadyLinked, false);
  await db.query("ALTER TABLE audit_events ADD CONSTRAINT test_education_rollback CHECK (action <> 'student.transferred' OR result <> 'success')");
  try {
    await run(transfer, 'transfer', false, adminHeaders, { ...rollbackInput, revision: rollbackPlan.revision }).expect(500);
    assert.deepEqual(await snapshot(transfer), transferBefore);
  } finally {
    await db.query('ALTER TABLE audit_events DROP CONSTRAINT test_education_rollback');
  }
  await api.put(`/classes/${solo.id}/tutors/${other.id}`).set(adminHeaders).expect(204);
  await run(transfer, 'transfer', false, adminHeaders, { ...input, revision: plan.revision }).expect(409);
  assert.deepEqual(await snapshot(transfer), transferBefore);
  await api.delete(`/classes/${solo.id}/tutors/${other.id}`).set(adminHeaders).expect(204);
  const refreshed = (await run(transfer, 'transfer', true, adminHeaders, input).expect(200)).body;
  await run(transfer, 'transfer', false, adminHeaders, { ...input, revision: refreshed.revision }).expect(204);
  await run(transfer, 'transfer', false, adminHeaders, { ...input, revision: refreshed.revision }).expect(409);
  assert.deepEqual(await snapshot(transfer), {
    tutors: [{ tutor_id: third.id }], groups: [{ class_id: shared.id }], parents: transferBefore.parents,
  });
  await card(transfer, tutorHeaders).expect(200);
  await api.delete(`/classes/${shared.id}/students/${transfer.id}`).set(adminHeaders).expect(204);
  await card(transfer, tutorHeaders).expect(403);
  await card(transfer, parentHeaders).expect(200);
  await card(transfer, thirdHeaders).expect(200);

  const fourth = await account('New recipient', 'tutor');
  const fourthHeaders = await bearer(fourth);
  await card(race, fourthHeaders).expect(403);
  const attempts = [fourth.id, other.id].map(transferInput);
  const previews = await Promise.all(attempts.map((body) => run(race, 'transfer', true, adminHeaders, body).expect(200)));
  assert.ok(previews.every(({ body }) => body.alreadyLinked === false));
  const results = await Promise.all(attempts.map((body, index) =>
    run(race, 'transfer', false, adminHeaders, { ...body, revision: previews[index].body.revision })));
  assert.deepEqual(results.map(({ status }) => status).sort((a, b) => a - b), [204, 409]);
  const winner = results.findIndex(({ status }) => status === 204);
  await card(race, [fourthHeaders, otherHeaders][winner]).expect(200);
  const raceAfter = await snapshot(race);
  assert.deepEqual(new Set(raceAfter.tutors.map(({ tutor_id }) => tutor_id)), new Set([third.id, attempts[winner].targetTutorId]));
  assert.deepEqual(raceAfter.groups, [{ class_id: shared.id }]);
  const events = await db.query("SELECT action, result FROM audit_events WHERE actor_id = $1 AND object_id = $2 AND action = 'student.transferred'", [admin.id, race.id]);
  assert.deepEqual(events.map(({ result }) => result).sort((a, b) => a.localeCompare(b)), ['conflict', 'success']);
}

import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../dist/database/config.js';
import { seedDemoData } from '../dist/database/seed.js';
import { AuthService, ArgonPasswordHasher } from '../dist/auth/auth.service.js';
import { checkAudit } from './audit.integration.mjs';
import { checkUserManagement } from './users.integration.mjs';
import { checkStudents } from './students.integration.mjs';
import { checkMaterials } from './materials.integration.mjs';
import { checkMaterialUploads } from './material-uploads.integration.mjs';
import { JwtService } from '@nestjs/jwt';

const env = {
  POSTGRES_HOST: process.env.PGHOST,
  POSTGRES_PORT: process.env.PGPORT,
  POSTGRES_USER: process.env.PGUSER,
  POSTGRES_PASSWORD: process.env.PGPASSWORD,
  POSTGRES_DB: process.env.PGDATABASE,
  ...process.env,
};
const options = databaseOptions(env);
const schema = `test_${randomUUID().replaceAll('-', '')}`;
const admin = new Client({ host: options.host, port: options.port, user: options.username, password: options.password, database: options.database });
await admin.connect();
try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const schemaOptions = { schema, extra: { options: `-c search_path=${schema}` } };
  const legacySource = new DataSource({ ...options, ...schemaOptions, migrations: options.migrations.slice(0, 6) });
  const stageThreeClassId = randomUUID();
  const stageThreeStudentId = randomUUID();
  const stageThreeTutorId = randomUUID();
  const legacyModuleId = randomUUID();
  await legacySource.initialize();
  try {
    await legacySource.runMigrations();
    await legacySource.query("INSERT INTO classes (id, name) VALUES ($1, 'Stage three')", [stageThreeClassId]);
    await legacySource.query(`INSERT INTO users (id, email, password_hash, full_name) VALUES
      ($1, 'legacy-student@migration.test', 'hash', 'Stage three student'),
      ($2, 'legacy-tutor@migration.test', 'hash', 'Stage three tutor')`, [stageThreeStudentId, stageThreeTutorId]);
    await legacySource.query('INSERT INTO class_students VALUES ($1,$2)', [stageThreeClassId, stageThreeStudentId]);
    await legacySource.query('INSERT INTO class_tutors VALUES ($1,$2)', [stageThreeClassId, stageThreeTutorId]);
  } finally { await legacySource.destroy(); }

  const stageFiveSource = new DataSource({ ...options, ...schemaOptions, migrations: options.migrations.slice(0, 8) });
  await stageFiveSource.initialize();
  try {
    await stageFiveSource.runMigrations();
    await stageFiveSource.query(`INSERT INTO subject_modules (id, subject, period, teacher_id)
      VALUES ($1, 'Legacy module', '2 семестр 2025', $2)`, [legacyModuleId, stageThreeTutorId]);
    await stageFiveSource.query(`INSERT INTO audit_events (actor_kind, actor_id, action, object_type, object_id, result)
      VALUES ('user',$1,'module.created','module',$2,'success')`, [stageThreeTutorId, legacyModuleId]);
    await stageFiveSource.query('INSERT INTO module_students VALUES ($1,$2)', [legacyModuleId, stageThreeStudentId]);
    await stageFiveSource.query('INSERT INTO module_groups VALUES ($1,$2)', [legacyModuleId, stageThreeClassId]);
  } finally { await stageFiveSource.destroy(); }

  const dataSource = new DataSource({ ...databaseOptions(env, true), ...schemaOptions });
  await dataSource.initialize();
  try {
    assert.equal(await dataSource.showMigrations(), false);
    assert.deepEqual(await dataSource.query('SELECT type FROM classes WHERE id=$1', [stageThreeClassId]), [{ type: 'regular' }]);
    assert.deepEqual(await dataSource.query('SELECT student_id FROM class_students WHERE class_id=$1', [stageThreeClassId]), [{ student_id: stageThreeStudentId }]);
    assert.deepEqual(await dataSource.query('SELECT tutor_id FROM class_tutors WHERE class_id=$1', [stageThreeClassId]), [{ tutor_id: stageThreeTutorId }]);
    assert.deepEqual(await dataSource.query('SELECT semester, year, created_by_id FROM subject_modules WHERE id=$1', [legacyModuleId]),
      [{ semester: 2, year: 2025, created_by_id: stageThreeTutorId }]);
    assert.deepEqual(await dataSource.query(`SELECT c.type, cs.student_id FROM module_groups mg JOIN classes c ON c.id=mg.class_id
      JOIN class_students cs ON cs.class_id=c.id WHERE mg.module_id=$1 ORDER BY c.type`, [legacyModuleId]),
    [{ type: 'individual', student_id: stageThreeStudentId }, { type: 'regular', student_id: stageThreeStudentId }]);
    const roles = await dataSource.query('SELECT name FROM roles ORDER BY name');
    assert.deepEqual(roles.map((role) => role.name), ['admin', 'parent', 'student', 'tech_admin', 'tutor']);
    const users = await dataSource.query(`INSERT INTO users (email, password_hash, full_name) VALUES ('a@example.test', 'hash', 'Tutor'), ('b@example.test', 'hash', 'Tutor 2'), ('c@example.test', 'hash', 'Student') RETURNING id`);
    await checkMaterials(dataSource, users[0].id, users[2].id, stageThreeClassId);
    await dataSource.query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE name='tutor'", [users[0].id]);
    const codes = await dataSource.query('SELECT id, connection_code FROM users WHERE id=ANY($1::uuid[]) ORDER BY email', [users.map(({ id }) => id)]);
    assert.equal(new Set(codes.map((user) => user.connection_code)).size, 3);
    assert.ok(codes.every((user) => /^[0-9A-F]{32}$/.test(user.connection_code)));
    const tutorCode = codes.find((user) => user.id === users[0].id).connection_code;
    const studentCode = codes.find((user) => user.id === users[2].id).connection_code;
    await dataSource.query("INSERT INTO auth_invitations (code_hash, issuer_id, role) VALUES ($1, $2, 'student')", [createHash('sha256').update('TUT-LEGACY').digest('hex'), users[0].id]);
    assert.deepEqual(await authLegacy(dataSource, users[0].id), true);
    await dataSource.query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE name='student'", [users[2].id]);
    process.env.JWT_ACCESS_SECRET = 'test-only-secret-with-at-least-32-characters';
    await checkMaterialUploads(dataSource, users[0].id, users[2].id, stageThreeClassId);
    const auth = new AuthService(dataSource, new ArgonPasswordHasher(), new JwtService());
    await assert.rejects(auth.register({ email: 'new@example.test', password: 'Example123', fullName: 'Student', role: 'student', code: 'INVALID', consent: true }));
    assert.deepEqual(await auth.register({ email: 'new@example.test', password: 'Example123', fullName: 'Student', role: 'student', code: tutorCode.toLowerCase(), consent: true }), { status: 'pending' });
    const requests = await dataSource.query("SELECT owner_id, status FROM registration_requests WHERE user_id=(SELECT id FROM users WHERE email='new@example.test')");
    assert.equal(requests[0].owner_id, users[0].id);
    assert.equal(requests[0].status, 'pending');
    await assert.rejects(auth.register({ email: 'incorrect@example.test', password: 'Example123', fullName: 'Parent', role: 'parent', code: tutorCode, consent: true }));
    assert.deepEqual(await auth.register({ email: 'parent@example.test', password: 'Example123', fullName: 'Parent', role: 'parent', code: studentCode, consent: true }), { status: 'pending' });
    const parentRequest = await dataSource.query("SELECT owner_id FROM registration_requests WHERE user_id=(SELECT id FROM users WHERE email='parent@example.test')");
    assert.equal(parentRequest[0].owner_id, users[2].id);
    await dataSource.query('UPDATE users SET is_active=false WHERE id=$1', [users[2].id]);
    await assert.rejects(auth.register({ email: 'disabled@example.test', password: 'Example123', fullName: 'Parent', role: 'parent', code: studentCode, consent: true }));
    await dataSource.query('UPDATE users SET is_active=true WHERE id=$1', [users[2].id]);
    await assert.rejects(auth.login({ email: 'new@example.test', password: 'Example123' }));
    await dataSource.query("UPDATE users SET is_active=true WHERE email='new@example.test'");
    await assert.rejects(auth.login({ email: 'new@example.test', password: 'WrongPassword1' }));
    const token = await auth.login({ email: 'new@example.test', password: 'Example123' });
    const jwt = new JwtService();
    const { sub, sid, roles: userRoles } = jwt.verify(token.accessToken, { secret: process.env.JWT_ACCESS_SECRET });
    assert.equal(userRoles[0], 'student');
    const [saved] = await dataSource.query('SELECT token_hash FROM refresh_sessions WHERE id=$1', [sid]);
    assert.equal(saved.token_hash, createHash('sha256').update(token.refreshToken).digest('hex'));
    const principal = await auth.authenticate(`Bearer ${token.accessToken}`);
    const ownCode = await auth.getOwnCode(principal.userId);
    assert.match(ownCode.code, /^[0-9A-F]{32}$/);
    await assert.rejects(auth.authenticate('Bearer invalid'), { status: 401 });

    const expired = jwt.sign({ sub, sid }, { secret: process.env.JWT_ACCESS_SECRET, expiresIn: -1 });
    await assert.rejects(auth.authenticate(`Bearer ${expired}`), { status: 401 });
    const attempts = await Promise.allSettled([auth.refresh(token), auth.refresh(token)]);
    const [successful] = attempts.filter((attempt) => attempt.status === 'fulfilled');
    assert.equal(attempts.filter((attempt) => attempt.status === 'fulfilled').length, 1);
    assert.equal(attempts.find((attempt) => attempt.status === 'rejected').reason.getStatus(), 401);
    assert.notEqual(successful.value.refreshToken, token.refreshToken);
    assert.equal((await auth.authenticate(`Bearer ${successful.value.accessToken}`)).sessionId, sid);
    await assert.rejects(auth.refresh(token), { status: 401 });
    await assert.rejects(auth.revokeSession(users[0].id, sid), { status: 404 });
    await auth.logout(successful.value);
    await assert.rejects(auth.refresh(successful.value), { status: 401 });
    await assert.rejects(auth.authenticate(`Bearer ${successful.value.accessToken}`), { status: 401 });

    const other = await auth.login({ email: 'new@example.test', password: 'Example123' });
    const otherPrincipal = await auth.authenticate(`Bearer ${other.accessToken}`);
    await auth.revokeSession(otherPrincipal.userId, otherPrincipal.sessionId);
    await assert.rejects(auth.refresh(other), { status: 401 });
    const active = await auth.login({ email: 'new@example.test', password: 'Example123' });
    const activePrincipal = await auth.authenticate(`Bearer ${active.accessToken}`);
    await dataSource.query('UPDATE refresh_sessions SET expires_at=now() WHERE id=$1', [activePrincipal.sessionId]);
    await assert.rejects(auth.refresh(active), { status: 401 });
    await assert.rejects(auth.authenticate(`Bearer ${active.accessToken}`), { status: 401 });

    const disabled = await auth.login({ email: 'new@example.test', password: 'Example123' });
    await dataSource.query("UPDATE users SET is_active=false WHERE email='new@example.test'");
    await assert.rejects(auth.authenticate(`Bearer ${disabled.accessToken}`), { status: 401 });
    await assert.rejects(auth.refresh(disabled), { status: 401 });
    const group = await dataSource.query(`INSERT INTO classes (name) VALUES ('Test') RETURNING id`);
    await dataSource.query('INSERT INTO tutor_students (tutor_id, student_id) VALUES ($1, $2)', [users[0].id, users[2].id]);
    await dataSource.query('INSERT INTO class_tutors (class_id, tutor_id) VALUES ($1, $2), ($1, $3)', [group[0].id, users[0].id, users[1].id]);
    await dataSource.query('INSERT INTO class_students (class_id, student_id) VALUES ($1, $2)', [group[0].id, users[2].id]);
    const savedClass = await dataSource.getRepository('SchoolClass').findOneOrFail({ where: { id: group[0].id }, relations: { tutors: true, students: true } });
    assert.equal(savedClass.tutors.length, 2);
    assert.equal(savedClass.students.length, 1);
    assert.equal('passwordHash' in savedClass.students[0], false);
    await dataSource.transaction((manager) => seedDemoData(manager));
    await dataSource.transaction((manager) => seedDemoData(manager));
    const demo = await dataSource.query("SELECT count(*)::int AS count FROM users WHERE email LIKE '%@example.test' AND email LIKE 'demo.%'");
    assert.equal(demo[0].count, 7);
    const demoClasses = await dataSource.query("SELECT count(*)::int AS count FROM classes WHERE id IN ('10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002')");
    assert.equal(demoClasses[0].count, 2);
    const count = await dataSource.query('SELECT count(*)::int AS count FROM class_tutors WHERE class_id = $1', [group[0].id]);
    assert.equal(count[0].count, 2);
    await assert.rejects(dataSource.query('INSERT INTO tutor_students (tutor_id, student_id) VALUES ($1, $1)', [users[0].id]));
    await dataSource.query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE name='tutor'", [users[1].id]);
    await checkUserManagement(dataSource, auth, users);
    await dataSource.query("UPDATE users SET is_active=true WHERE email='new@example.test'");
    await checkAudit(dataSource, auth, group[0].id);
    await checkStudents(dataSource, auth);
    assert.deepEqual(await auth.getOwnProfile(sub), { fullName: 'Student', email: 'new@example.test' });
    const profileTokens = await auth.login({ email: 'new@example.test', password: 'Example123' });
    const profileSession = await auth.authenticate(`Bearer ${profileTokens.accessToken}`);
    const changes = { fullName: ' Новый Ученик ', email: ' Updated@Example.test ' };
    await assert.rejects(auth.updateOwnProfile(sub, profileSession.sessionId, changes), { status: 403 });
    await assert.rejects(auth.updateOwnProfile(sub, profileSession.sessionId, { ...changes, currentPassword: 'Wrong123' }), { status: 403 });
    await assert.rejects(auth.updateOwnProfile(sub, profileSession.sessionId, { ...changes, email: 'A@Example.test', currentPassword: 'Example123' }), { status: 409 });
    await assert.rejects(auth.updateOwnProfile(sub, profileSession.sessionId, { ...changes, role: 'admin' }), { status: 400 });
    assert.deepEqual(await auth.getOwnProfile(sub), { fullName: 'Student', email: 'new@example.test' });
    assert.deepEqual(await auth.updateOwnProfile(sub, profileSession.sessionId, { ...changes, email: 'new@example.test' }), { fullName: 'Новый Ученик', email: 'new@example.test' });
    const updated = { fullName: 'Новый Ученик', email: 'updated@example.test' };
    assert.deepEqual(await auth.updateOwnProfile(sub, profileSession.sessionId, { ...changes, currentPassword: 'Example123' }), updated);
    assert.deepEqual(await auth.getOwnProfile(sub), updated);
    await assert.rejects(auth.login({ email: 'new@example.test', password: 'Example123' }), { status: 401 });
    await auth.login({ email: updated.email, password: 'Example123' });
    await auth.logout({ refreshToken: profileTokens.refreshToken });
    await assert.rejects(auth.updateOwnProfile(sub, profileSession.sessionId, updated), { status: 401 });
    await dataSource.undoLastMigration();
    assert.deepEqual(await dataSource.query("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='lesson_submissions' AND column_name='grade_comment') AS present"), [{ present: false }]);
    await dataSource.undoLastMigration();
    assert.deepEqual(await dataSource.query("SELECT to_regclass('module_lessons') AS lessons"), [{ lessons: null }]);
    await dataSource.undoLastMigration();
    assert.deepEqual(await dataSource.query('SELECT student_id FROM module_students WHERE module_id=$1', [legacyModuleId]),
      [{ student_id: stageThreeStudentId }]);
    await dataSource.undoLastMigration();
    assert.deepEqual(await dataSource.query(`
      SELECT to_regclass('subject_modules') AS modules, to_regclass('module_groups') AS groups,
             to_regclass('module_students') AS students, to_regclass('materials') IS NOT NULL AS "materialsPreserved"`),
    [{ modules: null, groups: null, students: null, materialsPreserved: true }]);
    await dataSource.undoLastMigration();
    assert.deepEqual(await dataSource.query("SELECT to_regclass('materials') AS name"), [{ name: null }]);
    assert.deepEqual(await dataSource.query('SELECT name FROM classes WHERE id=$1', [stageThreeClassId]), [{ name: 'Stage three' }]);
    await dataSource.undoLastMigration();
    await dataSource.undoLastMigration();
    await dataSource.undoLastMigration();
    await assert.rejects(dataSource.undoLastMigration(), /Cannot revert/);
    await dataSource.query('DELETE FROM registration_requests WHERE invitation_id IS NULL');
    await dataSource.undoLastMigration();
    console.log('Database migration and relations: OK');
  } finally { await dataSource.destroy(); }
} finally {
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await admin.end();
}

async function authLegacy(source, ownerId) {
  const service = new AuthService(source, new ArgonPasswordHasher(), new JwtService());
  await service.register({ email: 'legacy@example.test', password: 'Example123', fullName: 'Legacy', role: 'student', code: 'TUT-LEGACY', consent: true });
  const rows = await source.query("SELECT owner_id, invitation_id FROM registration_requests WHERE user_id=(SELECT id FROM users WHERE email='legacy@example.test')");
  return rows[0].owner_id === ownerId && rows[0].invitation_id !== null;
}

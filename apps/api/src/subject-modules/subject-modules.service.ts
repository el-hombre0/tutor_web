import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { auditMutation } from '../audit/audit.js';
import { activeRoles, lockAccounts } from '../auth/account-access.js';
import { studentScopeSql } from '../students/students.service.js';
import { canAccessModule, canChooseModuleTeacher, isModuleStaff, type ModuleAction } from './module-access.js';

type QueryDatabase = Pick<DataSource, 'query'>;
export type ParticipantType = 'groups' | 'students';
export interface ModuleSummary {
  id: string;
  subject: string;
  period: string;
  teacher: { id: string; fullName: string };
}
export interface ModuleRoster {
  participants: { fullName: string }[];
  groupmates: { fullName: string }[];
}
export interface NewModule {
  subject: string;
  period: string;
  teacherId?: string;
}

@Injectable()
export class SubjectModules {
  constructor(@Inject(DataSource) private readonly db: Pick<DataSource, 'query' | 'transaction'>) {}

  /** Checks whether the session can use the technical student-module lookup. */
  async requireTechnicalLookup(actorId: string): Promise<void> {
    if (!(await activeRoles(this.db, actorId)).includes('tech_admin')) throw new ForbiddenException();
  }

  /** Lists only module summaries for a student within the viewer's current profile scope. */
  async listForStudent(actorId: string, studentId: string): Promise<ModuleSummary[]> {
    const roles = await activeRoles(this.db, actorId);
    if (!isModuleStaff(roles) && !roles.some(role => role === 'tutor' || role === 'parent' || role === 'student')) {
      throw new ForbiddenException();
    }
    const [row]: { visible: boolean; modules: ModuleSummary[] }[] = await this.db.query(
      studentScopeSql() + `, ${enrollmentsSql()}
       SELECT permission.visible, COALESCE((
         SELECT jsonb_agg(to_jsonb(summary) ORDER BY subject, period, id) FROM (
           SELECT ${summaryColumns()} FROM subject_modules m JOIN users teacher ON teacher.id=m.teacher_id
           WHERE permission.visible AND EXISTS (
             SELECT 1 FROM enrollments e WHERE e.module_id=m.id AND e.student_id=s.id
           )
         ) summary
       ), '[]') AS modules
       FROM student_scope s CROSS JOIN LATERAL (
         SELECT s.full_access OR s.as_parent OR s.as_tutor OR 'tech_admin'=ANY($2) AS visible
       ) permission`,
      [actorId, roles, studentId],
    );
    if (!row) throw new NotFoundException();
    if (!row.visible) throw new ForbiddenException();
    return row.modules;
  }

  /** Checks a module operation using live account and membership data. */
  async requireAction(actorId: string, id: string, action: ModuleAction, db: QueryDatabase = this.db): Promise<ModuleSummary> {
    const roles = await activeRoles(db, actorId);
    const [row]: (ModuleSummary & { enrolled: boolean })[] = await db.query(
      `WITH ${enrollmentsSql()}
       SELECT ${summaryColumns()}, EXISTS (
         SELECT 1 FROM enrollments e WHERE e.module_id=m.id AND e.student_id=$2
       ) AS enrolled FROM subject_modules m JOIN users teacher ON teacher.id=m.teacher_id WHERE m.id=$1`,
      [id, actorId],
    );
    if (!row) throw new NotFoundException();
    const { enrolled, ...summary } = row;
    if (!canAccessModule({ id: actorId, roles, enrolled }, { id: summary.id, teacherId: summary.teacher.id }, action)) {
      throw new ForbiddenException();
    }
    return summary;
  }

  /** Returns names of other active participants and, separately, those in the viewer's linked groups. */
  async roster(actorId: string, id: string): Promise<ModuleRoster> {
    await this.requireAction(actorId, id, { type: 'roster' });
    const rows: { fullName: string; groupmate: boolean }[] = await this.db.query(
      `WITH ${enrollmentsSql()}
       SELECT u.full_name AS "fullName", bool_or(EXISTS (
         SELECT 1 FROM class_students cs WHERE cs.class_id=e.class_id AND cs.student_id=$2
       )) AS groupmate
       FROM enrollments e JOIN users u ON u.id=e.student_id
       JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id AND r.name='student'
       WHERE e.module_id=$1 AND u.id<>$2 AND u.is_active AND u.blocked_at IS NULL
         AND u.deleted_at IS NULL AND u.student_archived_at IS NULL
       GROUP BY u.id ORDER BY u.full_name, u.id`,
      [id, actorId],
    );
    return {
      participants: rows.map(({ fullName }) => ({ fullName })),
      groupmates: rows.filter(({ groupmate }) => groupmate).map(({ fullName }) => ({ fullName })),
    };
  }

  /** Creates a module and records the executing account separately from the teacher. */
  async create(actorId: string, input: NewModule): Promise<ModuleSummary> {
    const teacherId = input.teacherId ?? actorId;
    return auditMutation(this.db, { actorId, action: 'module.created', objectType: 'module', relatedId: teacherId }, async tx => {
      await lockAccounts(tx, actorId, teacherId);
      const roles = await activeRoles(tx, actorId);
      if (!canChooseModuleTeacher({ id: actorId, roles }, teacherId)) throw new ForbiddenException();
      await requireTeacher(tx, teacherId);
      const [row]: ModuleSummary[] = await tx.query(
        `WITH inserted AS (INSERT INTO subject_modules (subject, period, teacher_id) VALUES ($1,$2,$3) RETURNING *)
         SELECT ${summaryColumns()} FROM inserted m JOIN users teacher ON teacher.id=m.teacher_id`,
        [input.subject, input.period, teacherId],
      );
      return row;
    }, ({ id }) => ({ objectId: id }));
  }

  /** Assigns an eligible teacher when the actor has module-wide administrative rights. */
  async assignTeacher(actorId: string, id: string, teacherId: string): Promise<void> {
    await auditMutation(this.db, {
      actorId, action: 'module.teacher_assigned', objectType: 'module', objectId: id, relatedId: teacherId,
    }, async tx => {
      await lockAccounts(tx, actorId, teacherId);
      if (!isModuleStaff(await activeRoles(tx, actorId))) throw new ForbiddenException();
      await lockModule(tx, id);
      await requireTeacher(tx, teacherId);
      await tx.query('UPDATE subject_modules SET teacher_id=$2 WHERE id=$1', [id, teacherId]);
    });
  }

  /** Adds or removes an enrollment source within the actor's current management scope. */
  async setParticipant(actorId: string, id: string, target: ParticipantType, targetId: string, add: boolean): Promise<void> {
    const group = target === 'groups';
    const action = group ? (add ? 'module.group_added' : 'module.group_removed') :
      (add ? 'module.student_added' : 'module.student_removed');
    await auditMutation(this.db, { actorId, action, objectType: 'module', objectId: id, relatedId: targetId }, async tx => {
      await lockAccounts(tx, actorId, ...(group ? [] : [targetId]));
      await lockModule(tx, id);
      await this.requireAction(actorId, id, { type: 'manageParticipants' }, tx);
      if (add) await requireParticipant(tx, actorId, target, targetId);
      const table = group ? 'module_groups' : 'module_students';
      const column = group ? 'class_id' : 'student_id';
      await tx.query(add
        ? `INSERT INTO ${table} (module_id,${column}) VALUES ($1,$2) ON CONFLICT DO NOTHING`
        : `DELETE FROM ${table} WHERE module_id=$1 AND ${column}=$2`, [id, targetId]);
    });
  }
}

async function lockModule(db: QueryDatabase, id: string): Promise<void> {
  const rows: unknown[] = await db.query('SELECT id FROM subject_modules WHERE id=$1 FOR NO KEY UPDATE', [id]);
  if (!rows.length) throw new NotFoundException();
}

async function requireTeacher(db: QueryDatabase, id: string): Promise<void> {
  const roles = await activeRoles(db, id).catch((error: unknown) => {
    if (error instanceof UnauthorizedException) throw new BadRequestException('Преподаватель должен быть активен');
    throw error;
  });
  if (!roles.includes('tutor') && !isModuleStaff(roles)) throw new BadRequestException('Недопустимая роль преподавателя');
}

async function requireParticipant(db: QueryDatabase, actorId: string, target: ParticipantType, id: string): Promise<void> {
  const [row]: { linked: boolean }[] = target === 'groups'
    ? await db.query(`
      SELECT EXISTS (SELECT 1 FROM class_tutors ct WHERE ct.class_id=c.id AND ct.tutor_id=$2) AS linked
      FROM classes c WHERE c.id=$1 AND c.deleted_at IS NULL FOR SHARE`, [id, actorId])
    : await db.query(`
      SELECT EXISTS (SELECT 1 FROM tutor_students ts WHERE ts.student_id=u.id AND ts.tutor_id=$2) AS linked
      FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id AND r.name='student'
      WHERE u.id=$1 AND u.is_active AND u.blocked_at IS NULL AND u.deleted_at IS NULL AND u.student_archived_at IS NULL`,
      [id, actorId]);
  if (!row) throw new NotFoundException();
  if (!row.linked && !isModuleStaff(await activeRoles(db, actorId))) throw new ForbiddenException();
}

function summaryColumns(): string {
  return `m.id, m.subject, m.period, jsonb_build_object('id', teacher.id, 'fullName', teacher.full_name) AS teacher`;
}

function enrollmentsSql(): string {
  return `enrollments AS (
    SELECT module_id, student_id, NULL::uuid AS class_id FROM module_students
    UNION ALL
    SELECT mg.module_id, cs.student_id, mg.class_id FROM module_groups mg
    JOIN classes c ON c.id=mg.class_id AND c.deleted_at IS NULL JOIN class_students cs ON cs.class_id=c.id
  )`;
}

import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { auditMutation, recordAudit } from '../audit/audit.js';
import { activeRoles, lockAccounts } from '../auth/account-access.js';
import { studentScopeSql } from '../students/students.service.js';
import { canAccessModule, canChooseModuleTeacher, isModuleStaff, type ModuleAction } from './module-access.js';

type QueryDatabase = Pick<DataSource, 'query'>;
export type ParticipantType = 'groups' | 'students';
interface ParticipantOption { id: string; name: string }
export interface ParticipantOptions { linked: ParticipantOption[]; candidates: ParticipantOption[] }
export type ModuleParticipants = Record<ParticipantType, ParticipantOptions>;
export interface ModuleSummary {
  id: string;
  subject: string;
  period: string;
  teacher: { id: string; fullName: string };
}
export interface StudentModuleSummary extends ModuleSummary {
  canOpen: boolean;
}
export interface ModuleDetails extends ModuleSummary {
  semester: number | null;
  year: number | null;
  createdById: string | null;
}
export interface ModuleCard extends ModuleDetails {
  canEdit: boolean;
  showGroupmates: boolean;
  groups: { id: string; name: string; type: 'regular' | 'individual' }[];
}
export interface ModuleRoster {
  participants: { fullName: string }[];
  groupmates: { fullName: string }[];
}
export interface NewModule {
  subject: string;
  semester: number;
  year: number;
  teacherId?: string;
}
export interface ModuleCreationOptions {
  defaultTeacherId: string;
  canAssignTeacher: boolean;
  teachers: ModuleSummary['teacher'][];
}

@Injectable()
export class SubjectModules {
  constructor(@Inject(DataSource) private readonly db: Pick<DataSource, 'query' | 'transaction'>) {}

  /** Checks whether the session can use the technical student-module lookup. */
  async requireTechnicalLookup(actorId: string): Promise<void> {
    if (!(await activeRoles(this.db, actorId)).includes('tech_admin')) throw new ForbiddenException();
  }

  /** Lists module summaries and whether the viewer may open each module. */
  async listForStudent(actorId: string, studentId: string): Promise<StudentModuleSummary[]> {
    const roles = await activeRoles(this.db, actorId);
    if (!isModuleStaff(roles) && !roles.some(role => role === 'tutor' || role === 'parent' || role === 'student')) {
      throw new ForbiddenException();
    }
    const [row]: { visible: boolean; modules: (ModuleSummary & { enrolled: boolean; createdById: string | null })[] }[] = await this.db.query(
      studentScopeSql() + `, ${enrollmentsSql()}
       SELECT permission.visible, COALESCE((
         SELECT jsonb_agg(to_jsonb(summary) ORDER BY subject, period, id) FROM (
           SELECT ${summaryColumns()}, m.created_by_id AS "createdById", EXISTS (
             SELECT 1 FROM enrollments e WHERE e.module_id=m.id AND e.student_id=$1
           ) AS enrolled FROM subject_modules m JOIN users teacher ON teacher.id=m.teacher_id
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
    return row.modules.map(({ enrolled, createdById, ...summary }) => ({
      ...summary,
      canOpen: canAccessModule({ id: actorId, roles, enrolled }, { id: summary.id, teacherId: summary.teacher.id, createdById }, { type: 'open' }),
    }));
  }

  /** Checks whether the account can open the module directory, even when it is empty. */
  async requireListAccess(actorId: string): Promise<string[]> {
    const roles = await activeRoles(this.db, actorId);
    if (!isModuleStaff(roles) && !roles.includes('tutor') && !roles.includes('student')) throw new ForbiddenException();
    return roles;
  }

  /** Lists the modules the current account may open. */
  async list(actorId: string): Promise<ModuleDetails[]> {
    const roles = await this.requireListAccess(actorId);
    return this.db.query(
      `WITH ${enrollmentsSql()}
       SELECT ${detailColumns()} FROM subject_modules m JOIN users teacher ON teacher.id=m.teacher_id
       WHERE $2 OR ($3 AND (m.teacher_id=$1 OR m.created_by_id=$1)) OR ($4 AND EXISTS (
         SELECT 1 FROM enrollments e WHERE e.module_id=m.id AND e.student_id=$1
       ))
       ORDER BY m.subject, m.year DESC NULLS LAST, m.semester DESC NULLS LAST, m.id`,
      [actorId, isModuleStaff(roles), roles.includes('tutor'), roles.includes('student')],
    );
  }

  /** Lists the teachers the current account may select when creating a module. */
  async creationOptions(actorId: string): Promise<ModuleCreationOptions> {
    const roles = await activeRoles(this.db, actorId);
    if (!canChooseModuleTeacher({ id: actorId, roles }, actorId)) throw new ForbiddenException();
    const canAssignTeacher = isModuleStaff(roles);
    const teachers: ModuleCreationOptions['teachers'] = await this.db.query(
      `SELECT u.id, u.full_name AS "fullName"
       FROM users u WHERE u.is_active AND u.blocked_at IS NULL AND u.deleted_at IS NULL
         AND ($2 OR u.id=$1) AND EXISTS (
           SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id
           WHERE ur.user_id=u.id AND r.name IN ('tutor', 'admin', 'tech_admin')
         )
       ORDER BY u.full_name, u.id`,
      [actorId, canAssignTeacher],
    );
    return { defaultTeacherId: actorId, canAssignTeacher, teachers };
  }

  /** Checks a module operation using live account and membership data. */
  async requireAction(actorId: string, id: string, action: ModuleAction, db: QueryDatabase = this.db): Promise<ModuleCard> {
    const roles = await activeRoles(db, actorId);
    const [row]: (Omit<ModuleCard, 'canEdit' | 'showGroupmates'> & { enrolled: boolean })[] = await db.query(
      `WITH ${enrollmentsSql()}
       SELECT ${detailColumns()}, EXISTS (
         SELECT 1 FROM enrollments e WHERE e.module_id=m.id AND e.student_id=$2
       ) AS enrolled, CASE WHEN $3 AND ($4 OR ($5 AND m.teacher_id=$2)) THEN (
         SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'type', c.type)
           ORDER BY c.name, c.id), '[]')
         FROM module_groups mg JOIN classes c ON c.id=mg.class_id AND c.deleted_at IS NULL
         WHERE mg.module_id=m.id
       ) ELSE '[]' END AS groups
       FROM subject_modules m JOIN users teacher ON teacher.id=m.teacher_id WHERE m.id=$1`,
      [id, actorId, action.type === 'open', isModuleStaff(roles), roles.includes('tutor')],
    );
    if (!row) throw new NotFoundException();
    const { enrolled, ...summary } = row;
    const actor = { id: actorId, roles, enrolled };
    const module = { id: summary.id, teacherId: summary.teacher.id, createdById: summary.createdById };
    if (!canAccessModule(actor, module, action)) throw new ForbiddenException();
    return {
      ...summary,
      canEdit: canAccessModule(actor, module, { type: 'edit' }),
      showGroupmates: roles.includes('student') && !roles.includes('tutor') && !isModuleStaff(roles),
    };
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

  /** Lists linked sources and eligible candidates for a module manager. */
  async participants(actorId: string, id: string): Promise<ModuleParticipants> {
    await this.requireAction(actorId, id, { type: 'manageParticipants' });
    const rows: (ParticipantOption & { kind: ParticipantType; linked: boolean })[] = await this.db.query(
      `WITH linked_groups AS (
         SELECT c.id, c.individual_student_id FROM module_groups mg
         JOIN classes c ON c.id=mg.class_id AND c.deleted_at IS NULL WHERE mg.module_id=$1
       ), entries AS (
         SELECT 'groups' AS kind, c.id, c.name, linked.id IS NOT NULL AS linked
         FROM classes c LEFT JOIN linked_groups linked ON linked.id=c.id
         WHERE c.type='regular' AND c.deleted_at IS NULL
           AND (linked.id IS NOT NULL OR $3 OR ${assignedGroupSql()})
         UNION ALL
         SELECT 'students', u.id, u.full_name, linked.id IS NOT NULL
         FROM users u LEFT JOIN linked_groups linked ON linked.individual_student_id=u.id
         WHERE linked.id IS NOT NULL OR (${activeStudentSql()} AND ($3 OR ${directStudentSql()}))
       )
       SELECT * FROM entries ORDER BY name, id`,
      [id, actorId, isModuleStaff(await activeRoles(this.db, actorId))],
    );
    const result: ModuleParticipants = { groups: { linked: [], candidates: [] }, students: { linked: [], candidates: [] } };
    for (const { kind, linked, ...option } of rows) result[kind][linked ? 'linked' : 'candidates'].push(option);
    return result;
  }

  /** Creates a module and records the executing account separately from the teacher. */
  async create(actorId: string, input: NewModule): Promise<ModuleDetails> {
    const teacherId = input.teacherId ?? actorId;
    return auditMutation(this.db, { actorId, action: 'module.created', objectType: 'module', relatedId: teacherId }, async tx => {
      await lockAccounts(tx, actorId, teacherId);
      const roles = await activeRoles(tx, actorId);
      if (!canChooseModuleTeacher({ id: actorId, roles }, teacherId)) throw new ForbiddenException();
      await requireTeacher(tx, teacherId);
      const [row]: ModuleDetails[] = await tx.query(
        `WITH inserted AS (
           INSERT INTO subject_modules (subject, period, teacher_id, semester, year, created_by_id)
           VALUES ($1,$2,$3,$4,$5,$6) RETURNING *
         )
         SELECT ${detailColumns()} FROM inserted m JOIN users teacher ON teacher.id=m.teacher_id`,
        [input.subject, modulePeriod(input), teacherId, input.semester, input.year, actorId],
      );
      return row;
    }, ({ id }) => ({ objectId: id }));
  }

  /** Updates module details and optionally assigns a teacher using staff privileges. */
  async update(actorId: string, id: string, input: NewModule): Promise<void> {
    const { teacherId } = input;
    const event = { actorId, objectType: 'module', objectId: id } as const;
    await auditMutation(this.db, { ...event, action: 'module.updated' }, async tx => {
      await lockAccounts(tx, actorId, ...(teacherId ? [teacherId] : []));
      await lockModule(tx, id);
      const current = await this.requireAction(actorId, id, { type: 'edit' }, tx);
      if (teacherId) {
        if (!isModuleStaff(await activeRoles(tx, actorId))) throw new ForbiddenException();
        await requireTeacher(tx, teacherId);
      }
      await tx.query(
        'UPDATE subject_modules SET subject=$2, semester=$3, year=$4, period=$5, teacher_id=COALESCE($6, teacher_id) WHERE id=$1',
        [id, input.subject, input.semester, input.year, modulePeriod(input), teacherId ?? null],
      );
      if (teacherId && teacherId !== current.teacher.id) {
        await recordAudit(tx, { ...event, action: 'module.teacher_assigned', relatedId: teacherId });
      }
    });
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
    await this.updateParticipants(actorId, id, target, add ? { addId: targetId } : { removeId: targetId });
  }

  /** Replaces a linked student or group with an eligible source in the same transaction. */
  async replaceParticipant(actorId: string, id: string, target: ParticipantType, targetId: string, replacementId: string): Promise<void> {
    if (targetId.toLowerCase() === replacementId.toLowerCase()) {
      throw new BadRequestException('Выберите другого ученика или группу');
    }
    await this.updateParticipants(actorId, id, target, { addId: replacementId, removeId: targetId });
  }

  private async updateParticipants(
    actorId: string, id: string, target: ParticipantType, { addId, removeId }: { addId?: string; removeId?: string },
  ): Promise<void> {
    const group = target === 'groups';
    const added = group ? 'module.group_added' : 'module.student_added';
    const removed = group ? 'module.group_removed' : 'module.student_removed';
    const event = { actorId, objectType: 'module', objectId: id } as const;
    await auditMutation(this.db, { ...event, action: addId ? added : removed, relatedId: addId ?? removeId }, async tx => {
      const studentIds = group ? [] : [addId, removeId].filter((value): value is string => value !== undefined);
      await lockAccounts(tx, actorId, ...studentIds);
      await lockModule(tx, id);
      await this.requireAction(actorId, id, { type: 'manageParticipants' }, tx);
      if (addId) {
        await requireParticipant(tx, actorId, target, addId, Boolean(removeId));
        const classId = group ? addId : await individualGroup(tx, addId, true);
        const inserted: unknown[] = await tx.query(
          'INSERT INTO module_groups (module_id, class_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING class_id', [id, classId],
        );
        if (removeId && !inserted.length) throw new ConflictException('Ученик или группа уже подключены');
      }
      if (removeId) {
        const classId = group ? removeId : await individualGroup(tx, removeId, false);
        const deleted: unknown[] = await tx.query(
          `WITH deleted AS (
             DELETE FROM module_groups mg USING classes c
             WHERE mg.module_id=$1 AND mg.class_id=$2 AND c.id=mg.class_id AND (NOT $3 OR c.type='regular')
             RETURNING mg.class_id
           ) SELECT class_id FROM deleted`, [id, classId ?? null, group && Boolean(addId)],
        );
        if (addId) {
          if (!deleted.length) throw new ConflictException('Исходная привязка больше не действует');
          await recordAudit(tx, { ...event, action: removed, relatedId: removeId });
        }
      }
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

async function requireParticipant(db: QueryDatabase, actorId: string, target: ParticipantType, id: string, regularGroupOnly: boolean): Promise<void> {
  const [row]: { linked: boolean }[] = target === 'groups'
    ? await db.query(`
      SELECT CASE WHEN c.individual_student_id IS NULL THEN ${assignedGroupSql()} ELSE EXISTS (
        SELECT 1 FROM tutor_students ts WHERE ts.student_id=c.individual_student_id AND ts.tutor_id=$2
      ) END AS linked
      FROM classes c WHERE c.id=$1 AND c.deleted_at IS NULL AND (c.individual_student_id IS NULL OR (NOT $3 AND EXISTS (
        SELECT 1 FROM users u WHERE u.id=c.individual_student_id AND ${activeStudentSql()}
      ))) FOR SHARE`, [id, actorId, regularGroupOnly])
    : await db.query(`
      SELECT ${directStudentSql()} AS linked FROM users u WHERE u.id=$1 AND ${activeStudentSql()}`,
      [id, actorId]);
  if (!row) throw new NotFoundException();
  if (!row.linked && !isModuleStaff(await activeRoles(db, actorId))) throw new ForbiddenException();
}

function activeStudentSql(): string {
  return `u.is_active AND u.blocked_at IS NULL AND u.deleted_at IS NULL AND u.student_archived_at IS NULL
    AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id AND r.name='student')`;
}

function directStudentSql(): string {
  return 'EXISTS (SELECT 1 FROM tutor_students ts WHERE ts.student_id=u.id AND ts.tutor_id=$2)';
}

function assignedGroupSql(): string {
  return 'EXISTS (SELECT 1 FROM class_tutors ct WHERE ct.class_id=c.id AND ct.tutor_id=$2)';
}

async function individualGroup(db: QueryDatabase, studentId: string, add: boolean): Promise<string | undefined> {
  if (add) {
    await db.query(`
      WITH created AS (
        INSERT INTO classes (name, individual_student_id)
        SELECT left('Индивидуально: ' || full_name, 255), id FROM users WHERE id=$1
        ON CONFLICT (individual_student_id) DO NOTHING RETURNING id, individual_student_id
      )
      INSERT INTO class_students (class_id, student_id) SELECT id, individual_student_id FROM created`, [studentId]);
  }
  const [group]: { id: string }[] = await db.query('SELECT id FROM classes WHERE individual_student_id=$1', [studentId]);
  return group?.id;
}

function summaryColumns(): string {
  return `m.id, m.subject, m.period, jsonb_build_object('id', teacher.id, 'fullName', teacher.full_name) AS teacher`;
}

function detailColumns(): string {
  return `${summaryColumns()}, m.semester, m.year, m.created_by_id AS "createdById"`;
}

function modulePeriod({ semester, year }: Pick<NewModule, 'semester' | 'year'>): string {
  return `${semester} семестр ${year}`;
}

function enrollmentsSql(): string {
  return `enrollments AS (
    SELECT mg.module_id, cs.student_id, mg.class_id FROM module_groups mg
    JOIN classes c ON c.id=mg.class_id AND c.deleted_at IS NULL JOIN class_students cs ON cs.class_id=c.id
  )`;
}

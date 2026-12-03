import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import { auditMutation, recordAudit } from '../audit/audit.js';
import { activeRoles, assertMemberRole, lockAccounts } from '../auth/account-access.js';

type Queries = Pick<DataSource, 'query'>;
interface NamedAccount { id: string; fullName: string }
interface AffectedGroup {
  id: string;
  name: string;
  tutors: NamedAccount[];
  students: NamedAccount[];
  effect: 'leave' | 'keep' | 'hide-from-roster';
}
export type EducationCommand =
  | { operation: 'finish' | 'archive' }
  | { operation: 'transfer'; sourceTutorId: string; targetTutorId: string };
export interface EducationPreview {
  sourceTutor: NamedAccount | null;
  targetTutor: NamedAccount | null;
  alreadyLinked: boolean;
  groups: AffectedGroup[];
  revision: string;
}

@Injectable()
export class StudentEducationService {
  constructor(@Inject(DataSource) private readonly db: Pick<DataSource, 'query' | 'transaction'>) {}

  /** Shows the direct links and group effects for the current pupil state. */
  preview(actorId: string, studentId: string, command: EducationCommand): Promise<EducationPreview> {
    return this.db.transaction((tx) => this.plan(tx, actorId, studentId, command));
  }

  /** Checks the preview again and commits the confirmed changes and audit events together. */
  async confirm(actorId: string, studentId: string, command: EducationCommand, revision: string): Promise<void> {
    const operation = command.operation;
    await auditMutation(this.db, {
      actorId, objectId: studentId, objectType: 'user',
      action: operation === 'finish' ? 'student.education_finished' : operation === 'archive' ? 'student.archived' : 'student.transferred',
      relatedId: operation === 'transfer' ? command.targetTutorId : operation === 'finish' ? actorId : undefined,
    }, async (tx) => {
      const plan = await this.plan(tx, actorId, studentId, command);
      if (plan.revision !== revision) throw new ConflictException('Данные изменились. Проверьте обновлённые условия операции');
      if (operation === 'archive') {
        await tx.query('UPDATE users SET student_archived_at = now(), updated_at = now() WHERE id = $1', [studentId]);
        return;
      }

      const sourceId = command.operation === 'transfer' ? command.sourceTutorId : actorId;
      await tx.query('DELETE FROM tutor_students WHERE tutor_id = $1 AND student_id = $2', [sourceId, studentId]);
      await recordAudit(tx, {
        actorId, action: 'relationship.removed', objectType: 'tutor_student', objectId: sourceId, relatedId: studentId,
      });
      if (operation === 'transfer' && !plan.alreadyLinked) {
        await tx.query('INSERT INTO tutor_students (tutor_id, student_id) VALUES ($1, $2)', [command.targetTutorId, studentId]);
        await recordAudit(tx, {
          actorId, action: 'relationship.added', objectType: 'tutor_student', objectId: command.targetTutorId, relatedId: studentId,
        });
      }

      const leaving = plan.groups.filter(({ effect }) => effect === 'leave');
      if (leaving.length) {
        await tx.query('DELETE FROM class_students WHERE student_id = $1 AND class_id = ANY($2::uuid[])',
          [studentId, leaving.map(({ id }) => id)]);
        for (const { id } of leaving) {
          await recordAudit(tx, {
            actorId, action: 'relationship.removed', objectType: 'class_student', objectId: id, relatedId: studentId,
          });
        }
      }
    });
  }

  private async plan(tx: Queries, actorId: string, studentId: string, command: EducationCommand): Promise<EducationPreview> {
    const operation = command.operation;
    const sourceId = operation === 'transfer' ? command.sourceTutorId : operation === 'finish' ? actorId : null;
    const targetId = operation === 'transfer' ? command.targetTutorId : null;
    // Membership and direct-link mutations take account locks before group locks.
    await lockAccounts(tx, actorId, studentId, ...(sourceId ? [sourceId] : []), ...(targetId ? [targetId] : []));
    const roles = await activeRoles(tx, actorId);
    if (!roles.includes(operation === 'finish' ? 'tutor' : 'admin')) throw new ForbiddenException();
    const [student]: Array<{ archived: boolean }> = await tx.query(`
      SELECT u.student_archived_at IS NOT NULL AS archived FROM users u
      JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id AND r.name = 'student'
      WHERE u.id = $1 AND u.deleted_at IS NULL AND NOT EXISTS (
        SELECT 1 FROM registration_requests rr WHERE rr.user_id = u.id AND rr.status <> 'approved'
      )`, [studentId]);
    if (!student) throw new NotFoundException();

    const links: Array<NamedAccount & { linkedAt: string }> = await tx.query(`
      SELECT u.id, u.full_name AS "fullName", ts.created_at::text AS "linkedAt"
      FROM tutor_students ts JOIN users u ON u.id = ts.tutor_id AND u.deleted_at IS NULL
      WHERE ts.student_id = $1 ORDER BY u.id`, [studentId]);
    const source = links.find(({ id }) => id === sourceId);
    if (operation === 'finish' && !source) throw new ForbiddenException();
    if (student.archived) throw new ConflictException('Учебная карточка уже в архиве');
    let targetTutor: NamedAccount | null = null;
    if (targetId) {
      if (!source) throw new ConflictException('Исходная прямая связь больше не действует');
      if (sourceId === targetId || studentId === targetId) throw new BadRequestException('Выберите другого репетитора');
      await assertMemberRole(tx, targetId, 'tutor');
      [targetTutor] = await tx.query('SELECT id, full_name AS "fullName" FROM users WHERE id = $1', [targetId]);
    }

    await tx.query(`
      SELECT c.id FROM classes c JOIN class_students cs ON cs.class_id = c.id
      WHERE cs.student_id = $1 AND c.deleted_at IS NULL ORDER BY c.id FOR NO KEY UPDATE OF c`, [studentId]);
    const groups: AffectedGroup[] = await tx.query(`
      SELECT c.id, c.name,
        COALESCE(teachers.names, '[]') AS tutors,
        CASE WHEN $3 = 'archive' THEN COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id', u.id, 'fullName', u.full_name) ORDER BY u.full_name, u.id)
          FROM class_students members JOIN users u ON u.id = members.student_id
          WHERE members.class_id = c.id AND u.deleted_at IS NULL AND u.student_archived_at IS NULL
        ), '[]') ELSE '[]' END AS students,
        CASE WHEN $3 = 'archive' THEN 'hide-from-roster'
          WHEN teachers.has_source AND teachers.count = 1 THEN 'leave' ELSE 'keep' END AS effect
      FROM class_students cs JOIN classes c ON c.id = cs.class_id AND c.deleted_at IS NULL
      CROSS JOIN LATERAL (
        SELECT count(*) AS count, bool_or(ct.tutor_id = $2::uuid) AS has_source,
          jsonb_agg(jsonb_build_object('id', u.id, 'fullName', u.full_name) ORDER BY u.full_name, u.id)
            FILTER (WHERE u.deleted_at IS NULL) AS names
        FROM class_tutors ct JOIN users u ON u.id = ct.tutor_id WHERE ct.class_id = c.id
      ) teachers
      WHERE cs.student_id = $1 AND ($3 <> 'finish' OR teachers.has_source)
      ORDER BY c.name, c.id`, [studentId, sourceId, operation]);
    const sourceTutor = source ? { id: source.id, fullName: source.fullName } : null;
    const alreadyLinked = links.some(({ id }) => id === targetId);
    const revision = createHash('sha256')
      .update(JSON.stringify([actorId, studentId, operation, links, sourceTutor, targetTutor, groups]))
      .digest('hex');
    return { sourceTutor, targetTutor, alreadyLinked, groups, revision };
  }
}

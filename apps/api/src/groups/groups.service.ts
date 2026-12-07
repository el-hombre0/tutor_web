import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { auditMutation } from '../audit/audit.js';
import { activeRoles, assertMemberRole, lockAccounts } from '../auth/account-access.js';

export interface GroupSummary { id: string; name: string; type: 'regular' | 'individual' }
interface GroupAccount { id: string; fullName: string }
export interface GroupDirectory {
  groups: GroupSummary[];
  canCreate: boolean;
  canAssignTutors: boolean;
  tutorCandidates: GroupAccount[];
}
export interface GroupCard extends GroupSummary {
  tutors: GroupAccount[];
  students: GroupAccount[];
  studentCandidates: GroupAccount[];
  canManage: boolean;
}

@Injectable()
export class GroupsService {
  constructor(@Inject(DataSource) private readonly db: Pick<DataSource, 'query' | 'transaction'>) {}

  /** Checks whether the session can open the group directory. */
  async assertAccess(actorId: string): Promise<string[]> {
    const roles = await activeRoles(this.db, actorId);
    if (!roles.some((role) => ['admin', 'tutor', 'parent', 'student'].includes(role))) throw new ForbiddenException();
    return roles;
  }

  /** Lists visible groups and, for administrators, eligible teachers. */
  async list(actorId: string): Promise<GroupDirectory> {
    const roles = await this.assertAccess(actorId);
    const canAssignTutors = roles.includes('admin');
    const groups: GroupSummary[] = await this.db.query(scopeSql() + `
      SELECT id, name, type FROM group_scope WHERE visible ORDER BY name, id`, [actorId, roles, null]);
    const tutorCandidates: GroupAccount[] = canAssignTutors ? await this.db.query(`
      SELECT u.id, u.full_name AS "fullName"
      FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE r.name = 'tutor' AND u.is_active AND u.blocked_at IS NULL AND u.deleted_at IS NULL
      ORDER BY u.full_name, u.id`) : [];
    return { groups, tutorCandidates, canAssignTutors, canCreate: canAssignTutors || roles.includes('tutor') };
  }

  /** Reads the group card and restricts roster and candidates to group managers. */
  async get(actorId: string, id: string): Promise<GroupCard> {
    const roles = await this.assertAccess(actorId);
    const [result]: Array<GroupCard & { visible: boolean }> = await this.db.query(scopeSql() + `
      SELECT g.id, g.name, g.type, g.visible, g.can_manage AS "canManage",
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id', u.id, 'fullName', u.full_name) ORDER BY u.full_name, u.id)
          FROM class_tutors ct JOIN users u ON u.id = ct.tutor_id AND u.deleted_at IS NULL
          WHERE g.visible AND ct.class_id = g.id
        ), '[]') AS tutors,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id', u.id, 'fullName', u.full_name) ORDER BY u.full_name, u.id)
          FROM class_students cs JOIN users u ON u.id = cs.student_id AND u.deleted_at IS NULL
          WHERE g.can_manage AND cs.class_id = g.id AND u.student_archived_at IS NULL
        ), '[]') AS students,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id', u.id, 'fullName', u.full_name) ORDER BY u.full_name, u.id)
          FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
          WHERE g.can_manage AND g.type = 'regular' AND r.name = 'student' AND u.student_archived_at IS NULL
            AND u.is_active AND u.blocked_at IS NULL AND u.deleted_at IS NULL
            AND ('admin' = ANY($2) OR EXISTS (
              SELECT 1 FROM tutor_students ts WHERE ts.tutor_id = $1 AND ts.student_id = u.id
            ))
            AND NOT EXISTS (SELECT 1 FROM class_students cs WHERE cs.class_id = g.id AND cs.student_id = u.id)
        ), '[]') AS "studentCandidates"
      FROM group_scope g`, [actorId, roles, id]);
    if (!result) throw new NotFoundException();
    const { visible, ...card } = result;
    if (!visible) throw new ForbiddenException();
    return card;
  }

  /** Creates a group and its initial teacher assignment in one transaction. */
  async create(actorId: string, name: string, tutorId?: string): Promise<GroupSummary> {
    return auditMutation(this.db, { actorId, action: 'class.created', objectType: 'class' }, async (tx) => {
      const teacher = tutorId?.toLowerCase() ?? actorId;
      const accounts = await lockAccounts(tx, actorId, teacher);
      const roles = await activeRoles(tx, actorId);
      const isTutor = roles.includes('tutor');
      if (!roles.includes('admin') && (!isTutor || teacher !== actorId)) throw new ForbiddenException();
      if (!tutorId && !isTutor) throw new BadRequestException('Выберите преподавателя');
      if (!accounts.includes(teacher)) throw new NotFoundException();
      await assertMemberRole(tx, teacher, 'tutor');
      const [group]: GroupSummary[] = await tx.query('INSERT INTO classes (name) VALUES ($1) RETURNING id, name, type', [name]);
      await tx.query('INSERT INTO class_tutors (class_id, tutor_id) VALUES ($1, $2)', [group.id, teacher]);
      return group;
    }, ({ id }) => ({ objectId: id, relatedId: tutorId?.toLowerCase() ?? actorId }));
  }

  /** Renames an existing group within the current management scope. */
  async rename(actorId: string, id: string, name: string): Promise<void> {
    await this.change(actorId, id, { name });
  }

  /** Marks a group deleted so it immediately stops granting access. */
  async remove(actorId: string, id: string): Promise<void> {
    await this.change(actorId, id);
  }

  private async change(actorId: string, id: string, update?: { name: string }): Promise<void> {
    await auditMutation(this.db, {
      actorId, action: update ? 'class.renamed' : 'class.deleted', objectType: 'class', objectId: id,
    }, async (tx) => {
      await lockAccounts(tx, actorId);
      const roles = await activeRoles(tx, actorId);
      const [group]: Pick<GroupSummary, 'type'>[] = await tx.query(
        'SELECT type FROM classes WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE', [id],
      );
      if (!group) throw new NotFoundException();
      if (!roles.includes('admin')) {
        if (!roles.includes('tutor')) throw new ForbiddenException();
        const assigned: unknown[] = await tx.query(
          'SELECT 1 FROM class_tutors WHERE class_id = $1 AND tutor_id = $2', [id, actorId],
        );
        if (!assigned.length) throw new ForbiddenException();
      }
      if (!update && group.type === 'individual') throw new BadRequestException('Отключите индивидуальную группу от модуля');
      if (update) await tx.query('UPDATE classes SET name = $2, updated_at = now() WHERE id = $1', [id, update.name]);
      else await tx.query('UPDATE classes SET deleted_at = now(), updated_at = now() WHERE id = $1', [id]);
    });
  }
}

function scopeSql() {
  return `WITH group_permissions AS (
    SELECT c.id, c.name, c.type,
      ('admin' = ANY($2::text[]) OR ('tutor' = ANY($2) AND EXISTS (
        SELECT 1 FROM class_tutors ct WHERE ct.class_id = c.id AND ct.tutor_id = $1
      ))) AS can_manage
    FROM classes c
    WHERE c.deleted_at IS NULL AND ($3::uuid IS NULL OR c.id = $3)
  ), group_scope AS (
    SELECT g.*, (g.can_manage OR EXISTS (
      SELECT 1 FROM class_students cs JOIN users u ON u.id = cs.student_id AND u.deleted_at IS NULL
      WHERE cs.class_id = g.id AND (
        ('student' = ANY($2) AND cs.student_id = $1)
        OR ('parent' = ANY($2) AND EXISTS (
          SELECT 1 FROM parent_students ps WHERE ps.student_id = cs.student_id AND ps.parent_id = $1
        ))
      )
    )) AS visible
    FROM group_permissions g
  )`;
}

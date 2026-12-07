import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { activeRoles } from '../auth/account-access.js';

type StudentStatus = 'active' | 'archived';
interface NamedAccount { id: string; fullName: string }
interface NamedGroup { id: string; name: string }
interface GroupTutor extends NamedAccount { groups: NamedGroup[] }
interface StudentSummary extends NamedAccount { status: StudentStatus }
export interface StudentCard extends StudentSummary {
  parents: NamedAccount[];
  tutors: NamedAccount[];
  groupTutors: GroupTutor[];
  groups: NamedGroup[];
  addableGroups: NamedGroup[];
  canManageRelationships: boolean;
  canFinishEducation: boolean;
}
export interface StudentDirectory { students: StudentSummary[]; groups: NamedGroup[] }
export interface StudentFilters { q: string; status: StudentStatus | 'all'; groupId?: string }

@Injectable()
export class StudentsService {
  constructor(@Inject(DataSource) private readonly db: Pick<DataSource, 'query'>) {}

  /** Resolves the current roles allowed to use the pupil directory. */
  async assertAccess(actorId: string): Promise<string[]> {
    const roles = await activeRoles(this.db, actorId);
    if (!roles.some((role) => ['admin', 'tutor', 'parent', 'student'].includes(role))) throw new ForbiddenException();
    return roles;
  }

  /** Lists visible pupils and the groups available for filtering. */
  async list(actorId: string, filters: StudentFilters): Promise<StudentDirectory> {
    const roles = await this.assertAccess(actorId);
    const [directory]: StudentDirectory[] = await this.db.query(
      studentScopeSql() + `,
      matching_students AS (
        SELECT id, "fullName", status FROM student_scope s
        WHERE (full_access OR as_parent OR as_tutor)
          AND ($4 = 'all' OR status = $4)
          AND strpos(lower("fullName"), lower($5)) > 0
          AND ($6::uuid IS NULL OR EXISTS (
            SELECT 1 FROM visible_groups g WHERE g.student_id = s.id AND g.id = $6
          ))
      ),
      filter_groups AS (
        SELECT id, name FROM visible_groups
        UNION SELECT id, name FROM tutor_groups
        UNION SELECT id, name FROM classes WHERE 'admin' = ANY($2) AND deleted_at IS NULL
      )
      SELECT
        COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s."fullName", s.id) FROM matching_students s), '[]') AS students,
        COALESCE((SELECT jsonb_agg(to_jsonb(g) ORDER BY g.name, g.id) FROM filter_groups g), '[]') AS groups`,
      [actorId, roles, null, filters.status, filters.q, filters.groupId ?? null],
    );
    return directory;
  }

  /** Reads a pupil card with the relationships permitted by the same scope as the list. */
  async get(actorId: string, id: string): Promise<StudentCard> {
    const roles = await this.assertAccess(actorId);
    const [result]: Array<StudentCard & { visible: boolean }> = await this.db.query(
      studentScopeSql() + `
      SELECT s.id, s."fullName", s.status, (s.full_access OR s.as_parent OR s.as_tutor) AS visible,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id', u.id, 'fullName', u.full_name) ORDER BY u.full_name, u.id)
          FROM parent_students ps JOIN users u ON u.id = ps.parent_id AND u.deleted_at IS NULL
          WHERE ps.student_id = s.id AND (s.full_access OR s.as_tutor OR (s.as_parent AND ps.parent_id = $1))
        ), '[]') AS parents,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id', u.id, 'fullName', u.full_name) ORDER BY u.full_name, u.id)
          FROM tutor_students ts JOIN users u ON u.id = ts.tutor_id AND u.deleted_at IS NULL
          WHERE ts.student_id = s.id AND (s.full_access OR s.as_parent OR (s.as_tutor AND ts.tutor_id = $1))
        ), '[]') AS tutors,
        COALESCE((
          SELECT jsonb_agg(to_jsonb(t) ORDER BY t."fullName", t.id) FROM (
            SELECT u.id, u.full_name AS "fullName",
              jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) ORDER BY g.name, g.id) AS groups
            FROM visible_groups g
            JOIN class_tutors ct ON ct.class_id = g.id
            JOIN users u ON u.id = ct.tutor_id AND u.deleted_at IS NULL
            WHERE g.student_id = s.id
            GROUP BY u.id
          ) t
        ), '[]') AS "groupTutors",
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) ORDER BY g.name, g.id)
          FROM visible_groups g WHERE g.student_id = s.id
        ), '[]') AS groups,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.name, c.id)
          FROM classes c
          WHERE s.status = 'active' AND s.eligible AND c.deleted_at IS NULL AND c.individual_student_id IS NULL
            AND ('admin' = ANY($2) OR (s.as_direct_tutor AND c.id IN (SELECT id FROM tutor_groups)))
            AND NOT EXISTS (SELECT 1 FROM class_students cs WHERE cs.student_id = s.id AND cs.class_id = c.id)
        ), '[]') AS "addableGroups",
        ('admin' = ANY($2)) AS "canManageRelationships",
        (s.status = 'active' AND s.as_direct_tutor) AS "canFinishEducation"
      FROM student_scope s`,
      [actorId, roles, id],
    );
    if (!result) throw new NotFoundException();
    const { visible, ...card } = result;
    if (!visible) throw new ForbiddenException();
    return card;
  }
}

/** Defines current stage-three access to student cards using actor, roles and optional student ID parameters. */
export function studentScopeSql() {
  return `WITH tutor_groups AS (
      SELECT c.id, c.name FROM class_tutors ct
      JOIN classes c ON c.id = ct.class_id AND c.deleted_at IS NULL
      WHERE ct.tutor_id = $1 AND 'tutor' = ANY($2::text[])
    ),
    student_scope AS (
      SELECT u.id, u.full_name AS "fullName", (u.is_active AND u.blocked_at IS NULL) AS eligible,
        CASE WHEN u.student_archived_at IS NULL THEN 'active' ELSE 'archived' END AS status,
        ('admin' = ANY($2) OR ('student' = ANY($2) AND u.id = $1)) AS full_access,
        ('parent' = ANY($2) AND EXISTS (
          SELECT 1 FROM parent_students ps WHERE ps.student_id = u.id AND ps.parent_id = $1
        )) AS as_parent,
        direct.as_direct_tutor,
        (direct.as_direct_tutor OR ('tutor' = ANY($2) AND EXISTS (
            SELECT 1 FROM class_students cs JOIN tutor_groups tg ON tg.id = cs.class_id WHERE cs.student_id = u.id
          )
        )) AS as_tutor
      FROM users u
      JOIN user_roles ur ON ur.user_id = u.id
      JOIN roles r ON r.id = ur.role_id AND r.name = 'student'
      CROSS JOIN LATERAL (SELECT ('tutor' = ANY($2) AND EXISTS (
        SELECT 1 FROM tutor_students ts WHERE ts.student_id = u.id AND ts.tutor_id = $1
      )) AS as_direct_tutor) direct
      WHERE u.deleted_at IS NULL AND ($3::uuid IS NULL OR u.id = $3)
        AND NOT EXISTS (
          SELECT 1 FROM registration_requests rr WHERE rr.user_id = u.id AND rr.status <> 'approved'
        )
    ),
    visible_groups AS (
      SELECT s.id AS student_id, c.id, c.name FROM student_scope s
      JOIN class_students cs ON cs.student_id = s.id
      JOIN classes c ON c.id = cs.class_id AND c.deleted_at IS NULL
      WHERE s.full_access OR s.as_parent OR (s.as_tutor AND c.id IN (SELECT id FROM tutor_groups))
    )`;
}

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';

export type MaterialAction = 'read' | 'download' | 'comment' | 'edit' | 'rollback' | 'manageAccess' | 'delete';

export interface MaterialGrant {
  target: 'user' | 'group';
  id: string;
  action: Exclude<MaterialAction, 'manageAccess' | 'delete'>;
}

interface MaterialActor {
  id: string;
  roles: readonly string[];
  groupIds: readonly string[];
}

interface MaterialAccess {
  ownerId: string;
  grants: readonly MaterialGrant[];
}

/** Evaluates one action for an authenticated active user using current server-side membership and material grants. */
export function canAccessMaterial(actor: MaterialActor, material: MaterialAccess, action: MaterialAction): boolean {
  const { allowStaff, grantAction } = materialPolicy(action);
  if (actor.id === material.ownerId) return true;
  if (allowStaff && (actor.roles.includes('admin') || actor.roles.includes('tech_admin'))) return true;
  if (grantAction === null) return false;

  return material.grants.some(grant =>
    (grantAction === 'any' || grant.action === grantAction) &&
    ((grant.target === 'user' && grant.id === actor.id) ||
     (grant.target === 'group' && actor.groupIds.includes(grant.id))),
  );
}
function materialPolicy(action: MaterialAction): { allowStaff: boolean; grantAction: MaterialGrant['action'] | 'any' | null } {
  return {
    allowStaff: action === 'read' || action === 'download',
    grantAction: action === 'manageAccess' || action === 'delete' ? null : action === 'read' ? 'any' : action,
  };
}

/** Defines the active actor, current roles and live group memberships for a permission query. */
export function materialActorSql(): string {
  return `WITH account AS (
    SELECT u.id, ARRAY(SELECT r.name::text FROM user_roles ur JOIN roles r ON r.id=ur.role_id
                        WHERE ur.user_id=u.id) AS roles
    FROM users u WHERE u.id=$1 AND u.is_active AND u.blocked_at IS NULL AND u.deleted_at IS NULL
  ), actor AS (
    SELECT account.*, ARRAY(
      SELECT cs.class_id FROM class_students cs JOIN classes c ON c.id=cs.class_id AND c.deleted_at IS NULL
      WHERE cs.student_id=account.id AND 'student'=ANY(account.roles)
      UNION
      SELECT ct.class_id FROM class_tutors ct JOIN classes c ON c.id=ct.class_id AND c.deleted_at IS NULL
      WHERE ct.tutor_id=account.id AND 'tutor'=ANY(account.roles)
    ) AS group_ids FROM account
  )`;
}

/** Compiles the material policy for SQL queries with an actor CTE and a materials alias m. */
export function materialPermissionSql(action: MaterialAction): string {
  const { allowStaff, grantAction } = materialPolicy(action);
  const conditions = ['m.owner_id=actor.id'];
  if (allowStaff) conditions.push("actor.roles && ARRAY['admin','tech_admin']::text[]");
  if (grantAction !== null) {
    conditions.push(`EXISTS (
      SELECT 1 FROM material_grants g WHERE g.material_id=m.id
        AND (g.user_id=actor.id OR g.class_id=ANY(actor.group_ids))
        ${grantAction === 'any' ? '' : `AND g.action='${grantAction}'`}
    )`);
  }
  return `EXISTS (SELECT 1 FROM actor WHERE ${conditions.join(' OR ')})`;
}

/** Requires an existing material and permission for the action. */
export function requireMaterialPermission<T extends { allowed: boolean }>(row: T | undefined): T {
  if (!row) throw new NotFoundException('Материал не найден');
  if (!row.allowed) throw new ForbiddenException('Нет доступа к материалу');
  return row;
}

/** Checks material access and optionally serializes mutations on the material row. */
export async function assertMaterialAccess(
  db: Pick<DataSource, 'query'>, materialId: string, userId: string, action: MaterialAction, lock = false,
): Promise<void> {
  if (lock) await db.query('SELECT id FROM materials WHERE id=$1 FOR UPDATE', [materialId]);
  const [row]: { allowed: boolean }[] = await db.query(
    `${materialActorSql()} SELECT ${materialPermissionSql(action)} AS allowed FROM materials m WHERE m.id=$2`,
    [userId, materialId],
  );
  requireMaterialPermission(row);
}

import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { DataSource } from 'typeorm';

/** Locks live or inactive account records in a consistent order before mutations. */
export async function lockAccounts(db: Pick<DataSource, 'query'>, ...ids: string[]): Promise<string[]> {
  const rows: Array<{ id: string }> = await db.query(
    'SELECT id FROM users WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY id FOR NO KEY UPDATE', [ids],
  );
  return rows.map(({ id }) => id);
}

/** Resolves current roles for an active, unblocked account. */
export async function activeRoles(db: Pick<DataSource, 'query'>, userId: string): Promise<string[]> {
  const [user]: Array<{ roles: string[] }> = await db.query(
    `SELECT ARRAY(SELECT r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                    WHERE ur.user_id = u.id) AS roles
     FROM users u WHERE u.id = $1 AND u.is_active AND u.blocked_at IS NULL AND u.deleted_at IS NULL`,
    [userId],
  );
  if (!user) throw new UnauthorizedException();
  return user.roles;
}

/** Requires an active member account with the requested role. */
export async function assertMemberRole(
  db: Pick<DataSource, 'query'>, userId: string, role: 'parent' | 'tutor' | 'student',
): Promise<void> {
  const roles = await activeRoles(db, userId).catch((error: unknown) => {
    if (error instanceof UnauthorizedException) throw new BadRequestException('Участник должен быть активен');
    throw error;
  });
  if (!roles.includes(role)) throw new BadRequestException('Недопустимая роль участника');
}

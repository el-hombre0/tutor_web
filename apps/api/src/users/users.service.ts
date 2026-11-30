import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ArgonPasswordHasher, type PasswordHasher } from '../auth/auth.service.js';
import { auditMutation, recordAudit, revokeAccountSessions } from '../audit/audit.js';
import { activeRoles, lockAccounts } from '../auth/account-access.js';
import { validateAccountInput } from '../auth/validation.js';

export type AdministrativeRole = 'admin' | 'tech_admin';
export interface UserCard {
  id: string;
  email: string;
  fullName: string;
  status: 'active' | 'inactive' | 'blocked';
  roles?: string[];
  canManage?: boolean;
}

@Injectable()
export class UsersService {
  constructor(
    @Inject(DataSource) private readonly db: Pick<DataSource, 'query' | 'transaction'>,
    @Inject(ArgonPasswordHasher) private readonly passwords: Pick<PasswordHasher, 'hash'>,
  ) {}

  /** Requires a current administrative role with registry access. */
  async assertRegistryAccess(actorId: string): Promise<void> {
    await registryRole(this.db, actorId);
  }

  /** Lists accounts within the actor's registry scope. */
  async list(actorId: string): Promise<UserCard[]> {
    const role = await registryRole(this.db, actorId);
    return this.db.query(
      `${registrySelect(role)}
       WHERE u.deleted_at IS NULL AND ($2 = 'admin' OR 'tutor' = ANY(account.roles))
       ORDER BY u.full_name, u.id`,
      [actorId, role],
    );
  }

  /** Returns one account with the fields allowed for the actor. */
  async get(actorId: string, id: string): Promise<UserCard> {
    const role = await registryRole(this.db, actorId);
    const [user]: Array<UserCard & { visible: boolean }> = await this.db.query(
      registrySelect(role, ", ($3 = 'admin' OR 'tutor' = ANY(account.roles)) AS visible") +
        ' WHERE u.id = $2 AND u.deleted_at IS NULL',
      [actorId, id, role],
    );
    if (!user) throw new NotFoundException();
    const { visible, ...card } = user;
    if (!visible) throw new ForbiddenException();
    return card;
  }

  /** Creates an active account with the tutor role. */
  async createTutor(actorId: string, body: unknown): Promise<UserCard> {
    return auditMutation(this.db, { actorId, action: 'account.tutor_created', objectType: 'user', role: 'tutor' }, async (tx) => {
      await registryRole(tx, actorId);
      const input = validateAccountInput(body);
      const hash = await this.passwords.hash(input.password);
      await lockAccounts(tx, actorId);
      const role = await registryRole(tx, actorId);
      const id = await insertAccount(tx, input, hash, 'tutor');
      const [user]: UserCard[] = await tx.query(registrySelect(role) + ' WHERE u.id = $2', [actorId, id]);
      await recordAudit(tx, { actorId, action: 'role.assigned', objectType: 'user', objectId: id, role: 'tutor' });
      return user;
    }, (user) => ({ objectId: user.id }));
  }

  /** Adds or removes an administrative role on another user's account. */
  async setRole(actorId: string, id: string, role: string, assigned: boolean): Promise<void> {
    const administrativeRole = role === 'admin' || role === 'tech_admin' ? role : undefined;
    await auditMutation(this.db, {
      actorId, action: assigned ? 'role.assigned' : 'role.removed', objectType: 'user', objectId: id, role: administrativeRole,
    }, async (tx) => {
      await requireManagedAccount(tx, actorId, id);
      if (!administrativeRole) throw new BadRequestException('Недопустимая роль');
      await tx.query(assigned
        ? `INSERT INTO user_roles (user_id, role_id)
           SELECT $1, id FROM roles WHERE name = $2 ON CONFLICT DO NOTHING`
        : `DELETE FROM user_roles USING roles
           WHERE user_roles.user_id = $1 AND user_roles.role_id = roles.id AND roles.name = $2`,
      [id, administrativeRole]);
      if (assigned) await tx.query('DELETE FROM password_recoveries WHERE user_id = $1', [id]);
    });
  }

  /** Blocks or unblocks another account and revokes its sessions on block. */
  async setBlocked(actorId: string, id: string, blocked: boolean): Promise<void> {
    await auditMutation(this.db, {
      actorId, action: blocked ? 'account.blocked' : 'account.unblocked', objectType: 'user', objectId: id,
    }, async (tx) => {
      await requireManagedAccount(tx, actorId, id);
      await tx.query(
        `UPDATE users SET blocked_at = CASE WHEN $2 THEN now() END, updated_at = now()
         WHERE id = $1 AND (blocked_at IS NOT NULL) <> $2`,
        [id, blocked],
      );
      if (blocked) {
        await revokeAccountSessions(tx, actorId, id);
        await tx.query('DELETE FROM password_recoveries WHERE user_id = $1', [id]);
      }
    });
  }

  /** Creates the first administrator once, without elevating an existing account. */
  async bootstrapAdmin(body: unknown): Promise<boolean> {
    const id = await auditMutation(this.db, {
      source: 'deployment', action: 'account.bootstrap', objectType: 'user', role: 'admin',
    }, async (tx) => {
      const input = validateAccountInput(body);
      const hash = await this.passwords.hash(input.password);
      const [adminRole]: Array<{ id: number }> = await tx.query("SELECT id FROM roles WHERE name = 'admin' FOR NO KEY UPDATE");
      if (!adminRole) throw new Error('Apply database migrations before bootstrapping the administrator');
      const existing: unknown[] = await tx.query('SELECT 1 FROM user_roles WHERE role_id = $1 LIMIT 1', [adminRole.id]);
      if (existing.length) return null;
      return insertAccount(tx, input, hash, 'admin');
    }, (id) => id ? { objectId: id } : null);
    return id !== null;
  }
}

type Queries = Pick<DataSource, 'query'>;

async function registryRole(db: Queries, actorId: string): Promise<AdministrativeRole> {
  const roles = await activeRoles(db, actorId);
  if (roles.includes('admin')) return 'admin';
  if (roles.includes('tech_admin')) return 'tech_admin';
  throw new ForbiddenException();
}

function registrySelect(role: AdministrativeRole, extra = '') {
  const adminFields = role === 'admin' ? ', account.roles, u.id <> actor.id AS "canManage"' : ' ';
  return `SELECT u.id, u.email, u.full_name AS "fullName",
            CASE WHEN u.blocked_at IS NOT NULL THEN 'blocked'
                 WHEN u.is_active THEN 'active' ELSE 'inactive' END AS status
            ${adminFields}${extra}
          FROM users u
          CROSS JOIN (SELECT $1::uuid AS id) actor
          CROSS JOIN LATERAL (
            SELECT ARRAY(SELECT r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                         WHERE ur.user_id = u.id ORDER BY r.name) AS roles
          ) account`;
}

async function requireManagedAccount(db: Queries, actorId: string, id: string) {
  const accounts = await lockAccounts(db, actorId, id);
  if (await registryRole(db, actorId) !== 'admin' || actorId.toLowerCase() === id.toLowerCase()) {
    throw new ForbiddenException();
  }
  if (!accounts.includes(id.toLowerCase())) throw new NotFoundException();
}

async function insertAccount(db: Queries, input: ReturnType<typeof validateAccountInput>, hash: string, role: 'tutor' | 'admin') {
  const [user]: Array<{ id: string }> = await db.query(
    `INSERT INTO users (email, password_hash, full_name) VALUES ($1, $2, $3)
     ON CONFLICT ((lower(email))) DO NOTHING RETURNING id`,
    [input.email, hash, input.fullName],
  );
  if (!user) throw new ConflictException('Адрес электронной почты уже зарегистрирован');
  const roles: unknown[] = await db.query(
    'INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE name = $2 RETURNING role_id',
    [user.id, role],
  );
  if (!roles.length) throw new Error(`Missing account role: ${role}`);
  return user.id;
}

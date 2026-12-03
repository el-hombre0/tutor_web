import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { DataSource } from 'typeorm';
import { auditMutation, recordAudit, revokeAccountSessions } from '../audit/audit.js';
import { activeRoles, lockAccounts } from './account-access.js';
import { ArgonPasswordHasher, type PasswordHasher } from './auth.service.js';
import { validatePassword } from './validation.js';

type Decision = 'approve' | 'reject';
type ClassMember = 'student' | 'tutor';
type DirectRelationship = 'parent' | 'tutor';
type Queries = Pick<DataSource, 'query'>;
export interface RegistrationRequest {
  id: string;
  userId: string;
  ownerId: string;
  fullName: string;
  role: 'student' | 'parent';
  status: 'pending' | 'approved' | 'rejected';
  createdAt: Date;
}

@Injectable()
export class AccountWorkflows {
  constructor(
    @Inject(DataSource) private readonly db: Pick<DataSource, 'query' | 'transaction'>,
    @Inject(ArgonPasswordHasher) private readonly passwords: Pick<PasswordHasher, 'hash'>,
  ) {}

  /** Lists requests visible to the original code owner or a current administrator. */
  async listRegistrations(actorId: string): Promise<RegistrationRequest[]> {
    const roles = await this.assertRegistrationAccess(actorId);
    return this.db.query(
      registrationSelect() + `
       WHERE $2 OR (rr.owner_id = $1 AND
         ((requested.role = 'student' AND $3) OR (requested.role = 'parent' AND $4)))
       ORDER BY rr.created_at DESC, rr.id DESC`,
      [actorId, roles.includes('admin'), roles.includes('tutor'), roles.includes('student')],
    );
  }

  /** Checks whether the active account can review registration requests. */
  async assertRegistrationAccess(actorId: string): Promise<string[]> {
    const roles = await activeRoles(this.db, actorId);
    if (!roles.some((role) => ['admin', 'tutor', 'student'].includes(role))) throw new ForbiddenException();
    return roles;
  }

  /** Reviews a request, creating the original owner's relationship on approval. */
  async reviewRegistration(actorId: string, id: string, decision: Decision): Promise<void> {
    const approve = decision === 'approve';
    await auditMutation(this.db, {
      actorId, action: approve ? 'registration.approved' : 'registration.rejected',
      objectType: 'registration_request', objectId: id,
    }, async (tx) => {
      const [request]: RegistrationRequest[] = await tx.query(
        registrationSelect() + ' WHERE rr.id = $1 FOR NO KEY UPDATE OF rr', [id],
      );
      if (!request) throw new NotFoundException();
      const accounts = await lockAccounts(tx, actorId, request.userId, request.ownerId);
      const roles = await activeRoles(tx, actorId);
      const ownerRole = request.role === 'student' ? 'tutor' : 'student';
      if (!roles.includes('admin') && !(actorId === request.ownerId && roles.includes(ownerRole))) {
        throw new ForbiddenException();
      }
      if (request.status !== 'pending') throw new ConflictException('По заявке уже принято решение');
      if (approve) {
        if (!accounts.includes(request.userId) || !accounts.includes(request.ownerId)) throw new NotFoundException();
        const parentRequest = request.role === 'parent';
        const owner = parentRequest ? request.userId : request.ownerId;
        const student = parentRequest ? request.ownerId : request.userId;
        const kind = parentRequest ? 'parent' : 'tutor';
        const created = await insertDirectRelationship(tx, kind, owner, student);
        await tx.query('UPDATE users SET is_active = true, updated_at = now() WHERE id = $1', [request.userId]);
        if (created) {
          await recordAudit(tx, {
            actorId, action: 'relationship.added', objectType: parentRequest ? 'parent_student' : 'tutor_student',
            objectId: owner, relatedId: student,
          });
        }
      }
      await tx.query('UPDATE registration_requests SET status = $2, reviewer_id = $3, reviewed_at = now() WHERE id = $1',
        [id, approve ? 'approved' : 'rejected', actorId]);
      return request.userId;
    }, (applicantId) => ({ relatedId: applicantId }));
  }

  /** Links two existing active accounts as an administrator. Repeats keep the same link. */
  async addRelationship(actorId: string, kind: DirectRelationship, ownerId: string, studentId: string): Promise<void> {
    const { objectType } = directRelationship(kind);
    await auditMutation(this.db, {
      actorId, action: 'relationship.added', objectType, objectId: ownerId, relatedId: studentId,
    }, async (tx) => {
      const accounts = await lockAccounts(tx, actorId, ownerId, studentId);
      await assertAdmin(tx, actorId);
      const owner = ownerId.toLowerCase();
      const student = studentId.toLowerCase();
      if (owner === student) throw new BadRequestException('Нужны разные учётные записи');
      if (!accounts.includes(owner) || !accounts.includes(student)) throw new NotFoundException();
      await assertMemberRole(tx, owner, kind);
      await assertMemberRole(tx, student, 'student');
      return insertDirectRelationship(tx, kind, owner, student);
    }, (created) => created ? {} : null);
  }

  /** Removes an existing direct parent or tutor relationship as an administrator. */
  async removeRelationship(actorId: string, kind: DirectRelationship, ownerId: string, studentId: string): Promise<void> {
    const { table, column, objectType } = directRelationship(kind);
    await auditMutation(this.db, {
      actorId, action: 'relationship.removed', objectType,
      objectId: ownerId, relatedId: studentId,
    }, async (tx) => {
      await lockAccounts(tx, actorId, ownerId, studentId);
      await assertAdmin(tx, actorId);
      const removed: unknown[] = await tx.query(
        `WITH removed AS (DELETE FROM ${table} WHERE ${column} = $1 AND student_id = $2 RETURNING 1) SELECT 1 FROM removed`,
        [ownerId, studentId],
      );
      if (!removed.length) throw new NotFoundException();
    });
  }

  /** Changes class membership according to the class scope and the member role. */
  async setClassMember(actorId: string, kind: ClassMember, classId: string, userId: string, add: boolean): Promise<void> {
    await auditMutation(this.db, {
      actorId, action: add ? 'relationship.added' : 'relationship.removed',
      objectType: kind === 'student' ? 'class_student' : 'class_tutor', objectId: classId, relatedId: userId,
    }, async (tx) => {
      const accounts = await lockAccounts(tx, actorId, userId);
      const roles = await activeRoles(tx, actorId);
      const classes: unknown[] = await tx.query(
        'SELECT id FROM classes WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE', [classId],
      );
      if (!classes.length || !accounts.includes(userId.toLowerCase())) throw new NotFoundException();

      if (!roles.includes('admin')) {
        if (kind !== 'student' || !roles.includes('tutor')) throw new ForbiddenException();
        const allowed: unknown[] = await tx.query(
          `SELECT 1 FROM class_tutors WHERE class_id = $1 AND tutor_id = $2
           AND (NOT $4 OR EXISTS (SELECT 1 FROM tutor_students WHERE tutor_id = $2 AND student_id = $3))`,
          [classId, actorId, userId, add],
        );
        if (!allowed.length) throw new ForbiddenException();
      }

      const table = kind === 'student' ? 'class_students' : 'class_tutors';
      const column = kind === 'student' ? 'student_id' : 'tutor_id';
      if (add) {
        await assertMemberRole(tx, userId, kind);
        if (kind === 'student') {
          const eligible: unknown[] = await tx.query('SELECT 1 FROM users WHERE id = $1 AND student_archived_at IS NULL', [userId]);
          if (!eligible.length) throw new BadRequestException('Карточка ученика в архиве');
        }
        await tx.query(`INSERT INTO ${table} (class_id, ${column}) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [classId, userId]);
      } else {
        await tx.query(`DELETE FROM ${table} WHERE class_id = $1 AND ${column} = $2`, [classId, userId]);
      }
    });
  }

  /** Issues a short-lived recovery credential as an administrator or deployment operator. */
  async issueRecovery(actorId: string | null, userId: string): Promise<{ token: string }> {
    return auditMutation(this.db, {
      actorId: actorId ?? undefined, source: actorId === null ? 'deployment' : undefined,
      action: 'password.recovery_issued', objectType: 'user', objectId: userId,
    }, async (tx) => {
      await lockAccounts(tx, ...(actorId === null ? [userId] : [actorId, userId]));
      if (actorId !== null) {
        await assertAdmin(tx, actorId);
        if (actorId === userId.toLowerCase()) throw new ForbiddenException();
      }
      const targets: unknown[] = await tx.query(
        'SELECT 1 FROM users WHERE id = $1 AND is_active AND blocked_at IS NULL AND deleted_at IS NULL', [userId],
      );
      if (!targets.length) throw new NotFoundException();
      if (actorId !== null) await assertUnprivileged(tx, userId);
      const token = randomBytes(32).toString('base64url');
      await tx.query(
        `INSERT INTO password_recoveries (user_id, token_hash, expires_at, issued_by_deployment)
         VALUES ($1, $2, now() + interval '15 minutes', $3)
         ON CONFLICT (user_id) DO UPDATE SET token_hash = EXCLUDED.token_hash,
           expires_at = EXCLUDED.expires_at, issued_by_deployment = EXCLUDED.issued_by_deployment`,
        [userId, recoveryHash(token), actorId === null],
      );
      return { token };
    });
  }

  /** Redeems a one-time recovery token, updates the password and revokes old sessions. */
  async recoverPassword(body: unknown): Promise<void> {
    await auditMutation(this.db, { action: 'password.recovered', objectType: 'user' }, async (tx) => {
      if (!body || typeof body !== 'object' || !('token' in body) ||
          typeof body.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.token)) {
        throw new UnauthorizedException();
      }
      const password = validatePassword('password' in body ? body.password : undefined);
      const tokenHash = recoveryHash(body.token);
      const [target]: Array<{ user_id: string; issued_by_deployment: boolean }> = await tx.query(
        `SELECT user_id, issued_by_deployment FROM password_recoveries
         WHERE token_hash = $1 AND expires_at > clock_timestamp()`, [tokenHash],
      );
      if (!target) throw new UnauthorizedException();
      const { user_id: userId } = target;
      await lockAccounts(tx, userId);
      const roles = await activeRoles(tx, userId);
      if (!target.issued_by_deployment && await isPrivileged(tx, userId, roles)) throw new UnauthorizedException();
      const consumed: unknown[] = await tx.query(
        `WITH consumed AS (
           DELETE FROM password_recoveries WHERE user_id = $1 AND token_hash = $2
             AND expires_at > clock_timestamp() RETURNING 1
         ) SELECT 1 FROM consumed`, [userId, tokenHash],
      );
      if (!consumed.length) throw new UnauthorizedException();
      await tx.query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1',
        [userId, await this.passwords.hash(password)]);
      await revokeAccountSessions(tx, userId, userId);
      return userId;
    }, (userId) => ({ actorId: userId, objectId: userId }));
  }
}

function directRelationship(kind: DirectRelationship) {
  return kind === 'parent'
    ? { table: 'parent_students', column: 'parent_id', objectType: 'parent_student' } as const
    : { table: 'tutor_students', column: 'tutor_id', objectType: 'tutor_student' } as const;
}

async function insertDirectRelationship(db: Queries, kind: DirectRelationship, ownerId: string, studentId: string) {
  const { table, column } = directRelationship(kind);
  const created: unknown[] = await db.query(
    `INSERT INTO ${table} (${column}, student_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1`,
    [ownerId, studentId],
  );
  return created.length > 0;
}

async function assertMemberRole(db: Queries, userId: string, role: DirectRelationship | 'student') {
  const roles = await activeRoles(db, userId).catch((error: unknown) => {
    if (error instanceof UnauthorizedException) throw new BadRequestException('Участник должен быть активен');
    throw error;
  });
  if (!roles.includes(role)) throw new BadRequestException('Недопустимая роль участника');
}

function registrationSelect() {
  return `SELECT rr.id, rr.user_id AS "userId", rr.owner_id AS "ownerId", u.full_name AS "fullName",
                  requested.role, rr.status, rr.created_at AS "createdAt"
          FROM registration_requests rr JOIN users u ON u.id = rr.user_id
          JOIN LATERAL (
            SELECT r.name AS role FROM user_roles ur JOIN roles r ON r.id = ur.role_id
            WHERE ur.user_id = rr.user_id AND r.name IN ('student', 'parent') ORDER BY r.name LIMIT 1
          ) requested ON true`;
}

async function assertAdmin(db: Queries, actorId: string): Promise<void> {
  if (!(await activeRoles(db, actorId)).includes('admin')) throw new ForbiddenException();
}

async function assertUnprivileged(db: Queries, userId: string): Promise<void> {
  if (await isPrivileged(db, userId, await activeRoles(db, userId))) throw new ForbiddenException();
}

async function isPrivileged(db: Queries, userId: string, roles: string[]): Promise<boolean> {
  if (roles.includes('admin') || roles.includes('tech_admin')) return true;
  const auditors: unknown[] = await db.query('SELECT 1 FROM audit_readers WHERE user_id = $1', [userId]);
  return auditors.length > 0;
}

function recoveryHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

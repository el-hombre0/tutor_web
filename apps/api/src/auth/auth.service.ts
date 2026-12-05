import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import * as argon2 from 'argon2';
import { auditMutation, recordAudit } from '../audit/audit.js';
import { validateLogin, validateProfileUpdate, validateRegistration } from './validation.js';

export interface PasswordHasher { hash(password: string): Promise<string>; verify(hash: string, password: string): Promise<boolean>; }
export interface SessionTokens { accessToken: string; refreshToken: string }
export interface AuthenticatedSession { userId: string; sessionId: string }
export interface PersonalProfile { fullName: string; email: string }

@Injectable()
export class ArgonPasswordHasher implements PasswordHasher {
  /** Hashes a password using Argon2id. */
  async hash(password: string): Promise<string> { return argon2.hash(password, { type: argon2.argon2id }); }
  /** Verifies a password against a stored hash. */
  async verify(hash: string, password: string): Promise<boolean> { try { return await argon2.verify(hash, password); } catch { return false; } }
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(DataSource) private readonly db: Pick<DataSource, 'query' | 'transaction'>,
    @Inject(ArgonPasswordHasher) private readonly passwords: PasswordHasher,
    @Inject(JwtService) private readonly jwt: Pick<JwtService, 'signAsync' | 'verifyAsync'>,
  ) {}

  /** Validates an access JWT and resolves its active account and session. */
  async authenticate(authorization: string | undefined): Promise<AuthenticatedSession> {
    const match = /^Bearer\s+(\S+)$/i.exec(authorization ?? '');
    if (!match) throw new UnauthorizedException();
    const secret = accessSecret();
    let payload: { sub?: unknown; sid?: unknown; exp?: unknown };
    try {
      payload = await this.jwt.verifyAsync(match[1], { secret, algorithms: ['HS256'] });
    } catch {
      throw new UnauthorizedException();
    }
    if (!isUuid(payload?.sub) || !isUuid(payload.sid) || typeof payload.exp !== 'number') {
      throw new UnauthorizedException();
    }
    const sessions: Array<{ id: string }> = await this.db.query(
      `SELECT s.id FROM refresh_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = $1 AND u.id = $2 AND s.revoked_at IS NULL AND s.expires_at > now()
         AND u.is_active = true AND u.blocked_at IS NULL AND u.deleted_at IS NULL`,
      [payload.sid, payload.sub],
    );
    if (!sessions.length) throw new UnauthorizedException();
    return { userId: payload.sub, sessionId: payload.sid };
  }

  /** Returns the connection code for the authenticated account. */
  async getOwnCode(userId: string): Promise<{ code: string }> {
    const users: Array<{ connection_code: string }> = await this.db.query(
      'SELECT connection_code FROM users WHERE id = $1 AND is_active = true AND blocked_at IS NULL AND deleted_at IS NULL',
      [userId],
    );
    if (!users.length) throw new UnauthorizedException();
    return { code: users[0].connection_code };
  }

  /** Returns the current account's personal data. */
  async getOwnProfile(userId: string): Promise<PersonalProfile> {
    const [profile]: PersonalProfile[] = await this.db.query(
      'SELECT full_name AS "fullName", email FROM users WHERE id = $1 AND is_active AND blocked_at IS NULL AND deleted_at IS NULL',
      [userId],
    );
    if (!profile) throw new UnauthorizedException();
    return profile;
  }

  /** Updates the current profile and requires the current password for a new login email. */
  async updateOwnProfile(userId: string, sessionId: string, body: unknown): Promise<PersonalProfile> {
    const { fullName, email, currentPassword } = validateProfileUpdate(body);
    return auditMutation(this.db, { actorId: userId, action: 'profile.updated', objectType: 'user', objectId: userId }, async (tx) => {
      const [user]: Array<{ email: string; password_hash: string }> = await tx.query(
        'SELECT email, password_hash FROM users WHERE id = $1 AND is_active AND blocked_at IS NULL AND deleted_at IS NULL FOR NO KEY UPDATE',
        [userId],
      );
      if (!user) throw new UnauthorizedException();
      const sessions: unknown[] = await tx.query(
        'SELECT 1 FROM refresh_sessions WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now() FOR UPDATE',
        [sessionId, userId],
      );
      if (!sessions.length) throw new UnauthorizedException();

      if (user.email.toLowerCase() !== email) {
        if (!currentPassword || !await this.passwords.verify(user.password_hash, currentPassword)) {
          throw new ForbiddenException('Для смены почты укажите верный текущий пароль');
        }
        await tx.query('DELETE FROM password_recoveries WHERE user_id = $1', [userId]);
      }

      try {
        await tx.query('UPDATE users SET full_name = $2, email = $3, updated_at = now() WHERE id = $1', [userId, fullName, email]);
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
          throw new ConflictException('Этот адрес электронной почты уже зарегистрирован');
        }
        throw error;
      }
      return { fullName, email };
    });
  }

  /** Registers a student or parent as pending against a valid invitation. */
  async register(body: unknown): Promise<{ status: 'pending' }> {
    const input = validateRegistration(body);
    const hash = await this.passwords.hash(input.password);
    try {
      await this.db.transaction(async (tx) => {
        const requiredRole = input.role === 'student' ? 'tutor' : 'student';
        const owners: Array<{ id: string }> = await tx.query(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id WHERE u.connection_code=$1 AND u.is_active=true AND u.blocked_at IS NULL AND u.deleted_at IS NULL AND r.name=$2 LIMIT 1`, [input.code.toUpperCase(), requiredRole]);
        const invitations: Array<{ id: string; issuer_id: string }> = owners.length ? [] : await tx.query(`SELECT i.id, i.issuer_id FROM auth_invitations i JOIN users u ON u.id=i.issuer_id JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id WHERE i.code_hash=$1 AND i.role=$2 AND i.revoked_at IS NULL AND (i.expires_at IS NULL OR i.expires_at>now()) AND u.is_active=true AND u.blocked_at IS NULL AND u.deleted_at IS NULL AND r.name=$3 LIMIT 1`, [createHash('sha256').update(input.code).digest('hex'), input.role, requiredRole]);
        const ownerId = owners[0]?.id ?? invitations[0]?.issuer_id;
        if (!ownerId) throw new BadRequestException('Недействительный код приглашения');
        const roles = await tx.query('SELECT id FROM roles WHERE name=$1', [input.role]);
        if (!roles.length) throw new Error('Registration role is missing');
        const rows = await tx.query('INSERT INTO users (email,password_hash,full_name,is_active) VALUES ($1,$2,$3,false) RETURNING id', [input.email, hash, input.fullName]);
        await tx.query('INSERT INTO user_roles (user_id,role_id) VALUES ($1,$2)', [rows[0].id, roles[0].id]);
        await tx.query('INSERT INTO registration_requests (user_id,owner_id,invitation_id) VALUES ($1,$2,$3)', [rows[0].id, ownerId, invitations[0]?.id ?? null]);
        await recordAudit(tx, { actorId: rows[0].id, action: 'role.assigned', objectType: 'user', objectId: rows[0].id, role: input.role });
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') throw new ConflictException('Адрес электронной почты уже зарегистрирован');
      throw error;
    }
    return { status: 'pending' };
  }

  /** Verifies credentials and creates a refresh session with a new token pair. */
  async login(body: unknown): Promise<SessionTokens> {
    const input = validateLogin(body);
    const users: Array<{ id: string; password_hash: string; is_active: boolean }> = await this.db.query('SELECT id,password_hash,is_active FROM users WHERE lower(email)=$1 AND blocked_at IS NULL AND deleted_at IS NULL LIMIT 1', [input.email]);
    const user = users[0];
    const valid = user ? await this.passwords.verify(user.password_hash, input.password) : false;
    if (!user || !valid || !user.is_active) throw new UnauthorizedException('Неверные учётные данные или аккаунт не активирован');
    const sessionId = randomUUID();
    const refreshToken = newRefreshToken(sessionId);
    return this.db.transaction(async (tx) => {
      const sessions: Array<{ id: string }> = await tx.query(
        `INSERT INTO refresh_sessions (id, user_id, token_hash, expires_at)
         SELECT $1, id, $2, now() + interval '720 hours' FROM users
         WHERE id = $3 AND password_hash = $4 AND lower(email) = $5
           AND is_active = true AND blocked_at IS NULL AND deleted_at IS NULL FOR NO KEY UPDATE RETURNING id`,
        [sessionId, tokenHash(refreshToken), user.id, user.password_hash, input.email],
      );
      if (!sessions.length) throw new UnauthorizedException();
      const accessToken = await this.signAccessToken(tx, user.id, sessionId);
      return { accessToken, refreshToken };
    });
  }

  /** Replaces the current refresh hash and issues one new pair for the same session. */
  async refresh(body: unknown): Promise<SessionTokens> {
    const current = parseRefreshToken(body);
    const refreshToken = newRefreshToken(current.sessionId);
    return this.db.transaction('READ COMMITTED', async (tx) => {
      const sessions: Array<{ user_id: string }> = await tx.query(
        `WITH rotated AS (
           UPDATE refresh_sessions s
           SET token_hash = $3, expires_at = now() + interval '720 hours'
           FROM users u
           WHERE s.id = $1 AND s.token_hash = $2 AND s.revoked_at IS NULL AND s.expires_at > now()
             AND u.id = s.user_id AND u.is_active = true AND u.blocked_at IS NULL AND u.deleted_at IS NULL
           RETURNING s.user_id
         ) SELECT user_id FROM rotated`,
        [current.sessionId, current.hash, tokenHash(refreshToken)],
      );
      if (!sessions.length) throw new UnauthorizedException();
      const accessToken = await this.signAccessToken(tx, sessions[0].user_id, current.sessionId);
      return { accessToken, refreshToken };
    });
  }

  /** Revokes the session identified by its current refresh token. */
  async logout(body: unknown): Promise<void> {
    const current = parseRefreshToken(body);
    await this.db.transaction(async (tx) => {
      const [session]: Array<{ id: string; user_id: string }> = await tx.query(
        `WITH revoked AS (
           UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, now())
           WHERE id = $1 AND token_hash = $2 RETURNING id, user_id
         ) SELECT id, user_id FROM revoked`,
        [current.sessionId, current.hash],
      );
      if (!session) throw new UnauthorizedException();
      await recordAudit(tx, {
        actorId: session.user_id, action: 'session.revoked', objectType: 'session',
        objectId: session.id, relatedId: session.user_id,
      });
    });
  }

  /** Revokes a session owned by the authenticated account. */
  async revokeSession(userId: string, sessionId: string): Promise<void> {
    await auditMutation(this.db, {
      actorId: userId, action: 'session.revoked', objectType: 'session', objectId: sessionId, relatedId: userId,
    }, async (tx) => {
      const sessions: Array<{ id: string }> = await tx.query(
        `WITH revoked AS (
           UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, now())
           WHERE id = $1 AND user_id = $2 RETURNING id
         ) SELECT id FROM revoked`,
        [sessionId, userId],
      );
      if (!sessions.length) throw new NotFoundException();
    });
  }

  private async signAccessToken(db: Pick<DataSource, 'query'>, userId: string, sessionId: string): Promise<string> {
    const roles: Array<{ name: string }> = await db.query(
      'SELECT r.name FROM roles r JOIN user_roles ur ON ur.role_id = r.id WHERE ur.user_id = $1',
      [userId],
    );
    return this.jwt.signAsync(
      { sub: userId, sid: sessionId, roles: roles.map((role) => role.name), jti: randomUUID() },
      { secret: accessSecret(), algorithm: 'HS256', expiresIn: '15m' },
    );
  }
}

/** Returns the configured secret used to sign access tokens. */
export function accessSecret(): string {
  const secret = process.env.JWT_ACCESS_SECRET;
  if (!secret || secret.length < 32) throw new Error('JWT_ACCESS_SECRET must contain at least 32 characters');
  return secret;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
}

function newRefreshToken(sessionId: string): string {
  return `${sessionId}.${randomBytes(32).toString('base64url')}`;
}

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function parseRefreshToken(body: unknown): { sessionId: string; hash: string } {
  if (typeof body === 'object' && body !== null && 'refreshToken' in body &&
    typeof body.refreshToken === 'string' && body.refreshToken.length === 80) {
    const [sessionId, secret] = body.refreshToken.split('.');
    if (isUuid(sessionId) && /^[A-Za-z0-9_-]{43}$/.test(secret ?? '')) {
      return { sessionId, hash: tokenHash(body.refreshToken) };
    }
  }
  throw new UnauthorizedException();
}

import { BadRequestException, ConflictException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import * as argon2 from 'argon2';
import { validateLogin, validateRegistration } from './validation.js';

export interface PasswordHasher { hash(password: string): Promise<string>; verify(hash: string, password: string): Promise<boolean>; }
@Injectable()
export class ArgonPasswordHasher implements PasswordHasher {
  /** Hashes a password using Argon2id. */
  async hash(password: string): Promise<string> { return argon2.hash(password, { type: argon2.argon2id }); }
  /** Verifies a password against a stored hash. */
  async verify(hash: string, password: string): Promise<boolean> { try { return await argon2.verify(hash, password); } catch { return false; } }
}

@Injectable()
export class AuthService {
  constructor(@Inject(DataSource) private readonly db: Pick<DataSource, 'query' | 'transaction'>, @Inject(ArgonPasswordHasher) private readonly passwords: PasswordHasher, private readonly jwt: JwtService) {}

  /** Returns the caller's own code after validating the access token and account. */
  async getOwnCode(authorization: string | undefined): Promise<{ code: string }> {
    const match = /^Bearer\s+(\S+)$/i.exec(authorization ?? '');
    if (!match) throw new UnauthorizedException();
    const secret = process.env.JWT_ACCESS_SECRET;
    if (!secret || secret.length < 32) throw new Error('JWT_ACCESS_SECRET must contain at least 32 characters');
    let payload: { sub?: unknown; exp?: unknown };
    try { payload = await this.jwt.verifyAsync(match[1], { secret, algorithms: ['HS256'] }); }
    catch { throw new UnauthorizedException(); }
    if (typeof payload.sub !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.sub) || typeof payload.exp !== 'number') throw new UnauthorizedException();
    const users: Array<{ connection_code: string }> = await this.db.query('SELECT connection_code FROM users WHERE id=$1 AND is_active=true AND deleted_at IS NULL', [payload.sub]);
    if (!users.length) throw new UnauthorizedException();
    return { code: users[0].connection_code };
  }

  /** Registers a student or parent as pending against a valid invitation. */
  async register(body: unknown): Promise<{ status: 'pending' }> {
    const input = validateRegistration(body);
    const hash = await this.passwords.hash(input.password);
    try {
      await this.db.transaction(async (tx) => {
        const requiredRole = input.role === 'student' ? 'tutor' : 'student';
        const owners: Array<{ id: string }> = await tx.query(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id WHERE u.connection_code=$1 AND u.is_active=true AND u.deleted_at IS NULL AND r.name=$2 LIMIT 1`, [input.code.toUpperCase(), requiredRole]);
        const invitations: Array<{ id: string; issuer_id: string }> = owners.length ? [] : await tx.query(`SELECT i.id, i.issuer_id FROM auth_invitations i JOIN users u ON u.id=i.issuer_id JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id WHERE i.code_hash=$1 AND i.role=$2 AND i.revoked_at IS NULL AND (i.expires_at IS NULL OR i.expires_at>now()) AND u.is_active=true AND u.deleted_at IS NULL AND r.name=$3 LIMIT 1`, [createHash('sha256').update(input.code).digest('hex'), input.role, requiredRole]);
        const ownerId = owners[0]?.id ?? invitations[0]?.issuer_id;
        if (!ownerId) throw new BadRequestException('Недействительный код приглашения');
        const roles = await tx.query('SELECT id FROM roles WHERE name=$1', [input.role]);
        if (!roles.length) throw new Error('Registration role is missing');
        const rows = await tx.query('INSERT INTO users (email,password_hash,full_name,is_active) VALUES ($1,$2,$3,false) RETURNING id', [input.email, hash, input.fullName]);
        await tx.query('INSERT INTO user_roles (user_id,role_id) VALUES ($1,$2)', [rows[0].id, roles[0].id]);
        await tx.query('INSERT INTO registration_requests (user_id,owner_id,invitation_id) VALUES ($1,$2,$3)', [rows[0].id, ownerId, invitations[0]?.id ?? null]);
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') throw new ConflictException('Адрес электронной почты уже зарегистрирован');
      throw error;
    }
    return { status: 'pending' };
  }

  /** Verifies credentials and issues a short-lived access token. */
  async login(body: unknown): Promise<{ accessToken: string }> {
    const input = validateLogin(body);
    const users: Array<{ id: string; password_hash: string; is_active: boolean }> = await this.db.query('SELECT id,password_hash,is_active FROM users WHERE lower(email)=$1 AND deleted_at IS NULL LIMIT 1', [input.email]);
    const user = users[0];
    const valid = user ? await this.passwords.verify(user.password_hash, input.password) : false;
    if (!user || !valid || !user.is_active) throw new UnauthorizedException('Неверные учётные данные или аккаунт не активирован');
    const secret = process.env.JWT_ACCESS_SECRET;
    if (!secret || secret.length < 32) throw new Error('JWT_ACCESS_SECRET must contain at least 32 characters');
    const roles: Array<{ name: string }> = await this.db.query('SELECT r.name FROM roles r JOIN user_roles ur ON ur.role_id=r.id WHERE ur.user_id=$1', [user.id]);
    return { accessToken: await this.jwt.signAsync({ sub: user.id, roles: roles.map(r => r.name), jti: randomUUID() }, { secret, expiresIn: '15m' }) };
  }
}

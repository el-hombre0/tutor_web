import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service.js';

describe('AuthService', () => {
  it('rejects bad credentials without exposing account state', async () => {
    const db = { query: vi.fn().mockResolvedValue([]), transaction: vi.fn() };
    const passwords = { hash: vi.fn(), verify: vi.fn().mockResolvedValue(false) };
    const tokens = { signAsync: vi.fn() };
    const service = new AuthService(db as never, passwords, tokens as never);
    await expect(service.login({ email: 'x@example.com', password: 'bad' })).rejects.toBeInstanceOf(UnauthorizedException);
  });
  it('rejects a missing access token before querying the database', async () => {
    const db = { query: vi.fn(), transaction: vi.fn() };
    const passwords = { hash: vi.fn(), verify: vi.fn() };
    const tokens = { verifyAsync: vi.fn().mockRejectedValue(new Error('invalid')) };
    const service = new AuthService(db as never, passwords, tokens as never);
    await expect(service.authenticate(undefined)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(db.query).not.toHaveBeenCalled();
  });

  describe('authenticating access tokens', () => {
    const secret = 'test-secret-for-reading-account-codes';
    const userId = '10000000-0000-4000-8000-000000000001';
    const sessionId = '10000000-0000-4000-8000-000000000002';

    function setup(rows: Array<{ id: string }>) {
      const db = { query: vi.fn().mockResolvedValue(rows), transaction: vi.fn() };
      const passwords = { hash: vi.fn(), verify: vi.fn() };
      const jwt = new JwtService();
      return { db, jwt, service: new AuthService(db, passwords, jwt) };
    }

    beforeEach(() => vi.stubEnv('JWT_ACCESS_SECRET', secret));
    afterEach(() => vi.unstubAllEnvs());

    it.each([
      ['student'],
      ['parent'],
      ['tutor'],
      ['admin'],
      ['tech_admin'],
      ['parent', 'tutor'],
      [],
    ].map((roles) => ({ roles })))('authenticates an active session for roles $roles', async ({ roles }) => {
      const { db, jwt, service } = setup([{ id: sessionId }]);
      const token = await jwt.signAsync({ sub: userId, sid: sessionId, roles }, { secret, expiresIn: '15m' });

      await expect(service.authenticate(`Bearer ${token}`)).resolves.toEqual({ userId, sessionId });
      expect(db.query).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('s.revoked_at IS NULL'),
        [sessionId, userId],
      );
    });

    it('rejects a valid token when the active account lookup returns no user', async () => {
      const { jwt, service } = setup([]);
      const token = await jwt.signAsync({ sub: userId, sid: sessionId, roles: ['admin'] }, { secret, expiresIn: '15m' });

      await expect(service.authenticate(`Bearer ${token}`)).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects invalid, expired and legacy tokens before querying the database', async () => {
      const { db, jwt, service } = setup([]);
      const expired = await jwt.signAsync({ sub: userId, sid: sessionId }, { secret, expiresIn: -1 });
      const legacy = await jwt.signAsync({ sub: userId }, { secret, expiresIn: '15m' });

      await expect(service.authenticate('Bearer invalid')).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(service.authenticate(`Bearer ${expired}`)).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(service.authenticate(`Bearer ${legacy}`)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(db.query).not.toHaveBeenCalled();
    });
  });
});

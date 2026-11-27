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
  it('rejects a missing access token before reading the code', async () => {
    const db = { query: vi.fn(), transaction: vi.fn() };
    const passwords = { hash: vi.fn(), verify: vi.fn() };
    const tokens = { verifyAsync: vi.fn().mockRejectedValue(new Error('invalid')) };
    const service = new AuthService(db as never, passwords, tokens as never);
    await expect(service.getOwnCode(undefined)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(db.query).not.toHaveBeenCalled();
  });

  describe('reading the current account code', () => {
    const secret = 'test-secret-for-reading-account-codes';
    const userId = '10000000-0000-4000-8000-000000000001';

    function setup(rows: Array<{ connection_code: string }>) {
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
    ].map((roles) => ({ roles })))('returns the code for roles $roles', async ({ roles }) => {
      const code = 'A'.repeat(32);
      const { db, jwt, service } = setup([{ connection_code: code }]);
      const token = await jwt.signAsync({ sub: userId, roles }, { secret, expiresIn: '15m' });

      await expect(service.getOwnCode(`Bearer ${token}`)).resolves.toEqual({ code });
      expect(db.query).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/WHERE id=\$1 AND is_active=true AND deleted_at IS NULL/i),
        [userId],
      );
    });

    it('rejects a valid token when the active account lookup returns no user', async () => {
      const { jwt, service } = setup([]);
      const token = await jwt.signAsync({ sub: userId, roles: ['admin'] }, { secret, expiresIn: '15m' });

      await expect(service.getOwnCode(`Bearer ${token}`)).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects invalid and expired tokens before reading the code', async () => {
      const { db, jwt, service } = setup([]);
      const expired = await jwt.signAsync({ sub: userId }, { secret, expiresIn: -1 });

      await expect(service.getOwnCode('Bearer invalid')).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(service.getOwnCode(`Bearer ${expired}`)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(db.query).not.toHaveBeenCalled();
    });
  });
});

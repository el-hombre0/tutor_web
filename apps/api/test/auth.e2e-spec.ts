import { Test } from '@nestjs/testing';
import { UnauthorizedException, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
import request from 'supertest';
import { AuthController } from '../src/auth/auth.controller.js';
import { AccessTokenGuard } from '../src/auth/access-token.guard.js';
import { AuthService } from '../src/auth/auth.service.js';

describe('Auth HTTP endpoints', () => {
  let app: INestApplication;
  const id = '10000000-0000-4000-8000-000000000001';
  const tokens = { accessToken: 'test-token', refreshToken: 'test-refresh' };
  const auth = {
    register: vi.fn().mockResolvedValue({ status: 'pending' }),
    login: vi.fn().mockResolvedValue(tokens),
    authenticate: vi.fn((header: string | undefined) => {
      if (header !== 'Bearer test-token') throw new UnauthorizedException();
      return { userId: 'user-id', sessionId: id };
    }),
    getOwnCode: vi.fn().mockResolvedValue({ code: 'TEST-CODE' }),
    getOwnProfile: vi.fn().mockResolvedValue({ fullName: 'Анна Иванова', email: 'a@example.com' }),
    updateOwnProfile: vi.fn().mockResolvedValue({ fullName: 'Анна Иванова', email: 'b@example.com' }),
    refresh: vi.fn().mockResolvedValue(tokens),
    logout: vi.fn().mockResolvedValue(undefined),
    revokeSession: vi.fn().mockResolvedValue(undefined),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: APP_GUARD, useClass: AccessTokenGuard },
      ],
    }).overrideGuard(ThrottlerGuard).useValue({ canActivate: () => true }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  it('exposes registration and returns pending', async () => {
    await request(app.getHttpServer()).post('/auth/register').send({ role: 'student' }).expect(201).expect({ status: 'pending' });
  });
  it('returns both tokens without caching login or refresh responses', async () => {
    await request(app.getHttpServer()).post('/auth/login').send({ email: 'a@example.com', password: 'Example123' }).expect(200).expect('Cache-Control', 'no-store').expect(tokens);
    await request(app.getHttpServer()).post('/auth/refresh').send({ refreshToken: 'current' }).expect(200).expect('Cache-Control', 'no-store').expect(tokens);
    expect(auth.refresh).toHaveBeenCalledWith({ refreshToken: 'current' });
  });
  it('requires a verified session and passes its account ID to the code handler', async () => {
    await request(app.getHttpServer()).get('/auth/me/code').expect(401);
    await request(app.getHttpServer()).get('/auth/me/code').set('Authorization', 'Bearer test-token').expect(200).expect('Cache-Control', 'no-store').expect({ code: 'TEST-CODE' });
    expect(auth.getOwnCode).toHaveBeenCalledExactlyOnceWith('user-id');
  });
  it('logs out with a refresh token and requires JWT authentication for revocation by ID', async () => {
    await request(app.getHttpServer()).post('/auth/logout').send({ refreshToken: 'current' }).expect(204);
    expect(auth.logout).toHaveBeenCalledWith({ refreshToken: 'current' });
    await request(app.getHttpServer()).delete(`/auth/sessions/${id}`).expect(401);
    await request(app.getHttpServer()).delete(`/auth/sessions/${id}`).set('Authorization', 'Bearer test-token').expect(204);
    expect(auth.revokeSession).toHaveBeenCalledExactlyOnceWith('user-id', id);
  });
  it('only reads and updates the profile of the authenticated account', async () => {
    const api = request(app.getHttpServer());
    const changes = { fullName: 'Анна Иванова', email: 'b@example.com', currentPassword: 'Example123' };
    await api.get('/auth/me/profile').expect(401);
    await api.put('/auth/me/profile').send(changes).expect(401);
    await api.get('/auth/me/profile').set('Authorization', 'Bearer test-token')
      .expect(200).expect('Cache-Control', 'no-store').expect({ fullName: 'Анна Иванова', email: 'a@example.com' });
    await api.put('/auth/me/profile').set('Authorization', 'Bearer test-token').send(changes)
      .expect(200).expect('Cache-Control', 'no-store').expect({ fullName: 'Анна Иванова', email: 'b@example.com' });
    expect(auth.getOwnProfile).toHaveBeenCalledExactlyOnceWith('user-id');
    expect(auth.updateOwnProfile).toHaveBeenCalledExactlyOnceWith('user-id', id, changes);
  });
});

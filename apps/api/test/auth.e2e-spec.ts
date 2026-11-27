import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import request from 'supertest';
import { AuthController } from '../src/auth/auth.controller.js';
import { AuthService } from '../src/auth/auth.service.js';

describe('Auth HTTP endpoints', () => {
  let app: INestApplication;
  const auth = { register: vi.fn().mockResolvedValue({ status: 'pending' }), login: vi.fn().mockResolvedValue({ accessToken: 'test-token' }), getOwnCode: vi.fn().mockResolvedValue({ code: 'TEST-CODE' }) };
  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [AuthController], providers: [{ provide: AuthService, useValue: auth }] }).overrideGuard(ThrottlerGuard).useValue({ canActivate: () => true }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  it('exposes registration and returns pending', async () => {
    await request(app.getHttpServer()).post('/auth/register').send({ role: 'student' }).expect(201).expect({ status: 'pending' });
  });
  it('exposes login and returns the access token', async () => {
    await request(app.getHttpServer()).post('/auth/login').send({ email: 'a@example.com', password: 'Example123' }).expect(200).expect({ accessToken: 'test-token' });
  });
  it('forwards bearer authorization and prevents caching of the code', async () => {
    await request(app.getHttpServer()).get('/auth/me/code').set('Authorization', 'Bearer test-token').expect(200).expect('Cache-Control', 'no-store').expect({ code: 'TEST-CODE' });
    expect(auth.getOwnCode).toHaveBeenCalledWith('Bearer test-token');
  });
});

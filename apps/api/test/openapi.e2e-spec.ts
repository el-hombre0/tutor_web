import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import request from 'supertest';
import { AppController } from '../src/app.controller.js';
import { AppService } from '../src/app.service.js';
import { AuthController } from '../src/auth/auth.controller.js';
import { AuthService } from '../src/auth/auth.service.js';
import { setupOpenApi } from '../src/openapi.js';

describe('OpenAPI (e2e)', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it('serves Swagger UI and documents the contracts for all API routes', async () => {
    const module = await Test.createTestingModule({
      controllers: [AppController, AuthController],
      providers: [
        { provide: AppService, useValue: {} },
        { provide: AuthService, useValue: {} },
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    setupOpenApi(app);
    await app.init();
    const api = request(app.getHttpServer());

    await api
      .get('/docs/')
      .expect(200)
      .expect('Content-Type', /html/)
      .expect(/Swagger UI/);
    await api
      .get('/docs/swagger-ui-bundle.js')
      .expect(200)
      .expect('Content-Type', /javascript/);
    await api
      .get('/docs-yaml')
      .expect(200)
      .expect(/openapi:/);
    const { body } = await api.get('/docs-json').expect(200);
    expect(body).toMatchObject({
      openapi: expect.stringMatching(/^3\./),
      components: {
        securitySchemes: {
          bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        },
      },
    });

    const paths = body.paths;
    const health = paths['/health'].get;
    const register = paths['/auth/register'].post;
    const login = paths['/auth/login'].post;
    const ownCode = paths['/auth/me/code'].get;

    expect(Object.keys(health.responses)).toEqual(['200', '503']);
    expect(Object.keys(register.responses)).toEqual([
      '201',
      '400',
      '409',
      '429',
      '500',
    ]);
    expect(Object.keys(login.responses)).toEqual([
      '200',
      '400',
      '401',
      '429',
      '500',
    ]);
    expect(Object.keys(ownCode.responses)).toEqual([
      '200',
      '401',
      '429',
      '500',
    ]);
    expect(
      health.responses[503].content['application/json'].schema.properties
        .database.enum,
    ).toEqual(['down']);
    expect(register.requestBody.required).toBe(true);
    expect(
      register.requestBody.content['application/json'].schema,
    ).toMatchObject({
      required: ['email', 'password', 'fullName', 'role', 'code', 'consent'],
      properties: {
        role: { enum: ['student', 'parent'] },
        consent: { type: 'boolean', enum: [true] },
        password: { minLength: 8, maxLength: 128, writeOnly: true },
      },
    });
    expect(
      register.responses[201].content['application/json'].schema.properties
        .status.enum,
    ).toEqual(['pending']);
    expect(login.requestBody.required).toBe(true);
    expect(
      login.requestBody.content['application/json'].schema.required,
    ).toEqual(['email', 'password']);
    expect(
      login.responses[200].content['application/json'].schema.required,
    ).toEqual(['accessToken', 'refreshToken']);
    const refresh = paths['/auth/refresh'].post;
    expect(refresh.requestBody.content['application/json'].schema.required).toEqual(['refreshToken']);
    expect(refresh.responses[200].content['application/json'].schema.required).toEqual(['accessToken', 'refreshToken']);
    expect(paths['/auth/logout'].post.responses).toHaveProperty('204');
    expect(paths['/auth/sessions/{id}'].delete.security).toEqual([{ bearer: [] }]);
    expect(
      ownCode.responses[200].content['application/json'].schema.required,
    ).toEqual(['code']);
    expect(ownCode.responses[200].headers['Cache-Control'].schema.enum).toEqual(
      ['no-store'],
    );
    expect(ownCode.responses[429].headers).toHaveProperty('Retry-After');
    expect(ownCode.security).toEqual([{ bearer: [] }]);
    expect(health.security).toBeUndefined();
    expect(register.security).toBeUndefined();
    expect(login.security).toBeUndefined();
  });
});

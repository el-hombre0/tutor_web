import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import request from 'supertest';
import { AppController } from '../src/app.controller.js';
import { AppService } from '../src/app.service.js';
import { AuthController } from '../src/auth/auth.controller.js';
import { AuthService } from '../src/auth/auth.service.js';
import { UsersController } from '../src/users/users.controller.js';
import { UsersService } from '../src/users/users.service.js';
import { AuditController } from '../src/audit/audit.controller.js';
import { AccountWorkflows } from '../src/auth/account-workflows.js';
import { AccountWorkflowsController } from '../src/auth/account-workflows.controller.js';
import { DataSource } from 'typeorm';
import { setupOpenApi } from '../src/openapi.js';
import { StudentsController } from '../src/students/students.controller.js';
import { StudentsService } from '../src/students/students.service.js';
import { StudentEducationService } from '../src/students/student-education.service.js';
import { GroupsController } from '../src/groups/groups.controller.js';
import { GroupsService } from '../src/groups/groups.service.js';
import { MaterialsController } from '../src/materials/materials.controller.js';
import { MaterialUploads } from '../src/materials/material-uploads.service.js';
import { MaterialLibraryController } from '../src/materials/material-library.controller.js';
import { MaterialLibrary } from '../src/materials/material-library.service.js';
import { SubjectModulesController } from '../src/subject-modules/subject-modules.controller.js';
import { SubjectModules } from '../src/subject-modules/subject-modules.service.js';
import { LessonsController } from '../src/subject-modules/lessons.controller.js';
import { ModuleLessons } from '../src/subject-modules/lessons.service.js';

describe('OpenAPI (e2e)', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it('serves Swagger UI and documents the contracts for all API routes', async () => {
    const module = await Test.createTestingModule({
      controllers: [AppController, AuthController, UsersController, AuditController, AccountWorkflowsController, StudentsController, GroupsController, MaterialsController, MaterialLibraryController, LessonsController, SubjectModulesController],
      providers: [
        { provide: AppService, useValue: {} },
        { provide: AuthService, useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: DataSource, useValue: {} },
        { provide: AccountWorkflows, useValue: {} },
        { provide: StudentsService, useValue: {} },
        { provide: StudentEducationService, useValue: {} },
        { provide: GroupsService, useValue: {} },
        { provide: MaterialUploads, useValue: {} },
        { provide: MaterialLibrary, useValue: {} },
        { provide: SubjectModules, useValue: {} },
        { provide: ModuleLessons, useValue: {} },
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
    for (const path of ['/auth/me/profile', '/users', '/users/{id}', '/users/{id}/roles/{role}', '/users/{id}/block', '/students', '/students/{id}']) {
      for (const operation of Object.values(paths[path])) {
        expect(operation).toMatchObject({ security: [{ bearer: [] }] });
      }
    }
    expect(paths['/auth/me/profile'].put.requestBody.content['application/json'].schema).toMatchObject({
      required: ['fullName', 'email'], properties: { currentPassword: { writeOnly: true } },
    });
    expect(paths['/students'].get.responses[200].content['application/json'].schema.required).toEqual(['students', 'groups']);
    expect(paths['/students/{id}'].get.responses[200].content['application/json'].schema.required).toEqual(
      ['id', 'fullName', 'status', 'parents', 'tutors', 'groupTutors', 'groups', 'addableGroups', 'canManageRelationships', 'canFinishEducation'],
    );
    for (const operation of [
      paths['/students/modules/access'].head, paths['/students/{id}/modules'].get,
      paths['/modules'].head, paths['/modules'].get, paths['/modules'].post, paths['/modules/{id}'].get, paths['/modules/{id}/roster'].get,
      paths['/modules/{id}'].patch,
      paths['/modules/creation-options'].get,
      paths['/modules/{id}/teacher/{teacherId}'].put,
      paths['/modules/{id}/{participants}/{participantId}'].put,
      paths['/modules/{id}/{participants}/{participantId}'].delete,
      paths['/modules/{id}/participants'].get,
      paths['/modules/{id}/{participants}/{participantId}'].patch,
    ]) {
      expect(operation.security).toEqual([{ bearer: [] }]);
      expect(operation.responses).toHaveProperty('403');
    }
    expect(paths['/students/{id}/modules'].get.responses[200].content['application/json'].schema.items.required)
      .toEqual(['id', 'subject', 'period', 'teacher', 'canOpen']);
    expect(paths['/modules/{id}'].get.responses[200].content['application/json'].schema.required)
      .toEqual(['id', 'subject', 'period', 'teacher', 'semester', 'year', 'createdById', 'groups', 'canEdit', 'showGroupmates']);
    const lessons = '/modules/{moduleId}/lessons';
    expect(paths[lessons].post.requestBody.content).toHaveProperty('multipart/form-data');
    expect(paths[`${lessons}/{lessonId}/submission`].put.requestBody.content).toHaveProperty('multipart/form-data');
    const grade = paths[`${lessons}/{lessonId}/submissions/{submissionId}/grade`].put;
    expect(grade.security).toEqual([{ bearer: [] }]);
    expect(grade.requestBody.content['application/json'].schema.properties.comment).toMatchObject({
      type: 'string', maxLength: 1000, nullable: true,
    });
    const educationPreview = paths['/students/{id}/{operation}/preview'].post;
    const educationConfirm = paths['/students/{id}/{operation}'].post;
    expect(educationPreview.security).toEqual([{ bearer: [] }]);
    expect(educationPreview.responses).toHaveProperty('200');
    expect(educationPreview.responses[200].content['application/json'].schema).toMatchObject({
      required: ['sourceTutor', 'targetTutor', 'alreadyLinked', 'groups', 'revision'],
      properties: { groups: { items: { properties: {
        effect: { enum: ['leave', 'keep', 'hide-from-roster'] },
      } } } },
    });
    expect(educationConfirm.security).toEqual([{ bearer: [] }]);
    expect(educationConfirm.responses).toHaveProperty('409');
    expect(educationConfirm.requestBody.content['application/json'].schema.required).toEqual(['revision']);
    expect(paths['/audit'].head.security).toEqual([{ bearer: [] }]);
    expect(paths['/audit'].get.security).toEqual([{ bearer: [] }]);
    expect(paths['/registration-requests'].get.responses[200].content['application/json'].schema.items).toMatchObject({
      required: ['id', 'userId', 'ownerId', 'fullName', 'role', 'status', 'createdAt'],
      properties: { status: { enum: ['pending', 'approved', 'rejected'] } },
    });
    expect(paths['/classes'].get.responses[200].content['application/json'].schema.required)
      .toEqual(['groups', 'canCreate', 'canAssignTutors', 'tutorCandidates']);
    expect(paths['/classes'].post.responses[201].content['application/json'].schema.required).toEqual(['id', 'name', 'type']);
    expect(paths['/classes/{id}'].get.responses[200].content['application/json'].schema.required)
      .toEqual(['id', 'name', 'type', 'tutors', 'students', 'studentCandidates', 'canManage']);
    for (const upload of [paths['/materials/files'].post, paths['/materials/{id}/versions/files'].post]) {
      expect(upload.security).toEqual([{ bearer: [] }]);
      expect(upload.requestBody.content['application/octet-stream'].schema).toEqual({ type: 'string', format: 'binary' });
      expect(upload.responses).toHaveProperty('413');
      expect(upload.responses).toHaveProperty('415');
    }
    for (const operation of [
      paths['/materials'].get, paths['/materials'].post, paths['/materials/{id}'].get, paths['/materials/{id}/file/link'].get,
      paths['/materials/{id}/versions/{versionId}/file/link'].get,
      paths['/materials/{id}/versions/{versionId}/file'].get, paths['/materials/{id}/grants'].get,
      paths['/materials/{id}/grants/{target}/{granteeId}/{action}'].put,
      paths['/materials/{id}/grants/{target}/{granteeId}/{action}'].delete,
    ]) {
      expect(operation.security).toEqual([{ bearer: [] }]);
    }
    expect(paths['/materials/{id}/file/link'].get.responses[200].content['application/json'].schema.required)
      .toEqual(['url', 'expiresAt']);
    expect(paths['/materials/{id}/file/link'].get.parameters.map((parameter: { name: string }) => parameter.name))
      .toEqual(['id']);
    expect(paths['/materials/{id}/versions/{versionId}/file/link'].get.parameters.map((parameter: { name: string }) => parameter.name))
      .toEqual(['id', 'versionId']);
    expect(paths['/materials/{id}/versions/{versionId}/file'].get.parameters)
      .toEqual(expect.arrayContaining([expect.objectContaining({ name: 'signature', in: 'query', required: true })]));
    expect(paths['/materials'].get.responses[200].content['application/json'].schema.required).toEqual(['materials', 'total']);
    const membership = paths['/classes/{classId}/{members}/{id}'];
    for (const operation of [membership.put, membership.delete]) {
      expect(operation.security).toEqual([{ bearer: [] }]);
      expect(Object.keys(operation.responses)).toEqual(['204', '400', '401', '403', '404']);
    }
    expect(paths['/registration-requests/{id}/approve'].post.security).toEqual([{ bearer: [] }]);
    expect(paths['/relationships/{owners}/{ownerId}/students/{studentId}'].put.security).toEqual([{ bearer: [] }]);
    expect(paths['/users/{id}/password-recovery'].post.security).toEqual([{ bearer: [] }]);
    expect(paths['/auth/password-recovery'].post.security).toBeUndefined();
    expect(paths['/users'].head).toMatchObject({ security: [{ bearer: [] }] });
    expect(paths['/users'].post.requestBody.content['application/json'].schema).toMatchObject({
      required: ['email', 'password', 'fullName'],
      additionalProperties: false,
    });
  });
});

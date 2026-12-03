import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthController } from './auth.controller.js';
import { ArgonPasswordHasher, AuthService } from './auth.service.js';
import { AccessTokenGuard } from './access-token.guard.js';

import { AuditController } from '../audit/audit.controller.js';
import { AccountWorkflows } from './account-workflows.js';
import { AccountWorkflowsController } from './account-workflows.controller.js';
import { UsersController } from '../users/users.controller.js';
import { UsersService } from '../users/users.service.js';
import { StudentsController } from '../students/students.controller.js';
import { StudentsService } from '../students/students.service.js';
import { StudentEducationService } from '../students/student-education.service.js';
import { GroupsController } from '../groups/groups.controller.js';
import { GroupsService } from '../groups/groups.service.js';

@Module({
  imports: [JwtModule.register({}), ThrottlerModule.forRoot([{ ttl: 60000, limit: 50 }])],
  controllers: [AuthController, UsersController, AuditController, AccountWorkflowsController, StudentsController, GroupsController],
  providers: [AuthService, ArgonPasswordHasher, UsersService, AccountWorkflows, StudentsService, StudentEducationService, GroupsService, { provide: APP_GUARD, useClass: AccessTokenGuard }],
})
export class AuthModule {}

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

@Module({
  imports: [JwtModule.register({}), ThrottlerModule.forRoot([{ ttl: 60000, limit: 5 }])],
  controllers: [AuthController, UsersController, AuditController, AccountWorkflowsController],
  providers: [AuthService, ArgonPasswordHasher, UsersService, AccountWorkflows, { provide: APP_GUARD, useClass: AccessTokenGuard }],
})
export class AuthModule {}

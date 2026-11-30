import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthController } from './auth.controller.js';
import { ArgonPasswordHasher, AuthService } from './auth.service.js';
import { AccessTokenGuard } from './access-token.guard.js';

@Module({
  imports: [JwtModule.register({}), ThrottlerModule.forRoot([{ ttl: 60000, limit: 5 }])],
  controllers: [AuthController],
  providers: [AuthService, ArgonPasswordHasher, { provide: APP_GUARD, useClass: AccessTokenGuard }],
})
export class AuthModule {}

import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthController } from './auth.controller.js';
import { ArgonPasswordHasher, AuthService } from './auth.service.js';

@Module({ imports: [JwtModule.register({}), ThrottlerModule.forRoot([{ ttl: 60000, limit: 5 }])], controllers: [AuthController], providers: [AuthService, ArgonPasswordHasher] })
export class AuthModule {}

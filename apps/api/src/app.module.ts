import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module.js';
import { TypeOrmModule } from '@nestjs/typeorm';
import { databaseOptions } from './database/config.js';
import { DatabaseModule } from './database/database.module.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DatabaseHealth, PostgresHealth } from './database-health.js';
import { MaterialsModule } from './materials/materials.module.js';
import { SubjectModulesModule } from './subject-modules/subject-modules.module.js';

@Module({
  imports: [TypeOrmModule.forRootAsync({
    useFactory: () => ({ ...databaseOptions(process.env, process.argv.includes('--migrate')), retryAttempts: 1 }),
  }), DatabaseModule, AuthModule, MaterialsModule, SubjectModulesModule],
  controllers: [AppController],
  providers: [AppService, { provide: DatabaseHealth, useClass: PostgresHealth }],
})
export class AppModule {}

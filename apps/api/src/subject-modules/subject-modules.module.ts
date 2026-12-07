import { Module } from '@nestjs/common';
import { SubjectModulesController } from './subject-modules.controller.js';
import { SubjectModules } from './subject-modules.service.js';

@Module({
  controllers: [SubjectModulesController],
  providers: [SubjectModules],
  exports: [SubjectModules],
})
export class SubjectModulesModule {}

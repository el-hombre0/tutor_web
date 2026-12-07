import { Module } from '@nestjs/common';
import { LessonsController } from './lessons.controller.js';
import { ModuleLessons } from './lessons.service.js';
import { SubjectModulesController } from './subject-modules.controller.js';
import { SubjectModules } from './subject-modules.service.js';

@Module({
  // Register literal lesson paths before the generic module participant paths.
  controllers: [LessonsController, SubjectModulesController],
  providers: [SubjectModules, ModuleLessons],
  exports: [SubjectModules],
})
export class SubjectModulesModule {}

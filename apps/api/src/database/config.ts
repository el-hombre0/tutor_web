import type { DataSourceOptions } from 'typeorm';
import { UserEntity, RoleEntity, TutorStudentEntity, SchoolClassEntity, RefreshSessionEntity } from './entities.js';
import { UserCodes1730000000002 } from './migrations/1730000000002-user-codes.js';
import { Auth1730000000001 } from './migrations/1730000000001-auth.js';
import { InitialSchema1730000000000 } from './migrations/1730000000000-initial-schema.js';

import { UserBlocking1730000000003 } from './migrations/1730000000003-user-blocking.js';

import { Audit1730000000004 } from './migrations/1730000000004-audit.js';
import { StudentArchive1730000000005 } from './migrations/1730000000005-student-archive.js';
import { MaterialLibrary1730000000006 } from './migrations/1730000000006-material-library.js';
import { SubjectModules1730000000007 } from './migrations/1730000000007-subject-modules.js';
import { ModuleGroups1730000000008 } from './migrations/1730000000008-module-groups.js';
import { ModuleLessons1730000000009 } from './migrations/1730000000009-module-lessons.js';
import { LessonGradeComment1730000000010 } from './migrations/1730000000010-lesson-grade-comment.js';

/** Builds PostgreSQL configuration with optional startup migrations. */
export function databaseOptions(env: NodeJS.ProcessEnv, migrationsRun = false): DataSourceOptions {
  const port = Number(env.POSTGRES_PORT ?? 5432);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid POSTGRES_PORT');
  return { type: 'postgres', host: env.POSTGRES_HOST ?? '127.0.0.1', port, username: env.POSTGRES_USER, password: env.POSTGRES_PASSWORD, database: env.POSTGRES_DB, entities: [UserEntity, RoleEntity, TutorStudentEntity, SchoolClassEntity, RefreshSessionEntity], migrations: [InitialSchema1730000000000, Auth1730000000001, UserCodes1730000000002, UserBlocking1730000000003, Audit1730000000004, StudentArchive1730000000005, MaterialLibrary1730000000006, SubjectModules1730000000007, ModuleGroups1730000000008, ModuleLessons1730000000009, LessonGradeComment1730000000010], synchronize: false, migrationsRun };
}

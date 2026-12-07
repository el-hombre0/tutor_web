import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SubjectModules1730000000007 implements MigrationInterface {
  /** Adds subject modules and their group and individual enrollment sources. */
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE subject_modules (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        subject varchar(255) NOT NULL CHECK (btrim(subject) <> ''),
        period varchar(255) NOT NULL CHECK (btrim(period) <> ''),
        teacher_id uuid NOT NULL REFERENCES users(id)
      );
      CREATE TABLE module_groups (
        module_id uuid NOT NULL REFERENCES subject_modules(id) ON DELETE CASCADE,
        class_id uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        PRIMARY KEY (module_id, class_id)
      );
      CREATE TABLE module_students (
        module_id uuid NOT NULL REFERENCES subject_modules(id) ON DELETE CASCADE,
        student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (module_id, student_id)
      );
      CREATE INDEX idx_module_groups_class ON module_groups(class_id, module_id);
      CREATE INDEX idx_module_students_student ON module_students(student_id, module_id)
    `);
  }

  /** Removes the subject module tables. */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE module_students, module_groups, subject_modules');
  }
}

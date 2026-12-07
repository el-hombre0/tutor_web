import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ModuleLessons1730000000009 implements MigrationInterface {
  /** Adds module lessons, homework and private attachments. */
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE module_lessons (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        module_id uuid NOT NULL REFERENCES subject_modules(id) ON DELETE CASCADE,
        title varchar(255) NOT NULL CHECK (btrim(title) <> ''),
        description text NOT NULL,
        deadline timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_module_lessons_module ON module_lessons(module_id, created_at, id);
      CREATE TABLE lesson_submissions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        lesson_id uuid NOT NULL REFERENCES module_lessons(id) ON DELETE CASCADE,
        student_id uuid NOT NULL REFERENCES users(id),
        answer text NOT NULL,
        submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
        score smallint CHECK (score BETWEEN 0 AND 10),
        UNIQUE (lesson_id, student_id),
        UNIQUE (lesson_id, id)
      );
      CREATE TABLE lesson_files (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        lesson_id uuid NOT NULL REFERENCES module_lessons(id) ON DELETE CASCADE,
        submission_id uuid,
        name varchar(255) NOT NULL,
        bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 10485760),
        FOREIGN KEY (lesson_id, submission_id) REFERENCES lesson_submissions(lesson_id, id) ON DELETE CASCADE
      );
      CREATE INDEX idx_lesson_files_owner ON lesson_files(lesson_id, submission_id);
    `);
  }

  /** Removes the lesson data and its attachments. */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE lesson_files, lesson_submissions, module_lessons');
  }
}

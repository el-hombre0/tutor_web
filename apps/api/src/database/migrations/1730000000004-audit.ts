import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Audit1730000000004 implements MigrationInterface {
  /** Adds the audit journal, access grants and tables needed by audited workflows. */
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE audit_events (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        actor_kind varchar(12) NOT NULL CHECK (actor_kind IN ('user', 'anonymous', 'deployment')),
        actor_id uuid,
        action varchar(40) NOT NULL,
        object_type varchar(24) NOT NULL,
        object_id uuid,
        related_id uuid,
        role varchar(16) CHECK (role IN ('admin', 'tech_admin', 'tutor', 'student', 'parent')),
        result varchar(12) NOT NULL CHECK (result IN ('success', 'denied', 'not_found', 'invalid', 'conflict', 'failed')),
        CHECK ((actor_kind = 'user') = (actor_id IS NOT NULL))
      )`);
    await queryRunner.query(`CREATE TABLE audit_readers (
      user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
    )`);
    await queryRunner.query(`CREATE TABLE parent_students (
      parent_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (parent_id, student_id), CHECK (parent_id <> student_id)
    )`);
    await queryRunner.query(`CREATE TABLE password_recoveries (
      user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      token_hash char(64) NOT NULL UNIQUE,
      expires_at timestamptz NOT NULL,
      issued_by_deployment boolean NOT NULL DEFAULT false
    )`);
  }

  /** Removes the journal and its supporting tables. */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE password_recoveries, parent_students, audit_readers, audit_events');
  }
}

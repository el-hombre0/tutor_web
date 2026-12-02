import type { MigrationInterface, QueryRunner } from 'typeorm';

export class StudentArchive1730000000005 implements MigrationInterface {
  /** Stores the pupil's archive status independently of account access. */
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE users ADD COLUMN student_archived_at timestamptz');
  }

  /** Removes the pupil archive status. */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE users DROP COLUMN student_archived_at');
  }
}

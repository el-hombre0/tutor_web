import type { MigrationInterface, QueryRunner } from 'typeorm';

export class UserBlocking1730000000003 implements MigrationInterface {
  /** Stores administrative blocks independently from account activation. */
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE users ADD COLUMN blocked_at timestamptz');
  }

  /** Removes the administrative block column. */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE users DROP COLUMN blocked_at');
  }
}

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LessonGradeComment1730000000010 implements MigrationInterface {
  /** Adds an optional comment to the current grade. */
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE lesson_submissions ADD COLUMN grade_comment varchar(1000)
        CHECK (grade_comment IS NULL OR score IS NOT NULL)
    `);
  }

  /** Removes the comment column while preserving existing grades. */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE lesson_submissions DROP COLUMN grade_comment');
  }
}

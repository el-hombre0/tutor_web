import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ModuleGroups1730000000008 implements MigrationInterface {
  /** Stores module metadata and migrates direct enrollments to individual groups. */
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE subject_modules
        ADD COLUMN semester smallint CHECK (semester IN (1, 2)),
        ADD COLUMN year smallint CHECK (year BETWEEN 1000 AND 9999),
        ADD COLUMN created_by_id uuid REFERENCES users(id),
        ADD CHECK ((semester IS NULL) = (year IS NULL));
      UPDATE subject_modules
      SET semester=left(period, 1)::smallint, year=right(period, 4)::smallint
      WHERE period ~ '^[12] семестр [1-9][0-9]{3}$';
      UPDATE subject_modules m SET created_by_id=(
        SELECT e.actor_id FROM audit_events e JOIN users u ON u.id=e.actor_id
        WHERE e.action='module.created' AND e.object_type='module' AND e.result='success' AND e.object_id=m.id
        ORDER BY e.id LIMIT 1
      );

      ALTER TABLE classes
        ADD COLUMN individual_student_id uuid UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        ADD COLUMN type text GENERATED ALWAYS AS (
          CASE WHEN individual_student_id IS NULL THEN 'regular' ELSE 'individual' END
        ) STORED,
        ADD CHECK (individual_student_id IS NULL OR deleted_at IS NULL),
        ADD CONSTRAINT fk_individual_group_roster FOREIGN KEY (id, individual_student_id)
          REFERENCES class_students(class_id, student_id) DEFERRABLE INITIALLY DEFERRED;

      CREATE FUNCTION enforce_individual_group_roster() RETURNS trigger LANGUAGE plpgsql
      SET search_path FROM CURRENT AS $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM classes
          WHERE id=NEW.class_id AND individual_student_id<>NEW.student_id
        ) THEN
          RAISE EXCEPTION 'An individual group can only contain its designated student' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER individual_group_roster_guard BEFORE INSERT OR UPDATE ON class_students
        FOR EACH ROW EXECUTE FUNCTION enforce_individual_group_roster();

      INSERT INTO classes (name, individual_student_id)
      SELECT DISTINCT left('Индивидуально: ' || u.full_name, 255), u.id
      FROM module_students ms JOIN users u ON u.id=ms.student_id;
      INSERT INTO class_students (class_id, student_id)
      SELECT id, individual_student_id FROM classes WHERE individual_student_id IS NOT NULL;
      INSERT INTO module_groups (module_id, class_id)
      SELECT ms.module_id, c.id FROM module_students ms JOIN classes c ON c.individual_student_id=ms.student_id;
      DROP TABLE module_students
    `);
  }

  /** Restores direct enrollments for the previous module API. */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE module_students (
        module_id uuid NOT NULL REFERENCES subject_modules(id) ON DELETE CASCADE,
        student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (module_id, student_id)
      );
      CREATE INDEX idx_module_students_student ON module_students(student_id, module_id);
      INSERT INTO module_students (module_id, student_id)
      SELECT mg.module_id, c.individual_student_id FROM module_groups mg
      JOIN classes c ON c.id=mg.class_id WHERE c.individual_student_id IS NOT NULL;
      ALTER TABLE classes DROP CONSTRAINT fk_individual_group_roster;
      DROP TRIGGER individual_group_roster_guard ON class_students;
      DROP FUNCTION enforce_individual_group_roster();
      DELETE FROM classes WHERE individual_student_id IS NOT NULL;
      ALTER TABLE classes DROP COLUMN type, DROP COLUMN individual_student_id;
      ALTER TABLE subject_modules DROP COLUMN semester, DROP COLUMN year, DROP COLUMN created_by_id
    `);
  }
}

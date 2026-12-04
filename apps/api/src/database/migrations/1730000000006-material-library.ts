import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MaterialLibrary1730000000006 implements MigrationInterface {
  /** Creates material history, private file metadata, sharing and discussions. */
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE materials (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id uuid NOT NULL REFERENCES users(id),
        title text NOT NULL CHECK (btrim(title) <> ''),
        current_version_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE material_files (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        storage_key text NOT NULL UNIQUE CHECK (storage_key <> ''),
        original_name text NOT NULL CHECK (original_name <> ''),
        media_type text NOT NULL CHECK (media_type <> ''),
        size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE material_versions (
        material_id uuid NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        version_number integer NOT NULL CHECK (version_number > 0),
        author_id uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        body text,
        file_id uuid REFERENCES material_files(id),
        PRIMARY KEY (material_id, id),
        UNIQUE (material_id, version_number),
        CHECK (num_nonnulls(body, file_id) = 1)
      );
      ALTER TABLE materials ADD CONSTRAINT fk_material_current_version
        FOREIGN KEY (id, current_version_id) REFERENCES material_versions(material_id, id)
        DEFERRABLE INITIALLY DEFERRED;

      CREATE TABLE material_grants (
        material_id uuid NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
        user_id uuid REFERENCES users(id) ON DELETE CASCADE,
        class_id uuid REFERENCES classes(id) ON DELETE CASCADE,
        action text NOT NULL CHECK (action IN ('read', 'download', 'comment', 'edit', 'rollback')),
        CHECK (num_nonnulls(user_id, class_id) = 1)
      );
      CREATE UNIQUE INDEX uq_material_user_grant ON material_grants(user_id, material_id, action)
        WHERE user_id IS NOT NULL;
      CREATE UNIQUE INDEX uq_material_class_grant ON material_grants(class_id, material_id, action)
        WHERE class_id IS NOT NULL;

      CREATE TABLE material_comments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        material_id uuid NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
        author_id uuid NOT NULL REFERENCES users(id),
        body text NOT NULL CHECK (btrim(body) <> ''),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_material_comments_material ON material_comments(material_id, created_at);
      CREATE TABLE material_mentions (
        comment_id uuid NOT NULL REFERENCES material_comments(id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (comment_id, user_id)
      )
    `);
  }

  /** Removes the library tables while preserving existing accounts and classes. */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE material_mentions, material_comments, material_grants, material_versions, material_files, materials');
  }
}

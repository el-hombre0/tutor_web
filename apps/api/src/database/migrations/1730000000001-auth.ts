import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Auth1730000000001 implements MigrationInterface {
  /** Adds invitation and registration approval records. */
  async up(q: QueryRunner): Promise<void> {
    await q.query('CREATE UNIQUE INDEX users_email_lower_unique ON users (lower(email))');
    await q.query(`CREATE TABLE auth_invitations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code_hash varchar(64) NOT NULL UNIQUE, issuer_id uuid NOT NULL REFERENCES users(id), role varchar(16) NOT NULL CHECK (role IN ('student','parent')), expires_at timestamptz, revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now())`);
    await q.query(`CREATE TABLE registration_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE REFERENCES users(id), invitation_id uuid NOT NULL REFERENCES auth_invitations(id), status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')), consent_at timestamptz NOT NULL DEFAULT now(), reviewer_id uuid REFERENCES users(id), reviewed_at timestamptz, reason text, created_at timestamptz NOT NULL DEFAULT now())`);
  }
  /** Removes invitation and approval records. */
  async down(q: QueryRunner): Promise<void> { await q.query('DROP TABLE registration_requests, auth_invitations'); await q.query('DROP INDEX users_email_lower_unique'); }
}

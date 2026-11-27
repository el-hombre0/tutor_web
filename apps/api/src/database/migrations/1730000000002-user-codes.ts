import type { MigrationInterface, QueryRunner } from 'typeorm';

export class UserCodes1730000000002 implements MigrationInterface {
  /** Adds a unique code to each user and preserves the owner of existing requests. */
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users ADD COLUMN connection_code varchar(32) NOT NULL DEFAULT upper(replace(gen_random_uuid()::text, '-', ''))`);
    await q.query('ALTER TABLE users ADD CONSTRAINT users_connection_code_unique UNIQUE (connection_code)');
    await q.query('ALTER TABLE registration_requests ADD COLUMN owner_id uuid REFERENCES users(id)');
    await q.query('UPDATE registration_requests r SET owner_id = i.issuer_id FROM auth_invitations i WHERE i.id = r.invitation_id');
    await q.query('ALTER TABLE registration_requests ALTER COLUMN owner_id SET NOT NULL');
    await q.query('ALTER TABLE registration_requests ALTER COLUMN invitation_id DROP NOT NULL');
  }
  /** Removes the new fields only when no requests depend solely on them. */
  async down(q: QueryRunner): Promise<void> {
    const result: Array<{ count: string }> = await q.query('SELECT count(*) AS count FROM registration_requests WHERE invitation_id IS NULL');
    if (result[0].count !== '0') throw new Error('Cannot revert while requests use user codes');
    await q.query('ALTER TABLE registration_requests ALTER COLUMN invitation_id SET NOT NULL');
    await q.query('ALTER TABLE registration_requests DROP COLUMN owner_id');
    await q.query('ALTER TABLE users DROP CONSTRAINT users_connection_code_unique');
    await q.query('ALTER TABLE users DROP COLUMN connection_code');
  }
}

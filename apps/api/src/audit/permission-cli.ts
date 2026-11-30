import dataSource from '../database/data-source.js';
import { lockAccounts } from '../auth/account-access.js';
import { auditMutation } from './audit.js';

const [operation, email] = process.argv.slice(2);
if ((operation !== 'grant' && operation !== 'revoke') || !email?.trim()) {
  throw new Error('Usage: audit:permission <grant|revoke> <email>');
}

await dataSource.initialize();
try {
  const [user]: Array<{ id: string }> = await dataSource.query(
    'SELECT id FROM users WHERE lower(email) = $1 AND deleted_at IS NULL', [email.trim().toLowerCase()],
  );
  if (!user) throw new Error('Account not found');
  await auditMutation(dataSource, {
    source: 'deployment', action: operation === 'grant' ? 'audit.read_granted' : 'audit.read_revoked',
    objectType: 'user', objectId: user.id,
  }, async (tx) => {
    if (!(await lockAccounts(tx, user.id)).length) throw new Error('Account not found');
    if (operation === 'grant') await tx.query('DELETE FROM password_recoveries WHERE user_id = $1', [user.id]);
    await tx.query(operation === 'grant'
      ? 'INSERT INTO audit_readers (user_id) VALUES ($1) ON CONFLICT DO NOTHING'
      : 'DELETE FROM audit_readers WHERE user_id = $1', [user.id]);
  });
  console.log(operation === 'grant' ? 'Разрешение audit.read выдано.' : 'Разрешение audit.read отозвано.');
} finally {
  await dataSource.destroy();
}

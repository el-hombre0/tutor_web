import dataSource from '../database/data-source.js';
import { AccountWorkflows } from './account-workflows.js';
import { ArgonPasswordHasher } from './auth.service.js';

const [email] = process.argv.slice(2);
if (!email?.trim()) throw new Error('Usage: password:recover <email>');

await dataSource.initialize();
try {
  const [user]: Array<{ id: string }> = await dataSource.query(
    'SELECT id FROM users WHERE lower(email) = $1 AND deleted_at IS NULL', [email.trim().toLowerCase()],
  );
  if (!user) throw new Error('Account not found');
  const workflows = new AccountWorkflows(dataSource, new ArgonPasswordHasher());
  const { token } = await workflows.issueRecovery(null, user.id);
  process.stdout.write(`${token}\n`);
} finally {
  await dataSource.destroy();
}

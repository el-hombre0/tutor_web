import dataSource from '../database/data-source.js';
import { ArgonPasswordHasher } from '../auth/auth.service.js';
import { UsersService } from './users.service.js';

await dataSource.initialize();
try {
  const users = new UsersService(dataSource, new ArgonPasswordHasher());
  const created = await users.bootstrapAdmin({
    email: process.env.BOOTSTRAP_ADMIN_EMAIL,
    fullName: process.env.BOOTSTRAP_ADMIN_FULL_NAME,
    password: process.env.BOOTSTRAP_ADMIN_PASSWORD,
  });
  console.log(created ? 'Администратор создан.' : 'Администратор уже существует.');
} finally {
  await dataSource.destroy();
}

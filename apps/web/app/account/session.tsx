'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { accountAction, logoutAction } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { withSessionLock } from '@/lib/session-lock';

type AccountResult = Awaited<ReturnType<typeof accountAction>>;

/** Loads the account through the session and lets the user sign out. */
export function AccountSession() {
  const router = useRouter();
  const [account, setAccount] = useState<AccountResult>();
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');

  useEffect(() => {
    let active = true;
    void (async () => {
      const result = await loadAccount();
      if (active) setAccount(result);
    })();
    return () => { active = false; };
  }, []);

  async function signOut() {
    setLogoutError('');
    setLoggingOut(true);
    try {
      const result = await withSessionLock(logoutAction);
      if (result.kind === 'logged-out') {
        setAccount({ kind: 'expired' });
        router.replace('/login');
      } else setLogoutError(result.message);
    } catch {
      setLogoutError('Не удалось завершить сеанс. Попробуйте позже.');
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <div className="w-full max-w-[440px] space-y-6 text-[#263c33]">
      <h1 className="font-serif text-4xl tracking-tight">Личный кабинет</h1>
      {!account && <p role="status">Загружаем данные аккаунта…</p>}
      {account?.kind === 'expired' && <Button asChild><Link href="/login">Войти в аккаунт</Link></Button>}
      {account?.kind === 'error' && (
        <>
          <p role="alert">{account.message}</p>
          <Button onClick={async () => { setAccount(undefined); setAccount(await loadAccount()); }}>Повторить</Button>
        </>
      )}
      {account?.kind === 'account' && (
        <div className="space-y-4">
          <dl>
            <dt className="mb-2 text-sm font-semibold">Ваш код для привязки аккаунтов</dt>
            <dd className="break-all font-mono text-sm">{account.code}</dd>
          </dl>
          <nav aria-label="Разделы личного кабинета" className="flex flex-wrap gap-4 text-sm">
            <Link href="/account/profile" className="underline underline-offset-4">Мой профиль</Link>
            {account.canAccessModules && <Link href="/account/modules" className="underline underline-offset-4">Учебные модули</Link>}
            {account.canAccessStudents && <Link href="/account/students" className="underline underline-offset-4">Ученики</Link>}
            {!account.canAccessStudents && account.canAccessStudentModules &&
              <Link href="/account/students" className="underline underline-offset-4">Модули учеников</Link>}
            {account.canAccessGroups && <Link href="/account/groups" className="underline underline-offset-4">Группы</Link>}
            {account.canReviewRegistrations && <Link href="/account/registrations" className="underline underline-offset-4">Заявки на регистрацию</Link>}
            {account.canAccessUserRegistry && <Link href="/account/users" className="underline underline-offset-4">Управление пользователями</Link>}
            {account.canAccessAudit && <Link href="/account/audit" className="underline underline-offset-4">Журнал аудита</Link>}
          </nav>
        </div>
      )}
      {account && account.kind !== 'expired' && (
        <Button variant="ghost" onClick={signOut} disabled={loggingOut}>
          {loggingOut ? 'Выходим…' : 'Выйти'}
        </Button>
      )}
      {logoutError && <p role="alert">{logoutError}</p>}
    </div>
  );
}

async function loadAccount(): Promise<AccountResult> {
  try {
    return await withSessionLock(accountAction);
  } catch {
    return { kind: 'error', message: 'Не удалось загрузить данные аккаунта. Попробуйте позже.' };
  }
}

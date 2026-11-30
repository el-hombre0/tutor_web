'use client';

import { useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { usersAction, type RegistryUser, type UserResult } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { withSessionLock } from '@/lib/session-lock';

type Command = Parameters<typeof usersAction>[0];

/** Loads the registry and submits user management actions. */
export function UserRegistry() {
  const [directory, setDirectory] = useState<UserResult>();
  const [selected, setSelected] = useState<RegistryUser>();
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    void run({ type: 'list' }).then((result) => { if (active) setDirectory(result); });
    return () => { active = false; };
  }, []);

  async function submit(command: Command) {
    setMessage('');
    const result = await run(command);
    if (result.kind === 'updated' && 'id' in command) {
      const updated = await run({ type: 'get', id: command.id });
      if (updated.kind === 'user') {
        showUser(updated.user);
        setMessage('Изменения сохранены.');
      } else {
        handleFailure(updated);
      }
    } else if (result.kind === 'user') {
      showUser(result.user);
      if (command.type === 'create') {
        setCreating(false);
        setMessage('Аккаунт репетитора создан.');
      }
    } else {
      handleFailure(result);
    }
  }

  function showUser(user: RegistryUser) {
    setSelected(user);
    setDirectory((current) => current?.kind === 'list' ? {
      kind: 'list',
      users: [...current.users.filter((item) => item.id !== user.id), user]
        .sort((left, right) => left.fullName.localeCompare(right.fullName, 'ru')),
    } : current);
  }

  function handleFailure(result: UserResult) {
    if (result.kind === 'expired') {
      setSelected(undefined);
      setDirectory(result);
    } else if (result.kind === 'forbidden') {
      setSelected(undefined);
      setMessage('У вас больше нет доступа к этой операции.');
      startTransition(async () => setDirectory(await run({ type: 'list' })));
    } else if (result.kind === 'error') {
      setMessage(result.message);
    }
  }

  if (!directory) return <p role="status">Загружаем список…</p>;
  if (directory.kind === 'expired') return <Button asChild><Link href="/login">Войти в аккаунт</Link></Button>;
  if (directory.kind === 'forbidden') return <p role="alert">У вас нет доступа к реестру пользователей.</p>;
  if (directory.kind !== 'list') {
    return (
      <div className="space-y-4">
        <p role="alert">{directory.kind === 'error' ? directory.message : 'Не удалось загрузить список.'}</p>
        <Button disabled={busy} onClick={() => startTransition(async () => setDirectory(await run({ type: 'list' })))}>
          Повторить
        </Button>
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Реестр учётных записей</h2>
        <Button disabled={busy} onClick={() => { setCreating(!creating); setMessage(''); }}>
          {creating ? 'Закрыть форму' : 'Добавить репетитора'}
        </Button>
      </div>
      {creating && (
        <form className="grid gap-4 rounded-xl border border-[#d8ded5] bg-white p-5 sm:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            startTransition(() => submit({
              type: 'create', fullName: String(values.get('fullName')),
              email: String(values.get('email')), password: String(values.get('password')),
            }));
          }}>
          <label className="space-y-1 text-sm">ФИО<Input name="fullName" autoComplete="off" required maxLength={255} /></label>
          <label className="space-y-1 text-sm">Почта<Input name="email" type="email" autoComplete="off" required maxLength={320} /></label>
          <label className="space-y-1 text-sm">Пароль<Input name="password" type="password" autoComplete="new-password" required minLength={8} maxLength={128} /></label>
          <p className="text-sm text-[#50655b] sm:col-span-3">От 8 символов, включая строчную и заглавную латинские буквы и цифру.</p>
          <Button className="justify-self-start" type="submit" disabled={busy}>Создать аккаунт</Button>
        </form>
      )}
      {message && <p role="status">{message}</p>}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" aria-busy={busy}>
        {directory.users.length ? (
          <ul className={`divide-y divide-[#d8ded5] overflow-hidden rounded-xl border border-[#d8ded5] bg-white ${selected ? 'hidden lg:block' : ''}`}>
            {directory.users.map((user) => (
              <li key={user.id}>
                <button type="button" disabled={busy} aria-pressed={selected?.id === user.id}
                  className="flex w-full flex-wrap items-start justify-between gap-2 px-4 py-3 text-left hover:bg-[#f3f5ee] aria-pressed:bg-[#eef2e7] focus-visible:outline-2 focus-visible:-outline-offset-2"
                  onClick={() => startTransition(() => submit({ type: 'get', id: user.id }))}>
                  <span className="min-w-0 break-all">
                    <span className="block font-semibold">{user.fullName}</span>
                    <span className="text-sm text-[#50655b]">{user.email}</span>
                  </span>
                  <span className="text-sm">{statusLabel(user.status)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : <p>В реестре пока нет пользователей.</p>}
        {selected && (
          <section className="space-y-4 rounded-xl border border-[#d8ded5] bg-white p-5" aria-labelledby="user-name">
            <Button type="button" variant="ghost" className="lg:hidden" disabled={busy}
              onClick={() => { setSelected(undefined); setMessage(''); }}>
              К списку
            </Button>
            <h2 id="user-name" className="break-words text-xl font-semibold">{selected.fullName}</h2>
            <dl className="space-y-3 text-sm">
              <div><dt className="font-semibold">Почта</dt><dd className="break-all">{selected.email}</dd></div>
              <div><dt className="font-semibold">Статус</dt><dd>{statusLabel(selected.status)}</dd></div>
              <div><dt className="font-semibold">ID</dt><dd className="break-all font-mono">{selected.id}</dd></div>
              {selected.roles && (
                <div><dt className="font-semibold">Роли</dt><dd>{selected.roles.map(roleLabel).join(', ') || 'Без ролей'}</dd></div>
              )}
            </dl>
            {selected.canManage && (
              <div className="space-y-4 border-t border-[#d8ded5] pt-4">
                {(['admin', 'tech_admin'] as const).map((role) => (
                  <label key={role} className="flex items-center gap-3 text-sm">
                    <input type="checkbox" checked={selected.roles?.includes(role) ?? false} disabled={busy}
                      onChange={(event) => {
                        const type = event.currentTarget.checked ? 'assign' : 'remove';
                        startTransition(() => submit({ type, role, id: selected.id }));
                      }} />
                    {roleLabel(role)}
                  </label>
                ))}
                <Button type="button" variant={selected.status === 'blocked' ? 'default' : 'ghost'}
                  className={selected.status === 'blocked' ? undefined : 'text-red-800 hover:bg-red-50 hover:text-red-900'} disabled={busy}
                  onClick={() => startTransition(() => submit({
                    type: selected.status === 'blocked' ? 'unblock' : 'block', id: selected.id,
                  }))}>
                  {selected.status === 'blocked' ? 'Разблокировать' : 'Заблокировать'}
                </Button>
              </div>
            )}
          </section>
        )}
      </div>
    </>
  );
}

async function run(command: Command): Promise<UserResult> {
  try {
    return await withSessionLock(() => usersAction(command));
  } catch {
    return { kind: 'error', message: 'Не удалось выполнить запрос. Попробуйте позже.' };
  }
}

function statusLabel(status: RegistryUser['status']) {
  return { active: 'Активен', inactive: 'Не активирован', blocked: 'Заблокирован' }[status];
}

function roleLabel(role: string) {
  switch (role) {
    case 'admin': return 'Администратор';
    case 'tech_admin': return 'Технический администратор';
    case 'tutor': return 'Репетитор';
    case 'student': return 'Ученик';
    case 'parent': return 'Родитель';
    default: return role;
  }
}

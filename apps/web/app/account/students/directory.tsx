'use client';

import { useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { studentsAction, type StudentResult } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { withSessionLock } from '@/lib/session-lock';

type Command = Parameters<typeof studentsAction>[0];

async function load(command: Command): Promise<StudentResult> {
  try {
    return await withSessionLock(() => studentsAction(command));
  } catch {
    return { kind: 'error', message: 'Не удалось загрузить данные об учениках. Попробуйте позже.' };
  }
}

function statusLabel(status: 'active' | 'archived') {
  return status === 'active' ? 'Активна' : 'В архиве';
}

function RelationshipList({ title, items }: { title: string; items: { id: string; label: string }[] }) {
  return (
    <div>
      <dt className="text-sm font-semibold">{title}</dt>
      <dd className="mt-1 text-sm">
        {items.length > 0
          ? <ul className="space-y-1">{items.map(({ id, label }) => <li key={id}>{label}</li>)}</ul>
          : '—'}
      </dd>
    </div>
  );
}

/** Searches the visible directory and loads the requested card. */
export function StudentDirectory() {
  const [directory, setDirectory] = useState<StudentResult>();
  const [card, setCard] = useState<StudentResult>();
  const [searchError, setSearchError] = useState('');
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    void load({ type: 'list' }).then((result) => { if (active) setDirectory(result); });
    return () => { active = false; };
  }, []);

  if (directory?.kind === 'expired' || card?.kind === 'expired') {
    return <Button asChild><Link href="/login">Войти в аккаунт</Link></Button>;
  }
  if (!directory) return <p role="status">Загружаем список…</p>;
  if (directory.kind === 'forbidden') return <p role="alert">У вас нет доступа к списку учеников.</p>;
  if (directory.kind !== 'list') {
    return (
      <div className="space-y-4">
        <p role="alert">{directory.kind === 'error' ? directory.message : 'Не удалось загрузить список.'}</p>
        <Button disabled={busy} onClick={() => startTransition(async () => setDirectory(await load({ type: 'list' })))}>
          Повторить
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <form className="grid items-end gap-3 sm:grid-cols-[2fr_1fr_1fr_auto]" onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        setCard(undefined);
        setSearchError('');
        startTransition(async () => {
          const result = await load({
            type: 'list', q: String(values.get('q')), groupId: String(values.get('groupId')), status: String(values.get('status')),
          });
          if (result.kind === 'error') setSearchError(result.message);
          else setDirectory(result);
        });
      }}>
        <label className="space-y-1 text-sm">
          Имя ученика
          <Input name="q" type="search" maxLength={255} />
        </label>
        <label className="min-w-0 space-y-1 text-sm">
          Группа
          <select name="groupId" className="block h-9 w-full rounded-md border border-input bg-white px-2">
            <option value="">Все группы</option>
            {directory.groups.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          Учебный статус
          <select name="status" defaultValue="active" className="block h-9 w-full rounded-md border border-input bg-white px-2">
            <option value="active">Активна</option>
            <option value="archived">В архиве</option>
            <option value="all">Все статусы</option>
          </select>
        </label>
        <Button type="submit" disabled={busy}>Найти</Button>
      </form>

      {searchError && <p role="alert">{searchError}</p>}
      <div className="grid items-start gap-6 md:grid-cols-2" aria-busy={busy}>
        {directory.students.length === 0 ? <p role="status">Ученики не найдены.</p> : (
          <ul aria-label="Ученики" className="divide-y rounded-xl border border-[#d8ded5] bg-white">
            {directory.students.map(({ id, fullName, status }) => (
              <li key={id}>
                <button
                  type="button"
                  className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg px-4 py-3 text-left hover:bg-muted aria-pressed:bg-muted"
                  aria-pressed={card?.kind === 'card' && card.student.id === id}
                  disabled={busy}
                  onClick={() => {
                    setCard(undefined);
                    startTransition(async () => setCard(await load({ type: 'get', id })));
                  }}>
                  <span className="font-medium">{fullName}</span>
                  <span className="text-sm text-[#50655b]">{statusLabel(status)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {card?.kind === 'forbidden' && <p role="alert">У вас нет доступа к этой карточке.</p>}
        {card?.kind === 'error' && <p role="alert">{card.message}</p>}
        {card?.kind === 'card' && (
          <section aria-labelledby="student-name" className="space-y-4 rounded-xl border border-[#d8ded5] bg-white p-5">
            <h2 id="student-name" className="font-serif text-2xl">{card.student.fullName}</h2>
            <dl className="space-y-4">
              <div>
                <dt className="text-sm font-semibold">Учебный статус</dt>
                <dd className="mt-1 text-sm">{statusLabel(card.student.status)}</dd>
              </div>
              <RelationshipList title="Родители" items={card.student.parents.map(({ id, fullName }) => ({ id, label: fullName }))} />
              <RelationshipList title="Репетиторы по прямой связи" items={card.student.tutors.map(({ id, fullName }) => ({ id, label: fullName }))} />
              <RelationshipList title="Группы" items={card.student.groups.map(({ id, name }) => ({ id, label: name }))} />
            </dl>
          </section>
        )}
      </div>
    </div>
  );
}

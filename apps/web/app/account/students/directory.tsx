'use client';

import { useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { studentsAction, type StudentResult } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { withSessionLock } from '@/lib/session-lock';
import { StudentRelationships } from './relationships';
import { StudentEducation } from './education';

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

/** Searches the visible directory and loads the requested card. */
export function StudentDirectory() {
  const [directory, setDirectory] = useState<StudentResult>();
  const [card, setCard] = useState<StudentResult>();
  const [searchError, setSearchError] = useState('');
  const [notice, setNotice] = useState('');
  const [filters, setFilters] = useState<Extract<Command, { type: 'list' }>>({ type: 'list' });
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    void load({ type: 'list' }).then((result) => { if (active) setDirectory(result); });
    return () => { active = false; };
  }, []);

  async function refreshEducation(id: string, message?: string) {
    if (message) setNotice(message);
    const updatedCard = await load({ type: 'get', id });
    setCard((current) => current?.kind === 'card' && current.student.id === id
      ? updatedCard.kind === 'forbidden' ? undefined : updatedCard
      : current);
    const updatedDirectory = await load(filters);
    if (updatedDirectory.kind === 'error') setSearchError(updatedDirectory.message);
    else {
      setSearchError('');
      setDirectory(updatedDirectory);
    }
  }

  if (directory?.kind === 'expired' || card?.kind === 'expired') {
    return <Button asChild><Link href="/login">Войти в аккаунт</Link></Button>;
  }
  if (!directory) return <p role="status">Загружаем список…</p>;
  if (directory.kind === 'forbidden') return <p role="alert">У вас нет доступа к списку учеников.</p>;
  if (directory.kind === 'module-lookup') return <StudentModuleLookup />;
  if (directory.kind !== 'list') {
    return (
      <div className="space-y-4">
        <p role="alert">{directory.kind === 'error' ? directory.message : 'Не удалось загрузить список.'}</p>
        <Button disabled={busy} onClick={() => startTransition(async () => setDirectory(await load(filters)))}>
          Повторить
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {directory.canLookupModules && (
        <details className="space-y-4">
          <summary className="cursor-pointer text-sm font-medium">Найти модули по ID ученика</summary>
          <StudentModuleLookup />
        </details>
      )}
      <form className="grid items-end gap-3 sm:grid-cols-[2fr_1fr_1fr_auto]" onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        setCard(undefined);
        setSearchError('');
        setNotice('');
        const nextFilters = {
          type: 'list' as const, q: String(values.get('q')), groupId: String(values.get('groupId')), status: String(values.get('status')),
        };
        startTransition(async () => {
          const result = await load(nextFilters);
          if (result.kind === 'error') setSearchError(result.message);
          else {
            setFilters(nextFilters);
            setDirectory(result);
          }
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
      {notice && <p role="status">{notice}</p>}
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
                    setNotice('');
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
          <section key={card.student.id} aria-labelledby="student-name" className="min-w-0 space-y-4 rounded-xl border border-[#d8ded5] bg-white p-5">
            <h2 id="student-name" className="font-serif text-2xl">{card.student.fullName}</h2>
            <dl className="space-y-4">
              <div>
                <dt className="text-sm font-semibold">Учебный статус</dt>
                <dd className="mt-1 text-sm">{statusLabel(card.student.status)}</dd>
              </div>
            </dl>
            <StudentModules studentId={card.student.id} />
            <StudentRelationships student={card.student} onRefresh={async (id) => {
              const next = await load({ type: 'get', id });
              setCard((current) => current?.kind === 'card' && current.student.id === id ? next : current);
            }} onExpired={() => setCard({ kind: 'expired' })} />
            <StudentEducation student={card.student} busy={busy} startTransition={startTransition}
              onChanged={refreshEducation} onExpired={() => setCard({ kind: 'expired' })} />
          </section>
        )}
      </div>
    </div>
  );
}

function StudentModuleLookup() {
  const [studentId, setStudentId] = useState('');
  return (
    <div className="max-w-xl space-y-5">
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
        event.preventDefault();
        setStudentId(String(new FormData(event.currentTarget).get('studentId')).trim());
      }}>
        <label className="min-w-0 flex-1 space-y-1 text-sm">
          ID ученика
          <Input name="studentId" maxLength={36} required />
        </label>
        <Button type="submit">Показать модули</Button>
      </form>
      {studentId && <StudentModules key={studentId} studentId={studentId} />}
    </div>
  );
}

function StudentModules({ studentId }: { studentId: string }) {
  const [result, setResult] = useState<StudentResult>();
  useEffect(() => {
    let active = true;
    void load({ type: 'modules', id: studentId }).then((response) => { if (active) setResult(response); });
    return () => { active = false; };
  }, [studentId]);

  return (
    <section className="space-y-2 border-t border-[#d8ded5] pt-4">
      <h3 className="text-sm font-semibold">Предметные модули</h3>
      {!result && <p className="text-sm" role="status">Загружаем модули…</p>}
      {result?.kind === 'expired' && <Button asChild><Link href="/login">Войти в аккаунт</Link></Button>}
      {result?.kind === 'forbidden' && <p className="text-sm" role="alert">У вас нет доступа к модулям этого ученика.</p>}
      {result?.kind === 'error' && <p className="text-sm" role="alert">{result.message}</p>}
      {result?.kind === 'modules' && (result.modules.length ? (
        <ul className="divide-y rounded-lg border border-[#d8ded5] bg-white">
          {result.modules.map(({ id, subject, period, teacher }) => (
            <li key={id} className="space-y-1 px-3 py-2 text-sm">
              <p className="font-medium">{subject}</p>
              <p className="text-[#50655b]">{period} · {teacher.fullName}</p>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm">У ученика пока нет модулей.</p>)}
    </section>
  );
}

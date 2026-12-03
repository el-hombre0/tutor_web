'use client';

import { useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { registrationRequestsAction, type RegistrationResult } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { withSessionLock } from '@/lib/session-lock';

type Command = Parameters<typeof registrationRequestsAction>[0];

async function request(command: Command): Promise<RegistrationResult> {
  try {
    return await withSessionLock(() => registrationRequestsAction(command));
  } catch {
    return { kind: 'error', message: 'Не удалось связаться с сервером. Попробуйте позже.' };
  }
}

/** Loads the registration queue and submits decisions for pending requests. */
export function RegistrationQueue() {
  const [result, setResult] = useState<RegistrationResult>();
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string }>();
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    void request({ type: 'list' }).then((value) => { if (active) setResult(value); });
    return () => { active = false; };
  }, []);

  function decide(command: Exclude<Command, { type: 'list' }>) {
    setFeedback(undefined);
    startTransition(async () => {
      const decision = await request(command);
      if (decision.kind === 'expired' || decision.kind === 'forbidden') return setResult(decision);
      if (decision.kind === 'updated' || decision.kind === 'conflict') {
        setFeedback(decision.kind === 'updated'
          ? { ok: true, message: command.type === 'approve' ? 'Заявка одобрена. Прямая связь создана.' : 'Заявка отклонена.' }
          : { ok: false, message: 'По этой заявке уже принято решение.' });
        setResult(await request({ type: 'list' }));
      } else setFeedback({ ok: false, message: decision.kind === 'error' ? decision.message : 'Не удалось сохранить решение.' });
    });
  }

  if (!result) return <p role="status">Загружаем заявки…</p>;
  if (result.kind === 'expired') return <Button asChild><Link href="/login">Войти в аккаунт</Link></Button>;
  if (result.kind === 'forbidden') return <p role="alert">У вас нет доступа к заявкам.</p>;
  if (result.kind !== 'registrations') {
    return (
      <div className="space-y-3">
        <p role="alert">{result.kind === 'error' ? result.message : 'Не удалось загрузить заявки.'}</p>
        <Button type="button" disabled={busy} onClick={() => startTransition(async () => setResult(await request({ type: 'list' })))}>Повторить загрузку</Button>
      </div>
    );
  }

  const statuses = { pending: 'На рассмотрении', approved: 'Одобрена', rejected: 'Отклонена' };
  return (
    <div className="space-y-4" aria-busy={busy}>
      {feedback && <p role={feedback.ok ? 'status' : 'alert'} className="text-sm">{feedback.message}</p>}
      {result.registrations.length === 0 ? <p role="status">Заявок пока нет.</p> : (
        <ul className="divide-y divide-[#d8ded5] overflow-hidden rounded-xl border border-[#d8ded5] bg-white">
          {result.registrations.map(({ id, fullName, role, status, createdAt }) => (
            <li key={id} className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-1">
                <h2 className="wrap-anywhere font-serif text-xl">{fullName}</h2>
                <p className="text-sm text-[#50655b]">{role === 'parent' ? 'Родитель' : 'Ученик'} · <time dateTime={createdAt}>{new Date(createdAt).toLocaleDateString('ru-RU')}</time></p>
              </div>
              {status === 'pending' ? (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" disabled={busy} aria-label={`Одобрить заявку: ${fullName}`} onClick={() => decide({ type: 'approve', id })}>Одобрить</Button>
                  <Button type="button" variant="ghost" disabled={busy} aria-label={`Отклонить заявку: ${fullName}`} onClick={() => decide({ type: 'reject', id })}>Отклонить</Button>
                </div>
              ) : <p className="text-sm font-medium text-[#50655b]">{statuses[status]}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

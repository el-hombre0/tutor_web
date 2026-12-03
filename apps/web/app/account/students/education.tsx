'use client';

import { useEffect, useRef, useState, type TransitionStartFunction } from 'react';
import { educationAction, usersAction, type EducationCommand, type EducationPreview, type RegistryUser, type StudentCard } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { withSessionLock } from '@/lib/session-lock';

/** Previews the effects of education operations before the user confirms them. */
export function StudentEducation({ student, busy, startTransition, onChanged, onExpired }: {
  student: StudentCard;
  busy: boolean;
  startTransition: TransitionStartFunction;
  onChanged: (id: string, message?: string) => Promise<void>;
  onExpired: () => void;
}) {
  const [recipients, setRecipients] = useState<RegistryUser[]>();
  const [sourceId, setSourceId] = useState('');
  const [pending, setPending] = useState<{ command: EducationCommand; plan: EducationPreview }>();
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (pending) heading.current?.focus();
  }, [pending]);

  function prepare(command: EducationCommand) {
    setError('');
    startTransition(async () => {
      try {
        const result = await withSessionLock(() => educationAction(student.id, command));
        if (result.kind === 'expired') return onExpired();
        if (result.kind === 'preview') setPending({ command, plan: result.plan });
        else setError(educationError(result));
      } catch {
        setError('Не удалось получить условия операции. Попробуйте позже.');
      }
    });
  }

  function openTransfer() {
    setError('');
    startTransition(async () => {
      try {
        const result = await withSessionLock(() => usersAction({ type: 'list' }));
        if (result.kind === 'expired') return onExpired();
        if (result.kind === 'list') {
          setRecipients(result.users.filter(({ id, status, roles }) =>
            id !== student.id && status === 'active' && roles?.includes('tutor')));
          setSourceId(student.tutors.length === 1 ? student.tutors[0].id : '');
        } else setError(educationError(result));
      } catch {
        setError('Не удалось загрузить список репетиторов.');
      }
    });
  }

  function confirm() {
    if (!pending) return;
    setError('');
    const { command, plan } = pending;
    startTransition(async () => {
      try {
        const result = await withSessionLock(() => educationAction(student.id, command, plan.revision));
        if (result.kind === 'expired') return onExpired();
        if (result.kind === 'updated') {
          setPending(undefined);
          setRecipients(undefined);
          await onChanged(student.id, completedMessage(command.operation));
        } else {
          setError(educationError(result));
          if (result.kind === 'conflict' || result.kind === 'forbidden') {
            setPending(undefined);
            setRecipients(undefined);
            await onChanged(student.id);
          }
        }
      } catch {
        setError('Не удалось подтвердить операцию. Попробуйте позже.');
      }
    });
  }

  const canArchive = student.status === 'active' && student.canManageRelationships;
  if (!canArchive && !student.canFinishEducation && !error) return null;

  const selectStyle = 'block min-h-11 w-full min-w-0 rounded-md border border-[#d8ded5] bg-white px-3 text-sm';
  return (
    <section className="space-y-4 border-t border-[#e1e7de] pt-4" aria-labelledby="student-education">
      <h3 id="student-education" className="font-semibold">Управление обучением</h3>
      {pending ? (
        <div className="space-y-3 rounded-lg bg-muted p-4 text-sm">
          <h4 ref={heading} tabIndex={-1} className="text-base font-semibold">{operationLabel(pending.command.operation)}</h4>
          <PlanDetails plan={pending.plan} operation={pending.command.operation} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy} onClick={confirm}>Подтвердить</Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setPending(undefined)}>Отменить</Button>
          </div>
        </div>
      ) : recipients && canArchive ? (
        <form className="space-y-3" onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          prepare({ operation: 'transfer', sourceTutorId: String(fields.get('source')), targetTutorId: String(fields.get('target')) });
        }}>
          <label className="block space-y-1 text-sm font-medium">
            Исходный репетитор
            <select name="source" className={selectStyle} value={sourceId} required disabled={busy}
              onChange={(event) => setSourceId(event.target.value)}>
              <option value="" disabled>Выберите репетитора</option>
              {student.tutors.map(({ id, fullName }) => <option key={id} value={id}>{fullName}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-sm font-medium">
            Принимающий репетитор
            <select key={sourceId} name="target" className={selectStyle} defaultValue="" required disabled={busy || !sourceId}>
              <option value="" disabled>Выберите репетитора</option>
              {recipients.filter(({ id }) => id !== sourceId).map(({ id, fullName, email }) =>
                <option key={id} value={id}>{fullName} · {email}</option>)}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !sourceId || !recipients.some(({ id }) => id !== sourceId)}>
              Проверить условия передачи
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setRecipients(undefined)}>Отменить</Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          {student.canFinishEducation && (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => prepare({ operation: 'finish' })}>
              {operationLabel('finish')}
            </Button>
          )}
          {canArchive && (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => prepare({ operation: 'archive' })}>
              {operationLabel('archive')}
            </Button>
          )}
          {canArchive && student.tutors.length > 0 && (
            <Button type="button" variant="ghost" disabled={busy} onClick={openTransfer}>{operationLabel('transfer')}</Button>
          )}
        </div>
      )}
      {busy && pending === undefined && <p role="status" className="text-sm">Загружаем данные…</p>}
      {error && <p role="alert" className="text-sm">{error}</p>}
    </section>
  );
}

function PlanDetails({ plan, operation }: { plan: EducationPreview; operation: EducationCommand['operation'] }) {
  return (
    <>
      {plan.sourceTutor && <p>Прямая связь с репетитором «{plan.sourceTutor.fullName}» будет снята.</p>}
      {plan.targetTutor && <p>Прямая связь с репетитором «{plan.targetTutor.fullName}» {plan.alreadyLinked ? 'уже есть и сохранится.' : 'будет добавлена.'}</p>}
      {operation === 'archive' && <p>Ученик исчезнет из активных составов групп. Членство, прямые связи и доступ к аккаунту сохранятся.</p>}
      <p className="font-medium">{operation === 'archive' ? 'Текущий состав групп' : 'Членство в группах'}</p>
      {plan.groups.length ? (
        <ul className="space-y-2">
          {plan.groups.map(({ id, name, effect, tutors, students }) => (
            <li key={id} className="space-y-1 border-t border-[#d8ded5] pt-2 wrap-anywhere">
              <p><strong>{name}</strong> · {effect === 'leave' ? 'ученик выйдет' : effect === 'keep' ? 'ученик останется' : 'ученик будет скрыт из активного состава'}</p>
              {tutors.length > 0 && <p>Преподаватели — {tutors.map(({ fullName }) => fullName).join(', ')}</p>}
              {operation === 'archive' && students.length > 0 && <p>Ученики — {students.map(({ fullName }) => fullName).join(', ')}</p>}
            </li>
          ))}
        </ul>
      ) : <p>Групп нет.</p>}
    </>
  );
}

function operationLabel(operation: EducationCommand['operation']) {
  if (operation === 'finish') return 'Завершить обучение у себя';
  if (operation === 'archive') return 'Архивировать карточку';
  return 'Передать ученика';
}

function completedMessage(operation: EducationCommand['operation']) {
  if (operation === 'finish') return 'Обучение у вас завершено.';
  if (operation === 'archive') return 'Учебная карточка в архиве.';
  return 'Ученик передан.';
}

function educationError(result: { kind: string; message?: string }) {
  if (result.kind === 'conflict') return 'Данные изменились. Откройте предварительный просмотр снова.';
  if (result.kind === 'forbidden') return 'Операция недоступна с текущими правами или связями.';
  return result.message ?? 'Не удалось выполнить операцию. Попробуйте позже.';
}

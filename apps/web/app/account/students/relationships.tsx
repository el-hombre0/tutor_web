'use client';

import { useState, useTransition, type ReactNode } from 'react';
import { relationshipsAction, usersAction, type RegistryUser, type StudentCard } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { withSessionLock } from '@/lib/session-lock';

type Command = Parameters<typeof relationshipsAction>[0];

/** Displays the bases of access and the available relationship actions. */
export function StudentRelationships({ student, onRefresh, onExpired }: {
  student: StudentCard;
  onRefresh: (id: string) => Promise<void>;
  onExpired: () => void;
}) {
  const [accounts, setAccounts] = useState<RegistryUser[]>();
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string }>();
  const [busy, startTransition] = useTransition();
  const selectStyle = 'min-h-11 w-full min-w-0 rounded-md border border-[#d8ded5] bg-white px-3 text-sm';

  function change(command: Command, message: string) {
    setFeedback(undefined);
    startTransition(async () => {
      try {
        const result = await withSessionLock(() => relationshipsAction(command));
        if (result.kind === 'expired') return onExpired();
        if (result.kind === 'updated') {
          setFeedback({ ok: true, message });
          if (command.type === 'add-link') setAccounts(undefined);
        } else {
          setFeedback({ ok: false, message: result.kind === 'error' ? result.message : 'Операция недоступна. Проверьте текущие связи.' });
        }
        await onRefresh(student.id);
      } catch {
        setFeedback({ ok: false, message: 'Не удалось сохранить изменения. Попробуйте позже.' });
      }
    });
  }

  function contacts(owners: 'parents' | 'tutors', items: StudentCard['parents']) {
    return items.map(({ id, fullName }) => (
      <li key={id} className="flex flex-wrap items-center justify-between gap-x-3">
        <span className="wrap-anywhere">{fullName}</span>
        {student.canManageRelationships && (
          <Button type="button" variant="ghost" className="h-11 px-2" disabled={busy}
            aria-label={`Снять связь с пользователем ${fullName}`}
            onClick={() => {
              if (window.confirm(`Снять прямую связь с пользователем «${fullName}»?`)) {
                change({ type: 'remove-link', owners, ownerId: id, studentId: student.id }, 'Прямая связь снята.');
              }
            }}>Снять связь</Button>
        )}
      </li>
    ));
  }

  function openLinkForm() {
    setFeedback(undefined);
    startTransition(async () => {
      try {
        const result = await withSessionLock(() => usersAction({ type: 'list' }));
        if (result.kind === 'expired') return onExpired();
        if (result.kind === 'list') setAccounts(result.users);
        else setFeedback({ ok: false, message: 'Не удалось загрузить список пользователей.' });
      } catch {
        setFeedback({ ok: false, message: 'Не удалось загрузить список пользователей.' });
      }
    });
  }

  return (
    <div className="space-y-5 border-t border-[#e1e7de] pt-4" aria-busy={busy}>
      <dl className="space-y-4">
        <RelationshipList title="Родители по прямой связи">{contacts('parents', student.parents)}</RelationshipList>
        <RelationshipList title="Репетиторы по прямой связи">{contacts('tutors', student.tutors)}</RelationshipList>
        <RelationshipList title="Репетиторы через группы">
          {student.groupTutors.map(({ id, fullName, groups }) => (
            <li key={id} className="wrap-anywhere">{fullName}<span className="ml-2 text-[#50655b]">({groups.map(({ name }) => name).join(', ')})</span></li>
          ))}
        </RelationshipList>
        <RelationshipList title="Группы ученика">{student.groups.map(({ id, name }) => <li key={id}>{name}</li>)}</RelationshipList>
      </dl>
      {student.canManageRelationships && (accounts ? (
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          const value = new FormData(event.currentTarget).get('contact');
          if (typeof value !== 'string') return;
          const [owners, ownerId] = value.split(':');
          if (owners === 'parents' || owners === 'tutors') change({ type: 'add-link', owners, ownerId, studentId: student.id }, 'Прямая связь добавлена.');
        }}>
          <label htmlFor="relationship-contact" className="block text-sm font-semibold">Родитель или репетитор</label>
          <select id="relationship-contact" name="contact" className={selectStyle} defaultValue="" required disabled={busy}>
            <option value="" disabled>Выберите пользователя</option>
            {(['parents', 'tutors'] as const).map((owners) => (
              <optgroup key={owners} label={owners === 'parents' ? 'Родители' : 'Репетиторы'}>
                {accounts.filter(({ id, status, roles }) => id !== student.id && status === 'active'
                  && roles?.includes(owners === 'parents' ? 'parent' : 'tutor') && !student[owners].some((item) => item.id === id))
                  .map(({ id, fullName, email }) => <option key={id} value={`${owners}:${id}`}>{fullName} · {email}</option>)}
              </optgroup>
            ))}
          </select>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>Связать</Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setAccounts(undefined)}>Отменить</Button>
          </div>
        </form>
      ) : <Button type="button" variant="ghost" disabled={busy} onClick={openLinkForm}>Добавить прямую связь</Button>)}
      {student.addableGroups.length > 0 && (
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          const groupId = new FormData(event.currentTarget).get('group');
          if (typeof groupId === 'string') change({ type: 'add-to-group', groupId, studentId: student.id }, 'Ученик добавлен в группу.');
        }}>
          <label htmlFor="student-addable-group" className="block text-sm font-semibold">Группа для добавления</label>
          <select id="student-addable-group" name="group" className={selectStyle} defaultValue="" required disabled={busy}>
            <option value="" disabled>Выберите группу</option>
            {student.addableGroups.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
          <Button type="submit" disabled={busy}>Добавить в группу</Button>
        </form>
      )}
      {feedback && <p role={feedback.ok ? 'status' : 'alert'} className="text-sm">{feedback.message}</p>}
    </div>
  );
}

function RelationshipList({ title, children }: { title: string; children: ReactNode[] }) {
  return (
    <div>
      <dt className="text-sm font-semibold">{title}</dt>
      <dd className="mt-1 text-sm">{children.length ? <ul className="space-y-1">{children}</ul> : '—'}</dd>
    </div>
  );
}

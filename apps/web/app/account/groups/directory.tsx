'use client';

import { useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { groupsAction, type GroupCard, type GroupDirectory as Directory, type GroupResult } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { withSessionLock } from '@/lib/session-lock';

type Command = Parameters<typeof groupsAction>[0];

/** Lists accessible groups and updates the selected group after each saved change. */
export function GroupDirectory() {
  const [directory, setDirectory] = useState<GroupResult>();
  const [card, setCard] = useState<GroupResult>();
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string }>();
  const [creating, setCreating] = useState(false);
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    void send({ type: 'list' }).then((result) => { if (active) setDirectory(result); });
    return () => { active = false; };
  }, []);

  function choose(id: string) {
    setFeedback(undefined);
    setCard(undefined);
    startTransition(async () => setCard(await send({ type: 'get', id })));
  }

  function change(command: Exclude<Command, { type: 'list' }>, message: string) {
    setFeedback(undefined);
    startTransition(async () => {
      const result = await send(command);
      if (result.kind === 'expired') return setDirectory(result);
      if (result.kind !== 'updated' && result.kind !== 'created') {
        setFeedback({ ok: false, message: errorMessage(result) });
        return;
      }
      if (result.kind === 'created') setCreating(false);
      if (command.type === 'delete') setCard(undefined);
      else if (result.kind === 'created') setCard(await send({ type: 'get', id: result.id }));
      else if ('id' in command) setCard(await send({ type: 'get', id: command.id }));
      if (command.type === 'create' || command.type === 'rename' || command.type === 'delete') {
        setDirectory(await send({ type: 'list' }));
      }
      setFeedback({ ok: true, message });
    });
  }

  if (directory?.kind === 'expired' || card?.kind === 'expired') {
    return <Button asChild><Link href="/login">Войти в аккаунт</Link></Button>;
  }
  if (!directory) return <p role="status">Загружаем группы…</p>;
  if (directory.kind === 'forbidden') return <p role="alert">У вас нет доступа к списку групп.</p>;
  if (directory.kind !== 'list') {
    return (
      <div className="space-y-4">
        <p role="alert">{errorMessage(directory)}</p>
        <Button disabled={busy} onClick={() => startTransition(async () => setDirectory(await send({ type: 'list' })))}>
          Повторить
        </Button>
      </div>
    );
  }

  const { groups, canCreate, canAssignTutors, tutorCandidates } = directory.directory;
  return (
    <div className="space-y-4">
      {feedback && <p role={feedback.ok ? 'status' : 'alert'} className="text-sm">{feedback.message}</p>}
      <div className="grid items-start gap-6 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" aria-busy={busy}>
        <div className="min-w-0 space-y-4">
          {groups.length ? (
            <ul aria-label="Группы" className="divide-y rounded-xl border border-[#d8ded5] bg-white">
              {groups.map(({ id, name }) => (
                <li key={id}>
                  <button type="button" className="min-h-11 w-full rounded-lg px-4 py-3 text-left font-medium wrap-anywhere hover:bg-muted aria-pressed:bg-muted"
                    aria-pressed={card?.kind === 'card' && card.group.id === id} disabled={busy} onClick={() => choose(id)}>
                    {name}
                  </button>
                </li>
              ))}
            </ul>
          ) : <p>Пока нет доступных групп.</p>}
          {canCreate && (creating ? (
            <form className="space-y-3 rounded-xl border border-[#d8ded5] bg-white p-4" onSubmit={(event) => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              const tutorId = fields.get('tutor');
              change({
                type: 'create', name: String(fields.get('name')), tutorId: typeof tutorId === 'string' ? tutorId : undefined,
              }, 'Группа создана.');
            }}>
              <label className="block space-y-1 text-sm font-medium">
                Название группы
                <Input name="name" className="h-11" required maxLength={255} disabled={busy} />
              </label>
              {canAssignTutors && (tutorCandidates.length
                ? <MemberSelect name="tutor" label="Преподаватель" members={tutorCandidates} busy={busy} />
                : <p className="text-sm">Нет действующих преподавателей.</p>)}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={busy || (canAssignTutors && !tutorCandidates.length)}>Создать группу</Button>
                <Button type="button" variant="ghost" disabled={busy} onClick={() => setCreating(false)}>Отменить</Button>
              </div>
            </form>
          ) : <Button onClick={() => setCreating(true)} disabled={busy}>Создать группу</Button>)}
        </div>
        {card?.kind === 'card' && (
          <GroupDetails key={card.group.id} group={card.group} directory={directory.directory} busy={busy} change={change} />
        )}
        {card && card.kind !== 'card' && <p role="alert">{errorMessage(card)}</p>}
      </div>
    </div>
  );
}

function GroupDetails({ group, directory, busy, change }: {
  group: GroupCard;
  directory: Directory;
  busy: boolean;
  change: (command: Exclude<Command, { type: 'list' }>, message: string) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const additionalTutors = directory.tutorCandidates.filter(({ id }) => !group.tutors.some((tutor) => tutor.id === id));

  function members(title: string, label: string, kind: 'tutors' | 'students', candidates: GroupCard['tutors'], canEdit: boolean) {
    return (
      <section className="space-y-3 border-t border-[#e1e7de] pt-4">
        <h3 className="font-semibold">{title}</h3>
        {group[kind].length ? (
          <ul className="divide-y divide-[#e1e7de] text-sm">
            {group[kind].map(({ id, fullName }) => (
              <li key={id} className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 py-1">
                <span className="min-w-0 wrap-anywhere">{fullName}</span>
                {canEdit && (
                  <Button type="button" variant="ghost" className="h-11 px-2" disabled={busy} aria-label={`Убрать из группы: ${fullName}`}
                    onClick={() => {
                      if (window.confirm(`Убрать «${fullName}» из группы «${group.name}»?`)) {
                        change({ type: 'remove-member', id: group.id, members: kind, memberId: id }, 'Состав группы обновлён.');
                      }
                    }}>Убрать</Button>
                )}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm">{kind === 'students' ? 'В группе пока нет активных учеников.' : 'Преподаватели ещё не назначены.'}</p>}
        {canEdit && (candidates.length ? (
          <form className="space-y-2" onSubmit={(event) => {
            event.preventDefault();
            const memberId = String(new FormData(event.currentTarget).get('member'));
            change({ type: 'add-member', id: group.id, members: kind, memberId }, 'Состав группы обновлён.');
          }}>
            <MemberSelect key={candidates.map(({ id }) => id).join(',')} name="member" label={label} members={candidates} busy={busy} />
            <Button type="submit" disabled={busy}>{kind === 'students' ? 'Добавить ученика' : 'Назначить преподавателя'}</Button>
          </form>
        ) : <p className="text-sm text-[#50655b]">{kind === 'students' ? 'Нет учеников для добавления.' : 'Нет преподавателей для назначения.'}</p>)}
      </section>
    );
  }

  return (
    <section aria-labelledby="group-name" className="min-w-0 space-y-4 rounded-xl border border-[#d8ded5] bg-white p-5">
      <h2 id="group-name" className="font-serif text-2xl wrap-anywhere">{group.name}</h2>
      {group.canManage && (renaming ? (
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          change({ type: 'rename', id: group.id, name: String(new FormData(event.currentTarget).get('name')) }, 'Группа переименована.');
        }}>
          <label className="block space-y-1 text-sm font-medium">
            Новое название группы
            <Input key={group.name} name="name" className="h-11" defaultValue={group.name} maxLength={255} required disabled={busy} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>Сохранить название</Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setRenaming(false)}>Закрыть</Button>
          </div>
        </form>
      ) : <Button type="button" variant="ghost" disabled={busy} onClick={() => setRenaming(true)}>Переименовать группу</Button>)}
      {members('Преподаватели', 'Дополнительный преподаватель', 'tutors', additionalTutors, directory.canAssignTutors)}
      {group.canManage && members('Ученики', 'Ученик для добавления', 'students', group.studentCandidates, true)}
      {group.canManage && (
        <div className="border-t border-[#e1e7de] pt-4">
          <Button type="button" variant="ghost" className="text-[#8f292b]" disabled={busy} onClick={() => {
            if (window.confirm(`Удалить группу «${group.name}»? Карточки учеников и прямые связи сохранятся.`)) {
              change({ type: 'delete', id: group.id }, 'Группа удалена.');
            }
          }}>Удалить группу</Button>
        </div>
      )}
    </section>
  );
}

function MemberSelect({ name, label, members, busy }: {
  name: string;
  label: string;
  members: GroupCard['tutors'];
  busy: boolean;
}) {
  return (
    <label className="block space-y-1 text-sm font-medium">
      {label}
      <select name={name} defaultValue="" required disabled={busy}
        className="block min-h-11 w-full min-w-0 rounded-md border border-[#d8ded5] bg-white px-3 text-sm">
        <option value="" disabled>Выберите пользователя</option>
        {members.map(({ id, fullName }) => <option key={id} value={id}>{fullName}</option>)}
      </select>
    </label>
  );
}

async function send(command: Command): Promise<GroupResult> {
  try {
    return await withSessionLock(() => groupsAction(command));
  } catch {
    return { kind: 'error', message: 'Не удалось связаться с сервером. Попробуйте позже.' };
  }
}

function errorMessage(result: GroupResult) {
  if (result.kind === 'error') return result.message;
  if (result.kind === 'forbidden') return 'У вас нет доступа к этой группе или операции.';
  return 'Не удалось выполнить запрос. Попробуйте позже.';
}

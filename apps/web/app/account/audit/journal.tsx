'use client';

import { useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { auditAction, type AuditEntry, type AuditResult } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { withSessionLock } from '@/lib/session-lock';

/** Displays journal entries and loads older pages when requested. */
export function AuditJournal() {
  const [journal, setJournal] = useState<AuditResult>();
  const [olderPageError, setOlderPageError] = useState('');
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    void load().then((result) => { if (active) setJournal(result); });
    return () => { active = false; };
  }, []);

  async function loadMore(beforeId?: string) {
    setOlderPageError('');
    const result = await load(beforeId);
    if (beforeId && result.kind === 'error') {
      setOlderPageError(result.message);
    } else if (beforeId && result.kind === 'page') {
      setJournal((current) => current?.kind === 'page' ? {
        kind: 'page',
        page: { ...result.page, events: [...current.page.events, ...result.page.events] },
      } : result);
    } else {
      setJournal(result);
    }
  }

  if (!journal) return <p role="status">Загружаем журнал…</p>;
  if (journal.kind === 'expired') return <Button asChild><Link href="/login">Войти в аккаунт</Link></Button>;
  if (journal.kind === 'forbidden') return <p role="alert">У вас нет доступа к журналу аудита.</p>;
  if (journal.kind === 'error') {
    return (
      <div className="space-y-4">
        <p role="alert">{journal.message}</p>
        <Button disabled={busy} onClick={() => startTransition(() => loadMore())}>Повторить</Button>
      </div>
    );
  }
  if (journal.kind !== 'page') return null;
  const { events, nextBeforeId } = journal.page;
  if (!events.length) return <p>В журнале пока нет событий.</p>;
  const dateTime = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'medium' });

  return (
    <div className="space-y-4" aria-busy={busy}>
      <div className="overflow-x-auto rounded-xl border border-[#d8ded5] bg-white">
        <table aria-label="События аудита" className="w-full min-w-[48rem] text-left text-sm">
          <thead className="bg-[#eef2e7]">
            <tr>
              {['Время', 'Автор', 'Действие', 'Объект', 'Результат'].map((label) => (
                <th key={label} scope="col" className="px-4 py-3">{label}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#d8ded5]">
            {events.map((event) => (
              <tr key={event.id} className="align-top">
                <td className="whitespace-nowrap px-4 py-3"><time dateTime={event.occurredAt}>{dateTime.format(new Date(event.occurredAt))}</time></td>
                <td className="px-4 py-3">{author(event)}</td>
                <td className="px-4 py-3">
                  {actionLabel(event.action)}
                  {event.role && <span className="block text-[#50655b]">{event.role}</span>}
                </td>
                <td className="px-4 py-3">
                  {objectLabel(event.objectType)}
                  {event.objectId && <span className="block break-all font-mono text-xs">{event.objectId}</span>}
                  {event.relatedId && <span className="block break-all text-xs text-[#50655b]">Связанный ID {event.relatedId}</span>}
                </td>
                <td className="px-4 py-3">{resultLabel(event.result)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {olderPageError && <p role="alert">{olderPageError}</p>}
      {nextBeforeId && (
        <Button disabled={busy} onClick={() => startTransition(() => loadMore(nextBeforeId))}>
          {busy ? 'Загружаем…' : 'Загрузить более ранние события'}
        </Button>
      )}
    </div>
  );
}

async function load(beforeId?: string): Promise<AuditResult> {
  try {
    return await withSessionLock(() => auditAction(beforeId));
  } catch {
    return { kind: 'error', message: 'Не удалось загрузить журнал аудита.' };
  }
}

function author(event: AuditEntry) {
  if (event.actorId) return <span className="break-all font-mono text-xs">{event.actorId}</span>;
  return event.actorKind === 'deployment' ? 'Оператор развёртывания' : 'Не установлен';
}

function actionLabel(action: string) {
  const labels: Record<string, string> = {
    'account.bootstrap': 'Создание первого администратора',
    'account.tutor_created': 'Создание репетитора',
    'account.blocked': 'Блокировка аккаунта',
    'account.unblocked': 'Разблокировка аккаунта',
    'registration.approved': 'Одобрение заявки',
    'registration.rejected': 'Отклонение заявки',
    'relationship.added': 'Добавление связи',
    'relationship.removed': 'Удаление связи',
    'class.created': 'Создание группы',
    'class.renamed': 'Переименование группы',
    'class.deleted': 'Удаление группы',
    'module.created': 'Создание предметного модуля',
    'module.teacher_assigned': 'Назначение преподавателя модуля',
    'module.group_added': 'Подключение группы к модулю',
    'module.group_removed': 'Отключение группы от модуля',
    'module.student_added': 'Добавление ученика в модуль',
    'module.student_removed': 'Исключение ученика из модуля',
    'student.education_finished': 'Завершение обучения у репетитора',
    'student.archived': 'Архивирование учебной карточки',
    'student.transferred': 'Передача ученика',
    'role.assigned': 'Назначение роли',
    'role.removed': 'Снятие роли',
    'password.recovery_issued': 'Выдача токена восстановления',
    'password.recovered': 'Восстановление пароля',
    'session.revoked': 'Отзыв сессии',
    'profile.updated': 'Изменение данных профиля',
    'audit.read_granted': 'Выдача доступа к журналу',
    'audit.read_revoked': 'Отзыв доступа к журналу',
  };
  return labels[action] ?? action;
}

function objectLabel(objectType: string) {
  const labels: Record<string, string> = {
    user: 'Учётная запись', registration_request: 'Заявка', session: 'Сессия',
    parent_student: 'Родитель и ученик', tutor_student: 'Репетитор и ученик',
    class: 'Группа', class_student: 'Класс и ученик', class_tutor: 'Класс и репетитор',
    module: 'Предметный модуль',
  };
  return labels[objectType] ?? objectType;
}

function resultLabel(result: string) {
  const labels: Record<string, string> = {
    success: 'Успешно', denied: 'Доступ отклонён', not_found: 'Объект отсутствует',
    invalid: 'Некорректный запрос', conflict: 'Конфликт', failed: 'Ошибка',
  };
  return labels[result] ?? result;
}

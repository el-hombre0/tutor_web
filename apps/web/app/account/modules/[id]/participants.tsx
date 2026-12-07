import { useId, useState, useTransition } from 'react';
import { changeModuleParticipant, moduleAction, type ModuleParticipantChange, type ModuleParticipantOptions,
  type ModuleParticipants, type ModuleResult } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { withSessionLock } from '@/lib/session-lock';

type SubmitChange = (change: ModuleParticipantChange, onSuccess?: () => void) => void;

/** Manages individual and group enrollment links for the module. */
export function ParticipantEditor({ id, participants, onRefresh }: {
  id: string;
  participants: ModuleParticipants;
  onRefresh: (result: ModuleResult) => void;
}) {
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string }>();
  const [pending, startTransition] = useTransition();

  const submit: SubmitChange = (change, onSuccess) => {
    if (pending) return;
    setFeedback(undefined);
    startTransition(async () => {
      try {
        await withSessionLock(async () => {
          const result = await changeModuleParticipant(id, change);
          if (result.kind === 'expired') return onRefresh({ kind: 'expired' });
          if (result.kind === 'forbidden') {
            setFeedback({ ok: false, message: 'У вас нет доступа к этой операции.' });
            return;
          }
          if (result.kind === 'updated' || result.kind === 'conflict') {
            const refreshed = await moduleAction(id);
            onRefresh(refreshed);
            if (result.kind === 'updated') {
              onSuccess?.();
              setFeedback({ ok: true, message: 'Состав модуля обновлён.' });
            } else {
              setFeedback({ ok: false, message: 'Состав уже изменился. Проверьте обновлённый список.' });
            }
            return;
          }
          if (result.kind === 'error') setFeedback({ ok: false, message: result.message });
        });
      } catch {
        setFeedback({ ok: false, message: 'Не удалось обновить состав. Попробуйте позже.' });
      }
    });
  };

  return (
    <section aria-labelledby="module-participants" aria-busy={pending} className="space-y-4">
      <h2 id="module-participants" className="font-serif text-2xl">Управление составом</h2>
      <p className="text-sm text-[#50655b]">При изменении индивидуального зачисления участие через подключённые группы сохраняется.</p>
      <div className="grid items-start gap-4 md:grid-cols-2">
        <EnrollmentSection kind="students" options={participants.students} pending={pending} submit={submit} />
        <EnrollmentSection kind="groups" options={participants.groups} pending={pending} submit={submit} />
      </div>
      {feedback && <p role={feedback.ok ? 'status' : 'alert'} className="text-sm">{feedback.message}</p>}
    </section>
  );
}

function EnrollmentSection({ kind, options, pending, submit }: {
  kind: ModuleParticipantChange['kind'];
  options: ModuleParticipantOptions;
  pending: boolean;
  submit: SubmitChange;
}) {
  const headingId = useId();
  const [replacing, setReplacing] = useState<string>();
  const group = kind === 'groups';
  const { linked, candidates } = options;

  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-3 rounded-xl border border-[#d8ded5] bg-white p-4">
      <h3 id={headingId} className="font-semibold">{group ? 'Подключённые группы' : 'Индивидуальные зачисления'}</h3>
      {linked.length ? (
        <ul className="divide-y border-y border-[#d8ded5]">
          {linked.map(({ id, name }) => (
            <li key={id} className="space-y-2 py-2">
              <div className="flex flex-wrap items-center justify-between gap-x-3">
                <span className="break-words text-sm">{name}</span>
                <div className="flex flex-wrap">
                  <Button variant="ghost" type="button" disabled={pending || !candidates.length}
                    aria-label={`Заменить «${name}»`} onClick={() => setReplacing(id)}>Заменить</Button>
                  <Button variant="ghost" type="button" disabled={pending}
                    aria-label={`Исключить «${name}»`} onClick={() => submit({ type: 'remove', kind, participantId: id }, () => setReplacing(undefined))}>
                    Исключить
                  </Button>
                </div>
              </div>
              {replacing === id && candidates.length > 0 && (
                <form key={id} className="space-y-2" onSubmit={(event) => {
                  event.preventDefault();
                  const replacementId = String(new FormData(event.currentTarget).get('participantId') ?? '');
                  submit({ type: 'replace', kind, participantId: id, replacementId }, () => setReplacing(undefined));
                }}>
                  <CandidateSelect label={group ? 'Группа для замены' : 'Ученик для замены'} options={candidates} pending={pending} />
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" disabled={pending}>Сохранить замену</Button>
                    <Button variant="ghost" type="button" disabled={pending} onClick={() => setReplacing(undefined)}>Отменить</Button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-[#50655b]">{group ? 'Группы пока не подключены.' : 'Индивидуальных зачислений пока нет.'}</p>}
      {candidates.length ? (
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const participantId = String(new FormData(form).get('participantId') ?? '');
          submit({ type: 'add', kind, participantId }, () => form.reset());
        }}>
          <CandidateSelect label={group ? 'Группа для добавления' : 'Ученик для добавления'} options={candidates} pending={pending} />
          <Button type="submit" disabled={pending}>{group ? 'Подключить группу' : 'Добавить ученика'}</Button>
        </form>
      ) : <p className="text-sm text-[#50655b]">{group ? 'Нет групп для добавления.' : 'Нет учеников для добавления.'}</p>}
    </section>
  );
}

function CandidateSelect({ label, options, pending }: {
  label: string;
  options: ModuleParticipantOptions['candidates'];
  pending: boolean;
}) {
  return (
    <label className="block space-y-1 text-sm font-medium">
      {label}
      <select className="block min-h-11 w-full min-w-0 rounded-md border border-[#d8ded5] bg-white px-3 text-sm"
        name="participantId" defaultValue="" required disabled={pending}>
        <option value="" disabled>Выберите из списка</option>
        {options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
  );
}

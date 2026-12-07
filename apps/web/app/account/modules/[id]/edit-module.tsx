import { useState, useTransition } from 'react';
import { moduleAction, moduleEditOptionsAction, updateModuleAction, type ModuleCard, type ModuleResult } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { withSessionLock } from '@/lib/session-lock';
import { ModuleFields } from '../module-fields';

/** Edits the module details for its creator or an administrator. */
export function EditModule({ module, onRefresh }: { module: ModuleCard; onRefresh: (result: ModuleResult) => void }) {
  const [editing, setEditing] = useState(false);
  const [options, setOptions] = useState<Awaited<ReturnType<typeof moduleEditOptionsAction>>>();
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string }>();
  const [pending, startTransition] = useTransition();

  function openForm() {
    setFeedback(undefined);
    setOptions(undefined);
    setEditing(true);
    startTransition(async () => {
      try {
        const result = await withSessionLock(moduleEditOptionsAction);
        if (result.kind === 'expired') onRefresh({ kind: 'expired' });
        else setOptions(result);
      } catch {
        setOptions({ kind: 'error', message: 'Не удалось загрузить список преподавателей.' });
      }
    });
  }

  if (!editing) {
    return (
      <div className="space-y-2">
        <Button type="button" onClick={openForm}>Редактировать модуль</Button>
        {feedback && <p role="status" className="text-sm">{feedback.message}</p>}
      </div>
    );
  }

  const teachers = options?.kind === 'ok' && options.data.canAssignTeacher ? options.data.teachers : null;
  return (
    <form aria-label="Редактирование учебного модуля" aria-busy={pending}
      className="max-w-xl space-y-4 rounded-xl border border-[#d8ded5] bg-white p-5" onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const fields = new FormData(event.currentTarget);
        setFeedback(undefined);
        startTransition(async () => {
          try {
            await withSessionLock(async () => {
              const result = await updateModuleAction(module.id, fields);
              if (result.kind === 'expired') return onRefresh({ kind: 'expired' });
              if (result.kind === 'updated') {
                setEditing(false);
                setFeedback({ ok: true, message: 'Изменения сохранены.' });
                onRefresh(await moduleAction(module.id));
              } else {
                setFeedback({
                  ok: false,
                  message: result.kind === 'error' ? result.message : 'У вас нет права сохранить эти изменения.',
                });
              }
            });
          } catch {
            setFeedback({ ok: false, message: 'Не удалось обновить модуль. Попробуйте позже.' });
          }
        });
      }}>
      <h2 className="text-lg font-semibold">Данные модуля</h2>
      <fieldset disabled={pending} className="min-w-0 space-y-4">
        <ModuleFields initial={module} />
        {teachers && (
          <label className="block space-y-1 text-sm font-medium">
            Преподаватель
            <select name="teacherId" defaultValue=""
              className="block h-12 w-full rounded-md border border-[#d8ded5] bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-[#789364]">
              <option value="">{module.teacher.fullName} (текущий)</option>
              {teachers.filter(({ id }) => id !== module.teacher.id).map(({ id, fullName }) => (
                <option key={id} value={id}>{fullName}</option>
              ))}
            </select>
          </label>
        )}
      </fieldset>
      {options?.kind === 'error' && <p role="status" className="text-sm">Не удалось загрузить список преподавателей.</p>}
      {feedback && <p role={feedback.ok ? 'status' : 'alert'} className="text-sm">{feedback.message}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>Сохранить изменения</Button>
        <Button type="button" variant="ghost" disabled={pending} onClick={() => { setEditing(false); setFeedback(undefined); }}>Отменить</Button>
      </div>
    </form>
  );
}

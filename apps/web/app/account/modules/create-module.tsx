import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createModuleAction, type ModuleCreateResult, type ModuleCreationOptions } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { withSessionLock } from '@/lib/session-lock';

/** Lets an eligible account create a module and open its new card. */
export function CreateModule({ options }: { options: ModuleCreationOptions }) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [result, setResult] = useState<ModuleCreateResult>();
  const [pending, startTransition] = useTransition();

  if (!creating) return <Button onClick={() => setCreating(true)}>Создать модуль</Button>;
  const { teachers, canAssignTeacher, defaultTeacherId } = options;
  const selectClass = 'block h-12 w-full rounded-md border border-[#d8ded5] bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-[#789364]';

  return (
    <form aria-label="Создание учебного модуля" aria-busy={pending} className="max-w-xl space-y-4 rounded-xl border border-[#d8ded5] bg-white p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const fields = new FormData(event.currentTarget);
        setResult(undefined);
        startTransition(async () => {
          try {
            const response = await withSessionLock(() => createModuleAction(fields));
            if (response.kind === 'created') router.push(`/account/modules/${response.id}`);
            else setResult(response);
          } catch {
            setResult({ kind: 'error', message: 'Не удалось создать учебный модуль. Попробуйте позже.' });
          }
        });
      }}>
      <h2 className="text-lg font-semibold">Новый учебный модуль</h2>
      <fieldset disabled={pending} className="min-w-0 space-y-4">
        <label className="block space-y-1 text-sm font-medium">
          Предмет
          <Input name="subject" required maxLength={255} />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-sm font-medium">
            Семестр
            <select name="semester" className={selectClass} defaultValue="" required>
              <option value="" disabled>Выберите семестр</option>
              <option value="1">1-й семестр</option>
              <option value="2">2-й семестр</option>
            </select>
          </label>
          <label className="block space-y-1 text-sm font-medium">
            Год
            <Input name="year" type="text" inputMode="numeric" pattern="[1-9][0-9]{3}" maxLength={4} required />
          </label>
        </div>
        {canAssignTeacher ? (
          <label className="block space-y-1 text-sm font-medium">
            Преподаватель
            <select name="teacherId" className={selectClass} defaultValue={defaultTeacherId} required>
              {teachers.map(({ id, fullName }) => <option value={id} key={id}>{fullName}{id === defaultTeacherId ? ' (вы)' : ''}</option>)}
            </select>
          </label>
        ) : (
          <dl className="space-y-1 text-sm">
            <dt className="font-medium">Преподаватель</dt>
            <dd>{teachers[0]?.fullName}</dd>
          </dl>
        )}
      </fieldset>
      {!teachers.length && <p role="alert" className="text-sm">Нет доступных преподавателей.</p>}
      {result?.kind === 'expired' && <p role="alert" className="text-sm">Сессия истекла. <Link className="underline" href="/login">Войти в аккаунт</Link></p>}
      {result?.kind === 'forbidden' && <p role="alert" className="text-sm">У вас нет права создать этот модуль с выбранным преподавателем.</p>}
      {result?.kind === 'error' && <p role="alert" className="text-sm">{result.message}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || !teachers.length || result?.kind === 'expired'}>
          {pending ? 'Создаём модуль…' : 'Создать модуль'}
        </Button>
        <Button type="button" variant="ghost" disabled={pending} onClick={() => { setResult(undefined); setCreating(false); }}>
          Отменить
        </Button>
      </div>
    </form>
  );
}

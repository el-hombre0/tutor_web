import { useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { lessonFormData, lessonRequest, type LessonDetails, type LessonFile } from './lesson-api';
import { MarkdownEditor } from './markdown';

/** Lists private files available to the current session. */
export function LessonFiles({ files, path }: { files: LessonFile[]; path: string }) {
  return (
    <ul className="space-y-1">
      {files.map(({ id, name }) => <li key={id}><a href={`${path}/files/${id}`} className="break-all text-sm underline underline-offset-4">{name}</a></li>)}
    </ul>
  );
}

/** Edits which files will be attached when the form is saved. */
export function FileFields({ files, label }: { files: LessonFile[]; label: string }) {
  return (
    <div className="space-y-2 text-sm">
      <label className="block space-y-1 font-medium">
        {label}
        <Input type="file" name="files" multiple />
      </label>
      <p className="text-[#50655b]">До пяти файлов, до 10 МиБ каждый.</p>
      {files.map(({ id, name }) => (
        <label key={id} className="flex items-start gap-2 break-all">
          <input type="checkbox" name="removed" value={id} className="mt-1" />
          <span>Удалить «{name}»</span>
        </label>
      ))}
    </div>
  );
}

/** Creates or updates a lesson with its reference attachments. */
export function LessonForm({ lesson, path, onSaved, onCancel }: {
  lesson?: LessonDetails;
  path: string;
  onSaved: (id: string) => void;
  onCancel: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState('');
  return (
    <form aria-label={lesson ? 'Редактировать урок' : 'Создать урок'} className="max-w-3xl space-y-4 rounded-xl border border-[#d8ded5] bg-white p-5"
      onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        setError('');
        startTransition(async () => {
          try {
            const body = lessonFormData(form);
            const localDeadline = String(body.get('deadline') ?? '');
            body.set('deadline', localDeadline ? new Date(localDeadline).toISOString() : '');
            const created = await lessonRequest<{ id: string }>(path, { method: lesson ? 'PATCH' : 'POST', body });
            onSaved(lesson?.id ?? created.id);
          } catch (error) {
            setError(error instanceof Error ? error.message : 'Не удалось сохранить урок.');
          }
        });
      }}>
      <fieldset disabled={pending} className="space-y-4">
        <label className="block space-y-1 text-sm font-medium">Название урока
          <Input name="title" defaultValue={lesson?.title} maxLength={255} required />
        </label>
        <label className="block max-w-sm space-y-1 text-sm font-medium">Дедлайн (необязательно)
          <Input name="deadline" type="datetime-local" defaultValue={localDateInput(lesson?.deadline)} />
        </label>
        <MarkdownEditor name="description" label="Описание урока" initial={lesson?.description} />
        <FileFields label="Справочные материалы" files={lesson?.files ?? []} />
      </fieldset>
      {error && <p role="alert" className="text-sm">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>{pending ? 'Сохраняем…' : lesson ? 'Сохранить урок' : 'Создать урок'}</Button>
        <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>Отменить</Button>
      </div>
    </form>
  );
}

function localDateInput(value?: string | null) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

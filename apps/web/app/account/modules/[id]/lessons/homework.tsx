import { useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { lessonDate, lessonFormData, lessonRequest, type Homework } from './lesson-api';
import { FileFields, LessonFiles } from './lesson-form';
import { MarkdownEditor, MarkdownText } from './markdown';

/** Shows the student's submitted work and allows another submission before the deadline. */
export function HomeworkForm({ path, homework, canSubmit, refresh }: {
  path: string; homework: Homework | null; canSubmit: boolean; refresh: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState('');
  return (
    <section aria-labelledby="lesson-homework" className="space-y-4 rounded-xl border border-[#d8ded5] bg-white p-5">
      <h2 id="lesson-homework" className="font-serif text-2xl">Мой ответ</h2>
      {homework && <p className="text-sm">
        Отправлен <time dateTime={homework.submittedAt}>{lessonDate(homework.submittedAt)}</time>
        {' · '}{homework.score === null ? 'Оценка пока не выставлена' : `Оценка ${homework.score} из 10`}
      </p>}
      {homework?.gradeComment && (
        <div className="space-y-1 border-l-2 border-[#d8ded5] pl-3 text-sm">
          <h3 className="font-semibold">Комментарий преподавателя</h3>
          <p className="whitespace-pre-wrap break-words">{homework.gradeComment}</p>
        </div>
      )}
      {canSubmit && (editing || !homework) ? (
        <form aria-label="Ответ на домашнее задание" className="space-y-4" onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          setError('');
          startTransition(async () => {
            try {
              await lessonRequest<void>(`${path}/submission`, { method: 'PUT', body: lessonFormData(form) });
              await refresh();
              setEditing(false);
            } catch (error) {
              setError(error instanceof Error ? error.message : 'Не удалось отправить ответ.');
            }
          });
        }}>
          <fieldset disabled={pending} className="space-y-4">
            <MarkdownEditor name="answer" label="Текст ответа" initial={homework?.answer} />
            <FileFields label="Файлы ответа" files={homework?.files ?? []} />
          </fieldset>
          {error && <p role="alert" className="text-sm">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={pending}>{pending ? 'Отправляем…' : 'Отправить ответ'}</Button>
            {homework && <Button type="button" variant="ghost" disabled={pending} onClick={() => setEditing(false)}>Отменить</Button>}
          </div>
        </form>
      ) : (
        <>
          {homework?.answer && <MarkdownText text={homework.answer} />}
          {!!homework?.files.length && <LessonFiles files={homework.files} path={path} />}
          {canSubmit
            ? <Button variant="ghost" className="border border-[#d8ded5]" onClick={() => { setError(''); setEditing(true); }}>Изменить ответ</Button>
            : <p className="text-sm text-[#50655b]">Срок сдачи завершён.</p>}
        </>
      )}
    </section>
  );
}

/** Lists all submitted work and opens an answer for grading. */
export function HomeworkTable({ path, submissions, refresh }: {
  path: string; submissions: Homework[]; refresh: () => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState('');
  const selected = submissions.find(({ id }) => id === selectedId);
  return (
    <section aria-labelledby="lesson-submissions" className="min-w-0 space-y-4">
      <h2 id="lesson-submissions" className="font-serif text-2xl">Ответы учеников</h2>
      {submissions.length ? (
        <div className="overflow-x-auto rounded-xl border border-[#d8ded5] bg-white">
          <table aria-labelledby="lesson-submissions" className="w-full text-left text-sm">
            <thead className="bg-muted"><tr>
              <th scope="col" className="p-3">Ученик</th><th scope="col" className="p-3">Отправлен</th>
              <th scope="col" className="p-3">Оценка</th><th scope="col" className="p-3">Работа</th>
            </tr></thead>
            <tbody className="divide-y">{submissions.map(work => (
              <tr key={work.id}>
                <th scope="row" className="p-3 font-medium">{work.studentName}</th>
                <td className="p-3"><time dateTime={work.submittedAt}>{lessonDate(work.submittedAt)}</time></td>
                <td className="p-3">{work.score === null ? '—' : `${work.score}/10`}</td>
                <td className="p-3"><Button size="sm" variant="ghost" aria-pressed={selectedId === work.id}
                  aria-label={`Открыть ответ «${work.studentName}»`} onClick={() => setSelectedId(work.id)}>Открыть ответ</Button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p className="text-sm text-[#50655b]">Ответов пока нет.</p>}
      {selected && <GradingForm key={`${selected.id}:${selected.revision}`} homework={selected} path={path} refresh={refresh} />}
    </section>
  );
}

function GradingForm({ homework, path, refresh }: { homework: Homework; path: string; refresh: () => Promise<void> }) {
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string }>();
  return (
    <section className="space-y-4 rounded-xl border border-[#d8ded5] bg-white p-5">
      <h3 className="font-semibold">{homework.studentName}</h3>
      {homework.answer && <MarkdownText text={homework.answer} />}
      {!!homework.files.length && <LessonFiles files={homework.files} path={path} />}
      <form className="max-w-xl space-y-3" onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const score = String(fields.get('score') ?? '');
        const comment = String(fields.get('comment') ?? '').trim() || null;
        setFeedback(undefined);
        startTransition(async () => {
          try {
            await lessonRequest<void>(`${path}/submissions/${homework.id}/grade`, {
              method: 'PUT', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ score: score === '' ? null : Number(score), revision: homework.revision, comment }),
            });
            await refresh();
            setFeedback({ ok: true, text: 'Оценка сохранена.' });
          } catch (error) {
            setFeedback({ ok: false, text: error instanceof Error ? error.message : 'Не удалось сохранить оценку.' });
          }
        });
      }}>
        <label className="block max-w-36 space-y-1 text-sm font-medium">Оценка (0–10)
          <Input name="score" type="number" min={0} max={10} step={1} defaultValue={homework.score ?? ''} disabled={pending} />
        </label>
        <label className="block space-y-1 text-sm font-medium">Комментарий к оценке (необязательно)
          <textarea name="comment" rows={3} maxLength={1000} defaultValue={homework.gradeComment ?? ''} disabled={pending}
            className="block w-full resize-y rounded-md border border-[#d8ded5] bg-white p-3 text-sm" />
        </label>
        <Button type="submit" disabled={pending}>Сохранить оценку</Button>
      </form>
      {feedback && <p role={feedback.ok ? 'status' : 'alert'} className="text-sm">{feedback.text}</p>}
    </section>
  );
}

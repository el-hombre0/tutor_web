'use client';

import { Suspense, use, useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { HomeworkForm, HomeworkTable } from '../homework';
import { lessonDate, lessonRequest, type LessonDetails } from '../lesson-api';
import { LessonFiles, LessonForm } from '../lesson-form';
import { MarkdownText } from '../markdown';

type Params = Promise<{ id: string; lessonId: string }>;

/** Opens a lesson inside its module. */
export default function LessonPage({ params }: { params: Params }) {
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10 text-[#263c33] sm:px-10">
      <Suspense fallback={<p role="status">Загружаем урок…</p>}><SelectedLesson params={params} /></Suspense>
    </main>
  );
}

function SelectedLesson({ params }: { params: Params }) {
  const { id, lessonId } = use(params);
  return (
    <>
      <nav aria-label="Навигация по кабинету" className="flex flex-wrap gap-4 text-sm">
        <Link href="/account/modules" className="underline underline-offset-4">Учебные модули</Link>
        <Link href={`/account/modules/${id}`} className="underline underline-offset-4">К модулю</Link>
      </nav>
      <LessonContent key={`${id}/${lessonId}`} path={`/api/lessons/${encodeURIComponent(id)}/${encodeURIComponent(lessonId)}`} />
    </>
  );
}

function LessonContent({ path }: { path: string }) {
  const [lesson, setLesson] = useState<LessonDetails>();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    void lessonRequest<LessonDetails>(path).then(
      value => { if (active) setLesson(value); },
      (error: unknown) => { if (active) setError(error instanceof Error ? error.message : 'Не удалось открыть урок.'); },
    );
    return () => { active = false; };
  }, [path]);

  async function refresh() {
    setLesson(await lessonRequest<LessonDetails>(path));
  }

  if (!lesson) return error ? <p role="alert">{error}</p> : <p role="status">Загружаем урок…</p>;
  return (
    <>
      <header className="space-y-2">
        <h1 className="break-words font-serif text-4xl tracking-tight sm:text-5xl">{lesson.title}</h1>
        <p className="text-sm text-[#50655b]">{lesson.deadline
          ? <time dateTime={lesson.deadline}>Сдать до {lessonDate(lesson.deadline)}</time> : 'Без дедлайна'}</p>
        {lesson.canManage && !editing && <Button variant="ghost" className="border border-[#d8ded5]" onClick={() => { setEditing(true); setNotice(''); }}>Редактировать урок</Button>}
      </header>
      {notice && <p role="status" className="text-sm">{notice}</p>}
      {error && <p role="alert" className="text-sm">{error}</p>}
      {lesson.canManage && editing ? (
        <LessonForm lesson={lesson} path={path} onCancel={() => setEditing(false)} onSaved={() => {
          setEditing(false);
          setNotice('Урок сохранён.');
          void refresh().catch((error: unknown) => setError(error instanceof Error ? error.message : 'Не удалось обновить страницу.'));
        }} />
      ) : (lesson.description || lesson.files.length > 0) && (
        <section aria-labelledby="lesson-description" className="space-y-4 rounded-xl border border-[#d8ded5] bg-white p-5">
          <h2 id="lesson-description" className="font-serif text-2xl">Задание</h2>
          {lesson.description && <MarkdownText text={lesson.description} />}
          {!!lesson.files.length && <div className="space-y-2">
            <h3 className="text-sm font-semibold">Справочные материалы</h3>
            <LessonFiles files={lesson.files} path={path} />
          </div>}
        </section>
      )}
      {(!lesson.canManage || lesson.canSubmit || lesson.submission) &&
        <HomeworkForm path={path} homework={lesson.submission} canSubmit={lesson.canSubmit} refresh={refresh} />}
      {lesson.submissions && <HomeworkTable path={path} submissions={lesson.submissions} refresh={refresh} />}
    </>
  );
}

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { lessonDate, lessonRequest, type LessonDirectoryData } from './lesson-api';
import { LessonForm } from './lesson-form';

/** Lists the module's lessons and opens the creation form for its teacher or staff. */
export function LessonDirectory({ moduleId }: { moduleId: string }) {
  const router = useRouter();
  const [directory, setDirectory] = useState<LessonDirectoryData>();
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const path = `/api/lessons/${moduleId}`;
  useEffect(() => {
    let active = true;
    void lessonRequest<LessonDirectoryData>(path).then(
      data => { if (active) setDirectory(data); },
      (error: unknown) => { if (active) setError(error instanceof Error ? error.message : 'Не удалось загрузить уроки.'); },
    );
    return () => { active = false; };
  }, [path]);

  return (
    <section aria-labelledby="module-lessons" className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="module-lessons" className="font-serif text-2xl">Уроки</h2>
        {directory?.canManage && !creating && <Button onClick={() => setCreating(true)}>Добавить урок</Button>}
      </header>
      {error && <p role="alert" className="text-sm">{error}</p>}
      {!directory && !error && <p role="status" className="text-sm">Загружаем уроки…</p>}
      {directory?.canManage && creating && (
        <LessonForm path={path} onCancel={() => setCreating(false)}
          onSaved={id => router.push(`/account/modules/${moduleId}/lessons/${id}`)} />
      )}
      {directory && (directory.lessons.length ? (
        <ul className="divide-y rounded-xl border border-[#d8ded5] bg-white">
          {directory.lessons.map(({ id, title, deadline }) => (
            <li key={id}>
              <Link prefetch={false} href={`/account/modules/${moduleId}/lessons/${id}`}
                className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 hover:bg-muted">
                <span className="break-all font-medium underline underline-offset-4">{title}</span>
                <span className="text-sm text-[#50655b]">{deadline ? <time dateTime={deadline}>До {lessonDate(deadline)}</time> : 'Без дедлайна'}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-[#50655b]">Уроков пока нет.</p>)}
    </section>
  );
}

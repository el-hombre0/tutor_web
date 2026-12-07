'use client';

import { Suspense, use, useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { moduleAction, type ModuleResult } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { withSessionLock } from '@/lib/session-lock';
import { EditModule } from './edit-module';
import { LessonDirectory } from './lessons/lesson-directory';
import { ParticipantEditor } from './participants';

/** Displays the selected module and its current participants. */
export default function ModulePage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10 text-[#263c33] sm:px-10">
      <nav aria-label="Навигация по кабинету" className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        <Link className="underline underline-offset-4" href="/account">Личный кабинет</Link>
        <Link className="underline underline-offset-4" href="/account/modules">Учебные модули</Link>
      </nav>
      <Suspense fallback={<ModuleLoading />}>
        <SelectedModule params={params} />
      </Suspense>
    </main>
  );
}

function SelectedModule({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <ModuleContent key={id} id={id} />;
}

function ModuleLoading() {
  return <p role="status">Загружаем учебный модуль…</p>;
}

function ModuleContent({ id }: { id: string }) {
  const [result, setResult] = useState<ModuleResult>();
  useEffect(() => {
    let active = true;
    void withSessionLock(() => moduleAction(id)).then(
      (module) => { if (active) setResult(module); },
      () => { if (active) setResult({ kind: 'error', message: 'Не удалось загрузить учебный модуль. Попробуйте позже.' }); },
    );
    return () => { active = false; };
  }, [id]);

  if (!result) return <ModuleLoading />;
  switch (result.kind) {
    case 'expired': return <Button asChild><Link href="/login">Войти в аккаунт</Link></Button>;
    case 'forbidden': return <p role="alert">У вас нет доступа к этому модулю.</p>;
    case 'not-found': return <p role="alert">Учебный модуль не найден.</p>;
    case 'error': return <p role="alert">{result.message}</p>;
    case 'module': break;
  }

  const { subject, period, teacher, showGroupmates } = result.module;
  return (
    <>
      <header className="space-y-2">
        <h1 className="break-words font-serif text-4xl tracking-tight sm:text-5xl">{subject}</h1>
        <p className="text-sm text-[#50655b]">{period} · {teacher.fullName}</p>
      </header>
      {result.module.canEdit && <EditModule module={result.module} onRefresh={setResult} />}
      {result.roster && <LessonDirectory moduleId={id} />}
      {result.participants && <ParticipantEditor id={id} participants={result.participants} onRefresh={setResult} />}
      {result.participantError && <p role="alert">Не удалось загрузить данные для управления составом.</p>}
      {result.roster && (
        <div className={showGroupmates ? 'grid items-start gap-4 sm:grid-cols-2' : undefined}>
          <Roster title="Все участники" names={result.roster.participants} empty="Других участников пока нет." />
          {showGroupmates && <Roster title="Мои одногруппники" names={result.roster.groupmates} empty="Одногруппников в этом модуле нет." />}
        </div>
      )}
    </>
  );
}

function Roster({ title, names, empty }: { title: string; names: { fullName: string }[]; empty: string }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="min-w-0 overflow-hidden rounded-xl border border-[#d8ded5] bg-white">
      <h2 id={headingId} className="border-b border-[#d8ded5] px-4 py-3 font-semibold">{title}</h2>
      {names.length ? (
        <ul className="divide-y text-sm">
          {names.map(({ fullName }, index) => <li key={index} className="break-words px-4 py-3">{fullName}</li>)}
        </ul>
      ) : <p className="px-4 py-3 text-sm text-[#50655b]">{empty}</p>}
    </section>
  );
}

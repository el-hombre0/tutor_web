'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { moduleListAction, type ModuleListResult } from '@/app/auth-actions';
import { Button } from '@/components/ui/button';
import { withSessionLock } from '@/lib/session-lock';
import { CreateModule } from './create-module';
import { ModuleList } from './module-list';

/** Shows the module directory for the signed-in account. */
export default function ModulesPage() {
  const [result, setResult] = useState<ModuleListResult>();

  useEffect(() => {
    let active = true;
    void withSessionLock(moduleListAction).then(
      (response) => { if (active) setResult(response); },
      () => { if (active) setResult({ kind: 'error', message: 'Не удалось загрузить учебные модули. Попробуйте позже.' }); },
    );
    return () => { active = false; };
  }, []);

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10 text-[#263c33] sm:px-10">
      <header className="space-y-4">
        <Link className="text-sm underline underline-offset-4" href="/account">Личный кабинет</Link>
        <h1 className="font-serif text-4xl tracking-tight sm:text-5xl">Учебные модули</h1>
      </header>
      {!result && <p role="status">Загружаем учебные модули…</p>}
      {result?.kind === 'expired' && <Button asChild><Link href="/login">Войти в аккаунт</Link></Button>}
      {result?.kind === 'forbidden' && <p role="alert">У вас нет доступа к списку учебных модулей.</p>}
      {result?.kind === 'not-found' && <p role="alert">Список учебных модулей недоступен.</p>}
      {result?.kind === 'error' && <p role="alert">{result.message}</p>}
      {result?.kind === 'modules' && result.creation && <CreateModule options={result.creation} />}
      {result?.kind === 'modules' && result.creationError && <p role="status">Не удалось загрузить параметры создания модуля.</p>}
      {result?.kind === 'modules' && (result.modules.length
        ? <ModuleList modules={result.modules} />
        : <p className="text-sm">У вас пока нет доступных учебных модулей.</p>)}
    </main>
  );
}

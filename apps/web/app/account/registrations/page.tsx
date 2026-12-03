import type { Metadata } from 'next';
import Link from 'next/link';
import { RegistrationQueue } from './queue';

export const metadata: Metadata = { title: 'Заявки на регистрацию — Точка роста' };

/** Displays registration requests within the active account's scope. */
export default function RegistrationsPage() {
  return (
    <main className="mx-auto min-h-screen max-w-5xl space-y-8 px-5 py-9 text-[#263c33] sm:px-10">
      <header className="space-y-4">
        <Link className="inline-flex min-h-11 items-center text-sm underline underline-offset-4" href="/account">Личный кабинет</Link>
        <h1 className="font-serif text-4xl tracking-tight sm:text-5xl">Заявки на регистрацию</h1>
      </header>
      <RegistrationQueue />
    </main>
  );
}

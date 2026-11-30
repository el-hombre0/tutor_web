import type { Metadata } from 'next';
import Link from 'next/link';
import { AuditJournal } from './journal';

export const metadata: Metadata = { title: 'Журнал аудита — Точка роста' };

/** Displays the audit journal for accounts with permission. */
export default function AuditPage() {
  return (
    <main className="mx-auto w-full max-w-6xl space-y-8 px-6 py-10 text-[#263c33] sm:px-10">
      <header className="space-y-4">
        <Link href="/account" className="text-sm underline underline-offset-4">Личный кабинет</Link>
        <h1 className="font-serif text-4xl tracking-tight sm:text-5xl">Журнал аудита</h1>
      </header>
      <AuditJournal />
    </main>
  );
}

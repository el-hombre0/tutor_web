import type { Metadata } from 'next';
import Link from 'next/link';
import { UserRegistry } from './registry';

export const metadata: Metadata = { title: 'Пользователи — Точка роста' };

/** Displays the account registry and a selected user's card. */
export default function UsersPage() {
  return (
    <main className="mx-auto max-w-6xl space-y-8 px-6 py-10 text-[#263c33] sm:px-10">
      <header className="space-y-4">
        <Link className="text-sm underline underline-offset-4" href="/account">Личный кабинет</Link>
        <h1 className="font-serif text-4xl tracking-tight sm:text-5xl">Пользователи</h1>
      </header>
      <UserRegistry />
    </main>
  );
}

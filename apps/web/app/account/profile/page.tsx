import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { EditProfile } from './edit-profile';

export const metadata: Metadata = { title: 'Мой профиль — Точка роста' };

/** Displays the personal profile settings for the current account. */
export default function ProfilePage() {
  return (
    <main className="mx-auto min-h-screen max-w-5xl px-5 pb-12 text-[#263c33] sm:px-10">
      <header className="border-b border-[#d8ded5] py-3">
        <Link href="/account" className="inline-flex min-h-11 items-center gap-2 text-sm font-medium hover:underline underline-offset-4">
          <ArrowLeft aria-hidden="true" className="size-4" /> Личный кабинет
        </Link>
      </header>
      <div className="pb-7 pt-8 sm:pb-10 sm:pt-12">
        <h1 className="font-serif text-4xl tracking-tight sm:text-5xl">Мой профиль</h1>
      </div>
      <EditProfile />
    </main>
  );
}

import Link from 'next/link';
import { StudentDirectory } from './directory';

/** Displays the pupil directory and the selected pupil's card. */
export default function StudentsPage() {
  return (
    <main className="mx-auto max-w-6xl space-y-8 px-6 py-10 text-[#263c33] sm:px-10">
      <header className="space-y-4">
        <Link className="text-sm underline underline-offset-4" href="/account">Личный кабинет</Link>
        <h1 className="font-serif text-4xl tracking-tight sm:text-5xl">Ученики</h1>
      </header>
      <StudentDirectory />
    </main>
  );
}

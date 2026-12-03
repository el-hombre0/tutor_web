import Link from 'next/link';
import { GroupDirectory } from './directory';

/** Displays the group directory and its management controls. */
export default function GroupsPage() {
  return (
    <main className="mx-auto max-w-6xl space-y-8 px-6 py-10 text-[#263c33] sm:px-10">
      <header className="space-y-4">
        <Link className="inline-flex min-h-11 items-center text-sm underline underline-offset-4" href="/account">Личный кабинет</Link>
        <h1 className="font-serif text-4xl tracking-tight sm:text-5xl">Группы</h1>
      </header>
      <GroupDirectory />
    </main>
  );
}

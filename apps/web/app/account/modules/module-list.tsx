import Link from 'next/link';
import type { ModuleSummary } from '@/app/auth-actions';

/** Displays module summaries and links to the cards available to the viewer. */
export function ModuleList({ modules }: { modules: readonly (ModuleSummary & { canOpen?: boolean })[] }) {
  return (
    <ul className="divide-y rounded-lg border border-[#d8ded5] bg-white">
      {modules.map(({ id, subject, period, teacher, canOpen }) => (
        <li key={id} className="text-sm">
          {canOpen === false ? (
            <div className="space-y-1 px-3 py-2">
              <p className="break-words font-medium">{subject}</p>
              <p className="break-words text-[#50655b]">{period} · {teacher.fullName}</p>
            </div>
          ) : (
            <Link href={`/account/modules/${id}`} prefetch={false}
              className="block space-y-1 rounded-md px-3 py-2 hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-[-2px]">
              <span className="block break-words font-medium underline underline-offset-4">{subject}</span>
              <span className="block break-words text-[#50655b]">{period} · {teacher.fullName}</span>
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

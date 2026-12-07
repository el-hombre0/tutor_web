import type { ModuleCard } from '@/app/auth-actions';
import { Input } from '@/components/ui/input';

/** Renders the required subject and academic period fields. */
export function ModuleFields({ initial }: { initial?: Pick<ModuleCard, 'subject' | 'semester' | 'year'> }) {
  return (
    <>
      <label className="block space-y-1 text-sm font-medium">
        Предмет
        <Input name="subject" defaultValue={initial?.subject} required maxLength={255} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1 text-sm font-medium">
          Семестр
          <select name="semester" className="block h-12 w-full rounded-md border border-[#d8ded5] bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-[#789364]"
            defaultValue={initial?.semester ?? ''} required>
            <option value="" disabled>Выберите семестр</option>
            <option value="1">1-й семестр</option>
            <option value="2">2-й семестр</option>
          </select>
        </label>
        <label className="block space-y-1 text-sm font-medium">
          Год
          <Input name="year" type="text" inputMode="numeric" pattern="[1-9][0-9]{3}" maxLength={4}
            defaultValue={initial?.year ?? ''} required />
        </label>
      </div>
    </>
  );
}

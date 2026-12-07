import { withSessionLock } from '@/lib/session-lock';

export interface LessonSummary { id: string; title: string; deadline: string | null }
export interface LessonDirectoryData { canManage: boolean; lessons: LessonSummary[] }
export interface LessonFile { id: string; name: string }
export interface Homework {
  id: string; studentName: string; answer: string; submittedAt: string;
  score: number | null; gradeComment: string | null; revision: number; files: LessonFile[];
}
export interface LessonDetails extends LessonSummary {
  description: string; files: LessonFile[]; canManage: boolean; canSubmit: boolean;
  submission: Homework | null; submissions: Homework[] | null;
}

/** Sends a lesson request using the current browser session. */
export async function lessonRequest<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await withSessionLock(() => fetch(path, { ...options, cache: 'no-store' }));
  if (!response.ok) {
    const data: { message?: unknown } | null = await response.json().catch(() => null);
    throw new Error(typeof data?.message === 'string' ? data.message : 'Не удалось выполнить запрос.');
  }
  return response.status === 204 ? undefined as T : response.json();
}

/** Formats a stored timestamp in the viewer's time zone. */
export function lessonDate(value: string) {
  return new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

/** Reads a lesson form and prepares its new files and attachment removals. */
export function lessonFormData(form: HTMLFormElement) {
  const data = new FormData(form);
  const files = data.getAll('files').filter(file => file instanceof File && file.name);
  if (files.length > 5 || files.some(file => file instanceof File && (file.size === 0 || file.size > 10 * 1024 * 1024))) {
    throw new Error('Выберите до пяти непустых файлов размером не более 10 МиБ каждый.');
  }
  data.delete('files');
  for (const file of files) data.append('files', file);
  data.set('removeFileIds', JSON.stringify(data.getAll('removed')));
  data.delete('removed');
  return data;
}

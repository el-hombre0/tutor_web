import { cookies } from 'next/headers';
import { requestWithSession } from '@/lib/auth-api';
import { allowSessionAction, apiUrl, readTokens, writeTokens } from '@/lib/server-session';

type Params = { params: Promise<{ path: string[] }> };

/** Reads lessons and streams authorized file downloads. */
export function GET(request: Request, context: Params) {
  return forward(request, context);
}

/** Creates a lesson. */
export function POST(request: Request, context: Params) {
  return forward(request, context);
}

/** Updates a lesson and its reference files. */
export function PATCH(request: Request, context: Params) {
  return forward(request, context);
}

/** Saves homework or its grade. */
export function PUT(request: Request, context: Params) {
  return forward(request, context);
}

async function forward(request: Request, context: Params): Promise<Response> {
  const { path } = await context.params;
  const target = lessonPath(path, request.method);
  if (!target) return failure(404, 'Страница не найдена.');
  if (request.method !== 'GET' && !await allowSessionAction()) return failure(403, 'Отправьте запрос со страницы сайта.');

  const options: RequestInit = { method: request.method };
  if (request.method !== 'GET') {
    const grading = target.endsWith('/grade');
    const length = Number(request.headers.get('content-length'));
    if (!Number.isSafeInteger(length) || length <= 0) return failure(411, 'Не удалось определить размер запроса.');
    if (length > (grading ? 8 * 1024 : 51 * 1024 * 1024)) {
      return failure(413, grading ? 'Превышен допустимый размер отзыва.' : 'Превышен допустимый размер файлов.');
    }
    try {
      if (grading) {
        options.headers = { 'Content-Type': 'application/json' };
        options.body = JSON.stringify(await request.json());
      } else {
        const form = await request.formData();
        form.set('fileNames', JSON.stringify(form.getAll('files').map(file => file instanceof File ? file.name : '')));
        options.body = form;
      }
    } catch {
      return failure(400, 'Не удалось прочитать данные формы.');
    }
  }

  const jar = await cookies();
  const result = await requestWithSession(apiUrl(), readTokens(jar), fetch, tokens => writeTokens(jar, tokens), target, options);
  if (result.kind === 'expired') return failure(401, 'Сессия истекла. Войдите в аккаунт.');
  if (result.kind === 'error') return failure(502, result.message);
  const headers = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  for (const name of ['Content-Type', 'Content-Disposition']) {
    const value = result.response.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(result.response.body, { status: result.response.status, headers });
}

function lessonPath(path: string[], method: string): string | undefined {
  const [moduleId, lessonId, section, objectId, action] = path;
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (!uuid.test(moduleId)) return;
  const root = `/modules/${moduleId}/lessons`;
  if (path.length === 1 && (method === 'GET' || method === 'POST')) return root;
  if (!uuid.test(lessonId)) return;
  const lesson = `${root}/${lessonId}`;
  if (path.length === 2 && (method === 'GET' || method === 'PATCH')) return lesson;
  if (path.length === 3 && method === 'PUT' && section === 'submission') return `${lesson}/submission`;
  if (!uuid.test(objectId)) return;
  if (path.length === 4 && method === 'GET' && section === 'files') return `${lesson}/files/${objectId}`;
  if (path.length === 5 && method === 'PUT' && section === 'submissions' && action === 'grade') {
    return `${lesson}/submissions/${objectId}/grade`;
  }
}

function failure(status: number, message: string) {
  return Response.json({ message }, { status, headers: { 'Cache-Control': 'no-store' } });
}

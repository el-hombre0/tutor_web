type AuthResult = { kind: 'pending' } | { kind: 'authenticated'; accessToken: string } | { kind: 'error'; message: string };
type Fetcher = (url: string, options: RequestInit) => Promise<Response>;

/** Sends credentials to the API and returns a sanitized result. */
export async function requestAuth(baseUrl: string, endpoint: 'login' | 'register', input: object, fetcher: Fetcher): Promise<AuthResult> {
  try {
    const response = await fetcher(`${baseUrl.replace(/\/$/, '')}/auth/${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) {
      if (response.status === 401) return { kind: 'error', message: 'Неверная почта или пароль либо аккаунт ещё не активирован.' };
      if (response.status === 409) return { kind: 'error', message: 'Этот адрес электронной почты уже зарегистрирован.' };
      if (response.status === 400) return { kind: 'error', message: endpoint === 'register' ? 'Проверьте данные формы и код приглашения.' : 'Проверьте почту и пароль.' };
      if (response.status === 429) return { kind: 'error', message: 'Слишком много попыток. Попробуйте снова через минуту.' };
      return { kind: 'error', message: 'Сервер временно недоступен. Попробуйте позже.' };
    }
    const data: unknown = await response.json();
    if (typeof data !== 'object' || data === null) throw new Error('Unexpected response');
    if (endpoint === 'register' && 'status' in data && data.status === 'pending') return { kind: 'pending' };
    if (endpoint === 'login' && 'accessToken' in data && typeof data.accessToken === 'string' && data.accessToken.length > 0 && data.accessToken.length < 4096) return { kind: 'authenticated', accessToken: data.accessToken };
  } catch { return { kind: 'error', message: 'Не удалось связаться с сервером. Попробуйте позже.' }; }
  return { kind: 'error', message: 'Сервер вернул неожиданный ответ. Попробуйте позже.' };
}

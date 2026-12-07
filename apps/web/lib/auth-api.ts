interface SessionTokens { accessToken: string; refreshToken: string }
type Authenticated = { kind: 'authenticated' } & SessionTokens;
type AuthError = { kind: 'error'; message: string };
type Expired = { kind: 'expired' };
type AuthResult = { kind: 'pending' } | Authenticated | AuthError | Expired;
type Fetcher = (url: string, options: RequestInit) => Promise<Response>;

function postAuth(baseUrl: string, endpoint: string, input: object, fetcher: Fetcher) {
  return fetcher(`${baseUrl.replace(/\/$/, '')}/auth/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
}

/** Sends credentials to the API and returns a sanitized result. */
export async function requestAuth(baseUrl: string, endpoint: 'login' | 'register' | 'refresh', input: object, fetcher: Fetcher): Promise<AuthResult> {
  try {
    const response = await postAuth(baseUrl, endpoint, input, fetcher);
    if (!response.ok) {
      if (response.status === 401 && endpoint === 'refresh') return { kind: 'expired' };
      if (response.status === 401) return { kind: 'error', message: 'Неверная почта или пароль либо аккаунт ещё не активирован.' };
      if (response.status === 409) return { kind: 'error', message: 'Этот адрес электронной почты уже зарегистрирован.' };
      if (response.status === 400) return { kind: 'error', message: endpoint === 'register' ? 'Проверьте данные формы и код приглашения.' : 'Проверьте почту и пароль.' };
      if (response.status === 429) return { kind: 'error', message: 'Слишком много попыток. Попробуйте снова через минуту.' };
      return { kind: 'error', message: 'Сервер временно недоступен. Попробуйте позже.' };
    }
    const data: unknown = await response.json();
    if (typeof data !== 'object' || data === null) throw new Error('Unexpected response');
    if (endpoint === 'register' && 'status' in data && data.status === 'pending') return { kind: 'pending' };
    if (endpoint !== 'register' && 'accessToken' in data && 'refreshToken' in data &&
      typeof data.accessToken === 'string' && data.accessToken.length < 4096 &&
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(data.accessToken) &&
      typeof data.refreshToken === 'string' && /^[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/.test(data.refreshToken)) {
      return { kind: 'authenticated', accessToken: data.accessToken, refreshToken: data.refreshToken };
    }
  } catch { return { kind: 'error', message: 'Не удалось связаться с сервером. Попробуйте позже.' }; }
  return { kind: 'error', message: 'Сервер вернул неожиданный ответ. Попробуйте позже.' };
}

/** Calls a protected API endpoint, rotating the session once on a 401. */
export async function requestWithSession(
  baseUrl: string,
  tokens: Partial<SessionTokens>,
  fetcher: Fetcher,
  storeRotation: (tokens: SessionTokens) => void,
  path: string,
  options?: RequestInit,
): Promise<{ kind: 'response'; response: Response } | Expired | AuthError> {
  function send(accessToken: string) {
    const headers = new Headers(options?.headers);
    headers.set('Authorization', `Bearer ${accessToken}`);
    return fetcher(`${baseUrl.replace(/\/$/, '')}${path}`, {
      ...options, headers, cache: 'no-store', signal: AbortSignal.timeout(10000),
    });
  }

  try {
    let response = tokens.accessToken ? await send(tokens.accessToken) : undefined;
    if (!response || response.status === 401) {
      if (!tokens.refreshToken) return { kind: 'expired' };
      const result = await requestAuth(baseUrl, 'refresh', { refreshToken: tokens.refreshToken }, fetcher);
      if (result.kind === 'error' || result.kind === 'expired') return result;
      if (result.kind !== 'authenticated') return { kind: 'error', message: 'Сервер вернул неожиданный ответ.' };
      storeRotation(result);
      response = await send(result.accessToken);
    }
    return response.status === 401 ? { kind: 'expired' } : { kind: 'response', response };
  } catch {
    return { kind: 'error', message: 'Не удалось связаться с сервером. Попробуйте позже.' };
  }
}

/** Loads the private account code and checks access to account tools using the current session. */
export async function requestAccount(
  baseUrl: string,
  tokens: Partial<SessionTokens>,
  fetcher: Fetcher,
  storeRotation: (tokens: SessionTokens) => void,
): Promise<{ kind: 'account'; code: string; canAccessUserRegistry: boolean; canAccessAudit: boolean; canAccessStudents: boolean; canAccessStudentModules: boolean; canAccessModules: boolean; canAccessGroups: boolean; canReviewRegistrations: boolean } | Expired | AuthError> {
  let accessToken = tokens.accessToken;
  const result = await requestWithSession(baseUrl, tokens, fetcher, (rotated) => {
    accessToken = rotated.accessToken;
    storeRotation(rotated);
  }, '/auth/me/code');
  if (result.kind !== 'response') return result;
  const { response } = result;
  if (response.status === 429) return { kind: 'error', message: 'Слишком много запросов. Попробуйте через минуту.' };
  if (response.ok) {
    const data: unknown = await response.json().catch(() => null);
    if (data && typeof data === 'object' && 'code' in data && typeof data.code === 'string' && /^[A-F0-9]{32}$/.test(data.code)) {
      async function canAccess(path: string) {
        const access = await requestWithSession(baseUrl, { accessToken }, fetcher, storeRotation, path, { method: 'HEAD' });
        return access.kind === 'response' && access.response.ok;
      }
      const [canAccessUserRegistry, canAccessAudit, canAccessStudents, canAccessStudentModules, canAccessModules, canAccessGroups, canReviewRegistrations] = await Promise.all([
        canAccess('/users'), canAccess('/audit'), canAccess('/students'), canAccess('/students/modules/access'),
        canAccess('/modules'), canAccess('/classes'), canAccess('/registration-requests'),
      ]);
      return { kind: 'account', code: data.code, canAccessUserRegistry, canAccessAudit, canAccessStudents, canAccessStudentModules, canAccessModules, canAccessGroups, canReviewRegistrations };
    }
  }
  return { kind: 'error', message: 'Не удалось получить данные аккаунта. Попробуйте позже.' };
}

/** Revokes the current session before the browser credentials are cleared. */
export async function requestLogout(baseUrl: string, refreshToken: string, fetcher: Fetcher): Promise<{ kind: 'logged-out' } | AuthError> {
  try {
    const response = await postAuth(baseUrl, 'logout', { refreshToken }, fetcher);
    if (response.status === 204) return { kind: 'logged-out' };
    if (response.status === 401) return { kind: 'error', message: 'Сессия изменилась. Повторите выход.' };
  } catch {
    // Keep the cookies available for a retry if revocation could not be confirmed.
  }
  return { kind: 'error', message: 'Не удалось завершить сеанс. Попробуйте позже.' };
}

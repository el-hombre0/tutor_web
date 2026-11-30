'use server';

import { cookies, headers } from 'next/headers';
import { requestAccount, requestAuth, requestLogout } from '@/lib/auth-api';
import { isSessionOriginAllowed } from '@/lib/session-origin';

interface RegistrationInput { email: string; password: string; fullName: string; role: 'student' | 'parent'; code: string; consent: boolean }
interface LoginInput { email: string; password: string }
type ActionResult = { kind: 'pending' | 'authenticated' } | { kind: 'error'; message: string };

/** Submits an invitation-based registration to the API. */
export async function registerAction(input: RegistrationInput): Promise<ActionResult> {
  const result = await requestAuth(apiUrl(), 'register', input, fetch);
  if (result.kind !== 'pending' && result.kind !== 'error') return { kind: 'error', message: 'Сервер вернул неожиданный ответ.' };
  return result;
}

/** Authenticates a user and stores both tokens in HTTP-only cookies. */
export async function loginAction(input: LoginInput): Promise<ActionResult> {
  if (!await allowSessionAction()) return rejectedOrigin();
  const result = await requestAuth(apiUrl(), 'login', input, fetch);
  if (result.kind === 'authenticated') {
    writeTokens(await cookies(), result);
    return { kind: 'authenticated' };
  }
  if (result.kind !== 'error') return { kind: 'error', message: 'Сервер вернул неожиданный ответ.' };
  return result;
}

/** Returns the private account code and refreshes cookies when required. */
export async function accountAction() {
  if (!await allowSessionAction()) return rejectedOrigin();
  const jar = await cookies();
  return requestAccount(apiUrl(), {
    accessToken: jar.get(tokenCookieName('access'))?.value,
    refreshToken: jar.get(tokenCookieName('refresh'))?.value,
  }, fetch, (tokens) => writeTokens(jar, tokens));
}

/** Revokes the active browser session and expires its cookies. */
export async function logoutAction() {
  if (!await allowSessionAction()) return rejectedOrigin();
  const jar = await cookies();
  const refreshToken = jar.get(tokenCookieName('refresh'))?.value;
  const result = refreshToken
    ? await requestLogout(apiUrl(), refreshToken, fetch)
    : { kind: 'logged-out' as const };
  if (result.kind === 'logged-out') {
    jar.set(tokenCookieName('access'), '', cookieOptions(0));
    jar.set(tokenCookieName('refresh'), '', cookieOptions(0));
  }
  return result;
}

function apiUrl() {
  return process.env.API_URL ?? 'http://127.0.0.1:3001';
}

async function allowSessionAction() {
  const request = await headers();
  return isSessionOriginAllowed(request.get('origin'), request.get('host'), process.env.NODE_ENV === 'production');
}

function rejectedOrigin() {
  return { kind: 'error' as const, message: 'Запрос должен быть отправлен со страницы сайта.' };
}

function tokenCookieName(token: 'access' | 'refresh') {
  const prefix = process.env.NODE_ENV === 'production' ? '__Host-' : '';
  return `${prefix}${token}_token`;
}

function cookieOptions(maxAge: number) {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/', maxAge };
}

function writeTokens(jar: Awaited<ReturnType<typeof cookies>>, tokens: { accessToken: string; refreshToken: string }) {
  jar.set(tokenCookieName('access'), tokens.accessToken, cookieOptions(15 * 60));
  jar.set(tokenCookieName('refresh'), tokens.refreshToken, cookieOptions(30 * 24 * 60 * 60));
}

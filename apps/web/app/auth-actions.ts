'use server';

import { cookies } from 'next/headers';
import { requestAuth } from '@/lib/auth-api';

interface RegistrationInput { email: string; password: string; fullName: string; role: 'student' | 'parent'; code: string; consent: boolean }
interface LoginInput { email: string; password: string }
type ActionResult = { kind: 'pending' | 'authenticated' } | { kind: 'error'; message: string };

/** Submits an invitation-based registration to the API. */
export async function registerAction(input: RegistrationInput): Promise<ActionResult> {
  const result = await requestAuth(process.env.API_URL ?? 'http://127.0.0.1:3001', 'register', input, fetch);
  if (result.kind === 'authenticated') return { kind: 'error', message: 'Сервер вернул неожиданный ответ.' };
  return result;
}

/** Authenticates a user and stores the access token in an HTTP-only cookie. */
export async function loginAction(input: LoginInput): Promise<ActionResult> {
  const result = await requestAuth(process.env.API_URL ?? 'http://127.0.0.1:3001', 'login', input, fetch);
  if (result.kind === 'authenticated') {
    (await cookies()).set('access_token', result.accessToken, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 900 });
    return { kind: 'authenticated' };
  }
  if (result.kind === 'pending') return { kind: 'error', message: 'Сервер вернул неожиданный ответ.' };
  return result;
}

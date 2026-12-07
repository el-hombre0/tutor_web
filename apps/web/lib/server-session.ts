import { cookies, headers } from 'next/headers';
import { isSessionOriginAllowed } from './session-origin';

/** Reads the session cookies for a server-side request. */
export function readTokens(jar: Awaited<ReturnType<typeof cookies>>) {
  return {
    accessToken: jar.get(tokenCookieName('access'))?.value,
    refreshToken: jar.get(tokenCookieName('refresh'))?.value,
  };
}

/** Returns the configured backend URL. */
export function apiUrl() {
  return process.env.API_URL ?? 'http://127.0.0.1:3001';
}

/** Checks the browser origin for an authenticated mutation. */
export async function allowSessionAction() {
  const request = await headers();
  return isSessionOriginAllowed(request.get('origin'), request.get('host'), process.env.NODE_ENV === 'production');
}

/** Returns the environment-specific name of a session cookie. */
export function tokenCookieName(token: 'access' | 'refresh') {
  const prefix = process.env.NODE_ENV === 'production' ? '__Host-' : '';
  return `${prefix}${token}_token`;
}

/** Returns the settings for an HTTP-only session cookie. */
export function cookieOptions(maxAge: number) {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/', maxAge };
}

/** Stores the rotated session in HTTP-only cookies. */
export function writeTokens(jar: Awaited<ReturnType<typeof cookies>>, tokens: { accessToken: string; refreshToken: string }) {
  jar.set(tokenCookieName('access'), tokens.accessToken, cookieOptions(15 * 60));
  jar.set(tokenCookieName('refresh'), tokens.refreshToken, cookieOptions(30 * 24 * 60 * 60));
}

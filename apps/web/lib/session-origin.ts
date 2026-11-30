/** Checks the exact browser origin before a cookie-backed action runs. */
export function isSessionOriginAllowed(origin: string | null, host: string | null, secure: boolean): boolean {
  return Boolean(host && origin === `${secure ? 'https' : 'http'}://${host}`);
}

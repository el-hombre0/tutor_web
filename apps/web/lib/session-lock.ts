/** Coordinates cookie-changing actions among tabs where Web Locks is available. */
export async function withSessionLock<T>(action: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request('tutor-session', action) : action();
}

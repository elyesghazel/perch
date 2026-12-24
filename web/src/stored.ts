/** A value kept in this browser, through its reader; `fallback` when storage
 * is blocked or the reader throws. */
export function readStored<T>(key: string, read: (raw: string | null) => T, fallback: T): T {
  try {
    return read(localStorage.getItem(key));
  } catch {
    return fallback;
  }
}

// Reading the daemon's answers: `{ok, error}` replies come inside `Ok`; a
// refused request is `Err`.
import type { ReplyResult } from "./protocol";

export function unwrap<T>(result: ReplyResult): { value: T } | { error: string } {
  if ("Err" in result) return { error: result.Err };
  const value = result.Ok as { ok?: boolean; error?: string };
  if (value?.ok !== true) return { error: value?.error ?? "perch did not answer" };
  return { value: result.Ok as T };
}

/** The error, or null when the reply says ok. */
export function failure(result: ReplyResult): string | null {
  const reply = unwrap(result);
  return "error" in reply ? reply.error : null;
}

/** The body, or the error as a string. */
export function okBody<T>(reply: ReplyResult): T | string {
  if ("Err" in reply) return reply.Err;
  const body = reply.Ok as { ok?: boolean; error?: string } | null;
  return body?.ok ? body as T : body?.error ?? "Request failed";
}

/** The error of a daemon answer, or null unless it says it did not go through. */
export function outcome(result: ReplyResult): string | null {
  if ("Err" in result) return result.Err;
  const body = result.Ok as { ok?: boolean; error?: string } | null;
  return body?.ok === false ? (body.error ?? "failed") : null;
}

// Which replies mean a setting was kept, for the "Saved" note (#109).

import type { ReplyResult, Request } from "./protocol";

const SAVES = new Set([
  "appearance_set", "provider_set", "provider_account_add", "mcp_set", "mcp_remove", "skill_set", "notify_kinds",
  "remote_set", "revoke", "dictation_remove", "profile_save", "profile_delete", "settings_set",
]);

/** Whether a request changes a setting. */
export function isSave(req: Request): boolean {
  return req.op === "memory" ? req.action !== "list" && req.action !== "scan" : SAVES.has(req.op);
}

export function savesSetting(req: Request, reply: ReplyResult): boolean {
  if (!isSave(req)) return false;
  return "Ok" in reply && (reply.Ok as { ok?: boolean } | null)?.ok === true;
}

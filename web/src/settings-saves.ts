// Which replies mean a setting was kept, for the "Saved" note (#109).

import type { ReplyResult, Request } from "./protocol";

const SAVES = new Set([
  "appearance_set", "provider_set", "provider_account_add", "mcp_set", "mcp_remove", "skill_set", "notify_kinds",
  "remote_set", "revoke", "dictation_remove",
]);

export function savesSetting(req: Request, reply: ReplyResult): boolean {
  const memory = req.op === "memory" && req.action !== "list";
  if (!memory && !SAVES.has(req.op)) return false;
  return "Ok" in reply && (reply.Ok as { ok?: boolean } | null)?.ok === true;
}

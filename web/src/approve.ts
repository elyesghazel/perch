// Approve / Deny on a terminal pane press Enter / Esc in it. That answers an
// agent CLI's prompt, but on a plain shell Enter runs whatever is half-typed
// on the command line (#132). So they are offered only while the daemon says
// an agent in the pane's foreground is asking; a daemon too old to say so
// gets Open and the reply box only.

import type { PaneMeta } from "./protocol";

export function terminalApproves(pane: Pick<PaneMeta, "agent" | "ring" | "asking">): boolean {
  return !pane.agent && pane.ring?.kind === "attention" && pane.asking === true;
}

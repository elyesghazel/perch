// Side chats (#234): `/side` in the composer, and what "Send to thread" puts
// into the parent's draft. Kept free of imports (but types) so node can test
// it as is.
import type { SlashCommand } from "./completions.ts";

/** The perch command listed next to the agent's own. */
export const SIDE_COMMAND: SlashCommand = {
  name: "side",
  description: "Ask a side question with this thread's context, without disturbing it",
  hint: "question",
};

/** The agent's commands with `/side` among them, once and never replacing an
 * agent command of the same name. A list the daemon did not give still offers it. */
export function withSideCommand(list: SlashCommand[] | null): SlashCommand[] {
  const commands = list ?? [];
  return commands.some((c) => c.name === SIDE_COMMAND.name) ? commands : [...commands, SIDE_COMMAND];
}

/** `/side` or `/side <question>`: the question ("" when there is none), else
 * null. Only the whole message counts, so `/sidebar` stays the agent's. */
export function parseSide(text: string): { question: string } | null {
  const match = /^\/side(?:\s+([\s\S]*))?$/.exec(text.trim());
  return match ? { question: (match[1] ?? "").trim() } : null;
}

/** The parent's draft after "Send to thread": the answer is added under what
 * is typed already, as a quote, and nothing is sent. */
export function draftWithAnswer(draft: string, answer: string): string {
  const quoted = answer
    .trim()
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
  const head = draft.trim() === "" ? "" : `${draft.replace(/\s+$/, "")}\n\n`;
  return `${head}From a side chat:\n${quoted}\n`;
}

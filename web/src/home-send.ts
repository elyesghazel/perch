import { ComposerDrafts } from "./composer-drafts.ts";

/** What was typed in New task and not sent yet. It stays when the view
 * changes and when a start fails, and goes once the task has started: Home
 * can be gone by then, so no effect of its own could clear it. */
export const unsentTask = new ComposerDrafts();

export interface HomeModeChoice {
  mode: string;
  provider: string;
  cwd: string | null;
}

/** The mode the next start uses. A safe mode picked before the folder is
 * kept when a folder is picked (#105); Bypass holds only for the provider
 * and folder its confirm named. */
export function modeForHome(choice: HomeModeChoice | null, provider: string, cwd: string | null): string | null {
  if (!choice || choice.provider !== provider) return null;
  if (choice.mode === "bypassPermissions") return cwd !== null && choice.cwd === cwd ? choice.mode : null;
  return choice.mode;
}

/** The mode a start sends: the pick, else the saved default (#137), never
 * for a continued thread (`continuing`), else null for the preset's. The
 * daemon never applies the default itself, so a start runs in exactly the
 * mode the chip showed. */
export function startHomeMode(
  picked: string | null,
  provider: string,
  continuing: boolean,
  defaults: Record<string, string | null> | undefined,
): string | null {
  if (picked) return picked;
  return (!continuing && defaults?.[provider]) || null;
}

/** Whether two pushed `default_modes` say the same. */
export function sameModes(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

/** The mode the home chip shows: what the start sends, else Ask. */
export function shownHomeMode(
  picked: string | null,
  provider: string,
  continuing: boolean,
  defaults: Record<string, string | null> | undefined,
): string {
  return startHomeMode(picked, provider, continuing, defaults) ?? "default";
}

/** The pick after the folder changes: one made before any folder is kept
 * (#105); moving from one folder to another starts over, so neither Auto
 * nor a Bypass confirmed for one folder follows to the next. */
export function choiceAfterFolder(
  choice: HomeModeChoice | null,
  from: string | null,
  to: string,
): HomeModeChoice | null {
  if (from !== null && from !== to) return null;
  return choice;
}

type HomeSendAction =
  | { kind: "disabled" }
  | { kind: "pick-folder" }
  | { kind: "send"; cwd: string | null; prompt: string };

/** `chat`: the user picked No folder (#111), so the daemon makes one. */
/** `files`: files are attached (#181), which make a prompt on their own. */
export function homeSendAction(
  text: string,
  folder: string | null,
  blocked: boolean,
  chat = false,
  files = false,
): HomeSendAction {
  const prompt = text.trim();
  if ((!prompt && !files) || blocked) return { kind: "disabled" };
  if (chat) return { kind: "send", cwd: null, prompt };
  if (!folder) return { kind: "pick-folder" };
  return { kind: "send", cwd: folder, prompt };
}

export type FolderChoice =
  | { kind: "chat" }
  | { kind: "path"; path: string }
  | { kind: "recent"; path: string; branch: string | null }
  /** A folder the daemon listed for what is typed (#75). */
  | { kind: "dir"; path: string; hidden: boolean };

/** The folder list (#111): No folder first, then a typed full path, then the
 * recent folders that match what is typed, then the folders the daemon
 * listed for it (#75). Enter picks the first. */
export function folderChoices(
  recent: { path: string; branch: string | null }[],
  typed: string,
  noFolder = true,
  listed: { path: string; hidden: boolean }[] = [],
): FolderChoice[] {
  const query = typed.trim().toLowerCase();
  const out: FolderChoice[] = [];
  if (noFolder && (!query || "no folder".includes(query) || "chat".includes(query))) out.push({ kind: "chat" });
  if (query.startsWith("/") && !recent.some((f) => f.path.toLowerCase() === query)) {
    out.push({ kind: "path", path: typed.trim() });
  }
  for (const f of recent) {
    if (!query || f.path.toLowerCase().includes(query)) out.push({ kind: "recent", path: f.path, branch: f.branch });
  }
  const taken = new Set(out.flatMap((c) => (c.kind === "chat" ? [] : [c.path.toLowerCase()])));
  for (const d of listed) {
    // A folder already offered, or the one typed in full, is not offered twice.
    if (taken.has(d.path.toLowerCase()) || d.path.toLowerCase() === query) continue;
    taken.add(d.path.toLowerCase());
    out.push({ kind: "dir", path: d.path, hidden: d.hidden });
  }
  return out;
}

/** Whether a start used the attached files up (#181): it did when it went
 * through, or when the thread started and only its prompt failed. Files the
 * daemon could not place keep their ids and can be sent again. */
export function homeFilesUsed(error: string | null): boolean {
  return error === null || error.startsWith("the new thread started, but its prompt");
}

export function homeStartError(error: string): string {
  if (error === "an agent pane needs a folder to run in: give it one, or start it from a pane that has one") {
    return "Choose a folder for the agent, then send again.";
  }
  if (error.endsWith(" is not a folder; the agent was not started")) {
    return "The selected folder is unavailable. Choose an existing folder on the connected machine and send again.";
  }
  return error;
}

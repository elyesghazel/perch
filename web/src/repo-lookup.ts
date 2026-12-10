// The watcher form's repository field (#74): what the daemon's `repo_suggest`
// and `repo_check` answer, and the plain logic that decides when to ask.

export interface RepoSuggestion {
  repo: string;
  /** "remote": a folder perch has open; "github": the server's account. */
  source: "remote" | "github";
  private: boolean | null;
}

export interface Suggestions {
  repos: RepoSuggestion[];
  /** Whether the server's `gh` list is there: ok, signed_out, missing, unavailable. */
  gh: string;
}

export interface RepoCheck {
  repo: string;
  /** False when the server could not look (no sign-in, no network). */
  checked: boolean;
  found: boolean;
  readable: boolean;
  private?: boolean;
  reason?: string;
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** The same pattern the daemon needs before it runs anything with the name. */
export function validRepo(text: string): boolean {
  const [owner, name, ...rest] = text.split("/");
  if (rest.length || name === undefined) return false;
  const part = (s: string) => s.length > 0 && s.length <= 100 && !/^[-.]/.test(s) && /^[A-Za-z0-9._-]+$/.test(s);
  return part(owner) && part(name);
}

/** What is typed, as something worth asking suggestions for. */
export function suggestQuery(typed: string): string | null {
  const text = typed.trim();
  return text.length <= 100 && /^[A-Za-z0-9._/-]*$/.test(text) ? text : null;
}

export function suggestionsOf(value: unknown): Suggestions | null {
  const o = obj(value);
  if (!Array.isArray(o.repos)) return null;
  const repos = o.repos.flatMap((item): RepoSuggestion[] => {
    const e = obj(item);
    const repo = str(e.repo);
    if (!repo || !validRepo(repo)) return [];
    return [{ repo, source: e.source === "remote" ? "remote" : "github", private: typeof e.private === "boolean" ? e.private : null }];
  });
  return { repos, gh: str(o.gh) ?? "ok" };
}

export function checkOf(value: unknown): RepoCheck | null {
  const o = obj(value);
  const repo = str(o.repo);
  if (!repo || typeof o.found !== "boolean") return null;
  return {
    repo,
    checked: o.checked !== false,
    found: o.found,
    readable: o.readable === true,
    private: typeof o.private === "boolean" ? o.private : undefined,
    reason: str(o.reason) ?? undefined,
  };
}

/** The check as a tone and a line: green when found and readable, red with
 * the reason when not, neutral when the server could not look. */
export function checkLine(check: RepoCheck): { tone: "done" | "bad" | "pause"; text: string } {
  if (check.found && check.readable) return { tone: "done", text: check.private ? "Found, private, readable" : "Found, readable" };
  if (!check.checked) return { tone: "pause", text: check.reason ?? "Not checked" };
  return { tone: "bad", text: check.reason ?? "Not found" };
}

/** Suggestions that fit what is typed, without the one already typed in full. */
export function shownSuggestions(all: RepoSuggestion[], typed: string, max = 6): RepoSuggestion[] {
  const text = typed.trim().toLowerCase();
  return all.filter((s) => s.repo.toLowerCase() !== text && s.repo.toLowerCase().includes(text)).slice(0, max);
}

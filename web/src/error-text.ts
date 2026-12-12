// What a failed action says (#107): what happened is the toast's title, why
// and what to do come from here in plain words, and the daemon's own text
// stays behind "Details".

/** The second line of an error toast, and the raw text for Details. */
export interface ErrorCopy {
  body: string;
  details?: string;
}

/** Daemon errors by what they mean, first match wins. Each says why, then
 *  what to do. */
const RULES: readonly [RegExp, string][] = [
  [/not connected|connection (?:was )?(?:lost|closed)|socket|disconnected|reconnect/i,
    "perch isn't connected right now. Wait until it is back, then try again."],
  [/timed? ?out|took too long|time limit/i,
    "It took too long, so it was stopped. Try again in a moment."],
  [/clipboard|paste command/i,
    "This browser doesn't let perch use the clipboard here. Use the system Copy or Paste command instead."],
  [/not a (?:git )?repo|not a git|no git repo|outside (?:a|the) repo/i,
    "The folder isn't a git repository, so perch can't make a worktree there. Pick a folder inside a repository."],
  [/not a valid branch name/i,
    "Git doesn't accept that branch name. Use letters, digits, dashes and slashes, without spaces."],
  [/changed (?:since|while|before)|has changed|another thread|revision|\brev\b|reload|no longer available|no longer waiting/i,
    "It changed in the meantime. Look at it again, then retry."],
  [/restore the archived|is archived/i,
    "The thread is archived. Restore it from the archive first."],
  [/wait for the thread to finish|putting it aside|still running|is busy/i,
    "The thread is still working. Wait until it finishes, or stop it first."],
  [/stays available in the sidebar/i,
    "Home can't be put aside. It always stays in the sidebar."],
  [/not running|exited|didn'?t start|did not start|isn'?t running/i,
    "The agent isn't running. Resume the thread, then try again."],
  [/already exists|exists already/i,
    "Something with that name is there already. Pick another name."],
  [/is not a folder|no such file|not found|does not exist|doesn'?t exist|missing or moved|is gone|no longer exists/i,
    "perch can't find it on the server any more. Check the path, or pick it again."],
  [/too many|at most|holds \d+|limit/i,
    "perch's limit for this is reached. Remove one, then try again."],
  [/too long|longer than|too large|exceeds|over \d+ bytes/i,
    "It's longer than perch accepts. Shorten it, then try again."],
  [/\bempty\b|needs a prompt|type a word|^write a/i,
    "Something it needs is empty. Fill it in, then try again."],
  [/permission denied|not allowed|forbidden|unauthori[sz]ed|access denied|EACCES/i,
    "The server doesn't let perch do that. Check the folder's permissions on the server."],
  [/api key|signed in|sign in|log ?in|not authenticated|credentials/i,
    "The account isn't signed in. Sign in again in Settings, Accounts."],
  [/unknown (?:op|request|command)|unsupported|not supported|doesn'?t support|does not support|this \S+ version/i,
    "This server or agent can't do that yet. Update perch or the agent, then try again."],
  [/network|unreachable|ECONN|ENOTFOUND|dns|fetch failed/i,
    "The server couldn't reach the network. Check its connection, then try again."],
];

const FALLBACK = "The server couldn't finish it. Try again, or open Details for what it said.";

/** The plain words for `raw`, a daemon error, with `raw` kept as details. */
export function explain(raw: string | null | undefined): ErrorCopy {
  const said = (raw ?? "").trim();
  if (!said) return { body: "perch didn't say why. Try again." };
  const rule = RULES.find(([test]) => test.test(said));
  return { body: rule ? rule[1] : FALLBACK, details: said };
}

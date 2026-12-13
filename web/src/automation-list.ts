// One list of automations (the Automations redesign): a schedule is an
// automation that starts at a time, a watcher one that starts on an event (or
// at a time, for a watcher on a timer). Both daemon stores stay as they are;
// this reads them into one shape for the cards, the dense list and Ctrl K.

import type { IconName } from "./icons.tsx";
import type { RunStatus, ScheduleMeta, WatcherItem, WatcherMeta, WatcherSource } from "./protocol.ts";

export type Trigger = "time" | "event";
/** The status ring: working, waiting for you, last run fine or failed, idle,
 * or paused (dashed). */
export type Ring = "work" | "need" | "ok" | "bad" | "idle" | "off";
export type Tone = "work" | "need" | "ok" | "bad" | "idle";

export interface Automation {
  /** "s3" for schedule 3, "w2" for watcher 2. */
  key: string;
  kind: "schedule" | "watcher";
  id: number;
  rev: number;
  trigger: Trigger;
  name: string;
  /** What it does, in one sentence made from its settings. */
  sentence: string;
  /** What starts it: a clock, an issue, CI, a file, mail, a webhook. */
  icon: IconName;
  ring: Ring;
  enabled: boolean;
  cwd: string;
  preset: string;
  mode?: string | null;
  /** "Next", "Checks" or "Waits", and its value. */
  nextLabel: string;
  next: string;
  /** The next run as Unix ms, when there is one. */
  nextMs?: number;
  last?: { at: number; text: string; tone: Tone; spin?: boolean };
  counts: { working: number; waiting: number; ignored: number };
  /** "Run now" or "Check now"; none for a webhook or remote task. */
  run?: "Run now" | "Check now";
}

const DAY = 24 * 60 * 60 * 1000;

/** The last part of a folder path, for "harbor · claude-work". */
export function folderName(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() || path;
}

function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** A time near now as people say it: "14:01", "tomorrow 07:30", "Fri 16:00",
 * "last night 02:04" stays "02:04"; further away the date. */
export function nearTime(ms: number, now = Date.now()): string {
  const time = new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((dayStart(ms) - dayStart(now)) / DAY);
  if (days === 0) return time;
  if (days === 1) return `tomorrow ${time}`;
  if (days === -1) return `yesterday ${time}`;
  if (Math.abs(days) < 7) return `${new Date(ms).toLocaleDateString([], { weekday: "short" })} ${time}`;
  return new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Seconds as "30 s", "2 min", "1 h". */
export function every(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600} h`;
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} s`;
}

const DAY_NAMES = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
const pad = (n: string) => n.padStart(2, "0");

function list(words: string[]): string {
  return words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0] ?? "";
}

/** A cron line in words: "every weekday at 08:00", "Mondays at 07:00",
 * "every 15 minutes"; an unusual one as itself. */
export function cronWords(cron: string): string {
  const f = cron.trim().split(/\s+/);
  if (cron.trim() === "@hourly" || cron.trim() === "0 * * * *") return "every hour";
  if (f.length !== 5) return `on "${cron.trim()}"`;
  const [min, hour, dom, mon, dow] = f;
  const step = /^\*\/(\d+)$/;
  if (step.test(min) && hour === "*" && dom === "*" && mon === "*" && dow === "*") return `every ${step.exec(min)![1]} minutes`;
  if (/^\d+$/.test(min) && step.test(hour) && dom === "*" && mon === "*" && dow === "*") return `every ${step.exec(hour)![1]} hours`;
  if (!/^\d+$/.test(min) || !/^\d+$/.test(hour) || mon !== "*") return `on "${cron.trim()}"`;
  const at = `${pad(hour)}:${pad(min)}`;
  if (dom === "*" && dow === "*") return `every day at ${at}`;
  if (dom === "*" && dow === "1-5") return `every weekday at ${at}`;
  if (dom === "*" && (dow === "0,6" || dow === "6,0")) return `every weekend day at ${at}`;
  if (dom === "*" && /^[0-7](,[0-7])*$/.test(dow)) return `${list(dow.split(",").map((d) => DAY_NAMES[Number(d) % 7]))} at ${at}`;
  if (/^\d+$/.test(dom) && dow === "*") {
    const n = Number(dom);
    const th = n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th";
    return `on the ${n}${th} of each month at ${at}`;
  }
  return `on "${cron.trim()}"`;
}

/** A schedule's timing in words: "every weekday at 08:00", "once, 2027-12-20
 * at 09:00". */
export function timingWords(spec: Pick<ScheduleMeta, "cron" | "once">, done = false): string {
  if (spec.once) {
    const [date, time] = spec.once.split("T");
    return `${done ? "ran once" : "once"}, ${date} at ${time}`;
  }
  return cronWords(spec.cron);
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** A prompt's first sentence, without template fields, for a card. */
export function promptLine(prompt: string, max = 140): string {
  const text = prompt
    .split("\n")
    .filter((line) => !/\{\{\w+\}\}/.test(line))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const first = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text;
  const line = first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
  return line.replace(/[.!?]$/, "");
}

/** What starts a watcher, as a clause: "an issue labeled bug is opened in
 * org/harbor". */
function eventClause(source: WatcherSource, labels: string[]): string {
  switch (source.type) {
    case "github_issues":
      return `an issue${labels.length ? ` labeled ${list(labels)}` : ""} is opened in ${source.repo || "a repository"}`;
    case "github_review_comments":
      return `a review comment lands on a PR in ${source.repo || "a repository"}`;
    case "github_ci":
      return `a CI run fails in ${source.repo || "a repository"}`;
    case "mail":
      return `mail arrives in ${folderName(source.dir) || "a Maildir"}`;
    case "files":
      return `a new file${source.pattern ? ` matching ${source.pattern}` : ""} lands in ${folderName(source.dir) || "a folder"}`;
    case "webhook":
      return "its webhook is called";
    case "mcp":
      return "a remote task comes in";
    case "schedule":
      return cronWords(source.cron);
  }
}

export function watcherIcon(source: WatcherSource): IconName {
  switch (source.type) {
    case "github_issues":
      return "needCircle";
    case "github_review_comments":
      return "chat";
    case "github_ci":
      return "branch";
    case "files":
      return "file";
    case "mail":
      return "inbox";
    case "schedule":
      return "clock";
    case "mcp":
      return "globe";
    case "webhook":
      return "link";
  }
}

const RESULT_WORDS = { none: "", notify: " and tells you", comment: " and posts a comment", pr: " and opens a PR" } as const;
/** What a prompt already says it ends with, so the sentence doesn't say it twice. */
const RESULT_SAID = { none: /$^/, notify: /\b(tell|notify|let) (me|you)\b/i, comment: /\bcomment\b/i, pr: /\b(PR|pull request)\b/i } as const;

function resultWords(kind: keyof typeof RESULT_WORDS, prompt: string): string {
  return RESULT_SAID[kind].test(prompt) ? "" : RESULT_WORDS[kind];
}

/** A schedule in one sentence: "Every weekday at 08:00 in harbor: summarise
 * the open pull requests." */
export function scheduleSentence(s: ScheduleMeta, thread?: string): string {
  const where = s.thread ? ` in the thread ${thread ?? "it was made for"}` : s.cwd ? ` in ${folderName(s.cwd)}` : "";
  const what = promptLine(s.prompt);
  return `${cap(timingWords(s, s.done))}${where}${what ? `: ${what[0].toLowerCase()}${what.slice(1)}` : ""}.`;
}

/** A watcher in one sentence: "When an issue labeled bug is opened in
 * org/harbor by you or mara-k: fix it and open a PR. Asks before starting." */
export function watcherSentence(w: WatcherMeta): string {
  const by = w.filter.authors.length && w.source.type !== "mail" ? ` by ${list(w.filter.authors)}`
    : w.filter.authors.length ? ` from ${list(w.filter.authors)}` : "";
  const what = promptLine(w.action.prompt);
  const start = w.source.type === "schedule" ? cap(cronWords(w.source.cron)) : `When ${eventClause(w.source, w.filter.labels)}${by}`;
  const where = w.source.type === "schedule" || w.source.type === "webhook" || w.source.type === "mcp" ? (w.action.cwd ? ` in ${folderName(w.action.cwd)}` : "") : "";
  const action = what ? `: ${what[0].toLowerCase()}${what.slice(1)}${resultWords(w.result.kind, what)}` : "";
  return `${start}${where}${action}.${w.gate === "ask" ? " Asks before starting." : ""}`;
}

const RUN_TONE: Record<RunStatus, Tone> = {
  running: "work",
  needs_you: "need",
  done: "ok",
  failed: "bad",
  limit: "idle",
  skipped: "idle",
};

const ITEM_TONE: Record<WatcherItem["status"], Tone> = {
  pending: "need",
  review: "need",
  needs_you: "need",
  queued: "work",
  starting: "work",
  running: "work",
  finishing: "work",
  publishing: "work",
  done: "ok",
  failed: "bad",
  rejected: "idle",
};

const RUN_WORD: Record<RunStatus, string> = {
  running: "working",
  needs_you: "needs you",
  done: "done",
  failed: "failed",
  limit: "usage limit",
  skipped: "skipped",
};

export function fromSchedule(s: ScheduleMeta, now: number, thread?: string): Automation {
  const run = s.runs[0];
  const tone = run ? RUN_TONE[run.status] : undefined;
  return {
    key: `s${s.id}`,
    kind: "schedule",
    id: s.id,
    rev: s.rev ?? 0,
    trigger: "time",
    name: s.name,
    sentence: scheduleSentence(s, thread),
    icon: "clock",
    ring: !s.enabled ? "off" : tone ?? "idle",
    enabled: s.enabled,
    cwd: s.cwd,
    preset: s.preset,
    mode: s.permission_mode,
    nextLabel: "Next",
    next: s.done ? "ran once" : !s.enabled ? "paused" : s.next_run !== undefined ? nearTime(s.next_run, now) : "no next run",
    nextMs: s.enabled && !s.done ? s.next_run : undefined,
    last: run && {
      at: run.started_ms,
      text: run.reason ?? run.summary ?? RUN_WORD[run.status],
      tone: RUN_TONE[run.status],
      spin: run.status === "running",
    },
    counts: { working: s.runs.filter((r) => r.status === "running").length, waiting: s.runs.filter((r) => r.status === "needs_you").length, ignored: 0 },
    run: "Run now",
  };
}

const WORKING: WatcherItem["status"][] = ["queued", "starting", "running", "finishing", "publishing"];
const WAITING: WatcherItem["status"][] = ["pending", "review", "needs_you"];

export function fromWatcher(w: WatcherMeta): Automation {
  const latest = w.items.reduce<WatcherItem | undefined>((a, b) => (!a || b.created_ms > a.created_ms ? b : a), undefined);
  const working = w.items.filter((i) => WORKING.includes(i.status)).length;
  const waiting = w.items.filter((i) => WAITING.includes(i.status)).length;
  const polls = "repo" in w.source || w.source.type === "mail" || w.source.type === "files";
  const ring: Ring = !w.enabled ? "off" : waiting ? "need" : working ? "work" : w.error ? "bad" : latest ? ITEM_TONE[latest.status] : "idle";
  const [nextLabel, next] = !w.enabled ? ["Next", "paused"]
    : w.source.type === "schedule" ? ["Next", cronWords(w.source.cron)]
      : polls ? ["Checks", w.interval_secs ? `every ${every(w.interval_secs)}` : "on its own"]
        : ["Waits", w.source.type === "webhook" ? "for its webhook" : "for a task"];
  return {
    key: `w${w.id}`,
    kind: "watcher",
    id: w.id,
    rev: w.rev,
    trigger: w.source.type === "schedule" ? "time" : "event",
    name: w.name,
    sentence: watcherSentence(w),
    icon: watcherIcon(w.source),
    ring,
    enabled: w.enabled,
    cwd: w.action.cwd,
    preset: w.action.preset,
    mode: w.permission_mode,
    nextLabel,
    next,
    last: w.error
      ? { at: w.last_poll ?? 0, text: `Check failed: ${w.error}`, tone: "bad" }
      : latest && {
        at: latest.created_ms,
        text: [latest.title, latest.reason].filter(Boolean).join(" · "),
        tone: ITEM_TONE[latest.status],
        spin: WORKING.includes(latest.status),
      },
    counts: { working, waiting, ignored: w.ignored },
    run: polls ? "Check now" : undefined,
  };
}

/** Every schedule and watcher as one list, in the order they were made
 * within each kind: timed ones first. */
export function automations(
  schedules: readonly ScheduleMeta[] | null,
  watchers: readonly WatcherMeta[] | null,
  now = Date.now(),
  threadName: (agent: string) => string | undefined = () => undefined,
): Automation[] {
  return [
    ...(schedules ?? []).map((s) => fromSchedule(s, now, s.thread ? threadName(s.thread) : undefined)),
    ...(watchers ?? []).map(fromWatcher),
  ];
}

export type TriggerFilter = "all" | Trigger;

/** How many of each trigger, for the segmented filter. */
export function triggerCounts(list: readonly Automation[]): Record<TriggerFilter, number> {
  return {
    all: list.length,
    time: list.filter((a) => a.trigger === "time").length,
    event: list.filter((a) => a.trigger === "event").length,
  };
}

/** The ones a trigger tab and the text filter keep: every word of the text in
 * the name, the sentence, the folder or the agent preset. */
export function filterAutomations(list: readonly Automation[], trigger: TriggerFilter, text: string): Automation[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((a) => {
    if (trigger !== "all" && a.trigger !== trigger) return false;
    const hay = `${a.name} ${a.sentence} ${folderName(a.cwd)} ${a.preset}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Cards up to CARDS_MAX automations, the dense list past it; a choice made
 * with the Cards / List switch wins. */
export const CARDS_MAX = 8;
export type Layout = "cards" | "list";
export function layoutFor(count: number, chosen: Layout | null): Layout {
  return chosen ?? (count > CARDS_MAX ? "list" : "cards");
}

/** The page's summary: "6 automations, 5 on · 1 waiting for you · next run
 * 02:00". */
export function summaryLine(list: readonly Automation[], now = Date.now()): string {
  if (!list.length) return "None yet";
  const on = list.filter((a) => a.enabled).length;
  const waiting = list.reduce((n, a) => n + a.counts.waiting, 0);
  const next = list.flatMap((a) => (a.nextMs !== undefined ? [a.nextMs] : [])).sort((a, b) => a - b)[0];
  return [
    `${list.length} ${list.length === 1 ? "automation" : "automations"}, ${on} on`,
    waiting ? `${waiting} waiting for you` : "",
    next !== undefined ? `next run ${nearTime(next, now)}` : "",
  ].filter(Boolean).join(" · ");
}

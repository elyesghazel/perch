// One list of automations (screen 10): a schedule starts a thread at a set
// time, a watcher when something happens (or at a time, for a watcher on a
// timer). Both daemon stores stay as they are; this reads them into one shape
// for the rows of the Automations page, its filter and runs, and Ctrl K.

import type { IconName } from "./icons.tsx";
import type { PaneId, RunMeta, RunStatus, ScheduleMeta, WatcherItem, WatcherMeta, WatcherSource } from "./protocol.ts";

export type Trigger = "time" | "event";
/** A state colour of the kit (`StatusTone`). */
export type Tone = "work" | "need" | "done" | "bad" | "pause";

/** How a run or item went, as a status word with its icon. */
export interface Outcome {
  tone: Tone;
  icon: IconName;
  word: string;
  spin?: boolean;
}

/** The last run of a row: its outcome and the line it shows. */
export interface LastLine {
  outcome: Outcome;
  text: string;
  /** More about it, for the tooltip (why it failed). */
  title?: string;
}

export interface Automation {
  /** "s3" for schedule 3, "w2" for watcher 2. */
  key: string;
  kind: "schedule" | "watcher";
  id: number;
  rev: number;
  trigger: Trigger;
  name: string;
  /** What starts it: a clock, GitHub, a file, mail, a webhook. */
  icon: IconName;
  enabled: boolean;
  cwd: string;
  preset: string;
  mode?: string | null;
  /** What starts it and what it does, in one short line: "Every day at
   * 02:00", "CI fails on org/harbor · opens a PR". */
  line: string;
  /** "Next", "Checks" or "Waits", and its value, for Ctrl K. */
  nextLabel: string;
  next: string;
  /** The next run as Unix ms, when there is one. */
  nextMs?: number;
  /** The row's first state line: "Next 02:00", "Checks every 2 min". */
  nextLine: string;
  /** The row's second: the last run, or `never` when there was none. */
  last: LastLine | null;
  never: string;
  /** Paused: the row is dimmed and its last run reads neutral. */
  dim: boolean;
  counts: { working: number; waiting: number };
  /** "Run now" or "Check now"; none for a webhook or remote task. */
  run?: "Run now" | "Check now";
}

const DAY = 24 * 60 * 60 * 1000;

/** The last part of a folder path, for "harbor · Sonnet 5.5". */
export function folderName(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() || path;
}

/** The last two parts of a path: "notes/incidents". */
function shortPath(path: string): string {
  return path.replace(/\/+$/, "").split("/").slice(-2).join("/") || path;
}

function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** A time near now as people say it: "14:01", "tomorrow 07:30", "Fri 16:00";
 * further away the date. */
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

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** A cron line as a row says it: "Every day at 02:00", "Weekdays at 07:30",
 * "Fridays at 16:00". */
function cronLine(cron: string): string {
  return cap(cronWords(cron).replace(/^every weekday at/, "weekdays at"));
}

/** A schedule's timing in one line: the cron line, or "Once, 2027-12-20 at
 * 09:00". */
export function scheduleLine(s: Pick<ScheduleMeta, "cron" | "once" | "done">): string {
  if (!s.once) return cronLine(s.cron);
  const [date, time] = s.once.split("T");
  return `${s.done ? "Ran once" : "Once"}, ${date} at ${time}`;
}

const RESULT_WORDS = { none: "", notify: "tells you", comment: "comments", pr: "opens a PR" } as const;

/** What starts a watcher and what it ends with: "CI fails on org/harbor ·
 * opens a PR", "Issues labelled bug on org/api · comments · asks first". */
export function watcherLine(w: Pick<WatcherMeta, "source" | "filter" | "result" | "gate">): string {
  const { source } = w;
  const start = (() => {
    switch (source.type) {
      case "github_issues":
        return w.filter.labels.length ? `Issues labelled ${w.filter.labels.join(", ")} on ${source.repo}` : `New issues on ${source.repo}`;
      case "github_review_comments":
        return `Review comments on ${source.repo}`;
      case "github_ci":
        return `CI fails on ${source.repo}`;
      case "mail":
        return `Mail in ${folderName(source.dir)}`;
      case "files":
        return `New files in ${shortPath(source.dir)}/${source.pattern || "*"}`;
      case "webhook":
        return "Its webhook is called";
      case "mcp":
        return "A remote task comes in";
      case "schedule":
        return cronLine(source.cron);
    }
  })();
  return [start, RESULT_WORDS[w.result.kind], w.gate === "ask" ? "asks first" : ""].filter(Boolean).join(" · ");
}

export function watcherIcon(source: WatcherSource): IconName {
  switch (source.type) {
    case "github_issues":
    case "github_review_comments":
    case "github_ci":
      return "github";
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

export const runOutcome: Record<RunStatus, Outcome> = {
  running: { tone: "work", icon: "arc", word: "running", spin: true },
  needs_you: { tone: "need", icon: "needCircle", word: "needs you" },
  done: { tone: "done", icon: "doneCircle", word: "Done" },
  failed: { tone: "bad", icon: "failCircle", word: "Failed" },
  limit: { tone: "pause", icon: "pauseCircle", word: "Usage limit" },
  skipped: { tone: "pause", icon: "pauseCircle", word: "Skipped" },
};

export const itemOutcome: Record<WatcherItem["status"], Outcome> = {
  pending: { tone: "need", icon: "needCircle", word: "needs you" },
  review: { tone: "need", icon: "needCircle", word: "ready to publish" },
  needs_you: { tone: "need", icon: "needCircle", word: "needs you" },
  queued: { tone: "work", icon: "arc", word: "queued", spin: true },
  starting: { tone: "work", icon: "arc", word: "starting", spin: true },
  running: { tone: "work", icon: "arc", word: "running", spin: true },
  finishing: { tone: "work", icon: "arc", word: "finishing", spin: true },
  publishing: { tone: "work", icon: "arc", word: "publishing", spin: true },
  done: { tone: "done", icon: "doneCircle", word: "done" },
  failed: { tone: "bad", icon: "failCircle", word: "failed" },
  rejected: { tone: "pause", icon: "pauseCircle", word: "rejected" },
};

/** A paused automation's last run reads neutral: the row is not live. */
const PAUSED: Outcome = { tone: "pause", icon: "pauseCircle", word: "paused" };

/** A schedule's last run as its row says it: "Done 02:04", "Fired 13:12 ·
 * running", "Failed 07:31". */
function lastRun(run: RunMeta | undefined, now: number): LastLine | null {
  if (!run) return null;
  const at = nearTime(run.started_ms, now);
  const outcome = runOutcome[run.status];
  const text = run.status === "running" || run.status === "needs_you" ? `Fired ${at} · ${outcome.word}` : `${outcome.word} ${at}`;
  return { outcome, text, title: run.reason };
}

const paused = (last: LastLine | null, dim: boolean) => (last && dim ? { ...last, outcome: PAUSED } : last);

export function fromSchedule(s: ScheduleMeta, now: number): Automation {
  const dim = !s.enabled;
  return {
    key: `s${s.id}`,
    kind: "schedule",
    id: s.id,
    rev: s.rev ?? 0,
    trigger: "time",
    name: s.name,
    icon: "clock",
    enabled: s.enabled,
    cwd: s.cwd,
    preset: s.preset,
    mode: s.permission_mode,
    line: scheduleLine(s),
    nextLabel: "Next",
    next: s.done ? "ran once" : !s.enabled ? "paused" : s.next_run !== undefined ? nearTime(s.next_run, now) : "no next run",
    nextMs: s.enabled && !s.done ? s.next_run : undefined,
    nextLine: s.done ? "Ran once" : !s.enabled ? "Paused" : s.next_run !== undefined ? `Next ${nearTime(s.next_run, now)}` : "No next run",
    last: paused(lastRun(s.runs[0], now), dim),
    never: "Never ran",
    dim,
    counts: { working: s.runs.filter((r) => r.status === "running").length, waiting: s.runs.filter((r) => r.status === "needs_you").length },
    run: "Run now",
  };
}

const WORKING: WatcherItem["status"][] = ["queued", "starting", "running", "finishing", "publishing"];
const WAITING: WatcherItem["status"][] = ["pending", "review", "needs_you"];

/** Whether a watcher looks for new events itself (and has Check now). */
export function polls(source: WatcherSource): boolean {
  return "repo" in source || source.type === "mail" || source.type === "files";
}

export function fromWatcher(w: WatcherMeta, now: number = Date.now()): Automation {
  const latest = w.items.reduce<WatcherItem | undefined>((a, b) => (!a || b.created_ms > a.created_ms ? b : a), undefined);
  const checks = polls(w.source);
  const dim = !w.enabled;
  const [nextLabel, next] = !w.enabled ? ["Next", "paused"]
    : w.source.type === "schedule" ? ["Next", cronWords(w.source.cron)]
      : checks ? ["Checks", w.interval_secs ? `every ${every(w.interval_secs)}` : "on its own"]
        : ["Waits", w.source.type === "webhook" ? "for its webhook" : "for a task"];
  const nextLine = !w.enabled ? "Paused"
    : w.source.type === "schedule" ? cronLine(w.source.cron)
      : checks ? (w.interval_secs ? `Checks every ${every(w.interval_secs)}` : w.last_poll ? `Checked ${nearTime(w.last_poll, now)}` : "Checks soon")
        : w.source.type === "webhook" ? "Waits for its webhook" : "Waits for a task";
  const last: LastLine | null = w.error
    ? { outcome: { tone: "bad", icon: "failCircle", word: "failed" }, text: "Check failed", title: w.error }
    : latest ? { outcome: itemOutcome[latest.status], text: `Fired ${nearTime(latest.created_ms, now)} · ${itemOutcome[latest.status].word}` } : null;
  return {
    key: `w${w.id}`,
    kind: "watcher",
    id: w.id,
    rev: w.rev,
    trigger: w.source.type === "schedule" ? "time" : "event",
    name: w.name,
    icon: watcherIcon(w.source),
    enabled: w.enabled,
    cwd: w.action.cwd,
    preset: w.action.preset,
    mode: w.permission_mode,
    line: watcherLine(w),
    nextLabel,
    next,
    nextLine,
    last: paused(last, dim),
    never: "Nothing yet",
    dim,
    counts: { working: w.items.filter((i) => WORKING.includes(i.status)).length, waiting: w.items.filter((i) => WAITING.includes(i.status)).length },
    run: checks ? "Check now" : undefined,
  };
}

/** Every schedule and watcher as one list: schedules first, each kind in the
 * order they were made. */
export function automations(
  schedules: readonly ScheduleMeta[] | null,
  watchers: readonly WatcherMeta[] | null,
  now = Date.now(),
): Automation[] {
  return [...(schedules ?? []).map((s) => fromSchedule(s, now)), ...(watchers ?? []).map((w) => fromWatcher(w, now))];
}

export type Kind = "all" | "schedule" | "watcher";

/** How many of each kind, for the All / Schedules / Watchers filter. */
export function kindCounts(schedules: readonly unknown[] | null, watchers: readonly unknown[] | null): Record<Kind, number> {
  const s = schedules?.length ?? 0;
  const w = watchers?.length ?? 0;
  return { all: s + w, schedule: s, watcher: w };
}

/** Whether the filter shows automations of `kind`. */
export function shows(filter: Kind, kind: "schedule" | "watcher"): boolean {
  return filter === "all" || filter === kind;
}

/** One run of the last day, for Recent runs. */
export interface RecentRun {
  key: string;
  at: number;
  name: string;
  /** What happened: why it stopped, the agent's last words, the item. */
  text: string;
  outcome: Outcome;
  pane?: PaneId;
}

/** Every schedule run and watcher item of the last day, newest first, at
 * most `max`. */
export function recentRuns(
  schedules: readonly ScheduleMeta[] | null,
  watchers: readonly WatcherMeta[] | null,
  now = Date.now(),
  max = 8,
): RecentRun[] {
  const runs: RecentRun[] = [
    ...(schedules ?? []).flatMap((s) => s.runs.filter((r) => now - r.started_ms < DAY).map((r) => ({
      key: `r${r.id}`,
      at: r.started_ms,
      name: s.name,
      text: (r.status === "failed" && r.reason ? `Failed · ${r.reason}` : r.reason) ?? r.summary ?? (r.status === "running" ? "working" : runOutcome[r.status].word),
      outcome: runOutcome[r.status],
      pane: r.pane,
    }))),
    ...(watchers ?? []).flatMap((w) => w.items.filter((i) => now - i.created_ms < DAY).map((i) => ({
      key: `i${i.id}`,
      at: i.created_ms,
      name: w.name,
      text: [i.title, i.status === "done" ? "" : itemOutcome[i.status].word, i.reason].filter(Boolean).join(" · "),
      outcome: itemOutcome[i.status],
      pane: i.pane,
    }))),
  ];
  return runs.sort((a, b) => b.at - a.at).slice(0, max);
}

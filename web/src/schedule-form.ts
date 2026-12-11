// What the schedule form turns into, apart from the screen (#183): a timing
// (repeat on a cron expression, or once at a local date and time) and a
// target (a new agent, or an existing thread), checked before anything is
// sent. The daemon checks again.

import type { ScheduleSpec } from "./protocol";
import { parseTime, TIME_ERROR } from "./time.ts";

export type When = "daily" | "weekdays" | "hourly" | "cron";
export type Timing = "repeat" | "once";
export type Target = "agent" | "thread";

/** Read a cron expression back as one of the form's presets. */
export function parseWhen(cron: string): { when: When; time: string } {
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5)$/.exec(cron.trim());
  if (daily) {
    const time = `${daily[2].padStart(2, "0")}:${daily[1].padStart(2, "0")}`;
    return { when: daily[3] === "*" ? "daily" : "weekdays", time };
  }
  if (cron.trim() === "0 * * * *" || cron.trim() === "@hourly") return { when: "hourly", time: "09:00" };
  return { when: "cron", time: "09:00" };
}

export function buildCron(when: When, time: string, cron: string): string {
  const [h, m] = time.split(":").map((n) => Number.parseInt(n, 10));
  switch (when) {
    case "daily":
      return `${m} ${h} * * *`;
    case "weekdays":
      return `${m} ${h} * * 1-5`;
    case "hourly":
      return "0 * * * *";
    case "cron":
      return cron.trim();
  }
}

/** The date and time halves of a `once` value, "" for each when there is none. */
export function splitOnce(once: string | undefined): { date: string; time: string } {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(once ?? "");
  return m ? { date: m[1], time: m[2] } : { date: "", time: "09:00" };
}

/** `now` as the local YYYY-MM-DDTHH:MM the daemon reads (its own zone: the
 * browser's is the one a person means when it is the same machine). */
export function localStamp(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}T${p(now.getHours())}:${p(now.getMinutes())}`;
}

export interface FormState {
  id?: number;
  rev?: number;
  name: string;
  timing: Timing;
  when: When;
  time: string;
  cron: string;
  date: string;
  onceTime: string;
  target: Target;
  /** The thread's agent id when `target` is "thread". */
  thread: string;
  preset: string;
  cwd: string;
  prompt: string;
  enabled: boolean;
}

export function initialForm(spec: ScheduleSpec, firstPreset: string): FormState {
  const parsed = parseWhen(spec.cron);
  const once = splitOnce(spec.once);
  return {
    id: spec.id,
    rev: spec.rev,
    name: spec.name,
    timing: spec.once ? "once" : "repeat",
    when: parsed.when,
    time: parsed.time,
    cron: spec.cron,
    date: once.date,
    onceTime: once.time,
    target: spec.thread ? "thread" : "agent",
    thread: spec.thread ?? "",
    preset: spec.preset || firstPreset,
    cwd: spec.cwd,
    prompt: spec.prompt,
    enabled: spec.enabled,
  };
}

/** The spec to send, or what is wrong with the form. A past once-time is
 * refused here too, so the person sees it before the round trip. */
export function buildSpec(f: FormState, now: Date): ScheduleSpec | string {
  const spec: ScheduleSpec = {
    id: f.id,
    rev: f.rev,
    name: f.name,
    cron: "",
    preset: f.preset,
    prompt: f.prompt,
    cwd: f.target === "thread" ? "" : f.cwd,
    enabled: f.enabled,
  };
  if (f.target === "thread") {
    if (!f.thread) return "Pick the thread the prompt goes to.";
    spec.thread = f.thread;
  }
  if (f.timing === "once") {
    const time = parseTime(f.onceTime);
    if (!f.date) return "Pick a date.";
    if (!time) return TIME_ERROR;
    const once = `${f.date}T${time}`;
    if (once <= localStamp(now)) return `${f.date} ${time} is already in the past. Pick a time ahead.`;
    spec.once = once;
    return spec;
  }
  if ((f.when === "daily" || f.when === "weekdays") && !parseTime(f.time)) return TIME_ERROR;
  spec.cron = buildCron(f.when, f.time, f.cron);
  return spec;
}

/** A schedule's timing for people. */
export function describeCron(cron: string): string {
  const { when, time } = parseWhen(cron);
  if (when === "daily") return `Daily at ${time}`;
  if (when === "weekdays") return `Weekdays at ${time}`;
  if (when === "hourly") return "Hourly";
  return cron;
}

export function describeTiming(spec: Pick<ScheduleSpec, "cron" | "once">, done = false): string {
  if (!spec.once) return describeCron(spec.cron);
  const { date, time } = splitOnce(spec.once);
  return `${done ? "Ran once" : "Once"} ${date} ${time}`;
}

export interface ThreadChoice {
  agent: string;
  label: string;
  /** The title alone, without the state. */
  name?: string;
  /** Not open: only listed so a schedule pointing at it can name it. */
  state?: "archived" | "gone";
}

/** The threads a schedule can point at: open, not archived, not a helper
 * profile's session. Each of `current` (the threads schedules already point
 * at) is listed too when it is archived or gone, with its state, so a row
 * reads "(archived)" and an edit shows what the schedule points at. */
export function threadChoices(
  panes: Iterable<{ title: string; agent?: { id: string; archived?: boolean; profile?: unknown } | null }>,
  current: string | readonly string[] = [],
): ThreadChoice[] {
  const want = new Set(typeof current === "string" ? [current] : current);
  const out: ThreadChoice[] = [];
  for (const p of panes) {
    const a = p.agent;
    if (!a || a.profile) continue;
    if (a.archived) {
      if (want.has(a.id)) out.push({ agent: a.id, label: `${p.title} (archived)`, name: p.title, state: "archived" });
      continue;
    }
    out.push({ agent: a.id, label: p.title });
  }
  for (const id of want) {
    if (id && !out.some((t) => t.agent === id)) out.push({ agent: id, label: "A thread that is gone", name: "Unknown thread", state: "gone" });
  }
  return out;
}

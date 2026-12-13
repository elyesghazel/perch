// "Describe an automation" (the Automations redesign): one sentence read
// back as an automation that starts at a time or on an event. Fixed rules, no
// model and no network: times, weekdays, "every morning", "when CI fails",
// "when an issue labeled bug". The person checks every field of the draft it
// opens, so a guess here only saves typing.

import type { ScheduleSpec, WatcherSource, WatcherSpec } from "./protocol.ts";
import { localStamp } from "./schedule-form.ts";

export type TriggerKind = "time" | "event";
export type EventKind = "github_issues" | "github_review_comments" | "github_ci" | "mail" | "files" | "webhook";

/** A folder perch already knows (a thread's or an automation's), by its last
 * path part: "in harbor" finds /home/me/projects/harbor. */
export interface KnownFolder {
  name: string;
  path: string;
}

export interface Reading {
  text: string;
  trigger: TriggerKind | null;
  /** A repeating time trigger: five cron fields. */
  cron?: string;
  /** A one-time trigger: the local YYYY-MM-DDTHH:MM. */
  once?: string;
  /** The time in words: "every weekday at 08:00". */
  when?: string;
  event?: EventKind;
  /** An issue label: "labeled bug". */
  label?: string;
  /** A folder the sentence names. */
  folder?: KnownFolder;
  agent?: "claude" | "codex";
  result?: "pr" | "comment" | "notify";
  /** "Ask me first" (true) or "on its own" (false); unsaid: undefined. */
  asks?: boolean;
  /** What to do, without the trigger: the prompt of the draft. */
  action: string;
  /** A short name for the draft. */
  name: string;
  /** A trigger and something to do: a rule, not a question. */
  rule: boolean;
}

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const SHORT_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_WORD = String.raw`(sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(?:day)?s?`;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (h: number, m: number) => `${pad(h)}:${pad(m)}`;

function dayIndex(word: string): number {
  const w = word.toLowerCase().slice(0, 3);
  return SHORT_DAYS.indexOf(w);
}

/** "at 8", "at 8:30", "at 08:00", "8pm", "at 9.15 am", "noon", "midnight". */
function timeOfDay(lower: string): { h: number; m: number; said: string } | null {
  const named = /\b(noon|midday|midnight)\b/.exec(lower);
  const re = /\b(?:at\s+)?(\d{1,2})(?:[:.h](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?![\d/-])/g;
  for (let m; (m = re.exec(lower)); ) {
    const said = m[0];
    const hasAt = /^at\s/.test(said);
    const meridiem = m[3]?.replace(/\./g, "");
    // A bare number is a time only with "at", minutes or am/pm ("3 tests" is not).
    if (!hasAt && m[2] === undefined && !meridiem) continue;
    // "the 1st", "20 dec": a date, not a time.
    if (/^\s*(st|nd|rd|th)\b/.test(lower.slice(m.index + said.length)) && !hasAt) continue;
    if (new RegExp(String.raw`^\s*(${MONTHS.join("|")})`).test(lower.slice(m.index + said.length)) && !hasAt) continue;
    let h = Number(m[1]);
    const min = m[2] === undefined ? 0 : Number(m[2]);
    if (meridiem === "pm" && h < 12) h += 12;
    if (meridiem === "am" && h === 12) h = 0;
    if (h > 23 || min > 59) continue;
    return { h, m: min, said };
  }
  if (named) return { h: named[1] === "midnight" ? 0 : 12, m: 0, said: named[0] };
  return null;
}

/** A part of the day said instead of a time: "every morning". */
function partOfDay(lower: string): { h: number; m: number } | null {
  if (/\bmornings?\b/.test(lower)) return { h: 8, m: 0 };
  if (/\bevenings?\b/.test(lower)) return { h: 18, m: 0 };
  if (/\b(nights?|nightly|overnight)\b/.test(lower)) return { h: 2, m: 0 };
  if (/\bafternoons?\b/.test(lower)) return { h: 14, m: 0 };
  return null;
}

/** The days a sentence repeats on: "every monday", "mondays and thursdays",
 * "on fridays". */
function repeatDays(lower: string): number[] {
  const out = new Set<number>();
  const plural = new RegExp(String.raw`\b(sun|mon|tues|wednes|thurs|fri|satur)days\b`, "g");
  for (const m of lower.matchAll(plural)) out.add(dayIndex(m[1]));
  const every = new RegExp(String.raw`\b(?:every|each)\s+((?:${DAY_WORD}(?:\s*(?:,|and|&)\s*)?)+)`, "g");
  for (const m of lower.matchAll(every)) {
    for (const d of m[1].matchAll(new RegExp(DAY_WORD, "g"))) out.add(dayIndex(d[1]));
  }
  return [...out].filter((d) => d >= 0).sort((a, b) => a - b);
}

/** The next date on or after `now` that is weekday `day`, as a Date at 00:00. */
function nextDay(now: Date, day: number): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setDate(d.getDate() + ((day - d.getDay() + 7) % 7));
  return d;
}

const dateStamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** A one-time date: "today", "tomorrow", "on friday", "20 dec", "dec 20",
 * "2027-01-15". */
function onceDate(lower: string, now: Date): Date | null {
  if (/\btoday\b|\btonight\b/.test(lower)) return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (/\btomorrow\b/.test(lower)) return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(lower);
  if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const month = MONTHS.join("|");
  const dm = new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(${month})[a-z]*\b`).exec(lower);
  const md = new RegExp(String.raw`\b(${month})[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b`).exec(lower);
  if (dm || md) {
    const day = Number(dm ? dm[1] : md![2]);
    const mon = MONTHS.indexOf((dm ? dm[2] : md![1]).slice(0, 3));
    const d = new Date(now.getFullYear(), mon, day);
    if (d.getTime() < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) d.setFullYear(d.getFullYear() + 1);
    return d;
  }
  const single = new RegExp(String.raw`\b(?:on|this|next|by)?\s*(sun|mon|tue|wed|thu|fri|sat)[a-z]*day\b`).exec(lower);
  if (single) return nextDay(now, dayIndex(single[1]));
  return null;
}

interface Timing {
  cron?: string;
  once?: string;
  when: string;
  /** Where the timing words are, to cut them out of the action. */
  words: RegExp[];
}

function weekdayList(days: number[]): string {
  const names = days.map((d) => `${DAYS[d][0].toUpperCase()}${DAYS[d].slice(1)}s`);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
}

/** The time trigger a sentence names, if any. */
function readTiming(lower: string, now: Date): Timing | null {
  const time = timeOfDay(lower);
  const part = partOfDay(lower);
  const at = time ?? part;
  const clock = at ? hhmm(at.h, at.m) : "09:00";
  const [h, m] = at ? [at.h, at.m] : [9, 0];
  // Only the words that said the time are cut: "3 failing tests" stays.
  const timeWords = time ? [new RegExp(String.raw`\b${escape(time.said)}`, "g")] : [];

  const minutes = /\bevery\s+(\d{1,2})\s*(?:min|mins|minutes)\b/.exec(lower);
  if (minutes && Number(minutes[1]) > 0 && Number(minutes[1]) < 60) {
    return { cron: `*/${Number(minutes[1])} * * * *`, when: `every ${Number(minutes[1])} minutes`, words: [/\bevery\s+\d{1,2}\s*(?:min|mins|minutes)\b/g] };
  }
  const hours = /\bevery\s+(\d{1,2})\s*(?:h|hours?)\b/.exec(lower);
  if (hours && Number(hours[1]) > 1 && Number(hours[1]) < 24) {
    return { cron: `0 */${Number(hours[1])} * * *`, when: `every ${Number(hours[1])} hours`, words: [/\bevery\s+\d{1,2}\s*(?:h|hours?)\b/g] };
  }
  if (/\b(every hour|hourly|each hour)\b/.test(lower)) {
    return { cron: "0 * * * *", when: "every hour", words: [/\b(every hour|hourly|each hour)\b/g] };
  }
  if (/\b(every weekday|weekdays|each weekday|on weekdays|every workday|workdays)\b/.test(lower)) {
    return { cron: `${m} ${h} * * 1-5`, when: `every weekday at ${clock}`, words: [/\b(?:on\s+)?(every weekday|weekdays|each weekday|every workday|workdays)\b/g, /\b(?:in the |every )?(morning|evening|night|afternoon)s?\b/g, ...timeWords] };
  }
  if (/\b(every weekend|weekends|on weekends)\b/.test(lower)) {
    return { cron: `${m} ${h} * * 0,6`, when: `every weekend day at ${clock}`, words: [/\b(?:on\s+)?(every weekend|weekends)\b/g, ...timeWords] };
  }
  const days = repeatDays(lower);
  if (days.length) {
    return {
      cron: `${m} ${h} * * ${days.join(",")}`,
      when: `${weekdayList(days)} at ${clock}`,
      words: [new RegExp(String.raw`\b(?:on\s+)?(?:every|each)?\s*(?:${DAY_WORD}(?:\s*(?:,|and|&)\s*)?)+`, "g"), ...timeWords],
    };
  }
  if (/\b(every week|weekly|each week)\b/.test(lower)) {
    return { cron: `${m} ${h} * * 1`, when: `Mondays at ${clock}`, words: [/\b(every week|weekly|each week)\b/g, ...timeWords] };
  }
  const monthDay = /\bon the (\d{1,2})(?:st|nd|rd|th)\b/.exec(lower);
  if (/\b(every month|monthly|each month)\b/.test(lower) || (monthDay && Number(monthDay[1]) <= 28)) {
    const day = monthDay ? Number(monthDay[1]) : 1;
    return { cron: `${m} ${h} ${day} * *`, when: `on the ${day}${day === 1 ? "st" : day === 2 ? "nd" : day === 3 ? "rd" : "th"} of each month at ${clock}`, words: [/\b(every month|monthly|each month)\b/g, /\bon the \d{1,2}(?:st|nd|rd|th)\b/g, ...timeWords] };
  }
  if (/\b(every day|daily|each day|every morning|every evening|every night|nightly|each morning|each night|each evening|every afternoon)\b/.test(lower)) {
    return { cron: `${m} ${h} * * *`, when: `every day at ${clock}`, words: [/\b(every day|daily|each day|nightly)\b/g, /\b(?:every|each|in the)\s+(morning|evening|night|afternoon)\b/g, ...timeWords] };
  }
  const inN = /\bin\s+(\d{1,3})\s*(minutes?|mins?|hours?|h)\b/.exec(lower);
  if (inN) {
    const ms = Number(inN[1]) * (inN[2].startsWith("h") ? 3600_000 : 60_000);
    const at = new Date(now.getTime() + ms);
    return { once: localStamp(at), when: `once, ${dateStamp(at)} at ${hhmm(at.getHours(), at.getMinutes())}`, words: [/\bin\s+\d{1,3}\s*(minutes?|mins?|hours?|h)\b/g] };
  }
  const date = onceDate(lower, now);
  if (date && (at || /\b(today|tomorrow|tonight)\b/.test(lower) || /\b(remind|on)\b/.test(lower))) {
    const stamp = `${dateStamp(date)}T${clock}`;
    // A time already gone today means the same time next week (a weekday) or
    // tomorrow ("at 8" with today).
    const once = stamp <= localStamp(now) ? `${dateStamp(new Date(date.getFullYear(), date.getMonth(), date.getDate() + (/day\b/.test(lower) && !/today/.test(lower) ? 7 : 1)))}T${clock}` : stamp;
    return {
      once,
      when: `once, ${once.slice(0, 10)} at ${clock}`,
      words: [
        /\b(today|tomorrow|tonight)\b/g,
        /\b\d{4}-\d{2}-\d{2}\b/g,
        new RegExp(String.raw`\b(?:on\s+)?\d{1,2}(?:st|nd|rd|th)?\s+(?:${MONTHS.join("|")})[a-z]*\b`, "g"),
        new RegExp(String.raw`\b(?:on\s+)?(?:${MONTHS.join("|")})[a-z]*\s+\d{1,2}(?:st|nd|rd|th)?\b`, "g"),
        /\b(?:on|this|next|by)?\s*(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*day\b/g,
        ...timeWords,
      ],
    };
  }
  if (time && /\b(?:at|every)\b/.test(lower) && /\bevery\b|\beach\b/.test(lower)) {
    return { cron: `${m} ${h} * * *`, when: `every day at ${clock}`, words: [/\b(every|each)\b/g, ...timeWords] };
  }
  return null;
}

interface EventRead {
  event: EventKind;
  label?: string;
  /** The "when ..." clause, cut out of the action. */
  words: RegExp[];
}

/** The event a sentence names, if any. */
function readEvent(lower: string): EventRead | null {
  const clause = [/\b(?:when(?:ever)?|if|once|as soon as)\b[^,.;]*(?:[,.;]|\bthen\b)/g];
  if (/\breview comments?\b|\bcomments? on (?:my|a|the) (?:pr|pull request)\b/.test(lower)) return { event: "github_review_comments", words: clause };
  if (/\b(ci|build|builds|workflow|pipeline|checks?)\b[^.]*\b(fails?|failed|failing|breaks?|broke|red)\b|\b(failed|failing|broken|red) (ci|build|workflow|pipeline)\b/.test(lower)) {
    return { event: "github_ci", words: clause };
  }
  if (/\bissues?\b/.test(lower)) {
    const said = /\b(?:labell?ed|label|tagged)\s+["'`]?([\w.:/-]+)/.exec(lower) ?? /\bthe\s+["'`]?([\w.:/-]+)["'`]?\s+label\b/.exec(lower);
    // "bug issues": a label said as an adjective, for the common ones only.
    const adjective = /\b(bugs?|security|docs|documentation|feature|enhancement|regression)\s+issues?\b/.exec(lower);
    return { event: "github_issues", label: said?.[1] ?? adjective?.[1].replace(/^bugs$/, "bug"), words: clause };
  }
  if (/\bwebhook\b/.test(lower)) return { event: "webhook", words: clause };
  if (/\b(files?|pdfs?|folder|lands? in|dropped in|appears? in)\b/.test(lower) && !/\b(e-?mails?|mail)\b/.test(lower) && /\b(when(?:ever)?|if|new|lands?|appears?|arrives?)\b/.test(lower)) {
    return { event: "files", words: clause };
  }
  if (/\b(e-?mails?|mail|inbox)\b/.test(lower)) return { event: "mail", words: clause };
  return null;
}

/** The folder a sentence names: "in harbor", "on ~/projects/harbor",
 * "/srv/app". */
function readFolder(text: string, folders: readonly KnownFolder[]): KnownFolder | undefined {
  const words = text.split(/\s+/).map((w) => w.replace(/^["'`(]+|["'`),.;:!?]+$/g, ""));
  for (const w of words) {
    if (w.startsWith("/") && w.length > 1) {
      const known = folders.find((f) => f.path === w.replace(/\/+$/, ""));
      return known ?? { name: w.replace(/\/+$/, "").split("/").pop() || w, path: w };
    }
  }
  const lower = words.map((w) => w.toLowerCase());
  for (let i = 0; i < lower.length; i++) {
    const tail = lower[i].replace(/^~\//, "").split("/").pop() ?? "";
    const known = folders.find((f) => f.name.toLowerCase() === tail);
    if (known && (i === 0 || ["in", "on", "for", "of", "at", "into", "from"].includes(lower[i - 1]) || lower[i].includes("/"))) return known;
  }
  return undefined;
}

/** "What failed last night?", "how do I": a question for Home, not a rule. */
function question(lower: string): boolean {
  return lower.trim().endsWith("?") || /^\s*(what|why|how|who|which|is|are|was|were|does|do|did|can|could|should|would|will)\b/.test(lower) && !/\b(when(?:ever)?|every|each)\b/.test(lower);
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function tidy(s: string): string {
  return s.replace(/\s+/g, " ").replace(/^[\s,.;:-]+|[\s,;:-]+$/g, "").replace(/\s+([,.;])/g, "$1").replace(/,\s*,/g, ",");
}

/** What to do: the sentence without its trigger, "have Claude" or "please". */
function readAction(text: string, cut: RegExp[]): string {
  let s = ` ${text} `;
  for (const re of cut) s = s.replace(new RegExp(re.source, re.flags.includes("i") ? re.flags : `${re.flags}i`), " ");
  s = s.replace(/\b(please|have|get|let|ask|make)\s+(claude|codex)\s+(?:to\s+)?/i, "");
  s = s.replace(/\b(claude|codex)\s+(should|will|can|must)\s+/i, "");
  s = s.replace(/^\s*(?:,|and|then)\s+/i, "");
  s = s.replace(/\bremind me (?:to\s+)?/i, "Remind me to ");
  return cap(tidy(s));
}

const EVENT_NAME: Record<EventKind, string> = {
  github_issues: "issues",
  github_review_comments: "Review comments",
  github_ci: "CI failures",
  mail: "New mail",
  files: "New files",
  webhook: "Webhook",
};

function nameOf(trigger: TriggerKind | null, action: string, event?: EventRead, folder?: KnownFolder): string {
  if (trigger === "event" && event) {
    const base = event.event === "github_issues" ? `${event.label ? cap(event.label) : "New"} issues` : EVENT_NAME[event.event];
    const where = folder ? ` in ${folder.name}` : "";
    return `${base}${where}`.slice(0, 60);
  }
  const words = action.replace(/[.!?]+$/, "").split(/\s+/).filter(Boolean);
  const name = words.slice(0, 5).join(" ");
  return cap(name.length > 48 ? `${name.slice(0, 47)}…` : name) || "New automation";
}

/** Read one sentence as an automation. */
export function readSentence(text: string, { now = new Date(), folders = [] }: { now?: Date; folders?: readonly KnownFolder[] } = {}): Reading {
  const lower = text.toLowerCase().replace(/\s+/g, " ").trim();
  const asked = question(lower);
  const event = readEvent(lower);
  const timing = readTiming(lower, now);
  // "When CI fails ... every morning" is still an event; a time wins when the
  // sentence has no "when"-style event.
  const trigger: TriggerKind | null = event ? "event" : timing ? "time" : null;
  const folder = readFolder(text, folders);
  const agent = /\bcodex\b/.test(lower) ? "codex" : /\bclaude\b/.test(lower) ? "claude" : undefined;
  const result = /\b(open|opens|opening|create|raise)\s+(?:a\s+)?(pr|pull request)\b/.test(lower) ? "pr"
    : /\b(post|leave|reply with|add)\s+(?:a\s+)?comment\b|\bcomment back\b/.test(lower) ? "comment"
      : /\b(tell me|notify|ping me|let me know|alert me|remind me|message me)\b/.test(lower) ? "notify" : undefined;
  const asks = /\b(ask me (?:first|before)|asks? first|with my ok|wait for me|after i (?:ok|approve))\b/.test(lower) ? true
    : /\b(without asking|on its own|automatically|don't ask|do not ask)\b/.test(lower) ? false : undefined;
  const cut = trigger === "event" && event ? event.words : trigger === "time" && timing ? timing.words : [];
  const folderCut = folder ? [new RegExp(String.raw`\b(?:in|on|for)\s+${escape(folder.name)}\b`, "gi")] : [];
  const action = trigger ? readAction(text, [...cut, ...(trigger === "time" ? folderCut : [])]) || cap(text.trim()) : cap(text.trim());
  const rule = !asked && trigger !== null && action.split(/\s+/).filter(Boolean).length >= 2;
  return {
    text,
    trigger,
    cron: trigger === "time" ? timing?.cron : undefined,
    once: trigger === "time" ? timing?.once : undefined,
    when: trigger === "time" ? timing?.when : undefined,
    event: trigger === "event" ? event?.event : undefined,
    label: trigger === "event" ? event?.label : undefined,
    folder,
    agent,
    result,
    asks,
    action,
    name: nameOf(trigger, action, event ?? undefined, folder),
    rule,
  };
}

/** The read-back line: what kind of automation the sentence is. */
export function readBack(r: Pick<Reading, "trigger">): string {
  if (r.trigger === "time") return "Reads as an automation that starts at a set time";
  if (r.trigger === "event") return "Reads as an automation that starts on an event";
  return "No time or event found yet: the draft opens with this as its prompt";
}

const EVENT_WORDS: Record<EventKind, string> = {
  github_issues: "an issue is opened",
  github_review_comments: "a review comment lands on a PR",
  github_ci: "a CI run fails",
  mail: "mail arrives",
  files: "a new file lands",
  webhook: "the webhook is called",
};

/** The trigger in words, for the read-back's second line and the draft's
 * When line: "every weekday at 08:00", "an issue labeled bug is opened". */
export function triggerWords(r: Pick<Reading, "trigger" | "when" | "event" | "label">): string {
  if (r.trigger === "time") return r.when ?? "at a set time";
  if (r.trigger === "event" && r.event) {
    if (r.event === "github_issues" && r.label) return `an issue labeled ${r.label} is opened`;
    return EVENT_WORDS[r.event];
  }
  return "";
}

/** The read-back's second line: "At a time · every weekday at 08:00 · in harbor". */
export function readDetail(r: Reading): string {
  const parts = [r.trigger === "time" ? "At a time" : r.trigger === "event" ? "On an event" : "", triggerWords(r)];
  if (r.folder) parts.push(`in ${r.folder.name}`);
  return parts.filter(Boolean).join(" · ");
}

/** The agent preset a sentence asks for ("have Codex ..."): the first preset
 * of that provider, else the first one. */
export function pickPreset(agent: Reading["agent"], presets: readonly string[], providers: Readonly<Record<string, string>>): string {
  return (agent && presets.find((p) => providers[p] === agent)) || presets[0] || "";
}

/** A timed draft: never saved until turned on. */
export function draftSchedule(r: Reading, preset: string): ScheduleSpec {
  return {
    name: r.name,
    cron: r.once ? "" : r.cron ?? "0 9 * * *",
    once: r.once,
    preset,
    prompt: r.action,
    cwd: r.folder?.path ?? "",
    enabled: true,
  };
}

const NEW_SOURCE: Record<EventKind, WatcherSource> = {
  github_issues: { type: "github_issues", repo: "" },
  github_review_comments: { type: "github_review_comments", repo: "" },
  github_ci: { type: "github_ci", repo: "" },
  mail: { type: "mail", dir: "" },
  files: { type: "files", dir: "" },
  webhook: { type: "webhook" },
};

/** Sources whose events carry text other people wrote always wait for a
 * person (the daemon's rule). */
export function mustAsk(type: WatcherSource["type"]): boolean {
  return type === "mail" || type === "github_issues" || type === "github_review_comments" || type === "mcp";
}

/** A draft on an event. `base` is the daemon's draft (watcher_draft) when it
 * has one: its source, filters and prompt stay; the name, folder, agent,
 * label and asking first come from this reading where it found them. */
export function draftWatcher(r: Reading, preset: string, base?: WatcherSpec): WatcherSpec {
  const source = base?.source ?? NEW_SOURCE[r.event ?? "github_issues"];
  const labels = base?.filter.labels.length ? base.filter.labels : r.label && source.type === "github_issues" ? [r.label] : [];
  const kind = base?.result.kind ?? (r.result === "pr" && "repo" in source ? "pr" : r.result === "comment" && (source.type === "github_issues" || source.type === "github_review_comments") ? "comment" : r.result === "notify" ? "notify" : "none");
  return {
    rev: 0,
    name: r.name,
    enabled: true,
    source,
    filter: { authors: base?.filter.authors ?? [], labels, contains: base?.filter.contains },
    action: {
      preset,
      cwd: r.folder?.path ?? base?.action.cwd ?? "",
      prompt: base?.action.prompt ?? `${r.action}\n\n{{title}}\n{{body}}\n{{url}}`,
      worktree: kind === "pr" || (base?.action.worktree ?? false),
    },
    gate: mustAsk(source.type) || r.asks !== false ? "ask" : "auto",
    limits: base?.limits ?? { max_concurrent: 1, max_minutes: 60, max_subagents: 3 },
    result: { kind, review: true },
  };
}

/** What a draft on an event still needs, said plainly. */
export function watcherMissing(w: WatcherSpec): string[] {
  const out: string[] = [];
  if ("repo" in w.source && !/^[\w.-]+\/[\w.-]+$/.test(w.source.repo)) out.push("the repository (owner/name)");
  if ((w.source.type === "mail" || w.source.type === "files") && !w.source.dir.startsWith("/")) out.push(w.source.type === "mail" ? "the Maildir folder (an absolute path)" : "the folder to watch (an absolute path)");
  if (("repo" in w.source || w.source.type === "mail") && !w.filter.authors.length) out.push("who may trigger it (GitHub logins or mail addresses)");
  if (!w.action.cwd) out.push("the folder the agent works in");
  return out;
}

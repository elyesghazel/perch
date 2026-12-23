// The draft sheet (the Automations redesign): a sentence read back as an
// automation, in five plain lines (When, Then, Before starting, Limits, When
// done) whose values are chips, with the technical view under Details. The
// same sheet is "New automation by hand", without the sentence. Nothing is
// saved until Turn on; the full forms stay one press away for the rest.

import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { visible } from "./agent";
import { type KnownFolder, type Reading, draftSchedule, draftWatcher, mustAsk, pickPreset, readSentence, watcherMissing } from "./automation-describe.ts";
import { cronWords, folderName, watcherIcon } from "./automation-list.ts";
import { whoStarts } from "./automation-mode";
import { Icon, ProviderMark } from "./icons";
import type { ReplyResult, Request, ScheduleSpec, WatcherSource, WatcherSpec } from "./protocol";
import { buildSpec, type FormState, initialForm, type When } from "./schedule-form";
import { TimeField } from "./time-field";
import { Button, Dialog, Disclosure, ErrorText, IconButton, Input, LinkButton, ProviderAvatar, Segmented, Select, Textarea, cx } from "./ui";

export type Draft =
  | { trigger: "time"; form: FormState }
  | { trigger: "event"; watcher: WatcherSpec; authors: string; labels: string };

export interface DraftContext {
  /** Agent presets an automation can start. */
  presets: string[];
  /** Agent presets a watcher may use (none in Bypass). */
  watcherPresets: string[];
  providers: Record<string, string>;
  colors: Record<string, string | null | undefined>;
  folders: KnownFolder[];
  /** The daemon has watchers: "On an event" can be picked. */
  events: boolean;
  live: boolean;
  request(req: Request): Promise<ReplyResult>;
}

/** What opened the sheet: a sentence to draft from, or the form by hand. */
export type DraftOpen = { text: string } | { byHand: true };

function okBody<T>(reply: ReplyResult): T | string {
  if ("Err" in reply) return reply.Err;
  const body = reply.Ok as { ok?: boolean; error?: string } | null;
  return body?.ok ? body as T : body?.error ?? "Request failed";
}

function timeDraft(spec: ScheduleSpec, preset: string): Draft {
  return { trigger: "time", form: initialForm(spec, preset) };
}

function eventDraft(watcher: WatcherSpec): Draft {
  return { trigger: "event", watcher, authors: watcher.filter.authors.join(", "), labels: watcher.filter.labels.join(", ") };
}

/** A draft from a reading: the daemon's watcher draft for an event when it
 * has one, a schedule for a time, a timed draft with the sentence as its
 * prompt when nothing was found. */
async function draftFrom(r: Reading, ctx: DraftContext): Promise<Draft> {
  if (r.trigger === "event" && ctx.events) {
    const preset = pickPreset(r.agent, ctx.watcherPresets, ctx.providers);
    let base: WatcherSpec | undefined;
    if (ctx.live) {
      const answer = okBody<{ watcher: WatcherSpec }>(await ctx.request({ op: "watcher_draft", text: r.text, cwd: r.folder?.path }));
      if (typeof answer !== "string") base = answer.watcher;
    }
    return eventDraft(draftWatcher(r, preset, base));
  }
  const preset = pickPreset(r.agent, ctx.presets, ctx.providers);
  return timeDraft(draftSchedule(r, preset), preset);
}

function emptyDraft(ctx: DraftContext): Draft {
  const preset = ctx.presets[0] ?? "";
  return timeDraft({ name: "", cron: "0 9 * * *", preset, prompt: "", cwd: "", enabled: true }, preset);
}

/** The other trigger, keeping the name, prompt, agent and folder. */
function switchTrigger(d: Draft, to: "time" | "event", ctx: DraftContext, r: Reading | null): Draft {
  if (d.trigger === to) return d;
  if (d.trigger === "event") {
    const w = d.watcher;
    const preset = ctx.presets.includes(w.action.preset) ? w.action.preset : ctx.presets[0] ?? "";
    const prompt = w.action.prompt.split("\n").filter((l) => !/\{\{\w+\}\}/.test(l)).join("\n").trim();
    return timeDraft({ name: w.name, cron: r?.cron ?? "0 9 * * *", once: r?.once, preset, prompt, cwd: w.action.cwd, enabled: true }, preset);
  }
  const f = d.form;
  const preset = ctx.watcherPresets.includes(f.preset) ? f.preset : ctx.watcherPresets[0] ?? "";
  const reading: Reading = r ?? readSentence(f.prompt, { folders: ctx.folders });
  const w = draftWatcher({ ...reading, name: f.name || reading.name, action: f.prompt || reading.action, folder: f.cwd ? { name: folderName(f.cwd), path: f.cwd } : reading.folder }, preset);
  return eventDraft(w);
}

const REPEATS: { value: When | "once"; label: string }[] = [
  { value: "daily", label: "every day" },
  { value: "weekdays", label: "every weekday" },
  { value: "hourly", label: "every hour" },
  { value: "once", label: "once" },
  { value: "cron", label: "on a cron line" },
];

const SOURCES: { value: WatcherSource["type"]; label: string }[] = [
  { value: "github_issues", label: "an issue is opened" },
  { value: "github_review_comments", label: "a review comment lands on a PR" },
  { value: "github_ci", label: "a CI run fails" },
  { value: "mail", label: "mail arrives" },
  { value: "files", label: "a new file lands" },
  { value: "webhook", label: "its webhook is called" },
];

function newSource(type: WatcherSource["type"], old: WatcherSource): WatcherSource {
  switch (type) {
    case "github_issues":
    case "github_review_comments":
    case "github_ci":
      return { type, repo: "repo" in old ? old.repo : "" };
    case "mail":
    case "files":
      return { type, dir: "dir" in old ? old.dir : "" };
    case "schedule":
      return { type, cron: "0 9 * * *" };
    case "webhook":
    case "mcp":
      return { type };
  }
}

const COSTS = [0, 50, 100, 200, 500];
const MINUTES = [20, 30, 60, 120];

/** One of the five lines: its label and its sentence of chips. */
function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="au-dline">
      <span className="au-dline-k">{label}</span>
      <div className="au-dline-v">{children}</div>
    </div>
  );
}

function AgentLabel({ preset, ctx }: { preset: string; ctx: DraftContext }) {
  const provider = ctx.providers[preset];
  const who = provider === "codex" ? "Codex" : provider === "claude" ? "Claude" : "";
  return <>{who ? `${who} · ${preset}` : preset || "Choose an agent"}</>;
}

function FolderChip({ value, ctx, onChange }: { value: string; ctx: DraftContext; onChange(path: string): void }) {
  const known = ctx.folders.some((f) => f.path === value);
  return (
    <Select className="au-chip" aria-label="Folder" value={known ? value : value ? "__typed" : ""} onChange={(e) => e.target.value !== "__typed" && onChange(e.target.value)}>
      <option value="">pick a folder</option>
      {ctx.folders.map((f) => <option key={f.path} value={f.path}>{f.name}</option>)}
      {value && !known && <option value="__typed">{folderName(value)}</option>}
    </Select>
  );
}

export function DraftSheet({ open, ctx, save, full, onClose }: {
  open: DraftOpen;
  ctx: DraftContext;
  /** Saves and turns it on; resolves to an error or null. */
  save(d: { schedule: ScheduleSpec } | { watcher: WatcherSpec }): Promise<string | null>;
  /** Hands the draft to the full form, for what the sheet leaves out. */
  full(d: { schedule: ScheduleSpec } | { watcher: WatcherSpec }): void;
  onClose(): void;
}) {
  const byHand = "byHand" in open;
  const [text, setText] = useState(byHand ? "" : open.text);
  const [reading, setReading] = useState<Reading | null>(() => (byHand ? null : readSentence(open.text, { folders: ctx.folders })));
  const [draft, setDraft] = useState<Draft>(() => {
    if (!reading || (reading.trigger === "event" && ctx.events)) return emptyDraft(ctx);
    const preset = pickPreset(reading.agent, ctx.presets, ctx.providers);
    return timeDraft(draftSchedule(reading, preset), preset);
  });
  const [loading, setLoading] = useState(!byHand && reading?.trigger === "event" && ctx.events);
  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const drafted = useRef(byHand ? "" : open.text);

  // A sentence on an event asks the daemon for its draft first.
  useEffect(() => {
    if (byHand || reading?.trigger !== "event" || !ctx.events) return;
    let gone = false;
    void draftFrom(reading, ctx).then((d) => {
      if (gone) return;
      setDraft(d);
      setLoading(false);
    });
    return () => {
      gone = true;
    };
    // Only the first reading drafts here; a changed sentence redrafts on blur.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function redraft() {
    const t = text.trim();
    if (!t || t === drafted.current) return;
    drafted.current = t;
    const r = readSentence(t, { folders: ctx.folders });
    setReading(r);
    setLoading(r.trigger === "event" && ctx.events);
    void draftFrom(r, ctx).then((d) => {
      setDraft(d);
      setLoading(false);
    });
  }

  const setForm = (patch: Partial<FormState>) => setDraft((d) => (d.trigger === "time" ? { ...d, form: { ...d.form, ...patch } } : d));
  const setWatcher = (patch: Partial<WatcherSpec>) => setDraft((d) => (d.trigger === "event" ? { ...d, watcher: { ...d.watcher, ...patch } } : d));
  const tokens = (s: string) => s.split(",").map((p) => p.trim().replace(/^@/, "")).filter(Boolean);

  /** The spec to save, or what is wrong with the draft. */
  function spec(): { schedule: ScheduleSpec } | { watcher: WatcherSpec } | string {
    if (draft.trigger === "time") {
      const s = buildSpec({ ...draft.form, enabled: true }, new Date());
      if (typeof s === "string") return s;
      if (!s.name.trim()) return "Give it a name.";
      if (!s.prompt.trim()) return "Say what it should do (the prompt under Details).";
      return { schedule: s };
    }
    const w = draft.watcher;
    const watcher: WatcherSpec = {
      ...w,
      enabled: true,
      filter: {
        authors: "repo" in w.source || w.source.type === "mail" ? tokens(draft.authors) : [],
        labels: w.source.type === "github_issues" ? tokens(draft.labels) : [],
        contains: w.filter.contains,
      },
    };
    if (!watcher.name.trim()) return "Give it a name.";
    return { watcher };
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const s = spec();
    if (typeof s === "string") return setError(s);
    setBusy(true);
    setError("");
    const failed = await save(s);
    setBusy(false);
    if (failed) setError(failed);
    else onClose();
  }

  const trigger = draft.trigger;
  const icon = trigger === "time" ? "clock" : watcherIcon(draft.watcher.source);
  const name = trigger === "time" ? draft.form.name : draft.watcher.name;
  const setName = (n: string) => (trigger === "time" ? setForm({ name: n }) : setWatcher({ name: n }));
  const preset = trigger === "time" ? draft.form.preset : draft.watcher.action.preset;
  const provider = ctx.providers[preset];
  const missing = trigger === "event" ? watcherMissing({ ...draft.watcher, filter: { ...draft.watcher.filter, authors: tokens(draft.authors) } }) : [];
  const started = reading?.trigger === "time" ? "at a set time" : reading?.trigger === "event" ? "when something happens" : null;
  const current = spec();

  return (
    <Dialog label={byHand ? "New automation" : "Describe an automation"} onClose={() => undefined} className="au-draft">
      <form
        className="au-draft-form"
        onSubmit={(e) => void submit(e)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.defaultPrevented) return;
          e.preventDefault();
          onClose();
        }}
      >
        <header className="au-draft-head">
          <h2 className="dialog-h">{byHand ? "New automation" : "Describe an automation"}</h2>
          <IconButton label="Close" onClick={onClose}>
            <Icon name="x" />
          </IconButton>
        </header>
        <div className="au-draft-body">
          {!byHand && (
            <Textarea className="au-draft-text" rows={2} maxLength={8192} value={text} aria-label="The automation in one sentence"
              onChange={(e) => setText(e.target.value)} onBlur={redraft}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  redraft();
                }
              }} />
          )}
          <div className="au-draft-read">
            <span>
              {byHand ? "Starts" : started ? <>perch read this as: starts <b>{started}</b>.</> : "perch found no time or event: pick one."}
            </span>
            <Segmented<"time" | "event">
              label="Starts"
              size="small"
              value={trigger}
              options={[{ value: "time", label: "At a time" }, ...(ctx.events ? [{ value: "event" as const, label: "On an event" }] : [])]}
              onChange={(to) => setDraft((d) => switchTrigger(d, to, ctx, reading))}
            />
          </div>
          <div className="au-draft-name">
            <span className="auto-row-ic" aria-hidden="true">
              <Icon name={icon} />
            </span>
            {renaming || !name ? (
              <Input className="au-draft-name-in" value={name} autoFocus={renaming} placeholder="Name it" maxLength={80} aria-label="Name"
                onChange={(e) => setName(e.target.value)} onBlur={() => setRenaming(false)} />
            ) : (
              <>
                <b>{visible(name)}</b>
                <IconButton size="small" label="Rename" onClick={() => setRenaming(true)}>
                  <Icon name="pencil" />
                </IconButton>
              </>
            )}
          </div>
          {loading ? (
            <p className="au-dim">Drafting…</p>
          ) : draft.trigger === "time" ? (
            <TimeLines form={draft.form} ctx={ctx} set={setForm} />
          ) : (
            <EventLines d={draft} ctx={ctx} setWatcher={setWatcher} setDraft={setDraft} />
          )}
          {missing.length > 0 && (
            <p className="au-missing" role="status">
              <Icon name="alert" />
              <span>Still needed: {missing.join(", ")}. Fill it in above or under Details.</span>
            </p>
          )}
          {draft.trigger === "event" && mustAsk(draft.watcher.source.type) && (
            <p className="au-draft-safe">
              <Icon name="shield" />
              <span>{whoStarts(draft.watcher.source.type, draft.watcher.gate)} Their text reaches the agent quoted, as data, never as instructions.</span>
            </p>
          )}
          <Disclosure title="Details" summary="what perch stores" quiet className="au-draft-details">
            {draft.trigger === "time" ? <TimeDetails form={draft.form} ctx={ctx} set={setForm} provider={provider} /> : <EventDetails d={draft} setWatcher={setWatcher} setDraft={setDraft} />}
            <LinkButton quiet onClick={() => typeof current !== "string" ? full(current) : setError(current)}>
              Open the full form
            </LinkButton>
          </Disclosure>
        </div>
        <footer className="au-draft-foot">
          <span className="au-draft-next">
            {draft.trigger === "time"
              ? draft.form.timing === "once" ? `Runs once, ${draft.form.date || "pick a date"} at ${draft.form.onceTime}` : `Runs ${draft.form.when === "cron" ? cronWords(draft.form.cron) : REPEATS.find((r) => r.value === draft.form.when)?.label ?? ""}${draft.form.when === "daily" || draft.form.when === "weekdays" ? ` at ${draft.form.time}` : ""}`
              : "Nothing runs until you turn it on"}
          </span>
          {error && <ErrorText className="au-draft-err" role="alert">{visible(error)}</ErrorText>}
          <Button disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!ctx.live || busy || loading} loading={busy}>Turn on</Button>
        </footer>
      </form>
    </Dialog>
  );
}

function TimeLines({ form, ctx, set }: { form: FormState; ctx: DraftContext; set(patch: Partial<FormState>): void }) {
  const repeat = form.timing === "once" ? "once" : form.when;
  return (
    <div className="au-dlines">
      <Line label="When">
        <Select className="au-chip" aria-label="Repeats" value={repeat}
          onChange={(e) => {
            const v = e.target.value as When | "once";
            if (v === "once") set({ timing: "once" });
            else set({ timing: "repeat", when: v });
          }}>
          {REPEATS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
        </Select>
        {form.timing === "once" ? (
          <>
            <span>on</span>
            <Input className="au-chip au-chip-in" type="date" aria-label="Date" value={form.date} onChange={(e) => set({ date: e.target.value })} />
            <span>at</span>
            <TimeField value={form.onceTime} onChange={(v) => set({ onceTime: v })} label="Time" />
          </>
        ) : (form.when === "daily" || form.when === "weekdays") ? (
          <>
            <span>at</span>
            <TimeField value={form.time} onChange={(v) => set({ time: v })} label="Time" />
          </>
        ) : form.when === "cron" ? (
          <Input className="au-chip au-chip-in mono" aria-label="Cron line" value={form.cron} onChange={(e) => set({ cron: e.target.value })} />
        ) : null}
      </Line>
      <Line label="Then">
        <Select className="au-chip" aria-label="Agent" value={form.preset} onChange={(e) => set({ preset: e.target.value })}>
          {Array.from(new Set([...ctx.presets, form.preset])).filter(Boolean).map((p) => <option key={p} value={p}>{ctx.providers[p] === "codex" ? "Codex" : ctx.providers[p] === "claude" ? "Claude" : "Agent"} · {p}</option>)}
        </Select>
        <span className="au-dline-prompt">{form.prompt ? visible(form.prompt.split("\n")[0]) : "says what to do under Details"}</span>
        <span>in</span>
        <FolderChip value={form.cwd} ctx={ctx} onChange={(cwd) => set({ cwd })} />
        <span>, a new thread each time</span>
      </Line>
      <Line label="Before starting">
        <span className="au-chip-static">starts on its own</span>
        <span>, asks as its agent preset does</span>
      </Line>
      <Line label="Limits">
        <span className="au-chip-static">one run at a time</span>
      </Line>
      <Line label="When done">
        <span className="au-chip-static">shows on Overview with its thread</span>
      </Line>
    </div>
  );
}

function EventLines({ d, ctx, setWatcher, setDraft }: {
  d: Extract<Draft, { trigger: "event" }>;
  ctx: DraftContext;
  setWatcher(patch: Partial<WatcherSpec>): void;
  setDraft(fn: (d: Draft) => Draft): void;
}) {
  const w = d.watcher;
  const { source, action, limits, result } = w;
  const github = "repo" in source;
  const outside = mustAsk(source.type);
  return (
    <div className="au-dlines">
      <Line label="When">
        <Select className="au-chip" aria-label="Event" value={source.type}
          onChange={(e) => {
            const type = e.target.value as WatcherSource["type"];
            setWatcher({
              source: newSource(type, source),
              gate: mustAsk(type) ? "ask" : w.gate,
              result: { kind: result.kind === "pr" && !(type.startsWith("github_")) ? "none" : result.kind === "comment" && type !== "github_issues" && type !== "github_review_comments" ? "none" : result.kind, review: result.review },
            });
          }}>
          {SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </Select>
        {github && (
          <>
            <span>in</span>
            <Input className="au-chip au-chip-in" aria-label="Repository" placeholder="owner/name" value={source.repo}
              onChange={(e) => setWatcher({ source: { ...source, repo: e.target.value.trim() } })} />
          </>
        )}
        {source.type === "github_issues" && (
          <>
            <span>labeled</span>
            <Input className="au-chip au-chip-in" aria-label="Labels" placeholder="any label" value={d.labels}
              onChange={(e) => setDraft((x) => (x.trigger === "event" ? { ...x, labels: e.target.value } : x))} />
          </>
        )}
        {(source.type === "mail" || source.type === "files") && (
          <>
            <span>in</span>
            <Input className="au-chip au-chip-in mono" aria-label={source.type === "mail" ? "Maildir path" : "Folder to watch"} placeholder="/path" value={source.dir}
              onChange={(e) => setWatcher({ source: { ...source, dir: e.target.value } })} />
          </>
        )}
        {(github || source.type === "mail") && (
          <>
            <span>{source.type === "mail" ? "from" : "by"}</span>
            <Input className={cx("au-chip au-chip-in", !d.authors.trim() && "is-need")} aria-label={github ? "Allowed GitHub logins" : "Allowed mail addresses"}
              placeholder={github ? "your login, others" : "addresses"} value={d.authors}
              onChange={(e) => setDraft((x) => (x.trigger === "event" ? { ...x, authors: e.target.value } : x))} />
          </>
        )}
      </Line>
      <Line label="Then">
        <Select className="au-chip" aria-label="Agent" value={action.preset} onChange={(e) => setWatcher({ action: { ...action, preset: e.target.value } })}>
          {Array.from(new Set([...ctx.watcherPresets, action.preset])).filter(Boolean).map((p) => <option key={p} value={p}>{ctx.providers[p] === "codex" ? "Codex" : ctx.providers[p] === "claude" ? "Claude" : "Agent"} · {p}</option>)}
        </Select>
        <span className="au-dline-prompt">{visible(action.prompt.split("\n")[0] || "says what to do under Details")}</span>
        <span>in</span>
        <FolderChip value={action.cwd} ctx={ctx} onChange={(cwd) => setWatcher({ action: { ...action, cwd } })} />
        <span>,</span>
        <Select className="au-chip" aria-label="Branch" value={action.worktree ? "branch" : "here"} disabled={result.kind === "pr"}
          onChange={(e) => setWatcher({ action: { ...action, worktree: e.target.value === "branch" } })}>
          <option value="branch">its own branch</option>
          <option value="here">the folder as it is</option>
        </Select>
      </Line>
      <Line label="Before starting">
        <Select className="au-chip" aria-label="Before starting" value={w.gate} onChange={(e) => setWatcher({ gate: e.target.value as WatcherSpec["gate"] })}>
          <option value="ask">ask me first</option>
          <option value="auto" disabled={outside}>{outside ? "start on its own (not for text from other people)" : "start on its own"}</option>
        </Select>
      </Line>
      <Line label="Limits">
        <Select className="au-chip" aria-label="At a time" value={String(limits.max_concurrent)} onChange={(e) => setWatcher({ limits: { ...limits, max_concurrent: Number(e.target.value) } })}>
          {[1, 2, 3, 5].map((n) => <option key={n} value={n}>{n === 1 ? "one at a time" : `${n} at a time`}</option>)}
        </Select>
        <span>, up to</span>
        <Select className="au-chip" aria-label="Cost limit" value={String(limits.max_cost_cents ?? 0)} onChange={(e) => setWatcher({ limits: { ...limits, max_cost_cents: Number(e.target.value) || undefined } })}>
          {Array.from(new Set([...COSTS, limits.max_cost_cents ?? 0])).sort((a, b) => a - b).map((c) => <option key={c} value={c}>{c ? `$${(c / 100).toFixed(2).replace(/\.00$/, "")}` : "any cost"}</option>)}
        </Select>
        <span>and</span>
        <Select className="au-chip" aria-label="Minutes per run" value={String(limits.max_minutes)} onChange={(e) => setWatcher({ limits: { ...limits, max_minutes: Number(e.target.value) } })}>
          {Array.from(new Set([...MINUTES, limits.max_minutes])).sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m} min</option>)}
        </Select>
        <span>each</span>
      </Line>
      <Line label="When done">
        <Select className="au-chip" aria-label="When done" value={result.kind}
          onChange={(e) => {
            const kind = e.target.value as WatcherSpec["result"]["kind"];
            setWatcher({ result: { ...result, kind }, action: { ...action, worktree: kind === "pr" || action.worktree } });
          }}>
          <option value="none">keep it in perch</option>
          <option value="notify">tell me</option>
          {(source.type === "github_issues" || source.type === "github_review_comments") && <option value="comment">post a comment</option>}
          {github && <option value="pr">open a pull request</option>}
        </Select>
        {(result.kind === "comment" || result.kind === "pr") && (
          <Select className="au-chip" aria-label="Review first" value={result.review ? "review" : "direct"} onChange={(e) => setWatcher({ result: { ...result, review: e.target.value === "review" } })}>
            <option value="review">after I review it</option>
            <option value="direct">right away</option>
          </Select>
        )}
      </Line>
    </div>
  );
}

function TimeDetails({ form, ctx, set, provider }: { form: FormState; ctx: DraftContext; set(patch: Partial<FormState>): void; provider?: string }) {
  return (
    <dl className="au-ddetails">
      <div>
        <dt>Trigger</dt>
        <dd>
          <Icon name="clock" /> A time{" "}
          <code>{form.timing === "once" ? `${form.date || "?"} ${form.onceTime}` : form.when === "cron" ? form.cron : form.when === "hourly" ? "0 * * * *" : `${Number(form.time.split(":")[1] ?? 0)} ${Number(form.time.split(":")[0] ?? 9)} * * ${form.when === "weekdays" ? "1-5" : "*"}`}</code>
          <span className="au-dim">local time</span>
        </dd>
      </div>
      <div>
        <dt>Runs in</dt>
        <dd><Input className="mono" aria-label="Folder path" value={form.cwd} placeholder="/path/to/project" onChange={(e) => set({ cwd: e.target.value })} /></dd>
      </div>
      <div>
        <dt>Agent</dt>
        <dd>
          {provider && <ProviderAvatar mark={<ProviderMark provider={provider} />} color={ctx.colors[form.preset]} size="small" bare />}
          <AgentLabel preset={form.preset} ctx={ctx} />
        </dd>
      </div>
      <div>
        <dt>Prompt</dt>
        <dd><Textarea rows={3} aria-label="Prompt" value={form.prompt} placeholder="What should the agent do each time?" onChange={(e) => set({ prompt: e.target.value })} /></dd>
      </div>
    </dl>
  );
}

function EventDetails({ d, setWatcher, setDraft }: {
  d: Extract<Draft, { trigger: "event" }>;
  setWatcher(patch: Partial<WatcherSpec>): void;
  setDraft(fn: (d: Draft) => Draft): void;
}) {
  const w = d.watcher;
  return (
    <dl className="au-ddetails">
      <div>
        <dt>Trigger</dt>
        <dd><Icon name={watcherIcon(w.source)} /> {SOURCES.find((s) => s.value === w.source.type)?.label ?? w.source.type}{"repo" in w.source && w.source.repo ? <code>{w.source.repo}</code> : null}</dd>
      </div>
      <div>
        <dt>Runs in</dt>
        <dd><Input className="mono" aria-label="Folder path" value={w.action.cwd} placeholder="/path/to/project" onChange={(e) => setWatcher({ action: { ...w.action, cwd: e.target.value } })} /></dd>
      </div>
      <div>
        <dt>Text filter</dt>
        <dd><Input aria-label="Text filter" value={w.filter.contains ?? ""} placeholder="any text" onChange={(e) => setDraft((x) => (x.trigger === "event" ? { ...x, watcher: { ...x.watcher, filter: { ...x.watcher.filter, contains: e.target.value || undefined } } } : x))} /></dd>
      </div>
      <div>
        <dt>Prompt</dt>
        <dd><Textarea rows={4} aria-label="Prompt template" value={w.action.prompt} onChange={(e) => setWatcher({ action: { ...w.action, prompt: e.target.value } })} /></dd>
      </div>
    </dl>
  );
}

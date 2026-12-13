// Scheduled agents (#26): a row each on the Automations page with next run,
// last run and enable switch, a form to create or edit one, and each
// schedule's run history. A run opens its pane.
import type { ContextAction } from "./context-menu";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { visible } from "./agent";
import { shortTime } from "./model";
import { TimeField } from "./time-field";
import type { PaneId, RunMeta, RunStatus, ScheduleMeta, ScheduleSpec } from "./protocol";
import { AutomationMode } from "./modes";
import {
  buildSpec,
  describeCron,
  describeTiming,
  type FormState,
  initialForm,
  type Target,
  type ThreadChoice,
  type Timing,
  type When,
} from "./schedule-form";
import { AutomationRow, nearTime, type Outcome, OutcomeTag } from "./automation-row";
import { Button, Field, FieldRow, FormDialog, FormSection, Input, LinkButton, RowButton, RowStatus, Segmented, Select, Tag, Textarea, ToggleField, toast } from "./ui";

export { describeCron };

export interface ScheduleActions {
  /** Create or edit; resolves to an error message or null. */
  save(spec: ScheduleSpec): Promise<string | null>;
  /** `rev`: the revision shown; the daemon refuses a stale one. */
  remove(id: number, rev?: number): Promise<string | null>;
  runNow(id: number, rev?: number): Promise<string | null>;
  /** Switch on or off only, so a toggle never resends an old copy. */
  enable(id: number, enabled: boolean, rev: number): Promise<string | null>;
  /** The schedule with its whole prompt, or an error message. */
  load(id: number): Promise<ScheduleSpec | string>;
  /** Auto, Bypass or Ask (null) for one schedule (#183). */
  setMode(id: number, rev: number, mode: string | null, confirm: boolean): Promise<string | null>;
  open(pane: PaneId): void;
}

export interface ScheduleListProps {
  schedules: ScheduleMeta[] | null;
  /** Agent presets a schedule can start. */
  presets: string[];
  /** Each preset's permission mode (null: the default). */
  modes: Record<string, string | null>;
  /** Each agent preset's provider. */
  providers: Record<string, string>;
  /** Each agent preset's account colour, if it has one. */
  colors: Record<string, string | null | undefined>;
  /** Threads a schedule can target (open ones, then archived). */
  threads?: ThreadChoice[];
  live: boolean;
  actions: ScheduleActions;
  /** Set to open an empty form (palette "New schedule"). */
  create: boolean;
  onCreated(): void;
  editId: number | null;
  onEditDone(): void;
  context(id: number, edit: () => void): ContextAction[];
  /** One schedule's detail: just its card, all runs. null: none (a watcher's
   * detail), keeping only an open form. */
  only?: number | null;
}
type Props = ScheduleListProps;

const statusLabel: Record<RunStatus, string> = {
  running: "running",
  needs_you: "needs you",
  done: "done",
  failed: "failed",
  limit: "usage limit",
  skipped: "skipped",
};

/** The pill class: the app's state colours. */
const statusClass: Record<RunStatus, string> = {
  running: "working",
  needs_you: "needs",
  done: "done",
  failed: "failed",
  limit: "parked",
  skipped: "idle",
};

function dateTime(ms: number): string {
  return new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** The schedules for the Automations page: an open form (`panel`), one row
 * per schedule, and a way to open an empty form. */
export function useSchedules({ schedules, presets, modes, providers, colors, threads = [], live, actions, create, onCreated, only, editId, onEditDone, context }: Props) {
  const [editing, setEditing] = useState<ScheduleSpec | null>(null);
  const blank = (): ScheduleSpec => ({
    name: "",
    cron: "0 9 * * *",
    preset: presets[0] ?? "",
    prompt: "",
    cwd: "",
    enabled: true,
  });
  useEffect(() => {
    if (!create) return;
    onCreated();
    // A form already open keeps what was typed.
    if (!editing) setEditing(blank());
    // Only a new request opens the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [create]);

  // The form opens above the list: bring it into view.
  const form = useRef<HTMLDivElement>(null);
  const open = editing !== null;
  useEffect(() => {
    if (open) form.current?.scrollIntoView({ block: "nearest" });
  }, [open]);

  const shown = only === undefined ? schedules ?? [] : (schedules ?? []).filter((s) => s.id === only);
  const panel = editing && (
    <div ref={form}>
      <ScheduleForm
        initial={editing}
        presets={presets}
        modes={modes}
        threads={threads.filter((t) => !t.state || t.agent === editing.thread)}
        live={live}
        onSave={async (spec) => {
          const error = await actions.save(spec);
          if (!error) setEditing(null);
          return error;
        }}
        onCancel={() => setEditing(null)}
      />
    </div>
  );
  const rows = shown.map((s) => ({
    key: `s${s.id}`,
    kind: "schedule" as const,
    name: s.name,
    node: (
      <ScheduleRow key={`s${s.id}`} schedule={s} provider={providers[s.preset]} color={colors[s.preset]} threads={threads} live={live} actions={actions}
        onEdit={setEditing} detail={only === s.id} editRequested={editId === s.id} onEditDone={onEditDone} context={context} />
    ),
  }));
  return {
    panel,
    rows,
    /** Opens an empty form; false while one is open or perch is away. */
    canNew: live && editing === null,
    startNew: () => setEditing(blank()),
    /** Opens the form with a draft in it (the draft sheet's full form). */
    startWith: (spec: ScheduleSpec) => setEditing(spec),
  };
}

/** The last run as the list says it: "Done 02:04", "Fired 13:12 · running". */
function lastRun(run: RunMeta | undefined): ReactNode {
  if (!run) return <span className="faint">Never ran</span>;
  const at = nearTime(run.started_ms);
  const outcome = runOutcome[run.status];
  const text = run.status === "running" || run.status === "needs_you" ? `Fired ${at} · ${outcome.word}` : `${outcome.word} ${at}`;
  return <OutcomeTag outcome={outcome} title={run.reason ?? undefined}>{text}</OutcomeTag>;
}

const runOutcome: Record<RunStatus, Outcome> = {
  running: { tone: "work", icon: "arc", word: "running", spin: true },
  needs_you: { tone: "need", icon: "needCircle", word: "needs you" },
  done: { tone: "done", icon: "doneCircle", word: "Done" },
  failed: { tone: "bad", icon: "failCircle", word: "Failed" },
  limit: { tone: "pause", icon: "pauseCircle", word: "Usage limit" },
  skipped: { tone: "pause", icon: "pauseCircle", word: "Skipped" },
};

export { runOutcome };

function ScheduleRow({
  schedule: s,
  provider,
  color,
  threads,
  live,
  actions,
  onEdit,
  detail,
  editRequested,
  onEditDone,
  context,
}: {
  detail: boolean;
  editRequested: boolean;
  onEditDone(): void;
  context: Props["context"];
  schedule: ScheduleMeta;
  provider: string | undefined;
  color: string | null | undefined;
  threads: ThreadChoice[];
  live: boolean;
  actions: ScheduleActions;
  onEdit(spec: ScheduleSpec): void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [all, setAll] = useState(false);
  const [opened, setOpened] = useState(false);
  /** Runs a row action; one that fails says so in a toast. */
  async function act(p: Promise<string | null>, failed: string) {
    const error = await p;
    if (error) toast.fail(failed, error);
  }
  // Watchers get prompts cut short: edit the whole one.
  async function edit() {
    if (!s.prompt_clipped) return onEdit({ ...s });
    const full = await actions.load(s.id);
    if (typeof full === "string") toast.fail("Couldn't open the schedule", full);
    else onEdit(full);
  }
  useEffect(() => {
    if (!editRequested) return;
    onEditDone();
    if (live) void edit();
  });

  const { runs, next_run } = s;
  const shown = all || detail ? runs : runs.slice(0, 5);
  const timing = describeTiming(s, s.done);
  const choice = s.thread ? threads.find((t) => t.agent === s.thread) : undefined;
  const target = s.thread ? (choice?.label ?? "A thread that is gone") : null;
  // The state is its own pill, ahead of the title, so a long title cutting
  // off on a phone never hides it.
  const state = s.thread ? (choice?.state ?? (choice ? undefined : "gone")) : undefined;
  const name = choice?.name ?? choice?.label ?? "Unknown thread";
  return (
    <AutomationRow
      kind="schedule"
      id={s.id}
      icon="clock"
      title={visible(s.name)}
      sub={timing}
      preset={visible(s.preset)}
      provider={provider}
      color={color}
      cwd={visible(s.cwd)}
      where={
        target ? (
          <>
            {state && <Tag tone="bad-soft">{state}</Tag>} {visible(`Thread: ${name}`)}
          </>
        ) : undefined
      }
      mode={s.permission_mode}
      next={s.done ? "" : s.enabled ? (next_run ? `Next ${nearTime(next_run)}` : "No next run") : "Paused"}
      last={lastRun(runs[0])}
      enabled={s.enabled}
      switchDisabled={!live}
      onEnable={(on) => void act(actions.enable(s.id, on, s.rev ?? 0), "Couldn't switch the schedule")}
      open={opened || detail}
      onOpen={setOpened}
      context={() => context(s.id, () => void edit())}
    >
      <p className="sched-when">
        <span>{timing}</span>
        <span className="faint">
          {s.done ? "" : s.enabled && next_run ? `next ${dateTime(next_run)}` : s.enabled ? "no next run" : "paused"}
        </span>
      </p>
      <p className="sched-where muted">
        {target ? (
          <span>{`Sent into the thread ${visible(target)}`}</span>
        ) : (
          <>
            <span>{visible(s.preset)}</span>
            <code>{visible(s.cwd)}</code>
          </>
        )}
      </p>
      <p className="sched-prompt">
        {visible(s.prompt)}
        {s.prompt_clipped ? "…" : ""}
      </p>
      <AutomationMode
        kind="schedule"
        provider={provider}
        mode={s.permission_mode}
        dropped={s.mode_dropped}
        outside={false}
        disabled={!live}
        onSet={(mode, confirm) => actions.setMode(s.id, s.rev ?? 0, mode, confirm)}
      />
      <div className="actions">
        <Button variant="quiet" disabled={!live} onClick={() => void act(actions.runNow(s.id, s.rev), "Couldn't start the run")}>
          Run now
        </Button>
        <Button variant="quiet" disabled={!live} onClick={() => void edit()}>
          Edit
        </Button>
        {confirm ? (
          <Button variant="deny" disabled={!live} onClick={() => void act(actions.remove(s.id, s.rev), "Couldn't delete the schedule")}>
            Delete with history
          </Button>
        ) : (
          <Button variant="quiet" disabled={!live} onClick={() => setConfirm(true)}>
            Delete
          </Button>
        )}
      </div>
      {runs.length > 0 && (
        <ol className="runs" aria-label={`Runs of ${s.name}`}>
          {shown.map((r) => (
            <RunRow key={r.id} run={r} open={actions.open} />
          ))}
        </ol>
      )}
      {runs.length > 5 && (
        <LinkButton quiet onClick={() => setAll(!all)}>
          {all ? "Fewer runs" : `All ${runs.length} runs`}
        </LinkButton>
      )}
    </AutomationRow>
  );
}

function RunRow({ run, open }: { run: RunMeta; open(pane: PaneId): void }) {
  const text = run.reason ?? run.summary ?? (run.status === "running" ? "working" : "");
  const body = (
    <>
      <span className={`pill ${statusClass[run.status]}`}>{statusLabel[run.status]}</span>
      <span className="run-time">
        {shortTime(run.started_ms / 1000)}
        {run.manual ? " · by hand" : ""}
      </span>
      <span className="run-text">{visible(text)}</span>
    </>
  );
  return (
    <li>
      {run.pane !== undefined ? (
        <RowButton className="run" title="Open its pane" onClick={() => open(run.pane as PaneId)}>
          {body}
        </RowButton>
      ) : (
        <div className="run" title={run.agent ? "Its pane was closed" : undefined}>
          {body}
        </div>
      )}
    </li>
  );
}

/** A warning for a preset whose permission mode isn't the default: the run
 * is unattended, so nobody watches what that mode lets through. */
function modeWarning(mode: string | null | undefined): string | null {
  if (!mode || mode === "default") return null;
  if (mode === "acceptEdits") {
    return "This preset uses acceptEdits: the scheduled agent edits files without asking, and nobody is watching.";
  }
  return `This preset runs in ${mode} mode, unattended. Check that this is what a scheduled run should do.`;
}

/** Accepting an agent's proposal: the thread is fixed. */
export interface FormLock {
  /** The thread it is for, by name. */
  thread: string;
  title: string;
  submit: string;
}

export function ScheduleForm({
  lock,
  initial,
  presets,
  modes,
  threads,
  live,
  onSave,
  onCancel,
}: {
  lock?: FormLock;
  initial: ScheduleSpec;
  presets: string[];
  modes: Record<string, string | null>;
  threads: ThreadChoice[];
  live: boolean;
  onSave(spec: ScheduleSpec): Promise<string | null>;
  onCancel(): void;
}) {
  const [f, setF] = useState<FormState>(() => initialForm(initial, presets[0] ?? ""));
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setF((cur) => ({ ...cur, [key]: value }));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const spec = buildSpec(f, new Date());
    if (typeof spec === "string") {
      setError(spec);
      return;
    }
    setBusy(true);
    setError(await onSave(spec));
    setBusy(false);
  }
  const fresh = initial.id === undefined;
  const warning = f.target === "agent" && !lock ? modeWarning(modes[f.preset]) : null;
  return (
    <FormDialog
      label={lock ? lock.title : fresh ? "New schedule" : "Edit schedule"}
      title={lock ? lock.title : fresh ? "New schedule" : "Edit schedule"}
      description={lock ? "Change the prompt or the time. The schedule is for the thread that proposed it, and asks like any turn there." : "Send the same prompt at a set time, on a repeat or once, to a new agent or an existing thread."}
      submit={lock ? lock.submit : fresh ? "Create schedule" : "Save schedule"}
      onSubmit={(e) => void submit(e)}
      onCancel={onCancel}
      disabled={!live || busy}
      busy={busy}
      error={error}
    >
      <Field label="Name">
        <Input value={f.name} onChange={(e) => set("name", e.target.value)} maxLength={80} required placeholder="e.g. Morning dependency check" />
      </Field>

      <FormSection title="Where it runs">
        {lock ? (
          <Field label="Thread" hint="Fixed: a proposal can only be for the thread that made it.">
            <Input value={lock.thread} readOnly disabled />
          </Field>
        ) : (
        <>
        <Field group label="Runs in">
          <Segmented<Target> label="Runs in" value={f.target} options={targetOptions} onChange={(v) => set("target", v)} />
        </Field>
        {f.target === "agent" ? (
          <FieldRow>
            <Field label="Agent preset">
              <Select value={f.preset} onChange={(e) => set("preset", e.target.value)} required>
                {presets.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Folder">
              <Input className="mono" value={f.cwd} onChange={(e) => set("cwd", e.target.value)} placeholder="/path/to/project" required />
            </Field>
          </FieldRow>
        ) : (
          <Field
            label="Thread"
            hint="The prompt becomes a new turn there, queued if the thread is busy. A thread in Auto or Bypass is skipped."
          >
            <Select value={f.thread} onChange={(e) => set("thread", e.target.value)} required>
              <option value="">Pick a thread</option>
              {threads.map((t) => (
                <option key={t.agent} value={t.agent}>
                  {t.label}
                </option>
              ))}
            </Select>
          </Field>
        )}
        </>
        )}
        {warning && <RowStatus>{warning}</RowStatus>}
      </FormSection>

      <FormSection
        title="What it does"
        note="Approvals still wait on Overview; a run never approves by itself. Auto or Bypass is picked on the schedule's card; changing the prompt, time, target, preset or folder puts it back to Ask."
      >
        <Field label="Prompt">
          <Textarea value={f.prompt} rows={4} onChange={(e) => set("prompt", e.target.value)} required
            placeholder="What should the agent do each time this runs?" />
        </Field>
      </FormSection>

      <FormSection title="When it runs">
        <Field group label="Runs">
          <Segmented<Timing> label="Runs" value={f.timing} options={timingOptions} onChange={(v) => set("timing", v)} />
        </Field>
        {f.timing === "once" ? (
          <FieldRow>
            <Field label="Date">
              <Input type="date" value={f.date} onChange={(e) => set("date", e.target.value)} required />
            </Field>
            <Field group label="Time" hint="Local time of the machine perch runs on.">
              <TimeField value={f.onceTime} onChange={(v) => set("onceTime", v)} label="Time" />
            </Field>
          </FieldRow>
        ) : (
          <>
            <Field group label="Repeats">
              <Segmented<When> label="Repeats" value={f.when} options={whenOptions} onChange={(v) => set("when", v)} />
            </Field>
            {(f.when === "daily" || f.when === "weekdays") && (
              <Field group label="Time" hint="Local time of the machine perch runs on.">
                <TimeField value={f.time} onChange={(v) => set("time", v)} label="Time" />
              </Field>
            )}
            {f.when === "hourly" && <p className="k-field-hint">At the start of every hour.</p>}
            {f.when === "cron" && (
              <Field label="Cron expression" hint="Minute hour day month weekday, in the machine's local time.">
                <Input className="mono" value={f.cron} onChange={(e) => set("cron", e.target.value)} required />
              </Field>
            )}
          </>
        )}
      </FormSection>

      {!lock && <ToggleField label="Enabled" hint="Disabled schedules stay saved but do not run." checked={f.enabled} onChange={(v) => set("enabled", v)} />}
    </FormDialog>
  );
}

const targetOptions: readonly { value: Target; label: string }[] = [
  { value: "agent", label: "New agent" },
  { value: "thread", label: "Existing thread" },
];

const timingOptions: readonly { value: Timing; label: string }[] = [
  { value: "repeat", label: "Repeat (cron)" },
  { value: "once", label: "Once (date and time)" },
];

const whenOptions: readonly { value: When; label: string }[] = [
  { value: "daily", label: "Daily" },
  { value: "weekdays", label: "Weekdays" },
  { value: "hourly", label: "Hourly" },
  { value: "cron", label: "Cron" },
];

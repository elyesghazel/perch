import { contextTarget, type ContextAction } from "./context-menu";
// Scheduled agents (#26): the list with next run and enable toggle, a form to
// create or edit one, and each schedule's run history. A run opens its pane.

import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { visible } from "./agent";
import { Icon } from "./icons";
import { shortTime } from "./model";
import { parseTime, TIME_ERROR } from "./time";
import { TimeField } from "./time-field";
import type { PaneId, RunMeta, RunStatus, ScheduleMeta, ScheduleSpec } from "./protocol";
import { AutomationBadge, AutomationMode } from "./modes";
import { Button, Pressable, Select } from "./ui";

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

interface Props {
  schedules: ScheduleMeta[] | null;
  /** Agent presets a schedule can start. */
  presets: string[];
  /** Each preset's permission mode (null: the default). */
  modes: Record<string, string | null>;
  /** Each agent preset's provider. */
  providers: Record<string, string>;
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
  /** The watchers, listed above the schedules. */
  children?: ReactNode;
}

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

type When = "daily" | "weekdays" | "hourly" | "cron";

/** Read a cron expression back as one of the form's presets. */
function parseWhen(cron: string): { when: When; time: string } {
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5)$/.exec(cron.trim());
  if (daily) {
    const time = `${daily[2].padStart(2, "0")}:${daily[1].padStart(2, "0")}`;
    return { when: daily[3] === "*" ? "daily" : "weekdays", time };
  }
  if (cron.trim() === "0 * * * *" || cron.trim() === "@hourly") return { when: "hourly", time: "09:00" };
  return { when: "cron", time: "09:00" };
}

function buildCron(when: When, time: string, cron: string): string {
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

/** A schedule's timing for people. */
export function describeCron(cron: string): string {
  const { when, time } = parseWhen(cron);
  if (when === "daily") return `Daily at ${time}`;
  if (when === "weekdays") return `Weekdays at ${time}`;
  if (when === "hourly") return "Hourly";
  return cron;
}

function dateTime(ms: number): string {
  return new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function Schedules({ schedules, presets, modes, providers, live, actions, create, onCreated, only, children, editId, onEditDone, context }: Props) {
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

  // The form opens below the watchers: bring it into view.
  const form = useRef<HTMLDivElement>(null);
  const open = editing !== null;
  useEffect(() => {
    if (open) form.current?.scrollIntoView({ block: "nearest" });
  }, [open]);

  if (schedules === null) {
    return <p className="empty muted">This perch has no schedules (update the daemon).</p>;
  }
  const shown = only === undefined ? schedules : schedules.filter((s) => s.id === only);
  return (
    <div className="schedules">
      {children}
      {only === undefined && <div className="sched-bar">
        <span className="faint">
          {schedules.length === 0 ? "No schedules yet." : `${schedules.length} schedule${schedules.length > 1 ? "s" : ""}`}
        </span>
        <Button
          variant="primary"
          disabled={!live || editing !== null}
          onClick={() => setEditing(blank())}
        >
          <Icon name="plus" />
          New schedule
        </Button>
      </div>}
      <div ref={form}>
        {editing && (
          <ScheduleForm
            initial={editing}
            presets={presets}
            modes={modes}
            live={live}
            onSave={async (spec) => {
              const error = await actions.save(spec);
              if (!error) setEditing(null);
              return error;
            }}
            onCancel={() => setEditing(null)}
          />
        )}
      </div>
      <ul className="sched-list">
        {shown.map((s) => (
          <ScheduleCard key={s.id} schedule={s} provider={providers[s.preset]} live={live} actions={actions} onEdit={setEditing} detail={only === s.id} editRequested={editId === s.id} onEditDone={onEditDone} context={context} />
        ))}
      </ul>
    </div>
  );
}

function ScheduleCard({
  schedule: s,
  provider,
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
  live: boolean;
  actions: ScheduleActions;
  onEdit(spec: ScheduleSpec): void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [all, setAll] = useState(false);
  async function act(p: Promise<string | null>) {
    setError(null);
    setError(await p);
  }
  // Watchers get prompts cut short: edit the whole one.
  async function edit() {
    setError(null);
    if (!s.prompt_clipped) return onEdit({ ...s });
    const full = await actions.load(s.id);
    if (typeof full === "string") setError(full);
    else onEdit(full);
  }
  useEffect(() => {
    if (!editRequested) return;
    onEditDone();
    if (live) void edit();
  });

  const { runs, next_run } = s;
  const shown = all || detail ? runs : runs.slice(0, 5);
  return (
    <li className={`sched-card${s.enabled ? "" : " off"}`} data-schedule={s.id} tabIndex={0} ref={contextTarget(() => context(s.id, () => void edit()))}>
      <div className="sched-head">
        <Icon name="clock" />
        <span className="title">{visible(s.name)}</span>
        <AutomationBadge mode={s.permission_mode} />
        <label className="switch">
          <input
            type="checkbox"
            checked={s.enabled}
            disabled={!live}
            onChange={(e) => void act(actions.enable(s.id, e.target.checked, s.rev ?? 0))}
          />
          <span>{s.enabled ? "On" : "Off"}</span>
        </label>
      </div>
      <p className="sched-when">
        <span>{describeCron(s.cron)}</span>
        <span className="faint">
          {s.enabled && next_run ? `next ${dateTime(next_run)}` : s.enabled ? "no next run" : "paused"}
        </span>
      </p>
      <p className="sched-where muted">
        <span>{visible(s.preset)}</span>
        <code>{visible(s.cwd)}</code>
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
        <Button variant="quiet" disabled={!live} onClick={() => void act(actions.runNow(s.id, s.rev))}>
          Run now
        </Button>
        <Button variant="quiet" disabled={!live} onClick={() => void edit()}>
          Edit
        </Button>
        {confirm ? (
          <Button variant="deny" disabled={!live} onClick={() => void act(actions.remove(s.id, s.rev))}>
            Delete with history
          </Button>
        ) : (
          <Button variant="quiet" disabled={!live} onClick={() => setConfirm(true)}>
            Delete
          </Button>
        )}
      </div>
      {error && <p className="error">{error}</p>}
      {runs.length > 0 && (
        <ol className="runs" aria-label={`Runs of ${s.name}`}>
          {shown.map((r) => (
            <RunRow key={r.id} run={r} open={actions.open} />
          ))}
        </ol>
      )}
      {runs.length > 5 && (
        <Pressable className="link" onClick={() => setAll(!all)}>
          {all ? "Fewer runs" : `All ${runs.length} runs`}
        </Pressable>
      )}
    </li>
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
        <Pressable className="run" title="Open its pane" onClick={() => open(run.pane as PaneId)}>
          {body}
        </Pressable>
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

function ScheduleForm({
  initial,
  presets,
  modes,
  live,
  onSave,
  onCancel,
}: {
  initial: ScheduleSpec;
  presets: string[];
  modes: Record<string, string | null>;
  live: boolean;
  onSave(spec: ScheduleSpec): Promise<string | null>;
  onCancel(): void;
}) {
  const parsed = parseWhen(initial.cron);
  const [name, setName] = useState(initial.name);
  const [when, setWhen] = useState<When>(parsed.when);
  const [time, setTime] = useState(parsed.time);
  const [cron, setCron] = useState(initial.cron);
  const [preset, setPreset] = useState(initial.preset || presets[0] || "");
  const [cwd, setCwd] = useState(initial.cwd);
  const [prompt, setPrompt] = useState(initial.prompt);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if ((when === "daily" || when === "weekdays") && !parseTime(time)) {
      setError(TIME_ERROR);
      return;
    }
    setBusy(true);
    setError(
      await onSave({
        id: initial.id,
        rev: initial.rev,
        name,
        cron: buildCron(when, time, cron),
        preset,
        prompt,
        cwd,
        enabled,
      }),
    );
    setBusy(false);
  }
  return (
    <form className="sched-form" onSubmit={submit}>
      <span className="view-title">{initial.id ? "Edit schedule" : "New schedule"}</span>
      <label>
        <span>Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
      </label>
      <div className="sched-row">
        <label>
          <span>When</span>
          <Select value={when} onChange={(e) => setWhen(e.target.value as When)}>
            <option value="daily">Daily at</option>
            <option value="weekdays">Weekdays at</option>
            <option value="hourly">Hourly</option>
            <option value="cron">Cron expression</option>
          </Select>
        </label>
        {(when === "daily" || when === "weekdays") && (
          <div className="time-label">
            <span>Time</span>
            <TimeField value={time} onChange={setTime} label="Time" />
          </div>
        )}
        {when === "cron" && (
          <label className="grow">
            <span>Minute hour day month weekday</span>
            <input className="mono" value={cron} onChange={(e) => setCron(e.target.value)} required />
          </label>
        )}
      </div>
      <div className="sched-row">
        <label>
          <span>Agent preset</span>
          <Select value={preset} onChange={(e) => setPreset(e.target.value)} required>
            {presets.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </Select>
        </label>
        <label className="grow">
          <span>Folder</span>
          <input
            className="mono"
            value={cwd}
            onChange={(e) => setCwd(e.target.value)}
            placeholder="/path/to/project"
            required
          />
        </label>
      </div>
      {modeWarning(modes[preset]) && <p className="warning">{modeWarning(modes[preset])}</p>}
      <label>
        <span>Prompt</span>
        <textarea value={prompt} rows={4} onChange={(e) => setPrompt(e.target.value)} required />
      </label>
      <label className="check">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <span>On</span>
      </label>
      <p className="faint">
        Local time of the machine perch runs on. Approvals still wait in the inbox; a run never approves by itself.
        Auto or Bypass is picked on the schedule's card; changing the prompt, time, preset or folder puts it back to
        Ask.
      </p>
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <Button type="submit" variant="primary" disabled={!live || busy}>
          Save
        </Button>
        <Button variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

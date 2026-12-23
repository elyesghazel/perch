// The Automations page (screen 10, #162): schedules and watchers in one list
// with a filter by kind, one button to start a new one, and the runs of the
// last day under them. A schedule's or watcher's detail is its row, opened.
// With none yet, a box drafts one from a sentence.

import { type FormEvent, useEffect, useState } from "react";

import { visible } from "./agent";
import { type KnownFolder, readBack, readDetail, readSentence } from "./automation-describe.ts";
import { type DraftContext, type DraftOpen, DraftSheet } from "./automation-draft";
import { nearTime, OutcomeTag } from "./automation-row";
import { type Automation, kindCounts, type Kind, recentRuns, shows } from "./automation-list.ts";
import { Icon } from "./icons";
import { type ScheduleListProps, useSchedules } from "./schedules";
import { useWatchers, type WatcherListProps } from "./watchers";
import { Button, EmptyState, Input, Kbd, ListCard, ListHead, Pressable, RowButton, Segmented, cx, toast } from "./ui";

/** What Ctrl K asked the page to open; `n` makes a repeat count. */
export interface AutomationAsk {
  kind: "describe" | "hand";
  text?: string;
  n: number;
}

const EXAMPLES = [
  { text: "Every weekday at 08:00, summarise the open PRs", note: "Starts at a set time", icon: "clock" as const },
  { text: "When CI fails, find out why and tell me", note: "Starts when a CI run fails", icon: "branch" as const },
  { text: "When an issue labeled bug is opened, fix it in a branch and open a PR. Ask me first.", note: "Starts when an issue is opened, asks before each one", icon: "needCircle" as const },
];

export function Automations({ schedules, watchers, detail, ask, onAsked, folders }: {
  schedules: ScheduleListProps;
  /** null: this perch has no watchers. */
  watchers: WatcherListProps | null;
  /** One schedule's or watcher's detail: only its row, opened. */
  detail: boolean;
  /** Ctrl K: describe a new one, or the form by hand. */
  ask: AutomationAsk | null;
  onAsked(): void;
  /** Folders perch knows, for "in harbor" and the folder chip. */
  folders: KnownFolder[];
}) {
  const s = useSchedules(schedules);
  const w = useWatchers(watchers ?? { ...NO_WATCHERS, live: false });
  const live = schedules.live;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const [kind, setKind] = useState<Kind>("all");
  const [sentence, setSentence] = useState("");
  const [sheet, setSheet] = useState<DraftOpen | null>(null);

  useEffect(() => {
    if (!ask) return;
    onAsked();
    setSheet(ask.kind === "hand" ? { byHand: true } : { text: ask.text ?? "" });
    // Only a new ask opens the sheet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask?.n]);

  const counts = kindCounts(schedules.schedules, watchers?.watchers ?? null);
  const rows = [...(shows(kind, "schedule") ? s.rows : []), ...(watchers && shows(kind, "watcher") ? w.rows : [])];
  const runs = detail ? [] : recentRuns(schedules.schedules, watchers?.watchers ?? null, now);
  const reading = sentence.trim() ? readSentence(sentence, { folders }) : null;
  const canCreate = live && schedules.schedules !== null;

  function describe(event?: FormEvent) {
    event?.preventDefault();
    const text = sentence.trim();
    if (!text || !canCreate) return;
    setSheet({ text });
    setSentence("");
  }

  const ctx: DraftContext = {
    presets: schedules.presets,
    watcherPresets: watchers?.presets ?? [],
    providers: schedules.providers,
    colors: schedules.colors,
    folders,
    events: watchers !== null,
    live,
    request: watchers?.request ?? (async () => ({ Err: "This perch has no watchers." })),
  };

  const sheetNode = sheet && (
    <DraftSheet
      open={sheet}
      ctx={ctx}
      onClose={() => setSheet(null)}
      save={async (d) => ("schedule" in d ? schedules.actions.save(d.schedule) : w.saveNew(d.watcher))}
      full={(d) => {
        setSheet(null);
        if ("schedule" in d) s.startWith(d.schedule);
        else w.startWith(d.watcher);
      }}
    />
  );

  if (detail) {
    return (
      <div className="automations">
        {s.panel}
        {w.panel}
        {(s.rows.length > 0 || w.rows.length > 0) && (
          <ListCard className="auto-list" label="Automation">
            {[...s.rows, ...w.rows].map((row) => row.node)}
          </ListCard>
        )}
      </div>
    );
  }

  if (!counts.all && schedules.schedules !== null) {
    return (
      <div className="automations au-page">
        {s.panel}
        {w.panel}
        <div className="au-empty">
          <h1>Automations</h1>
          <p>Let Claude or Codex start on their own: at a set time, or when something happens in a repo, a mail folder, a folder of files or on a webhook.</p>
          <form className={cx("au-box", reading && "is-typed")} onSubmit={describe}>
            <label className="au-box-in">
              <Icon name="pencil" />
              <Input bare value={sentence} disabled={!canCreate} maxLength={8192}
                placeholder="Describe a new automation in one sentence"
                aria-label="Describe a new automation in one sentence"
                onChange={(e) => setSentence(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && setSentence("")} />
              {!reading && <Kbd>Ctrl K</Kbd>}
            </label>
            {reading && (
              <div className="au-box-read" role="status">
                <Icon name={reading.trigger === "time" ? "clock" : reading.trigger === "event" ? "bolt" : "pencil"} />
                <span className="au-box-read-t">
                  <b>{readBack(reading)}</b>
                  {readDetail(reading) && <span>{readDetail(reading)}</span>}
                </span>
                <Button size="small" type="submit" disabled={!canCreate}>
                  Draft it <Kbd>Enter</Kbd>
                </Button>
              </div>
            )}
          </form>
          <p className="au-box-note">perch drafts it, nothing runs until you turn it on</p>
          <section className="au-ex" aria-labelledby="au-ex-h">
            <h2 id="au-ex-h">Or start from one of these</h2>
            <div className="au-ex-list">
              {EXAMPLES.filter((ex) => watchers || ex.icon === "clock").map((ex) => (
                <Pressable key={ex.text} className="au-ex-row" disabled={!canCreate} onClick={() => setSheet({ text: ex.text })}>
                  <Icon name={ex.icon} />
                  <span>
                    <b>{ex.text}</b>
                    <small>{ex.note}</small>
                  </span>
                  <Icon name="chevRight" />
                </Pressable>
              ))}
            </div>
          </section>
          <p className="au-hand">
            Prefer fields?{" "}
            <Button size="small" disabled={!canCreate} onClick={() => setSheet({ byHand: true })}>
              <Icon name="sliders" />
              New automation by hand
            </Button>
          </p>
        </div>
        {sheetNode}
      </div>
    );
  }

  return (
    <div className="automations au-page">
      <div className="au-top">
        <div className="au-title">
          <h1>Automations</h1>
          <p>Schedules start a thread at a set time. Watchers start one when something happens.</p>
        </div>
        <Button variant="primary" className="au-new" disabled={!canCreate} onClick={() => setSheet({ byHand: true })}>
          <Icon name="plus" />
          <span>
            New<span className="au-new-long"> automation</span>
          </span>
        </Button>
        <Segmented<Kind>
          className="au-kinds"
          size="small"
          label="Kinds of automation"
          value={kind}
          onChange={setKind}
          options={[
            { value: "all", label: <>All <span className="au-seg-n">{counts.all}</span></> },
            { value: "schedule", label: <>Schedules <span className="au-seg-n">{counts.schedule}</span></> },
            ...(watchers ? [{ value: "watcher" as const, label: <>Watchers <span className="au-seg-n">{counts.watcher}</span></> }] : []),
          ]}
        />
        <span className="au-note">Permission mode is set per automation</span>
      </div>
      {s.panel}
      {w.panel}
      {schedules.schedules === null && <EmptyState compact title="This perch has no schedules (update perch)." />}
      {rows.length > 0 ? (
        <ListCard className="auto-list" label="Automations">
          {rows.map((row) => row.node)}
        </ListCard>
      ) : (
        schedules.schedules !== null && (
          <EmptyState compact title={kind === "watcher" ? "No watchers yet" : "No schedules yet"}>
            {kind === "watcher" ? "A watcher starts a thread when an issue, a CI failure, mail or a file arrives." : "A schedule starts a thread at a set time."}
          </EmptyState>
        )
      )}
      {runs.length > 0 && (
        <section className="auto-runs" aria-labelledby="auto-runs-h">
          <ListHead id="auto-runs-h" title="Recent runs" aside="Last 24 hours" />
          <ListCard>
            {runs.map((run) => {
              const body = (
                <>
                  <OutcomeTag outcome={run.outcome} title={run.outcome.word} />
                  <b>{visible(run.name)}</b>
                  <span className="auto-run-text">{visible(run.text)}</span>
                  <span className="auto-run-time">{nearTime(run.at, now)}</span>
                </>
              );
              const pane = run.pane;
              return pane !== undefined ? (
                <RowButton key={run.key} className="auto-run" title="Open its thread" onClick={() => schedules.actions.open(pane)}>
                  {body}
                </RowButton>
              ) : (
                <div key={run.key} className="auto-run">
                  {body}
                </div>
              );
            })}
          </ListCard>
        </section>
      )}
      {sheetNode}
    </div>
  );
}

/** Run now (a schedule) or Check now (a watcher), with a toast either way. */
export function runAutomation(a: Automation, schedules: ScheduleListProps, watchers: WatcherListProps | null) {
  if (a.kind === "schedule") {
    void schedules.actions.runNow(a.id, a.rev).then((e) => e && toast.fail("Couldn't start the run", e));
    return;
  }
  void watchers?.request({ op: "watcher_poll", id: a.id, rev: a.rev }).then((r) => {
    const body = "Err" in r ? null : (r.Ok as { ok?: boolean; error?: string } | null);
    const error = "Err" in r ? r.Err : body?.ok ? null : body?.error ?? "failed";
    if (error) toast.fail("Couldn't check the automation", error);
    else toast.ok("Checking now", { body: a.name });
  });
}

const NO_WATCHERS: Omit<WatcherListProps, "live"> = {
  watchers: [],
  presets: [],
  providers: {},
  colors: {},
  setMode: async () => null,
  request: async () => ({ Err: "This perch has no watchers." }),
  open: () => {},
  editId: null,
  onEditDone: () => {},
  context: () => [],
};

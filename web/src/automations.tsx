// The Automations page (the redesign of screen 10): schedules and watchers
// as one list of automations that start at a time or on an event. A box on
// top drafts one from a sentence; what waits on you sits above the cards; up
// to about eight show as cards, more as a dense list. One automation's detail
// is its row, opened, with its runs.

import { type FormEvent, useEffect, useMemo, useState } from "react";

import { type KnownFolder, readBack, readDetail, readSentence } from "./automation-describe.ts";
import { AutomationCard, AutomationLines, type CardActions, WaitingBanner } from "./automation-cards";
import { type DraftContext, type DraftOpen, DraftSheet } from "./automation-draft";
import { type Automation, automations, filterAutomations, type Layout, layoutFor, summaryLine, triggerCounts, type TriggerFilter } from "./automation-list.ts";
import type { ContextAction } from "./context-menu";
import { Icon } from "./icons";
import { type ScheduleListProps, useSchedules } from "./schedules";
import { useWatchers, waitingWatcherItems, type WatcherListProps } from "./watchers";
import { Button, EmptyState, IconButton, Input, Kbd, ListCard, Pressable, SearchField, Segmented, cx, toast } from "./ui";

/** What Ctrl K asked the page to open; `n` makes a repeat count. */
export interface AutomationAsk {
  kind: "describe" | "hand";
  text?: string;
  n: number;
}

const LAYOUT_KEY = "perch.automations.layout";

function savedLayout(): Layout | null {
  try {
    const v = localStorage.getItem(LAYOUT_KEY);
    return v === "cards" || v === "list" ? v : null;
  } catch {
    return null;
  }
}

const EXAMPLES = [
  { text: "Every weekday at 08:00, summarise the open PRs", note: "Starts at a set time", icon: "clock" as const },
  { text: "When CI fails, find out why and tell me", note: "Starts when a CI run fails", icon: "branch" as const },
  { text: "When an issue labeled bug is opened, fix it in a branch and open a PR. Ask me first.", note: "Starts when an issue is opened, asks before each one", icon: "needCircle" as const },
];

export function Automations({ schedules, watchers, detail, ask, onAsked, folders, threadName, onOpen }: {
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
  threadName?(agent: string): string | undefined;
  /** Opens one automation's detail. */
  onOpen(a: Automation): void;
}) {
  const s = useSchedules(schedules);
  const w = useWatchers(watchers ?? { ...NO_WATCHERS, live: false });
  const live = schedules.live;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const list = useMemo(
    () => automations(schedules.schedules, watchers?.watchers ?? null, now, threadName),
    [schedules.schedules, watchers?.watchers, now, threadName],
  );
  const [trigger, setTrigger] = useState<TriggerFilter>("all");
  const [filter, setFilter] = useState("");
  const [chosen, setChosen] = useState<Layout | null>(savedLayout);
  const [sentence, setSentence] = useState("");
  const [sheet, setSheet] = useState<DraftOpen | null>(null);
  const waiting = waitingWatcherItems(watchers?.watchers ?? null);

  useEffect(() => {
    if (!ask) return;
    onAsked();
    setSheet(ask.kind === "hand" ? { byHand: true } : { text: ask.text ?? "" });
    // Only a new ask opens the sheet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask?.n]);

  const counts = triggerCounts(list);
  const shown = filterAutomations(list, trigger, filter);
  const layout = layoutFor(list.length, chosen);
  const reading = sentence.trim() ? readSentence(sentence, { folders }) : null;
  const canCreate = live && schedules.schedules !== null;

  function pickLayout(l: Layout) {
    setChosen(l);
    try {
      localStorage.setItem(LAYOUT_KEY, l);
    } catch {
      // Private mode: the choice lasts this session.
    }
  }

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

  const act: CardActions = {
    live,
    provider: (p) => schedules.providers[p],
    color: (p) => schedules.colors[p],
    enable: (a, on) => {
      if (a.kind === "schedule") {
        void schedules.actions.enable(a.id, on, a.rev).then((e) => e && toast.fail("Couldn't switch the automation", e));
      } else {
        void watchers?.request({ op: "watcher_enable", id: a.id, rev: a.rev, enabled: on }).then((r) => {
          const error = "Err" in r ? r.Err : (r.Ok as { ok?: boolean; error?: string } | null)?.ok ? null : (r.Ok as { error?: string } | null)?.error ?? "failed";
          if (error) toast.fail("Couldn't switch the automation", error);
          else toast.ok(on ? "Automation turned on" : "Automation paused", { body: a.name });
        });
      }
    },
    run: (a) => runAutomation(a, schedules, watchers),
    open: onOpen,
    context: (a): ContextAction[] => (a.kind === "schedule" ? schedules.context(a.id, () => schedules.actions.load(a.id).then((spec) => typeof spec !== "string" && s.startWith(spec))) : watchers?.context(a.id, () => {
      const meta = watchers.watchers.find((x) => x.id === a.id);
      if (meta) w.startWith(meta);
    }, !w.idle) ?? []),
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

  const box = (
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
  );

  if (!list.length && schedules.schedules !== null) {
    return (
      <div className="automations au-page">
        {s.panel}
        {w.panel}
        <div className="au-empty">
          <h1>Automations</h1>
          <p>Let Claude or Codex start on their own: at a set time, or when something happens in a repo, a mail folder, a folder of files or on a webhook.</p>
          {box}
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
      <div className="au-head">
        <div>
          <h1>Automations</h1>
          <p>{summaryLine(list, now)}</p>
        </div>
        <Button disabled={!canCreate} onClick={() => setSheet({ byHand: true })}>
          <Icon name="sliders" />
          New by hand
        </Button>
      </div>
      {s.panel}
      {w.panel}
      {schedules.schedules === null && <EmptyState compact title="This perch has no schedules (update perch)." />}
      {box}
      <div className="au-bar">
        <Segmented<TriggerFilter>
          label="Starts"
          value={trigger}
          onChange={setTrigger}
          options={[
            { value: "all", label: <>All <span className="au-seg-n">{counts.all}</span></> },
            { value: "time", label: <>At a time <span className="au-seg-n">{counts.time}</span></> },
            ...(watchers ? [{ value: "event" as const, label: <>On an event <span className="au-seg-n">{counts.event}</span></> }] : []),
          ]}
        />
        <SearchField className="au-filter" value={filter} placeholder="Filter" aria-label="Filter automations" onChange={(e) => setFilter(e.target.value)} />
        <span className="au-layout" role="group" aria-label="Layout">
          <IconButton size="small" label="Cards" aria-pressed={layout === "cards"} onClick={() => pickLayout("cards")}>
            <Icon name="grid" />
          </IconButton>
          <IconButton size="small" label="List" aria-pressed={layout === "list"} onClick={() => pickLayout("list")}>
            <Icon name="listCheck" />
          </IconButton>
        </span>
      </div>
      {waiting.slice(0, 1).map((x) => (
        <WaitingBanner key={x.item.id} waiting={x} live={live} request={ctx.request} provider={schedules.providers[x.watcher.action.preset]} now={now} />
      ))}
      {shown.length === 0 ? (
        <EmptyState compact title="Nothing matches.">Clear the filter or pick All.</EmptyState>
      ) : layout === "cards" ? (
        <div className="au-grid">
          {shown.map((a) => <AutomationCard key={a.key} a={a} act={act} now={now} />)}
        </div>
      ) : (
        <AutomationLines list={shown} act={act} now={now} />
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

// The Automations page (screen 10, #162): schedules and watchers in one list
// with a filter by kind, one button to start either, and the runs of the last
// day under them. A schedule's or watcher's detail is its row, opened.

import { type ReactNode, useState } from "react";

import { visible } from "./agent";
import { nearTime, type Outcome, OutcomeTag } from "./automation-row";
import { Icon } from "./icons";
import type { PaneId, ScheduleMeta, WatcherMeta } from "./protocol";
import { runOutcome, type ScheduleListProps, useSchedules } from "./schedules";
import { itemOutcome, useWatchers, type WatcherListProps } from "./watchers";
import { EmptyState, ListCard, MenuButton, MenuItem, NavTabs, Pressable } from "./ui";

type Kind = "all" | "schedule" | "watcher";

const DAY = 24 * 60 * 60 * 1000;

interface RecentRun {
  key: string;
  at: number;
  name: string;
  text: string;
  outcome: Outcome;
  pane?: PaneId;
}

/** Every run and watcher item of the last day, newest first. */
function recentRuns(schedules: ScheduleMeta[], watchers: WatcherMeta[], now: number): RecentRun[] {
  const runs: RecentRun[] = [
    ...schedules.flatMap((s) => s.runs.filter((r) => now - r.started_ms < DAY).map((r) => ({
      key: `r${r.id}`,
      at: r.started_ms,
      name: s.name,
      text: r.reason ?? r.summary ?? (r.status === "running" ? "working" : ""),
      outcome: runOutcome[r.status],
      pane: r.pane,
    }))),
    ...watchers.flatMap((w) => w.items.filter((i) => now - i.created_ms < DAY).map((i) => ({
      key: `i${i.id}`,
      at: i.created_ms,
      name: w.name,
      text: [i.title, i.reason].filter(Boolean).join(" · "),
      outcome: itemOutcome[i.status],
      pane: i.pane,
    }))),
  ];
  return runs.sort((a, b) => b.at - a.at).slice(0, 8);
}

export function Automations({ schedules, watchers, detail, open }: {
  schedules: ScheduleListProps;
  /** null: this perch has no watchers. */
  watchers: WatcherListProps | null;
  /** One schedule's or watcher's detail: only its row, opened. */
  detail: boolean;
  open(pane: PaneId): void;
}) {
  const [kind, setKind] = useState<Kind>("all");
  const s = useSchedules(schedules);
  const w = useWatchers(watchers ?? { ...NO_WATCHERS, live: false });
  const scheduleList = schedules.schedules ?? [];
  const watcherList = watchers?.watchers ?? [];
  const rows = [
    ...(kind !== "watcher" ? s.rows : []),
    ...(kind !== "schedule" && watchers ? w.rows : []),
  ];
  const total = scheduleList.length + watcherList.length;
  const runs = detail ? [] : recentRuns(scheduleList, watcherList, Date.now());
  const live = schedules.live;

  const menu = (label: ReactNode, className: string) => (
    <MenuButton label="New automation" variant="primary" content={label} disabled={!live} className={className}>
      {(close) => (
        <>
          <MenuItem disabled={!s.canNew || schedules.schedules === null} onClick={() => { close(); s.startNew(); }}>
            <Icon name="clock" />
            New schedule
          </MenuItem>
          {watchers && (
            <>
              <MenuItem disabled={!w.idle} onClick={() => { close(); w.startNew(); }}>
                <Icon name="bolt" />
                New watcher
              </MenuItem>
              <MenuItem disabled={!w.idle} onClick={() => { close(); w.startDescribe(); }}>
                <Icon name="pencil" />
                Describe a watcher
              </MenuItem>
            </>
          )}
        </>
      )}
    </MenuButton>
  );

  return (
    <div className="automations">
      {!detail && (
        <>
          <div className="auto-head">
            <div>
              <h1>Automations</h1>
              <p>Schedules start a thread at a set time. Watchers start one when something happens.</p>
            </div>
            {menu(
              <>
                <Icon name="plus" />
                New automation
              </>,
              "auto-new",
            )}
          </div>
          <div className="auto-bar">
            <NavTabs<Kind>
              label="Kinds of automation"
              value={kind}
              onChange={setKind}
              tabs={[
                { value: "all", label: "All", count: total || undefined },
                { value: "schedule", label: "Schedules", count: scheduleList.length || undefined },
                ...(watchers ? [{ value: "watcher" as const, label: "Watchers", count: watcherList.length || undefined }] : []),
              ]}
            />
            <span className="auto-bar-note">Permission mode is set per automation</span>
            {menu(
              <>
                <Icon name="plus" />
                New
              </>,
              "auto-new-short",
            )}
          </div>
        </>
      )}
      {s.panel}
      {w.panel}
      {schedules.schedules === null && <p className="empty muted">This perch has no schedules (update the daemon).</p>}
      {rows.length > 0 ? (
        <ListCard className="auto-list" label="Automations">
          {rows.map((row) => row.node)}
        </ListCard>
      ) : (
        !detail && schedules.schedules !== null && (
          <EmptyState title={kind === "watcher" ? "No watchers yet" : kind === "schedule" ? "No schedules yet" : "No automations yet"}>
            A schedule starts a thread at a set time, a watcher when an issue, a CI failure, mail or a file arrives.
          </EmptyState>
        )
      )}
      {runs.length > 0 && (
        <section className="auto-runs" aria-labelledby="auto-runs-h">
          <div className="auto-runs-head">
            <h2 id="auto-runs-h">Recent runs</h2>
            <span>Last 24 hours</span>
          </div>
          <ListCard>
            {runs.map((run) => {
              const body = (
                <>
                  <OutcomeTag outcome={run.outcome} title={run.outcome.word} />
                  <b>{visible(run.name)}</b>
                  <span className="auto-run-text">{visible(run.text)}</span>
                  <span className="auto-run-time">{nearTime(run.at)}</span>
                </>
              );
              const pane = run.pane;
              return pane !== undefined ? (
                <Pressable key={run.key} className="auto-run" title="Open its thread" onClick={() => open(pane)}>
                  {body}
                </Pressable>
              ) : (
                <div key={run.key} className="auto-run">
                  {body}
                </div>
              );
            })}
          </ListCard>
        </section>
      )}
    </div>
  );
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

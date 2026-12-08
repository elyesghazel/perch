// The overview (#162, mockup 01): the task box, then every thread that wants
// a look, grouped Needs you / Running / Done, one row each; on the right
// Usage as the providers report it, the agent accounts and the latest
// activity. Settled and idle threads stay out (the sidebar lists them).
// Plan progress shows only when the agent keeps a plan; otherwise the row
// says how long the current turn runs.

import { type ReactNode, useEffect, useState } from "react";
import { type FeedEvent, type FeedKind, feedLabel } from "./activity-feed";
import { inputSummary, providerName, quickAllow, visible } from "./agent";
import { terminalApproves } from "./approve";
import { type ContextAction, contextTarget, openContextMenu } from "./context-menu";
import { Icon, type IconName, ProviderMark } from "./icons";
import { type InboxActions } from "./inbox";
import { plainText } from "./markdown";
import { duration } from "./meters";
import { activity } from "./model";
import { type Account, brandName, defaultName } from "./model-choice";
import { BYPASS, BypassBadge } from "./modes";
import {
  type AutomationLine,
  type OverviewItem,
  changedAt,
  overviewGroups,
  planProgress,
} from "./overview-groups";
import { panePreview } from "./preview";
import type { PaneId, PaneMeta } from "./protocol";
import { useThreadTitle } from "./thread-titles";
import { type UsageRow } from "./usage";
import {
  Button,
  Card,
  CardHead,
  EmptyState,
  FeedRow,
  IconButton,
  ListCard,
  ListHead,
  ListRow,
  MeterRow,
  Pressable,
  ProgressBar,
  ProviderAvatar,
  StatusTag,
  type StatusTone,
  TaskRow,
} from "./ui";

interface OverviewProps {
  projects: ProjectList;
  live: boolean;
  actions: InboxActions;
  context(pane: PaneMeta): ContextAction[];
  /** The new-task box on top; absent where none can be started. */
  taskBox?: ReactNode;
  /** The agent presets, for each thread's account colour and the Agents card. */
  accounts: Account[];
  /** Usage per account; null with a daemon that reports none. */
  usage: UsageRow[] | null;
  feed: FeedEvent[];
  automations: AutomationLine | null;
  onAutomations(): void;
  onManageAgents(): void;
}

type ProjectList = Parameters<typeof overviewGroups>[0];

/** "14:07" today, "Mon 14:07" on another day. */
function clock(ms: number): string {
  const at = new Date(ms);
  const today = at.toDateString() === new Date().toDateString();
  return at.toLocaleString([], { weekday: today ? undefined : "short", hour: "2-digit", minute: "2-digit" });
}

/** "just now", "12 min ago", "3 h ago", "2 d ago". */
function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

/** The time now in ms, ticking every second while `on`, else every 30. */
function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), on ? 1000 : 30_000);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}

/** The account a pane runs from (Settings > Providers). */
function accountOf(accounts: Account[], pane: PaneMeta): Account | undefined {
  const agent = pane.agent;
  if (!agent) return undefined;
  return accounts.find((a) => a.provider === agent.provider && a.preset === agent.preset) ??
    (agent.preset ? undefined : accounts.find((a) => a.provider === agent.provider));
}

/** The part of a preset's name that tells it from its provider ("work"). */
function accountLabel(account: Account): string {
  const own = account.preset.startsWith(`${account.provider}-`) ? account.preset.slice(account.provider.length + 1) : account.preset;
  return own && own !== account.provider ? own.charAt(0).toUpperCase() + own.slice(1) : "";
}

export function Overview(props: OverviewProps) {
  const { projects } = props;
  const groups = overviewGroups(projects, activity);
  const now = useTick(groups.running.some((i) => i.activity === "working"));
  const listed = groups.needs.length + groups.running.length + groups.done.length;
  const any = projects.some((p) => p.workspaces.some((w) => w.agents.length));
  const row = (item: OverviewItem) => <Row key={item.pane.id} item={item} now={now} {...props} />;
  const quiet = [
    groups.idle ? `${groups.idle} idle` : "",
    groups.settled ? `${groups.settled} settled` : "",
  ].filter(Boolean);
  return (
    <div className="overview">
      <div className="ov">
        <div className="ov-main">
          {props.taskBox}
          {props.automations && <Automations line={props.automations} onOpen={props.onAutomations} />}
          {groups.needs.length > 0 && (
            <section aria-labelledby="ov-needs">
              <ListHead id="ov-needs" tone="need" title="Needs you" count={groups.needs.length} />
              <ListCard>{groups.needs.map(row)}</ListCard>
            </section>
          )}
          {groups.running.length > 0 && (
            <section aria-labelledby="ov-running">
              <ListHead id="ov-running" title="Running" count={groups.running.length} aside="Elapsed time of the current turn" />
              <ListCard>{groups.running.map(row)}</ListCard>
            </section>
          )}
          {groups.done.length > 0 && (
            <section aria-labelledby="ov-done">
              <ListHead id="ov-done" title="Done" count={groups.done.length} />
              <ListCard>{groups.done.map(row)}</ListCard>
            </section>
          )}
          {listed === 0 && (
            <EmptyState title={any ? "Nothing needs a look" : "No agents yet"}>
              {any ? "Every thread is idle or settled. The sidebar lists them." : "Describe a task above to start one."}
            </EmptyState>
          )}
          {quiet.length > 0 && listed > 0 && (
            <p className="ov-quiet">
              {quiet.join(" and ")} {groups.idle + groups.settled === 1 ? "thread is" : "threads are"} not listed.
              {groups.settled ? " A settled thread comes back with its next message." : ""}
            </p>
          )}
        </div>
        <aside className="ov-side" aria-label="Usage, agents and activity">
          {props.usage && props.usage.length > 0 && <UsageCard rows={props.usage} accounts={props.accounts} />}
          <AgentsCard projects={projects} accounts={props.accounts} onManage={props.onManageAgents} />
          <ActivityCard feed={props.feed} projects={projects} open={props.actions.open} />
        </aside>
      </div>
    </div>
  );
}

function Automations({ line, onOpen }: { line: AutomationLine; onOpen(): void }) {
  return (
    <div className="ov-auto">
      <Icon name="bolt" />
      <span className="ov-auto-t">
        {line.next && (
          <span>
            <b>{visible(line.next.name)}</b> runs at {clock(line.next.at)}
          </span>
        )}
        {line.next && line.last && <span className="ov-auto-sep" aria-hidden="true">·</span>}
        {line.last && (
          <span>
            <b>{visible(line.last.name)}</b> fired at {clock(line.last.at)}
          </span>
        )}
      </span>
      <Pressable className="ov-auto-go" onClick={onOpen}>
        Automations
        <Icon name="chevRight" />
      </Pressable>
    </div>
  );
}

const TOOL_VERB: Record<string, string> = { Bash: "Run", exec_command: "Run", shell: "Run", local_shell: "Run" };

function Row({ item, now, live, actions, context, accounts }: OverviewProps & { item: OverviewItem; now: number }) {
  const { pane } = item;
  const titleOf = useThreadTitle();
  const account = accountOf(accounts, pane);
  const first = pane.agent?.pending[0];
  const question = first?.questions?.[0];
  const parked = item.activity === "parked";
  const failed = item.activity === "exited" && pane.exited !== null && pane.exited !== 0;
  const plan = item.activity === "working" ? planProgress(pane) : null;
  const said = panePreview(pane);

  let preview: ReactNode = said || null;
  if (item.activity === "needs" && first) {
    // The request as asked: a command keeps every character.
    preview = question ? (
      <span>{visible(plainText(question.question))}</span>
    ) : (
      <>
        <span>{TOOL_VERB[first.tool_name] ?? visible(first.tool_name)}</span>
        <code>{inputSummary(first.input, first.tool_name)}</code>
      </>
    );
  } else if (item.activity === "working") {
    const step = pane.agent?.plan?.items.find((i) => i.status === "in_progress");
    preview = step ? visible(step.active || step.text) : said || "Working";
  } else if (parked) {
    const limit = pane.agent?.limit;
    const resume = limit?.resume_at ? `, resumes ${clock(limit.resume_at * 1000)}` : ", resume by hand";
    preview = `Paused at ${limit ? `${providerName(limit.provider)}'s` : "the"} usage limit${resume}`;
  } else if (item.activity === "done" || item.activity === "exited") {
    const tag = failed ? (
      <StatusTag tone="bad" icon={<Icon name="failCircle" />}>Failed</StatusTag>
    ) : (
      <StatusTag tone="done" icon={<Icon name="doneCircle" />}>{item.activity === "exited" ? "Exited" : "Done"}</StatusTag>
    );
    preview = (
      <>
        {tag}
        <span>{said || (failed ? `exit ${pane.exited}` : "")}</span>
      </>
    );
  }

  let time: ReactNode = null;
  if (item.activity === "working") {
    const started = pane.agent?.meters?.turn_started_ms;
    time = started ? duration(now - started) : null;
  } else if (parked) {
    const at = pane.agent?.limit?.resume_at;
    time = <StatusTag tone="pause" icon={<Icon name="pauseCircle" />}>{at ? clock(at * 1000) : "Paused"}</StatusTag>;
  } else if (item.activity !== "needs") {
    const at = changedAt(pane);
    time = at ? ago(at, now) : null;
  }

  const answer = actions.answer(pane.id);
  const allow = first !== undefined && quickAllow(first);
  function key(bytes: string) {
    actions.keys(pane.id, bytes);
    actions.dismiss(pane.id);
  }
  const buttons: ReactNode[] = [];
  if (item.activity === "needs" && pane.agent && first) {
    if (question) {
      buttons.push(<Button key="answer" size="small" variant="primary" onClick={() => actions.open(pane.id)}>Answer</Button>);
    } else {
      buttons.push(
        <Button key="deny" size="small" disabled={!live} onClick={() => void answer(first, "deny")}>Deny</Button>,
        allow ? (
          <Button key="allow" size="small" variant="primary" disabled={!live} title={`Allow ${visible(first.tool_name)}`}
            onClick={() => void answer(first, "allow")}>Allow</Button>
        ) : (
          <Button key="review" size="small" variant="primary" title="Part of the request is hidden here: open it to read all of it"
            onClick={() => actions.open(pane.id)}>Review</Button>
        ),
      );
    }
  } else if (item.activity === "needs" && !pane.agent && terminalApproves(pane)) {
    buttons.push(
      <Button key="deny" size="small" disabled={!live} title="Press Esc in the pane: declines and stops the agent"
        onClick={() => key("\x1b")}>Deny</Button>,
      <Button key="approve" size="small" variant="primary" disabled={!live}
        title="Press Enter in the pane: accepts the highlighted option" onClick={() => key("\r")}>Approve</Button>,
    );
  } else if (parked && pane.agent) {
    buttons.push(<Button key="resume" size="small" variant="quiet" disabled={!live} onClick={() => void actions.resume(pane.id)}>Resume now</Button>);
  }

  const where = item.parent ? `in ${titleOf(item.parent)}` : item.where;
  const bypass = <BypassBadge mode={pane.agent?.permission_mode} />;
  return (
    <TaskRow
      data-pane={pane.id}
      ref={contextTarget(() => context(pane))}
      tone={item.activity === "needs" ? "need" : undefined}
      hint={[titleOf(pane), pane.branch ? `on ${pane.branch}` : "", said].filter(Boolean).join("\n")}
      onOpen={() => actions.open(pane.id)}
      lead={
        <ProviderAvatar
          mark={pane.agent ? <ProviderMark provider={pane.agent.provider} /> : <Icon name="term" />}
          color={account?.color}
          label={pane.agent ? [providerName(pane.agent.provider), account ? accountLabel(account) : ""].filter(Boolean).join(", ") : "Terminal"}
        />
      }
      title={titleOf(pane)}
      where={where}
      preview={preview}
      aside={
        plan || pane.agent?.permission_mode === BYPASS ? (
          <>
            {bypass}
            {plan && (
              <>
                <ProgressBar value={plan.done} max={plan.total} label="Plan" />
                {plan.done} of {plan.total}
              </>
            )}
          </>
        ) : undefined
      }
      time={time}
      actions={
        <>
          {buttons}
          <IconButton
            className="k-task-more"
            size="small"
            label="More"
            aria-haspopup="menu"
            onClick={(event) => openContextMenu(event.currentTarget)}
          >
            <Icon name="more" />
          </IconButton>
        </>
      }
    />
  );
}

function UsageCard({ rows, accounts }: { rows: UsageRow[]; accounts: Account[] }) {
  const read = Math.max(0, ...rows.map((r) => r.updatedAt));
  return (
    <Card className="ov-card">
      <CardHead title="Usage" aside={read ? `Reported ${clock(read * 1000)}` : undefined} />
      {rows.map((row) => {
        const account = accounts.find((a) => a.provider === row.provider && a.preset === row.label);
        const label = account ? accountLabel(account) : row.suffix;
        const resume = row.resumesAt ?? row.fiveHour?.resets_at ?? null;
        const five = row.atLimit && row.paused.length ? 100 : (row.fiveHour?.used ?? null);
        return (
          <div key={row.account ?? row.provider} className="ov-use">
            <div className="ov-use-h">
              <ProviderAvatar size="small" mark={<ProviderMark provider={row.provider} />} color={account?.color} />
              <b>{brandName(row.provider)}</b>
              {label && <span className="ov-use-acct">{label}</span>}
              <span className={row.atLimit ? "ov-use-rs is-bad" : "ov-use-rs"}>
                {row.atLimit
                  ? resume ? `Limit until ${clock(resume * 1000)}` : "At the limit"
                  : row.fiveHour?.resets_at ? `Resets ${clock(row.fiveHour.resets_at * 1000)}` : ""}
              </span>
            </div>
            {row.note && row.updatedAt === 0 ? (
              <p className="ov-use-note">{visible(row.note)}</p>
            ) : (
              <>
                <MeterRow label="5 h" value={five} tone={five !== null && five >= 100 ? "bad" : undefined} />
                <MeterRow label="Week" value={row.weekly?.used ?? null} tone={(row.weekly?.used ?? 0) >= 100 ? "bad" : undefined} />
              </>
            )}
          </div>
        );
      })}
    </Card>
  );
}

function AgentsCard({ projects, accounts, onManage }: { projects: ProjectList; accounts: Account[]; onManage(): void }) {
  const panes = projects.flatMap((p) => p.workspaces.flatMap((w) => w.agents.map((a) => a.pane)));
  const shown = accounts.filter((a) => a.preset || panes.some((p) => p.agent?.provider === a.provider));
  if (!shown.length) return null;
  return (
    <Card className="ov-card">
      <CardHead
        title="Agents"
        aside={
          <Pressable className="link" onClick={onManage}>
            Manage
          </Pressable>
        }
      />
      {shown.map((account) => {
        const open = panes.filter((p) => accountOf(accounts, p) === account && !p.agent?.archived && p.parent === null).length;
        const model = defaultName(account);
        const note = [accountLabel(account), model].filter(Boolean).join(" · ");
        return (
          <ListRow
            key={`${account.provider}:${account.preset}`}
            lead={<ProviderAvatar mark={<ProviderMark provider={account.provider} />} color={account.color} />}
            title={brandName(account.provider)}
            note={note || undefined}
            end={<span className="ov-open">{open} open</span>}
          />
        );
      })}
    </Card>
  );
}

const FEED_LOOK: Record<FeedKind, { tone: StatusTone; icon: IconName }> = {
  finished: { tone: "done", icon: "doneCircle" },
  needs: { tone: "need", icon: "needCircle" },
  command: { tone: "need", icon: "needCircle" },
  edit: { tone: "need", icon: "needCircle" },
  question: { tone: "need", icon: "needCircle" },
  permission: { tone: "need", icon: "needCircle" },
  failed: { tone: "bad", icon: "failCircle" },
  parked: { tone: "pause", icon: "pauseCircle" },
};

const FEED_SHOWN = 5;

function ActivityCard({ feed, projects, open }: { feed: FeedEvent[]; projects: ProjectList; open(pane: PaneId): void }) {
  const titleOf = useThreadTitle();
  const panes = new Map(projects.flatMap((p) => p.workspaces.flatMap((w) => w.agents.map((a) => [a.pane.id, a.pane] as const))));
  const events = feed.filter((e) => panes.has(e.pane)).slice(0, FEED_SHOWN);
  return (
    <Card className="ov-card">
      <CardHead title="Activity" />
      {events.length === 0 && <p className="ov-card-empty">Nothing yet. Finished threads and requests show here.</p>}
      {events.map((event) => {
        const look = FEED_LOOK[event.kind];
        const pane = panes.get(event.pane)!;
        return (
          <FeedRow
            key={event.key}
            icon={<StatusTag tone={look.tone} icon={<Icon name={look.icon} />} />}
            title={feedLabel[event.kind]}
            time={clock(event.at)}
            detail={titleOf(pane)}
            onClick={() => open(event.pane)}
          />
        );
      })}
    </Card>
  );
}

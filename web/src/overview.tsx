import { contextTarget, type ContextAction } from "./context-menu";
// Every agent in every workspace on one page, the ones that need you first,
// with what each said last. Structured agents also show how full their context
// is, their cost and run time (see meters.tsx); plan progress is not in the
// daemon's state, so it is not shown.

import { Icon } from "./icons";
import { plainText } from "./markdown";
import { useThreadTitle } from "./thread-titles";
import { Avatar } from "./sidebar";
import { BypassBadge } from "./modes";
import { inputSummary, providerName, quickAllow, visible } from "./agent";
import { terminalApproves } from "./approve";
import { type InboxActions } from "./inbox";
import { Meters } from "./meters";
import { type MapBox, layoutMap } from "./splits";
import { splitSettled } from "./threads";
import {
  type Activity,
  type ProjectView,
  activity,
  activityLabel,
  parkedNote,
  basename,
  byUrgency,
  ringTime,
} from "./model";
import type { PaneMeta } from "./protocol";
import { Button, Pressable } from "./ui";

interface Card {
  pane: PaneMeta;
  activity: Activity;
  where: string;
  parent: string | null;
  /** Set when the pane shares its workspace's screen (#123). */
  split: { map: MapBox[]; others: string[] } | null;
}

const order: Activity[] = ["needs", "working", "done", "idle", "exited"];

export function overviewCards(projects: ProjectView[]): Card[] {
  return projects
    .flatMap((project) =>
      project.workspaces.flatMap((w) => {
        const map = layoutMap(w.ws.root);
        const titles = new Map(w.agents.map((a) => [a.pane.id, a.pane.title]));
        return splitSettled(w.agents).shown.map(({ pane }) => {
          const parent = w.agents.find((a) => a.pane.id === pane.parent)?.pane.title ?? null;
          const where = project.key ? `${project.label} / ${w.label}` : w.label;
          // A pane that is no agent is a shell, which has no card of its own.
          const others = map.filter((b) => b.pane !== pane.id).map((b) => titles.get(b.pane) ?? "a shell");
          const split = others.length ? { map, others } : null;
          return { pane, activity: activity(pane), where, parent, split };
        });
      }),
    )
    .sort((a, b) => byUrgency(a.activity, b.activity) || ringTime(b.pane) - ringTime(a.pane));
}

interface OverviewProps {
  projects: ProjectView[];
  live: boolean;
  actions: InboxActions;
  context(pane: PaneMeta): ContextAction[];
}

export function Overview({ projects, live, actions, context }: OverviewProps) {
  const cards = overviewCards(projects);
  if (!cards.length) {
    const settled = projects.some((p) => p.workspaces.some((w) => w.agents.length));
    return (
      <div className="overview">
        <p className="empty muted">{settled ? "Every thread is settled. Find them under Settled." : "No agents yet."}</p>
      </div>
    );
  }
  const groups = order
    .map((a) => ({ activity: a, cards: cards.filter((c) => c.activity === a) }))
    .filter((g) => g.cards.length);
  return (
    <div className="overview">
      <div className="view-head">
        <span className="view-title">All agents</span>
        <span className="ov-counts">
          {groups.map((group) => (
            <span key={group.activity} className={`ov-count ${group.activity}`}>
              <span className="sd" aria-hidden="true" />
              {activityLabel[group.activity]}
              <b>{group.cards.length}</b>
            </span>
          ))}
        </span>
        <span className="spacer" />
        <span className="faint ov-order">Needs you first</span>
      </div>
      <ul className="ov-grid">
        {groups.flatMap((group) =>
          group.cards.map((card) => <AgentCard key={card.pane.id} card={card} live={live} actions={actions} context={context} />),
        )}
      </ul>
    </div>
  );
}

function AgentCard({ card, live, actions, context }: { card: Card; live: boolean; actions: InboxActions; context: OverviewProps["context"] }) {
  const { pane } = card;
  const titleOf = useThreadTitle();
  const said = pane.ring?.message || pane.last_message;
  // Shown as plain text. A request that waits for you stays as written: it
  // can be a command, where * and _ count.
  const message = said && card.activity !== "needs" ? plainText(said) : said;
  const details = [
    pane.branch ? `on ${pane.branch}` : null,
    // The folder, unless the workspace is already named after it.
    pane.cwd && !card.where.endsWith(basename(pane.cwd)) ? basename(pane.cwd) : null,
    card.parent ? `sub-agent of ${card.parent}` : null,
    pane.exited !== null ? `exit ${pane.exited}` : null,
  ].filter(Boolean);

  function key(bytes: string) {
    actions.keys(pane.id, bytes);
    actions.dismiss(pane.id);
  }

  return (
    <li className={`agent-card ${card.activity}`} data-pane={pane.id} ref={contextTarget(() => context(pane))}>
      <Pressable className="card-head" onClick={() => actions.open(pane.id)}>
        <Avatar pane={pane} state={card.activity} label={pane.agent ? providerName(pane.agent.provider) : undefined} />
        <span className="title">{titleOf(pane)}</span>
        <BypassBadge mode={pane.agent?.permission_mode} />
        <span className="faint">{pane.agent ? "chat" : "terminal"}</span>
        <span className="state">{activityLabel[card.activity]}</span>
      </Pressable>
      <p className="where muted">
        <Icon name="branch" />
        <span>{card.where}</span>
      </p>
      {card.split && (
        <Pressable className="split-note muted" title="Open the split" onClick={() => actions.open(pane.id)}>
          <span className="split-map" aria-hidden="true">
            {card.split.map.map((b) => (
              <span
                key={b.pane}
                className={b.pane === pane.id ? "here" : undefined}
                style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }}
              />
            ))}
          </span>
          <span className="split-with">Split with {card.split.others.map((t) => visible(t)).join(", ")}</span>
        </Pressable>
      )}
      {message ? <p className="message">{visible(message)}</p> : <p className="message muted">{said ? "No text to preview." : "No message yet."}</p>}
      {details.length > 0 && <p className="details muted">{details.join(" · ")}</p>}
      {pane.agent && <Meters agent={pane.agent} className="m-card" />}
      {(card.activity === "needs" || card.activity === "parked") && pane.agent && (
        <AgentActions pane={pane} live={live} actions={actions} />
      )}
      {card.activity === "needs" && !pane.agent && (
        <div className="actions">
          {terminalApproves(pane) && (
            <>
              <Button
                variant="primary"
                disabled={!live}
                title="Press Enter in the pane: accepts the highlighted option"
                onClick={() => key("\r")}
              >
                Approve
              </Button>
              <Button
                variant="deny"
                disabled={!live}
                title="Press Esc in the pane: declines and stops the agent"
                onClick={() => key("\x1b")}
              >
                Deny
              </Button>
            </>
          )}
          <Button variant="quiet" onClick={() => actions.open(pane.id)}>
            Open
          </Button>
        </div>
      )}
    </li>
  );
}

/** Allow or deny an agent pane's oldest open request without opening it.
 * Allow only when the line above shows the whole input. */
function AgentActions({ pane, live, actions }: { pane: PaneMeta; live: boolean; actions: InboxActions }) {
  const first = pane.agent?.pending[0];
  const answer = actions.answer(pane.id);
  const allow = first !== undefined && quickAllow(first);
  const question = first?.questions?.[0];
  const parked = !first && pane.agent?.limit ? parkedNote(pane) : "";
  return (
    <>
      {parked && <p className="asked muted">{parked}</p>}
      {question && <p className="asked">{visible(question.question)}</p>}
      {first && !question && (
        <p className="asked">
          <span className="tool-name">{visible(first.tool_name)}</span> <code>{inputSummary(first.input, first.tool_name)}</code>
        </p>
      )}
      <div className="actions">
        {first && allow && (
          <Button
            variant="primary"
            disabled={!live}
            title={`Allow ${visible(first.tool_name)}`}
            onClick={() => void answer(first, "allow")}
          >
            Allow
          </Button>
        )}
        {first && !question && (
          <Button variant="deny" disabled={!live} onClick={() => void answer(first, "deny")}>
            Deny
          </Button>
        )}
        {parked && (
          <Button variant="quiet" disabled={!live} onClick={() => void actions.resume(pane.id)}>
            Resume now
          </Button>
        )}
        <Button
          variant={first && !allow ? "primary" : "quiet"}
          onClick={() => actions.open(pane.id)}
        >
          {question ? "Open to answer" : first && !allow ? "Open to review" : "Open"}
        </Button>
      </div>
    </>
  );
}

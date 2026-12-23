// What needs you, what runs and what is done, across every thread: the lists
// of Overview, the start screen, and of the Home assistant's screen (#258).
// Needs you lists every open request of every kind (#314), the one place to
// answer them; Done lists what ended since this client last looked (#315).

import { Fragment, type ReactNode, useEffect, useState } from "react";
import type { FeedEvent } from "./activity-feed";
import { type Answer, type AnswerQuestion, QuestionAnswer, visible } from "./agent";
import { FINISHED_SHOWN, doneLine, finishedFrom, homeBrief, readLooked, turnTime, workLine, writeLooked } from "./home-brief";
import { ActivityToday } from "./home-activity";
import { Icon, ProviderMark } from "./icons";
import type { InboxActions } from "./inbox";
import { useNow } from "./meters";
import type { ProjectView } from "./model";
import type { Need } from "./needs-you";
import type { PaneMeta, PendingPermission } from "./protocol";
import { changedPaths, inputSummary, quickAllow } from "./request-view";
import { useThreadTitle } from "./thread-titles";
import { ago } from "./usage";
import { Button, ListCard, ListHead, ProgressBar, RingAvatar, TaskRow } from "./ui";
import { threadPets } from "./pets";
import { ThreadPets } from "./pet-strip";

/** This client's storage, or null where it can't be used. */
function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export interface BriefProps {
  projects: ProjectView[];
  /** Everything that waits on you, oldest first (`needsYou`). */
  needs: readonly Need[];
  /** The card for a need other than an agent's permission: the secret,
   * proposal, watcher, parked thread or terminal card. */
  needCard(need: Need): ReactNode;
  /** The activity feed, for the "Activity today" fold; none on Overview. */
  feed?: readonly FeedEvent[];
  actions: InboxActions;
  live: boolean;
}

/** The three lists, for a screen to lay out. */
export function useBrief({ projects, needs, needCard, feed, actions, live }: BriefProps) {
  const titleOf = useThreadTitle();
  // Done lists what ended since this client last had the lists open (#315):
  // fixed for this visit, moved on when they close or the window hides.
  const [looked] = useState(() => readLooked(storage()));
  const [since] = useState(() => finishedFrom(looked, Date.now()));
  const [allFinished, setAllFinished] = useState(false);
  useEffect(() => {
    const look = () => writeLooked(storage(), Date.now());
    const hide = () => {
      if (document.visibilityState === "hidden") look();
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      look();
    };
  }, []);
  const brief = homeBrief(projects, since);
  const { home, threads, running, finished } = brief;
  const whereOf = new Map([...threads, ...(home ? [home] : [])].map((row) => [row.pane.id, row.where]));
  // Ticks once a second while anything runs or is listed as done, for the
  // turn times and how long ago a turn ended.
  const now = useNow(running.length || finished.length ? running.length : undefined);
  // The pets in each thread, small, at the row's end (pets).
  const allPanes = projects.flatMap((p) => p.workspaces.flatMap((w) => w.agents.map((a) => a.pane)));
  const petsOf = (pane: number) => <ThreadPets list={threadPets(allPanes, pane)} />;

  const nowList = (
    <section className="home-now" aria-label="Working">
      <ListHead title="Working" count={running.length} />
      <ListCard label="Working threads">
        {running.map(({ pane, where }) => {
          const agent = pane.agent!;
          const { text, plan } = workLine(pane);
          const started = agent.meters?.turn_started_ms;
          return (
            <TaskRow key={pane.id} title={titleOf(pane)} where={where ?? undefined} onOpen={() => actions.open(pane.id)}
              lead={<RingAvatar state="working"><ProviderMark provider={agent.provider} /></RingAvatar>}
              preview={text}
              aside={<>
                {petsOf(pane.id)}
                {plan && <>
                  <ProgressBar value={plan.done} max={plan.total} label="Plan" valueText={`Step ${Math.min(plan.done + 1, plan.total)} of ${plan.total}`} />
                  <span>{plan.done} of {plan.total}</span>
                </>}
              </>}
              time={started !== undefined ? turnTime(now - started) : undefined} />
          );
        })}
        {!running.length && <p className="home-empty">No threads running.</p>}
      </ListCard>
    </section>
  );

  const needsList = (
    <section className="home-needs" aria-label="Needs you">
      <ListHead title="Needs you" count={needs.length} tone={needs.length ? "need" : undefined} />
      {needs.length > 0 && (
        <ul className="home-needs-list">
          {needs.map((need) => need.kind === "permission" ? (
            <HomeAsk key={need.key} pane={need.pane} where={whereOf.get(need.pane.id) ?? null} title={titleOf(need.pane)}
              request={need.request} live={live} answer={actions.answer(need.pane.id)}
              answerQuestion={actions.answerQuestion(need.pane.id, need.pane.agent!.id)} open={() => actions.open(need.pane.id)} />
          ) : (
            <Fragment key={need.key}>{needCard(need)}</Fragment>
          ))}
        </ul>
      )}
      {!needs.length && <p className="home-empty">Nothing is waiting on you.</p>}
    </section>
  );

  const panesById = new Map([...threads, ...(home ? [home] : [])].map((row) => [row.pane.id, row.pane]));
  const shownFinished = allFinished ? finished : finished.slice(0, FINISHED_SHOWN);
  const finishedList = (
    <section className="home-finished" aria-label="Done">
      <ListHead title="Done" count={finished.length} />
      <ListCard label="Done threads">
        {shownFinished.map(({ pane, where }) => {
          const lines = pane.agent?.changed_lines;
          return (
            <TaskRow key={pane.id} title={titleOf(pane)} where={where ?? undefined} lead={<Icon name="doneCircle" />}
              onOpen={() => actions.open(pane.id)} preview={doneLine(pane) || undefined}
              time={ago(Math.floor(now / 1000), Math.floor(pane.agent!.finished_ms! / 1000))}
              aside={<>
                {petsOf(pane.id)}
                {lines && (lines[0] || lines[1])
                  ? <span className="mono home-lines"><span className="ok">+{lines[0]}</span> <span className="bad">−{lines[1]}</span></span>
                  : null}
              </>} />
          );
        })}
        {!finished.length && <p className="home-empty">Nothing finished since you looked.</p>}
        {finished.length > FINISHED_SHOWN && (
          <Button variant="quiet" size="small" className="home-all" onClick={() => setAllFinished((all) => !all)}>
            {allFinished ? "Show fewer" : `Show all ${finished.length}`}
          </Button>
        )}
        {feed && <ActivityToday feed={feed} panes={panesById} now={Date.now()} open={actions.open} />}
      </ListCard>
    </section>
  );

  return { brief, needsList, nowList, finishedList };
}

/** One open request as one row: who asks, what it would run, Deny and
 * Allow. The row opens its thread. A question is answered in place; an input
 * the line can't show whole is reviewed in its thread. */
function HomeAsk({ pane, where, title, request, live, answer, answerQuestion, open }: {
  pane: PaneMeta;
  where: string | null;
  title: string;
  request: PendingPermission;
  live: boolean;
  answer: Answer;
  answerQuestion: AnswerQuestion;
  open(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [answering, setAnswering] = useState(false);
  const questions = request.questions ?? [];
  const question = questions.length > 0;
  async function send(decision: "allow" | "deny") {
    setBusy(true);
    setError("");
    const result = await answer(request, decision);
    setBusy(false);
    if ("Err" in result) setError(result.Err);
  }
  // A question shows what it asks and is answered here on request (#314).
  const asks = question ? `${visible(questions[0]!.question)}${questions.length > 1 ? ` (and ${questions.length - 1} more)` : ""}` : null;
  const code = question ? "" : inputSummary(request.input, request.tool_name);
  // "edit a.ts" says what it does; a command is run; anything else by tool.
  const verb = changedPaths(request.tool_name, request.input) !== null ? "" : request.tool_name === "Bash" ? "Run" : visible(request.tool_name);
  return (
    <li className="k-list home-ask" data-pane={pane.id}>
      <TaskRow title={title} where={where ?? undefined} onOpen={open}
        hint={request.description ?? undefined}
        lead={<RingAvatar state="needs"><ProviderMark provider={pane.agent!.provider} /></RingAvatar>}
        preview={asks ?? <span>{verb && `${verb} `}<code>{code}</code></span>}
        actions={question
          ? !answering && <Button size="small" variant="primary" disabled={!live} onClick={() => setAnswering(true)}>Answer</Button>
          : quickAllow(request) ? <>
            <Button size="small" disabled={!live || busy} onClick={() => void send("deny")}>Deny</Button>
            <Button size="small" variant="primary" disabled={!live || busy} onClick={() => void send("allow")}>Allow</Button>
          </> : <Button size="small" onClick={open}>Review</Button>} />
      {request.home_note && <p className="home-ask-more home-ask-note">{`Home: ${visible(request.home_note)}`}</p>}
      {question && answering && <div className="home-ask-more"><QuestionAnswer pending={request} live={live} answer={answerQuestion} /></div>}
      {error && <p className="home-ask-more k-need-err" role="alert">{error}</p>}
    </li>
  );
}

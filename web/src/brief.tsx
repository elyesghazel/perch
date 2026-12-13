// What needs you, what runs and what is done, across every thread: the lists
// of Overview, the start screen, and of the Home assistant's screen (#258).
// Needs you lists every open request of every kind (#314), the one place to
// answer them; Done lists what ended since this client last looked (#315).

import { Fragment, type ReactNode, useEffect, useState } from "react";
import type { FeedEvent } from "./activity-feed";
import { type Answer, type AnswerQuestion, QuestionAnswer, visible } from "./agent";
import { FINISHED_SHOWN, finishedFrom, homeBrief, readLooked, turnTime, writeLooked } from "./home-brief";
import { ActivityToday } from "./home-activity";
import { Icon, ProviderMark } from "./icons";
import type { InboxActions } from "./inbox";
import { useNow } from "./meters";
import type { ProjectView } from "./model";
import type { Need } from "./needs-you";
import { planSummary } from "./plan";
import { panePreview } from "./preview";
import type { PaneMeta, PendingPermission } from "./protocol";
import { inputSummary } from "./request-view";
import { useThreadTitle } from "./thread-titles";
import { Button, ListCard, ListHead, NeedCard, RingAvatar, TaskRow } from "./ui";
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

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export interface BriefProps {
  projects: ProjectView[];
  /** Everything that waits on you, oldest first (`needsYou`). */
  needs: readonly Need[];
  /** The card for a need other than an agent's permission: the secret,
   * proposal, watcher, parked thread or terminal card. */
  needCard(need: Need): ReactNode;
  /** The activity feed, for the "Activity today" fold. */
  feed: readonly FeedEvent[];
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
  // Ticks once a second while anything runs, for the turn times.
  const now = useNow(running.length ? running.length : undefined);
  // The pets in each thread, small, at the row's end (pets).
  const allPanes = projects.flatMap((p) => p.workspaces.flatMap((w) => w.agents.map((a) => a.pane)));
  const petsOf = (pane: number) => <ThreadPets list={threadPets(allPanes, pane)} />;

  const nowList = (
    <section className="home-now" aria-label="Working">
      <ListHead title="Working" count={running.length} aside={running.length ? "Time in the current turn" : undefined} />
      <ListCard label="Working threads">
        {running.map(({ pane, where }) => {
          const agent = pane.agent!;
          const plan = agent.plan && planSummary(agent.plan);
          const started = agent.meters?.turn_started_ms;
          return (
            <TaskRow key={pane.id} title={titleOf(pane)} where={where ?? undefined} onOpen={() => actions.open(pane.id)}
              lead={<RingAvatar state="working"><ProviderMark provider={agent.provider} /></RingAvatar>}
              preview={[plan?.line || panePreview(pane) || "Working", plan && plan.total > 0 ? `plan ${plan.done} of ${plan.total}` : ""].filter(Boolean).join(" · ")}
              aside={petsOf(pane.id)}
              time={started !== undefined ? turnTime(now - started) : undefined} />
          );
        })}
        {!running.length && <p className="home-empty">No threads running.</p>}
      </ListCard>
    </section>
  );

  const needsList = (
    <section className="home-needs" aria-label="Needs you">
      <ListHead title="Needs you" count={needs.length} tone={needs.length ? "need" : undefined}
        aside={needs.length ? "Every request, from threads and automations" : undefined} />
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
      <ListHead title="Done" count={finished.length}
        aside={looked !== null ? `Since you looked, ${clock(looked)}` : "In the last day"} />
      <ListCard label="Done threads">
        {shownFinished.map(({ pane, where }) => {
          const lines = pane.agent?.changed_lines;
          return (
            <TaskRow key={pane.id} title={titleOf(pane)} where={where ?? undefined} lead={<Icon name="doneCircle" />}
              onOpen={() => actions.open(pane.id)}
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
        <ActivityToday feed={feed} panes={panesById} now={Date.now()} open={actions.open} />
      </ListCard>
    </section>
  );

  return { brief, needsList, nowList, finishedList };
}

/** One open request, small: what it runs, Home's note, Deny and Allow. A
 * question is answered in place; an input a summary could hide part of
 * opens its thread. */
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
  const review = question || !!request.needs_review || !!request.truncated;
  async function send(decision: "allow" | "deny") {
    setBusy(true);
    setError("");
    const result = await answer(request, decision);
    setBusy(false);
    if ("Err" in result) setError(result.Err);
  }
  // A question shows what it asks and is answered here on request (#314).
  const asks = question ? `${visible(questions[0]!.question)}${questions.length > 1 ? ` (and ${questions.length - 1} more)` : ""}` : null;
  const note = asks ?? request.home_note ?? request.description ?? "Waiting for your permission.";
  return (
    <NeedCard data-pane={pane.id} title={title} where={where ?? undefined} onOpen={open}
      openLabel={review && !question ? "Review" : "Open"}
      lead={<RingAvatar state="needs"><ProviderMark provider={pane.agent!.provider} /></RingAvatar>}
      kind={question ? "Has a question" : `Wants to run ${request.tool_name}`}
      code={question ? undefined : inputSummary(request.input, request.tool_name)}
      // Only Home's own note carries its name.
      label={!question && request.home_note ? "Home" : undefined} note={note}
      error={error || undefined}
      actions={question
        ? !answering && <Button size="small" variant="primary" disabled={!live} onClick={() => setAnswering(true)}>Answer</Button>
        : !review && <>
          <Button size="small" disabled={!live || busy} onClick={() => void send("deny")}>Deny</Button>
          <Button size="small" variant="primary" disabled={!live || busy} onClick={() => void send("allow")}>Allow</Button>
        </>}>
      {question && answering && <QuestionAnswer pending={request} live={live} answer={answerQuestion} />}
    </NeedCard>
  );
}

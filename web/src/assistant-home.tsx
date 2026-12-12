// The Home screen (#258): a briefing over every thread and one composer
// that talks to the Home thread. Needs you lists every open request of every
// kind (#314), the one place to answer them.

import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import type { FeedEvent } from "./activity-feed";
import { type Answer, type AnswerQuestion, QuestionAnswer, visible } from "./agent";
import { DictationPanel, InstallOffer, MicButton, useDictation, useDictationKeys } from "./dictate";
import { appended } from "./dictation";
import { useDaemonSettings } from "./daemon-settings";
import { FINISHED_SHOWN, finishedFrom, greeting, homeBrief, readLooked, turnTime, writeLooked } from "./home-brief";
import { ActivityToday } from "./home-activity";
import { Icon, Logo, ProviderMark } from "./icons";
import type { InboxActions } from "./inbox";
import { useNow } from "./meters";
import type { ProjectView } from "./model";
import type { Need } from "./needs-you";
import { planSummary } from "./plan";
import { panePreview } from "./preview";
import type { PaneMeta, PendingPermission } from "./protocol";
import { inputSummary } from "./request-view";
import { useThreadTitle } from "./thread-titles";
import { Button, Chip, IconButton, ListCard, ListHead, NeedCard, RingAvatar, Suggestions, TaskRow, Textarea } from "./ui";

const suggestions = ["What's stuck?", "Summarise today", "Plan tomorrow", "What did this week cost?"];

/** This client's storage, or null where it can't be used. */
function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function AssistantHome({ projects, needs, needCard, feed, actions, live, automations, supported, call, onNewTask }: {
  projects: ProjectView[];
  /** The activity feed, for the "Activity today" fold. */
  feed: readonly FeedEvent[];
  /** Everything that waits on you, oldest first (`needsYou`). */
  needs: readonly Need[];
  /** The card for a need other than an agent's permission: the secret,
   * proposal, watcher, parked thread or terminal card. */
  needCard(need: Need): ReactNode;
  actions: InboxActions;
  live: boolean;
  automations: number | null;
  supported: boolean;
  call?: { active: boolean; start(): void; error: string };
  onNewTask(): void;
}) {
  const titleOf = useThreadTitle();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const dictation = useDictation(live && supported, words => setText(value => appended(value, words)));
  const dictationKey = useDictationKeys(dictation);
  const input = useRef<HTMLTextAreaElement>(null);
  const { settings } = useDaemonSettings(actions.request, live && supported);
  const wakes = settings?.values["agents.home_wakes"];
  const slot = settings?.values["agents.home_morning"];
  // Finished lists what ended since this client last had Home open (#315):
  // fixed for this visit, moved on when Home closes or the window hides.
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

  async function send() {
    const prompt = text.trim();
    if (!prompt || sending || !live || !supported) return;
    setSending(true);
    setError("");
    try {
      const result = await actions.request({ op: "home_prompt", text: prompt });
      if ("Err" in result) return setError(result.Err);
      const reply = result.Ok as { ok?: boolean; pane?: number; error?: string } | null;
      if (!reply?.ok || typeof reply.pane !== "number") return setError(reply?.error ?? "Home could not open its thread.");
      setText("");
      actions.open(reply.pane);
    } finally {
      setSending(false);
    }
  }

  const nowList = (
    <section className="home-now" aria-label="Running">
      <ListHead title="Running" count={running.length} aside={running.length ? "Time in the current turn" : undefined} />
      <ListCard label="Running threads">
        {running.map(({ pane, where }) => {
          const agent = pane.agent!;
          const plan = agent.plan && planSummary(agent.plan);
          const started = agent.meters?.turn_started_ms;
          return (
            <TaskRow key={pane.id} title={titleOf(pane)} where={where ?? undefined} onOpen={() => actions.open(pane.id)}
              lead={<RingAvatar state="working"><ProviderMark provider={agent.provider} /></RingAvatar>}
              preview={[plan?.line || panePreview(pane) || "Working", plan && plan.total > 0 ? `plan ${plan.done} of ${plan.total}` : ""].filter(Boolean).join(" · ")}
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
    <section className="home-finished" aria-label="Finished">
      <ListHead title="Finished" count={finished.length}
        aside={looked !== null ? `Since you looked, ${clock(looked)}` : "In the last day"} />
      <ListCard label="Finished threads">
        {shownFinished.map(({ pane, where }) => {
          const lines = pane.agent?.changed_lines;
          return (
            <TaskRow key={pane.id} title={titleOf(pane)} where={where ?? undefined} lead={<Icon name="doneCircle" />}
              onOpen={() => actions.open(pane.id)}
              aside={lines && (lines[0] || lines[1])
                ? <span className="mono home-lines"><span className="ok">+{lines[0]}</span> <span className="bad">−{lines[1]}</span></span>
                : undefined} />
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

  return (
    <div className="home assistant-home"><div className="home-in">
      <h1 className="home-h">{greeting(new Date())}</h1>
      <p className="home-watching"><Logo /><span>Watching {threads.length} {threads.length === 1 ? "thread" : "threads"}
        {automations !== null && <> · {automations} {automations === 1 ? "automation" : "automations"}</>}
        {wakes === true && typeof slot === "string" && slot && slot !== "off" && <> · next check {slot}</>}
      </span></p>
      <form className="cmp home-cmp" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        {dictation.active && <DictationPanel dictation={dictation} />}
        <Textarea hidden={dictation.active} className="cmp-t" data-k="composer" ref={input} rows={2} aria-label="Message Home"
          placeholder="Ask about any thread, or tell me what to get done" value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (!call?.active && dictationKey(e)) return;
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }} />
        <div className="cmp-b">
          {home && <Button variant="quiet" size="small" onClick={() => actions.open(home.pane.id)}>Open Home thread</Button>}
          <span className="spacer" />
          <MicButton dictation={dictation} disabled={!live || call?.active} />
          {call && (call.active
            ? <Chip className="call-chip" title="Back to the call with Home" onClick={call.start}><span className="call-live" />On call</Chip>
            : <IconButton label="Call Home" disabled={!live || !supported || dictation.active} onClick={call.start}><Icon name="waveform" /></IconButton>)}
          <IconButton variant="primary" label="Send to Home" className="send" type="submit" disabled={!live || !supported || !text.trim() || sending}>
            <Icon name="arrowUp" />
          </IconButton>
        </div>
      </form>
      {(error || call?.error || dictation.error) && <p className="home-err" role="alert">{error || call?.error || dictation.error}
        {dictation.error && <InstallOffer dictation={dictation} />}</p>}
      {live && !supported && <p className="home-old">Update the daemon to use Home. <Button size="small" onClick={onNewTask}>New task</Button></p>}
      <Suggestions label="Ask Home">
        {suggestions.map((s) => <Button size="small" key={s} onClick={() => { setText(s); input.current?.focus(); }}>{s}</Button>)}
      </Suggestions>
      <div className="home-sections">
        {needsList}
        <div className="home-briefing">
          {nowList}
          {finishedList}
        </div>
      </div>
    </div></div>
  );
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

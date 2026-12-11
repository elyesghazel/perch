// The Home screen (#258): a briefing over every thread and one composer
// that talks to the Home thread.

import { useRef, useState } from "react";
import { PermissionAnswer, PermissionCard, QuestionAnswer, pendingEvent } from "./agent";
import { useDaemonSettings } from "./daemon-settings";
import { greeting, homeBrief, turnTime } from "./home-brief";
import { Icon, Logo, ProviderMark } from "./icons";
import type { InboxActions } from "./inbox";
import { useNow } from "./meters";
import type { ProjectView } from "./model";
import { planSummary } from "./plan";
import { panePreview } from "./preview";
import { useThreadTitle } from "./thread-titles";
import { Button, IconButton, ListCard, ListHead, RingAvatar, Suggestions, TaskRow, Textarea } from "./ui";

const suggestions = ["What's stuck?", "Summarise today", "Plan tomorrow", "What did this week cost?"];

export function AssistantHome({ projects, actions, live, automations, supported, onNewTask }: {
  projects: ProjectView[];
  actions: InboxActions;
  live: boolean;
  automations: number | null;
  supported: boolean;
  onNewTask(): void;
}) {
  const titleOf = useThreadTitle();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const { settings } = useDaemonSettings(actions.request, live && supported);
  const wakes = settings?.values["agents.home_wakes"];
  const slot = settings?.values["agents.home_morning"];
  const brief = homeBrief(projects, new Date());
  const { home, threads, running, pending, finished } = brief;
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
    <section className="home-now" aria-label="Running now">
      <ListHead title="Now" count={running.length} aside={running.length ? "Time in the current turn" : undefined} />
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

  const needs = (
    <section className="home-needs" aria-label="Needs you">
      <ListHead title="Needs you" count={pending.length} tone={pending.length ? "need" : undefined} />
      {pending.map(({ row: { pane, where }, request }) => (
        <div className="home-ask" key={`${pane.agent!.id}:${request.event}`}>
          <TaskRow title={titleOf(pane)} where={where ?? undefined} onOpen={() => actions.open(pane.id)}
            lead={<RingAvatar state="needs"><ProviderMark provider={pane.agent!.provider} /></RingAvatar>}
            preview={request.questions?.length ? "Has a question" : `Wants to run ${request.tool_name}`} />
          <PermissionCard event={pendingEvent(request)} open answer={<>
            <p className="home-note"><b>Home</b>{" "}
              {request.home_note ?? (request.questions?.length ? "This thread is waiting for your answer." : "This step is waiting for your permission.")}
            </p>
            {request.questions?.length
              ? <QuestionAnswer pending={request} live={live} answer={actions.answerQuestion(pane.id, pane.agent!.id)} />
              : <PermissionAnswer pending={request} live={live} answer={actions.answer(pane.id)} open={() => actions.open(pane.id)} />}
          </>} />
        </div>
      ))}
      {!pending.length && <p className="home-empty">Nothing is waiting on you.</p>}
    </section>
  );

  const overnight = (
    <section className="home-overnight" aria-label="Finished overnight">
      <ListHead title="Finished overnight" count={finished.length} />
      {finished.map(({ pane, where }) => {
        const lines = pane.agent?.changed_lines;
        return (
          <TaskRow key={pane.id} title={titleOf(pane)} where={where ?? undefined} lead={<Icon name="doneCircle" />}
            onOpen={() => actions.open(pane.id)}
            aside={lines && (lines[0] || lines[1])
              ? <span className="mono home-lines"><span className="ok">+{lines[0]}</span> <span className="bad">−{lines[1]}</span></span>
              : undefined} />
        );
      })}
      {!finished.length && <p className="home-empty">No threads finished overnight.</p>}
    </section>
  );

  return (
    <div className="home assistant-home"><div className="home-in">
      <h1 className="home-h">{greeting(new Date())}</h1>
      <p className="home-watching"><Logo /> Watching {threads.length} {threads.length === 1 ? "thread" : "threads"}
        {automations !== null && <> · {automations} {automations === 1 ? "automation" : "automations"}</>}
        {wakes === true && typeof slot === "string" && slot && slot !== "off" && <> · next check {slot}</>}
      </p>
      <form className="cmp home-cmp" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Textarea className="cmp-t" data-k="composer" ref={input} rows={2} aria-label="Message Home"
          placeholder="Ask about any thread, or tell me what to get done" value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }} />
        <div className="cmp-b">
          {home && <Button variant="quiet" size="small" onClick={() => actions.open(home.pane.id)}>Open Home thread</Button>}
          <span className="spacer" />
          <IconButton label="Send to Home" className="send" type="submit" disabled={!live || !supported || !text.trim() || sending}>
            <Icon name="arrowUp" />
          </IconButton>
        </div>
      </form>
      {error && <p className="home-err" role="alert">{error}</p>}
      {live && !supported && <p className="home-old">Update the daemon to use Home. <Button size="small" onClick={onNewTask}>New task</Button></p>}
      <Suggestions label="Ask Home">
        {suggestions.map((s) => <Button size="small" key={s} onClick={() => { setText(s); input.current?.focus(); }}>{s}</Button>)}
      </Suggestions>
      <div className="home-sections">
        {nowList}
        <div className="home-briefing">
          {needs}
          {overnight}
        </div>
      </div>
    </div></div>
  );
}

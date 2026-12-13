// The Home assistant's screen (#258), when Home is on and picked as the
// start screen: a briefing over every thread and one composer that talks to
// the Home thread, over the same lists as Overview (brief.tsx).

import { type ReactNode, useRef, useState } from "react";
import type { FeedEvent } from "./activity-feed";
import { useBrief } from "./brief";
import { DictationPanel, InstallOffer, MicButton, useDictation, useDictationKeys } from "./dictate";
import { appended } from "./dictation";
import { useDaemonSettings } from "./daemon-settings";
import { greeting } from "./home-brief";
import { Icon, Logo } from "./icons";
import type { InboxActions } from "./inbox";
import type { ProjectView } from "./model";
import type { Need } from "./needs-you";
import { Button, Chip, IconButton, Suggestions, Textarea } from "./ui";

const suggestions = ["What's stuck?", "Summarise today", "Plan tomorrow", "What did this week cost?"];

export function AssistantHome({ projects, needs, needCard, feed, actions, live, automations, supported, call, onNewTask }: {
  projects: ProjectView[];
  /** The activity feed, for the "Activity today" fold. */
  feed: readonly FeedEvent[];
  /** Everything that waits on you, oldest first (`needsYou`). */
  needs: readonly Need[];
  /** The card for a need other than an agent's permission. */
  needCard(need: Need): ReactNode;
  actions: InboxActions;
  live: boolean;
  automations: number | null;
  supported: boolean;
  call?: { active: boolean; start(): void; error: string };
  onNewTask(): void;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const dictation = useDictation(live && supported, words => setText(value => appended(value, words)));
  const dictationKey = useDictationKeys(dictation);
  const input = useRef<HTMLTextAreaElement>(null);
  const { settings } = useDaemonSettings(actions.request, live && supported);
  const wakes = settings?.values["agents.home_wakes"];
  const slot = settings?.values["agents.home_morning"];
  const { brief, needsList, nowList, finishedList } = useBrief({ projects, needs, needCard, feed, actions, live });
  const { home, threads } = brief;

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

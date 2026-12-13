import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AgentHost } from "./agent";
import { listen, speak, unlockVoice, type Voice } from "./call-audio";
import { TurnJoiner, callTranscript, voiceDecision, type CallLine } from "./call-turn";
import { clock, dictationPrefs, fetchStatus, pickModel, transcribe } from "./dictation";
import type { InboxActions } from "./inbox";
import { useNow } from "./meters";
import type { PaneMeta, PendingPermission, ReplyResult } from "./protocol";
import { inputSummary, quickAllow, showsAllInput } from "./request-view";
import { Button, CallConfirm, CallPanel, CallPill, type CallState } from "./ui";
import { visible } from "./visible";

interface Session {
  abort: AbortController;
  began: number;
  muted: boolean;
  speaker: boolean;
  speech: boolean;
  capture?: (muted: boolean) => void;
  joiner?: TurnJoiner<PendingPermission>;
  playback?: AbortController;
  voice: Voice;
  lastSpoken: number;
  epoch: number;
}

/** Archive one thread: the only Undo a call offers, for threads it started. */
type Archive = (pane: number, agent: string) => Promise<ReplyResult>;

export function useHomeCall(host: AgentHost, actions: InboxActions, archive: Archive, panes: Map<number, PaneMeta>, homePage: boolean, phone: boolean, returnHome: () => void) {
  const active = useRef<Session | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [mini, setMini] = useState(false);
  const [muted, setMuted] = useState(false);
  const [speaker, setSpeaker] = useState(true);
  const [speaking, setSpeaking] = useState(false);
  const [phase, setPhase] = useState("Connecting");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [turns, setTurns] = useState<ReadonlySet<number>>(new Set());
  const [extra, setExtra] = useState<CallLine[]>([]);
  const [target, setTarget] = useState<{pane:number; agent:string} | null>(null);
  const [undoing, setUndoing] = useState<number>();
  const [answering, setAnswering] = useState(false);
  const answeringRef = useRef(false);
  const home = target ? panes.get(target.pane) : undefined;
  const agent = home?.agent?.home && home.agent.id === target?.agent ? home.agent : undefined;
  const log = useSyncExternalStore(host.logs.subscribe, () => target ? host.logs.get(target.pane) : undefined);
  const gen = target ? host.logs.gen(target.pane) : 0;
  const hostRef = useRef(host);
  hostRef.current = host;
  useEffect(() => {
    if (!session || !target || !host.live) return;
    const h = hostRef.current;
    h.subscribe(target.pane);
    return () => h.unsubscribe(target.pane);
  }, [session, target?.pane, host.live, gen]);
  const events = log?.agent === target?.agent ? log?.events : undefined;
  const transcript = useMemo(() => callTranscript(events ?? [], turns), [events, turns]);
  const expanded = !!session && homePage && !mini;
  // A permission belongs to this turn only up to the next user message or end.
  const owner = events?.slice().reverse().find(e => ["user","room_user","turn_end"].includes(e.kind));
  const pending = expanded && agent && owner && turns.has(owner.id)
    ? agent.pending.find(p => p.event > owner.id && !p.questions?.length) : undefined;
  const full = pending && events?.find(e => e.id === pending.event && e.kind === "permission" && e.request_id === pending.request_id);
  const whole = showsAllInput(full);
  const canAllow = !!pending && (whole || quickAllow(pending));
  const current = useRef({pending, canAllow, whole, home, actions, panes, expanded});
  current.current = {pending, canAllow, whole, home, actions, panes, expanded};

  function end() {
    const s = active.current;
    active.current = null;
    s?.abort.abort();
    s?.playback?.abort();
    s?.joiner?.clear();
    setSession(null);
    setTarget(null);
  }
  useEffect(() => {
    if (!host.live) end();
  }, [host.live]);
  useEffect(() => {
    const leave = () => end();
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      active.current?.abort.abort();
      active.current?.playback?.abort();
      active.current = null;
    };
  }, []);
  useEffect(() => {
    if (!homePage) setMini(true);
  }, [homePage]);
  useEffect(() => {
    if (!expanded) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); setMini(true); }
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [expanded]);

  async function answer(s: Session, expected: PendingPermission, decision: "allow" | "deny", words?: string) {
    const c = current.current;
    if (active.current !== s || !c.expanded || !c.home || c.pending?.event !== expected.event ||
        c.pending.request_id !== expected.request_id || (decision === "allow" && !c.canAllow) || answeringRef.current) return;
    answeringRef.current = true;
    setAnswering(true);
    const result = await c.actions.answer(c.home.id)(expected, decision, undefined, undefined, c.whole);
    if (active.current !== s) return;
    answeringRef.current = false;
    setAnswering(false);
    if ("Err" in result) setError(result.Err);
    else setExtra(previous => [...previous, ...(words ? [{id:expected.event + 0.1,who:"You" as const,text:words}] : []),
      {id:expected.event + 0.2, who:"Action", text:decision === "allow" ? "Allowed" : "Denied", title:expected.tool_name}]);
  }

  async function start() {
    if (active.current || !host.live) return;
    // Still inside the tap: nothing may be awaited before this.
    const voice = unlockVoice();
    const s: Session = {began:Date.now(), abort:new AbortController(), muted:false, speaker:true, speech:false, voice, lastSpoken:0, epoch:0};
    active.current = s;
    setSession(s); setMini(false); setMuted(false); setSpeaker(true); setSpeaking(false);
    setTurns(new Set()); setExtra([]); setError(""); setNote(""); setPhase("Connecting");
    setUndoing(undefined); answeringRef.current = false; setAnswering(false);
    const signal = s.abort.signal;
    void fetch("/speak", {cache:"no-store", signal}).then(async r => r.ok && (await r.json()).available === true).catch(() => false).then(ok => {
      if (active.current !== s) return;
      s.speech = ok;
      if (!ok && !window.speechSynthesis) setNote("Audio output is unavailable. Captions are on.");
    });
    try {
      const status = await fetchStatus();
      if (signal.aborted) return;
      if (!status?.available) throw new Error(status?.reason ?? "Dictation is unavailable on this device.");
      const prefs = dictationPrefs.get();
      const model = pickModel(status,prefs.model);
      let waiting = 0;
      let chain = Promise.resolve();
      let sending = Promise.resolve();
      const send = (words: string, card: PendingPermission | undefined) => {
        sending = sending.then(async () => {
          if (signal.aborted) return;
          const decision = voiceDecision(words);
          const c = current.current;
          if (decision && card && c.expanded && c.pending?.event === card.event && c.pending.request_id === card.request_id &&
              (decision === "deny" || c.canAllow)) {
            await answer(s, card, decision, words);
            return;
          }
          const response = await c.actions.request({op:"home_prompt", text:words});
          if (signal.aborted) return;
          if ("Err" in response) { setError(response.Err); return; }
          const reply = response.Ok as {ok?:boolean; pane?:number; agent?:string; event?:number; error?:string} | null;
          if (!reply?.ok || typeof reply.pane !== "number" || typeof reply.agent !== "string" || typeof reply.event !== "number") {
            setError(reply?.error ?? "Home could not accept this turn."); return;
          }
          setTarget({pane:reply.pane, agent:reply.agent});
          const event = reply.event;
          setTurns(previous => new Set([...previous,event]));
        }).catch(() => { if (!signal.aborted) setError("The voice turn failed."); });
      };
      // Utterances of one spoken turn become one prompt.
      const joiner = new TurnJoiner<PendingPermission>(send);
      s.joiner = joiner;
      const capture = await listen(status.maxSeconds,signal,() => {
        // Never allow a reply heard through the speakers to answer a card.
        joiner.began(s.playback ? undefined : current.current.pending);
        s.playback?.abort();
        setPhase("Listening");
      }, wav => {
        if (!wav) { joiner.ended(false); return; }
        if (waiting >= 3) {
          // A missing piece would garble the turn: drop all of it.
          s.epoch++; joiner.clear();
          setError("Transcription is busy. Please say that again."); return;
        }
        joiner.ended(true);
        const epoch = s.epoch;
        waiting++;
        chain = chain.then(async () => {
          let words = "";
          try {
            if (signal.aborted || s.epoch !== epoch) return;
            setPhase("Transcribing");
            const result = await transcribe(wav, model, prefs.language, signal);
            if (signal.aborted || s.epoch !== epoch) return;
            if ("Err" in result) { setError(result.Err); return; }
            words = result.Ok.trim();
            if (words) setError("");
          } finally {
            if (!signal.aborted && s.epoch === epoch) joiner.transcribed(words);
          }
        }).catch(() => { if (!signal.aborted) setError("The voice turn failed."); }).finally(() => {
          waiting--;
          if (!signal.aborted && !waiting) setPhase("Listening");
        });
      }, () => { if (active.current === s) { end(); setError("The microphone disconnected."); } });
      if (signal.aborted) return;
      s.capture = capture; capture(s.muted); setPhase("Listening");
    } catch (e) {
      if (signal.aborted) return;
      end(); setError(e instanceof Error ? e.message : "The microphone could not open.");
    }
  }

  const reply = transcript.replies.at(-1);
  useEffect(() => {
    const s = active.current;
    if (!s || !reply || reply.id <= s.lastSpoken) return;
    s.lastSpoken = reply.id;
    if (!s.speaker) return;
    s.playback?.abort();
    const playback = new AbortController();
    s.playback = playback;
    setSpeaking(true);
    void speak(reply.text,s.speech,playback.signal,s.voice).catch(() => "failed" as const).then(result => {
      if (active.current !== s || s.playback !== playback) return;
      s.playback = undefined; setSpeaking(false);
      if (result === "blocked") setNote("The browser blocked Home's voice. Turn the speaker off and on to allow it.");
      else if (result === "failed") setNote("Audio output is unavailable. Captions are on.");
      else setNote("");
    });
  }, [session,reply?.id]);

  async function undo(line:CallLine) {
    const s = active.current;
    const item = line.started;
    if (!s || !item || undoing !== undefined) return;
    const get = () => current.current.panes.get(item.pane)?.agent;
    if (get()?.id !== item.agent) return;
    setUndoing(line.id);
    try {
      if (get()?.busy) {
        const stop = await host.interrupt(item.pane);
        if ("Err" in stop) throw new Error(stop.Err);
        // Archiving is allowed once the provider acknowledges the interrupt.
        const until = Date.now() + 10000;
        while (get()?.busy && Date.now() < until && active.current === s) await new Promise(resolve => setTimeout(resolve,100));
      }
      if (get()?.id !== item.agent || active.current !== s) return;
      const r = await archive(item.pane, item.agent);
      if ("Err" in r) throw new Error(r.Err);
      const body = r.Ok as {ok?:boolean;error?:string} | null;
      if (!body?.ok) throw new Error(body?.error ?? "Could not archive this thread.");
    } catch (e) { if (active.current === s) setError(String(e)); }
    finally { if (active.current === s) setUndoing(undefined); }
  }
  const lines = [...transcript.lines, ...extra].sort((a,b) => a.id-b.id).map(line => {
    const item = line.started;
    if (!item) return line;
    const pane = panes.get(item.pane);
    return pane?.agent?.id === item.agent && !pane.agent.archived ? line : {...line,started:undefined};
  });
  const now = useNow(session?.began);
  const controls = {time:clock(Math.max(0,now-(session?.began ?? now))/1000), muted, onEnd:end, onMute:() => {
    if (session) { session.muted = !session.muted; session.epoch++; session.joiner?.clear(); session.capture?.(session.muted); setMuted(session.muted); }
  }};
  const open = () => { returnHome(); setMini(false); };
  const confirm = pending && session && <CallConfirm
    code={quickAllow(pending) || !whole ? inputSummary(pending.input, pending.tool_name) : visible(JSON.stringify(full!.input, null, 2))}
    note={canAllow ? "Say yes or no, or tap." : <>The full request is too long for the call. <Button size="small" variant="quiet" onClick={() => { setMini(true); actions.open(home!.id); }}>Open Home</Button></>}
    actions={<><Button disabled={answering} onClick={() => void answer(session, pending, "deny")}>Deny</Button>
      <Button variant="primary" disabled={!canAllow || answering} onClick={() => void answer(session, pending, "allow")}>Allow</Button></>}>
    Home wants to run <b>{visible(pending.tool_name)}</b>
  </CallConfirm>;
  const state: CallState = speaking ? "speaking" : muted || pending ? "quiet" : "listening";
  return {active:!!session, start:session ? open : start, error:!session ? error : "",
    pill:session && !expanded && <CallPill {...controls} speaking={speaking} onOpen={open}/>,
    panel:expanded && <CallPanel {...controls} layout={phone ? "full" : "dock"} state={state}
      status={pending ? "Waiting for your answer" : speaking ? "Home is speaking" : muted ? "Muted" : phase}
      onMinimise={() => setMini(true)} lines={lines} confirm={confirm} note={error || note} undoing={undoing} onUndo={undo}
      speaker={speaker} onSpeaker={() => { if (session) {
        session.speaker = !session.speaker; setSpeaker(session.speaker);
        // A tap may allow audio the browser refused before.
        if (session.speaker) unlockVoice(session.voice); else session.playback?.abort();
      } }}
      onOpen={line => { if (line.started) {setMini(true); actions.open(line.started.pane);} }}/>};
}

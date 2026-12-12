// The call with Home (#258): a panel docked beside Home on a wide screen, the
// whole screen on a phone, and a pill once you leave it. Perch's ring is the
// speaking indicator; captions show both sides, with what Home did as chips.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, Logo } from "../icons.tsx";
import type { CallLine } from "../call-turn.ts";
import { visible } from "../visible.ts";
import { Button, IconButton, Pressable } from "./button.tsx";
import { Kbd } from "./display.tsx";
import { StatusTag } from "./shell.tsx";

export type CallState = "speaking" | "listening" | "quiet";

/** Perch's ring: it swells with Home's voice and slows while it listens. */
export function CallOrb({ state }: { state: CallState }) {
  return (
    <span className="call-orb" data-state={state} aria-hidden="true">
      <i />
      <i />
      <Logo />
    </span>
  );
}

/** What Home did on the call: "Started Fix tests in app". Opens the thread when it can. */
export function CallAction({ line, onOpen }: { line: CallLine; onOpen?(): void }) {
  const body = (
    <>
      <Icon name={line.started ? "play" : line.text === "Denied" ? "x" : "check"} className={line.started ? "is-work" : "is-ok"} />
      <span>
        {line.text} {line.title && <b>{visible(line.title)}</b>}
        {line.where && <> in {visible(line.where)}</>}
      </span>
    </>
  );
  return onOpen ? (
    <Pressable className="call-act" onClick={onOpen}>
      {body}
      <Icon name="chevRight" className="cv" />
    </Pressable>
  ) : (
    <span className="call-act">{body}</span>
  );
}

/** The one amber thing on a call: Home's own request, answered by voice or tap. */
export function CallConfirm({ children, code, note, actions }: { children: ReactNode; code?: ReactNode; note?: ReactNode; actions: ReactNode }) {
  return (
    <section className="call-confirm" aria-label="Home asks first">
      <StatusTag tone="need" icon={<Icon name="needCircle" />}>Asks first</StatusTag>
      <p className="call-confirm-t">{children}</p>
      {code && <pre className="call-confirm-code">{code}</pre>}
      {note && <p className="call-confirm-note">{note}</p>}
      <div className="call-confirm-acts">{actions}</div>
    </section>
  );
}

interface Controls {
  time: string;
  muted: boolean;
  onMute(): void;
  onEnd(): void;
}

export function CallPill({ time, muted, speaking, onMute, onEnd, onOpen }: Controls & { speaking?: boolean; onOpen(): void }) {
  return (
    <span className="call-pill">
      <Pressable className="call-pill-open" onClick={onOpen} aria-label="Return to the call with Home" title="Back to the call">
        <CallOrb state={speaking ? "speaking" : "quiet"} />
        Home
        <time>{time}</time>
      </Pressable>
      <IconButton size="small" label={muted ? "Unmute" : "Mute"} aria-pressed={muted} onClick={onMute}>
        <Icon name={muted ? "micOff" : "mic"} />
      </IconButton>
      <IconButton size="small" label="End call" className="call-end" onClick={onEnd}>
        <Icon name="hangUp" />
      </IconButton>
    </span>
  );
}

export interface CallPanelProps extends Controls {
  /** "dock" beside Home on a wide screen, "full" for the phone. */
  layout: "dock" | "full";
  state: CallState;
  status: string;
  lines: readonly CallLine[];
  /** Home's own request, while it waits. */
  confirm?: ReactNode;
  note?: string;
  speaker: boolean;
  onSpeaker(): void;
  onMinimise(): void;
  onOpen?(line: CallLine): void;
  /** Undo a thread this call started; only offered for those. */
  onUndo?(line: CallLine): void;
  undoing?: number;
}

export function CallPanel(props: CallPanelProps) {
  const { layout, time, muted, onMute, onEnd, onMinimise, state, status, lines, confirm, note, speaker, onSpeaker, onOpen, onUndo, undoing } = props;
  const [captions, setCaptions] = useState(true);
  const scroll = useRef<HTMLDivElement>(null);
  const said = lines.filter((l) => l.who !== "Action");
  const last = said.at(-1)?.id;
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [lines.length, lines.at(-1)?.text, confirm != null, captions]);
  const settled = lines.filter((l) => l.who === "Action");
  const full = layout === "full";
  const captionsButton = (
    <IconButton label={captions ? "Hide captions" : "Show captions"} aria-pressed={captions} onClick={() => setCaptions(!captions)}>
      <Icon name="captions" />
    </IconButton>
  );
  const round = (label: string, button: ReactNode) => (full ? <span className="call-ctl">{button}{label}</span> : button);
  return (
    <aside className={full ? "call-panel is-full" : "call-panel"} aria-label="Call with Home">
      {full ? (
        <header className="call-head">
          <IconButton label="Minimise call" onClick={onMinimise}><Icon name="chevDown" /></IconButton>
          <div className="call-title">
            <strong>Home</strong>
            <span><span className="call-live" />{time}</span>
          </div>
          {captionsButton}
        </header>
      ) : (
        <header className="call-head">
          <span className="call-live" />
          <strong>Call with Home</strong>
          <time>{time}</time>
          <span className="spacer" />
          {captionsButton}
          <IconButton label="Minimise call (Esc)" onClick={onMinimise}><Icon name="minimize" /></IconButton>
        </header>
      )}
      <div className="call-stage">
        <CallOrb state={state} />
        <p className="call-state" role="status">{status}</p>
      </div>
      <div className="call-capt" ref={scroll}>
        {captions && (
          <div className="call-lines" role="log" aria-label="Live captions">
            {lines.map((line) =>
              line.who === "Action" ? (
                <CallAction key={line.id} line={line} onOpen={line.started && onOpen ? () => onOpen(line) : undefined} />
              ) : (
                <p key={line.id} className={line.id === last ? "call-line is-now" : line.who === "You" ? "call-line is-you" : "call-line"}>
                  <small>{line.who}</small>
                  <span>{visible(line.text)}</span>
                </p>
              ),
            )}
          </div>
        )}
        {confirm}
        {!full && settled.length > 0 && (
          <section className="call-settled" aria-label="Settled on the call">
            <h3>Settled on the call <span>{settled.length}</span></h3>
            {settled.map((line) => (
              <div key={line.id} className="call-settled-row">
                <Icon name={line.text === "Denied" ? "failCircle" : "doneCircle"} />
                <span>{line.text} {line.title && <b>{visible(line.title)}</b>}{line.where && <> in {visible(line.where)}</>}</span>
                {line.started && onUndo && (
                  <Button size="small" variant="quiet" disabled={undoing !== undefined} onClick={() => onUndo(line)}
                    title="Stop and archive this thread">
                    {undoing === line.id ? "Undoing" : "Undo"}
                  </Button>
                )}
              </div>
            ))}
          </section>
        )}
      </div>
      {note && <p className="call-note" role="status">{note}</p>}
      <div className="call-ctrl">
        {round(muted ? "Muted" : "Mute",
          <IconButton className={muted ? "call-round is-on" : "call-round"} label={muted ? "Unmute" : "Mute"} aria-pressed={muted} onClick={onMute}>
            <Icon name={muted ? "micOff" : "mic"} />
          </IconButton>)}
        {round("Speaker",
          <IconButton className="call-round" label={speaker ? "Turn the voice off" : "Turn the voice on"} aria-pressed={speaker} onClick={onSpeaker}>
            <Icon name="speaker" />
          </IconButton>)}
        {round("End",
          <IconButton className="call-round call-end" label="End call" onClick={onEnd}>
            <Icon name="hangUp" />
          </IconButton>)}
      </div>
      {!full && <p className="call-hint"><Kbd>Esc</Kbd> minimises, the call keeps going</p>}
    </aside>
  );
}

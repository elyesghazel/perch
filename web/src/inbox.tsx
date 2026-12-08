// Every agent that is blocked on you, with what it asked, answerable in place.
// Agent panes show each open tool permission request with Allow once /
// Always allow / Deny; terminal panes get a reply box, plus Approve / Deny (the
// keys a Claude Code prompt expects) only while an agent CLI there is asking.
// What an agent said is shown as plain text; a request keeps every character
// (the permission card shows it as asked).

import { Children, type FormEvent, type ReactNode, useEffect, useState } from "react";
import { type Answer, type AnswerQuestion, PermissionAnswer, PermissionCard, QuestionAnswer, pendingEvent, providerName, resetsAt } from "./agent";
import { terminalApproves } from "./approve";
import { Icon, ProviderMark } from "./icons";
import { useThreadTitle } from "./thread-titles";
import { type InboxItem, basename } from "./model";
import type { Account } from "./model-choice";
import { panePreview } from "./preview";
import type { PaneId, PaneMeta, ReplyResult, Request } from "./protocol";
import { Button, ProviderAvatar, StatusTag } from "./ui";

export interface InboxActions {
  request(req: Request): Promise<ReplyResult>;
  /** Raw keys for the pane, e.g. Enter or Esc. */
  keys(pane: PaneId, bytes: string): void;
  /** Clear the ring for everyone once you have dealt with it. */
  dismiss(pane: PaneId): void;
  open(pane: PaneId): void;
  /** Answer an agent pane's permission request. */
  answer(pane: PaneId): Answer;
  answerQuestion(pane: PaneId, agent: string): AnswerQuestion;
  /** Continue an agent pane's thread on another provider. */
  handoff(pane: PaneId, provider: string): Promise<ReplyResult>;
  /** Resume an agent parked at a usage limit now. */
  resume(pane: PaneId): Promise<ReplyResult>;
}

interface InboxProps {
  items: InboxItem[];
  live: boolean;
  actions: InboxActions;
  /** The agent presets, for each thread's account colour. */
  accounts?: Account[];
  children?: ReactNode;
}

export function Inbox({ items, live, actions, accounts = [], children }: InboxProps) {
  if (!items.length && Children.count(children) === 0) {
    return (
      <div className="inbox">
        <p className="empty muted">Nothing needs you right now.</p>
      </div>
    );
  }
  return (
    <div className="inbox">
      <ul>
        {children}
        {items.map((item) => (
          <Ask key={item.pane.id} item={item} live={live} actions={actions} accounts={accounts} />
        ))}
      </ul>
    </div>
  );
}

/** The `{ok, error}` body the daemon answers requests with. */
function failure(result: ReplyResult): string | null {
  if ("Err" in result) return result.Err;
  const body = result.Ok as { ok?: boolean; error?: string } | null;
  return body && body.ok === false ? (body.error ?? "failed") : null;
}

const SCREEN_LINES = 12;

interface AskProps {
  item: InboxItem;
  live: boolean;
  actions: InboxActions;
  accounts: Account[];
}

function Ask(props: AskProps) {
  return props.item.pane.agent ? <AgentAsk {...props} /> : <TerminalAsk {...props} />;
}

/** The head of an inbox card: who asks, where, and that it waits. */
function AskHead({ pane, label, accounts, parked }: { pane: PaneMeta; label: string; accounts: Account[]; parked?: boolean }) {
  // The repository it works in; outside one, the workspace's name.
  const where = pane.project ? basename(pane.project) : label;
  const titleOf = useThreadTitle();
  const agent = pane.agent;
  const account = agent
    ? accounts.find((a) => a.provider === agent.provider && a.preset === agent.preset) ??
      (agent.preset ? undefined : accounts.find((a) => a.provider === agent.provider))
    : undefined;
  return (
    <div className="ask-head">
      <ProviderAvatar
        mark={agent ? <ProviderMark provider={agent.provider} /> : <Icon name="term" />}
        color={account?.color}
        label={agent ? providerName(agent.provider) : "Terminal"}
      />
      <span className="ask-who">
        <span className="title">{titleOf(pane)}</span>
        <span className="where">{where}</span>
      </span>
      {parked ? (
        <StatusTag tone="pause" icon={<Icon name="pauseCircle" />}>Paused</StatusTag>
      ) : (
        <StatusTag tone="need" icon={<Icon name="needCircle" />}>Needs you</StatusTag>
      )}
    </div>
  );
}

/** An agent pane: its open permission requests, or what it said last. */
function AgentAsk({ item, live, actions, accounts }: AskProps) {
  const { pane, wsLabel } = item;
  const pending = pane.agent?.pending ?? [];
  const answer = actions.answer(pane.id);
  const limit = pane.agent?.limit;
  const [error, setError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  async function handoff(provider: string) {
    setError(null);
    setSwitching(true);
    const failed = failure(await actions.handoff(pane.id, provider));
    setSwitching(false);
    if (failed) setError(failed);
  }
  // Every provider but the limited one (the daemon checks the name).
  const offers = limit ? ["claude", "codex"].filter((p) => p !== limit.provider) : [];
  const when = limit ? resetsAt(limit.resets_at) : "";
  const resumes = limit ? resetsAt(limit.resume_at) : "";
  async function resume() {
    setError(null);
    setSwitching(true);
    const failed = failure(await actions.resume(pane.id));
    setSwitching(false);
    if (failed) setError(failed);
  }
  const parked = !!limit && pending.length === 0;
  return (
    <li className={`ask ${parked ? "paused" : "needs"} agent-ask`} data-pane={pane.id}>
      <AskHead pane={pane} label={wsLabel} accounts={accounts} parked={parked} />
      {pending.length === 0 && !limit && <p className="question">{panePreview(pane) || "Needs you"}</p>}
      {limit && (
        <p className="question">
          Parked at {providerName(limit.provider)}'s usage limit{when ? ` (resets ${when})` : ""}.{" "}
          {resumes ? `perch resumes it ${resumes}.` : "Resume it once the limit has reset."}
        </p>
      )}
      {pending.map((p) => (
        <PermissionCard
          key={p.event}
          event={pendingEvent(p)}
          open
          answer={p.questions?.length && pane.agent ? (
            <QuestionAnswer pending={p} live={live} answer={actions.answerQuestion(pane.id, pane.agent.id)} />
          ) : (
            <PermissionAnswer pending={p} live={live} answer={answer} open={() => actions.open(pane.id)} />
          )}
        />
      ))}
      <div className="actions">
        {limit && pending.length === 0 && (
          <Button
            variant={resumes ? "quiet" : "primary"}
            disabled={!live || switching}
            onClick={() => void resume()}
          >
            Resume now
          </Button>
        )}
        {offers.map((p) => (
          <Button
            key={p}
            variant="primary"
            disabled={!live || switching}
            onClick={() => void handoff(p)}
          >
            Continue on {providerName(p)}
          </Button>
        ))}
        <Button variant="quiet" onClick={() => actions.open(pane.id)}>
          Open
        </Button>
        {pending.length === 0 && (
          <Button
            variant="quiet"
            disabled={!live}
            title="Clear this from the inbox"
            onClick={() => actions.dismiss(pane.id)}
          >
            Dismiss
          </Button>
        )}
      </div>
      {error && <p className="error">{error}</p>}
    </li>
  );
}

function TerminalAsk({ item, live, actions, accounts }: AskProps) {
  const { pane, wsLabel } = item;
  const titleOf = useThreadTitle();
  const [screen, setScreen] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A terminal's prompt can be a command: panePreview keeps it as written.
  const asked = panePreview(pane) || "Needs you";
  const ringKey = `${pane.ring?.at?.secs_since_epoch ?? 0}:${pane.ring?.at?.nanos_since_epoch ?? 0}`;

  // The end of the pane's screen: the prompt and its options, as text.
  useEffect(() => {
    if (!live) return;
    let stop = false;
    const load = async () => {
      const result = await actions.request({ op: "read", pane: pane.id, lines: SCREEN_LINES });
      if (stop || failure(result) || !("Ok" in result)) return;
      const body = result.Ok as { screen?: string };
      setScreen(body.screen?.trimEnd() || null);
    };
    load();
    const timer = window.setInterval(load, 4000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [live, pane.id, ringKey, actions]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    const result = await actions.request({ op: "send", pane: pane.id, text, enter: true });
    setBusy(false);
    const failed = failure(result);
    if (failed) setError(failed);
    else setText("");
  }

  function key(bytes: string) {
    actions.keys(pane.id, bytes);
    actions.dismiss(pane.id);
  }

  return (
    <li className="ask needs" data-pane={pane.id}>
      <AskHead pane={pane} label={wsLabel} accounts={accounts} />
      <p className="question">{asked}</p>
      {screen && <pre className="screen">{screen}</pre>}
      <form className="reply" onSubmit={send}>
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Reply"
          aria-label={`Reply to ${titleOf(pane)}`}
          autoComplete="off"
          enterKeyHint="send"
        />
        <Button type="submit" disabled={busy || !text.trim() || !live}>
          Send
        </Button>
      </form>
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
        <Button
          variant="quiet"
          disabled={!live}
          title="Clear this from the inbox without answering"
          onClick={() => actions.dismiss(pane.id)}
        >
          Dismiss
        </Button>
      </div>
      {error && <p className="error">{error}</p>}
    </li>
  );
}

// The parts of the Automations page (the redesign): the status ring, a card
// per automation (up to about eight), a dense row per automation past that,
// and the strip for what waits on you with its Start / Skip sheet.

import { type ReactNode, useEffect, useState } from "react";

import { visible } from "./agent";
import { type Automation, folderName, nearTime, type Ring } from "./automation-list.ts";
import { contextTarget, type ContextAction, openContextMenu } from "./context-menu";
import { Icon, type IconName, ProviderMark } from "./icons";
import { AutomationBadge } from "./modes";
import type { ReplyResult, Request, WatcherItem, WatcherMeta } from "./protocol";
import { Button, Dialog, ErrorText, IconButton, Loading, Pressable, ProviderAvatar, Toggle, cx } from "./ui";

/** The ring is the state, the icon inside what starts it. */
export function StatusRing({ ring, icon, size = "medium", label }: { ring: Ring; icon: IconName; size?: "small" | "medium"; label?: string }) {
  return (
    <span className={cx("au-ring", `is-${ring}`, size === "small" && "is-sm")} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <svg className="au-ring-svg" viewBox="0 0 36 36" aria-hidden="true">
        <circle className="au-ring-t" cx="18" cy="18" r="16.5" />
        {ring === "work" && <circle className="au-ring-v" cx="18" cy="18" r="16.5" pathLength="100" strokeDasharray="30 70" />}
      </svg>
      <Icon name={icon} />
    </span>
  );
}

const RING_WORD: Record<Ring, string> = {
  work: "working",
  need: "waiting for you",
  ok: "last run fine",
  bad: "last run failed",
  idle: "not run yet",
  off: "paused",
};

const TONE_ICON = { work: "arc", need: "needCircle", ok: "doneCircle", bad: "failCircle", idle: "pauseCircle" } as const;

/** How the last run went: its outcome icon, a one-line result, the time. */
function LastRun({ last, now }: { last: Automation["last"]; now: number }) {
  if (!last) return <span className="au-dim">not run yet</span>;
  return (
    <>
      <Icon name={TONE_ICON[last.tone]} className={cx(`au-tone-${last.tone}`, last.spin && "k-spin")} />
      <span className="au-last-text">{visible(last.text)}</span>
      {last.at > 0 && <span className="au-dim">{nearTime(last.at, now)}</span>}
    </>
  );
}

/** "1 working · 1 waiting for you · 1 ignored". */
function Counts({ a }: { a: Automation }) {
  const { working, waiting, ignored } = a.counts;
  if (a.kind !== "watcher" || !(working || waiting || ignored)) return null;
  return (
    <div className="au-counts">
      {working > 0 && <span className="au-count is-work">{working} working</span>}
      {waiting > 0 && <span className="au-count is-need">{waiting} waiting for you</span>}
      {ignored > 0 && <span className="au-count">{ignored} ignored</span>}
    </div>
  );
}

/** Its permission: "Asks first", or the Auto / Bypass tag. */
function Mode({ mode }: { mode: string | null | undefined }) {
  return mode === "auto" || mode === "bypassPermissions" ? <AutomationBadge mode={mode} /> : <span>Asks first</span>;
}

export interface CardActions {
  live: boolean;
  provider(preset: string): string | undefined;
  color(preset: string): string | null | undefined;
  enable(a: Automation, on: boolean): void;
  run(a: Automation): void;
  open(a: Automation): void;
  context(a: Automation): ContextAction[];
}

function Agent({ a, act }: { a: Automation; act: CardActions }) {
  const provider = act.provider(a.preset);
  return (
    <span className="au-meta">
      {a.cwd && (
        <span>
          {provider && <ProviderAvatar mark={<ProviderMark provider={provider} />} color={act.color(a.preset)} size="small" bare />}
          {visible(folderName(a.cwd))}
        </span>
      )}
      <span>{visible(a.preset)}</span>
      <Mode mode={a.mode} />
    </span>
  );
}

export function AutomationCard({ a, act, now }: { a: Automation; act: CardActions; now: number }) {
  return (
    <article className={cx("au-card", !a.enabled && "is-off")} ref={contextTarget(() => act.context(a))} data-automation={a.key} aria-label={a.name}>
      <div className="au-card-h">
        <StatusRing ring={a.ring} icon={a.icon} label={RING_WORD[a.ring]} />
        <Pressable className="au-card-t" onClick={() => act.open(a)} title="Open its runs">
          <b>{visible(a.name)}</b>
          <span className="au-card-s">{visible(a.sentence)}</span>
        </Pressable>
        <Toggle className="au-switch" aria-label={`${a.name} on`} checked={a.enabled} disabled={!act.live}
          onChange={(e) => act.enable(a, e.target.checked)} />
      </div>
      <Counts a={a} />
      <div className="au-card-runs">
        <div className="au-kv">
          <span>{a.nextLabel}</span>
          <span>{visible(a.next)}</span>
        </div>
        <div className="au-kv">
          <span>Last</span>
          <span><LastRun last={a.last} now={now} /></span>
        </div>
      </div>
      <div className="au-card-f">
        <Agent a={a} act={act} />
        <span className="au-spacer" />
        {a.run && (
          <Button size="small" variant="quiet" disabled={!act.live || !a.enabled && a.run === "Check now"} onClick={() => act.run(a)}>
            {a.run === "Run now" && <Icon name="play" />}
            {a.run}
          </Button>
        )}
        <IconButton size="small" label={`Actions for ${a.name}`} aria-haspopup="menu" onClick={(e) => openContextMenu(e.currentTarget)}>
          <Icon name="more" />
        </IconButton>
      </div>
    </article>
  );
}

/** One automation as a dense row (past about eight): ring, name and
 * sentence, folder, waiting count, last run, next run, switch. */
export function AutomationLine({ a, act, now }: { a: Automation; act: CardActions; now: number }) {
  const provider = act.provider(a.preset);
  return (
    <div className={cx("au-line", !a.enabled && "is-off")} ref={contextTarget(() => act.context(a))} data-automation={a.key} role="row">
      <Pressable className="au-line-main" onClick={() => act.open(a)} title="Open its runs">
        <StatusRing ring={a.ring} icon={a.icon} size="small" label={RING_WORD[a.ring]} />
        <span className="au-line-t">
          <b>{visible(a.name)}</b>
          <span>{visible(a.sentence)}</span>
        </span>
        <span className="au-line-where">
          {provider && <ProviderAvatar mark={<ProviderMark provider={provider} />} color={act.color(a.preset)} size="small" bare />}
          {visible(folderName(a.cwd))}
        </span>
        <span className="au-line-wait">{a.counts.waiting > 0 && <span className="au-count is-need">{a.counts.waiting} waiting</span>}</span>
        <span className="au-line-last"><LastRun last={a.last} now={now} /></span>
        <span className="au-line-next">{a.nextLabel === "Checks" ? `every ${a.next.replace(/^every /, "")}` : visible(a.next)}</span>
      </Pressable>
      <Toggle className="au-switch" aria-label={`${a.name} on`} checked={a.enabled} disabled={!act.live}
        onChange={(e) => act.enable(a, e.target.checked)} />
    </div>
  );
}

export function AutomationLines({ list, act, now }: { list: readonly Automation[]; act: CardActions; now: number }) {
  return (
    <div className="au-lines" role="table" aria-label="Automations">
      <div className="au-lines-head" role="row">
        <span role="columnheader">Automation</span>
        <span role="columnheader">Folder</span>
        <span role="columnheader" aria-label="Waiting" />
        <span role="columnheader">Last run</span>
        <span role="columnheader">Next</span>
        <span role="columnheader">On</span>
      </div>
      {list.map((a) => <AutomationLine key={a.key} a={a} act={act} now={now} />)}
    </div>
  );
}

type WatcherRequest = (req: Request) => Promise<ReplyResult>;

function result<T>(reply: ReplyResult): T | string {
  if ("Err" in reply) return reply.Err;
  const body = reply.Ok as { ok?: boolean; error?: string } | null;
  return body?.ok ? body as T : body?.error ?? "Request failed";
}

export interface Waiting {
  watcher: WatcherMeta;
  item: WatcherItem;
  status: "pending" | "review";
}

/** What waits on you, as a strip on top of the page with Skip and Start.
 * Start opens the sheet that shows the whole prompt first: nothing starts
 * before it has been read. */
export function WaitingBanner({ waiting, live, request, provider, now }: {
  waiting: Waiting;
  live: boolean;
  request: WatcherRequest;
  provider?: string;
  now: number;
}) {
  const { watcher, item, status } = waiting;
  const [sheet, setSheet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const review = status === "review";
  async function skip() {
    setBusy(true);
    setError("");
    const answer = result(await request({ op: "watcher_decide", item: item.id, status, approve: false }));
    if (typeof answer === "string") setError(answer);
    setBusy(false);
  }
  const agent = provider === "codex" ? "Codex" : provider === "claude" ? "Claude" : visible(watcher.action.preset);
  return (
    <section className="au-ask" aria-label="Waiting for you">
      <StatusRing ring="need" icon="needCircle" />
      <div className="au-ask-t">
        <b>
          {visible(watcher.name)} {review ? "has a result to publish for" : `wants to start ${agent} on`} <em>{visible(item.title)}</em>
        </b>
        <span>
          {[item.author ? `From ${visible(item.author)}, on your list` : "", watcher.action.cwd ? `in ${visible(folderName(watcher.action.cwd))}` : "", limitWords(watcher), nearTime(item.created_ms, now)]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {error && <ErrorText>{visible(error)}</ErrorText>}
      </div>
      <Button size="small" disabled={!live || busy} onClick={() => void skip()}>Skip</Button>
      <Button size="small" variant="primary" disabled={!live || busy} onClick={() => setSheet(true)}>{review ? (watcher.result.kind === "pr" ? "Publish" : "Post") : "Start"}</Button>
      {sheet && <StartSheet waiting={waiting} agent={agent} live={live} request={request} now={now} onClose={() => setSheet(false)} />}
    </section>
  );
}

function limitWords(w: WatcherMeta): string {
  const cost = w.limits.max_cost_cents ? `$${(w.limits.max_cost_cents / 100).toFixed(2).replace(/\.00$/, "")} and ` : "";
  return w.limits.max_minutes ? `up to ${cost}${w.limits.max_minutes} min` : "";
}

const RESULT_DONE = { none: "kept in perch", notify: "tells you", comment: "a comment, after your review", pr: "a PR, after your review" } as const;

/** The Start / Skip sheet: the item's text, quoted as data, where it runs and
 * its limits. Start waits until the text is in. */
function StartSheet({ waiting, agent, live, request, now, onClose }: {
  waiting: Waiting;
  agent: string;
  live: boolean;
  request: WatcherRequest;
  now: number;
  onClose(): void;
}) {
  const { watcher, item, status } = waiting;
  const review = status === "review";
  const [detail, setDetail] = useState<WatcherItem | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!live) return;
    let gone = false;
    void request({ op: "watcher_item_get", item: item.id }).then((reply) => {
      if (gone) return;
      const answer = result<{ item: WatcherItem }>(reply);
      if (typeof answer === "string") setError(answer);
      else if (answer.item.status === status) setDetail(answer.item);
      else setError("This item is no longer waiting for that answer.");
    });
    return () => {
      gone = true;
    };
  }, [live, request, item.id, status]);
  async function decide(approve: boolean) {
    setBusy(true);
    setError("");
    const answer = result(await request({ op: "watcher_decide", item: item.id, status, approve }));
    setBusy(false);
    if (typeof answer === "string") setError(answer);
    else onClose();
  }
  const publish = watcher.result.kind === "pr" ? "Publish" : "Post";
  const facts: [string, ReactNode][] = [
    ["Runs in", [folderName(watcher.action.cwd), watcher.action.worktree ? "a new branch" : ""].filter(Boolean).join(", ")],
    ["Agent", `${agent} · ${watcher.action.preset}`],
    ["Limits", limitWords(watcher).replace(/^up to /, "") || "none"],
    ["When done", RESULT_DONE[watcher.result.kind]],
  ];
  return (
    <Dialog label="Waiting for you" onClose={onClose} className="au-start">
      <div className="dialog-body">
        <p className="au-start-kind">
          <StatusRing ring="need" icon="needCircle" size="small" />
          <span><b>Waiting for you</b> · {visible(watcher.name)} · {nearTime(item.created_ms, now)}</span>
        </p>
        <h2 className="dialog-h">{review ? `${publish} the result of ${visible(item.title)}?` : `Start ${agent} on ${visible(item.title)}?`}</h2>
        <div className="au-quote">
          <span>{review ? "The agent's result, read as data" : `Text${item.author ? ` from ${visible(item.author)}` : ""}, read as data`}</span>
          {detail ? <pre>{visible(review ? detail.summary ?? "No summary" : detail.prompt)}</pre> : !error && <Loading />}
        </div>
        <dl className="au-facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{typeof v === "string" ? visible(v) : v}</dd>
            </div>
          ))}
        </dl>
        {error && <ErrorText role="alert">{visible(error)}</ErrorText>}
        <div className="dialog-actions au-start-actions">
          <Button disabled={!live || busy} onClick={() => void decide(false)}>Skip</Button>
          <Button variant="primary" disabled={!live || busy || !detail} onClick={() => void decide(true)}>{review ? publish : "Start"}</Button>
        </div>
        <p className="au-start-note">Skip leaves a note on the automation. Nothing is posted anywhere.</p>
      </div>
    </Dialog>
  );
}

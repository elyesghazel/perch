// Watchers (#99): a row each on the Automations page, the form to create or
// edit one, the one-sentence draft, and the approvals they wait for.
import type { ContextAction } from "./context-menu";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { visible } from "./agent";
import { Icon } from "./icons";
import type { PaneId, ReplyResult, Request, WatcherItem, WatcherMeta, WatcherSource, WatcherSpec } from "./protocol";
import { outsideSource, whoStarts } from "./automation-mode";
import { AutomationMode } from "./modes";
import { RepoField } from "./repo-field";
import { AutomationRow, folderName, nearTime, type Outcome, OutcomeTag } from "./automation-row";
import { Button, Card, CodeBlock, Disclosure, Field, FieldRow, FormDialog, FormSection, Input, NeedCard, NumberInput, Pressable, RingAvatar, RowStatus, Segmented, Select, Textarea, ToggleField, ErrorText, Loading, toast } from "./ui";

const sources = {
  github_issues: "GitHub issues",
  github_review_comments: "GitHub review comments",
  github_ci: "GitHub CI failures",
  mail: "Maildir",
  webhook: "Webhook",
  mcp: "Remote tasks (MCP connector)",
  schedule: "Schedule",
  files: "File changes",
} satisfies Record<WatcherSource["type"], string>;

type WatcherRequest = (req: Request) => Promise<ReplyResult>;

function result<T>(reply: ReplyResult): T | string {
  if ("Err" in reply) return reply.Err;
  const body = reply.Ok as { ok?: boolean; error?: string } | null;
  return body?.ok ? body as T : body?.error ?? "Request failed";
}

function newSource(type: WatcherSource["type"]): WatcherSource {
  switch (type) {
    case "github_issues":
    case "github_review_comments":
    case "github_ci":
      return { type, repo: "" };
    case "mail":
    case "files":
      return { type, dir: "" };
    case "schedule":
      return { type, cron: "0 9 * * *" };
    case "webhook":
    case "mcp":
      return { type };
  }
}

function blank(preset: string): WatcherSpec {
  return {
    rev: 0,
    name: "",
    enabled: false,
    source: newSource("github_issues"),
    filter: { authors: [], labels: [] },
    action: { preset, cwd: "", prompt: "", worktree: false },
    gate: "ask",
    limits: { max_concurrent: 1, max_minutes: 60, max_subagents: 3 },
    result: { kind: "none", review: true },
  };
}

export function waitingWatcherItems(watchers: WatcherMeta[] | null) {
  return (watchers ?? []).flatMap((watcher) =>
    watcher.items.flatMap((item) =>
      item.status === "pending" || item.status === "review" ? [{ watcher, item, status: item.status }] : [],
    ),
  ).sort((a, b) => b.item.created_ms - a.item.created_ms);
}

export function WatcherApproval({
  watcher, item, status, live, request, open,
}: ReturnType<typeof waitingWatcherItems>[number] & {
  live: boolean;
  request: WatcherRequest;
  open(pane: PaneId): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const review = status === "review";
  const pane = item.pane;
  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState<WatcherItem | null>(null);
  const [loading, setLoading] = useState(false);
  async function reveal(opened: boolean) {
    setExpanded(opened);
    if (!opened || detail || loading || !live) return;
    setLoading(true);
    setError("");
    const answer = result<{ item: WatcherItem }>(await request({ op: "watcher_item_get", item: item.id }));
    if (typeof answer === "string") setError(answer);
    else if (answer.item.status === status) setDetail(answer.item);
    else setError("This item is no longer waiting for that answer.");
    setLoading(false);
  }
  async function decide(approve: boolean) {
    setBusy(true);
    setError("");
    const answer = result(await request({ op: "watcher_decide", item: item.id, status, approve }));
    if (typeof answer === "string") setError(answer);
    setBusy(false);
  }
  const publish = watcher.result.kind === "pr" ? "Publish" : "Post";
  return (
    <NeedCard className="watcher-approval" title={visible(item.title)} where={folderName(watcher.action.cwd) || undefined}
      lead={<RingAvatar state="needs"><Icon name="bolt" /></RingAvatar>}
      kind={`Watcher · ${visible(watcher.name)}${item.author ? ` · ${visible(item.author)}` : ""}`}
      code={review && item.commit ? `${visible(item.branch ?? "")} · ${item.commit.slice(0, 12)}` : undefined}
      label={review ? publish : "Run"}
      note={review
        ? watcher.result.kind === "pr" ? "Open a pull request with the result." : "Post the result as a comment."
        : "Start an agent with this prompt."}
      // The answer waits until the full prompt or result has been read.
      onOpen={() => void reveal(!expanded)} openLabel={expanded ? "Hide" : review ? "Result" : "Details"}
      error={error ? visible(error) : undefined}
      side={pane !== undefined && <Button variant="quiet" size="small" onClick={() => open(pane)}>Open agent</Button>}
      actions={<>
        <Button size="small" disabled={!live || busy} onClick={() => void decide(false)}>Skip</Button>
        <Button size="small" variant="primary" disabled={!live || busy || !expanded || !detail}
          title={expanded && detail ? undefined : review ? "Read the result first" : "Read the full prompt first"}
          onClick={() => void decide(true)}>
          {review ? publish : "Start"}
        </Button>
      </>}>
      {expanded && loading && <Loading className="k-need-note" />}
      {expanded && detail && <pre className="k-need-code is-long">{visible(review ? detail.summary ?? "No summary" : detail.prompt)}</pre>}
    </NeedCard>
  );
}

/** What the sidebar asked for: the empty form, or the one-sentence draft. */
export type WatcherCreate = "form" | "describe";

export interface WatcherListProps {
  watchers: WatcherMeta[];
  presets: string[];
  /** Each agent preset's provider. */
  providers: Record<string, string>;
  /** Each agent preset's account colour, if it has one. */
  colors: Record<string, string | null | undefined>;
  /** Auto, Bypass or Ask (null) for one watcher (#183). */
  setMode(id: number, rev: number, mode: string | null, confirm: boolean): Promise<string | null>;
  live: boolean;
  request: WatcherRequest;
  open(pane: PaneId): void;
  /** One watcher's detail: just its row, open. null: none (a schedule's
   * detail), keeping only an open form or secret. */
  only?: number | null;
  create?: WatcherCreate | null;
  onCreated?(): void;
  editId: number | null;
  onEditDone(): void;
  context(id: number, edit: () => void, disabled: boolean): ContextAction[];
  /** The daemon suggests and checks repositories (#74). */
  repoLookup?: boolean;
}

const WATCHER_FAILED: Partial<Record<Request["op"], string>> = {
  watcher_delete: "Couldn't delete the watcher",
  watcher_enable: "Couldn't switch the watcher",
  watcher_poll: "Couldn't check the watcher",
};

/** The watchers for the Automations page: the open form, draft, error or
 * new secret (`panel`), one row per watcher, and ways to start a new one. */
export function useWatchers({ watchers, presets, repoLookup, providers, colors, setMode, live, request, open, only, create, onCreated, editId, onEditDone, context }: WatcherListProps) {
  const [editing, setEditing] = useState<WatcherSpec | null>(null);
  const [description, setDescription] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState<string[]>([]);
  const [hook, setHook] = useState<{ path: string; secret: string } | null>(null);

  const typed = useRef(false);
  useEffect(() => {
    typed.current = false;
  }, [editing]);

  useEffect(() => {
    if (!create) return;
    onCreated?.();
    // A form with something in it stays; an untouched empty one gives way.
    const filled = editing
      ? typed.current || editing.id !== undefined || editing.name !== ""
      : drafting && description.trim() !== "";
    if (filled) return;
    setError("");
    setMissing([]);
    if (create === "describe") {
      setEditing(null);
      setDrafting(true);
    } else {
      setDrafting(false);
      setEditing(blank(presets[0] ?? ""));
    }
    // Only a new request opens a form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [create]);

  async function draft(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const answer = result<{ watcher: WatcherSpec; missing: string[] }>(
      await request({ op: "watcher_draft", text: description.trim() }),
    );
    if (typeof answer === "string") setError(answer);
    else {
      setEditing(answer.watcher);
      setMissing(answer.missing);
      setDrafting(false);
      setDescription("");
    }
    setBusy(false);
  }

  async function act(req: Request) {
    setError("");
    setBusy(true);
    const answer = result<{ hook?: string; secret?: string }>(await request(req));
    setBusy(false);
    // A save that failed stays in its form; a row's action says so in a toast.
    if (typeof answer === "string") {
      if (req.op === "watcher_save") setError(answer);
      else toast.fail(WATCHER_FAILED[req.op] ?? "Couldn't change the watcher", answer);
      return;
    }
    if (req.op === "watcher_save") {
      setEditing(null);
      toast.ok(req.watcher.id === undefined ? "Watcher created" : "Watcher saved", { body: visible(req.watcher.name) });
      if (answer.hook && answer.secret) setHook({ path: answer.hook, secret: answer.secret });
    } else if (req.op === "watcher_delete") toast.ok("Watcher deleted");
    else if (req.op === "watcher_enable") toast.ok(req.enabled ? "Watcher turned on" : "Watcher paused");
    else if (req.op === "watcher_poll") toast.ok("Checking now");
  }

  async function edit(watcher: WatcherMeta) {
    setError("");
    setMissing([]);
    if (!watcher.prompt_clipped) {
      setEditing(watcher);
      return;
    }
    setBusy(true);
    const answer = result<{ watcher: WatcherSpec }>(await request({ op: "watcher_get", id: watcher.id }));
    setBusy(false);
    if (typeof answer === "string") toast.fail("Couldn't open the watcher", answer);
    else setEditing(answer.watcher);
  }

  const idle = live && !busy && !editing && !drafting;
  useEffect(() => {
    if (editId === null) return;
    onEditDone();
    const watcher = watchers.find((row) => row.id === editId);
    if (idle && watcher) void edit(watcher);
  });

  // The form opens above the list: bring it into view.
  const form = useRef<HTMLDivElement>(null);
  const formOpen = editing !== null || drafting;
  useEffect(() => {
    if (formOpen) form.current?.scrollIntoView({ block: "nearest" });
  }, [formOpen]);

  const shown = only === undefined ? watchers : watchers.filter((watcher) => watcher.id === only);
  const panel = (drafting || editing || error || hook) && (
    <div className="watchers" ref={form} aria-label="New or edited watcher" onInput={() => { typed.current = true; }}>
      {drafting && (
        <FormDialog
          label="Describe a watcher"
          title="Describe a watcher"
          description="Say in a sentence what should start an agent; perch drafts the watcher for you to check."
          submit="Create draft"
          onSubmit={(event) => void draft(event)}
          onCancel={() => { setDrafting(false); setError(""); }}
          disabled={!live || busy || !description.trim()}
          error={error && visible(error)}
        >
          <Field label="What should trigger an agent?">
            <Textarea required rows={3} maxLength={8192} value={description} autoFocus
              placeholder="e.g. When an issue on owner/repo gets the bug label, try a fix and open a PR."
              onChange={(event) => setDescription(event.target.value)} />
          </Field>
        </FormDialog>
      )}
      {editing && (
        <WatcherForm initial={editing} presets={presets} missing={missing} disabled={!live || busy} error={error}
          lookup={repoLookup && live ? request : undefined}
          save={(watcher, new_secret) => void act({ op: "watcher_save", watcher, new_secret })}
          cancel={() => { setEditing(null); setError(""); }} />
      )}
      {hook && (
        <Card as="div" className="sched-card">
          <p>Copy this webhook secret now. It appears only once.</p>
          <p><code>{hook.path}</code></p>
          <CodeBlock>{hook.secret}</CodeBlock>
          <Button variant="quiet" onClick={() => setHook(null)}>Hide secret</Button>
        </Card>
      )}
    </div>
  );
  const rows = shown.map((watcher) => ({
    key: `w${watcher.id}`,
    kind: "watcher" as const,
    name: watcher.name,
    node: (
      <WatcherRow key={`w${watcher.id}`} watcher={watcher} provider={providers[watcher.action.preset]}
        color={colors[watcher.action.preset]} setMode={setMode} disabled={!idle} act={act} detail={only === watcher.id}
        edit={() => void edit(watcher)} open={open} context={context} />
    ),
  }));
  return {
    panel,
    rows,
    /** Nothing open and perch is here: a new watcher may start. */
    idle,
    startNew: () => {
      setError("");
      setMissing([]);
      setEditing(blank(presets[0] ?? ""));
    },
    startDescribe: () => {
      setError("");
      setDrafting(true);
    },
    /** Opens the form with a draft in it (the draft sheet's full form). */
    startWith: (spec: WatcherSpec) => {
      setError("");
      setMissing([]);
      setEditing(spec);
    },
    /** Saves a new watcher from the draft sheet; resolves to an error or
     * null. A new webhook's secret shows here once, as after the form. */
    saveNew: async (watcher: WatcherSpec): Promise<string | null> => {
      const answer = result<{ hook?: string; secret?: string }>(await request({ op: "watcher_save", watcher }));
      if (typeof answer === "string") return answer;
      toast.ok("Automation turned on", { body: visible(watcher.name) });
      if (answer.hook && answer.secret) setHook({ path: answer.hook, secret: answer.secret });
      return null;
    },
  };
}

/** What a watcher listens to, in one line. */
function sourceLine(watcher: WatcherMeta): string {
  const { source, result: output, filter } = watcher;
  const parts: string[] = [sources[source.type]];
  if ("repo" in source && source.repo) parts[0] += ` on ${source.repo}`;
  if (source.type === "github_issues" && filter.labels.length) parts[0] = `Issues labelled ${filter.labels.join(", ")} on ${source.repo}`;
  if (source.type === "files") parts[0] = `New files in ${folderName(source.dir)}/${source.pattern ?? "*"}`;
  if (source.type === "mail") parts[0] = `Mail in ${folderName(source.dir)}`;
  if (source.type === "schedule") parts[0] = `Schedule ${source.cron}`;
  if (output.kind === "pr") parts.push("opens a PR");
  if (output.kind === "comment") parts.push("posts a comment");
  if (output.kind === "notify") parts.push("notifies");
  return parts.join(" · ");
}

function every(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600} h`;
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} s`;
}

const itemOutcome: Record<WatcherItem["status"], Outcome> = {
  pending: { tone: "need", icon: "needCircle", word: "needs you" },
  review: { tone: "need", icon: "needCircle", word: "ready to publish" },
  needs_you: { tone: "need", icon: "needCircle", word: "needs you" },
  queued: { tone: "work", icon: "arc", word: "queued", spin: true },
  starting: { tone: "work", icon: "arc", word: "starting", spin: true },
  running: { tone: "work", icon: "arc", word: "running", spin: true },
  finishing: { tone: "work", icon: "arc", word: "finishing", spin: true },
  publishing: { tone: "work", icon: "arc", word: "publishing", spin: true },
  done: { tone: "done", icon: "doneCircle", word: "done" },
  failed: { tone: "bad", icon: "failCircle", word: "failed" },
  rejected: { tone: "pause", icon: "pauseCircle", word: "rejected" },
};

export { itemOutcome };

function WatcherRow({ watcher, provider, color, setMode, disabled, act, edit, open, detail, context }: {
  watcher: WatcherMeta;
  provider: string | undefined;
  color: string | null | undefined;
  setMode(id: number, rev: number, mode: string | null, confirm: boolean): Promise<string | null>;
  detail: boolean;
  context(id: number, edit: () => void, disabled: boolean): ContextAction[];
  disabled: boolean;
  act(req: Request): Promise<void>;
  edit(): void;
  open(pane: PaneId): void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [opened, setOpened] = useState(false);
  const { id, rev, source } = watcher;
  const canPoll = "repo" in source || source.type === "mail" || source.type === "files";
  const latest = watcher.items.reduce<WatcherItem | undefined>((a, b) => (!a || b.created_ms > a.created_ms ? b : a), undefined);
  const next = !watcher.enabled
    ? "Paused"
    : canPoll
      ? watcher.interval_secs ? `Checks every ${every(watcher.interval_secs)}` : watcher.last_poll ? `Checked ${nearTime(watcher.last_poll)}` : "Checks soon"
      : source.type === "webhook" ? "Waits for a webhook" : source.type === "mcp" ? "Waits for a task" : `On ${sources[source.type].toLowerCase()}`;
  const last = watcher.error
    ? <OutcomeTag outcome={{ tone: "bad", icon: "failCircle", word: "" }} title={visible(watcher.error)}>Check failed</OutcomeTag>
    : latest
      ? <OutcomeTag outcome={itemOutcome[latest.status]}>Fired {nearTime(latest.created_ms)} · {itemOutcome[latest.status].word}</OutcomeTag>
      : <span className="faint">Nothing yet</span>;
  return (
    <AutomationRow
      kind="watcher"
      id={id}
      icon={"repo" in source ? "branch" : source.type === "files" ? "file" : source.type === "mail" ? "inbox" : source.type === "schedule" ? "clock" : source.type === "mcp" ? "globe" : "link"}
      title={visible(watcher.name)}
      sub={visible(sourceLine(watcher))}
      preset={visible(watcher.action.preset)}
      provider={provider}
      color={color}
      cwd={visible(watcher.action.cwd)}
      mode={watcher.permission_mode}
      next={next}
      last={last}
      enabled={watcher.enabled}
      switchDisabled={disabled}
      onEnable={(on) => void act({ op: "watcher_enable", id, rev, enabled: on })}
      open={opened || detail}
      onOpen={setOpened}
      context={() => context(id, edit, disabled)}
    >
      <p className="watcher-text">{sources[source.type]}{"repo" in source && <> · {source.repo}</>}</p>
      <p className="sched-where muted">
        <span>{visible(watcher.action.preset)}</span>
        <code>{visible(watcher.action.cwd)}</code>
      </p>
      {watcher.last_poll !== undefined && <p className="muted">Last checked {new Date(watcher.last_poll).toLocaleString()}</p>}
      {watcher.ignored > 0 && <p className="muted">{watcher.ignored} ignored · {visible(watcher.last_ignored ?? "")}</p>}
      {watcher.error && <ErrorText>{visible(watcher.error)}</ErrorText>}
      <AutomationMode
        kind="watcher"
        provider={provider}
        mode={watcher.permission_mode}
        dropped={watcher.mode_dropped}
        outside={outsideSource(source.type)}
        starts={whoStarts(source.type, watcher.gate)}
        disabled={disabled}
        onSet={(mode, confirm) => setMode(id, rev, mode, confirm)}
      />
      <div className="actions">
        <Button variant="quiet" disabled={disabled} onClick={edit}>Edit</Button>
        {canPoll ? (
          <Button variant="quiet" disabled={disabled || !watcher.enabled}
            onClick={() => void act({ op: "watcher_poll", id, rev })}>Check now</Button>
        ) : null}
        {confirm ? (
          <>
            <Button variant="deny" disabled={disabled} onClick={() => {
              void act({ op: "watcher_delete", id, rev });
              setConfirm(false);
            }}>Confirm delete</Button>
            <Button variant="quiet" onClick={() => setConfirm(false)}>Cancel</Button>
          </>
        ) : <Button variant="quiet" disabled={disabled} onClick={() => setConfirm(true)}>Delete</Button>}
      </div>
      {watcher.items.length > 0 && (
        <Disclosure title="Recent items" quiet defaultOpen={detail}>
          <ul className="runs">
            {watcher.items.map((item) => <RecentItem key={item.id} item={item} open={open} />)}
          </ul>
        </Disclosure>
      )}
    </AutomationRow>
  );
}

function RecentItem({ item, open }: { item: WatcherItem; open(pane: PaneId): void }) {
  const title = visible(item.title);
  const pane = item.pane;
  return (
    <li className="watcher-text">
      {pane === undefined ? title : <Pressable onClick={() => open(pane)}>{title} ↗</Pressable>}
      <span className="muted"> · {item.status.replaceAll("_", " ")}{item.reason && ` · ${visible(item.reason)}`}</span>
      {item.result_url?.startsWith("https://github.com/") && (
        <> · <a href={item.result_url} target="_blank" rel="noreferrer">View on GitHub</a></>
      )}
    </li>
  );
}

/** The trigger picker's choices; GitHub's three sources share one. */
type Trigger = "github" | "mail" | "files" | "webhook" | "schedule" | "mcp";
const triggers: readonly { value: Trigger; label: string }[] = [
  { value: "github", label: "GitHub" },
  { value: "mail", label: "Mail" },
  { value: "files", label: "Files" },
  { value: "webhook", label: "Webhook" },
  { value: "schedule", label: "Schedule" },
  { value: "mcp", label: "Remote task" },
];
const triggerOf = (type: WatcherSource["type"]): Trigger => (type.startsWith("github_") ? "github" : type as Trigger);

function WatcherForm({ initial, presets, missing, disabled, error, lookup, save, cancel }: {
  initial: WatcherSpec;
  presets: string[];
  missing: string[];
  disabled: boolean;
  error: string;
  /** Asks the daemon for repository suggestions and checks; none where it cannot. */
  lookup?: WatcherRequest;
  save(spec: WatcherSpec, newSecret: boolean): void;
  cancel(): void;
}) {
  const [spec, setSpec] = useState<WatcherSpec>(() => {
    const { id, rev, name, source, filter, action, gate, limits, result, enabled, interval_secs } = initial;
    return { id, rev, name, source, filter, action, gate, limits, result, enabled, interval_secs };
  });
  const [authors, setAuthors] = useState(initial.filter.authors.join(", "));
  const [labels, setLabels] = useState(initial.filter.labels.join(", "));
  const [newSecret, setNewSecret] = useState(false);
  const { source, action, limits, result: output } = spec;
  const github = "repo" in source;
  const canPoll = github || source.type === "mail" || source.type === "files";
  const asksFirst = (type: WatcherSource["type"]) =>
    type === "mail" || type === "github_issues" || type === "github_review_comments" || type === "mcp";
  const update = (patch: Partial<WatcherSpec>) => setSpec((current) => ({ ...current, ...patch }));
  const tokens = (text: string) => text.split(",").map((part) => part.trim()).filter(Boolean);
  function setSource(type: WatcherSource["type"]) {
    setNewSecret(false);
    update({ source: newSource(type), gate: asksFirst(type) ? "ask" : spec.gate, result: { kind: "none", review: true } });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save({
      ...spec,
      interval_secs: canPoll ? spec.interval_secs : undefined,
      filter: { authors: github || source.type === "mail" ? tokens(authors) : [],
        labels: source.type === "github_issues" ? tokens(labels) : [], contains: spec.filter.contains },
    }, newSecret);
  }

  const limitLine = [
    `${limits.max_concurrent || "?"} at a time`,
    `${limits.max_minutes || "?"} min per run`,
    `${Number.isFinite(limits.max_subagents) ? limits.max_subagents : "?"} sub-agents`,
    limits.max_cost_cents ? `${limits.max_cost_cents}¢ cost limit` : "no cost limit",
  ].join(" · ");

  return (
    <FormDialog
      label={initial.id === undefined ? "New watcher" : "Edit watcher"}
      title={initial.id === undefined ? "New watcher" : "Edit watcher"}
      description="Start an agent when something happens: an issue, a mail, a new file, a webhook or a remote task."
      submit={initial.id === undefined ? "Create watcher" : "Save watcher"}
      onSubmit={submit}
      onCancel={cancel}
      disabled={disabled}
      error={error && visible(error)}
    >
      {missing.length > 0 && <RowStatus>{visible(missing.join(" · "))}</RowStatus>}
      <Field label="Name">
        <Input required maxLength={80} value={spec.name} placeholder="e.g. Triage new issues"
          onChange={(event) => update({ name: event.target.value })} />
      </Field>

      <FormSection title="Where it runs">
        <FieldRow>
          <Field label="Agent preset">
            <Select required value={action.preset} onChange={(event) => update({ action: { ...action, preset: event.target.value } })}>
              <option value="">Choose a preset</option>
              {Array.from(new Set([...presets, action.preset])).filter(Boolean).map((preset) =>
                <option key={preset}>{preset}</option>)}
            </Select>
          </Field>
          <Field label="Working folder">
            <Input required className="mono" value={action.cwd} placeholder="/srv/project"
              onChange={(event) => update({ action: { ...action, cwd: event.target.value } })} />
          </Field>
        </FieldRow>
        <ToggleField label="New worktree for each item"
          hint={output.kind === "pr" ? "A pull request always gets its own worktree." : "Each item works on its own branch."}
          checked={action.worktree} disabled={output.kind === "pr"}
          onChange={(worktree) => update({ action: { ...action, worktree } })} />
      </FormSection>

      <FormSection title="What it does">
        <Field label="Prompt template" hint={<>Fields <code>{"{{title}}, {{body}}, {{author}}, {{url}}, {{number}}"}</code></>}>
          <Textarea required rows={4} value={action.prompt} placeholder="What should the agent do with each item?"
            onChange={(event) => update({ action: { ...action, prompt: event.target.value } })} />
        </Field>
        <FieldRow>
          <Field label="Start">
            <Select value={spec.gate} onChange={(event) => update({ gate: event.target.value as WatcherSpec["gate"] })}>
              <option value="ask">Ask on Overview</option>
              <option value="auto" disabled={asksFirst(source.type)}>Start automatically</option>
            </Select>
          </Field>
          <Field label="Result">
            <Select value={output.kind} onChange={(event) => {
              const kind = event.target.value as WatcherSpec["result"]["kind"];
              update({ result: { ...output, kind }, action: { ...action, worktree: kind === "pr" || action.worktree } });
            }}>
              <option value="none">Keep in perch</option>
              <option value="notify">Notify</option>
              {(source.type === "github_issues" || source.type === "github_review_comments") && (
                <option value="comment">Post GitHub comment</option>
              )}
              {github && <option value="pr">Open pull request</option>}
            </Select>
          </Field>
        </FieldRow>
        {(output.kind === "comment" || output.kind === "pr") && (
          <ToggleField label="Ask before publishing" hint="The result waits on Overview until you publish it."
            checked={output.review} onChange={(review) => update({ result: { ...output, review } })} />
        )}
      </FormSection>

      <FormSection title="When it runs">
        <Field group label="Trigger">
          <Segmented label="Trigger" value={triggerOf(source.type)} options={triggers}
            onChange={(trigger) => {
              if (trigger !== triggerOf(source.type)) setSource(trigger === "github" ? "github_issues" : trigger);
            }} />
        </Field>
        {github && (
          <FieldRow>
            <Field label="Event">
              <Select value={source.type} onChange={(event) => setSource(event.target.value as WatcherSource["type"])}>
                <option value="github_issues">{sources.github_issues}</option>
                <option value="github_review_comments">{sources.github_review_comments}</option>
                <option value="github_ci">{sources.github_ci}</option>
              </Select>
            </Field>
            <RepoField value={source.repo} request={lookup}
              onChange={(repo) => update({ source: { ...source, repo } })} />
          </FieldRow>
        )}
        {"dir" in source && (
          <FieldRow>
            <Field label={source.type === "mail" ? "Maildir path" : "Folder to watch"}>
              <Input required className="mono" value={source.dir} placeholder="/srv/project"
                onChange={(event) => update({ source: { ...source, dir: event.target.value } })} />
            </Field>
            {source.type === "files" && (
              <Field label="File pattern">
                <Input className="mono" value={source.pattern ?? ""} placeholder="*.md"
                  onChange={(event) => update({ source: { ...source, pattern: event.target.value || undefined } })} />
              </Field>
            )}
          </FieldRow>
        )}
        {source.type === "schedule" && (
          <Field label="Cron expression" hint="Minute hour day month weekday">
            <Input required className="mono" value={source.cron}
              onChange={(event) => update({ source: { ...source, cron: event.target.value } })} />
          </Field>
        )}
        {source.type === "mcp" && (
          <p className="k-field-hint">
            Tasks from Claude web or ChatGPT signed in with <code>perch connector link</code>. The task text goes
            where the prompt has {"{{body}}"}; every task waits for your approval.
          </p>
        )}
        {source.type === "webhook" && initial.source.type === "webhook" && initial.id !== undefined && (
          <ToggleField label="Rotate webhook secret" hint="The new secret is shown once after saving."
            checked={newSecret} onChange={setNewSecret} />
        )}
        {(github || source.type === "mail") && (
          <FieldRow>
            <Field label={github ? "Allowed GitHub logins" : "Allowed mail addresses"} hint="Comma-separated">
              <Input required value={authors} onChange={(event) => setAuthors(event.target.value)} />
            </Field>
            {source.type === "github_issues" && (
              <Field label="Required labels" hint="Comma-separated">
                <Input value={labels} onChange={(event) => setLabels(event.target.value)} />
              </Field>
            )}
          </FieldRow>
        )}
        <FieldRow>
          <Field label="Text filter">
            <Input value={spec.filter.contains ?? ""} placeholder="Any text"
              onChange={(event) => update({ filter: { ...spec.filter, contains: event.target.value || undefined } })} />
          </Field>
          {canPoll && (
            <Field label="Poll interval">
              <NumberInput min={1} max={86400} unit="s" value={spec.interval_secs} placeholder="Source default"
                onValue={(interval_secs) => update({ interval_secs: interval_secs || undefined })} />
            </Field>
          )}
        </FieldRow>
      </FormSection>

      <Disclosure title="Limits" summary={limitLine}>
        <FieldRow>
          <Field label="Concurrent runs">
            <NumberInput required min={1} max={5} value={limits.max_concurrent || undefined}
              onValue={(n) => update({ limits: { ...limits, max_concurrent: n || 0 } })} />
          </Field>
          <Field label="Minutes per run">
            <NumberInput required min={1} max={1440} unit="min" value={limits.max_minutes || undefined}
              onValue={(n) => update({ limits: { ...limits, max_minutes: n || 0 } })} />
          </Field>
        </FieldRow>
        <FieldRow>
          <Field label="Sub-agents per run">
            <NumberInput required min={0} max={50} value={limits.max_subagents}
              onValue={(n) => update({ limits: { ...limits, max_subagents: n ?? Number.NaN } })} />
          </Field>
          <Field label="Cost limit (Claude)">
            <NumberInput min={1} unit="¢" value={limits.max_cost_cents} placeholder="No limit"
              onValue={(n) => update({ limits: { ...limits, max_cost_cents: n || undefined } })} />
          </Field>
        </FieldRow>
        <p className="k-field-hint">
          Claude gets the cost limit (in US cents) and a limit of 0 sub-agents at launch. Its cost is an estimate that a
          running turn can overshoot. A higher sub-agent limit stops the run once it is passed.
        </p>
      </Disclosure>

      <ToggleField label="Enabled" hint="Disabled watchers stay saved but do not run."
        checked={spec.enabled} onChange={(enabled) => update({ enabled })} />
    </FormDialog>
  );
}

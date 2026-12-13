// Settings, MCP servers and skills (#84, #344). Servers live in the daemon's
// config.toml and reach the Claude and Codex agents they are shared with at
// their next start, in the folders they are enabled for. The daemon tests
// each one (start or request it, list its tools) when the page opens, after
// a save and on demand. Env and header values are write-only: the daemon
// only sends their names back.

import { useCallback, useEffect, useRef, useState } from "react";

import { Icon, ProviderMark } from "./icons";
import {
  AGENTS,
  ago,
  emptyForm,
  fillForm,
  formChange,
  formOf,
  formProblem,
  type McpForm,
  type McpState,
  pasteNote,
  readPaste,
  type SecretRow,
  serverJson,
  serverState,
  sortServers,
  stale,
} from "./mcp-edit";
import type { McpAgent, McpChange, McpProbe, McpServerCard, McpSkill, ReplyResult, Request } from "./protocol";
import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  FieldRow,
  FormDialog,
  IconButton,
  Input,
  ListCard,
  ListHead,
  MenuButton,
  MenuItem,
  MenuSeparator,
  ProviderAvatar,
  RowStatus,
  SecretInput,
  Segmented,
  Skeleton,
  StatusTag,
  type StatusTone,
  Tag,
  Textarea,
  toast,
  Toggle,
} from "./ui";

type Ask = (req: Request) => Promise<ReplyResult>;

function failure(result: ReplyResult): string | null {
  if ("Err" in result) return result.Err;
  const value = result.Ok as { ok?: boolean; error?: string };
  return value?.ok === true ? null : (value?.error ?? "perch did not answer");
}

const AGENT_NAME: Record<McpAgent, string> = { claude: "Claude", codex: "Codex" };

const STATE: Record<McpState, { tone: StatusTone; word: string }> = {
  connected: { tone: "done", word: "Connected" },
  sign_in: { tone: "need", word: "Sign in" },
  failing: { tone: "bad", word: "Failing" },
  checking: { tone: "work", word: "Checking" },
  off: { tone: "pause", word: "Off" },
};

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function seconds(ms: number) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function State({ state, title }: { state: McpState; title?: string }) {
  const { tone, word } = STATE[state];
  return (
    <StatusTag tone={tone} title={title} icon={state === "checking" ? <Icon name="refresh" className="k-spin" /> : undefined}>
      {word}
    </StatusTag>
  );
}

/** How to sign in to a URL server that asks for OAuth: the agents do it. */
function SignInHint({ server }: { server: McpServerCard }) {
  const claude = server.agents.includes("claude");
  const codex = server.agents.includes("codex");
  return (
    <>
      <b>It signs in with OAuth.</b> Do it once from an agent:{" "}
      {claude && <><code>/mcp</code> in a Claude thread</>}
      {claude && codex && ", or "}
      {codex && <code>codex mcp login {server.name}</code>}.
    </>
  );
}

export function McpSettings({ request, live }: { request: Ask; live: boolean }) {
  const [servers, setServers] = useState<McpServerCard[] | null>(null);
  const [skills, setSkills] = useState<McpSkill[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState<ReadonlySet<string>>(new Set());
  const [sheet, setSheet] = useState<{ server?: McpServerCard } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const opened = useRef(false);

  const load = useCallback(async () => {
    const result = await request({ op: "mcp" });
    const failed = failure(result);
    if (failed) {
      setError(failed);
      return null;
    }
    const value = (result as { Ok: { servers: McpServerCard[]; skills: McpSkill[]; skill_folders?: string[] } }).Ok;
    setError(null);
    setServers(value.servers);
    setSkills(value.skills);
    setFolders(value.skill_folders ?? []);
    setNow(Date.now());
    return value.servers;
  }, [request]);

  /** Test `names` (every enabled server when null) and show the results. */
  const test = useCallback(async (names: string[] | null, list?: McpServerCard[]) => {
    const marked = names ?? (list ?? []).filter((s) => s.enabled).map((s) => s.name);
    if (!marked.length) return;
    setTesting((t) => new Set([...t, ...marked]));
    const results = await Promise.all(
      (names ?? [null]).map((name) => request(name ? { op: "mcp_test", name } : { op: "mcp_test" })),
    );
    setTesting((t) => new Set([...t].filter((n) => !marked.includes(n))));
    const failed = results.map(failure).find(Boolean);
    if (failed) setError(failed);
    await load();
  }, [request, load]);

  // When the page opens: what the daemon kept, then a test of whatever has
  // no recent result.
  useEffect(() => {
    if (!live) return;
    void load().then((list) => {
      if (!list || opened.current) return;
      opened.current = true;
      if (list.some((s) => stale(s, Date.now()))) void test(null, list);
    });
  }, [live, load, test]);
  // "Checked 2 min ago" keeps up while the page is open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const save = async (name: string, change: McpChange) => {
    const failed = failure(await request({ op: "mcp_set", name, ...change }));
    if (failed) return failed;
    await load();
    return null;
  };
  const remove = async (name: string) => {
    const failed = failure(await request({ op: "mcp_remove", name }));
    if (!failed) await load();
    return failed;
  };
  const toggleSkill = async (name: string, hidden: boolean) => {
    // Flip at once; a refusal reloads what the daemon has.
    setSkills((list) => list.map((s) => (s.name === name ? { ...s, hidden } : s)));
    const failed = failure(await request({ op: "skill_set", name, hidden }));
    setError(failed);
    await load();
  };

  return (
    <div className="mcp-page">
      <ListHead
        title="Servers"
        count={servers?.length || undefined}
        aside={
          servers?.length ? (
            <Button size="small" disabled={!live} onClick={() => setSheet({})}>
              <Icon name="plus" />
              Add server
            </Button>
          ) : undefined
        }
      />
      {!servers && (error ? <RowStatus tone="bad">{error}</RowStatus> : <Skeleton />)}
      {servers?.length === 0 && (
        <Card className="mcp-empty">
          <EmptyState
            title="No MCP servers yet"
            action={
              <Button variant="primary" disabled={!live} onClick={() => setSheet({})}>
                <Icon name="plus" />
                Add server
              </Button>
            }
          >
            An MCP server gives your agents extra tools, like searching your notes or reading a database.
          </EmptyState>
        </Card>
      )}
      {servers && servers.length > 0 && (
        <div className="mcp-servers">
          {sortServers(servers).map((s) => (
            <ServerCard
              key={s.name}
              server={s}
              testing={testing.has(s.name)}
              now={now}
              live={live}
              onEdit={() => setSheet({ server: s })}
              onTest={() => void test([s.name])}
              onToggle={async (on) => {
                const failed = await save(s.name, { enabled: on });
                setError(failed);
                if (!failed && on) void test([s.name]);
              }}
              onRemove={async () => setError(await remove(s.name))}
            />
          ))}
        </div>
      )}
      {servers && error && <RowStatus tone="bad">{error}</RowStatus>}

      <ListHead title="Skills" count={skills.length || undefined} aside={skills.length ? "Off: left out of the / menu" : undefined} />
      {servers && skills.length === 0 && (
        <Card className="mcp-empty">
          <EmptyState title="No skills found">
            A skill is a folder with a SKILL.md that teaches an agent one job.
            {folders.length > 0 && <> perch lists the ones in <Folders list={folders} />.</>}
          </EmptyState>
        </Card>
      )}
      {skills.length > 0 && (
        <ListCard className="mcp-skills" label="Skills">
          {skills.map((skill) => (
            <label key={skill.name} className="mcp-skill" data-hidden={skill.hidden ? "" : undefined}>
              <ProviderAvatar mark={<Icon name="file" />} size="small" />
              <span className="mcp-skill-t">
                <b>{skill.name}</b>
                {skill.description && <span>{skill.description}</span>}
              </span>
              <span className="mcp-skill-src">{skill.agents.map((a) => AGENT_NAME[a]).join(", ")}</span>
              <Toggle
                aria-label={`${skill.name} in the / menu`}
                checked={!skill.hidden}
                disabled={!live}
                onChange={(e) => void toggleSkill(skill.name, !e.target.checked)}
              />
            </label>
          ))}
          {folders.length > 0 && (
            <p className="mcp-skills-foot">
              Found in <Folders list={folders} />
            </p>
          )}
        </ListCard>
      )}

      {sheet && (
        <ServerSheet
          server={sheet.server}
          taken={(servers ?? []).map((s) => s.name)}
          request={request}
          onSave={async (name, change) => {
            const failed = await save(name, change);
            if (!failed) {
              setSheet(null);
              void test([name]);
            }
            return failed;
          }}
          onRemove={async (name) => {
            const failed = await remove(name);
            if (!failed) setSheet(null);
            return failed;
          }}
          onClose={() => setSheet(null)}
        />
      )}
    </div>
  );
}

function Folders({ list }: { list: string[] }) {
  return (
    <>
      {list.map((f, i) => (
        <span key={f}>
          {i > 0 && (i === list.length - 1 ? " and " : ", ")}
          <code>{f}</code>
        </span>
      ))}
    </>
  );
}

function ServerCard({ server, testing, now, live, onEdit, onTest, onToggle, onRemove }: {
  server: McpServerCard;
  testing: boolean;
  now: number;
  live: boolean;
  onEdit(): void;
  onTest(): void;
  onToggle(on: boolean): Promise<void>;
  onRemove(): Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const probe = server.probe;
  const state: McpState = testing && server.enabled && !probe ? "checking" : serverState(server);
  const shown = server.url ?? server.command.join(" ");
  const secrets = server.kind === "url" ? server.headers.length : server.env.length;
  const checked = probe ? `Checked ${ago(probe.checked_ms, now)}` : undefined;
  const tools = state === "connected" ? (probe?.tools ?? []) : [];
  const id = `mcp-${server.name}`;
  const again = (
    <Button size="small" loading={testing} disabled={!live} onClick={onTest}>
      Test again
    </Button>
  );
  return (
    <Card className="mcp-srv" aria-labelledby={id} data-state={state}>
      <div className="mcp-srv-head">
        <ProviderAvatar mark={<Icon name={server.kind === "url" ? "globe" : "term"} />} />
        <span className="mcp-srv-id">
          <b id={id}>{server.name}</b>
          <span className="mcp-srv-target">{shown}</span>
        </span>
        <State state={state} title={checked} />
        <Toggle
          aria-label={`${server.name} on`}
          checked={server.enabled}
          disabled={busy || !live}
          onChange={(e) => {
            const on = e.target.checked;
            setBusy(true);
            void onToggle(on).finally(() => setBusy(false));
          }}
        />
      </div>
      <div className="mcp-srv-meta">
        {server.enabled && server.agents.map((a) => (
          <Tag key={a} icon={<ProviderMark provider={a} />}>{AGENT_NAME[a]}</Tag>
        ))}
        <Tag icon={<Icon name="folder" />}>{server.projects.length ? plural(server.projects.length, "folder") : "All folders"}</Tag>
        {secrets > 0 && <Tag icon={<Icon name="lock" />}>{plural(secrets, server.kind === "url" ? "header" : "variable")}</Tag>}
        {!server.enabled && <span className="mcp-srv-note">Agents started while it is off do not get it.</span>}
        <span className="mcp-srv-end">
          {tools.length > 0 && (
            <Button size="small" variant="quiet" aria-expanded={open} aria-controls={`${id}-tools`} onClick={() => setOpen(!open)}>
              {plural(tools.length, "tool")}
              <Icon name={open ? "chevDown" : "chevRight"} />
            </Button>
          )}
          <MenuButton label={`More for ${server.name}`} content={<Icon name="more" />} variant="quiet">
            {(close) => (
              <>
                <MenuItem icon={<Icon name="pencil" />} onClick={() => { close(); onEdit(); }}>Edit</MenuItem>
                <MenuItem icon={<Icon name="refresh" />} disabled={!server.enabled || testing || !live} onClick={() => { close(); onTest(); }}>
                  Test again
                </MenuItem>
                <MenuItem
                  icon={<Icon name="copy" />}
                  onClick={() => {
                    close();
                    void navigator.clipboard.writeText(serverJson(server)).then(
                      () => toast.ok("Copied as JSON", { id: "copied", body: "Secret values are left out." }),
                      () => toast.error("Could not copy"),
                    );
                  }}
                >
                  Copy as JSON
                </MenuItem>
                <MenuSeparator />
                <MenuItem danger icon={<Icon name="x" />} disabled={!live} onClick={() => { close(); void onRemove(); }}>
                  Delete
                </MenuItem>
              </>
            )}
          </MenuButton>
        </span>
      </div>
      {state === "failing" && probe && (
        <RowStatus tone="bad" action={<span className="mcp-acts">{again}<Button size="small" variant="quiet" onClick={onEdit}>Edit</Button></span>}>
          {probe.reason}
        </RowStatus>
      )}
      {state === "sign_in" && (
        <RowStatus tone="need" action={again}>
          <SignInHint server={server} />
        </RowStatus>
      )}
      {state === "connected" && tools.length === 0 && (
        <p className="mcp-srv-foot">Connected, it lists no tools. {checked}.</p>
      )}
      {open && tools.length > 0 && probe && (
        <div className="mcp-tools" id={`${id}-tools`}>
          <ul>
            {tools.map((t) => (
              <li key={t.name}>
                <code>{t.name}</code>
                {t.description && <span>{t.description}</span>}
              </li>
            ))}
          </ul>
          <p className="mcp-srv-foot">
            {checked}, answered in {seconds(probe.took_ms)}.
          </p>
        </div>
      )}
    </Card>
  );
}

/** Env or header rows: a saved value is never shown again, only replaced. */
function SecretRows({ label, header, rows, onChange }: {
  label: string;
  header: boolean;
  rows: SecretRow[];
  onChange(rows: SecretRow[]): void;
}) {
  const set = (i: number, row: Partial<SecretRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...row } : r)));
  return (
    <Field group label={label} hint={rows.some((r) => r.saved) ? "Saved values are never shown again; type a new one to replace it." : "Values are write-only: perch never shows them again."}>
      <div className="mcp-secrets">
        {rows.map((row, i) => (
          <div key={i} className="mcp-secret">
            <Input
              className="mono"
              aria-label={header ? "Header name" : "Variable name"}
              placeholder={header ? "Authorization" : "NAME"}
              value={row.name}
              disabled={row.saved}
              spellCheck={false}
              onChange={(e) => set(i, { name: header ? e.target.value : e.target.value.toUpperCase() })}
            />
            <SecretInput
              aria-label={`Value of ${row.name || (header ? "the header" : "the variable")}`}
              placeholder={row.saved ? "Set, value hidden" : "value"}
              value={row.value}
              onChange={(e) => set(i, { value: e.target.value })}
            />
            <IconButton label={`Remove ${row.name || "this row"}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>
              <Icon name="x" />
            </IconButton>
          </div>
        ))}
        <span>
          <Button size="small" variant="quiet" onClick={() => onChange([...rows, { name: "", value: "", saved: false }])}>
            <Icon name="plus" />
            {header ? "Add header" : "Add variable"}
          </Button>
        </span>
      </div>
    </Field>
  );
}

/** What the last test in the sheet found. */
function TestResult({ probe }: { probe: McpProbe }) {
  if (probe.status === "connected") {
    return (
      <RowStatus tone="ok">
        <span className="mcp-result">
          <span>
            Started and answered in {seconds(probe.took_ms)}, {plural(probe.tools.length, "tool")}.
          </span>
          {probe.tools.length > 0 && (
            <span className="mcp-result-tools">
              {probe.tools.slice(0, 12).map((t) => <Tag key={t.name}>{t.name}</Tag>)}
              {probe.tools.length > 12 && <Tag>+{probe.tools.length - 12}</Tag>}
            </span>
          )}
        </span>
      </RowStatus>
    );
  }
  return <RowStatus tone={probe.status === "sign_in" ? "need" : "bad"}>{probe.status === "sign_in" ? "It asks to sign in with OAuth: save it, then sign in once from an agent." : probe.reason}</RowStatus>;
}

function ServerSheet({ server, taken, request, onSave, onRemove, onClose }: {
  server?: McpServerCard;
  taken: string[];
  request: Ask;
  onSave(name: string, change: McpChange): Promise<string | null>;
  onRemove(name: string): Promise<string | null>;
  onClose(): void;
}) {
  const [form, setForm] = useState<McpForm>(() => (server ? formOf(server) : emptyForm()));
  const [paste, setPaste] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [folder, setFolder] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [trying, setTrying] = useState(false);
  const [result, setResult] = useState<McpProbe | null>(null);
  const [deleting, setDeleting] = useState(false);
  const edit = (patch: Partial<McpForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setResult(null);
  };
  const read = (text: string) => {
    setPaste(text);
    const fill = readPaste(text);
    setNote(fill ? pasteNote(fill) : text.trim() ? "Not read as a command, URL or JSON config: fill in the fields below." : null);
    if (fill) {
      setForm((f) => fillForm(f, fill));
      setResult(null);
    }
  };
  const problem = formProblem(form, server) ?? (!server && taken.includes(form.name) ? `There is already a server called ${form.name}.` : null);
  const addFolder = () => {
    const path = folder.trim();
    if (!path) return;
    if (!form.folders.includes(path)) edit({ folders: [...form.folders, path] });
    setFolder("");
  };
  const tryIt = async () => {
    setTrying(true);
    setResult(null);
    const reply = await request({ op: "mcp_test", name: form.name, draft: formChange(form, server) });
    setTrying(false);
    const failed = failure(reply);
    if (failed) return setError(failed);
    setError(null);
    const results = (reply as { Ok: { results: Record<string, McpProbe> } }).Ok.results;
    setResult(results[form.name] ?? null);
  };
  const state = server ? serverState(server) : null;
  const url = form.kind === "url";
  return (
    <FormDialog
      label={server ? `Edit ${server.name}` : "Add an MCP server"}
      className="mcp-sheet"
      title={
        server ? (
          <span className="mcp-sheet-t">
            {server.name}
            {state && <State state={state} />}
          </span>
        ) : (
          "Add an MCP server"
        )
      }
      description="Changes reach each agent the next time that agent starts."
      submit={server ? "Save" : "Add server"}
      disabled={!!problem || busy}
      busy={busy}
      error={error}
      onCancel={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        if (problem) return setError(problem);
        setBusy(true);
        void onSave(form.name, formChange(form, server)).then((failed) => {
          setBusy(false);
          setError(failed);
        });
      }}
      aside={
        <>
          {server && (
            <Button
              variant={deleting ? "danger" : "quiet"}
              disabled={busy}
              onClick={() => {
                if (!deleting) return setDeleting(true);
                setBusy(true);
                void onRemove(server.name).then((failed) => {
                  setBusy(false);
                  setError(failed);
                });
              }}
              onBlur={() => setDeleting(false)}
            >
              {deleting ? "Delete for good" : "Delete"}
            </Button>
          )}
          <Button disabled={!!problem || busy} loading={trying} onClick={() => void tryIt()}>
            <Icon name="refresh" />
            {server ? "Test again" : "Test connection"}
          </Button>
        </>
      }
    >
      {server?.probe && state === "failing" && (
        <RowStatus tone="bad">
          {server.probe.reason} <span className="mcp-when">Tested {ago(server.probe.checked_ms, Date.now())}.</span>
        </RowStatus>
      )}
      {!server && (
        <Field label="Paste a command, a URL or a JSON config" hint={note ?? "Fills in the fields below."}>
          <Textarea
            className="mono"
            rows={2}
            value={paste}
            placeholder="uvx some-mcp-server --flag, https://..., or a config snippet"
            spellCheck={false}
            onChange={(e) => read(e.target.value)}
          />
        </Field>
      )}
      <FieldRow>
        <Field label="Name">
          <Input
            className="mono"
            value={form.name}
            disabled={!!server}
            placeholder="e.g. notes"
            spellCheck={false}
            onChange={(e) => edit({ name: e.target.value.toLowerCase() })}
          />
        </Field>
        <Field group label="Runs as">
          <Segmented
            label="Runs as"
            value={form.kind}
            options={[
              { value: "command", label: <><Icon name="term" />Command</> },
              { value: "url", label: <><Icon name="globe" />URL</> },
            ]}
            onChange={(kind) => edit({ kind })}
          />
        </Field>
      </FieldRow>
      {url ? (
        <Field label="URL" hint={server?.url?.endsWith("?…") ? "Its query is hidden: leave this empty to keep the saved URL." : "Streamable HTTP. Headers go only over https or to this machine."}>
          <Input className="mono" value={form.url} placeholder="https://..." spellCheck={false} onChange={(e) => edit({ url: e.target.value })} />
        </Field>
      ) : (
        <Field label="Command" hint="Each agent starts its own copy, in its folder.">
          <Input className="mono" value={form.command} placeholder="npx -y some-mcp-server" spellCheck={false} onChange={(e) => edit({ command: e.target.value })} />
        </Field>
      )}
      <SecretRows
        key={form.kind}
        label={url ? "Headers" : "Environment"}
        header={url}
        rows={url ? form.headers : form.env}
        onChange={(rows) => edit(url ? { headers: rows } : { env: rows })}
      />
      <Field group label="Folders" hint="A folder you have not trusted still loads only the servers listed here, nothing from the folder itself.">
        <Segmented
          label="Folders"
          value={form.everyFolder ? "all" : "some"}
          options={[
            { value: "all", label: "Every folder" },
            { value: "some", label: "Only these" },
          ]}
          onChange={(v) => edit({ everyFolder: v === "all" })}
        />
        {!form.everyFolder && (
          <div className="mcp-folders">
            {form.folders.map((f) => (
              <span key={f} className="mcp-folder">
                <code>{f}</code>
                <IconButton size="small" label={`Remove ${f}`} onClick={() => edit({ folders: form.folders.filter((x) => x !== f) })}>
                  <Icon name="x" />
                </IconButton>
              </span>
            ))}
            <span className="mcp-folder-add">
              <Input
                className="mono"
                aria-label="Folder to add"
                placeholder="/path/to/folder"
                value={folder}
                spellCheck={false}
                onChange={(e) => setFolder(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addFolder();
                  }
                }}
              />
              <Button size="small" disabled={!folder.trim()} onClick={addFolder}>
                <Icon name="plus" />
                Add folder
              </Button>
            </span>
          </div>
        )}
      </Field>
      <Field group label="Agents" hint="Each agent gets it at its next start. One left off never sees it.">
        <div className="mcp-agents">
          {AGENTS.map((a) => (
            <label key={a} className="mcp-agent">
              <ProviderMark provider={a} />
              <span>{AGENT_NAME[a]}</span>
              <Checkbox
                checked={form.agents.includes(a)}
                onChange={(e) => edit({ agents: e.target.checked ? AGENTS.filter((x) => x === a || form.agents.includes(x)) : form.agents.filter((x) => x !== a) })}
              />
            </label>
          ))}
        </div>
      </Field>
      {result && <TestResult probe={result} />}
    </FormDialog>
  );
}


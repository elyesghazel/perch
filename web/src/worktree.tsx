// Worktree workspaces (#40): the new-workspace form that creates a branch and
// worktree, and closing a workspace with keep / remove for its worktree.

import { type FormEvent, useEffect, useRef, useState } from "react";
import { Icon, ProviderMark } from "./icons";
import { modeLabel } from "./modes";
import type { CloseRefusal, Presets, ReplyResult, Request, WorkspaceMeta, WorktreeSpec } from "./protocol";
import { basename } from "./model";
import { generateText, useSmallModel } from "./small-model";
import { shortPath } from "./sidebar";
import { Button, Dialog, IconButton, Input, ErrorText } from "./ui";

/** A quick client-side check; the daemon runs `git check-ref-format`. */
function branchProblem(name: string): string | null {
  if (!name) return null;
  if (name.startsWith("-")) return "can't start with '-'";
  if (/[\s~^:?*[\\\x00-\x1f\x7f]|\.\.|@\{|\/\/|^\/|\/$|\.lock$|\.$/.test(name)) return "not a valid branch name";
  return null;
}

type Preset = Presets["presets"][number];

/** The line under a preset's name: what it starts. */
function presetNote(p: Preset): string {
  if (!p.agent) return p.command.join(" ") || "shell";
  const provider = p.agent === "codex" || p.agent === "acp" ? p.agent : "claude";
  const name = provider === "codex" ? "Codex" : provider === "acp" ? "ACP" : "Claude";
  return `${name}, ${modeLabel(provider, p.permission_mode)}`;
}

function Head({ title, note, onClose }: { title: string; note: string; onClose(): void }) {
  return (
    <header className="dlg-head">
      <h2>{title}</h2>
      <span className="faint">{note}</span>
      <IconButton aria-label="Close" onClick={onClose}>
        <Icon name="x" />
      </IconButton>
    </header>
  );
}

interface NewProps {
  /** The repository the focused pane is in. */
  repo: string;
  presets: Presets["presets"];
  defaultPreset: string;
  /** Whether the repository is trusted in perch; null while unknown. */
  trusted: boolean | null;
  request(req: Request): Promise<ReplyResult>;
  onCreate(preset: string, spec: WorktreeSpec): Promise<string | null>;
  onClose(): void;
}

export function NewWorktree({ repo, presets, defaultPreset, trusted, request, onCreate, onClose }: NewProps) {
  const model = useSmallModel(request);
  const [purpose, setPurpose] = useState("");
  const [suggesting, setSuggesting] = useState(false);
  const [branch, setBranch] = useState("");
  const [base, setBase] = useState("");
  const [preset, setPreset] = useState(defaultPreset);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const problem = branchProblem(branch.trim());

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    const name = branch.trim();
    if (!name || problem || busy || suggesting) return;
    setBusy(true);
    const err = await onCreate(preset, { branch: name, ...(base.trim() ? { base: base.trim() } : {}) });
    setBusy(false);
    if (err) setError(err);
    else onClose();
  }

  async function suggestBranch() {
    setSuggesting(true);
    setError(null);
    const result = await generateText(request, "branch", purpose);
    setSuggesting(false);
    if ("error" in result) setError(result.error);
    else setBranch(result.text);
  }

  return (
    <Dialog label="New worktree workspace" onClose={onClose} className="dlg">
      <form
        onSubmit={submit}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit(e);
        }}
      >
        <Head title="New worktree workspace" note={`in ${basename(repo)}`} onClose={onClose} />
        <div className="dlg-body">
          <fieldset className="dlg-field">
            <legend>Preset</legend>
            <div className="tiles">
              {presets.map((p) => (
                <label key={p.name} className="tile">
                  <Input bare type="radio" name="preset" checked={p.name === preset} onChange={() => setPreset(p.name)} />
                  <b>
                    {p.agent ? <ProviderMark provider={p.agent} /> : <Icon name="term" />}
                    <span>{p.name}</span>
                  </b>
                  <span title={presetNote(p)}>{presetNote(p)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="dlg-field">
            <span className="dlg-l">Repository</span>
            <p className="dlg-path mono" title={repo}>
              <Icon name="folder" />
              <span>{shortPath(repo)}</span>
            </p>
          </div>
          {model?.enabled && (
            <div className="dlg-field">
              <label className="dlg-l" htmlFor="branch-purpose">Task summary</label>
              <span className="dlg-in">
                <Input bare id="branch-purpose" value={purpose} maxLength={1024} disabled={suggesting}
                  onChange={(e) => setPurpose(e.target.value)} />
                <Button size="small" disabled={!purpose.trim() || busy || suggesting}
                  onClick={() => void suggestBranch()}>
                  {suggesting ? "Generating…" : "Suggest branch"}
                </Button>
              </span>
              <span className="dlg-hint">The task summary goes to {model.model}.</span>
            </div>
          )}
          <div className="dlg-two">
            <label className="dlg-field">
              <span className="dlg-l">Worktree branch</span>
              <span className="dlg-in">
                <Icon name="branch" />
                <Input bare
                  ref={first}
                  value={branch}
                  disabled={suggesting}
                  onChange={(e) => {
                    setBranch(e.target.value);
                    setError(null);
                  }}
                  placeholder="feat/login-form"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={problem ? "true" : undefined}
                />
              </span>
              <span className="dlg-hint">A new branch with its own checkout. Every pane starts there.</span>
            </label>
            <label className="dlg-field">
              <span className="dlg-l">From</span>
              <span className="dlg-in">
                <Icon name="branch" />
                <Input bare
                  value={base}
                  onChange={(e) => setBase(e.target.value)}
                  placeholder="HEAD"
                  autoComplete="off"
                  spellCheck={false}
                />
              </span>
              <span className="dlg-hint">A branch, tag or commit.</span>
            </label>
          </div>
          {trusted !== null && (
            <p className={`small wt-trust ${trusted ? "trusted" : "untrusted"}`}>
              <Icon name={trusted ? "check" : "lock"} />
              <span>
                {trusted
                  ? base.trim() && base.trim() !== "HEAD"
                    ? "Repository trusted. The worktree is trusted too only if From is a local branch."
                    : "Repository trusted. The worktree is trusted too: agents load its project settings."
                  : "Repository not trusted in perch. Its hooks and filters don't run, and the worktree isn't trusted either."}
              </span>
            </p>
          )}
          {(problem || error) && <ErrorText className="small wt-error">{problem ?? error}</ErrorText>}
        </div>
        <footer className="dlg-foot">
          <span className="faint dlg-key">Ctrl Enter to create</span>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!branch.trim() || !!problem || busy || suggesting}>
            Create
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}

interface CloseProps {
  ws: WorkspaceMeta;
  label: string;
  onCloseWorkspace(remove: boolean, force: boolean): Promise<CloseRefusal | null>;
  onClose(): void;
}

/** Close a workspace. One with a worktree offers keep (default) or remove;
 * remove is refused while work would be lost, and then offers force. */
export function CloseWorkspace({ ws, label, onCloseWorkspace, onClose }: CloseProps) {
  const [refusal, setRefusal] = useState<CloseRefusal | null>(null);
  const [busy, setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  const wt = ws.worktree;

  async function run(remove: boolean, force: boolean) {
    setBusy(true);
    const refused = await onCloseWorkspace(remove, force);
    setBusy(false);
    if (refused) setRefusal(refused);
    else onClose();
  }

  return (
    <Dialog label="Close workspace" onClose={onClose} className="dlg">
      <div className="dlg-box" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <Head title={`Close ${label}`} note="" onClose={onClose} />
        <div className="dlg-body">
          {wt ? (
            <>
              <p className="dlg-path mono" title={wt.path}>
                <Icon name="branch" />
                <b>{wt.branch}</b>
                <span className="faint">{shortPath(wt.path)}</span>
              </p>
              <p className="muted small">
                Closes every pane. Keep the worktree to come back to it, or remove it. The branch stays
                either way.
              </p>
            </>
          ) : (
            <p className="muted small">Closes every pane of this workspace.</p>
          )}
          {refusal && <ErrorText className="small wt-error">{refusal.error}</ErrorText>}
        </div>
        <footer className="dlg-foot">
          <Button ref={cancel} variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          {wt && refusal?.workLoss && (
            <Button variant="danger" disabled={busy} onClick={() => run(true, true)}>
              Remove anyway
            </Button>
          )}
          {wt && !refusal && (
            <Button disabled={busy} onClick={() => run(true, false)}>
              Remove worktree
            </Button>
          )}
          <Button variant="primary" disabled={busy} onClick={() => run(false, false)}>
            {wt ? "Keep worktree" : "Close"}
          </Button>
        </footer>
      </div>
    </Dialog>
  );
}

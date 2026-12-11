import { useEffect, useState } from "react";
import type { MemoryAction, MemoryMode, MemoryNotice, PaneId, ReplyResult, Request } from "./protocol";
import { visible } from "./visible";
import { Button, Checkbox, Disclosure, Input, RowStatus, Segmented, SettingRow } from "./ui";

interface Entry {
  id: string;
  rev: number;
  text: string;
  agent: string;
  source_event: number;
  /** null: imported shared memory, sent from every folder. */
  folder: string | null;
  /** The file an imported memory came from. */
  source?: string;
}

/** A memory file found on this machine that could be imported (#306). */
export interface Found {
  source: string;
  text: string;
  folder: string | null;
  saved: boolean;
}

export interface MemoryView {
  ok: true;
  mode: MemoryMode;
  available: boolean;
  skipped: number;
  entries: Entry[];
  found?: Found[];
  imported?: number;
  full?: number;
}

const modes: { key: MemoryMode; label: string }[] = [
  { key: "off", label: "Off" },
  { key: "ask", label: "Ask" },
  { key: "automatic", label: "Automatic" },
];

function parse(reply: ReplyResult): MemoryView | string {
  if ("Err" in reply) return visible(reply.Err);
  const payload = reply.Ok as MemoryView | { ok: false; error?: string } | null;
  if (!payload?.ok) return visible(payload?.error ?? "Agent memory is unavailable");
  return payload;
}

/** How many memories are saved, for the sidebar; null when this client may not
 * read them. Asked again when `changed` does. */
export function useMemoryCount(
  request: (req: Request) => Promise<ReplyResult>,
  ready: boolean,
  changed: string,
): number | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!ready) return setCount(null);
    let active = true;
    void request({ op: "memory", action: "list" }).then((reply) => {
      if (!active) return;
      const result = parse(reply);
      setCount(typeof result === "string" || !result.available ? null : result.entries.length);
    });
    return () => { active = false; };
  }, [ready, changed, request]);
  return count;
}

/** Shown as "~/…" when it is under the home folder the path names. */
function short(path: string): string {
  return path.replace(/^\/home\/[^/]+\//, "~/").replace(/^\/Users\/[^/]+\//, "~/");
}

/** One line on what an import would bring, for setup and Settings. */
export function foundSummary(found: Found[]): string {
  const fresh = found.filter((f) => !f.saved);
  const shared = fresh.filter((f) => f.folder === null).length;
  const folders = new Set(fresh.flatMap((f) => (f.folder === null ? [] : [f.folder]))).size;
  const parts = [
    shared && `${shared} for every folder`,
    folders && `${fresh.length - shared} for ${folders} folder${folders === 1 ? "" : "s"}`,
  ].filter(Boolean);
  return `${fresh.length} memor${fresh.length === 1 ? "y" : "ies"} in Claude Code's memory files: ${parts.join(", ")}.`;
}

/** Offers what Claude Code already remembers on this machine. Nothing is
 * imported until the person clicks Import. */
export function MemoryImport({ request, live, mode, onImported, quiet }: {
  request(req: Request): Promise<ReplyResult>;
  live: boolean;
  /** The current memory mode; imported memories are only sent when it is not off. */
  mode?: MemoryMode;
  onImported?(view: MemoryView): void;
  /** Say nothing when there is nothing to import (setup). */
  quiet?: boolean;
}) {
  const [found, setFound] = useState<Found[]>();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  useEffect(() => {
    if (!live) return;
    let active = true;
    void request({ op: "memory", action: "scan" }).then((reply) => {
      if (!active) return;
      const result = parse(reply);
      if (typeof result === "string") return setError(result);
      const list = result.found ?? [];
      setFound(list);
      setPicked(new Set(list.filter((f) => !f.saved).map((f) => f.source)));
    });
    return () => { active = false; };
  }, [live, request]);

  async function run() {
    setBusy(true);
    setError("");
    const imported = parse(await request({ op: "memory", action: "import", sources: [...picked] }));
    if (typeof imported === "string") setError(imported);
    else {
      onImported?.(imported);
      const n = imported.imported ?? 0;
      setDone(`Imported ${n} memor${n === 1 ? "y" : "ies"}.${imported.full ? ` ${imported.full} did not fit; delete some to make room.` : ""}`);
      const rescan = parse(await request({ op: "memory", action: "scan" }));
      if (typeof rescan !== "string") setFound(rescan.found ?? []);
      setPicked(new Set());
    }
    setBusy(false);
  }

  if (error) return <RowStatus tone="bad">{error}</RowStatus>;
  if (!found) return null;
  const fresh = found.filter((f) => !f.saved);
  if (!fresh.length) {
    if (done) return <RowStatus tone="ok">{done}</RowStatus>;
    return quiet ? null : <p className="muted small">No other memory found on this machine.</p>;
  }
  const toggle = (source: string, on: boolean) => setPicked((old) => {
    const next = new Set(old);
    if (on) next.add(source);
    else next.delete(source);
    return next;
  });
  return (
    <div className="memory-import">
      <SettingRow label="Import existing memory" help={foundSummary(found)}>
        <Button variant="primary" disabled={!live || busy || !picked.size} onClick={() => void run()}>
          Import {picked.size === fresh.length ? "all" : picked.size}
        </Button>
      </SettingRow>
      {done && <RowStatus tone="ok">{done}</RowStatus>}
      {mode === "off" && <RowStatus tone="info">Memory is off. Imported memories go to the provider once you pick Ask or Automatic.</RowStatus>}
      <Disclosure title="Pick what to import" summary={`${picked.size} of ${fresh.length}`}>
        {fresh.map((f) => (
          <label className="memory-found" key={f.source}>
            <Checkbox checked={picked.has(f.source)} disabled={busy} onChange={(e) => toggle(f.source, e.target.checked)} />
            <span>
              {visible(f.text)}
              <span className="muted small">{f.folder === null ? "Every folder" : <code>{visible(short(f.folder))}</code>} · {visible(short(f.source))}</span>
            </span>
          </label>
        ))}
      </Disclosure>
    </div>
  );
}

export function MemoryCard({ notice, pane, live, send }: {
  notice: MemoryNotice;
  pane: PaneId;
  live: boolean;
  send(action: MemoryAction): Promise<ReplyResult>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function act(action: "save" | "dismiss" | "undo") {
    setBusy(true);
    setError("");
    const result = parse(await send({ action, pane, id: notice.id }));
    if (typeof result === "string") setError(result);
    setBusy(false);
  }
  return (
    <div className="memory-card done-card" role="status">
      <strong>{notice.state === "offer" ? "Save to memory?" : "Saved to memory"}</strong>
      {notice.state === "offer" && <div>{visible(notice.text)}</div>}
      <div className="done-actions">
        {notice.state === "offer" ? (
          <>
            <Button variant="primary" disabled={!live || busy} onClick={() => void act("save")}>Save</Button>
            <Button variant="quiet" disabled={!live || busy} onClick={() => void act("dismiss")}>Dismiss</Button>
          </>
        ) : (
          <Button variant="quiet" disabled={!live || busy} onClick={() => void act("undo")}>Undo</Button>
        )}
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

export function MemorySettings({ request, live, sourceTitle, openSource }: {
  request(req: Request): Promise<ReplyResult>;
  live: boolean;
  sourceTitle(agent: string): string | undefined;
  openSource(agent: string, event: number): void;
}) {
  const [view, setView] = useState<MemoryView>();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Entry | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!live) return;
    let active = true;
    setBusy(true);
    void request({ op: "memory", action: "list" }).then((reply) => {
      if (!active) return;
      const result = parse(reply);
      if (typeof result === "string") setError(result);
      else {
        setError("");
        setView(result);
      }
      setBusy(false);
    });
    return () => { active = false; };
  }, [live, request]);

  async function act(action: MemoryAction) {
    setBusy(true);
    setError("");
    const result = parse(await request({ op: "memory", ...action }));
    if (typeof result === "string") setError(result);
    else {
      setView(result);
      setEditing(null);
      setDeleting(null);
    }
    setBusy(false);
  }

  const able = live && !busy;
  const term = query.trim().toLocaleLowerCase();
  const matches = view?.entries.filter((entry) => [entry.text, entry.folder ?? "every folder", entry.source ?? "", entry.agent, sourceTitle(entry.agent) ?? ""]
    .some((value) => value?.toLocaleLowerCase().includes(term)));

  return (
    <div className="memory-settings">
      <SettingRow label="Save memories" help="what perch keeps from your messages">
        <Segmented
          label="Memory mode"
          value={view?.mode ?? ("" as never)}
          options={modes.map(({ key, label }) => ({ value: key, label }))}
          disabled={!able || !view?.available}
          onChange={(mode) => view && mode !== view.mode && void act({ action: "set_mode", mode, expect: view.mode })}
        />
      </SettingRow>
      <p className="muted small">
        Try a short message like “Remember: Use metric units” or “I prefer short commit subjects”.
        Ask offers to save it. Automatic saves it after the turn and offers Undo.
        Saved memories are sent to the provider in future prompts from the same folder.
      </p>
      {!live && <RowStatus tone="info">Connect to manage memory.</RowStatus>}
      {view?.available === false && <RowStatus tone="bad">Memory storage is unavailable on this daemon.</RowStatus>}
      {error && <RowStatus tone="bad">{error}</RowStatus>}
      {!!view?.skipped && <RowStatus>{view.skipped} memory file(s) could not be read. The daemon log names them.</RowStatus>}
      {view?.available && <MemoryImport request={request} live={live} mode={view.mode} onImported={setView} />}
      {(view?.available || error) && (
        <div className="memory-search">
          <Input type="search" aria-label="Search memory" placeholder="Search memory" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Button disabled={!able} onClick={() => void act({ action: "list" })}>Refresh</Button>
        </div>
      )}
      {matches?.length === 0 && <p className="muted small">{term ? "No matching memories." : "No memories saved."}</p>}
      {matches?.map((entry) => {
        const title = sourceTitle(entry.agent);
        return (
          <article className="memory-entry" key={entry.id} data-row="">
            {editing?.id === entry.id ? (
              <form onSubmit={(e) => {
                e.preventDefault();
                if (able && editing.text.trim()) void act({ action: "edit", id: editing.id, rev: editing.rev, text: editing.text });
              }}>
                <Input aria-label="Memory text" value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
                <div className="done-actions">
                  <Button type="submit" variant="primary" disabled={!able || !editing.text.trim()}>Save edit</Button>
                  <Button variant="quiet" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button>
                </div>
              </form>
            ) : <p>{visible(entry.text)}</p>}
            <span className="muted small">
              {entry.folder === null ? "Every folder" : <>Folder <code>{visible(entry.folder)}</code></>}
            </span>
            <div className="small">
              {entry.source ? (
                <span className="muted">Imported from <code>{visible(short(entry.source))}</code></span>
              ) : title ? (
                <Button variant="quiet" onClick={() => openSource(entry.agent, entry.source_event)}>Source thread · {visible(title)}</Button>
              ) : <span className="muted">Source thread <code>{visible(entry.agent)}</code> · closed</span>}
            </div>
            {deleting === entry.id ? (
              <div className="done-actions">
                <Button disabled={!able} onClick={() => void act({ action: "delete", id: entry.id, rev: entry.rev })}>Delete memory</Button>
                <Button variant="quiet" disabled={busy} onClick={() => setDeleting(null)}>Cancel</Button>
              </div>
            ) : editing?.id !== entry.id && (
              <div className="done-actions">
                <Button variant="quiet" disabled={!able} onClick={() => { setEditing(entry); setDeleting(null); }}>Edit</Button>
                <Button variant="quiet" disabled={!able} onClick={() => { setDeleting(entry.id); setEditing(null); }}>Delete</Button>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}

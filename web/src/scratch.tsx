import { useCallback, useEffect, useRef, useState } from "react";
import { FilePreview, type PreviewSelection } from "./file-preview";
import { download, previewFormat } from "./files";
import { Icon } from "./icons";
import type { PaneId, PaneMeta, ReplyResult, Request } from "./protocol";
import {
  deleteError, formatSize, modifiedText, parseListing, scratchSources, splitPath, usageText, usageTone,
  type ScratchFile, type ScratchListing,
} from "./scratch-view";
import { Button, Dialog, EmptyState, IconButton, ListRow, Pressable, ProgressBar, Note, ErrorText, Loading } from "./ui";
import { visible } from "./visible";

/** How often an open tab asks again, so files an agent writes show up. */
const REFRESH = 5_000;

type Loaded = { listing: ScratchListing } | { error: string };

function Files({
  pane, listing, now, onOpen, onSave, onDelete,
}: {
  pane: PaneId;
  listing: ScratchListing;
  now: number;
  onOpen(pane: PaneId, file: ScratchFile): void;
  onSave(pane: PaneId, file: ScratchFile): void;
  onDelete(pane: PaneId, file: ScratchFile): void;
}) {
  if (listing.files.length === 0) {
    return <EmptyState compact title="No files yet">Anything the agent puts in $PERCH_SCRATCH shows up here.</EmptyState>;
  }
  return (
    <div className="sc-files" role="list" aria-label="Scratch files">
      {listing.files.map((f) => {
        const { dir, name } = splitPath(f.path);
        const title = (
          <span className="sc-name" title={visible(f.path)}>
            {dir && <span className="faint">{visible(dir)}</span>}
            {visible(name)}
          </span>
        );
        const previewable = !!previewFormat(f.path);
        return (
          // The whole row opens the preview; the buttons at its end stop the click.
          <div role="listitem" key={f.path} className={previewable ? "sc-row is-previewable" : "sc-row"}
            onClick={previewable ? () => onOpen(pane, f) : undefined}>
            <ListRow
              lead={<Icon name="file" />}
              title={previewable
                ? <Pressable className="sc-open" aria-label={`Preview ${visible(f.path)}`}
                    onClick={(e) => { e.stopPropagation(); onOpen(pane, f); }}>{title}</Pressable>
                : title}
              note={`${formatSize(f.bytes)} · ${modifiedText(f.modified_ms, now)}`}
              end={
                <>
                  <IconButton aria-label={`Download ${visible(f.path)}`} onClick={(e) => { e.stopPropagation(); onSave(pane, f); }}>
                    <Icon name="download" />
                  </IconButton>
                  <IconButton aria-label={`Delete ${visible(f.path)}`} onClick={(e) => { e.stopPropagation(); onDelete(pane, f); }}>
                    <Icon name="x" />
                  </IconButton>
                </>
              }
            />
          </div>
        );
      })}
      {listing.more && <EmptyState compact title="More files than are listed here." />}
    </div>
  );
}

/** The scratch files of an agent thread and of the delegates it started
 * (#113): list, preview, download, delete, and how full the area is. */
export function ScratchPanel({
  pane, panes, live, request, titleOf, onClose,
}: {
  pane: PaneId;
  panes: Map<PaneId, PaneMeta>;
  live: boolean;
  request(req: Request): Promise<ReplyResult>;
  titleOf(meta: PaneMeta): string;
  onClose(): void;
}) {
  const sources = scratchSources(pane, panes.values());
  const key = sources.map((s) => s.pane).join(",");
  const [loaded, setLoaded] = useState<Map<PaneId, Loaded>>(new Map());
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ pane: PaneId; file: PreviewSelection } | null>(null);
  const [confirm, setConfirm] = useState<{ pane: PaneId; file: ScratchFile } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const seq = useRef(0);

  const load = useCallback(async () => {
    const id = ++seq.current;
    setLoading(true);
    const ids = key.split(",").map(Number);
    const results = await Promise.all(
      ids.map(async (p) => {
        const result = parseListing(await request({ op: "scratch_list", pane: p }));
        return [p, "error" in result ? { error: result.error } : { listing: result }] as const;
      }),
    );
    if (id !== seq.current) return;
    setLoaded(new Map(results));
    setNow(Date.now());
    setLoading(false);
  }, [request, key]);

  useEffect(() => {
    setPreview(null);
    setNote(null);
    if (!live) return;
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, REFRESH);
    return () => clearInterval(timer);
  }, [live, load]);

  async function save(p: PaneId, file: ScratchFile) {
    setNote((await download(p, file.path, "scratch")) ?? null);
  }

  async function remove() {
    if (!confirm) return;
    setDeleting(true);
    const result = deleteError(await request({ op: "scratch_delete", pane: confirm.pane, path: confirm.file.path }));
    setDeleting(false);
    setConfirm(null);
    setNote(result);
    if (preview && preview.pane === confirm.pane && preview.file.path === confirm.file.path) setPreview(null);
    await load();
  }

  // One shared area, so the bar is the same in every listing: take the own one.
  const own = loaded.get(pane);
  const usage = own && "listing" in own ? own.listing : null;

  if (preview) {
    return (
      <aside className="sp-panel scratch-panel" aria-label="Scratch">
        <FilePreview pane={preview.pane} folder={null} file={preview.file} onSelect={() => undefined} onClose={() => setPreview(null)} />
      </aside>
    );
  }

  return (
    <aside className="sp-panel scratch-panel" aria-label="Scratch">
      <div className="sp-h">
        <Icon name="folder" />
        <span>Scratch</span>
        <span className="spacer" />
        <IconButton aria-label="Refresh" disabled={!live || loading} onClick={() => void load()}>
          <Icon name="refresh" />
        </IconButton>
        <IconButton aria-label="Close scratch" onClick={onClose}>
          <Icon name="x" />
        </IconButton>
      </div>
      <div className="sp-b">
        {usage && (
          <div className="sc-usage">
            <ProgressBar
              value={usage.used_bytes}
              max={usage.max_bytes}
              tone={usageTone(usage)}
              label="Scratch space used"
              valueText={usageText(usage)}
            />
            <span className={usage.full ? "sc-full" : "faint"}>{usageText(usage)}</span>
            {usage.full && (
              <ErrorText box role="status">
                Scratch space is full. Delete files here, or raise [scratch] max_mb; perch refuses new scratch writes it handles itself until then.
              </ErrorText>
            )}
            {usage.keep_days > 0 && <span className="faint">Files go after {usage.keep_days} days without a change.</span>}
          </div>
        )}
        {note && <Note role="status" onClick={() => setNote(null)}>{visible(note)}</Note>}
        {sources.map((s) => {
          const state = loaded.get(s.pane);
          const meta = panes.get(s.pane);
          return (
            <section key={s.pane} className="sc-group" aria-label={s.own ? "This thread" : `Delegate ${meta ? visible(titleOf(meta)) : s.pane}`}>
              {!s.own && <h3 className="sc-h">{meta ? visible(titleOf(meta)) : `Pane ${s.pane}`}</h3>}
              {!state ? (
                live ? <Loading /> : <EmptyState compact title="Not connected." />
              ) : "error" in state ? (
                <EmptyState title="No scratch folder">{visible(state.error)}</EmptyState>
              ) : (
                <Files
                  pane={s.pane}
                  listing={state.listing}
                  now={now}
                  onOpen={(p, f) => {
                    const format = previewFormat(f.path);
                    if (format) setPreview({ pane: p, file: { path: f.path, format, area: "scratch" } });
                  }}
                  onSave={(p, f) => void save(p, f)}
                  onDelete={(p, f) => setConfirm({ pane: p, file: f })}
                />
              )}
            </section>
          );
        })}
      </div>
      {confirm && (
        <Dialog label="Delete scratch file" title="Delete this file?" size="small" onClose={() => !deleting && setConfirm(null)}>
          <p className="sc-confirm">
            <span className="mono">{visible(confirm.file.path)}</span> ({formatSize(confirm.file.bytes)}) is removed from the thread's scratch folder for good.
          </p>
          <div className="dialog-actions">
            <Button variant="quiet" disabled={deleting} onClick={() => setConfirm(null)}>Cancel</Button>
            <Button variant="danger" loading={deleting} onClick={() => void remove()}>Delete</Button>
          </div>
        </Dialog>
      )}
    </aside>
  );
}

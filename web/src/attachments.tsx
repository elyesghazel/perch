import { contextTarget, copyContextText } from "./context-menu";
// Files going into an agent: what the composer has attached, and the download
// links under the tool cards for files coming out.

import { type MouseEvent, useEffect, useRef, useState } from "react";
import { visible } from "./visible";
import {
  RASTER, baseName, download, fetchPreview, fileUrl, inFolder, previewFormat, rasterImage, type PreviewFormat, stageFile, unstageFile, uploadFile,
} from "./files";
import type { PreviewSelection } from "./file-preview";
import { Icon } from "./icons";
import type { PaneId } from "./protocol";
import { Button, ButtonLink, IconButton, ImageThumbnail } from "./ui";

export interface Attachment {
  key: number;
  name: string;
  size: number;
  /** Where the daemon stored it, once the upload is through. */
  path?: string;
  error?: string;
}

let nextKey = 1;

export function useAttachments(pane: PaneId) {
  const [list, setList] = useState<Attachment[]>([]);
  const running = useRef(new Map<number, AbortController>());

  // Leaving the pane stops what is still on the way.
  useEffect(() => {
    const uploads = running.current;
    return () => uploads.forEach((u) => u.abort());
  }, []);

  function update(key: number, change: Partial<Attachment>) {
    setList((all) => all.map((a) => (a.key === key ? { ...a, ...change } : a)));
  }

  function add(files: Iterable<File>) {
    for (const file of files) {
      const key = nextKey++;
      const upload = new AbortController();
      running.current.set(key, upload);
      setList((all) => [...all, { key, name: file.name || "upload", size: file.size }]);
      void uploadFile(pane, file, upload.signal).then((result) => {
        running.current.delete(key);
        if ("Ok" in result) update(key, { path: result.Ok.path, name: result.Ok.name });
        else update(key, { error: result.Err });
      });
    }
  }

  function remove(keys: number[]) {
    for (const key of keys) {
      running.current.get(key)?.abort();
      running.current.delete(key);
    }
    setList((all) => all.filter((a) => !keys.includes(a.key)));
  }

  return { list, add, remove };
}

/** A file for a task that has no agent yet (#181): put up to the daemon,
 * which keeps it under `id` until the task starts. */
export interface StagedFile {
  key: number;
  name: string;
  size: number;
  id?: string;
  error?: string;
  /** A local preview of a raster image (never SVG), as an object URL. */
  thumb?: string;
  /** The daemon read an image type from its bytes. */
  image?: boolean;
}

/** As the daemon's limits for a new task (`files/staging.rs`). */
export const NEW_TASK_MAX_FILES = 10;
export const NEW_TASK_MAX_BYTES = 20 * 1024 * 1024;

export function useStagedFiles() {
  const [list, setList] = useState<StagedFile[]>([]);
  const running = useRef(new Map<number, AbortController>());
  const current = useRef(list);
  current.current = list;

  // Leaving the box stops uploads, and what was put up but not sent goes.
  useEffect(() => {
    const uploads = running.current;
    return () => {
      uploads.forEach((u) => u.abort());
      for (const f of current.current) {
        if (f.thumb) URL.revokeObjectURL(f.thumb);
        if (f.id) unstageFile(f.id);
      }
    };
  }, []);

  function update(key: number, change: Partial<StagedFile>) {
    setList((all) => all.map((a) => (a.key === key ? { ...a, ...change } : a)));
  }

  function add(files: Iterable<File>) {
    let count = current.current.filter((f) => !f.error).length;
    for (const file of files) {
      const key = nextKey++;
      const name = file.name || "upload";
      const tooMany = count >= NEW_TASK_MAX_FILES;
      const tooBig = file.size > NEW_TASK_MAX_BYTES;
      if (tooMany || tooBig) {
        const error = tooMany ? `a new task takes ${NEW_TASK_MAX_FILES} files at most` : "over the 20 MB limit for a new task";
        setList((all) => [...all, { key, name, size: file.size, error }]);
        continue;
      }
      count++;
      const thumb = RASTER.includes(file.type) ? URL.createObjectURL(file) : undefined;
      const upload = new AbortController();
      running.current.set(key, upload);
      setList((all) => [...all, { key, name, size: file.size, thumb }]);
      void stageFile(file, upload.signal).then((result) => {
        running.current.delete(key);
        if (upload.signal.aborted) return;
        if ("Ok" in result) update(key, { id: result.Ok.id, name: result.Ok.name, image: result.Ok.image !== null });
        else update(key, { error: result.Err });
      });
    }
  }

  function remove(keys: number[]) {
    for (const key of keys) {
      running.current.get(key)?.abort();
      running.current.delete(key);
      const f = current.current.find((a) => a.key === key);
      if (f?.thumb) URL.revokeObjectURL(f.thumb);
      if (f?.id) unstageFile(f.id);
    }
    setList((all) => all.filter((a) => !keys.includes(a.key)));
  }

  /** The task started with them: the daemon used the ids up. */
  function clear() {
    for (const f of current.current) if (f.thumb) URL.revokeObjectURL(f.thumb);
    setList([]);
  }

  return { list, add, remove, clear };
}

export function StagedList({ list, onRemove }: { list: StagedFile[]; onRemove(key: number): void }) {
  if (!list.length) return null;
  return (
    <ul className="attachments" aria-label="Attached files">
      {list.map((a) => (
        <li key={a.key} className={`${a.error ? "failed" : a.id ? "ready" : "sending"}${a.thumb ? " has-thumb" : ""}`}
          title={visible(a.name)}>
          {a.thumb && !a.error ? <img className="attachment-thumb" src={a.thumb} alt="" /> : <Icon name="file" />}
          <span className="attachment-name">{visible(a.name)}</span>
          <span className="attachment-state" role="status">
            {a.error ? visible(a.error) : a.id ? sizeText(a.size) : "uploading"}
          </span>
          <IconButton aria-label={`Remove ${visible(a.name)}`} onClick={() => onRemove(a.key)}>
            <Icon name="x" />
          </IconButton>
        </li>
      ))}
    </ul>
  );
}

/** The files a sent message carried, under its text: raster images as
 * thumbnails that open full size, other files by name. Images load through
 * the download endpoint, under its rules, as blobs of a known image type. */
export { splitAttached } from "./files";

export function SentFiles({ pane, folder, paths, notInline, note, onPreview }: {
  pane: PaneId;
  folder: string | null | undefined;
  paths: string[];
  /** Images that reached the model as a path only. */
  notInline: Set<string>;
  note?: string;
  onPreview(file: PreviewSelection, trigger: HTMLButtonElement): void;
}) {
  return (
    <div className="sent-files">
      {paths.map((path) => {
        const relative = inFolder(path, folder);
        const format = relative ? rasterImage(relative) : undefined;
        if (!relative || !format) {
          return (
            <span key={path} className="sent-file" title={visible(path)}>
              <Icon name="file" />
              {visible(baseName(path))}
            </span>
          );
        }
        return (
          <figure key={path} className="sent-image">
            <FileThumbnail pane={pane} path={relative} format={format} onPreview={onPreview} />
            {notInline.has(path) && <figcaption className="faint">sent as a file path</figcaption>}
          </figure>
        );
      })}
      {note && <p className="sent-note faint" role="status">{visible(note)}</p>}
    </div>
  );
}

export function FileThumbnail({ pane, path, format, small, onPreview }: {
  pane: PaneId;
  path: string;
  format: PreviewFormat;
  small?: boolean;
  onPreview(file: PreviewSelection, trigger: HTMLButtonElement): void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const mime = format.mime;
  useEffect(() => {
    const abort = new AbortController();
    let made: string | undefined;
    function load() {
      fetchPreview(pane, path, { kind: "image", mime }, abort.signal).then(
        ({ blob }) => {
          if (abort.signal.aborted) return;
          made = URL.createObjectURL(blob);
          setUrl(made);
        },
        () => {
          if (!abort.signal.aborted) setFailed(true);
        },
      );
    }
    // Closed activity rows stay in the DOM for event search. Fetch their
    // images only when a reader actually scrolls them into view.
    const element = button.current;
    const observer = element && typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer?.disconnect();
      load();
    }) : null;
    if (observer && element) observer.observe(element);
    else load();
    return () => {
      observer?.disconnect();
      abort.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [pane, path, mime]);
  const name = visible(baseName(path));
  return (
    <ImageThumbnail
      ref={button} small={small} name={name} src={url}
      fallback={failed ? <span className="image-thumb-fallback"><Icon name="file" />{name}</span> : undefined}
      onClick={(event) => onPreview({ path, format }, event.currentTarget)}
    />
  );
}

/** The prompt that goes to the agent: the text, then the attached paths. */
export function withAttachments(text: string, files: Attachment[]): string {
  const paths = files.flatMap((a) => (a.path ? [`- ${a.path}`] : []));
  if (!paths.length) return text;
  const note = ["Attached files:", ...paths].join("\n");
  return text.trim() ? `${text.trimEnd()}\n\n${note}` : note;
}

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function AttachmentList({ list, onRemove }: { list: Attachment[]; onRemove(key: number): void }) {
  if (!list.length) return null;
  return (
    <ul className="attachments" aria-label="Attached files">
      {list.map((a) => (
        <li key={a.key} className={a.error ? "failed" : a.path ? "ready" : "sending"} title={visible(a.path ?? a.name)}>
          <Icon name="file" />
          <span className="attachment-name">{visible(a.name)}</span>
          <span className="attachment-state" role="status">
            {a.error ? visible(a.error) : a.path ? sizeText(a.size) : "uploading"}
          </span>
          <IconButton aria-label={`Remove ${visible(a.name)}`} onClick={() => onRemove(a.key)}>
            <Icon name="x" />
          </IconButton>
        </li>
      ))}
    </ul>
  );
}

/** Actions for files in the agent's folder (`paths` relative to it). */
export function FileLinks({ pane, paths, cards, onPreview }: {
  pane: PaneId;
  paths: string[];
  cards?: boolean;
  onPreview(file: PreviewSelection, trigger: HTMLButtonElement): void;
}) {
  const [error, setError] = useState<string | null>(null);

  async function save(path: string) {
    setError(null);
    setError(await download(pane, path));
  }

  async function get(event: MouseEvent, path: string) {
    // Modified clicks keep what the browser does with a link.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    await save(path);
  }

  return (
    <div className={cards || paths.some(previewFormat) ? "tool-files outputs" : "tool-files"}>
      {paths.map((path) => {
        const format = previewFormat(path);
        if (!cards && !format) {
          return (
            <a key={path} className="file-link" href={fileUrl(pane, path)} download={baseName(path)}
              title={`Download ${visible(path)}`} onClick={(e) => void get(e, path)}>
              <Icon name="download" />
              <span>{visible(path)}</span>
            </a>
          );
        }
        return (
          <div key={path} className="file-card" ref={contextTarget((card) => [
            { label: "Open", icon: "file", run: () => {
              if (format) card.querySelector<HTMLButtonElement>(".preview-trigger")?.click();
              else return save(path);
            } },
            { label: "Open in browser", icon: "external", run: () => {
              window.open(fileUrl(pane, path), "_blank", "noopener,noreferrer");
            } },
            { label: "Copy link", icon: "link", run: () => copyContextText(new URL(fileUrl(pane, path), location.href).href) },
            { label: "Download", icon: "download", run: () => save(path) },
          ])}>
            <Icon name="file" />
            <div className="file-card-text">
              <span className="file-card-name">{visible(baseName(path))}</span>
              <span className="file-card-dir">{visible(path)}</span>
            </div>
            {format && (
              <Button size="small" className="preview-trigger" aria-label={`Preview ${visible(path)}`}
                onClick={(event) => onPreview({ path, format }, event.currentTarget)}>
                <Icon name="eye" />
                <span>Preview</span>
              </Button>
            )}
            <ButtonLink size="small" className="file-download" href={fileUrl(pane, path)} download={baseName(path)}
              aria-label={`Download ${visible(path)}`} onClick={(e) => void get(e, path)}>
              <Icon name="download" />
              <span>Download</span>
            </ButtonLink>
          </div>
        );
      })}
      {error && (
        <span className="error" role="status">
          {error}
        </span>
      )}
    </div>
  );
}

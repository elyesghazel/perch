// Markdown for agent replies: parsed by markdown.ts, rendered here.
// Renders markdown.ts's tree as React elements. Every string ends up as a
// text node; nothing here sets HTML. Links open in a new tab without the
// opener or a referrer.

import { type ReactNode, createContext, memo, useContext, useState } from "react";
import { copyContextText } from "./context-menus";
import { FileThumbnail } from "./attachments";
import { inFolder, previewFormat } from "./files";
import type { PaneId } from "./protocol";
import type { PreviewSelection } from "./file-preview";
import { highlight } from "./highlight";
import { Icon } from "./icons";
import { type Block, type Inline, parse } from "./markdown";
import { WidgetView } from "./widget-view";
import { IconButton, toast } from "./ui";
import { WIDGET_LANG, parseWidget } from "./widgets";

/** Where an agent's `![alt](path)` images load from: its folder, through the
 * downloads endpoint and its rules. Without it they show as their alt text. */
export type ImageSource = {
  pane: PaneId;
  folder: string | null | undefined;
  onPreview(file: PreviewSelection, trigger: HTMLButtonElement): void;
};
export const ImageContext = createContext<ImageSource | null>(null);

/** What a click on a link does instead of opening a tab, or null for the
 * links a browser should follow: the pane's own ports open in its preview. */
export const LinkContext = createContext<((href: string) => (() => void) | null) | null>(null);

function Link({ href, children }: { href: string; children: ReactNode }) {
  const open = useContext(LinkContext)?.(href);
  return (
    <a
      href={href}
      title={open ? `Preview ${href}` : href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        if (!open || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        open();
      }}
    >
      {children}
    </a>
  );
}

function decoded(src: string): string {
  try {
    return decodeURIComponent(src);
  } catch {
    return src;
  }
}

/** The picture loads as a blob into an image element (FileThumbnail), so an SVG
 * cannot run script; anything that is not an image file in the folder is text. */
function InlineImage({ src, alt }: { src: string; alt: string }) {
  const source = useContext(ImageContext);
  const path = source ? inFolder(decoded(src.trim()), source.folder) : null;
  const format = path ? previewFormat(path) : undefined;
  if (!source || !path || format?.kind !== "image") return <>{alt || src}</>;
  return <FileThumbnail pane={source.pane} path={path} format={format} onPreview={source.onPreview} />;
}

function spans(nodes: Inline[]): ReactNode[] {
  return nodes.map((n, i) => {
    switch (n.t) {
      case "text":
        return n.v;
      case "code":
        return <code key={i}>{n.v}</code>;
      case "strong":
        return <strong key={i}>{spans(n.c)}</strong>;
      case "em":
        return <em key={i}>{spans(n.c)}</em>;
      case "del":
        return <del key={i}>{spans(n.c)}</del>;
      case "image":
        return <InlineImage key={i} src={n.src} alt={n.alt} />;
      case "link":
        return (
          <Link key={i} href={n.href}>
            {spans(n.c)}
          </Link>
        );
    }
  });
}

/** Copies the block's text exactly as the agent wrote it. */
function CodeCopy({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      className="md-copy"
      size="small"
      label={copied ? "Copied" : "Copy code"}
      onClick={() =>
        void copyContextText(text).then(
          () => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          },
          (e: unknown) => void toast.fail("Not copied", e instanceof Error ? e.message : String(e)),
        )
      }
    >
      <Icon name={copied ? "check" : "copy"} />
    </IconButton>
  );
}

function blocks(nodes: Block[]): ReactNode[] {
  return nodes.map((b, i) => {
    switch (b.t) {
      case "p":
        return <p key={i}>{spans(b.c)}</p>;
      case "h": {
        const H = `h${Math.min(b.level + 2, 6)}` as "h3";
        return <H key={i}>{spans(b.c)}</H>;
      }
      case "code": {
        // An agent's inline widget (#37): data only, checked by widgets.ts.
        const parsed = b.lang === WIDGET_LANG ? parseWidget(b.v) : null;
        if (parsed && "widget" in parsed) return <WidgetView key={i} widget={parsed.widget} />;
        return (
          <div key={i} className="md-code">
            <div className="md-head">
              <span className="md-lang">{b.lang}</span>
              <CodeCopy text={b.v} />
            </div>
            <pre>
              <code>{highlight(b.lang, b.v).map((t, j) => (t.k ? <span key={j} className={`hl-${t.k}`}>{t.v}</span> : t.v))}</code>
            </pre>
            {parsed && "error" in parsed && <span className="md-note faint">Widget not shown: {parsed.error}</span>}
          </div>
        );
      }
      case "quote":
        return <blockquote key={i}>{blocks(b.c)}</blockquote>;
      case "list": {
        const items = b.items.map((it, j) => {
          const done = b.tasks?.[j];
          if (done === undefined || done === null) return <li key={j}>{blocks(it)}</li>;
          return (
            <li key={j} className="md-task">
              <span className={done ? "md-check done" : "md-check"} role="img" aria-label={done ? "Done:" : "Open:"}>
                {done && <Icon name="check" />}
              </span>
              {blocks(it)}
            </li>
          );
        });
        return b.ordered ? (
          <ol key={i} start={b.start}>
            {items}
          </ol>
        ) : (
          <ul key={i}>{items}</ul>
        );
      }
      case "table":
        return (
          <div key={i} className="md-table">
            <table>
              <thead>
                <tr>
                  {b.head.map((c, j) => (
                    <th key={j}>{spans(c)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, j) => (
                  <tr key={j}>
                    {r.map((c, k) => (
                      <td key={k}>{spans(c)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "hr":
        return <hr key={i} />;
    }
  });
}

// Memoised: the working timer re-renders the chat every second, and old
// replies must not be parsed again each time.
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <>{blocks(parse(text))}</>;
});

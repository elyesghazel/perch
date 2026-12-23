// A small markdown parser for agent replies (screen 08). It returns a tree of
// plain data that markdown.tsx turns into React elements: there is no HTML
// path at all, so raw HTML in agent output stays literal text, and links keep
// only http(s) and mailto targets. Agent text is untrusted.

export type Inline =
  /** `label` is set on a link kept as text because its target is no safe one. */
  | { t: "text"; v: string; label?: string }
  | { t: "code"; v: string }
  | { t: "strong"; c: Inline[] }
  | { t: "em"; c: Inline[] }
  | { t: "del"; c: Inline[] }
  | { t: "link"; href: string; c: Inline[] }
  /** `![alt](path)` with a local target. Never a remote one: those become plain links. */
  | { t: "image"; src: string; alt: string };

export type Block =
  | { t: "p"; c: Inline[] }
  | { t: "h"; level: number; c: Inline[] }
  | { t: "code"; lang: string; v: string }
  | { t: "quote"; c: Block[] }
  /** `tasks` marks the items written as `[ ]` or `[x]`, by item index. */
  | { t: "list"; ordered: boolean; start: number; items: Block[][]; tasks?: (boolean | null)[] }
  | { t: "table"; head: Inline[][]; rows: Inline[][][] }
  | { t: "hr" };

/** Only these link targets become links; anything else renders as text. */
export function safeHref(href: string): string | null {
  const h = href.trim();
  if (/^(https?:\/\/|mailto:)/i.test(h) && !/[\s<>"'`]/.test(h)) return h;
  return null;
}

const fence = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
// Every block regex stays linear: agent text can hold long lines built to
// make overlapping quantifiers backtrack.
const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const bullet = /^( {0,3})([-*+])\s+(.*)$/;
const ordered = /^( {0,3})(\d{1,9})[.)]\s+(.*)$/;
const rule = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const quote = /^ {0,3}>\s?(.*)$/;
// Tested against a trimmed line, so no leading or trailing whitespace runs.
const tableSep = /^\|?\s*:?-{2,}:?(?:\s*\|\s*:?-{2,}:?)*\s*\|?$/;

function cells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

export function parse(src: string, depth = 0): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const f = fence.exec(line);
    if (f) {
      const close = f[1];
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith(close)) body.push(lines[i++]);
      i++;
      out.push({ t: "code", lang: f[2] || "", v: body.join("\n") });
      continue;
    }
    const h = heading.exec(line);
    if (h) {
      // A closing run of #s is decoration; (^|\s) keeps this replace linear.
      const text = (h[2] ?? "").trimEnd().replace(/(^|\s)#+$/, "").trimEnd();
      out.push({ t: "h", level: h[1].length, c: inline(text) });
      i++;
      continue;
    }
    if (rule.test(line)) {
      out.push({ t: "hr" });
      i++;
      continue;
    }
    if (quote.test(line) && depth < 8) {
      const body: string[] = [];
      while (i < lines.length && quote.test(lines[i])) body.push(quote.exec(lines[i++])![1]);
      out.push({ t: "quote", c: parse(body.join("\n"), depth + 1) });
      continue;
    }
    const b = bullet.exec(line) ?? ordered.exec(line);
    if (b && depth < 8) {
      const isOrdered = !bullet.test(line);
      const marker = isOrdered ? ordered : bullet;
      const items: string[][] = [];
      // How far the list's own markers sit, and where an item's text starts.
      const indent = b[1].length;
      let column = 2;
      while (i < lines.length) {
        const m = marker.exec(lines[i]);
        // A marker two or more spaces further in opens a list inside the item.
        if (m && (!items.length || m[1].length < indent + 2)) {
          column = m[1].length + m[2].length + (isOrdered ? 2 : 1);
          items.push([m[3]]);
          i++;
          continue;
        }
        // Indented continuation lines and nested lists belong to the item.
        const space = lines[i].length - lines[i].trimStart().length;
        if (lines[i].trim() && space >= 2 && items.length) {
          items[items.length - 1].push(lines[i].slice(Math.min(space, Math.max(column, indent + 2))));
          i++;
          continue;
        }
        break;
      }
      const tasks = items.map((it) => {
        const task = /^\[([ xX])\](?:\s+|$)/.exec(it[0]);
        if (!task) return null;
        it[0] = it[0].slice(task[0].length);
        return task[1] !== " ";
      });
      out.push({
        t: "list",
        ordered: isOrdered,
        start: isOrdered ? Number(b[2]) : 1,
        items: items.map((it) => parse(it.join("\n"), depth + 1)),
        ...(tasks.some((t) => t !== null) ? { tasks } : {}),
      });
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && tableSep.test(lines[i + 1].trim())) {
      const head = cells(line).map(inline);
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]).map(inline));
      out.push({ t: "table", head, rows });
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !fence.test(lines[i]) &&
      !heading.test(lines[i]) &&
      !quote.test(lines[i]) &&
      !(para.length && (bullet.test(lines[i]) || ordered.test(lines[i])))
    ) {
      para.push(lines[i++]);
    }
    if (!para.length) para.push(lines[i++]);
    out.push({ t: "p", c: inline(para.join("\n")) });
  }
  return out;
}

/** A target that can name a file in the agent's folder: no scheme (http,
 * data, javascript, ...) and not protocol-relative. */
function localTarget(target: string): boolean {
  const t = target.trim();
  return t !== "" && !t.startsWith("//") && !/^[a-z][a-z0-9+.-]+:/i.test(t) && !/[\\<>"'`]/.test(t);
}

const linkAt = /\[([^\]\n]{0,500})\]\(([^()\s]{0,2000}(?:\([^()\s]{0,500}\))?[^()\s]{0,500})\)/y;
const urlAt = /https?:\/\/[^\s<>"'`]{0,2000}[^\s<>"'`.,;:!?)\]]/iy;

/** Inline spans: `code`, **strong**, *em* / _em_, ~~del~~, [text](url) and bare urls. */
export function inline(src: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ t: "text", v: text });
    text = "";
  };
  // A mark with no closer after one position has none after any later one:
  // remembering that keeps "****…" linear instead of quadratic.
  const unclosed = new Set<string>();
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length && /[\\`*_[\]()#+\-.!~|>]/.test(src[i + 1])) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === "`") {
      let n = 1;
      while (src[i + n] === "`") n++;
      const run = src.slice(i, i + n);
      const end = unclosed.has(run) ? -1 : src.indexOf(run, i + run.length);
      if (end < 0) unclosed.add(run);
      if (end > 0) {
        flush();
        out.push({ t: "code", v: src.slice(i + run.length, end).replace(/^ (.+) $/, "$1") });
        i = end + run.length;
        continue;
      }
    }
    if (depth < 6 && (ch === "*" || ch === "_" || ch === "~")) {
      let matched = false;
      for (const [mark, kind] of [
        ["**", "strong"],
        ["__", "strong"],
        ["~~", "del"],
        ["*", "em"],
        ["_", "em"],
      ] as const) {
        if (!src.startsWith(mark, i) || unclosed.has(mark)) continue;
        // Intraword underscores (snake_case) stay text.
        if (mark[0] === "_" && i > 0 && /\w/.test(src[i - 1])) continue;
        const end = src.indexOf(mark, i + mark.length + 1);
        if (end < 0) unclosed.add(mark);
        if (end < 0 || /\s/.test(src[i + mark.length])) continue;
        if (mark[0] === "_" && /\w/.test(src[end + mark.length] ?? "")) continue;
        flush();
        out.push({ t: kind, c: inline(src.slice(i + mark.length, end), depth + 1) });
        i = end + mark.length;
        matched = true;
        break;
      }
      if (matched) continue;
    }
    if (ch === "[" && depth < 6) {
      linkAt.lastIndex = i;
      const m = linkAt.exec(src);
      if (m) {
        const image = text.endsWith("!");
        if (image && localTarget(m[2])) {
          text = text.slice(0, -1);
          flush();
          out.push({ t: "image", src: m[2], alt: m[1] });
          i += m[0].length;
          continue;
        }
        const href = safeHref(m[2]);
        // A remote image is never loaded: it stays a link to click.
        if (image && href) text = text.slice(0, -1);
        flush();
        if (href) out.push({ t: "link", href, c: inline(m[1] || href, depth + 1) });
        else out.push({ t: "text", v: m[0], label: m[1] });
        i += m[0].length;
        continue;
      }
    }
    if ((ch === "h" || ch === "H") && (i === 0 || /[\s(]/.test(src[i - 1]))) {
      urlAt.lastIndex = i;
      const m = urlAt.exec(src);
      if (m) {
        flush();
        out.push({ t: "link", href: m[0], c: [{ t: "text", v: m[0] }] });
        i += m[0].length;
        continue;
      }
    }
    text += ch;
    i++;
  }
  flush();
  return out;
}

/** What the daemon puts at the end of a message it cut short. */
const clipped = /\.\.\. \[\d+ more bytes\]$/;

/** Markdown as one line of plain text, for previews that can't render it: the
 * chat's parser, keeping link labels and dropping targets and marks. The
 * daemon sends a reply's last line, cut when long, so that can leave half a
 * link or a lone table row. */
export function plainText(src: string): string {
  const cut = clipped.test(src);
  let text = (cut ? closeCut(src.replace(clipped, "")) : src).trim();
  if (!text.includes("\n") && text.startsWith("|") && text.endsWith("|")) {
    text = tableSep.test(text) ? "" : cells(text).filter(Boolean).join(" · ");
  }
  const out = plainBlocks(parse(text), cut).replace(/\s+/g, " ").trim();
  return cut ? `${out}…` : out;
}

/** A link the cut left open keeps what there is of its label. */
function closeCut(s: string): string {
  const at = s.lastIndexOf("[");
  const open = at < 0 ? null : /^\[([^\]\n]*)(?:\](?:\([^)\n]*)?)?$/.exec(s.slice(at));
  return open ? s.slice(0, at).replace(/!$/, "") + open[1] : s;
}

function plainSpans(nodes: Inline[], cut: boolean): string {
  let out = "";
  for (const n of nodes) {
    // The "!" of an image goes with its target.
    if (n.t === "link" || (n.t === "text" && n.label !== undefined)) out = out.replace(/!$/, "");
    if (n.t === "image") out += n.alt;
    else if (n.t === "code") out += n.v;
    else if (n.t !== "text") out += plainSpans(n.c, cut);
    else if (n.label !== undefined) out += plainSpans(inline(n.label), cut);
    // A cut message can hold a mark whose other half is gone.
    else out += cut ? n.v.replace(/\*\*|~~|`/g, "") : n.v;
  }
  return out;
}

function plainBlocks(nodes: Block[], cut: boolean): string {
  const one = (b: Block): string => {
    switch (b.t) {
      case "p":
      case "h":
        return plainSpans(b.c, cut);
      case "code":
        return b.v;
      case "quote":
        return plainBlocks(b.c, cut);
      case "list":
        return b.items.map((it, i) => (b.ordered ? `${b.start + i}. ` : "") + plainBlocks(it, cut)).join(" ");
      case "table":
        return [b.head, ...b.rows].map((row) => row.map((c) => plainSpans(c, cut)).join(" · ")).join(" ");
      case "hr":
        return "";
    }
  };
  return nodes.map(one).join(" ");
}

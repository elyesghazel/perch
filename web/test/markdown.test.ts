// node --test test/  (Node 22.6+ strips the types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inline, parse, plainText, safeHref } from "../src/markdown.ts";

const flat = (v: unknown) => JSON.stringify(v);

test("raw html stays text", () => {
  const out = flat(parse("<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>"));
  assert.ok(out.includes('"<script>alert(1)</script>"'));
  assert.ok(out.includes("<img src=x onerror=alert(1)>"));
  assert.ok(!/"t":"(html|raw)"/.test(out));
});

test("only http(s) and mailto links become links", () => {
  for (const bad of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", " javascript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "//evil.example"]) {
    assert.equal(safeHref(bad), null, bad);
    const nodes = inline(`[x](${bad})`);
    assert.ok(nodes.every((n) => n.t !== "link"), bad);
  }
  assert.deepEqual(inline("[docs](https://example.com/a)"), [
    { t: "link", href: "https://example.com/a", c: [{ t: "text", v: "docs" }] },
  ]);
  assert.equal(safeHref("mailto:a@example.com"), "mailto:a@example.com");
  assert.equal(safeHref('https://example.com/"onmouseover=x'), null);
});

test("blocks: headings, lists, code, quotes, tables", () => {
  const b = parse("# Title\n\n- one\n- **two**\n\n1. a\n2. b\n\n```rust\nfn main() {}\n```\n\n> said\n\n| a | b |\n|---|---|\n| 1 | 2 |");
  assert.deepEqual(b.map((x) => x.t), ["h", "list", "list", "code", "quote", "table"]);
  assert.deepEqual(b[3], { t: "code", lang: "rust", v: "fn main() {}" });
  const list = b[2] as Extract<(typeof b)[number], { t: "list" }>;
  assert.equal(list.ordered, true);
  assert.equal(list.items.length, 2);
});

test("inline spans", () => {
  assert.deepEqual(inline("a `<b>` **c** _d_ snake_case_name"), [
    { t: "text", v: "a " },
    { t: "code", v: "<b>" },
    { t: "text", v: " " },
    { t: "strong", c: [{ t: "text", v: "c" }] },
    { t: "text", v: " " },
    { t: "em", c: [{ t: "text", v: "d" }] },
    { t: "text", v: " snake_case_name" },
  ]);
});

test("deep nesting is bounded", () => {
  assert.doesNotThrow(() => parse(">".repeat(5000) + " x"));
  assert.doesNotThrow(() => parse("- ".repeat(3000) + "x"));
  assert.doesNotThrow(() => inline("*".repeat(20000)));
  assert.doesNotThrow(() => inline("[".repeat(20000)));
  const t0 = Date.now();
  inline("*".repeat(200000) + "`".repeat(1000) + "[a](".repeat(20000) + "_x".repeat(50000));
  assert.ok(Date.now() - t0 < 2000, "inline parsing stays near linear");
});

test("block regexes stay linear on hostile lines", () => {
  const t0 = Date.now();
  parse("# a" + " ".repeat(20000) + "x");
  parse("a|b\n--" + " ".repeat(40000) + "x");
  parse("a|b\n" + " ".repeat(40000) + "|--" + " ".repeat(40000) + "x");
  parse("- ".repeat(20000) + "x\n" + "-".repeat(40000) + " x");
  assert.ok(Date.now() - t0 < 1000, "block parsing stays near linear");
});

test("headings drop closing hashes only", () => {
  assert.deepEqual(parse("## Title ##"), [{ t: "h", level: 2, c: [{ t: "text", v: "Title" }] }]);
  assert.deepEqual(parse("# C#"), [{ t: "h", level: 1, c: [{ t: "text", v: "C#" }] }]);
  assert.equal(parse("#nope")[0].t, "p");
  assert.deepEqual(parse("| a |\n| --- |\n| 1 |")[0].t, "table");
});

test("plain text keeps link labels and drops targets and marks", () => {
  assert.equal(plainText("[Release notes](https://example.com/a/notes/)"), "Release notes");
  assert.equal(plainText("See [the **new** page](https://example.com/p_(1)), ![shot](https://example.com/s.png)"), "See the new page, shot");
  assert.equal(plainText("Fixed in [agent.rs](src/server/agent.rs): `snake_case` _now_ ~~not~~ works"), "Fixed in agent.rs: snake_case now not works");
  assert.equal(plainText("## Done"), "Done");
  assert.equal(plainText("- one\n- two"), "one two");
  assert.equal(plainText("3. third"), "3. third");
  assert.equal(plainText("> quoted"), "quoted");
  assert.equal(plainText("| name | state |"), "name · state");
  assert.equal(plainText("```"), "");
  assert.equal(plainText("a * b = <b>, see https://example.com"), "a * b = <b>, see https://example.com");
});

test("plain text copes with a message the daemon cut", () => {
  assert.equal(plainText("Notes: [Release notes](https://example.com/very/lo... [31 more bytes]"), "Notes: Release notes…");
  assert.equal(plainText("Open [Release no... [90 more bytes]"), "Open Release no…");
  assert.equal(plainText("The **main point is that... [12 more bytes]"), "The main point is that…");
  assert.equal(plainText("**Done.** All `tests` pass... [7 more bytes]"), "Done. All tests pass…");
});

test("New task is one heading and the composer, with no Recent list (#321)", () => {
  const home = readFileSync(new URL("../src/home.tsx", import.meta.url), "utf8");
  assert.ok(!home.includes('aria-label="Recent threads"'));
  assert.ok(!home.includes("recentThreads"));
  const page = home.slice(home.indexOf('<div className="home">'));
  assert.equal(page.match(/<h1 /g)?.length, 2, "one heading for a new task, one for a continued draft");
});

test("request cards name the thread, and the mark names the provider", () => {
  for (const file of ["inbox.tsx"]) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
    const heads = source.match(/<ProviderAvatar\s+mark=\{(?:pane\.)?agent \?[^]*?\{?titleOf\(pane\)\}?/g) ?? [];
    assert.ok(heads.length > 0, file);
    for (const head of heads) {
      assert.match(head, /label=\{(?:pane\.)?agent \? \[?providerName\((?:pane\.)?agent\.provider\)/, file);
      assert.ok(head.includes("titleOf(pane)"), file);
    }
  }
});

test("an image with a local target is an image node, a remote one never is", () => {
  assert.deepEqual(inline("![chart](out/chart.png)"), [{ t: "image", src: "out/chart.png", alt: "chart" }]);
  assert.deepEqual(inline("see ![a](x.png) now"), [
    { t: "text", v: "see " },
    { t: "image", src: "x.png", alt: "a" },
    { t: "text", v: " now" },
  ]);
  // Remote and scheme targets are never images: a plain link, or text.
  assert.deepEqual(inline("![pic](https://example.com/a.png)"), [
    { t: "link", href: "https://example.com/a.png", c: [{ t: "text", v: "pic" }] },
  ]);
  for (const bad of ["http://e.example/a.png", "data:image/png;base64,AAAA", "javascript:alert(1)", "//e.example/a.png", "file:///etc/passwd", "ftp://e.example/a.png"]) {
    const nodes = inline(`![x](${bad})`);
    assert.ok(nodes.every((n) => n.t !== "image"), bad);
  }
  assert.ok(inline("![x](data:image/png;base64,AAAA)").every((n) => n.t === "text"));
  assert.equal(plainText("![chart](a.png) done"), "chart done");
});

test("nested lists stay nested, under bullets and numbers", () => {
  type List = Extract<ReturnType<typeof parse>[number], { t: "list" }>;
  const top = parse("- a\n  - b\n    - c\n- d")[0] as List;
  assert.equal(top.items.length, 2);
  const second = top.items[0][1] as List;
  assert.equal(second.t, "list");
  assert.equal(second.items.length, 1);
  assert.equal((second.items[0][1] as List).t, "list");
  const numbered = parse("1. one\n   - in\n   - also\n2. two")[0] as List;
  assert.equal(numbered.items.length, 2);
  assert.equal((numbered.items[0][1] as List).items.length, 2);
});

test("task items carry their state and lose the brackets", () => {
  const [list] = parse("- [ ] open\n- [x] done\n- plain\n- [link](https://example.com)");
  assert.ok(list.t === "list");
  assert.deepEqual(list.tasks, [false, true, null, null]);
  assert.doesNotMatch(JSON.stringify(list.items.slice(0, 2)), /\[[ x]\]/);
});

test("every code block offers to copy exactly its own text", () => {
  const source = "a\tb  \n\n  c <tag> `x`";
  assert.deepEqual(parse("```sh\n" + source + "\n```"), [{ t: "code", lang: "sh", v: source }]);
  const md = readFileSync(new URL("../src/md.tsx", import.meta.url), "utf8");
  assert.ok(md.includes("<CodeCopy text={b.v} />"));
  assert.ok(md.includes("copyContextText(text)"));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAX_HIGHLIGHT, highlight, knownLang } from "../src/highlight.ts";

/** The text of every token of `kind`. */
const of = (lang: string, code: string, kind: string) => highlight(lang, code).filter((t) => t.k === kind).map((t) => t.v);

const samples: Record<string, string> = {
  python: 'import os\n\n@cache\ndef load(path: str) -> dict:\n    """Doc."""\n    return {"a": 1, "b": None}  # done\n',
  ts: 'import { x } from "./x";\n// note\nexport async function run(n: number): Promise<void> {\n  const s = `t ${n}`;\n  if (n > 0x1f) await go(n);\n}\n',
  tsx: 'export function App() {\n  return <div className="a">{1}</div>;\n}\n',
  rust: '#[derive(Debug)]\npub struct Pane<\'a> { id: u32 }\nfn main() { let s = r#"raw"#; println!("{}", s); }\n',
  bash: '#!/bin/sh\nset -e\nfor f in *.txt; do echo "$f" --flag; done # end\n',
  json: '{"name": "perch", "n": 3, "ok": true, "x": null}',
  toml: '[package]\nname = "perch"\nversion = "0.3.0"\n# comment\nedition = 2021\n',
  yaml: 'name: perch\non:\n  push:\n    branches: [main]\nenabled: true # yes\n',
  html: '<!doctype html>\n<!-- c -->\n<a href="/x" data-v=\'1\'>Go &amp; see</a>\n',
  css: '.a:hover { color: var(--text); --gap: 4px; }\n@media (max-width: 40rem) { .b { width: calc(100% - 2px); } }\n',
  diff: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-old\n+new\n same\n',
  go: 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println(`raw`, nil)\n}\n',
  sql: "SELECT id, name FROM users WHERE name = 'o''brien' -- who\nORDER BY id;",
};

test("tokens join back to the code, for every language", () => {
  for (const [lang, code] of Object.entries(samples)) {
    assert.equal(highlight(lang, code).map((t) => t.v).join(""), code, lang);
    assert.ok(highlight(lang, code).some((t) => t.k), `${lang} has colours`);
  }
});

test("unknown languages and huge blocks stay plain", () => {
  assert.deepEqual(highlight("", "x = 1"), [{ k: null, v: "x = 1" }]);
  assert.deepEqual(highlight("brainfuck", "+[-]"), [{ k: null, v: "+[-]" }]);
  const big = "let x = 1;\n".repeat(MAX_HIGHLIGHT / 10);
  assert.deepEqual(highlight("js", big), [{ k: null, v: big }]);
  assert.equal(knownLang("TSX"), true);
  assert.equal(knownLang("text"), false);
});

test("python: keywords, strings, comments, decorators, literals", () => {
  const c = samples.python;
  assert.deepEqual(of("python", c, "k"), ["import", "def", "return"]);
  assert.ok(of("python", c, "s").includes('"""Doc."""'));
  assert.deepEqual(of("python", c, "c"), ["# done"]);
  assert.deepEqual(of("python", c, "v"), ["@cache"]);
  assert.deepEqual(of("python", c, "n"), ["1", "None"]);
  assert.deepEqual(of("python", c, "f"), ["load"]);
});

test("typescript: template strings, types, calls; members are not keywords", () => {
  const c = samples.ts;
  assert.ok(of("ts", c, "s").includes("`t ${n}`"));
  assert.deepEqual(of("ts", c, "t"), ["Promise"]);
  assert.deepEqual(of("ts", c, "f"), ["run", "go"]);
  assert.deepEqual(of("ts", c, "n"), ["0x1f"]);
  assert.deepEqual(of("ts", "a.default = b.new", "k"), []);
});

test("rust: attributes, lifetimes, raw strings, macros", () => {
  const c = samples.rust;
  assert.deepEqual(of("rust", c, "v"), ["#[derive(Debug)]", "'a"]);
  assert.ok(of("rust", c, "s").includes('r#"raw"#'));
  assert.deepEqual(of("rust", c, "f"), ["main", "println!"]);
  assert.deepEqual(of("rust", "a!=b", "f"), []);
});

test("bash: comments only at a word start, variables, flags", () => {
  const c = samples.bash;
  assert.deepEqual(of("bash", c, "c"), ["#!/bin/sh", "# end"]);
  assert.deepEqual(of("bash", c, "p"), ["-e", "--flag"]);
  assert.deepEqual(of("bash", "echo $# a#b", "c"), []);
});

test("json, toml and yaml keys", () => {
  assert.deepEqual(of("json", samples.json, "p"), ['"name"', '"n"', '"ok"', '"x"']);
  assert.deepEqual(of("toml", samples.toml, "t"), ["[package]"]);
  assert.deepEqual(of("toml", samples.toml, "p"), ["name", "version", "edition"]);
  assert.deepEqual(of("yaml", samples.yaml, "p"), ["name", "on", "push", "branches", "enabled"]);
});

test("html tags and attributes; css properties and at-rules", () => {
  assert.ok(of("html", samples.html, "t").includes("<a"));
  assert.deepEqual(of("html", samples.html, "p"), ["href", "data-v"]);
  assert.deepEqual(of("css", samples.css, "p"), ["color", "--gap", "width"]);
  assert.deepEqual(of("css", samples.css, "k"), ["@media"]);
});

test("diff rows keep their line break outside the tint", () => {
  assert.deepEqual(of("diff", samples.diff, "a"), ["+new"]);
  assert.deepEqual(of("diff", samples.diff, "d"), ["-old"]);
  assert.deepEqual(of("diff", samples.diff, "v"), ["@@ -1,2 +1,2 @@"]);
});

test("sql keywords match in any case", () => {
  assert.deepEqual(of("sql", samples.sql, "k"), ["SELECT", "FROM", "WHERE", "ORDER", "BY"]);
  assert.deepEqual(of("sql", samples.sql, "s"), ["'o''brien'"]);
});

test("every token kind has a colour in both schemes", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  // The base dark and light schemes; code themes (#176) are checked in code-style.test.ts.
  const tokens = readFileSync(new URL("../src/ui/tokens.css", import.meta.url), "utf8").split("/* Code highlighting themes")[0];
  for (const k of ["c", "k", "s", "n", "t", "f", "p", "v", "a", "d"]) assert.ok(css.includes(`.hl-${k}`), k);
  for (const name of ["comment", "keyword", "string", "number", "type", "fn", "prop", "var"]) {
    assert.equal(tokens.split(`--hl-${name}:`).length - 1, 2, name);
  }
});

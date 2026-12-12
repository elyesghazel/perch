import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { explain } from "../src/error-text.ts";

test("daemon errors become why and what to do, the raw text goes to details", () => {
  const cases: [string, RegExp][] = [
    ["not a git repository: /home/me/app", /isn't a git repository.*Pick a folder/],
    ["'my branch' is not a valid branch name", /branch name/],
    ["it timed out", /took too long.*Try again/],
    ["gh took too long and was stopped", /took too long/],
    ["this pane now belongs to another thread", /changed in the meantime/],
    ["Unexpected watcher id or revision", /changed in the meantime/],
    ["restore the archived thread first", /archived.*Restore it/],
    ["wait for the thread to finish or resume it before putting it aside", /still working/],
    ["the agent is not running", /isn't running.*Resume/],
    ["/srv/x already exists", /there already/],
    ["/srv/x is not a folder", /can't find it/],
    ["too many trusted folders", /limit/],
    ["prompt longer than 65536 bytes", /longer than perch accepts/],
    ["empty prompt", /is empty/],
    ["Permission denied (os error 13)", /permissions/],
    ["this Codex version doesn't report usage", /Update perch or the agent/],
    ["Clipboard is unavailable in this window.", /clipboard/],
    ["not connected", /isn't connected/],
  ];
  for (const [raw, body] of cases) {
    const copy = explain(raw);
    assert.match(copy.body, body, raw);
    assert.equal(copy.details, raw);
    // Plain words: never the daemon's text again in the body.
    assert.ok(!copy.body.includes(raw), raw);
  }
});

test("an error no rule knows still says what to do and keeps what was said", () => {
  const copy = explain("frobnicator jammed");
  assert.match(copy.body, /Try again.*Details/);
  assert.equal(copy.details, "frobnicator jammed");
});

test("an empty error says perch gave no reason and has no details", () => {
  for (const raw of ["", "   ", null, undefined]) {
    const copy = explain(raw);
    assert.match(copy.body, /didn't say why/);
    assert.equal(copy.details, undefined);
  }
});

test("every explanation is two sentences: why, then what to do", () => {
  const src = readFileSync(new URL("../src/error-text.ts", import.meta.url), "utf8");
  const bodies = [...src.matchAll(/^\s+"([^"]+)"\],?$/gm)].map((m) => m[1]);
  assert.ok(bodies.length > 15, `found ${bodies.length}`);
  for (const body of bodies) {
    assert.match(body, /^[^.]+[.] [A-Z][^.]*[.]$/, body);
    assert.doesNotMatch(body, /—/, body);
  }
});

test("screens show action failures in toasts, not in rows of their own", () => {
  const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  const app = read("App.tsx");
  assert.doesNotMatch(app, /setNotice|clipboardNotice/);
  assert.doesNotMatch(read("context-menu.tsx"), /context-error/);
  assert.doesNotMatch(read("settings-dialog.tsx"), /<Toast\b/);
});

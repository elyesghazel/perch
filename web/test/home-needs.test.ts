import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { KEYMAP } from "../src/keymap.ts";

const src = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");

test("Home lists every kind of request with the Inbox's cards (#314)", () => {
  const home = src("assistant-home.tsx");
  // Every need from `needsYou`, in its order: an agent permission as the
  // compact card, every other kind as the card the Inbox had.
  assert.match(home, /needs\.map\(\(need\) => need\.kind === "permission" \? \(\s*<HomeAsk/);
  assert.match(home, /<Fragment key=\{need\.key\}>\{needCard\(need\)\}<\/Fragment>/);
  const app = src("App.tsx");
  for (const kind of ["secret", "proposal", "watcher", "thread", "terminal"]) {
    assert.ok(app.includes(`case "${kind}":`), kind);
  }
  for (const card of ["<SecretCard", "<ProposalCard", "<WatcherApproval", "<Ask "]) assert.ok(app.includes(card), card);
  assert.match(app, /<AssistantHome projects=\{projects\} needs=\{needs\} needCard=\{needCard\}/);
});

test("a question is answered on Home, and only Home's own note carries its name", () => {
  const home = src("assistant-home.tsx");
  assert.match(home, /\{question && answering && <QuestionAnswer pending=\{request\} live=\{live\} answer=\{answerQuestion\} \/>\}/);
  assert.match(home, /onClick=\{\(\) => setAnswering\(true\)\}>Answer</);
  assert.match(home, /label=\{!question && request\.home_note \? "Home" : undefined\}/);
  assert.doesNotMatch(home, /<b>Home<\/b>/, "no label printed before every request");
});

test("every request on Home is one kit card", () => {
  for (const file of ["assistant-home.tsx", "watchers.tsx", "proposals.tsx"]) assert.match(src(file), /<NeedCard /, file);
  assert.match(src("ui/kit-page.tsx"), /<NeedCard /);
  // A watcher run still waits until its full prompt has been read.
  assert.match(src("watchers.tsx"), /disabled=\{!live \|\| busy \|\| !expanded \|\| !detail\}/);
});

test("Needs you comes first, then the rest, on desktop and phone", () => {
  const home = src("assistant-home.tsx");
  assert.match(home, /<div className="home-sections">\s*\{needsList\}/);
  const css = src("styles.css");
  assert.doesNotMatch(css, /\.phone \.home-(needs|now|overnight) \{ order:/);
});

test("the Inbox view is gone: no tab, no palette entry, no view", () => {
  const app = src("App.tsx");
  assert.doesNotMatch(app, /deskView === "inbox"|show\("inbox"\)|label: "Inbox"/);
  assert.doesNotMatch(src("phone.tsx"), /"inbox"/);
  assert.doesNotMatch(src("sidebar.tsx"), /"inbox"/);
  assert.doesNotMatch(src("inbox.tsx"), /export function Inbox\b/);
  // Ctrl+I, the tray and notifications open Home at Needs you.
  assert.match(app, /case "inbox":\s*showNeeds\(\);\s*return;/);
  assert.match(app, /case "inbox":\s*showNeeds\(\);\s*break;/);
  assert.match(app, /if \(place\.to === "needs"\) showNeeds\(place\.pane\);/);
  assert.match(app, /function showNeeds\(pane\?: PaneId\) \{\s*show\("home"\);\s*scrollToNeeds\(pane\);/);
  assert.equal(KEYMAP.find((b) => b.action === "inbox")?.label, "Home: what needs you");
});

test("request cards and notes point to Home, not the inbox", () => {
  assert.ok(src("agent.tsx").includes('"Also on Home"'));
  assert.ok(src("App.tsx").includes("Answer on Home"));
  for (const file of ["agent.tsx", "App.tsx", "tray.ts", "schedules.tsx", "watchers.tsx", "modes.tsx", "daemon-sections.tsx", "tray-settings.tsx"]) {
    assert.doesNotMatch(src(file), /in the inbox|your inbox|in inbox|Open inbox|Answer in Inbox/, file);
  }
});

test("Home reads Needs you, Running, Finished, with the activity folded under Finished (#315)", () => {
  const home = src("assistant-home.tsx");
  assert.match(home, /<ListHead title="Running"/);
  assert.doesNotMatch(home, /title="Now"|Finished overnight/);
  assert.match(home, /\{needsList\}\s*<div className="home-briefing">\s*\{nowList\}\s*\{finishedList\}/);
  assert.match(home, /Since you looked, \$\{clock\(looked\)\}/);
  assert.match(home, /finished\.slice\(0, FINISHED_SHOWN\)/);
  assert.match(home, /<ActivityToday feed=\{feed\}/);
  // The last look moves on when Home closes, not while it is open.
  assert.match(home, /return \(\) => \{\s*document\.removeEventListener\("visibilitychange", hide\);\s*look\(\);/);
});

test("the Overview is gone, and its key and links open Home (#324)", () => {
  for (const file of ["App.tsx", "phone.tsx", "sidebar.tsx", "place.ts"]) {
    assert.doesNotMatch(src(file).replace(/overview: \{ view: "home" \}/, ""), /"overview"\s*[|,\]]|<Overview|from "\.\/overview/, file);
  }
  assert.match(src("App.tsx"), /case "overview":\s*show\("home"\);/);
  assert.equal(KEYMAP.find((b) => b.action === "overview")?.label, "Home");
  assert.doesNotMatch(src("home.tsx"), /compact/);
  assert.doesNotMatch(src("styles.css"), /\.ov-|\.overview \{/);
});

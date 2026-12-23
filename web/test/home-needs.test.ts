import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { KEYMAP } from "../src/keymap.ts";

const src = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");

test("Overview lists every kind of request with the Inbox's cards (#314)", () => {
  const home = src("brief.tsx");
  // Every need from `needsYou`, in its order: an agent permission as the
  // compact card, every other kind as the card the Inbox had.
  assert.match(home, /needs\.map\(\(need\) => need\.kind === "permission" \? \(\s*<HomeAsk/);
  assert.match(home, /<Fragment key=\{need\.key\}>\{needCard\(need\)\}<\/Fragment>/);
  const app = src("App.tsx");
  for (const kind of ["secret", "proposal", "watcher", "thread", "terminal"]) {
    assert.ok(app.includes(`case "${kind}":`), kind);
  }
  for (const card of ["<SecretCard", "<ProposalCard", "<WatcherApproval", "<Ask "]) assert.ok(app.includes(card), card);
  assert.match(app, /<Overview projects=\{projects\} needs=\{needs\} needCard=\{needCard\}/);
  assert.match(app, /<AssistantHome projects=\{projects\} needs=\{needs\} needCard=\{needCard\}/);
});

test("a question is answered on Overview, and only Home's own note carries its name", () => {
  const home = src("brief.tsx");
  assert.match(home, /\{question && answering && <div className="home-ask-more"><QuestionAnswer pending=\{request\} live=\{live\} answer=\{answerQuestion\} \/><\/div>\}/);
  assert.match(home, /onClick=\{\(\) => setAnswering\(true\)\}>Answer</);
  assert.doesNotMatch(home, /<b>Home<\/b>/, "no label printed before every request");
});

test("every request on Overview is one kit row or card", () => {
  for (const file of ["watchers.tsx", "proposals.tsx"]) assert.match(src(file), /<NeedCard /, file);
  // An agent's permission is one compact row: the row opens the thread, Deny
  // and Allow only when the line shows the whole input.
  assert.match(src("brief.tsx"), /<li className="k-list home-ask" data-pane=\{pane\.id\}>\s*<TaskRow /);
  assert.match(src("brief.tsx"), /: quickAllow\(request\) \? <>/);
  assert.match(src("ui/kit-page.tsx"), /<NeedCard /);
  // A watcher run still waits until its full prompt has been read.
  assert.match(src("watchers.tsx"), /disabled=\{!live \|\| busy \|\| !expanded \|\| !detail\}/);
});

test("Needs you comes first, then the rest, on desktop and phone", () => {
  assert.match(src("assistant-home.tsx"), /<div className="home-sections">\s*\{needsList\}/);
  assert.match(src("overview.tsx"), /<div className="ov-lists">\s*\{needsList\}\s*\{nowList\}\s*\{finishedList\}/);
  const css = src("styles.css");
  assert.doesNotMatch(css, /\.phone \.home-(needs|now|overnight) \{ order:/);
});

test("the Inbox view is gone: no tab, no palette entry, no view", () => {
  const app = src("App.tsx");
  assert.doesNotMatch(app, /deskView === "inbox"|show\("inbox"\)|label: "Inbox"/);
  assert.doesNotMatch(src("phone.tsx"), /"inbox"/);
  assert.doesNotMatch(src("sidebar.tsx"), /"inbox"/);
  assert.doesNotMatch(src("inbox.tsx"), /export function Inbox\b/);
  // Ctrl+I, the tray and notifications open Overview at Needs you.
  assert.match(app, /case "inbox":\s*showNeeds\(\);\s*return;/);
  assert.match(app, /case "inbox":\s*showNeeds\(\);\s*break;/);
  assert.match(app, /if \(place\.to === "needs"\) showNeeds\(place\.pane\);/);
  assert.match(app, /function showNeeds\(pane\?: PaneId\) \{\s*show\("overview"\);\s*scrollToNeeds\(pane\);/);
  assert.equal(KEYMAP.find((b) => b.action === "inbox")?.label, "Overview: what needs you");
});

test("request cards and notes point to Overview, not the inbox", () => {
  assert.ok(src("agent.tsx").includes('"Also on Overview"'));
  assert.ok(src("App.tsx").includes("Answer on Overview"));
  for (const file of ["agent.tsx", "App.tsx", "tray.ts", "schedules.tsx", "watchers.tsx", "modes.tsx", "daemon-sections.tsx", "tray-settings.tsx"]) {
    assert.doesNotMatch(src(file), /in the inbox|your inbox|in inbox|Open inbox|Answer in Inbox/, file);
  }
});

test("the lists read Needs you, Working, Done, with the activity folded under Done (#315)", () => {
  const home = src("brief.tsx");
  assert.match(home, /<ListHead title="Working"/);
  assert.match(home, /<ListHead title="Done"/);
  assert.doesNotMatch(home, /title="Now"|Finished overnight/);
  assert.match(src("assistant-home.tsx"), /\{needsList\}\s*<div className="home-briefing">\s*\{nowList\}\s*\{finishedList\}/);
  assert.match(home, /finished\.slice\(0, FINISHED_SHOWN\)/);
  // Only the Home assistant's screen passes the feed: Overview has no fold.
  assert.match(home, /\{feed && <ActivityToday feed=\{feed\}/);
  // The last look moves on when the lists close, not while they are open.
  assert.match(home, /return \(\) => \{\s*document\.removeEventListener\("visibilitychange", hide\);\s*look\(\);/);
});

test("Overview is back as the start screen, and its key and old links open it", () => {
  assert.match(src("App.tsx"), /case "overview":\s*show\("overview"\);/);
  assert.equal(KEYMAP.find((b) => b.action === "overview")?.label, "Overview");
  // A fresh window opens the saved start screen, Overview unless Home was picked.
  assert.match(src("App.tsx"), /const \[start, setStart\] = useState<StartScreen>\(loadStart\);/);
  assert.match(src("App.tsx"), /startPlace \? viewsOf\(startPlace\)\.desk : start\)/);
  // With Home off, its screen is Overview.
  assert.match(src("App.tsx"), /if \(deskView === "home"\) setDeskView\("overview"\);/);
  assert.match(src("App.tsx"), /deskView === "home" && !assistant/);
});

test("a request's row shows all of what Allow would run, and Home's note", () => {
  const home = src("brief.tsx");
  const css = src("styles.css");
  assert.match(css, /\.home-ask \.k-task-l2 \{ overflow: visible; white-space: pre-wrap; overflow-wrap: anywhere; \}/);
  assert.match(css, /\.home-ask \.k-task-l2 > :last-child \{ overflow: visible; \}/);
  assert.match(home, /\{request\.home_note && <p className="home-ask-more home-ask-note">\{`Home: /);
});

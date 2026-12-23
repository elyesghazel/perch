import assert from "node:assert/strict";
import { test } from "node:test";
import {
  choiceAfterFolder,
  homeSendAction,
  homeFilesUsed,
  homeStartError,
  modeForHome,
  sameModes,
  shownHomeMode,
  startHomeMode,
  unsentTask,
} from "../src/home-send.ts";

test("the home composer asks for a folder before sending a draft", () => {
  const draft = " Check the readme. ";
  assert.deepEqual(homeSendAction(draft, null, false), { kind: "pick-folder" });
  assert.deepEqual(homeSendAction(draft, "/srv/project", false), {
    kind: "send",
    cwd: "/srv/project",
    prompt: "Check the readme.",
  });
  assert.deepEqual(homeSendAction("  ", "/srv/project", false), { kind: "disabled" });
  assert.deepEqual(homeSendAction(draft, null, true), { kind: "disabled" });
});

test("folder refusals tell the user how to retry and preserve other errors", () => {
  assert.equal(
    homeStartError("an agent pane needs a folder to run in: give it one, or start it from a pane that has one"),
    "Choose a folder for the agent, then send again.",
  );
  assert.equal(
    homeStartError("/srv/missing is not a folder; the agent was not started"),
    "The selected folder is unavailable. Choose an existing folder on the connected machine and send again.",
  );
  assert.equal(homeStartError("This device is read-only."), "This device is read-only.");
});

test("a Bypass choice belongs to the provider and folder shown for confirmation", () => {
  const choice = { mode: "bypassPermissions", provider: "claude", cwd: "/srv/staging" };
  assert.equal(modeForHome(choice, "claude", "/srv/staging"), "bypassPermissions");
  assert.equal(modeForHome(choice, "claude", "/srv/production"), null);
  assert.equal(modeForHome(choice, "claude", null), null);
  assert.equal(modeForHome(choice, "codex", "/srv/staging"), null);
});

test("a safe mode picked before the folder is kept when a folder is picked (#105)", () => {
  const plan = { mode: "plan", provider: "claude", cwd: null };
  assert.equal(modeForHome(plan, "claude", null), "plan");
  assert.equal(modeForHome(plan, "claude", "/srv/project"), "plan");
  assert.equal(modeForHome(plan, "codex", "/srv/project"), null);
  // Bypass never holds without the folder its confirm named.
  assert.equal(modeForHome({ mode: "bypassPermissions", provider: "claude", cwd: null }, "claude", null), null);
  assert.equal(modeForHome({ mode: "bypassPermissions", provider: "claude", cwd: null }, "claude", "/srv/x"), null);
});

test("only a pick made before any folder survives picking one (#105 review)", () => {
  const plan = { mode: "plan", provider: "claude", cwd: null };
  assert.equal(choiceAfterFolder(plan, null, "/srv/a"), plan);
  const auto = { mode: "auto", provider: "claude", cwd: "/srv/a" };
  assert.equal(choiceAfterFolder(auto, "/srv/a", "/srv/b"), null);
  assert.equal(choiceAfterFolder(auto, "/srv/a", "/srv/a"), auto);
  // staging -> production -> staging: the Bypass confirm is gone for good.
  const bypass = { mode: "bypassPermissions", provider: "claude", cwd: "/srv/staging" };
  const away = choiceAfterFolder(bypass, "/srv/staging", "/srv/production");
  assert.equal(away, null);
  assert.equal(modeForHome(choiceAfterFolder(away, "/srv/production", "/srv/staging"), "claude", "/srv/staging"), null);
});

test("No folder sends without a folder and lets the daemon make one (#111)", () => {
  assert.deepEqual(homeSendAction("fix it", null, false, true), { kind: "send", cwd: null, prompt: "fix it" });
  assert.deepEqual(homeSendAction("  ", null, false, true), { kind: "disabled" });
  // Without the explicit pick it still asks for a folder: never a silent default.
  assert.deepEqual(homeSendAction("fix it", null, false), { kind: "pick-folder" });
});

test("the folder list starts with No folder and filters as you type (#111)", async () => {
  const { folderChoices } = await import("../src/home-send.ts");
  const recent = [
    { path: "/srv/app", branch: "main" },
    { path: "/home/u/notes", branch: null },
  ];
  assert.deepEqual(folderChoices(recent, "").map((c) => c.kind), ["chat", "recent", "recent"]);
  assert.deepEqual(folderChoices(recent, "app"), [{ kind: "recent", path: "/srv/app", branch: "main" }]);
  assert.deepEqual(folderChoices(recent, "no f"), [{ kind: "chat" }]);
  assert.deepEqual(folderChoices(recent, "/srv/new"), [{ kind: "path", path: "/srv/new" }]);
  assert.deepEqual(folderChoices(recent, "/srv/app").map((c) => c.kind), ["recent"]);
  assert.deepEqual(folderChoices(recent, "/srv").map((c) => c.kind), ["path", "recent"]);
});

test("an older daemon without chats gets no No folder entry", async () => {
  const { folderChoices } = await import("../src/home-send.ts");
  assert.deepEqual(folderChoices([{ path: "/srv/app", branch: null }], "", false).map((c) => c.kind), ["recent"]);
});

test("a start without a pick shows the saved default, never for a continued thread", () => {
  const defaults = { claude: "bypassPermissions" };
  assert.equal(shownHomeMode(null, "claude", false, defaults), "bypassPermissions");
  assert.equal(shownHomeMode(null, "claude", true, defaults), "default");
  assert.equal(shownHomeMode("default", "claude", false, defaults), "default");
  assert.equal(shownHomeMode(null, "codex", false, defaults), "default");
  assert.equal(shownHomeMode(null, "claude", false, { claude: null }), "default");
  assert.equal(shownHomeMode(null, "claude", false, undefined), "default");
});

test("a start sends exactly the mode the chip shows, the saved default included", () => {
  const defaults = { claude: "bypassPermissions" };
  const cases: [string | null, string, boolean, Record<string, string | null> | undefined][] = [
    [null, "claude", false, defaults],
    [null, "claude", true, defaults],
    ["auto", "claude", false, defaults],
    ["default", "claude", false, defaults],
    [null, "codex", false, defaults],
    [null, "claude", false, {}],
    [null, "claude", false, undefined],
  ];
  for (const [picked, provider, continuing, saved] of cases) {
    const sent = startHomeMode(picked, provider, continuing, saved);
    // null asks for the preset's mode, which the chip shows as Ask.
    assert.equal(sent ?? "default", shownHomeMode(picked, provider, continuing, saved));
  }
  // The saved default goes out by name: the daemon never fills it in.
  assert.equal(startHomeMode(null, "claude", false, defaults), "bypassPermissions");
  assert.equal(startHomeMode(null, "claude", true, defaults), null);
  assert.equal(startHomeMode(null, "claude", false, {}), null);
  // A Bypass picked for one folder is gone in the next: the chip and the
  // start fall back to the default together.
  const pick = { mode: "bypassPermissions", provider: "claude", cwd: "/srv/a" };
  const other = modeForHome(choiceAfterFolder(pick, "/srv/a", "/srv/b"), "claude", "/srv/b");
  assert.equal(startHomeMode(other, "claude", false, { claude: "auto" }), "auto");
  assert.equal(shownHomeMode(other, "claude", false, { claude: "auto" }), "auto");
  assert.equal(startHomeMode(other, "claude", false, {}), null);
});

test("a pushed default that says the same keeps the old object", () => {
  assert.ok(sameModes({}, {}));
  assert.ok(sameModes({ claude: "auto" }, { claude: "auto" }));
  assert.ok(!sameModes({ claude: "auto" }, { claude: "bypassPermissions" }));
  assert.ok(!sameModes({ claude: "auto" }, {}));
  assert.ok(!sameModes({}, { claude: "auto" }));
});

test("files alone make a new task sendable, and uploads still going hold it (#181)", () => {
  assert.deepEqual(homeSendAction("", "/srv/project", false, false, true), {
    kind: "send",
    cwd: "/srv/project",
    prompt: "",
  });
  assert.deepEqual(homeSendAction("", "/srv/project", false), { kind: "disabled" });
  assert.deepEqual(homeSendAction("look", "/srv/project", true, false, true), { kind: "disabled" });
  assert.deepEqual(homeSendAction("", null, false, true, true), { kind: "send", cwd: null, prompt: "" });
});

test("files the daemon could not place stay in the box to send again (#181)", () => {
  assert.ok(homeFilesUsed(null));
  assert.ok(homeFilesUsed("the new thread started, but its prompt was not sent: agent stopped"));
  assert.ok(!homeFilesUsed("the new thread started, but its files could not be placed, so nothing was sent: disk full"));
  assert.ok(!homeFilesUsed("an attached file is gone: attach it again"));
});

test("the New task text goes once the task started, even with the view gone", async () => {
  unsentTask.edit("new", "build the thing");
  assert.equal(await unsentTask.send("new", async () => null), null);
  assert.equal(unsentTask.get("new").text, "");
});

test("the New task text stays when the start fails", async () => {
  unsentTask.edit("new", "build the thing");
  assert.equal(await unsentTask.send("new", async () => "no such folder"), "no such folder");
  assert.equal(unsentTask.get("new").text, "build the thing");
});

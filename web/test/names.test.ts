// One name per thing (#322): the old names are gone from what the web client
// shows. Comments may still use them.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { parsePlace, placeHash } from "../src/place.ts";

const dir = new URL("../src/", import.meta.url);
const sources = readdirSync(dir, { recursive: true })
  .map(String)
  .filter((f) => /\.tsx?$/.test(f) && !f.includes("kit-page"))
  .map((f) => [f, readFileSync(new URL(f, dir), "utf8")] as const);

/** The source without comments, so prose about the old names stays allowed. */
function code(text: string): string {
  return text.replace(/\/\*[^]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

test("no Providers or Agent accounts in what the client shows (#322)", () => {
  for (const [file, text] of sources) {
    const shown = code(text);
    assert.ok(!/["'>`]\s*Providers\b|Settings, Providers|in Providers/.test(shown), `${file} still says Providers`);
    assert.ok(!shown.includes("Agent accounts"), `${file} still says Agent accounts`);
  }
});

test("the palette has Automations, Overview and no Terminals entry (#322)", () => {
  const app = code(readFileSync(new URL("App.tsx", dir), "utf8"));
  assert.ok(!app.includes('label: "Watchers"'));
  assert.ok(!app.includes('label: "Terminals"'));
  const automations = code(readFileSync(new URL("automation-palette.ts", dir), "utf8"));
  assert.ok(app.includes("automationPaletteItems("));
  assert.ok(automations.includes('label: "Automations"'));
  assert.ok(app.includes("...viewItems({ needs: inboxCount, assistant,"));
  // Thread entries leave the Home thread out.
  assert.match(app, /w\.agents\.filter\(\(\{ pane \}\) => !pane\.agent\?\.home\)\.map\(\(\{ pane \}\) => \(\{\s*id: `pane-/);
});

test("#/watchers opens Automations, which lives at #/automations (#322)", () => {
  assert.deepEqual(parsePlace("#/watchers"), { view: "automations" });
  assert.equal(placeHash({ view: "automations" }), "#/automations");
});

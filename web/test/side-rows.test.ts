import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { askMention, takeMention, withMention } from "../src/mention-ask.ts";
import { roomRows, when } from "../src/side-rows.ts";

const now = new Date(2026, 11, 4, 9, 0).getTime();
const at = (h: number, day = 4) => new Date(2026, 11, day, h, 0).getTime();

test("times: today by the clock, this week with the day, else the date", () => {
  assert.equal(when(at(6), now), "06:00");
  assert.equal(when(at(12, 5), now), "Sat 12:00");
  assert.equal(when(at(12, 20), now), "20 Dec");
});

test("a room is a thread with profiles in it", () => {
  const pane = (id: number, parent: number | null, agent: object | null) => ({ id, parent, agent });
  const projects = [
    {
      workspaces: [
        {
          ws: { id: 7 },
          agents: [
            pane(1, null, {}),
            pane(2, 1, { profile: { handle: "ada" } }),
            pane(3, 1, {}),
            pane(4, null, {}),
            pane(5, 4, null),
          ].map((p) => ({ pane: p, depth: 0 })),
        },
      ],
    },
  ] as never;
  const rows = roomRows(projects, (p) => (p.id === 2 ? "needs" : "idle"), (a, b) => (a === "needs" ? a : b));
  assert.deepEqual(rows.map((r) => [r.pane.id, r.ws, r.members.map((m) => m.id), r.activity]), [[1, 7, [2], "needs"]]);
});

test("a new room starts a mention on its own line", () => {
  assert.equal(withMention(""), "@");
  assert.equal(withMention("look at this \n"), "look at this\n@");
  assert.equal(withMention("", "owl"), "@owl ");
  assert.equal(withMention("check this", "owl"), "check this\n@owl ");
});

test("a mention ask is taken once, by its pane, and only while fresh", () => {
  askMention(3, 1000);
  assert.equal(takeMention(4, 1000), null);
  assert.equal(takeMention(3, 2000), "");
  assert.equal(takeMention(3, 2000), null);
  askMention(3, 1000);
  assert.equal(takeMention(3, 7000), null);
  askMention(3, 1000, "owl");
  assert.equal(takeMention(3, 1500), "owl");
});

test("the Rooms section shows only with a room, and Search can make one (#323)", () => {
  const side = readFileSync(new URL("../src/sidebar.tsx", import.meta.url), "utf8");
  assert.ok(side.includes("props.rooms && props.rooms.length > 0 && ("));
  assert.ok(!side.includes("No rooms yet"));
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /id: "new-room"[^\n]*label: "New room"[^\n]*run: \(\) => void newRoom\(\)/);
});

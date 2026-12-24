import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { BIRD_KINDS, birdFrame, FRAME_H, FRAME_W, moodSteps } from "../src/birds.ts";
import { profileOf } from "../src/mentions.ts";
import {
  birdOf,
  freeHandle,
  handoffLine,
  knownBird,
  mayLabel,
  MOOD_LABEL,
  mayOf,
  petFromSentence,
  petMood,
  petOf,
  pickerPets,
  templateForm,
  petsNeeding,
  threadPets,
} from "../src/pets.ts";
import { fieldsOf } from "../src/profiles.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("a pet's own bird wins, then its role, name or handle, then the daemon's hash", () => {
  assert.equal(birdOf({ handle: "x", name: "X", role: "Tester", bird: "crow" }), "crow");
  assert.equal(birdOf({ handle: "x", name: "X", role: "Code review" }), "owl");
  assert.equal(birdOf({ handle: "x", name: "QA bot" }), "woodpecker");
  assert.equal(birdOf({ handle: "sec-audit", name: "Fuse" }), "magpie");
  assert.equal(birdOf({ handle: "x", name: "X", role: "Writes docs" }), "parrot");
  assert.equal(birdOf({ handle: "x", name: "X", role: "Researcher" }), "crow");
  assert.equal(birdOf({ handle: "x", name: "X", role: "Quick jobs" }), "hummingbird");
  // An unknown bird name falls through to the rest.
  assert.equal(birdOf({ handle: "x", name: "X", role: "Reviewer", bird: "eagle" }), "owl");
  // The same FNV-1a vectors the daemon's tests pin.
  for (const [handle, bird] of [
    ["ada", "woodpecker"],
    ["kip", "robin"],
    ["fern", "sparrow"],
    ["pip", "pigeon"],
    ["bob", "hummingbird"],
    ["juno", "magpie"],
    ["orla", "parrot"],
    ["ari", "crow"],
  ]) {
    assert.equal(birdOf({ handle, name: handle }), bird, handle);
  }
  assert.equal(knownBird("owl"), "owl");
  assert.equal(knownBird("toString"), null);
  assert.equal(knownBird(3), null);
});

test("the daemon's bird and picture are read from a profile, other values dropped", () => {
  const p = profileOf({ handle: "seg", name: "Seg", role: "Reviewer", bird: "owl", picture: "abc123", avatar: 4 });
  assert.deepEqual(p, { handle: "seg", name: "Seg", avatar: null, role: "Reviewer", bird: "owl", picture: "abc123", provider: null });
  // The provider it runs on comes along for its mark.
  assert.equal(profileOf({ handle: "a", name: "A", provider: "codex" })!.provider, "codex");
  assert.equal(profileOf({ handle: "a", name: "A", provider: 1 })!.provider, null);
  assert.equal(petOf(p!).bird, "owl");
  assert.equal(petOf(profileOf({ handle: "ada", name: "Ada" })!).bird, "woodpecker");
});

test("a pet's state follows its thread: asleep, working, needs you, busy", () => {
  const base = { running: true, busy: false, pending: [] as unknown[] };
  assert.equal(petMood(null), "sleep");
  assert.equal(petMood({ ...base, running: false, busy: true }), "sleep");
  assert.equal(petMood(base), "sleep");
  assert.equal(petMood({ ...base, busy: true }), "work");
  assert.equal(petMood({ ...base, busy: true, pending: [{}] }), "need");
  assert.equal(petMood({ ...base, pending: [{}], limit: { reason: "x" } }), "need");
  assert.equal(petMood({ ...base, limit: { reason: "x" } }), "hot");
  assert.equal(petMood({ ...base, busy: true, queue: [{}] }), "hot");
  assert.equal(petMood({ ...base, busy: true, meters: { context_tokens: 85, context_window: 100 } }), "hot");
  assert.equal(petMood({ ...base, busy: true, continue_at: 90, meters: { context_tokens: 85, context_window: 100 } }), "work");
});

const pane = (id: number, parent: number | null, handle: string | null, agent: object = {}) => ({
  id,
  parent,
  agent: handle
    ? { running: true, busy: false, pending: [], profile: { handle, name: handle.toUpperCase(), role: null, bird: null }, ...agent }
    : { running: true, busy: false, pending: [], profile: null },
});

test("a thread's pets are its profile sessions, oldest first, each once", () => {
  const panes = [pane(1, null, null), pane(5, 1, "tester", { busy: true }), pane(3, 1, "reviewer", { pending: [{}] }), pane(7, 1, "tester"), pane(9, 2, "docs")];
  const pets = threadPets(panes, 1);
  assert.deepEqual(pets.map((p) => [p.pet.handle, p.pane, p.mood]), [["reviewer", 3, "need"], ["tester", 5, "work"]]);
  assert.equal(pets[0]!.pet.bird, "owl");
  assert.deepEqual(threadPets(panes, 4), []);
});

test("a pet waiting on the user is picked out for the thread's row", () => {
  const panes = [pane(1, null, null), pane(3, 1, "reviewer"), pane(5, 1, "tester", { pending: [{}] })];
  assert.deepEqual(petsNeeding(threadPets(panes, 1)).map((p) => p.pet.handle), ["tester"]);
  assert.deepEqual(petsNeeding(threadPets([pane(3, 1, "reviewer")], 1)), []);
  // The row's avatars put it first, so "+n" never hides it.
  assert.match(read("../src/pet-strip.tsx"), /list\.filter\(\(p\) => p\.mood === "need"\), \.\.\.list\.filter/);
});

test("the Add pet picker offers the pets not in the thread, filtered by name or handle", () => {
  const pets = ["reviewer", "tester", "docs"].map((h) => petOf({ handle: h, name: h === "docs" ? "Inky" : h }));
  assert.deepEqual(pickerPets(pets, ["tester"]).map((p) => p.handle), ["reviewer", "docs"]);
  assert.deepEqual(pickerPets(pets, [], "@ink").map((p) => p.handle), ["docs"]);
  assert.deepEqual(pickerPets(pets, ["reviewer", "tester", "docs"]), []);
});

test("the header strip and its picker are wired into the thread header and the phone", () => {
  const strip = read("../src/pet-strip.tsx");
  assert.match(strip, /label="Add pet"/);
  assert.match(strip, /Pets run on Claude or Codex\./);
  assert.match(strip, /pickerPets\(/);
  assert.match(strip, /onAdd\(pet\.handle\)/);
  const app = read("../src/App.tsx");
  assert.match(app, /<div className="wsbar">[^]*\{petStrip\}[^]*<\/div>/);
  assert.match(app, /onAdd=\{\(handle\) => askMention\(current\.id, Date\.now\(\), handle\)\}/);
  // Not for a pet's own pane, nor for Home.
  assert.match(app, /current\?\.agent && !current\.agent\.profile && !current\.agent\.home \? threadPets/);
  assert.match(read("../src/phone.tsx"), /props\.petStrip && <div className="ph-pets">/);
});

test("the picker opens out of the header instead of being clipped by it", () => {
  // Only the pills scroll; the menu button sits beside them, and the header bar
  // clips sideways only, so the menu can drop below it.
  const strip = read("../src/pet-strip.tsx");
  assert.match(strip, /<span className="pet-chips">[^]*<\/span>\s*<MenuButton/);
  const css = read("../src/styles.css");
  const rule = (sel: string) => css.match(new RegExp(`\\n${sel.replace(".", "\\.")} \\{([^}]*)\\}`))?.[1] ?? "";
  assert.match(rule(".pet-chips"), /overflow-x: auto/);
  assert.doesNotMatch(rule(".pet-strip"), /overflow/);
  assert.match(rule(".wsbar"), /overflow-x: clip;\s*overflow-y: visible/);
});

test("a pet in a list carries no state badge; one with a state does", () => {
  const rooms = read("../src/rooms.tsx");
  assert.match(rooms, /mood=\{mood \?\? "work"\}\s*plain=\{!mood\}/);
  assert.match(read("../src/pet-sprite.tsx"), /\{!plain && <span className=\{`pet-badge \$\{mood\}`\}>/);
});

test("the Pets page replaces Settings > Profiles and is a place of its own", () => {
  assert.doesNotMatch(read("../src/settings-dialog.tsx"), /ProfilesSettings|id: "profiles"/);
  assert.match(read("../src/sidebar.tsx"), /label="Pets"/);
  assert.match(read("../src/phone.tsx"), /id: "pets", label: "Pets"/);
  assert.match(read("../src/pets-page.tsx"), /Pets run on Claude or Codex/);
});

test("one sentence makes a pet from a bird or a job word, a model and read only", () => {
  assert.deepEqual(petFromSentence("a reviewer that checks diffs, opus, read only"), { bird: "owl", role: "Reviewer", model: "opus", readOnly: true });
  assert.deepEqual(petFromSentence("an owl on Sonnet"), { bird: "owl", role: "Reviewer", model: "sonnet", readOnly: false });
  assert.deepEqual(petFromSentence("a magpie that tests things"), { bird: "magpie", role: "Tester", model: "", readOnly: false });
  assert.deepEqual(petFromSentence("pigeons that only read"), { bird: "pigeon", role: "Helper", model: "", readOnly: true });
  assert.equal(petFromSentence("someone nice"), null);
});

test("templates fill the form, free a taken handle and keep what may be done", () => {
  const owl = templateForm("owl", ["reviewer"]);
  assert.equal(owl.handle, "reviewer-2");
  assert.equal(owl.bird, "owl");
  assert.equal(owl.role, "Reviewer");
  assert.equal(mayOf(fieldsOf(owl).tools), "read");
  assert.equal(fieldsOf(templateForm("woodpecker")).tools, undefined);
  assert.equal(freeHandle("a", ["a", "a-2"]), "a-3");
  assert.deepEqual(fieldsOf(owl).bird, "owl");
});

test("what a pet may do reads in words", () => {
  assert.equal(mayLabel(undefined), "Asks before changes");
  assert.equal(mayLabel(["Glob", "Read", "Grep"]), "Reads only");
  assert.equal(mayLabel([]), "No tools");
  assert.equal(mayLabel(["Read", "Edit"]), "Only Read, Edit");
});

test("a handover says who asked whom and how many turns are left", () => {
  assert.equal(handoffLine({ name: "Seg" }, { name: "Klack" }, 4), "Seg asked Klack. 4 turns left, then it waits for you.");
  assert.equal(handoffLine({ name: "Seg" }, { name: "Klack" }, 1), "Seg asked Klack. 1 turn left, then it waits for you.");
  assert.equal(handoffLine(null, { name: "Klack" }, 0), "Klack was asked. Last turn, then it waits for you.");
  assert.equal(handoffLine({ name: "Hoot" }, { name: "Tock" }, 2, true), "Hoot brought in Tock. 2 turns left, then it waits for you.");
  assert.equal(handoffLine(null, { name: "Tock" }, 2, true), "Tock was brought in. 2 turns left, then it waits for you.");
});

const PET_MOODS = ["sleep", "work", "need", "hot"] as const;

test("every bird draws in every state, each kind its own, inside the frame", () => {
  const stills = new Set<string>();
  for (const kind of BIRD_KINDS) {
    for (const mood of PET_MOODS) {
      for (let tick = 0; tick < moodSteps(mood); tick++) {
        const frame = birdFrame(kind, mood, tick);
        assert.equal(frame.length, FRAME_H);
        assert.ok(frame.every((row) => row.length === FRAME_W));
        const filled = frame.flat().filter(Boolean).length;
        assert.ok(filled > 60, `${kind} ${mood} ${tick}: ${filled} pixels`);
      }
      // Reduced motion: one frame, whatever the tick.
      assert.deepEqual(birdFrame(kind, mood, 3, true), birdFrame(kind, mood, 0, true));
    }
    stills.add(JSON.stringify(birdFrame(kind, "work", 0, true)));
    // The states look different from each other.
    const looks = new Set(PET_MOODS.map((m) => JSON.stringify(birdFrame(kind, m, 0, true))));
    assert.equal(looks.size, PET_MOODS.length, kind);
  }
  assert.equal(stills.size, BIRD_KINDS.length);
});

test("an animated state moves, and the sprite steps on one shared timer", () => {
  for (const mood of ["work", "hot"] as const) {
    assert.notDeepEqual(birdFrame("robin", mood, 0), birdFrame("robin", mood, 1));
  }
  const sprite = read("../src/pet-sprite.tsx");
  assert.match(sprite, /prefers-reduced-motion: reduce/);
  assert.match(sprite, /image-rendering|Math\.round\(scale \* ratio\)/);
  assert.equal(sprite.match(/setInterval\(/g)?.length, 1);
});

test("a resting pet reads asleep everywhere, not done or resting", () => {
  // The header chip says MOOD_LABEL; the helpers menu and the folded strip
  // take the same word for a pet, and so does the Pets card.
  assert.equal(MOOD_LABEL.sleep, "asleep");
  const look = read("../src/helper-strip.tsx");
  assert.match(look, /if \(meta\.agent\?\.profile && !failed && state !== "parked"\) \{\s*const mood = petMood\(meta\.agent\);\s*const word = MOOD_LABEL\[mood\]/);
  const page = read("../src/pets-page.tsx");
  assert.match(page, /Asleep in \$\{threads\.length\}/);
  assert.doesNotMatch(page, /Resting/);
});

test("on the phone the Pets title shows once, in the phone's own header", () => {
  assert.match(read("../src/phone.tsx"), /pets: "Pets"/);
  const css = read("../src/styles.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /\.phone \.pets-head h1,\s*\.phone \.pets > h1 \{\s*display: none;/);
  // The page keeps its own h1 for the wide layout.
  assert.match(read("../src/pets-page.tsx"), /<header className="pets-head">\s*<h1>Pets<\/h1>/);
});

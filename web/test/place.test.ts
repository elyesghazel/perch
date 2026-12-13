import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlace, placeHash, placeOf, viewsOf } from "../src/place.ts";

test("a place goes into the address bar and back", () => {
  for (const place of [{ view: "overview" }, { view: "home" }, { view: "usage" }, { view: "threads" }, { view: "thread", pane: 12 }] as const) {
    assert.deepEqual(parsePlace(placeHash(place)), place);
  }
  assert.equal(placeHash({ view: "thread", pane: 0 }), "#/thread/0");
});

test("pairing and notification links and junk are no place", () => {
  for (const hash of ["", "#", "#pair=ABCD-EFGH", "#open=3", "#/", "#/nope", "#/inbox/3", "#/thread/x", "#/thread/-1", "#/thread/1234567890123456"]) {
    assert.equal(parsePlace(hash), null, hash);
  }
});

test("the phone and the desktop name the same places", () => {
  assert.deepEqual(placeOf(false, "home", "panes", 4), { view: "thread", pane: 4 });
  assert.deepEqual(placeOf(true, "term", "panes", 4), { view: "thread", pane: 4 });
  assert.deepEqual(placeOf(true, "agents", "panes", 4), { view: "threads" });
  assert.deepEqual(placeOf(false, "agents", "home", 4), { view: "home" });
  assert.deepEqual(placeOf(true, "overview", "panes", 4), { view: "overview" });
  assert.deepEqual(placeOf(true, "term", "panes", null), { view: "threads" });
  assert.deepEqual(viewsOf({ view: "thread", pane: 4 }), { phone: "term", desk: "panes" });
  assert.deepEqual(viewsOf({ view: "threads" }), { phone: "agents", desk: "panes" });
  assert.deepEqual(viewsOf({ view: "usage" }), { phone: "usage", desk: "usage" });
});

test("an old Inbox link lands on Overview at Needs you (#314)", () => {
  assert.deepEqual(parsePlace("#/inbox"), { view: "overview", needs: true });
  assert.deepEqual(viewsOf(parsePlace("#/inbox")!), { phone: "overview", desk: "overview" });
  assert.equal(placeHash(parsePlace("#/inbox")!), "#/overview");
  assert.equal(parsePlace("#/inbox/3"), null);
  assert.equal(parsePlace("#/constructor"), null, "only the names it knows");
});

test("Overview has its own place again, and Home keeps its own", () => {
  assert.deepEqual(parsePlace("#/overview"), { view: "overview" });
  assert.equal(placeHash(parsePlace("#/overview")!), "#/overview");
  assert.deepEqual(parsePlace("#/home"), { view: "home" });
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlace, placeHash, placeOf, viewsOf } from "../src/place.ts";

test("a place goes into the address bar and back", () => {
  for (const place of [{ view: "inbox" }, { view: "overview" }, { view: "threads" }, { view: "thread", pane: 12 }] as const) {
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
  assert.deepEqual(placeOf(false, "overview", "panes", 4), { view: "thread", pane: 4 });
  assert.deepEqual(placeOf(true, "term", "panes", 4), { view: "thread", pane: 4 });
  assert.deepEqual(placeOf(true, "agents", "panes", 4), { view: "threads" });
  assert.deepEqual(placeOf(false, "agents", "inbox", 4), { view: "inbox" });
  assert.deepEqual(placeOf(true, "term", "panes", null), { view: "threads" });
  assert.deepEqual(viewsOf({ view: "thread", pane: 4 }), { phone: "term", desk: "panes" });
  assert.deepEqual(viewsOf({ view: "threads" }), { phone: "agents", desk: "panes" });
  assert.deepEqual(viewsOf({ view: "usage" }), { phone: "usage", desk: "usage" });
});

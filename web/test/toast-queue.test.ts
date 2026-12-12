import assert from "node:assert/strict";
import { test } from "node:test";
import { ERROR_MS, MAX_VISIBLE, OK_MS, type ToastClock, ToastQueue, defaultDuration } from "../src/ui/toast-queue.ts";

/** A clock the test moves by hand. */
function fakeClock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock: ToastClock = {
    now: () => now,
    setTimeout(run, ms) {
      const id = next++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
  };
  function advance(ms: number) {
    const until = now + ms;
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].run();
    }
    now = until;
  }
  return { clock, advance, pending: () => timers.size };
}

const titles = (q: ToastQueue) => q.visible().map((t) => t.title);

test("success leaves after 4 s and errors after 6 s", () => {
  const { clock, advance } = fakeClock();
  const q = new ToastQueue(clock);
  q.show({ tone: "ok", title: "Saved" });
  q.show({ tone: "bad", title: "Couldn't save" });
  advance(OK_MS - 1);
  assert.deepEqual(titles(q), ["Saved", "Couldn't save"]);
  advance(1);
  assert.deepEqual(titles(q), ["Couldn't save"]);
  advance(ERROR_MS - OK_MS);
  assert.deepEqual(titles(q), []);
});

test("hover pauses the countdown and resumes it with the time that was left", () => {
  const { clock, advance } = fakeClock();
  const q = new ToastQueue(clock);
  const id = q.show({ tone: "ok", title: "Copied" });
  advance(3000);
  q.pause(id);
  assert.equal(q.visible()[0].paused, true);
  assert.equal(q.visible()[0].left, 1000);
  advance(60_000);
  assert.deepEqual(titles(q), ["Copied"]);
  q.resume(id);
  advance(999);
  assert.deepEqual(titles(q), ["Copied"]);
  advance(1);
  assert.deepEqual(titles(q), []);
});

test("an error with an action stays until it is acted on or closed", () => {
  const { clock, advance, pending } = fakeClock();
  const q = new ToastQueue(clock);
  const id = q.show({ tone: "bad", title: "Couldn't send", actions: [{ label: "Try again", run: () => {} }] });
  assert.equal(q.visible()[0].duration, null);
  assert.equal(pending(), 0);
  advance(600_000);
  assert.deepEqual(titles(q), ["Couldn't send"]);
  q.dismiss(id);
  assert.deepEqual(titles(q), []);
  // A success with Undo still times out.
  assert.equal(defaultDuration("ok", 1), OK_MS);
  assert.equal(defaultDuration("bad", 0), ERROR_MS);
});

test("progress has no timeout and turns into success in place", () => {
  const { clock, advance } = fakeClock();
  const q = new ToastQueue(clock);
  const id = q.show({ tone: "work", title: "Installing…" });
  q.show({ tone: "info", title: "After" });
  advance(OK_MS - 1000);
  q.show({ tone: "info", title: "Later" });
  advance(1000);
  assert.deepEqual(titles(q), ["Installing…", "Later"]);
  advance(600_000);
  assert.deepEqual(titles(q), ["Installing…"]);
  const before = q.visible()[0].version;
  q.update(id, { tone: "ok", title: "Installed", body: "The mic works now." });
  const now = q.visible()[0];
  assert.equal(now.id, id);
  assert.equal(now.tone, "ok");
  assert.equal(now.body, "The mic works now.");
  assert.equal(now.duration, OK_MS);
  assert.ok(now.version > before, "the ring starts over");
  advance(OK_MS);
  assert.deepEqual(titles(q), []);
});

test("progress can turn into a sticky error with an action", () => {
  const { clock, advance } = fakeClock();
  const q = new ToastQueue(clock);
  const id = q.show({ tone: "work", title: "Installing…" });
  q.update(id, { tone: "bad", title: "Couldn't install", actions: [{ label: "Try again", run: () => {} }] });
  advance(600_000);
  assert.deepEqual(titles(q), ["Couldn't install"]);
});

test("a text-only update keeps the countdown running", () => {
  const { clock, advance } = fakeClock();
  const q = new ToastQueue(clock);
  const id = q.show({ tone: "ok", title: "Saved" });
  advance(3000);
  q.update(id, { body: "again" });
  advance(1000);
  assert.deepEqual(titles(q), []);
});

test("at most three show; the rest wait with their clock stopped", () => {
  const { clock, advance } = fakeClock();
  const q = new ToastQueue(clock);
  assert.equal(MAX_VISIBLE, 3);
  q.show({ tone: "bad", title: "one" });
  advance(2000);
  q.show({ tone: "ok", title: "two" });
  q.show({ tone: "ok", title: "three" });
  q.show({ tone: "ok", title: "four" });
  assert.deepEqual(titles(q), ["two", "three", "four"]);
  assert.equal(q.all().length, 4);
  // "one" had 4 s left when it was pushed out; it keeps them while it waits.
  advance(OK_MS);
  assert.deepEqual(titles(q), ["one"]);
  advance(ERROR_MS - 2000 - 1);
  assert.deepEqual(titles(q), ["one"]);
  advance(1);
  assert.deepEqual(titles(q), []);
});

test("showing the same id again replaces it and starts it over", () => {
  const { clock, advance } = fakeClock();
  const q = new ToastQueue(clock);
  q.show({ id: "saved", tone: "ok", title: "Settings saved" });
  q.show({ tone: "info", title: "Other" });
  advance(3000);
  q.show({ id: "saved", tone: "ok", title: "Settings saved" });
  assert.deepEqual(titles(q), ["Other", "Settings saved"]);
  advance(1000);
  assert.deepEqual(titles(q), ["Settings saved"]);
  advance(OK_MS - 1000);
  assert.deepEqual(titles(q), []);
});

test("opening the details pins a toast", () => {
  const { clock, advance } = fakeClock();
  const q = new ToastQueue(clock);
  const id = q.show({ tone: "bad", title: "Couldn't save", details: "raw" });
  advance(1000);
  q.pin(id);
  advance(600_000);
  assert.deepEqual(titles(q), ["Couldn't save"]);
});

test("listeners hear each change and the visible list is a new array", () => {
  const { clock } = fakeClock();
  const q = new ToastQueue(clock);
  let heard = 0;
  const off = q.subscribe(() => heard++);
  const before = q.visible();
  const id = q.show({ tone: "ok", title: "a" });
  assert.notEqual(q.visible(), before);
  q.dismiss(id);
  off();
  q.show({ tone: "ok", title: "b" });
  assert.equal(heard, 2);
});

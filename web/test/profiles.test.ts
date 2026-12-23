import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyForm, fieldsFrom, fieldsOf, formOf, HANDLE, handleFrom } from "../src/profiles.ts";

test("a handle is suggested from the name", () => {
  assert.equal(handleFrom("Code Reviewer"), "code-reviewer");
  assert.equal(handleFrom("  Zoë, 2nd!"), "zoe-2nd");
  assert.equal(handleFrom("42 things"), "things");
  assert.equal(handleFrom("***"), "");
  const long = handleFrom(`${"a".repeat(47)} b`);
  assert.ok(HANDLE.test(long) && !long.endsWith("-"));
});

test("empty optional fields are left out of the file", () => {
  const fields = fieldsOf({ ...emptyForm, handle: "a", name: " Ada ", instructions: "Help." });
  assert.deepEqual(JSON.parse(JSON.stringify(fields)), { name: "Ada", instructions: "Help." });
});

test("a tool limit is kept apart from no limit, also when empty", () => {
  const base = { ...emptyForm, name: "A", instructions: "i" };
  assert.deepEqual(fieldsOf({ ...base, limit: true, tools: "Read, Grep\n Glob" }).tools, ["Read", "Grep", "Glob"]);
  assert.deepEqual(fieldsOf({ ...base, limit: true }).tools, []);
  assert.equal(fieldsOf({ ...base, tools: "Read" }).tools, undefined);
  assert.equal(formOf("a", { name: "A", instructions: "i", tools: [] }).limit, true);
});

test("a stored profile fills the form and saves back the same", () => {
  const stored = { name: "A", avatar: "🦉", model: "haiku", instructions: "i\n", tools: ["Read"], memory: "m" };
  const read = fieldsFrom({ ok: true, profile: stored })!;
  assert.deepEqual(JSON.parse(JSON.stringify(fieldsOf(formOf("a", read)))), stored);
  // A pet's role and bird go round too.
  const pet = { ...stored, role: "Reviewer", bird: "owl" };
  assert.deepEqual(JSON.parse(JSON.stringify(fieldsOf(formOf("a", fieldsFrom({ ok: true, profile: pet })!)))), pet);
  assert.equal(fieldsFrom({ ok: false }), null);
});

test("a pet's provider goes round, and Claude, the default, saves no line", () => {
  const base = { ...emptyForm, name: "A", instructions: "i" };
  assert.equal(base.provider, "claude");
  assert.equal(fieldsOf(base).provider, undefined);
  assert.equal(fieldsOf({ ...base, provider: "codex" }).provider, "codex");
  const stored = { name: "A", provider: "codex", model: "gpt-6.2-sol", instructions: "i" };
  const read = fieldsFrom({ ok: true, profile: stored })!;
  assert.equal(formOf("a", read).provider, "codex");
  assert.deepEqual(JSON.parse(JSON.stringify(fieldsOf(formOf("a", read)))), stored);
  // Codex can't enforce a tool list: saving a Codex pet drops one.
  const listed = fieldsFrom({ ok: true, profile: { ...stored, tools: ["Read"] } })!;
  assert.equal(fieldsOf(formOf("a", listed)).tools, undefined);
  assert.deepEqual(fieldsOf({ ...formOf("a", listed), provider: "claude" }).tools, ["Read"]);
  assert.equal(formOf("a", { name: "A", instructions: "i" }).provider, "claude");
});

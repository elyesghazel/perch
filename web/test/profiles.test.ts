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

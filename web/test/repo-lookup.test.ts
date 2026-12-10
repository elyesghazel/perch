import assert from "node:assert/strict";
import test from "node:test";

import { checkLine, checkOf, shownSuggestions, suggestQuery, suggestionsOf, validRepo } from "../src/repo-lookup.ts";

test("only owner/name passes the repository pattern", () => {
  for (const ok of ["octo/demo", "a-b/c_d.e"]) assert.ok(validRepo(ok), ok);
  for (const bad of ["", "octo", "octo/", "/demo", "a/b/c", "-x/y", "octo/.git", "octo/de mo", "octo/a;b", `a/${"b".repeat(101)}`]) {
    assert.ok(!validRepo(bad), bad);
  }
});

test("typing is asked about only when it could be part of a name", () => {
  assert.equal(suggestQuery(" octo/de "), "octo/de");
  assert.equal(suggestQuery(""), "");
  assert.equal(suggestQuery("a b"), null);
  assert.equal(suggestQuery("x".repeat(101)), null);
});

test("a suggestions reply keeps well-formed names and flags only", () => {
  const got = suggestionsOf({
    ok: true,
    gh: "signed_out",
    repos: [
      { repo: "octo/demo", source: "remote", private: true, token: "secret" },
      { repo: "bad name/x", source: "github" },
      { repo: "octo/notes", source: "github", private: false },
    ],
  });
  assert.deepEqual(got, {
    gh: "signed_out",
    repos: [
      { repo: "octo/demo", source: "remote", private: true },
      { repo: "octo/notes", source: "github", private: false },
    ],
  });
  assert.equal(suggestionsOf({ ok: true }), null);
  assert.equal(suggestionsOf(null), null);
});

test("suggestions fit the typing and leave out a full match", () => {
  const all = suggestionsOf({ repos: [{ repo: "octo/demo", source: "remote" }, { repo: "octo/notes", source: "github" }, { repo: "acme/demo", source: "github" }] })!.repos;
  assert.deepEqual(shownSuggestions(all, "DEMO").map((s) => s.repo), ["octo/demo", "acme/demo"]);
  assert.deepEqual(shownSuggestions(all, "octo/demo").map((s) => s.repo), []);
  assert.equal(shownSuggestions(all, "", 2).length, 2);
});

test("a check is green when found and readable, red with its reason, neutral when not looked at", () => {
  const found = checkOf({ repo: "octo/demo", checked: true, found: true, readable: true, private: true });
  assert.deepEqual(checkLine(found!), { tone: "done", text: "Found, private, readable" });
  const missing = checkOf({ repo: "octo/typo", checked: true, found: false, readable: false, reason: "not found" });
  assert.deepEqual(checkLine(missing!), { tone: "bad", text: "not found" });
  const blind = checkOf({ repo: "octo/demo", checked: false, found: false, readable: false, reason: "gh is not signed in" });
  assert.deepEqual(checkLine(blind!), { tone: "pause", text: "gh is not signed in" });
  assert.equal(checkOf({ repo: "octo/demo" }), null);
});

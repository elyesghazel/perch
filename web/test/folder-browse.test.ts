import assert from "node:assert/strict";
import { test } from "node:test";
import { browseReply, covers, joinPath, listedDirs, listingOf, splitTyped, wanted } from "../src/folder-browse.ts";
import { folderChoices } from "../src/home-send.ts";

const listing = (names: string[], truncated = false) => ({
  path: "/srv",
  parent: "/",
  dirs: names.map((name) => ({ name, hidden: name.startsWith(".") })),
  truncated,
});

test("a typed full path splits into the folder to list and the name begun (#75)", () => {
  assert.deepEqual(splitTyped("/srv/ap"), { dir: "/srv/", prefix: "ap" });
  assert.deepEqual(splitTyped("/srv/"), { dir: "/srv/", prefix: "" });
  assert.deepEqual(splitTyped("/"), { dir: "/", prefix: "" });
  assert.deepEqual(splitTyped("  /a/b/c "), { dir: "/a/b/", prefix: "c" });
  assert.equal(splitTyped("srv"), null);
  assert.equal(splitTyped(""), null);
  assert.equal(wanted("~/x", false), null);
  assert.deepEqual(wanted("/home/e", true), { dir: "/home/", prefix: "e", hidden: true });
});

test("paths join without a doubled slash", () => {
  assert.equal(joinPath("/", "srv"), "/srv");
  assert.equal(joinPath("/srv/", "app"), "/srv/app");
  assert.equal(joinPath("/srv", "app"), "/srv/app");
});

test("a held listing covers a longer filter in the same folder, unless the daemon cut it off", () => {
  const asked = { dir: "/srv/", prefix: "a", hidden: false };
  assert.equal(covers({ asked, truncated: false }, { ...asked, prefix: "ap" }), true);
  assert.equal(covers({ asked, truncated: false }, { ...asked, prefix: "AP" }), true);
  assert.equal(covers({ asked, truncated: false }, { ...asked, prefix: "" }), false);
  assert.equal(covers({ asked, truncated: false }, { ...asked, prefix: "b" }), false);
  assert.equal(covers({ asked, truncated: false }, { ...asked, dir: "/tmp/", prefix: "a" }), false);
  assert.equal(covers({ asked, truncated: false }, { ...asked, hidden: true }), false);
  assert.equal(covers({ asked, truncated: true }, { ...asked, prefix: "ap" }), false);
  assert.equal(covers({ asked, truncated: true }, asked), true);
  assert.equal(covers(null, asked), false);
});

test("suggestions are the listed folders that match, as paths in the folder typed", () => {
  const asked = { dir: "/srv/", prefix: "", hidden: false };
  const have = { asked, listing: listing(["app", "Api", "notes", ".cache"]) };
  assert.deepEqual(
    listedDirs(have, "/srv/a", false).map((d) => d.path),
    ["/srv/app", "/srv/Api"],
  );
  assert.deepEqual(listedDirs(have, "/srv/", false).length, 4);
  // Another folder, or no path at all, has no suggestions from this listing.
  assert.deepEqual(listedDirs(have, "/tmp/a", false), []);
  assert.deepEqual(listedDirs(have, "srv", false), []);
  assert.deepEqual(listedDirs(null, "/srv/a", false), []);
  assert.equal(listedDirs(have, "/srv/", false).find((d) => d.path === "/srv/.cache")?.hidden, true);
});

test("the folder list puts recent folders first, then listed ones without repeats", () => {
  const recent = [{ path: "/srv/app", branch: "main" }];
  const listed = [
    { path: "/srv/app", hidden: false },
    { path: "/srv/api", hidden: false },
    { path: "/srv/", hidden: false },
  ];
  const out = folderChoices(recent, "/srv/a", true, listed);
  assert.deepEqual(
    out.map((c) => c.kind),
    ["path", "recent", "dir", "dir"],
  );
  assert.deepEqual(out.filter((c) => c.kind === "dir").map((c) => c.path), ["/srv/api", "/srv/"]);
  // The folder typed in full is not offered again as a listed one.
  assert.deepEqual(folderChoices([], "/srv/api", false, listed).filter((c) => c.kind === "dir").map((c) => c.path), ["/srv/app", "/srv/"]);
  // No listing, no change.
  assert.deepEqual(folderChoices(recent, "/srv/a", true).map((c) => c.kind), ["path", "recent"]);
});

test("the daemon's reply is read defensively", () => {
  const ok = listingOf({
    ok: true,
    path: "/srv",
    parent: "/",
    dirs: [{ name: "app", hidden: false }, { name: "a/b" }, { name: 5 }, null, { name: ".git", hidden: true }],
    truncated: true,
  });
  assert.deepEqual(ok, {
    path: "/srv",
    parent: "/",
    dirs: [
      { name: "app", hidden: false },
      { name: ".git", hidden: true },
    ],
    truncated: true,
  });
  assert.equal(listingOf({ path: "relative", dirs: [] }), null);
  assert.equal(listingOf({ path: "/", dirs: "no" }), null);
  assert.equal(listingOf(null), null);
  assert.equal(listingOf({ path: "/", parent: null, dirs: [] })?.parent, null);
});

test("a refusal from the daemon shows its own words, not an unreadable list", () => {
  // The daemon answers a failed listing inside Ok, like every request.
  assert.deepEqual(browseReply({ Ok: { ok: false, error: "too many folder listings running" } }), {
    error: "too many folder listings running",
  });
  assert.deepEqual(browseReply({ Ok: { ok: false } }), { error: "The server could not list the folder." });
  assert.deepEqual(browseReply({ Err: "not connected" }), { error: "not connected" });
  const good = browseReply({ Ok: { ok: true, ...listing(["app"]) } });
  assert.ok("listing" in good && good.listing.dirs[0].name === "app");
  // A root listing has no parent and may hold nothing.
  const root = browseReply({ Ok: { ok: true, path: "/", parent: null, dirs: [], truncated: false } });
  assert.ok("listing" in root && root.listing.parent === null);
  // What really is unreadable says what was wrong with it.
  const bad = (body: unknown) => {
    const r = browseReply({ Ok: body });
    return "error" in r ? r.error : "";
  };
  assert.match(bad(null), /not an object/);
  assert.match(bad({ dirs: [] }), /names no folder/);
  assert.match(bad({ path: "~/src", dirs: [] }), /"~\/src" is not a full path/);
  assert.match(bad({ path: "/srv" }), /no folder list/);
});

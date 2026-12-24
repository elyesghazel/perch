import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the reference page shows every component the kit exports", () => {
  const names = [...read("../src/ui/index.ts").matchAll(/export \{([^}]*)\}/g)]
    .flatMap(([, list]) => list.split(","))
    .map((n) => n.trim())
    .filter((n) => /^[A-Z][a-z]/.test(n) && !n.endsWith("Context"));
  const page = read("../src/ui/kit-page.tsx");
  assert.ok(names.length > 25);
  assert.deepEqual(names.filter((n) => !new RegExp(`<${n}\\b`).test(page)), []);
});

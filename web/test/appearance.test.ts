import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_APPEARANCE, exportAppearance, importAppearance } from "../src/appearance.ts";

test("appearance JSON round-trips both modes and responsive font defaults", () => {
  const appearance = { ...DEFAULT_APPEARANCE, mode: "light", theme: "high_contrast", chat_size: 18 } as const;
  assert.deepEqual(importAppearance(exportAppearance(appearance)), appearance);
  assert.deepEqual(importAppearance(exportAppearance(DEFAULT_APPEARANCE)), DEFAULT_APPEARANCE);
});

test("appearance JSON rejects unsupported versions, sizes and extra configuration", () => {
  const invalid = [
    null,
    { version: 2, appearance: DEFAULT_APPEARANCE },
    { version: 1, appearance: { ...DEFAULT_APPEARANCE, theme: "url(https://example.test/)" } },
    { version: 1, appearance: { ...DEFAULT_APPEARANCE, css: "body { display: none; }" } },
    { version: 1, appearance: { ...DEFAULT_APPEARANCE, terminal_size: 29 } },
    { version: 1, appearance: { ...DEFAULT_APPEARANCE, chat_size: 16.5 } },
    { version: 1, appearance: { ...DEFAULT_APPEARANCE, chat_size: "18" } },
  ];
  for (const file of invalid) assert.equal(importAppearance(JSON.stringify(file)), null);
  assert.equal(importAppearance("{"), null);
});

import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_APPEARANCE, exportAppearance, importAppearance, readAppearance } from "../src/appearance.ts";
import { THEMES } from "../src/themes.ts";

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

test("every theme survives export and import", () => {
  for (const { id } of THEMES) {
    const appearance = { ...DEFAULT_APPEARANCE, mode: "dark", theme: id } as const;
    assert.deepEqual(importAppearance(exportAppearance(appearance)), appearance, id);
  }
});

test("a theme from a newer client shows as Perch and keeps the rest; files stay strict", () => {
  const newer = { mode: "light", theme: "solarized_osaka", chat_size: 16, terminal_size: null };
  assert.deepEqual(readAppearance(newer), { ...newer, theme: "perch" });
  assert.equal(importAppearance(JSON.stringify({ version: 1, appearance: newer })), null);
  for (const theme of [7, null, "", "Perch", "url(x)", "a".repeat(40)]) {
    assert.equal(readAppearance({ ...newer, theme }), null, String(theme));
  }
});

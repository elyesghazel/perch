import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TERM_THEMES } from "../src/term-themes.ts";
import { darkOnly, drawsLight, isColorTheme, THEMES, variantsLabel } from "../src/themes.ts";

const css = readFileSync(new URL("../src/ui/tokens.css", import.meta.url), "utf8");

function token(theme: string, scheme: string, name: string): string | undefined {
  const at = css.indexOf(`[data-theme="${theme}"][data-color-scheme="${scheme}"] {`);
  if (at < 0) return undefined;
  const body = css.slice(at, css.indexOf("}", at));
  return new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(body)?.[1];
}

test("the theme list knows its ids and which have no light variant", () => {
  assert.ok(isColorTheme("rose_pine") && isColorTheme("perch"));
  assert.ok(!isColorTheme("rose-pine") && !isColorTheme(undefined));
  assert.deepEqual(THEMES.filter((t) => darkOnly(t.id)).map((t) => t.id), ["nord"]);
  assert.equal(drawsLight("nord", true), false);
  assert.equal(drawsLight("dracula", true), true);
  assert.equal(drawsLight("dracula", false), false);
  assert.equal(variantsLabel("catppuccin"), "Mocha and Latte");
  assert.equal(variantsLabel("nord"), "Dark only");
  assert.equal(variantsLabel("gruvbox"), "Dark and light");
});

test("every app theme variant has CSS, a terminal and no stray light variant", () => {
  for (const t of THEMES) {
    if (t.id === "perch" || t.id === "high_contrast") continue;
    const term = TERM_THEMES[t.id];
    for (const scheme of ["dark", "light"] as const) {
      const has = scheme === "dark" || t.light !== null;
      assert.equal(token(t.id, scheme, "canvas") !== undefined, has, `${t.id} ${scheme} CSS`);
      assert.equal(term[scheme] !== undefined, has, `${t.id} ${scheme} terminal`);
      if (!has) continue;
      const it = term[scheme]!;
      // The terminal sits on the theme's inset surface, like perch's own.
      assert.equal(it.background, token(t.id, scheme, "inset"), `${t.id} ${scheme} background`);
      const colours = [
        it.foreground, it.cursor, it.selectionBackground,
        it.black, it.red, it.green, it.yellow, it.blue, it.magenta, it.cyan, it.white,
        it.brightBlack, it.brightRed, it.brightGreen, it.brightYellow, it.brightBlue, it.brightMagenta, it.brightCyan, it.brightWhite,
      ];
      for (const c of colours) assert.match(c ?? "", /^#[0-9a-f]{6}$/, `${t.id} ${scheme}`);
    }
  }
});

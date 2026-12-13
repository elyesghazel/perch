import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyCodeStyle, CODE_THEMES, codeThemeFor, DEFAULT_CODE_STYLE, readCodeStyle } from "../src/code-style.ts";
import { THEMES } from "../src/themes.ts";

test("a stored code style keeps known values and drops the rest", () => {
  assert.deepEqual(readCodeStyle({ theme: "github", wrap: true, size: 14 }), { theme: "github", wrap: true, size: 14 });
  for (const bad of [null, "github", [], { theme: "url(x)", wrap: "yes", size: 14.5 }, { size: 9 }, { size: 19 }]) {
    assert.deepEqual(readCodeStyle(bad), DEFAULT_CODE_STYLE);
  }
});

test("applying a code style sets and clears the page's attributes", () => {
  const props = new Map<string, string>();
  const root = {
    dataset: {} as Record<string, string>,
    style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k) },
  } as unknown as HTMLElement;
  applyCodeStyle({ theme: "one", wrap: true, size: 15 }, root);
  assert.deepEqual({ ...root.dataset }, { codeTheme: "one", codeWrap: "" });
  assert.equal(props.get("--code-fs"), "calc(15px * var(--zoom))");
  applyCodeStyle(DEFAULT_CODE_STYLE, root);
  assert.deepEqual({ ...root.dataset }, {});
  assert.equal(props.size, 0);
});

test("every code theme has a dark and a light palette with all colours", () => {
  const css = readFileSync(new URL("../src/ui/tokens.css", import.meta.url), "utf8");
  const kinds = ["comment", "keyword", "string", "number", "type", "fn", "prop", "var"];
  const ids = new Set<string>([...CODE_THEMES.map((t) => t.id), ...THEMES.map((t) => t.code)]);
  for (const id of [...ids].filter((t) => t !== "perch" && t !== "app")) {
    // A dark-only app theme's code palette is dark only too.
    const darkOnly = THEMES.some((t) => t.code === id && t.light === null);
    const selectors = [`:root[data-code-theme="${id}"] {`, ...(darkOnly ? [] : [`:root[data-code-theme="${id}"][data-color-scheme="light"] {`])];
    for (const selector of selectors) {
      const at = css.indexOf(selector);
      assert.ok(at >= 0, `${selector} is missing`);
      const block = css.slice(at, css.indexOf("}", at));
      for (const kind of kinds) assert.match(block, new RegExp(`--hl-${kind}: #[0-9a-f]{6};`), `${id}: --hl-${kind}`);
    }
  }
});

test("match app theme follows the page's theme and stays off by default", () => {
  assert.equal(DEFAULT_CODE_STYLE.theme, "perch");
  assert.deepEqual(readCodeStyle({ theme: "app" }).theme, "app");
  const root = {
    dataset: { theme: "gruvbox" } as Record<string, string>,
    style: { setProperty() {}, removeProperty() {} },
  } as unknown as HTMLElement;
  const app = { theme: "app", wrap: false, size: null } as const;
  applyCodeStyle(app, root);
  assert.equal(root.dataset.codeTheme, "gruvbox");
  root.dataset.theme = "catppuccin";
  applyCodeStyle(app, root);
  assert.equal(root.dataset.codeTheme, "catppuccin");
  for (const theme of ["perch", "high_contrast", "something_newer"]) {
    root.dataset.theme = theme;
    applyCodeStyle(app, root);
    assert.equal(root.dataset.codeTheme, undefined, theme);
  }
  assert.equal(codeThemeFor("one"), "one");
  assert.equal(codeThemeFor("nord"), "nord");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

// Every screen is built from the kit in src/ui/ (#109): nothing outside it
// makes its own button, or restyles the kit's button classes by hand.
const root = new URL("../src/", import.meta.url);
const screens = readdirSync(root, { recursive: true, encoding: "utf8" })
  .map((f) => f.replaceAll("\\", "/"))
  .filter((f) => /\.tsx?$/.test(f) && !f.startsWith("ui/"));

function offenders(pattern: RegExp): string[] {
  return screens.flatMap((f) =>
    readFileSync(new URL(f, root), "utf8")
      .split("\n")
      .flatMap((line, i) => (pattern.test(line) ? [`${f}:${i + 1}: ${line.trim()}`] : [])),
  );
}

test("the lint reads the screens", () => {
  assert.ok(screens.includes("palette.tsx") && screens.length > 40, `found ${screens.length}`);
});

test("no screen has a raw <button>", () => {
  assert.deepEqual(offenders(/<button(\s|>|$)|createElement\(\s*["'`]button/), []);
});

test("no screen has a raw <select>", () => {
  // A native select is drawn by the platform and clips its value in WebKitGTK (#125).
  assert.deepEqual(offenders(/<select(\s|>|$)|createElement\(\s*["'`]select/), []);
});

test("button, icon button and chip styles come from the kit's components", () => {
  // className="button …", className={`icon-btn …`} and the like.
  assert.deepEqual(offenders(/className=(\{\s*)?["'`]([^"'`]*\s)?(button|icon-btn|chip|a-switch)(\s[^"'`]*)?["'`$]/), []);
});

// Sizes, corners and colours come from ui/tokens.css (#141): a raw value in a
// stylesheet is a second opinion on the design. Rules are read declaration by
// declaration, with data: URIs left out.
const sheets = ["styles.css", ...readdirSync(new URL("ui/", root)).filter((f) => f.endsWith(".css")).map((f) => `ui/${f}`)]
  .filter((f) => f !== "ui/tokens.css");

function declarations(): { at: string; prop: string; value: string; rule: string }[] {
  const out: { at: string; prop: string; value: string; rule: string }[] = [];
  for (const f of sheets) {
    const text = readFileSync(new URL(f, root), "utf8").replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
    const ruleRe = /([^{}]*)\{([^{}]*)\}/g;
    for (let m; (m = ruleRe.exec(text)); ) {
      const body = m[2];
      const line = text.slice(0, m.index + m[1].length).split("\n").length;
      for (const d of body.split(";")) {
        const i = d.indexOf(":");
        if (i < 0) continue;
        const prop = d.slice(0, i).trim();
        const value = d.slice(i + 1).replace(/url\([^)]*\)/g, "url()").trim();
        if (prop.startsWith("--")) continue;
        out.push({ at: `${f}:${line} ${m[1].trim().split("\n").at(-1)}`, prop, value, rule: body });
      }
    }
  }
  return out;
}

test("corner radii come from the radius tokens", () => {
  const ok = /^(?:(?:var\(--r(?:-[a-z]+)?\)|0|50%|inherit)\s*)+$/;
  assert.deepEqual(
    declarations().filter((d) => /^border(-[a-z]+)*-radius$/.test(d.prop) && !ok.test(d.value)).map((d) => `${d.at}: ${d.prop}: ${d.value}`),
    [],
  );
});

test("circles and capsules keep round corners where corners are continuous", () => {
  assert.deepEqual(
    declarations()
      .filter((d) => /^border(-[a-z]+)*-radius$/.test(d.prop) && /50%|var\(--r-pill\)/.test(d.value) && !/corner-shape:\s*round/.test(d.rule))
      .map((d) => d.at),
    [],
  );
});

test("font sizes come from the type scale", () => {
  const size = String.raw`var\(--(?:t-[a-z0-9]+|fs(?:-s)?|chat-font-size)\)`;
  const ok = new RegExp(String.raw`^(?:${size}|inherit|1em|100%|max\(var\(--t-input\), (?:1em|${size})\)|calc\(${size} \* (?:[0-9.]+|var\(--zoom\))\))(?: !important)?$`);
  assert.deepEqual(
    declarations().filter((d) => d.prop === "font-size" && !ok.test(d.value)).map((d) => `${d.at}: ${d.value}`),
    [],
  );
});

test("colours come from the colour tokens", () => {
  const raw = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab|lch)\(/i;
  assert.deepEqual(
    declarations().filter((d) => raw.test(d.value)).map((d) => `${d.at}: ${d.prop}: ${d.value}`),
    [],
  );
});

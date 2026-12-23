import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { THEMES } from "../src/themes.ts";

// Text colours pass WCAG AA (4.5:1, small text) on every surface of the dark
// and light themes (#247): each opaque surface on its own and under every
// tint a row, field, button or status can lay over it. Run with
// CONTRAST_TABLE=1 to print the worst case per text colour.
const css = readFileSync(new URL("../src/ui/tokens.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function block(selector: string): Record<string, string> {
  const at = css.indexOf(selector);
  assert.ok(at >= 0, `no ${selector} in tokens.css`);
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  return Object.fromEntries([...body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]));
}

type Rgba = [number, number, number, number];
function parse(value: string): Rgba {
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1) as Rgba;
  const rgba = value.match(/^rgba?\(([^)]+)\)$/);
  assert.ok(rgba, `not a colour: ${value}`);
  const [r, g, b, a = "1"] = rgba[1].split(",").map((s) => s.trim());
  return [+r, +g, +b, +a];
}
function over(top: Rgba, base: Rgba): Rgba {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i] * a + base[i] * (1 - a)).concat(1) as Rgba;
}
function luminance([r, g, b]: Rgba): number {
  const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function ratio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES = ["--canvas", "--chrome", "--raised", "--raised-2", "--float", "--card", "--inset"];
// --work-soft is left out: it only ever sits under --work text (a badge, a pill).
const TINTS = ["--hover", "--sel", "--field", "--field-hover", "--btn-2", "--need-soft", "--bad-soft", "--ok-soft"];
const TEXTS = ["--text", "--text-2", "--text-3"];

const dark = block(':root,\n[data-color-scheme="dark"]');
const themes: [string, Record<string, string>][] = [
  ["dark", dark],
  ["light", { ...dark, ...block(':root[data-color-scheme="light"]') }],
];

/** Every (text, ground) pair of a theme, with its ratio. */
function pairs(tokens: Record<string, string>) {
  const out: { text: string; ground: string; ratio: number }[] = [];
  for (const s of SURFACES) {
    const base = parse(tokens[s]);
    const grounds: [string, Rgba][] = [[s, base], ...TINTS.map((t): [string, Rgba] => [`${t} on ${s}`, over(parse(tokens[t]), base)])];
    for (const text of TEXTS) {
      for (const [ground, colour] of grounds) out.push({ text, ground, ratio: ratio(parse(tokens[text]), colour) });
    }
  }
  return out;
}

for (const [name, tokens] of themes) {
  test(`${name}: text colours pass AA on every surface`, () => {
    const all = pairs(tokens);
    if (process.env.CONTRAST_TABLE) {
      for (const text of TEXTS) {
        const mine = all.filter((p) => p.text === text);
        const worst = mine.reduce((a, b) => (b.ratio < a.ratio ? b : a));
        const plain = mine.filter((p) => SURFACES.includes(p.ground)).map((p) => `${p.ground.slice(2)} ${p.ratio.toFixed(2)}`);
        process.stderr.write(`${name} ${text} ${tokens[text]}: worst ${worst.ratio.toFixed(2)} (${worst.ground}); ${plain.join(", ")}\n`);
      }
    }
    const failing = all.filter((p) => p.ratio < 4.5).map((p) => `${p.text} on ${p.ground}: ${p.ratio.toFixed(2)}`);
    assert.deepEqual(failing, []);
  });
}

// The app themes (themes.ts) keep their schemes' own colours, so they are held
// to what those can reach: body text passes AA on every surface and under
// every tint; muted text passes AA on every surface and 3:1 under a tint;
// text on a solid fill (primary button, "needs you" and error badges) passes
// AA; state colours and the focus ring reach 3:1 on the canvas. What a scheme
// cannot reach with its own colours is listed in SHORT with the floor it
// does reach, so it stays known and cannot get worse.
const REQUIRED = [
  "--canvas", "--chrome", "--raised", "--raised-2", "--float", "--inset", "--inset-on-card", "--card",
  "--text", "--text-2", "--text-3", "--focus", "--btn", "--btn-ink",
  "--need", "--need-soft", "--need-line", "--need-ink", "--work", "--work-soft",
  "--ok", "--ok-soft", "--bad", "--bad-soft", "--bad-ink",
];
const SHORT: Record<string, number> = {
  // Latte's peach, its warm accent, is light: "needs you" on the canvas and
  // the canvas on it reach 2.6:1.
  "catppuccin light ink": 2.6,
  "catppuccin light state": 2.6,
  // Day is a low-contrast scheme: its text blue reaches 4.5:1 only on the
  // bare canvas, its button blue 3.1:1.
  "tokyo_night light body": 3,
  "tokyo_night light muted": 3.5,
  "tokyo_night light ink": 3.1,
  // Error and "needs you" fills in Dawn, Solarized and Nord: their reds and
  // orange sit between dark and light text.
  "rose_pine light ink": 4,
  "solarized dark ink": 4.2,
  "solarized light ink": 4.2,
  "nord dark ink": 3.5,
  // Solarized's green on its light canvas.
  "solarized light state": 2.9,
};

const appThemes = THEMES.filter((t) => t.id !== "perch" && t.id !== "high_contrast").flatMap((t) =>
  (t.light === null ? ["dark"] : ["dark", "light"]).map((scheme) => {
    const own = block(`[data-theme="${t.id}"][data-color-scheme="${scheme}"]`);
    const base = scheme === "dark" ? dark : themes[1][1];
    return { name: `${t.id} ${scheme}`, own, tokens: { ...base, ...own } };
  }),
);

test("every app theme variant sets every required token", () => {
  assert.equal(appThemes.length, 17);
  for (const { name, own } of appThemes) {
    assert.deepEqual(REQUIRED.filter((k) => !(k in own)), [], name);
  }
});

// Carbon is perch's own greys, so it is held to its standard.
for (const { name, tokens } of appThemes.filter((t) => /^carbon /.test(t.name))) {
  test(`${name}: every text level passes AA on every surface and tint`, () => {
    assert.deepEqual(pairs(tokens).filter((p) => p.ratio < 4.5).map((p) => `${p.text} on ${p.ground}: ${p.ratio.toFixed(2)}`), []);
    const on = (k: string) => ratio(parse(tokens[k]), parse(tokens["--canvas"]));
    assert.deepEqual(["--need", "--work", "--ok", "--bad"].filter((k) => on(k) < 4.5), []);
  });
}

function checks(tokens: Record<string, string>) {
  const all = pairs(tokens);
  const min = (list: { ratio: number }[]) => Math.min(...list.map((p) => p.ratio));
  const muted = all.filter((p) => p.text !== "--text");
  const on = (fg: string, bg: string) => ratio(parse(tokens[fg]), parse(tokens[bg]));
  return {
    body: [min(all.filter((p) => p.text === "--text")), 4.5],
    muted: [min(muted.filter((p) => SURFACES.includes(p.ground))), 4.5],
    "muted tinted": [min(muted), 3],
    ink: [Math.min(on("--btn-ink", "--btn"), on("--need-ink", "--need"), on("--bad-ink", "--bad")), 4.5],
    state: [Math.min(...["--need", "--work", "--ok", "--bad", "--focus"].map((k) => on(k, "--canvas"))), 3],
  } as Record<string, [number, number]>;
}

for (const { name, tokens } of appThemes) {
  test(`${name}: text and state colours reach their contrast`, () => {
    const failing: string[] = [];
    for (const [check, [got, want]] of Object.entries(checks(tokens))) {
      const key = `${name} ${check}`;
      if (process.env.CONTRAST_TABLE) process.stderr.write(`${key}: ${got.toFixed(2)} (want ${want})\n`);
      const floor = SHORT[key];
      if (floor === undefined ? got < want : got < floor || got >= want) failing.push(`${key}: ${got.toFixed(2)}`);
    }
    assert.deepEqual(failing, []);
  });
}

// Marks that are not text pass 3:1 (WCAG 1.4.11) in light, where the
// Automations redesign draws them: chip, field and segmented edges, the amber
// edge of what waits on you, and the status rings' tracks and arcs. Amber text
// on its own tint passes 4.5:1.
test("light: control edges, rings and amber pass AA", () => {
  const t = themes[1][1];
  const c = (k: string) => parse(t[k]);
  const card = c("--card");
  const checks: [string, number, number][] = [
    ["--ctl-edge on --canvas", ratio(c("--ctl-edge"), c("--canvas")), 3],
    ["--ctl-edge on --card", ratio(c("--ctl-edge"), card), 3],
    ["--ctl-edge on --float", ratio(c("--ctl-edge"), c("--float")), 3],
    ["--ctl-edge on --field over --card", ratio(c("--ctl-edge"), over(c("--field"), card)), 3],
    ["--need-line on --card", ratio(c("--need-line"), card), 3],
    ["--need-line on --need-soft over --card", ratio(c("--need-line"), over(c("--need-soft"), card)), 3],
    ["--need on --need-soft over --card", ratio(c("--need"), over(c("--need-soft"), card)), 4.5],
    ["--need on --chrome", ratio(c("--need"), c("--chrome")), 4.5],
    ["--ring-track on --card", ratio(c("--ring-track"), card), 3],
    ["--ok on --card", ratio(c("--ok"), card), 3],
    ["--work on --card", ratio(c("--work"), card), 3],
    ["--bad on --card", ratio(c("--bad"), card), 3],
  ];
  assert.deepEqual(checks.filter(([, r, min]) => r < min).map(([k, r]) => `${k}: ${r.toFixed(2)}`), []);
});

test("dark: status rings and amber pass AA on cards", () => {
  const t = themes[0][1];
  const c = (k: string) => parse(t[k]);
  const card = c("--card");
  const checks: [string, number, number][] = [
    ["--need on --need-soft over --card", ratio(c("--need"), over(c("--need-soft"), card)), 4.5],
    ["--ok on --card", ratio(c("--ok"), card), 3],
    ["--work on --card", ratio(c("--work"), card), 3],
    ["--bad on --card", ratio(c("--bad"), card), 3],
  ];
  assert.deepEqual(checks.filter(([, r, min]) => r < min).map(([k, r]) => `${k}: ${r.toFixed(2)}`), []);
});

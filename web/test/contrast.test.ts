import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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

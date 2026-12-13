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

test("no screen has a raw <input>, <textarea> or <progress>", () => {
  // Fields, checks, sliders and bars come from the kit: Input (bare inside a
  // box the screen draws), Textarea, Checkbox, Toggle, Slider, ProgressBar.
  // Exceptions: comments, and the terminal's own hidden helper textarea.
  const raw = offenders(/<(input|textarea|progress)(\s|>|$)|createElement\(\s*["'`](input|textarea|progress)/);
  assert.deepEqual(raw.filter((l) => !/^terminal\.ts:/.test(l) && !/^[^:]+:\d+: \/\//.test(l)), []);
});

test("no screen has a raw <details> or <summary>", () => {
  // A fold is the kit's Disclosure, or an ActivityRow in a thread (#141).
  assert.deepEqual(offenders(/<(details|summary)(\s|>|$)|createElement\(\s*["'`](details|summary)/).filter((l) => !/^[^:]+:\d+: \/\//.test(l)), []);
});

test("button, icon button and chip styles come from the kit's components", () => {
  // className="button …", className={`icon-btn …`} and the like.
  assert.deepEqual(offenders(/className=(\{\s*)?["'`]([^"'`]*\s)?(button|icon-btn|chip|a-switch)(\s[^"'`]*)?["'`$]/), []);
});

test("popovers and menus come from the kit's components", () => {
  // Popover, Menu, MenuItem, MenuLabel, MenuHead, MenuNote and MenuSeparator
  // draw the panel, its rows, heads and notes (#141); a screen adds only its
  // own placement class.
  assert.deepEqual(offenders(/className=.*["'`\s]pop(-(o|h|sep|f|in|t))?(?=["'`\s$])/), []);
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
  const size = String.raw`var\(--(?:t-[a-z0-9]+|fs(?:-s|-read)?|chat-font-size)\)`;
  const ok = new RegExp(String.raw`^(?:${size}|inherit|1em|100%|max\(var\(--t-input\), (?:1em|${size})\)|calc\(${size} \* (?:[0-9.]+|var\(--zoom\))\))(?: !important)?$`);
  assert.deepEqual(
    declarations().filter((d) => d.prop === "font-size" && !ok.test(d.value)).map((d) => `${d.at}: ${d.value}`),
    [],
  );
});

test("font weights come from the weight tokens", () => {
  // --w-body is lighter on light themes than on dark ones (#247): a literal
  // weight would not follow it.
  const ok = /^(?:var\(--w-(?:body|m|h)\)|inherit)$/;
  assert.deepEqual(
    declarations().filter((d) => d.prop === "font-weight" && !ok.test(d.value)).map((d) => `${d.at}: ${d.value}`),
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

// A control drawn from a bare element or Pressable gets its spacing (the gap
// between an icon and its label, #151) only from its own rule. a247518 dropped
// rules that `.tbtn` and `.mode-chip` still used, and nothing noticed: every
// class list on such an element must name at least one class with a rule.
// Kit components (Button, Chip, Dialog...) bring their own class, so a class
// passed to them may be a hook only.
const allSheets = readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".css"))
  .map((f) => readFileSync(new URL(f, root), "utf8"));
// Rules written in a component's own <style> string count too (the kit page).
const inline = screens.concat(readdirSync(new URL("ui/", root)).map((f) => `ui/${f}`))
  .filter((f) => f.endsWith(".tsx"))
  .map((f) => readFileSync(new URL(f, root), "utf8"));
const styled = new Set<string>();
for (const text of [...allSheets, ...inline]) {
  for (const m of text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]*)\{[^{}]*\}/g)) {
    for (const c of m[1].matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) styled.add(c[1]);
  }
}

/** The class lists of bare elements and Pressables, as written in the source. */
function classLists(): { at: string; classes: string[] }[] {
  const out: { at: string; classes: string[] }[] = [];
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).map((f) => f.replaceAll("\\", "/")).filter((f) => f.endsWith(".tsx"));
  for (const f of files) {
    const src = readFileSync(new URL(f, root), "utf8");
    for (const m of src.matchAll(/<([A-Za-z][\w.]*)\s(?:[^<]*?\s)?className=/g)) {
      const tag = m[1];
      if (/^[A-Z]/.test(tag) && tag !== "Pressable") continue;
      let at = m.index + m[0].length;
      let value: string;
      if (src[at] === '"') value = src.slice(at + 1, src.indexOf('"', at + 1));
      else if (src[at] === "{") {
        let depth = 0;
        const from = at;
        for (; at < src.length; at++) {
          if (src[at] === "{") depth++;
          else if (src[at] === "}" && --depth === 0) break;
        }
        value = src.slice(from + 1, at);
      } else continue;
      // Words in string literals; `${…}` and expressions are left out.
      const strings = src[m.index + m[0].length] === '"' ? [value] : [...value.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)].map((s) => s[1] ?? s[2] ?? s[3]);
      const classes = strings.flatMap((s) => s.replace(/[\w-]*\$\{[^}]*\}\S*/g, " ").split(/\s+/)).filter((c) => /^[a-z][\w-]*$/.test(c));
      if (!classes.length) continue;
      out.push({ at: `${f}:${src.slice(0, m.index).split("\n").length} <${tag} className="${classes.join(" ")}">`, classes });
    }
  }
  return out;
}

// Hooks that need no rule of their own: wrappers that only group settings
// rows, meter parts drawn by `.meters > span`, text that takes its card's look,
// and the kit page's root.
const plainWrappers = new Set([
  "memory-settings", "shortcut-settings", "tray-set",
  "m-time", "m-turn", "m-size", "m-at", "m-sum", "m-cost",
  "permission-desc", "kit-page",
]);

test("the class lint reads the class lists", () => {
  const lists = classLists();
  assert.ok(lists.length > 500, `found ${lists.length}`);
  assert.ok(lists.some((l) => l.at.includes("<Pressable")));
});

test("every bare element or Pressable with a class has a rule for it", () => {
  assert.deepEqual(
    classLists()
      .filter((l) => !l.classes.some((c) => styled.has(c) || plainWrappers.has(c)))
      .map((l) => l.at),
    [],
  );
});

// A Pressable is the bare press: a row, a tab, text. Once a screen's rule
// gives it a fill, an outline, corners or a control's height it has drawn its
// own control (#141), and the kit has one for that: Button, IconButton, Chip,
// RowButton, KeyButton, Swatch, Segmented, SideAction... A screen's rule may
// still lay a Pressable out (grid, gap, margin, the colour of its text).
const chrome = /^(?:background(?:-color)?|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-(?:width|color|style))?|border(?:-[a-z]+)*-radius|(?:min-)?height)$/;
// Pressables that are not controls, for which the kit has nothing: whole
// areas of a row or a header that open what they belong to.
const notControls = new Set([
  "auto-row-main", // the body of an automation's row
  "au-card-t", // an automation card's name and sentence, opens its runs
  "au-line-main", // the body of an automation's row in the dense list
  "au-ex-row", // an example sentence on the empty Automations page
  "sheet-row-main", // the body of a row in the phone's sub-agent sheet
  "pane-tab-main", // the body of a pane's tab, beside its close button
  "ph-up", // the phone header's title, back to the parent thread
  "ph-switch", // the phone header's title, opens the sub-agent sheet
  "dp-l", // a line of a diff, pressed to comment on it
]);
const kitClasses = new Set(
  readdirSync(new URL("ui/", root))
    .filter((f) => f.endsWith(".css"))
    .flatMap((f) => [...readFileSync(new URL(`ui/${f}`, root), "utf8").matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1])),
);

test("no screen draws a control on a bare Pressable", () => {
  const css = readFileSync(new URL("styles.css", root), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  // What a rule styles is its selectors' last compounds: `.a .b:hover` styles
  // a `.b`. A pseudo-element (::after) is a decoration, not the control.
  const rules = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].flatMap((m) => {
    const props = m[2].split(";").map((d) => d.slice(0, d.indexOf(":")).trim()).filter((p) => chrome.test(p));
    if (!props.length) return [];
    return m[1].split(",").flatMap((sel) => {
      const last = sel.trim().split(/[\s>+~]+/).at(-1) ?? "";
      if (last.includes("::")) return [];
      const plain = last.replace(/:not\([^)]*\)|\[[^\]]*\]/g, "");
      const tag = /^[a-z][\w-]*/.exec(plain)?.[0] ?? "";
      const classes = [...plain.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((c) => c[1]);
      return classes.length && (!tag || tag === "button") ? [{ sel: sel.trim(), classes, props }] : [];
    });
  });
  const pressables = classLists().filter((l) => l.at.includes("<Pressable ") && !l.at.startsWith("ui/"));
  assert.ok(pressables.length > 10, `found ${pressables.length}`);
  const drawn = pressables.flatMap((l) => {
    if (l.classes.some((c) => notControls.has(c))) return [];
    const own = new Set(l.classes);
    return rules
      .filter((r) => r.classes.every((c) => own.has(c)) && r.classes.some((c) => !kitClasses.has(c)))
      .map((r) => `${l.at}: ${r.sel} { ${r.props.join(", ")} }`);
  });
  assert.deepEqual(drawn, []);
});

/** A value with every var(…) and env(…) taken out, innermost first. */
function bare(value: string): string {
  let v = value;
  for (let prev = ""; prev !== v; ) {
    prev = v;
    v = v.replace(/\b(?:var|env)\([^()]*\)/g, "");
  }
  return v;
}

test("padding, gap and margin sit on the spacing scale", () => {
  // Lengths come from --s-* (a 4px grid), or a calc of them. A 1px nudge
  // against a hairline is the one raw length allowed.
  const raw = /(?:^|[^\w.-])-?(?:\d*\.)?\d+(?:px|rem|em)\b/g;
  assert.deepEqual(
    declarations()
      .filter((d) => /^(?:padding|margin)(?:-[a-z]+)*$|^(?:row-|column-)?gap$/.test(d.prop))
      .filter((d) => (bare(d.value).match(raw) ?? []).some((m) => !/^[^\d-]?-?1px$/.test(m)))
      .map((d) => `${d.at}: ${d.prop}: ${d.value}`),
    [],
  );
});

test("control heights come from the height tokens", () => {
  // A height or min-height from 20 to 44px is a control, a badge or a row:
  // --h-sm, --h, --h-lg (and --h-touch on a touch screen), --h-badge,
  // --h-row. Icons, logos, avatars, swatches, keycaps and thumbnails are
  // objects with their own size, and bars are layout.
  const object = /(?:\.icon(?![\w-])|\.logo|svg|\.av\b|-av\b|pav\b|thumb|swatch|-ic\b|kbd|menu-key|\.cv\b|dot|\.wave|code-boxes|\.g2\b)/;
  const layout = new Set([".wsbar"]);
  const raw = /^(-?(?:\d*\.)?\d+)(px|rem)(?: !important)?$/;
  assert.deepEqual(
    declarations()
      .filter((d) => /^(?:min-)?height$/.test(d.prop))
      .filter((d) => {
        const m = raw.exec(d.value);
        if (!m) return false;
        const px = Number(m[1]) * (m[2] === "rem" ? 16 : 1);
        if (px < 20 || px > 44) return false;
        const selectors = d.at.replace(/^\S+ /, "").split(",").map((s) => s.trim());
        return !selectors.every((s) => object.test(s.split(/\s+/).at(-1) ?? "") || layout.has(s));
      })
      .map((d) => `${d.at}: ${d.prop}: ${d.value}`),
    [],
  );
});

test("shadows are built from tokens", () => {
  // --shadow, --shadow-sm, --shadow-edge and --card-shadow, or a hairline of
  // --ring / --ring-strong (offsets on the spacing scale) in a colour token.
  const raw = /(?:^|[^\w.-])-?(?:\d*\.)?\d+(?:px|rem|em)\b/;
  assert.deepEqual(
    declarations()
      .filter((d) => d.prop === "box-shadow" && raw.test(bare(d.value).replace(/color-mix\([^()]*\)/g, "")))
      .map((d) => `${d.at}: ${d.value}`),
    [],
  );
});

test("icon strokes come from the stroke tokens", () => {
  // Keyframes of the call orb animate its own 64-unit drawing and are left out.
  const ok = /^var\(--stroke(?:-[a-z]+)?\)$/;
  assert.deepEqual(
    declarations()
      .filter((d) => d.prop === "stroke-width" && !/^[\d%,\s]+$|^(from|to)$/.test(d.at.split(" ").slice(1).join(" ")) && !ok.test(d.value))
      .map((d) => `${d.at}: ${d.value}`),
    [],
  );
});

test("transitions and animations take their durations from the motion tokens", () => {
  assert.deepEqual(
    declarations()
      .filter((d) => /^(?:transition|animation)(?:-duration|-delay)?$/.test(d.prop) && /(?:^|[^\w.-])(?:\d*\.)?\d+m?s\b/.test(bare(d.value)))
      .map((d) => `${d.at}: ${d.prop}: ${d.value}`),
    [],
  );
});

test("the token scales stay small", () => {
  // #141: at most five radii, about six type sizes (plus the glyph size), and
  // three control heights.
  const tokens = readFileSync(new URL("ui/tokens.css", root), "utf8");
  const names = (re: RegExp) => [...new Set([...tokens.matchAll(re)].map((m) => m[1]))];
  assert.deepEqual(names(/(--r(?:-[a-z]+)?):/g), ["--r-xs", "--r", "--r-lg", "--r-xl", "--r-pill"]);
  assert.deepEqual(names(/(--t-[a-z0-9]+):\s*[\d.]+rem/g), ["--t-2xs", "--t-xs", "--t-m", "--t-l", "--t-h", "--t-xl", "--t-fig"]);
  assert.deepEqual(names(/(--h(?:-sm|-lg)?):/g), ["--h-sm", "--h", "--h-lg"]);
});

// Surfaces that moved into the kit (#141): Card, Panel, CodeBlock, SearchField,
// RadioCard, ActivityRow. Their screen classes are layout hooks now, so
// styles.css may not draw a surface on them again.
const kitSurfaces = [
  "prov-card", "sched-card", "done-card", "memory-card", "widget", "ship", "ship-out", "file-card",
  "tile", "tile-name", "search-box", "brief-card", "brief-text", "permission-body", "prov-more", "warning",
];

test("styles.css draws no surface on a class the kit now draws", () => {
  const text = readFileSync(new URL("styles.css", root), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const found: string[] = [];
  for (const m of text.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (!/(?:^|;)\s*(?:background(?:-color)?|border-radius|box-shadow)\s*:/.test(m[2])) continue;
    for (const selector of m[1].split(",").map((s) => s.trim())) {
      const last = selector.split(/[\s>+~]+/).at(-1) ?? "";
      if (/:(?:hover|focus|active)|\[/.test(last)) continue;
      const classes = [...last.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((c) => c[1]);
      if (classes.length === 1 && kitSurfaces.includes(classes[0])) found.push(selector);
    }
  }
  assert.deepEqual(found, []);
});

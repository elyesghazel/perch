// Pet birds (pets): small 8-bit birds drawn as pixel grids in code, no image
// files. Each kind is a few shapes (body, head, wing, tail, beak) rasterised
// on a 24x22 grid and outlined, so every state is the same bird moved a
// little: asleep (head tucked, eyes shut, "z"), working (pecking), needs you
// (puffed up, "!") and hot (flapping, a sweat drop). Pure: the canvas
// component draws what `birdFrame` returns, one grid pixel at a time.

export const BIRD_KINDS = ["owl", "woodpecker", "magpie", "parrot", "crow", "hummingbird", "sparrow", "robin", "pigeon"] as const;
export type BirdKind = (typeof BIRD_KINDS)[number];
export type PetMood = "sleep" | "work" | "need" | "hot";
export const PET_MOODS: PetMood[] = ["sleep", "work", "need", "hot"];

export const FRAME_W = 24;
export const FRAME_H = 22;

/** One frame: a colour per pixel, null where it is see-through. */
export type Frame = (string | null)[][];

const INK = "#15100e";
// Slate, 3:1 or better on both the light and the dark page; drawn without an
// outline, which would close the small glyph into a blot.
const ZZZ = "#8a90a6";
const BANG = "#f2b52e";
const DROP = "#5aa5de";
const DROP_HI = "#bfe3fb";
const BEAK_DARK = "#3d3a3a";

interface Colours {
  body: string;
  shade: string;
  head: string;
  belly: string;
  wing: string;
  /** Wing bars or tips. */
  edge: string;
  beak: string;
  legs: string;
  /** A crest, cap, breast or neck band, where the kind has one. */
  accent?: string;
  /** The face disc of an owl, the cheek of a parrot. */
  face?: string;
}

interface Shape {
  colours: Colours;
  body: [number, number, number, number];
  head: [number, number, number];
  wing: [number, number, number, number];
  /** Tail: length to the left, how far it drops, rows thick. */
  tail: [number, number, number];
  beak: "short" | "long" | "hook" | "thin";
  /** What else the kind draws. */
  mark?: "ears" | "cap" | "breast" | "neck" | "throat" | "patch" | "bars";
  /** Faces the viewer (the owl) instead of the right. */
  front?: boolean;
}

const SHAPES: Record<BirdKind, Shape> = {
  owl: {
    colours: { body: "#8b5a36", shade: "#5e3a22", head: "#8b5a36", belly: "#e9d9bd", wing: "#6d4529", edge: "#4a2d18", beak: "#f1c95a", legs: "#f1c95a", face: "#e9d9bd", accent: "#c79a63" },
    body: [11.5, 15, 5, 5.5],
    head: [11.5, 8.5, 5],
    wing: [0, 0, 0, 0],
    tail: [0, 0, 0],
    beak: "hook",
    mark: "ears",
    front: true,
  },
  woodpecker: {
    colours: { body: "#2a2a30", shade: "#15151a", head: "#2a2a30", belly: "#f3efe6", wing: "#2a2a30", edge: "#f3efe6", beak: "#9aa0a6", legs: "#6b6f76", accent: "#d8433b", face: "#f3efe6" },
    body: [10, 14.5, 5, 4],
    head: [15, 9, 3.5],
    wing: [9, 14, 4, 2.5],
    tail: [4, 3, 2],
    beak: "long",
    mark: "cap",
  },
  magpie: {
    colours: { body: "#1f2028", shade: "#101016", head: "#1f2028", belly: "#f5f2ea", wing: "#2c4f8a", edge: "#f5f2ea", beak: "#26262c", legs: "#3a3a40" },
    body: [11, 14.5, 4.5, 3.5],
    head: [15, 9.5, 3.2],
    wing: [10, 13.5, 4, 2.5],
    tail: [7, 2, 2],
    beak: "short",
    mark: "patch",
  },
  parrot: {
    colours: { body: "#3fae5a", shade: "#25803d", head: "#4cc46a", belly: "#8fd67a", wing: "#2f74c9", edge: "#d8433b", beak: "#e8e1d0", legs: "#7b726d", face: "#f5efe4", accent: "#d8433b" },
    body: [10.5, 14, 4.5, 4.5],
    head: [14.5, 8.5, 3.8],
    wing: [9.5, 13.5, 3.5, 3],
    tail: [5, 4, 2],
    beak: "hook",
  },
  crow: {
    colours: { body: "#353849", shade: "#22242f", head: "#3a3d50", belly: "#454a62", wing: "#22242f", edge: "#4a5170", beak: "#4a4a52", legs: "#3a3a40" },
    body: [10.5, 14.5, 5.5, 4],
    head: [16, 9.5, 3.5],
    wing: [10, 13.5, 4.5, 2.5],
    tail: [5, 2, 2],
    beak: "long",
  },
  hummingbird: {
    colours: { body: "#2fa37a", shade: "#1d7556", head: "#36b886", belly: "#d9eee2", wing: "#a9c4bd", edge: "#7d9993", beak: "#2b2b30", legs: "#2b2b30", accent: "#e0474c" },
    body: [10, 15, 3.8, 2.8],
    head: [13.5, 11, 2.8],
    wing: [9, 11, 2.2, 3.5],
    tail: [4, 2, 1],
    beak: "thin",
    mark: "throat",
  },
  sparrow: {
    colours: { body: "#9a6a43", shade: "#6b4529", head: "#a07a5a", belly: "#e6d6bd", wing: "#7a5233", edge: "#3e2a1a", beak: "#5a4a3c", legs: "#c79a63", accent: "#8a8a92", face: "#d8cdbd" },
    body: [10.5, 14.5, 5, 4],
    head: [15, 10, 3.5],
    wing: [9.5, 14, 4, 2.5],
    tail: [4, 2, 2],
    beak: "short",
    mark: "bars",
  },
  robin: {
    colours: { body: "#7d6a58", shade: "#55473a", head: "#7d6a58", belly: "#f1ece2", wing: "#6a5847", edge: "#3e3328", beak: "#3a3330", legs: "#9a7f6a", accent: "#e3742f" },
    body: [10.5, 14.5, 5, 4.2],
    head: [15, 10, 3.6],
    wing: [9.5, 14, 4, 2.5],
    tail: [4, 2, 2],
    beak: "short",
    mark: "breast",
  },
  pigeon: {
    colours: { body: "#9aa2ad", shade: "#6c737e", head: "#848c98", belly: "#b8bec7", wing: "#aab1bb", edge: "#3f444c", beak: "#3a3a40", legs: "#d06a6a", accent: "#4fa58a", face: "#f5efe4" },
    body: [10.5, 14.5, 5.5, 4.5],
    head: [15.5, 9.5, 3.2],
    wing: [9.5, 13.5, 4.5, 2.8],
    tail: [4, 1, 2],
    beak: "short",
    mark: "neck",
  },
};

/** Where things go in a frame. */
interface Pose {
  /** The whole bird moved by this many rows (a hop). */
  lift: number;
  /** The head and beak moved by this much (a peck, a tucked head). */
  head: [number, number];
  shut: boolean;
  puff: number;
  /** The wing raised this many rows (a flap). */
  flap: number;
}

function pose(mood: PetMood, tick: number, still: boolean): Pose {
  const t = still ? 0 : tick;
  switch (mood) {
    case "sleep":
      return { lift: 0, head: [-1, 1], shut: true, puff: 0, flap: 0 };
    case "work":
      return { lift: 0, head: t % 2 === 1 ? [1, 1] : [0, 0], shut: false, puff: 0, flap: 0 };
    case "need":
      return { lift: !still && t % 4 === 0 ? 1 : 0, head: [0, 0], shut: false, puff: 1, flap: 0 };
    case "hot":
      return { lift: 0, head: [0, 0], shut: false, puff: 0, flap: still || t % 2 === 0 ? 2 : 0 };
  }
}

class Grid {
  px: Frame = Array.from({ length: FRAME_H }, () => Array<string | null>(FRAME_W).fill(null));
  /** Pixels that get an outline around them. */
  solid: boolean[][] = Array.from({ length: FRAME_H }, () => Array<boolean>(FRAME_W).fill(false));
  dy = 0;
  set(x: number, y: number, colour: string, solid = true) {
    y += this.dy;
    if (x < 0 || y < 0 || x >= FRAME_W || y >= FRAME_H) return;
    this.px[y][x] = colour;
    if (solid) this.solid[y][x] = true;
  }
  get(x: number, y: number): string | null {
    y += this.dy;
    return this.px[y]?.[x] ?? null;
  }
  /** Fill an ellipse; `paint` picks each pixel's colour, or null to skip it. */
  ellipse(cx: number, cy: number, rx: number, ry: number, paint: (x: number, y: number) => string | null) {
    if (rx <= 0 || ry <= 0) return;
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const dx = (x + 0.5 - cx) / rx;
        const dy = (y + 0.5 - cy) / ry;
        if (dx * dx + dy * dy > 1) continue;
        const colour = paint(x, y);
        if (colour) this.set(x, y, colour);
      }
    }
  }
  /** An outline round every solid pixel, then nothing else changes. */
  outline() {
    const add: [number, number][] = [];
    for (let y = 0; y < FRAME_H; y++) {
      for (let x = 0; x < FRAME_W; x++) {
        if (this.px[y][x]) continue;
        const near = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => this.solid[y + dy]?.[x + dx]);
        if (near) add.push([x, y]);
      }
    }
    for (const [x, y] of add) this.px[y][x] = INK;
  }
}

function drawSide(g: Grid, s: Shape, p: Pose) {
  const c = s.colours;
  const [bx, by, brx, bry] = s.body;
  const rx = brx + p.puff;
  const ry = bry + p.puff * 0.5;
  // Tail: a slanted bar out of the back of the body.
  const [len, drop, thick] = s.tail;
  for (let i = 0; i < len; i++) {
    const x = Math.round(bx - brx + 1 - i);
    const y = Math.round(by - 1 + (drop * i) / Math.max(1, len - 1));
    for (let k = 0; k < thick; k++) g.set(x, y + k, k === thick - 1 || i === len - 1 ? c.shade : c.body);
  }
  // Body, lighter underneath and in front.
  g.ellipse(bx, by, rx, ry, (x, y) => {
    if (y + 0.5 > by + ry * 0.15 && x + 0.5 > bx - rx * 0.35) return s.mark === "breast" && y + 0.5 < by + ry * 0.7 ? c.accent! : c.belly;
    if (s.mark === "breast" && x + 0.5 > bx + rx * 0.35) return c.accent!;
    return y + 0.5 > by + ry * 0.55 ? c.shade : c.body;
  });
  // Wing on top of the body, raised for a flap.
  const [wx, wy, wrx, wry] = s.wing;
  const wingTop = wy - p.flap;
  g.ellipse(wx, wingTop, wrx, wry + (p.flap ? 0.5 : 0), (x, y) => {
    if (s.mark === "patch" && y + 0.5 < wingTop - wry * 0.2) return c.edge;
    if (s.mark === "bars" && (x + y) % 3 === 0) return c.edge;
    return x + 0.5 < wx - wrx * 0.45 || y + 0.5 > wingTop + wry * 0.55 ? c.edge : c.wing;
  });
  // Head, with its marks.
  const [hx0, hy0, hr0] = s.head;
  const hx = hx0 + p.head[0];
  const hy = hy0 + p.head[1];
  const hr = hr0 + p.puff * 0.3;
  g.ellipse(hx, hy, hr, hr, (x, y) => {
    if (s.mark === "cap" && y + 0.5 < hy - hr * 0.35) return c.accent!;
    if (s.mark === "neck" && y + 0.5 > hy + hr * 0.45) return c.accent!;
    if (s.mark === "throat" && y + 0.5 > hy + hr * 0.2 && x + 0.5 > hx) return c.accent!;
    if (s.mark === "breast" && y + 0.5 > hy + hr * 0.35 && x + 0.5 > hx - hr * 0.2) return c.accent!;
    if (c.face && x + 0.5 > hx && y + 0.5 > hy - 0.5 && y + 0.5 < hy + hr * 0.6 && s.mark !== "neck") return c.face;
    return c.head;
  });
  // Eye: a dark dot with a glint, or a shut line.
  const ex = Math.round(hx + hr * 0.35);
  const ey = Math.round(hy - hr * 0.25);
  if (p.shut) {
    g.set(ex - 1, ey + 1, INK);
    g.set(ex, ey + 1, INK);
  } else {
    g.set(ex, ey, INK);
    g.set(ex, ey - 1, "#ffffff");
  }
  // Beak out of the front of the head.
  const fx = Math.round(hx + hr);
  const fy = Math.round(hy + (s.beak === "hook" ? 0 : 0));
  switch (s.beak) {
    case "short":
      g.set(fx, fy, c.beak);
      g.set(fx + 1, fy, c.beak);
      g.set(fx, fy + 1, BEAK_DARK);
      break;
    case "long":
      for (let i = 0; i < 4; i++) g.set(fx + i, fy, i === 3 ? BEAK_DARK : c.beak);
      g.set(fx, fy + 1, c.beak);
      g.set(fx + 1, fy + 1, BEAK_DARK);
      break;
    case "thin":
      for (let i = 0; i < 5; i++) g.set(fx + i, fy, c.beak, false);
      break;
    case "hook":
      g.set(fx, fy - 1, c.beak);
      g.set(fx, fy, c.beak);
      g.set(fx + 1, fy, c.beak);
      g.set(fx + 1, fy + 1, BEAK_DARK);
      g.set(fx, fy + 1, c.beak);
      break;
  }
}

function drawFront(g: Grid, s: Shape, p: Pose) {
  const c = s.colours;
  const [bx, by, brx, bry] = s.body;
  const rx = brx + p.puff;
  const ry = bry + p.puff * 0.5;
  // Body: wings at the sides, a speckled belly in the middle.
  g.ellipse(bx, by, rx, ry, (x, y) => {
    const side = Math.abs(x + 0.5 - bx) > rx * 0.55;
    if (side) return y + 0.5 > by + ry * 0.4 ? c.edge : c.wing;
    if ((x * 3 + y * 2) % 5 === 0 && y + 0.5 > by - ry * 0.4) return c.accent!;
    return c.belly;
  });
  // Raised wings for a flap: two tips out at the sides.
  if (p.flap) {
    for (const dir of [-1, 1]) {
      for (let i = 0; i < 3; i++) g.set(Math.round(bx + dir * (rx + i)), Math.round(by - 1 - i), i === 2 ? c.edge : c.wing);
    }
  }
  const [hx0, hy0, hr0] = s.head;
  const hx = hx0;
  const hy = hy0 + p.head[1];
  const hr = hr0 + p.puff * 0.3;
  // Ear tufts.
  for (const dir of [-1, 1]) {
    g.set(Math.round(hx + dir * (hr - 1.5)) - (dir < 0 ? 1 : 0), Math.round(hy - hr), c.shade);
    g.set(Math.round(hx + dir * (hr - 0.5)) - (dir < 0 ? 1 : 0), Math.round(hy - hr - 1), c.shade);
  }
  g.ellipse(hx, hy, hr, hr * 0.9, (x, y) => {
    const dx = Math.abs(x + 0.5 - hx);
    if (dx < hr * 0.85 && y + 0.5 > hy - hr * 0.55 && y + 0.5 < hy + hr * 0.55) return c.face!;
    return c.head;
  });
  // Eyes: two big rings, or shut lines.
  const ey = Math.round(hy - 1);
  for (const dir of [-1, 1]) {
    const ex = Math.round(hx + dir * 2) - (dir < 0 ? 1 : 0);
    if (p.shut) {
      g.set(ex - 1, ey + 1, INK);
      g.set(ex, ey + 1, INK);
      g.set(ex + 1, ey + 1, INK);
    } else {
      g.set(ex - 1, ey, c.beak);
      g.set(ex + 1, ey, c.beak);
      g.set(ex, ey - 1, c.beak);
      g.set(ex, ey + 1, c.beak);
      g.set(ex, ey, INK);
    }
  }
  // Beak in the middle, under the eyes.
  const mx = Math.floor(hx);
  g.set(mx - 1, ey + 2, c.beak);
  g.set(mx, ey + 2, c.beak);
  g.set(mx - 1, ey + 3, BEAK_DARK);
  g.set(mx, ey + 3, BEAK_DARK);
}

const Z_BIG = ["zzzz", "..z.", ".z..", "zzzz"];
const Z_SMALL = ["zzz", ".z.", "zzz"];
const BANG_ROWS = ["xx", "xx", "xx", "..", "xx"];

function stamp(g: Grid, rows: string[], x: number, y: number, colour: string, solid = true) {
  rows.forEach((row, j) => [...row].forEach((ch, i) => ch !== "." && g.set(x + i, y + j, colour, solid)));
}

/** One frame of `kind` in `mood`. `tick` counts steps of the animation (about
 * four a second); `still` gives the one frame shown with reduced motion. */
export function birdFrame(kind: BirdKind, mood: PetMood, tick = 0, still = false): Frame {
  const shape = SHAPES[kind];
  const p = pose(mood, tick, still);
  const g = new Grid();
  g.dy = -p.lift;
  if (shape.front) drawFront(g, shape, p);
  else drawSide(g, shape, p);
  // Legs under the body.
  const [bx, by, , bry] = shape.body;
  const foot = Math.round(by + bry + p.puff * 0.5);
  for (const dx of [-1, 1]) {
    const x = Math.round(bx + dx * 1.5);
    g.set(x, foot, shape.colours.legs, false);
    g.set(x + 1, foot + 1, shape.colours.legs, false);
    g.set(x, foot + 1, shape.colours.legs, false);
  }
  g.dy = 0;
  const top = shape.front ? 0 : 1;
  const hx = Math.round(shape.head[0]);
  if (mood === "sleep") {
    // The "z"s drift up and away; the still frame shows both.
    const phase = still ? 0 : tick % 6;
    if (still || phase < 4) stamp(g, Z_SMALL, Math.min(FRAME_W - 4, hx + 3), Math.max(1, top + 2 - (still ? 0 : phase >> 1)), ZZZ, false);
    if (still || phase >= 2) stamp(g, Z_BIG, FRAME_W - 5, Math.max(1, top - 1 + (still ? 0 : (phase >= 4 ? 0 : 1))), ZZZ, false);
  }
  if (mood === "need") stamp(g, BANG_ROWS, Math.min(FRAME_W - 3, hx + 3), Math.max(1, top - p.lift), BANG);
  if (mood === "hot") {
    const fall = still ? 0 : tick % 3;
    const x = Math.max(1, Math.round(shape.body[0] - shape.body[2]) - 2);
    const y = Math.round(shape.head[1]) + fall;
    g.set(x, y, DROP_HI);
    g.set(x, y + 1, DROP);
    g.set(x - 1, y + 1, DROP);
    g.set(x, y + 2, DROP);
  }
  // One dark outline round the bird and its marks, so both read on light
  // and dark backgrounds.
  g.outline();
  return g.px;
}

/** Steps a mood's animation repeats after. */
export function moodSteps(mood: PetMood): number {
  return mood === "sleep" ? 6 : mood === "need" ? 4 : mood === "hot" ? 6 : 2;
}

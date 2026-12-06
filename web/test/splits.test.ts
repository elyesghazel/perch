import { test } from "node:test";
import assert from "node:assert/strict";
import { draggedPane, layoutMap, sideAt } from "../src/splits.ts";

test("a drop goes to the nearest edge, whatever the pane's shape", () => {
  assert.equal(sideAt(10, 100, 1000, 200), "Left");
  assert.equal(sideAt(990, 100, 1000, 200), "Right");
  assert.equal(sideAt(500, 5, 1000, 200), "Up");
  assert.equal(sideAt(500, 195, 1000, 200), "Down");
});

test("only a pane id is taken from a drag", () => {
  assert.equal(draggedPane("12"), 12);
  for (const text of ["", " 1", "1e3", "-1", "https://example.com", "99999999999"]) {
    assert.equal(draggedPane(text), null, text);
  }
});

test("the layout map follows direction and ratio", () => {
  const boxes = layoutMap({
    Split: {
      split: "Horizontal",
      ratio: 0.25,
      a: { Leaf: 1 },
      b: { Split: { split: "Vertical", ratio: 0.5, a: { Leaf: 2 }, b: { Leaf: 3 } } },
    },
  });
  assert.deepEqual(boxes, [
    { pane: 1, x: 0, y: 0, w: 0.25, h: 1 },
    { pane: 2, x: 0.25, y: 0, w: 0.75, h: 0.5 },
    { pane: 3, x: 0.25, y: 0.5, w: 0.75, h: 0.5 },
  ]);
});

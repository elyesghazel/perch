/** How far to shift a floating panel sideways so it stays inside the viewport
 *  with `margin` to spare. Positive moves it right. A panel wider than the
 *  room lines up with the left margin (its max-width keeps that rare). */
export function keepInside(left: number, right: number, viewport: number, margin = 8): number {
  if (right - left > viewport - 2 * margin) return margin - left;
  if (left < margin) return margin - left;
  if (right > viewport - margin) return viewport - margin - right;
  return 0;
}

// The desktop sidebar's width and whether it is hidden, kept in this browser.
// Widths are in rem, so they follow the UI zoom.

export const SIDE_DEFAULT = 16;
export const SIDE_MIN = 13;
export const SIDE_MAX = 28;

export interface SideSize {
  width: number;
  hidden: boolean;
}

export function clampSide(width: number): number {
  if (!Number.isFinite(width)) return SIDE_DEFAULT;
  return Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, width)) * 100) / 100;
}

/** What storage holds, or the defaults for anything else. */
export function readSide(raw: string | null): SideSize {
  try {
    const saved = JSON.parse(raw ?? "null") as Partial<SideSize> | null;
    return { width: clampSide(saved?.width ?? SIDE_DEFAULT), hidden: saved?.hidden === true };
  } catch {
    return { width: SIDE_DEFAULT, hidden: false };
  }
}

/** The width a key on the sidebar's edge asks for; null for other keys. */
export function sideKey(width: number, key: string): number | null {
  if (key === "ArrowLeft") return clampSide(width - 1);
  if (key === "ArrowRight") return clampSide(width + 1);
  if (key === "Home") return SIDE_MIN;
  if (key === "End") return SIDE_MAX;
  if (key === "Enter") return SIDE_DEFAULT;
  return null;
}

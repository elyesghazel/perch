#!/bin/bash
# Builds the demo repo "tidewater" (a small tide-forecast web app) in $HOME/src.
set -e
R=$HOME/src/tidewater; rm -rf $R; mkdir -p $R/src/{api,lib,components} $R/tests; cd $R
git init -q -b main
git config user.name "Ari Novak"; git config user.email "ari@example.com"
c() { GIT_AUTHOR_DATE="$1" GIT_COMMITTER_DATE="$1" git commit -qm "$2"; }
cat > package.json <<'J'
{ "name": "tidewater", "version": "0.4.0", "private": true, "type": "module",
  "scripts": { "dev": "vite", "build": "tsc && vite build", "test": "vitest run" },
  "dependencies": { "react": "^18.3.1", "react-dom": "^18.3.1" },
  "devDependencies": { "typescript": "^5.6.3", "vite": "^5.4.10", "vitest": "^2.1.4" } }
J
cat > README.md <<'M'
# tidewater

Tide and swell forecasts for the next seven days, per harbour.
M
cat > src/lib/units.ts <<'T'
export type Unit = "m" | "ft";

export function toFeet(m: number): number {
  return m * 3.28084;
}

export function formatHeight(m: number, unit: Unit): string {
  const v = unit === "ft" ? toFeet(m) : m;
  return `${v.toFixed(1)} ${unit}`;
}
T
cat > src/lib/time.ts <<'T'
// Tide times come from the API in UTC.
export function localTime(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
T
cat > src/api/forecast.ts <<'T'
import type { Unit } from "../lib/units";

export interface Tide { time: string; height: number; kind: "high" | "low" }
export interface Forecast { harbour: string; tz: string; tides: Tide[] }

export async function getForecast(harbour: string): Promise<Forecast> {
  const res = await fetch(`/api/forecast/${encodeURIComponent(harbour)}`);
  if (!res.ok) throw new Error(`forecast ${res.status}`);
  return res.json();
}

export function nextTide(f: Forecast, now = new Date()): Tide | undefined {
  return f.tides.find((t) => new Date(t.time) > now);
}
T
cat > src/components/TideChart.tsx <<'T'
import { formatHeight, type Unit } from "../lib/units";
import { localTime } from "../lib/time";
import type { Forecast } from "../api/forecast";

export function TideChart({ forecast, unit }: { forecast: Forecast; unit: Unit }) {
  return (
    <ol className="tides">
      {forecast.tides.map((t) => (
        <li key={t.time} data-kind={t.kind}>
          <span>{localTime(t.time)}</span>
          <strong>{formatHeight(t.height, unit)}</strong>
        </li>
      ))}
    </ol>
  );
}
T
cat > tests/units.test.ts <<'T'
import { describe, expect, it } from "vitest";
import { formatHeight } from "../src/lib/units";

describe("formatHeight", () => {
  it("formats metres", () => expect(formatHeight(1.25, "m")).toBe("1.3 m"));
  it("formats feet", () => expect(formatHeight(1, "ft")).toBe("3.3 ft"));
});
T
printf 'node_modules\ndist\n' > .gitignore
git add -A; c "2026-11-24T10:12:00" "feat: tide list per harbour"
echo '' >> README.md; echo 'Run `npm run dev` and open a harbour.' >> README.md
git add -A; c "2026-11-28T16:40:00" "docs: how to run it"
cat >> src/api/forecast.ts <<'T'

export function highTides(f: Forecast): Tide[] {
  return f.tides.filter((t) => t.kind === "high");
}
T
git add -A; c "2026-12-03T09:05:00" "feat(api): high tides helper"
git log --oneline

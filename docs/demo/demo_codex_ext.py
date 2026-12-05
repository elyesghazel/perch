# --- demo scenarios (inserted into a copy of fake-codex.py) ---
import time as _t
SPEED = float(os.environ.get("DEMO_SPEED") or 1)
def nap(s): _t.sleep(s * SPEED)
def cmd_item(turn, command, output, delay=1.0):
    global count
    count += 1; iid = f"call_d{count}"
    base = {"type": "commandExecution", "id": iid, "command": command, "cwd": os.getcwd(),
            "processId": None, "source": "agent", "commandActions": []}
    item_note("item/started", base | {"status": "inProgress", "aggregatedOutput": None,
              "exitCode": None, "durationMs": None}, turn)
    nap(delay)
    item_note("item/completed", base | {"status": "completed", "aggregatedOutput": output,
              "exitCode": 0, "durationMs": int(delay * 1000)}, turn)
def patch_item(turn, path, body, delay=0.8):
    global count
    count += 1; iid = f"patch_d{count}"
    full = os.path.join(os.getcwd(), path)
    kind = {"type": "update"} if os.path.exists(full) else {"type": "add"}
    os.makedirs(os.path.dirname(full), exist_ok=True)
    if kind["type"] == "add":
        diff = body
    else:
        import difflib
        cur = open(full).read()
        diff = "".join(list(difflib.unified_diff(cur.splitlines(True), (cur + body).splitlines(True), n=1))[2:])
    ch = [{"path": path, "kind": kind, "diff": diff}]
    item_note("item/started", {"type": "fileChange", "id": iid, "changes": ch, "status": "inProgress"}, turn)
    nap(delay)
    with open(full, "a" if kind["type"] == "update" else "w") as f: f.write(body)
    item_note("item/completed", {"type": "fileChange", "id": iid, "changes": ch, "status": "completed"}, turn)
def think(turn, s):
    global count
    count += 1
    item_note("item/completed", {"type": "reasoning", "id": f"rs_d{count}", "summary": [s], "content": []}, turn)
def plan(turn, steps, state):
    out({"method": "turn/plan/updated", "params": {"threadId": thread, "turnId": turn, "explanation": None,
         "plan": [{"step": s, "status": ["pending", "inProgress", "completed"][x]} for s, x in zip(steps, state)]}})
WEEKLY = '''import type { Forecast, Tide } from "./forecast";

export interface Day { date: string; high: Tide[]; low: Tide[] }

/** Groups a forecast into days in the harbour's timezone. */
export function weekly(f: Forecast): Day[] {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: f.tz });
  const days = new Map<string, Day>();
  for (const t of f.tides) {
    const date = fmt.format(new Date(t.time));
    const day = days.get(date) ?? { date, high: [], low: [] };
    day[t.kind].push(t);
    days.set(date, day);
  }
  return [...days.values()].slice(0, 7);
}
'''
SWELL = '''
export interface Swell { time: string; height: number; period: number }

export function swellAt(swell: Swell[], time: string): Swell | undefined {
  return swell.find((s) => s.time === time);
}
'''
TESTS = """ ✓ tests/units.test.ts (2 tests) 3ms
 ✓ tests/weekly.test.ts (2 tests) 4ms

 Test Files  2 passed (2)
      Tests  4 passed (4)"""
T0 = [0.0]
def demo_turn(turn, text):
    T0[0] = _t.time()
    t = text.lower()
    if "weekly" in t:
        steps = ["Read the forecast API", "Add a weekly grouping", "Run the tests"]
        nap(1.0); think(turn, "Looking at how forecasts are fetched and typed.")
        plan(turn, steps, [1, 0, 0])
        cmd_item(turn, "rg -n \"Forecast\" src", "src/api/forecast.ts:4:export interface Forecast { harbour: string; tz: string; tides: Tide[] }\nsrc/components/TideChart.tsx:3:import type { Forecast } from \"../api/forecast\";", 0.9)
        plan(turn, steps, [2, 1, 0])
        patch_item(turn, "src/api/weekly.ts", WEEKLY, 1.2)
        plan(turn, steps, [2, 2, 1])
        cmd_item(turn, "npm test", TESTS, 1.6)
        plan(turn, steps, [2, 2, 2]); nap(0.5)
        finish(turn, "Added `weekly()` in `src/api/weekly.ts`: it groups tides into seven days in the harbour's timezone, so a day never splits at midnight UTC. Tests pass.")
        return True
    if "swell" in t:
        nap(1.2); think(turn, "Picking up where the previous agent stopped: swell next to each tide.")
        cmd_item(turn, "git status --short", " M src/api/forecast.ts", 0.6)
        patch_item(turn, "src/api/forecast.ts", SWELL, 1.2)
        cmd_item(turn, "npm test", TESTS, 1.4)
        finish(turn, "Continued from Claude's last step. `Swell` and `swellAt()` are in `src/api/forecast.ts`; the chart can show swell height and period next to each tide. Tests pass.")
        return True
    return False
# --- end demo scenarios ---

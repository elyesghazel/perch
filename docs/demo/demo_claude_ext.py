# --- demo scenarios (inserted into a copy of fake-claude.py) ---
SPEED = float(os.environ.get("DEMO_SPEED") or 1)
def nap(s): time.sleep(s * SPEED)
def say(text):
    out({"type": "assistant", "session_id": session, "message": {"model": "sonnet",
         "content": [{"type": "text", "text": text}]}})
_tid = [0]
def tool(name, inp, result="", delay=0.9, is_error=False):
    _tid[0] += 1; tid = f"toolu_demo{_tid[0]}"
    out({"type": "assistant", "session_id": session, "message": {"model": "sonnet",
         "content": [{"type": "tool_use", "id": tid, "name": name, "input": inp}]}})
    nap(delay)
    out({"type": "user", "session_id": session, "message": {"content": [
        {"type": "tool_result", "tool_use_id": tid, "content": result, "is_error": is_error}]}})
    return tid
def todos(items, state):
    tool("TodoWrite", {"todos": [{"content": c, "activeForm": a,
         "status": ["pending", "in_progress", "completed"][s]} for (c, a), s in zip(items, state)]},
         "Todos have been modified successfully.", 0.3)
def done(text, cost):
    spent["cost"] += cost
    model = {"inputTokens": 2400, "outputTokens": 1900, "cacheReadInputTokens": 48000,
             "cacheCreationInputTokens": 9000, "costUSD": spent["cost"],
             "contextWindow": 200000, "maxOutputTokens": 32000}
    finish(text, total_cost_usd=spent["cost"], duration_ms=int((time.time() - T0[0]) * 1000), modelUsage={"sonnet": model})
def edit(path, old, new):
    src = open(path).read()
    open(path, "w").write(src.replace(old, new, 1))
    tool("Edit", {"file_path": path, "old_string": old, "new_string": new},
         f"The file {path} has been updated.", 0.7)
def write(path, body):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    open(path, "w").write(body)
    tool("Write", {"file_path": path, "content": body},
         f"File created successfully at: {path}", 0.7)

TZ_PLAN = [("Find where tide times are formatted", "Finding where tide times are formatted"),
           ("Format times in the harbour's timezone", "Formatting times in the harbour's timezone"),
           ("Add a test for three timezones", "Adding a test"),
           ("Run the tests", "Running the tests")]
OLD_TIME = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "time_old.ts")).read() if False else None
NEW_TIME = '''// Tide times come from the API in UTC; show them in the harbour's timezone.
export function localTime(iso: string, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: tz,
  }).format(new Date(iso));
}
'''
TIME_TEST = '''import { describe, expect, it } from "vitest";
import { localTime } from "../src/lib/time";

describe("localTime", () => {
  it("uses the harbour's timezone", () => {
    expect(localTime("2026-12-05T06:42:00Z", "Europe/Lisbon")).toBe("06:42");
    expect(localTime("2026-12-05T06:42:00Z", "America/Halifax")).toBe("02:42");
  });
  it("crosses the date line", () => {
    expect(localTime("2026-12-05T23:10:00Z", "Pacific/Auckland")).toBe("12:10");
  });
});
'''
VITEST_OK = """ RUN  v2.1.4 /src/tidewater

 ✓ tests/units.test.ts (2 tests) 3ms
 ✓ tests/time.test.ts (3 tests) 5ms

 Test Files  2 passed (2)
      Tests  5 passed (5)
   Duration  412ms"""

def scenario_tz(text):
    nap(1.2)
    say("I'll start with how tide times are turned into clock times.")
    nap(0.6); todos(TZ_PLAN, [1, 0, 0, 0])
    tool("Read", {"file_path": "src/lib/time.ts"}, open("src/lib/time.ts").read(), 0.6)
    nap(0.8)
    say("Found it. `localTime` uses `getHours()`, which is the browser's timezone. A harbour in Halifax shows Lisbon times to someone in Lisbon. The forecast already carries the harbour's `tz`, so I'll format with that.")
    nap(0.8)
    old = open("src/lib/time.ts").read()
    write("src/lib/time.ts", NEW_TIME) if False else edit("src/lib/time.ts", old, NEW_TIME)
    edit("src/components/TideChart.tsx", "localTime(t.time)", "localTime(t.time, forecast.tz)")
    write("tests/time.test.ts", TIME_TEST)
    todos(TZ_PLAN, [2, 2, 2, 1])
    ask_bash("npm test", "Run the test suite", ("tz", VITEST_OK))
    return True

def answer_tz(allowed, tid):
    if not allowed:
        out({"type": "user", "session_id": session, "message": {"content": [
            {"type": "tool_result", "tool_use_id": tid, "content": "denied", "is_error": True}]}})
        done("Okay, I won't run the tests. The fix is in `src/lib/time.ts`.", 0.18); return
    nap(1.4)
    out({"type": "user", "session_id": session, "message": {"content": [
        {"type": "tool_result", "tool_use_id": tid, "content": VITEST_OK, "is_error": False}]}})
    nap(0.6); todos(TZ_PLAN, [2, 2, 2, 2]); nap(0.5)
    done("Fixed. Tide times now show in the harbour's timezone, not the browser's.\n\n"
         "- `localTime` takes the harbour's `tz` and formats with `Intl.DateTimeFormat`\n"
         "- `TideChart` passes `forecast.tz`\n"
         "- `tests/time.test.ts` covers Lisbon, Halifax and a harbour across the date line\n\n"
         "All 5 tests pass. Ready to commit.", 0.41)

def ask_bash(command, desc, tag):
    global count
    count += 1
    tid = f"toolu_ask{count}"
    inp = {"command": command, "description": desc}
    out({"type": "assistant", "session_id": session, "message": {"model": "sonnet", "content": [
        {"type": "tool_use", "id": tid, "name": "Bash", "input": inp}]}})
    rid = f"req-{uuid.uuid4()}"
    pending[rid] = (tid, "demo:" + tag[0])
    out({"type": "control_request", "request_id": rid, "request": {
        "subtype": "can_use_tool", "tool_name": "Bash", "input": inp, "description": desc,
        "tool_use_id": tid, "permission_suggestions": [
            {"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "npm test"}],
             "behavior": "allow", "destination": "localSettings"}]}})

def scenario_swell(text):
    nap(1.0)
    say("I'll add swell height next to each tide.")
    tool("Read", {"file_path": "src/api/forecast.ts"}, open("src/api/forecast.ts").read(), 0.7)
    nap(1.2)
    info = {"status": "rejected", "resetsAt": int(time.time()) + 2 * 3600 + 840, "rateLimitType": "five_hour"}
    out({"type": "rate_limit_event", "rate_limit_info": info, "uuid": str(uuid.uuid4()), "session_id": session})
    out({"type": "assistant", "session_id": session, "error": "rate_limit", "api_error": "usage_limit_reached",
         "api_error_params": {"rate_limit_info": info},
         "message": {"content": [{"type": "text", "text": "You've hit your limit · resets 7:40pm"}]}})
    out({"type": "result", "subtype": "success", "is_error": True, "result": "You've hit your limit · resets 7:40pm",
         "session_id": session, "duration_ms": 5, "total_cost_usd": spent["cost"]})
    return True

FINDINGS = {
    "time.ts": "`src/lib/time.ts`: fine. `Intl.DateTimeFormat` is built on every call; cache one per timezone if the list grows past a few hundred rows.",
    "forecast.ts": "`src/api/forecast.ts`: `nextTide` compares against `new Date()` in the caller's clock. Pass `now` from the server time to avoid a skew on old phones.",
    "units.ts": "`src/lib/units.ts`: `toFixed(1)` rounds 0.05 m down on some engines. Use `Math.round(v * 10) / 10` before formatting.",
}
def scenario_review_file(text):
    for k, v in FINDINGS.items():
        if k in text:
            nap(1.5)
            tool("Read", {"file_path": os.path.join("src", "lib" if k != "forecast.ts" else "api", k)}, "...", 1.2)
            nap(2.0 + 1.5 * list(FINDINGS).index(k))
            done(v, 0.06); return True
    return False

def scenario_swarm(text):
    nap(1.0)
    say("I'll give each file its own reviewer and merge what they find.")
    ids = []
    for k, sub in (("time.ts", "lib"), ("forecast.ts", "api"), ("units.ts", "lib")):
        cmd = ["perch", "spawn", "-n", "review " + k, f"Review src/{sub}/{k} for bugs. One paragraph."]
        env = {k: v for k, v in os.environ.items() if k not in ("PERCH_PANE", "PERCH_PARENT")}
        r = subprocess.run(cmd, capture_output=True, text=True, env=env)
        pid = (r.stdout.strip() or r.stderr.strip())
        record({"spawn": cmd, "out": r.stdout, "err": r.stderr})
        ids.append(pid)
        tool("mcp__perch__spawn_agent", {"name": "review " + k, "task": f"Review src/{sub}/{k} for bugs."},
             f"started agent {pid}", 0.5)
    nap(0.5)
    tool("mcp__perch__wait_for_agents", {"ids": ids}, "3 agents done", 9.0)
    done("Three reviewers, three notes:\n\n1. " + "\n2. ".join([FINDINGS["time.ts"], FINDINGS["forecast.ts"]]) +
         "\n3. " + FINDINGS["units.ts"] + "\n\nNone of them blocks the merge.", 0.33)
    return True

def scenario_nightly(text):
    nap(1.0)
    tool("Bash", {"command": "npm test", "description": "Run the test suite"}, VITEST_OK, 1.5)
    done("Nightly run on `main`: 5 of 5 tests pass, build is green. Nothing to fix.", 0.09)
    return True

CACHED_TIME = """// Tide times come from the API in UTC; show them in the harbour's timezone.
const formats = new Map<string, Intl.DateTimeFormat>();

export function localTime(iso: string, tz: string): string {
  let fmt = formats.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz });
    formats.set(tz, fmt);
  }
  return fmt.format(new Date(iso));
}
"""
def scenario_cache(text):
    nap(1.0)
    old = open("src/lib/time.ts").read()
    edit("src/lib/time.ts", old, CACHED_TIME)
    tool("Bash", {"command": "npm test", "description": "Run the test suite"}, VITEST_OK, 1.2)
    done("Cached one formatter per timezone. Tests still pass.\n\n@reviewer I cached the formatter per timezone. Can you look again?", 0.12)
    return True

def scenario_reviewer2(text):
    nap(1.4)
    tool("Bash", {"command": "git diff", "description": "Look at the change"}, " src/lib/time.ts | 9 ++++++---", 0.8)
    done("Approved. One formatter per timezone is right. Ship it.", 0.04)
    return True

def scenario_reviewer(text):
    nap(1.5)
    tool("Bash", {"command": "git show --stat HEAD", "description": "Look at the last commit"},
         " src/components/TideChart.tsx |  2 +-\n src/lib/time.ts              | 10 +++++++---\n tests/time.test.ts           | 14 ++++++++++++++\n 3 files changed", 1.0)
    done("Looks good. The date-line test is the important one. One note: `localTime` builds a new `Intl.DateTimeFormat` for every row; cache one per timezone.", 0.07)
    return True

T0 = [time.time()]
def demo_turn(text):
    T0[0] = time.time()
    t = text.lower()
    if "cached the formatter" in t: return scenario_reviewer2(text)
    if "cache the formatter" in t: return scenario_cache(text)
    if "last commit" in t: return scenario_reviewer(text)
    if "timezone" in t or "tide times" in t: return scenario_tz(text)
    if "swell" in t: return scenario_swell(text)
    if t.startswith("review src/"): return scenario_review_file(text)
    if "one agent per file" in t or "split the review" in t: return scenario_swarm(text)
    if "nightly" in t or "run the tests and summarise" in t: return scenario_nightly(text)
    if "@reviewer" in t: return scenario_reviewer(text)
    return False

def demo_answer(tag, tid, decision):
    if tag == "tz": answer_tz(decision["behavior"] == "allow", tid)
# --- end demo scenarios ---

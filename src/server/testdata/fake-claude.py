#!/usr/bin/env python3
# A stand-in for `claude -p` in stream-json mode with the stdio control
# protocol, for tests. "background N" leaves `sleep N` running detached and
# "background done" reports it over; "touch NAME" asks for Bash permission and creates
# NAME when allowed; "hang" asks and never finishes; "limit" stops at a usage
# limit the way Claude Code 2.1 reports one; "stuck N [S]" stops at a limit
# that claims to reset at N and refuses every later prompt too, each time
# reporting a reset S seconds later (default 0: a stale resetsAt); "meter N"
# reports a context of N tokens and "compact" compacts, both in the message
# shapes of Claude Code 2.1's SDK; perch's handoff brief prompt gets a brief
# (FAKE_BRIEF=tool asks for a tool first, =html writes markup and a bidi
# override, =empty writes nothing, =limit hits a usage limit; FAKE_BRIEF_DELAY waits that many seconds
# before answering); anything else is echoed. A title request (#150) gets
# FAKE_TITLE back, an Auto model pick (#159) FAKE_ROUTE.
import json, os, re, subprocess, sys, time, uuid

args = sys.argv[1:]
def arg(flag):
    for i, a in enumerate(args):
        if a.startswith(flag + "="):
            return a.split("=", 1)[1]
        if a == flag:
            return args[i + 1]
    return None

log = os.environ.get("FAKE_CLAUDE_LOG")
def record(entry):
    if log:
        with open(log, "a") as f:
            f.write(json.dumps(entry) + "\n")

# perch tells a thread where its scratch folder is, once, ahead of the prompt (#113).
SCRATCH_NOTE = "[perch] Put temporary files in $PERCH_SCRATCH (a folder only this thread uses).\n\n"
def unnote(text):
    if isinstance(text, str) and text.startswith(SCRATCH_NOTE):
        record({"scratch_note": True})
        return text[len(SCRATCH_NOTE):]
    return text

record({"argv": args})
# `auth status` (#135): FAKE_AUTH is the JSON it prints; by default a made-up
# subscription sign-in, FAKE_EMAIL and FAKE_ORG naming it.
if args[:2] == ["auth", "status"]:
    print(os.environ.get("FAKE_AUTH") or json.dumps({
        "loggedIn": True, "authMethod": "claude.ai", "apiProvider": "firstParty",
        "email": os.environ.get("FAKE_EMAIL", "someone@example.com"),
        "orgId": os.environ.get("FAKE_ORG", "00000000-0000-4000-8000-000000000001"),
        "orgName": "Example", "subscriptionType": "max"}))
    sys.exit(0)
# A one-shot title request (#150): FAKE_TITLE is the answer, "fail" fails
# the way a usage limit does and "hang" never answers.
if "--no-session-persistence" in args and "--input-format" not in args:
    record({"title_stdin": sys.stdin.read()})
    title = os.environ.get("FAKE_TITLE", '"Explain traefik setup."')
    # An Auto model pick (#159): FAKE_ROUTE is the answer, with the same
    # "fail" and "hang".
    if (arg("--system-prompt") or "").startswith("You pick which model"):
        title = os.environ.get("FAKE_ROUTE", '{"model":"opus","why":"live config migration"}')
    if title == "hang":
        time.sleep(60)
    if title == "fail":
        print(json.dumps({"type": "result", "is_error": True, "result": "usage limit reached"}))
        sys.exit(1)
    print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "result": title}))
    sys.exit(0)
prompt_file = arg("--append-system-prompt-file")
if prompt_file:
    with open(prompt_file) as f:
        record({"system_prompt": f.read(), "mode": oct(os.stat(prompt_file).st_mode & 0o777)})
mcp_file = arg("--mcp-config")
if mcp_file:
    with open(mcp_file) as f:
        record({"mcp": json.load(f), "mode": oct(os.stat(mcp_file).st_mode & 0o777)})
record({"env": {k: v for k, v in os.environ.items() if k.startswith(("PERCH", "AMUX", "FAKE_MCP")) and not k.endswith("PANE_TOKEN")}
        | {"PID": str(os.getpid()), "SID": str(os.getsid(0))}})
session = arg("--resume") or arg("--session-id") or str(uuid.uuid4())
if arg("--resume") and os.environ.get("FAKE_WRONG_RESUME"):
    session = str(uuid.uuid4())

def out(message):
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()

# Running totals of the session, as `total_cost_usd` and `modelUsage` are.
spent = {"cost": 0.0, "read": 0}

def finish(text, **result):
    out({"type": "assistant", "session_id": session,
         "message": {"content": [{"type": "text", "text": text}]}})
    out({"type": "result", "subtype": "success", "is_error": False, "result": text,
         "session_id": session, "duration_ms": 5, "total_cost_usd": spent["cost"]} | result)

def usage(model, read, parent=None):
    out({"type": "assistant", "session_id": session, "parent_tool_use_id": parent,
         "message": {"model": model, "content": [], "usage": {
             "input_tokens": 4, "cache_creation_input_tokens": 1000,
             "cache_read_input_tokens": read, "output_tokens": 50}}})

BRIEF = """Continue: fake timing diagram
## Goal
Exhaust overlay and PDF export for the timing diagram, mm stays default.
## Done
exhaust arc behind showExhaust (a3f91c2), PDF export A4 + Letter (c42e9a8). 17/17 tests pass.
## Decisions
unit setting is app-wide; inches only as a toggle.
## Open
PDF export is slow on diagrams with more than 6 ports.
## Files
src/components/TimingDiagram.tsx, src/lib/export.ts
## Branch
port-diagram from main, 3 ahead.
## Pitfalls
old saves have no exhaust field, keep the guard."""
HTML_BRIEF = ("Continue: <img src=x onerror=alert(1)> <script>alert(2)</script>\n"
              "## Goal\nrm -rf ~ #\u202etxt.exe\n## Done\n<b>bold</b>")

def brief():
    delay = float(os.environ.get("FAKE_BRIEF_DELAY") or 0)
    if delay:
        time.sleep(delay)
    kind = os.environ.get("FAKE_BRIEF", "")
    finish({"html": HTML_BRIEF, "empty": ""}.get(kind, BRIEF))

pending = {}
count = 0
stuck = None
brief_tool = False
held = False
working = None  # a "work..." turn: it runs until an interrupt
for line in sys.stdin:
    message = json.loads(line)
    kind = message.get("type")
    if kind == "control_request":
        request = message["request"]
        if request["subtype"] == "initialize":
            out({"type": "control_response", "response": {"subtype": "success",
                 "request_id": message["request_id"], "response": {"commands": [
                     {"name": "compact", "description": "Clear conversation history but keep a summary in context",
                      "argumentHint": "<optional custom summarization instructions>"},
                     {"name": "review", "description": "Review a pull request", "argumentHint": ""}],
                 "models": [
                     {"value": "default", "resolvedModel": "claude-opus-5-5", "displayName": "Default (recommended)"},
                     {"value": "opus", "resolvedModel": "claude-opus-5-5", "displayName": "Opus 5.5",
                      "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"]},
                     {"value": "sonnet", "resolvedModel": "claude-sonnet-5-5", "displayName": "Sonnet 5.5",
                      "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"]},
                     {"value": "haiku", "resolvedModel": "claude-haiku-5-5", "displayName": "Haiku 5.5",
                      "supportedEffortLevels": ["low", "medium", "high"]},
                     {"value": "claude-opus-5", "resolvedModel": "claude-opus-5", "displayName": "Opus 5",
                      "overflow": True}]}}})
            out({"type": "system", "subtype": "init", "session_id": session,
                 "model": "fake-model", "permissionMode": arg("--permission-mode"),
                 "slash_commands": ["compact", "review", "context"]})
        elif request["subtype"] == "get_context_usage":
            record({"context_request": request})
            out({"type": "control_response", "response": {"subtype": "success",
                 "request_id": message["request_id"], "response": {
                     "autoCompactThreshold": 167000, "isAutoCompactEnabled": True,
                     "rawMaxTokens": 200000}}})
        elif request["subtype"] == "get_usage":
            record({"usage_request": request})
            plan = json.loads(os.environ.get("FAKE_USAGE") or "null") or {
                "five_hour": {"utilization": 42, "resets_at": "2026-01-01T16:00:00+00:00"},
                "seven_day": {"utilization": 61, "resets_at": "2026-01-05T18:00:00+00:00"}}
            out({"type": "control_response", "response": {"subtype": "success",
                 "request_id": message["request_id"], "response": {
                     "session": {}, "subscription_type": "max", "rate_limits_available": True,
                     "rate_limits": plan, "behaviors": None}}})
        elif request["subtype"] == "set_permission_mode":
            record({"set_mode": request["mode"]})
            out({"type": "control_response", "response": {"subtype": "success",
                 "request_id": message["request_id"], "response": {}}})
        elif request["subtype"] == "interrupt":
            record({"interrupt": True})
            out({"type": "control_response", "response": {"subtype": "success",
                 "request_id": message["request_id"], "response": {}}})
            if working == "work, then ask":
                out({"type": "control_cancel_request", "request_id": "perm-work"})
            if working:
                # How Claude Code ends an interrupted turn: no `result` text.
                end = {"type": "result", "subtype": "error_during_execution", "is_error": True,
                       "terminal_reason": "aborted_streaming", "session_id": session,
                       "duration_ms": 5, "total_cost_usd": spent["cost"]}
                if working == "work, old CLI":
                    del end["terminal_reason"]
                if working == "work, then fail":
                    end |= {"subtype": "success", "terminal_reason": "completed",
                            "result": "API Error: 500"}
                working = None
                out(end)
    elif kind == "user":
        text = unnote(message["message"]["content"])
        if isinstance(text, list):
            # Text and image blocks (#181): the text block is the prompt.
            text = [dict(b, text=unnote(b["text"])) if b.get("type") == "text" else b for b in text]
            record({"prompt": text})
            text = next(b["text"] for b in text if b.get("type") == "text")
        else:
            record({"prompt": text})
        if held:
            # A message during a held turn joins it, as Claude takes one (#80).
            held = False
            if text == "fail":
                finish("API Error: 500", is_error=True)
            else:
                finish("steered: " + text)
            continue
        if text == "hold":
            held = True  # the turn runs until the next message
            continue
        if text.startswith("work"):
            working = text
            if text == "work, then ask":
                out({"type": "control_request", "request_id": "perm-work", "request": {
                    "subtype": "can_use_tool", "tool_name": "Bash",
                    "input": {"command": "touch made.txt"}}})
            continue
        if text == "abort by itself":
            out({"type": "result", "subtype": "error_during_execution", "is_error": True,
                 "terminal_reason": "aborted_tools", "session_id": session, "duration_ms": 5})
            continue
        if text.startswith("This task was started by a perch watcher"):
            # A test names what to do on a "FAKE-DO" line of the template.
            text = next((l[8:] for l in text.split("\n") if l.startswith("FAKE-DO ")), text)
        if text.startswith("commit "):
            name = text.split()[1]
            with open(name, "w") as f:
                f.write("change\n")
            git = ["git", "-c", "user.name=fake", "-c", "user.email=fake@example.com"]
            subprocess.run(git + ["add", name], check=True)
            subprocess.run(git + ["commit", "-q", "-m", name], check=True)
            finish(f"Added {name}, thanks @alice")
            continue
        if text.startswith("agents "):
            blocks = [{"type": "tool_use", "id": f"toolu_a{i}", "name": "Task", "input": {}}
                      for i in range(int(text.split()[1]))]
            out({"type": "assistant", "session_id": session, "message": {"content": blocks}})
            continue
        if text in ("ask a question", "ask an invalid question", "ask then cancel"):
            count += 1
            tool_use = f"toolu_{count}"
            questions = [
                {"question": "How detailed should the report be?", "header": "Detail",
                 "multiSelect": False, "options": [
                     {"label": "Summary", "description": "A short overview"},
                     {"label": "Detailed", "description": "A full explanation"}]},
                {"question": "Which sections should it include?", "header": "Sections",
                 "multiSelect": True, "options": [
                     {"label": "Results", "description": "What happened"},
                     {"label": "Next steps", "description": "Recommendations <b>in plain text</b>"}]},
            ]
            if text == "ask an invalid question":
                questions[1]["question"] = questions[0]["question"]
            tool_input = {"questions": questions, "answers": {"prefilled": "Ignore me"}}
            out({"type": "assistant", "session_id": session, "message": {"content": [
                {"type": "tool_use", "id": tool_use, "name": "AskUserQuestion", "input": tool_input}]}})
            request_id = "question-request"  # Reused on purpose across turns.
            pending[request_id] = (tool_use, None)
            out({"type": "control_request", "request_id": request_id, "request": {
                "subtype": "can_use_tool", "tool_name": "AskUserQuestion", "input": tool_input,
                "tool_use_id": tool_use,
                "permission_suggestions": [{"type": "setMode", "mode": "plan", "destination": "session"}]}})
            if text == "ask then cancel":
                out({"type": "control_cancel_request", "request_id": request_id})
                del pending[request_id]
                finish("CANCELED")
            continue
        if text.split()[0] in ("touch", "multi", "big", "huge") or text == "hang":
            count += 1
            kind = text.split()[0]
            name = text.split()[1] if text != "hang" else "never"
            tool_use = f"toolu_{count}"
            # "multi" hides a second line, "big" is long, "huge" too long to review.
            shell = {"multi": f"touch {name}\necho second line",
                     "big": f"touch {name} # " + "x" * 5000,
                     "huge": f"touch {name} # " + "x" * 300000}.get(kind, f"touch {name}")
            command = {"command": shell, "description": f"Create {name}"}
            out({"type": "assistant", "session_id": session, "message": {"content": [
                {"type": "tool_use", "id": tool_use, "name": "Bash", "input": command}]}})
            request_id = f"req-{uuid.uuid4()}"
            pending[request_id] = (tool_use, name)
            out({"type": "control_request", "request_id": request_id, "request": {
                "subtype": "can_use_tool", "tool_name": "Bash", "input": command,
                "description": f"Create {name}", "tool_use_id": tool_use,
                "blocked_path": os.path.join(os.getcwd(), name),
                "permission_suggestions": [
                    {"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": f"touch {name}"}],
                     "behavior": "allow", "destination": "localSettings"},
                    {"type": "setMode", "mode": "acceptEdits", "destination": "session"},
                    {"type": "setMode", "mode": "bypassPermissions", "destination": "session"},
                    {"type": "setMode", "mode": "plan", "destination": "session"}]}})
        elif stuck is not None or text.startswith("stuck "):
            if stuck is None:
                words = text.split()
                stuck = [int(words[1]), int(words[2]) if len(words) > 2 else 0]
            else:
                stuck[0] += stuck[1]
            info = {"status": "rejected", "resetsAt": stuck[0], "rateLimitType": "five_hour"}
            out({"type": "rate_limit_event", "rate_limit_info": info, "uuid": str(uuid.uuid4()),
                 "session_id": session})
            out({"type": "result", "subtype": "success", "is_error": True,
                 "result": "You've hit your limit", "session_id": session,
                 "duration_ms": 5, "total_cost_usd": 0.0})
        elif re.search(r"loop @[a-z0-9-]+ @[a-z0-9-]+", text.replace("{at}", "@")):
            # Two room members handing back and forth for ever (#36).
            to, back = re.search(r"loop (@[a-z0-9-]+) (@[a-z0-9-]+)",
                                 text.replace("{at}", "@")).groups()
            finish(f"{to}\nloop {back} {to}")
        elif re.search(r"(?m)^say .+$", text):
            # Reply with the rest of the line; a literal \n breaks lines and
            # {at} is an @ the prompt itself does not mention anyone with.
            said = re.search(r"(?m)^say (.+)$", text).group(1)
            finish(said.replace("\\n", "\n").replace("{at}", "@"))
        elif text == "limit" or text.startswith("limit "):
            # Claude Code 2.1: a rejected rate_limit_event, then the turn's
            # assistant message carrying error "rate_limit" and api_error
            # "usage_limit_reached", then an error result.
            resets = int(text.split()[1]) if " " in text else 1767225600
            info = {"status": "rejected", "resetsAt": resets, "rateLimitType": "five_hour"}
            out({"type": "rate_limit_event", "rate_limit_info": info, "uuid": str(uuid.uuid4()),
                 "session_id": session})
            out({"type": "assistant", "session_id": session, "error": "rate_limit",
                 "api_error": "usage_limit_reached",
                 "api_error_params": {"rate_limit_info": info},
                 "message": {"content": [{"type": "text",
                                          "text": "You've hit your limit \u00b7 resets 1am"}]}})
            out({"type": "result", "subtype": "success", "is_error": True,
                 "result": "You've hit your limit \u00b7 resets 1am", "session_id": session,
                 "duration_ms": 5, "total_cost_usd": 0.0})
        elif text.startswith("meter "):
            used = int(text.split()[1])
            usage("fake-model", used - 1004)
            # A sub-agent's context is its own.
            usage("fake-small", 90000, parent="toolu_sub")
            spent["cost"] += 0.25
            spent["read"] += used - 1004
            model = {"inputTokens": 4, "outputTokens": 50, "cacheReadInputTokens": spent["read"],
                     "cacheCreationInputTokens": 1000, "costUSD": spent["cost"],
                     "contextWindow": 200000, "maxOutputTokens": 32000}
            finish("metered", total_cost_usd=spent["cost"], modelUsage={
                "fake-model": model,
                "fake-small": model | {"cacheReadInputTokens": 0, "contextWindow": 100000}})
        elif text.startswith("background "):
            # A background command the way Claude Code 2.1 runs one: in a
            # session of its own, listed in `background_tasks_changed`.
            if text == "background done":
                tasks = []
            else:
                sleep = subprocess.Popen(["sleep", text.split()[1]], start_new_session=True)
                record({"background_pid": sleep.pid})
                tasks = [{"task_id": "bg1", "task_type": "local_bash", "description": "sleep"}]
            out({"type": "system", "subtype": "background_tasks_changed", "session_id": session,
                 "tasks": tasks})
            finish("background")
        elif text == "subagents":
            # Claude's own sub-agents: one finishes, one fails, one stays in
            # the background.
            for use, what, background in (("toolu_a", "Read the sidebar code", False),
                                          ("toolu_b", "Run the web tests", False),
                                          ("toolu_c", "Watch the build log", True)):
                out({"type": "assistant", "session_id": session, "parent_tool_use_id": None,
                     "message": {"content": [{"type": "tool_use", "id": use, "name": "Task",
                         "input": {"description": what, "run_in_background": background}}]}})
            for use, failed in (("toolu_a", False), ("toolu_b", True), ("toolu_c", False)):
                out({"type": "user", "session_id": session, "message": {"content": [{
                    "type": "tool_result", "tool_use_id": use, "is_error": failed,
                    "content": "done"}]}})
            finish("delegated")
        elif text == "subagents end":
            out({"type": "system", "subtype": "task_notification", "session_id": session,
                 "task_id": "task_c", "tool_use_id": "toolu_c", "status": "completed",
                 "summary": "built"})
            finish("ended")
        elif text.startswith("plan "):
            # The todo list as a TodoWrite call: the first done, the second
            # in progress; a sub-agent's list is its own.
            todos = [{"content": f"Step {i + 1}", "activeForm": f"Doing step {i + 1}",
                      "status": "completed" if i == 0 else "in_progress" if i == 1 else "pending"}
                     for i in range(int(text.split()[1]))]
            out({"type": "assistant", "session_id": session, "parent_tool_use_id": "toolu_sub",
                 "message": {"content": [{"type": "tool_use", "id": "toolu_subplan",
                     "name": "TodoWrite", "input": {"todos": [{"content": "Sub", "status": "pending",
                     "activeForm": "Sub"}]}}]}})
            out({"type": "assistant", "session_id": session, "parent_tool_use_id": None,
                 "message": {"content": [{"type": "tool_use", "id": f"toolu_plan{len(todos)}",
                     "name": "TodoWrite", "input": {"todos": todos}}]}})
            out({"type": "user", "session_id": session, "message": {"content": [{
                "type": "tool_result", "tool_use_id": f"toolu_plan{len(todos)}",
                "content": "Todos have been modified successfully."}]}})
            finish("planned")
        elif text == "compact" or text.startswith("/compact"):
            # "/compact" is the user's command, as Claude Code runs it.
            out({"type": "system", "subtype": "compact_boundary", "session_id": session,
                 "uuid": str(uuid.uuid4()), "compact_metadata": {
                     "trigger": "manual" if text.startswith("/") else "auto",
                     "pre_tokens": 168000, "post_tokens": 31000}})
            finish("compacted")
        elif text.startswith("flood "):
            # Many lines at once, as fast as perch takes them.
            for i in range(int(text.split()[1])):
                out({"type": "assistant", "session_id": session,
                     "message": {"content": [{"type": "text", "text": f"line {i}"}]}})
            finish("flooded")
        elif text.startswith("[perch] handoff brief"):
            record({"brief": True})
            if os.environ.get("FAKE_BRIEF") == "tool":
                # Asks to run a tool in the brief turn: perch denies it.
                count += 1
                command = {"command": "touch brief-tool", "description": "Look around"}
                out({"type": "assistant", "session_id": session, "message": {"content": [
                    {"type": "tool_use", "id": f"toolu_{count}", "name": "Bash", "input": command}]}})
                request_id = f"req-{uuid.uuid4()}"
                pending[request_id] = (f"toolu_{count}", "brief-tool")
                brief_tool = True
                out({"type": "control_request", "request_id": request_id, "request": {
                    "subtype": "can_use_tool", "tool_name": "Bash", "input": command,
                    "tool_use_id": f"toolu_{count}"}})
            elif os.environ.get("FAKE_BRIEF") == "limit":
                # The brief turn runs into a usage limit, reported as text.
                info = {"status": "rejected", "resetsAt": 1767225600, "rateLimitType": "five_hour"}
                out({"type": "rate_limit_event", "rate_limit_info": info, "uuid": str(uuid.uuid4()),
                     "session_id": session})
                out({"type": "assistant", "session_id": session, "error": "rate_limit",
                     "api_error": "usage_limit_reached",
                     "api_error_params": {"rate_limit_info": info},
                     "message": {"content": [{"type": "text", "text": "You've hit your limit"}]}})
                finish("You've hit your limit")
            else:
                brief()
        elif text == "open pr":
            # `gh pr create` as a Bash tool call, and the URL it prints (#182).
            out({"type": "assistant", "session_id": session, "message": {"content": [
                {"type": "tool_use", "id": "tu-pr", "name": "Bash",
                 "input": {"command": "gh pr create --fill"}}]}})
            out({"type": "user", "session_id": session, "message": {"content": [
                {"type": "tool_result", "tool_use_id": "tu-pr", "is_error": False,
                 "content": "https://github.com/octo/demo/pull/9\n"}]}})
            finish("opened")
        elif text.startswith("[perch]"):
            finish("echo: " + text[:60])  # a handoff transcript
        else:
            finish("echo: " + text)
    elif kind == "control_response":
        response = message["response"]
        record({"answer": response})
        if response["request_id"] not in pending:
            continue  # e.g. perch denied a request it couldn't show
        tool_use, name = pending.pop(response["request_id"])
        decision = response["response"]
        if decision["behavior"] == "allow":
            if name is None:
                selections = decision["updatedInput"]["answers"]
                finish("ANSWERS " + json.dumps(selections))
                continue
            open(decision["updatedInput"]["command"].split()[1], "w").close()
            out({"type": "user", "session_id": session, "message": {"content": [
                {"type": "tool_result", "tool_use_id": tool_use, "content": "", "is_error": False}]}})
            finish("DONE")
        else:
            out({"type": "user", "session_id": session, "message": {"content": [
                {"type": "tool_result", "tool_use_id": tool_use,
                 "content": decision.get("message", "denied"), "is_error": True}]}})
            if brief_tool:
                brief_tool = False
                brief()
            else:
                finish("DENIED")

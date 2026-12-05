import sys, os
S, out = sys.argv[1], sys.argv[2]
src = open(f"{S}/fake-claude.py").read()
ext = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "demo_claude_ext.py")).read()
def rep(s, a, b):
    assert a in s, a[:60]; return s.replace(a, b, 1)
src = rep(src, "pending = {}\ncount = 0", "pending = {}\ncount = 0\n" + ext)
src = rep(src, '        else:\n            finish("echo: " + text)\n    elif kind == "control_response":',
          '        elif demo_turn(text):\n            pass\n        else:\n            finish("echo: " + text)\n    elif kind == "control_response":')
src = rep(src, '        tool_use, name = pending.pop(response["request_id"])\n        decision = response["response"]\n',
          '        tool_use, name = pending.pop(response["request_id"])\n        decision = response["response"]\n'
          '        if name.startswith("demo:"):\n            demo_answer(name[5:], tool_use, decision)\n            continue\n')
src = rep(src, '"model": "fake-model", "permissionMode"', '"model": "sonnet", "permissionMode"')
open(f"{out}/demo-claude.py", "w").write(src); os.chmod(f"{out}/demo-claude.py", 0o755)
src = open(f"{S}/fake-codex.py").read()
ext = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "demo_codex_ext.py")).read()
src = src.replace("fake-codex-model", "gpt-codex")
src = rep(src, '"error": None, "startedAt": 1, "completedAt": 2, "durationMs": 5}}})\n\nfor line', '"error": None, "startedAt": 1, "completedAt": 2, "durationMs": int((_t.time() - T0[0]) * 1000) if T0[0] else 5}}})\n\nfor line')
src = rep(src, "\nfor line in sys.stdin:", "\n" + ext + "\nfor line in sys.stdin:")
src = rep(src, '        else:\n            item_note("item/completed", {"type": "reasoning", "id": f"rs_{count}",',
          '        elif demo_turn(turn, text):\n            pass\n        else:\n            item_note("item/completed", {"type": "reasoning", "id": f"rs_{count}",')
open(f"{out}/demo-codex.py", "w").write(src); os.chmod(f"{out}/demo-codex.py", 0o755)

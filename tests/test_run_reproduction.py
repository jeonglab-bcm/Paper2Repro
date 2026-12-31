import asyncio
import contextlib
import io
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from scripts import run_reproduction as runner


class RunnerTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name) / "home"
        self.work = Path(tmp.name) / "work"
        self.work.mkdir()
        self.paper = self.work / "PMC4079617"
        self.skill = self.home / ".claude/skills/paper2agent"
        source = Path(runner.__file__).resolve().parents[1] / "skills/paper2agent"
        self.skill.parent.mkdir(parents=True)
        self.skill.symlink_to(source, target_is_directory=True)
        self.calls = []
        self.result = dict(subtype="success", is_error=False, total_cost_usd=1.25)
        self.skills = ["paper2agent"]
        self.make_transcript = True
        self.session_symlink = None
        self.failure = False
        self.result_missing = False
        sdk = SimpleNamespace(
            query=self.query, ClaudeAgentOptions=SimpleNamespace,
            ResultMessage=Result, SystemMessage=System, HookMatcher=SimpleNamespace,
        )
        self.enterContext(patch.dict("sys.modules", {"claude_agent_sdk": sdk}))
        self.enterContext(patch.dict(os.environ, {"HOME": str(self.home),
                                                 "PAPER2REPRO_REDACT": "Jane Example"}, clear=True))

    async def query(self, *, prompt, options):
        prompts = [message async for message in prompt]
        self.calls.append((prompts, options))
        yield System(subtype="init", data={"skills": self.skills})
        if self.failure:
            raise RuntimeError("do not print private@example.org")
        self.assertEqual(list(self.paper.iterdir()), [])
        session_id = options.session_id
        if self.make_transcript:
            transcript = runner.native_transcript(self.home, self.paper, session_id)
            transcript.parent.mkdir(parents=True, exist_ok=True)
            rows = [
                dict(type="user", sessionId=session_id, timestamp="2026-01-01T00:00:00Z",
                     message=dict(content="Jane Example private@example.org /home/private/data")),
                dict(type="assistant", sessionId=session_id, timestamp="2026-01-01T00:01:00Z",
                     message=dict(id="msg", model="model", usage=dict(input_tokens=4, output_tokens=6),
                                  content=[dict(type="text", text="sk-" + "x" * 30)])),
            ]
            transcript.write_text("".join(json.dumps(row) + "\n" for row in rows))
        if self.session_symlink:
            (self.paper / "session").symlink_to(self.session_symlink, target_is_directory=True)
        if not self.result_missing:
            yield Result(session_id=session_id, **self.result)

    def run_cli(self, paper="PMC4079617", budget="50"):
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            status = runner.main(["--paper", paper, "--workspace", str(self.work), "--budget", budget])
        return status, output.getvalue()

    def test_sdk_and_native_redacted_ledger(self):
        self.assertEqual(self.run_cli(), (0, ""))
        prompts, options = self.calls[0]
        self.assertEqual(len(prompts), 1)
        self.assertIn("PMC4079617", prompts[0]["message"]["content"])
        self.assertEqual(prompts[0]["session_id"], options.session_id)
        self.assertEqual(options.cwd, str(self.paper))
        self.assertEqual(options.skills, ["paper2agent"])
        self.assertEqual(options.max_budget_usd, 50)
        self.assertIn("PreToolUse", options.hooks)
        session = self.paper / "session"
        ledger = json.loads((session / "ledger.json").read_text())
        self.assertEqual(ledger["cost_usd"], 1.25)
        self.assertEqual(ledger["tokens_all"]["total"], 10)
        self.assertEqual(ledger["wall_clock_minutes"], 1)
        self.assertEqual(ledger["session_id"], options.session_id)
        for path in session.iterdir():
            for value in ("Jane Example", "private@example.org", "/home/private", "sk-" + "x" * 30):
                self.assertNotIn(value, path.read_text())

    def test_rejected_results(self):
        for info in ({"total_cost_usd": 50.01}, {"total_cost_usd": None},
                     {"total_cost_usd": float("nan")}, {"is_error": True},
                     {"subtype": "error_max_budget_usd"}, {"permission_denials": [{}]}):
            with self.subTest(info=info):
                self.result = dict(subtype="success", is_error=False, total_cost_usd=1.25) | info
                self.assertNotEqual(self.run_cli()[0], 0)
                self.assertFalse((self.paper / "session").exists())

    def test_missing_transcript_or_result_and_private_exceptions(self):
        self.make_transcript = False
        self.assertNotEqual(self.run_cli()[0], 0)
        self.result_missing = True
        self.assertNotEqual(self.run_cli()[0], 0)
        self.failure = True
        status, output = self.run_cli()
        self.assertNotEqual(status, 0)
        self.assertNotIn("private@example.org", output)
        self.assertFalse((self.paper / "session").exists())

    def test_missing_skill_discovery(self):
        self.skills = []
        self.assertNotEqual(self.run_cli()[0], 0)
        self.assertFalse((self.paper / "session").exists())

    def test_invalid_and_nonempty_paths(self):
        self.assertNotEqual(self.run_cli(paper="../PMC4079617")[0], 0)
        self.assertNotEqual(self.run_cli(budget="NaN")[0], 0)
        self.paper.symlink_to(self.home, target_is_directory=True)
        self.assertNotEqual(self.run_cli()[0], 0)
        self.paper.unlink()
        self.paper.mkdir()
        (self.paper / ".hidden").touch()
        self.assertNotEqual(self.run_cli()[0], 0)
        self.assertEqual(self.calls, [])

    def test_existing_session_symlink_is_not_followed(self):
        self.session_symlink = self.home
        self.assertNotEqual(self.run_cli()[0], 0)
        self.assertFalse((self.home / "ledger.json").exists())

    def test_hook_paths(self):
        self.paper.mkdir()
        (self.paper / "escape").symlink_to(self.work, target_is_directory=True)
        hook = runner.path_guard(self.paper, self.skill.resolve())
        for tool, args, allowed in (
            ("Edit", {"file_path": "new.txt"}, True),
            ("Write", {"file_path": "../outside.txt"}, False),
            ("Write", {"file_path": "escape/outside.txt"}, False),
            ("Write", {"file_path": "session/ledger.json"}, False),
            ("Edit", {"file_path": str(self.skill / "SKILL.md")}, False),
            ("Read", {"file_path": str(self.skill / "SKILL.md")}, True),
            ("Grep", {"path": ".."}, False),
            ("Glob", {"pattern": "**/*.txt"}, True),
            ("Glob", {"pattern": "../*.txt"}, False),
            ("Bash", {"command": "git push origin topic"}, False),
            ("AskUserQuestion", {}, False),
            ("UnknownTool", {}, False),
        ):
            with self.subTest(tool=tool, args=args):
                decision = asyncio.run(hook(dict(tool_name=tool, tool_input=args, cwd=str(self.paper)), None, None))
                self.assertEqual(not decision, allowed)


class Result(SimpleNamespace):
    pass


class System(SimpleNamespace):
    pass

#!/usr/bin/env python3
"""Run one unattended Paper2Repro session in an externally sandboxed worker.

Install with `python -m pip install claude-agent-sdk==0.2.205` (Python 3.10+;
the SDK supplies Claude Code). Example:
  python scripts/run_reproduction.py --paper PMC4079617 --workspace /work --budget 50

Worker contract:
  * Mount the runner read-only and the unchanged skill tree read-only at
    $HOME/.claude/skills/paper2agent. Use a fresh private HOME with no user
    settings, credentials or other skills. Leave CLAUDE_CONFIG_DIR unset.
  * Mount /work writable, with a fresh or absent /work/<PMCID>; only that
    directory is for paper artifacts. Provide private writable temporary
    storage and $HOME/.claude/projects for Claude Code's native transcript.
    Keep raw transcripts private and ephemeral; never upload them.
  * Supply approved model authentication separately (prefer an isolated
    credential-injecting proxy). Expose no repository credentials, host
    config, agent sockets or other papers. Enforce filesystem, process,
    credential and network isolation externally, including for Bash and its
    children; permit only approved read/download endpoints and model traffic.
    Hooks are defense in depth, not a shell sandbox or a git policy engine.
  * Set PAPER2REPRO_REDACT (comma-separated) for additional names/handles.
    Never send secrets in prompts or tool inputs. Pattern checks cannot
    guarantee detection of arbitrary secrets or personal information.

The SDK spend limit is a stop threshold, not a hard billing ceiling: an
in-flight request can overshoot. Only a successful, measured, in-budget
session publishes the checked ledger. Reproduction checks and any VCS/PR
operations are the caller's responsibility; never publish a failed run.
"""

import argparse
import asyncio
from contextlib import aclosing
import json
import logging
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import uuid


EDITS = {"Edit": "file_path", "Write": "file_path", "NotebookEdit": "notebook_path"}
READS = {"Read": "file_path", "Glob": "path", "Grep": "path"}
TOOLS = sorted(EDITS.keys() | READS.keys() | {"Bash", "Skill", "TodoWrite", "WebFetch", "WebSearch"})
PUSH = re.compile(r"\bgit\b[^\n;&|]*\bpush\b", re.IGNORECASE)


class RunError(Exception):
    """A fixed, safe-to-print error (no SDK or transcript data)."""


def path_guard(root, skill):
    async def guard(data, _tool_use_id, _context):
        deny = {"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": "Tool or path excluded by the reproduction runner.",
        }}
        try:
            name, args = data["tool_name"], data["tool_input"]
            cwd = Path(data["cwd"]).resolve()
            if not cwd.is_relative_to(root):
                return deny
            if name in EDITS or name in READS:
                key = EDITS[name] if name in EDITS else READS[name]
                value = args.get(key, ".") if name in {"Glob", "Grep"} else args[key]
                if not isinstance(value, str) or not value or "\0" in value:
                    return deny
                if name == "Glob":
                    pattern = Path(args["pattern"])
                    if pattern.is_absolute() or ".." in pattern.parts:
                        return deny
                requested = cwd / value
                path = requested.resolve()
                if name in EDITS:
                    reserved = root / "session"
                    if (not path.is_relative_to(root) or path.is_relative_to(reserved)
                            or Path(os.path.abspath(requested)).is_relative_to(reserved)):
                        return deny
                elif not (path.is_relative_to(root) or path.is_relative_to(skill)):
                    return deny
            elif name == "Bash":
                if not args["command"].strip() or PUSH.search(args["command"]):
                    return deny
            elif name == "Skill":
                if args.get("skill") != "paper2agent":
                    return deny
            elif name not in TOOLS:
                return deny
        except (KeyError, OSError, RuntimeError, TypeError, ValueError, AttributeError):
            return deny
        return {}

    return guard


def native_transcript(home, root, session_id):
    project = re.sub(r"[^A-Za-z0-9]", "-", str(root))
    return home / ".claude/projects" / project / f"{session_id}.jsonl"


async def run_query(paper, root, skill, budget, session_id):
    from claude_agent_sdk import ClaudeAgentOptions, HookMatcher, ResultMessage, SystemMessage, query

    options = ClaudeAgentOptions(
        cwd=str(root),
        session_id=session_id,
        max_budget_usd=budget,
        skills=["paper2agent"],
        setting_sources=["user"],
        system_prompt={"type": "preset", "preset": "claude_code"},
        strict_mcp_config=True,
        permission_mode="dontAsk",
        tools=TOOLS,
        allowed_tools=TOOLS,
        hooks={"PreToolUse": [HookMatcher(hooks=[path_guard(root, skill)])]},
        env={"PAPER2REPRO_REDACT": "", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1"},
        stderr=lambda _: None,
    )
    text = (
        f"Use the installed paper2agent skill to reproduce {paper} with its Paper2Repro workflow. "
        "The current working directory is the paper directory: put the paper artifacts here, "
        "not in a nested PMCID directory. Run the skill's automated checks and report any "
        "limitations without fabricating results. Do not request input or manual reviews. "
        "Do not publish, push, open a PR, or write session ledgers; the caller handles those steps."
    )

    async def prompt():
        yield {"type": "user", "message": {"role": "user", "content": text},
               "parent_tool_use_id": None, "session_id": session_id}

    result = None
    initialized = False
    async with aclosing(query(prompt=prompt(), options=options)) as messages:
        async for message in messages:
            if isinstance(message, SystemMessage) and message.subtype == "init":
                if "paper2agent" not in message.data.get("skills", []):
                    raise RunError("Claude Code did not discover the installed paper2agent skill.")
                initialized = True
            if isinstance(message, ResultMessage):
                if result is not None:
                    raise RunError("Unexpected multiple SDK results.")
                result = message
    if not initialized or result is None or result.session_id != session_id:
        raise RunError("Missing or mismatched SDK session result.")
    if result.subtype == "error_max_budget_usd":
        raise RunError("SDK stopped at the budget limit.")
    if result.subtype != "success" or result.is_error or getattr(result, "errors", None):
        raise RunError("SDK reported a failed run.")
    if getattr(result, "permission_denials", None) or getattr(result, "deferred_tool_use", None):
        raise RunError("SDK reported denied or deferred tool use.")
    if getattr(result, "terminal_reason", None) not in (None, "completed"):
        raise RunError("SDK did not complete the turn.")
    cost = result.total_cost_usd
    if type(cost) not in (float, int) or not math.isfinite(cost) or cost < 0:
        raise RunError("SDK did not report a valid measured cost.")
    if cost > budget:
        raise RunError("Measured cost exceeded the budget.")
    return cost


def publish_ledger(script, transcript, root, session_id, cost):
    if not transcript.is_file() or transcript.is_symlink() or transcript.resolve() != transcript:
        raise RunError("Claude Code's native transcript is missing or unsafe.")
    final = root / "session"
    if root.resolve() != root or os.path.lexists(final):
        raise RunError("Runner output path is unsafe or already exists.")

    def render(*args):
        status = subprocess.run(
            [sys.executable, str(script), "--project-dir", str(root), *args],
            cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            check=False,
        )
        if status.returncode:
            raise RunError("Ledger rendering or redaction check failed.")

    # Keep partial or rejected output private and publish both files together.
    with tempfile.TemporaryDirectory(prefix=".ledger-", dir=root) as temporary:
        stage = Path(temporary) / "session"
        render("--transcript", str(transcript), "--out", str(stage))
        path = stage / "ledger.json"
        ledger = json.loads(path.read_text(encoding="utf-8"))
        if (ledger["session_id"] != session_id or ledger["human_prompts"] < 1
                or ledger["assistant_responses"] < 1):
            raise RunError("Native transcript did not contain the expected session.")
        ledger["cost_usd"] = cost
        path.write_text(json.dumps(ledger, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        render("--check", str(stage))
        if os.path.lexists(final):
            raise RunError("Runner output path already exists.")
        stage.rename(final)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--paper", required=True)
    parser.add_argument("--workspace", required=True, type=Path)
    parser.add_argument("--budget", required=True, type=float)
    args = parser.parse_args(argv)
    # SDK transport logging may contain raw tool or subprocess data.
    sdk_logger = logging.getLogger("claude_agent_sdk")
    sdk_logger.addHandler(logging.NullHandler())
    sdk_logger.propagate = False
    try:
        if not re.fullmatch(r"PMC[1-9][0-9]*", args.paper):
            raise RunError("Paper must be a PMCID (for example PMC4079617).")
        if not math.isfinite(args.budget) or args.budget <= 0:
            raise RunError("Budget must be a finite positive USD amount.")
        home = Path.home().resolve(strict=True)
        if os.environ.get("CLAUDE_CONFIG_DIR"):
            raise RunError("Use a private HOME with CLAUDE_CONFIG_DIR unset.")
        skill = (home / ".claude/skills/paper2agent").resolve(strict=True)
        ledger_script = skill / "paper2repro/scripts/session_ledger.py"
        if not (skill / "SKILL.md").is_file() or not ledger_script.is_file():
            raise RunError("The installed paper2agent skill or ledger renderer is missing.")
        workspace = args.workspace.resolve(strict=True)
        root = workspace / args.paper
        if root.is_symlink():
            raise RunError("Paper directory must not be a symlink.")
        root.mkdir(mode=0o700, exist_ok=True)
        if any(root.iterdir()):
            raise RunError("Paper directory must be empty.")
        session_id = str(uuid.uuid4())
        transcript = native_transcript(home, root, session_id)
        cost = asyncio.run(run_query(args.paper, root, skill, args.budget, session_id))
        publish_ledger(ledger_script, transcript, root, session_id, cost)
    except RunError as exc:
        print(f"run_reproduction: {exc}", file=sys.stderr)
        return 1
    except ImportError:
        print("run_reproduction: install claude-agent-sdk==0.2.205.", file=sys.stderr)
        return 1
    except (Exception, KeyboardInterrupt):
        print("run_reproduction: setup, SDK, or ledger processing failed.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

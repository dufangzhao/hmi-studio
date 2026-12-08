#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Thin cross-platform wrapper for dispatching T3 Code `delegate_task` via ACP fallback.

Reads a UTF-8 JSON payload from a file path or `-` (stdin), re-encodes it with
`ensure_ascii=True` to avoid Windows/PowerShell encoding corruption of non-ASCII
text, forwards it to `delegate_task -`, and passes through stdout, stderr, and
exit code untouched.

Usage:
    py -3 ./.trellis/scripts/delegate_task.py payload.json
    py -3 ./.trellis/scripts/delegate_task.py - < payload.json
    python3 ./.trellis/scripts/delegate_task.py payload.json
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path


def _read_payload(source: str) -> bytes:
    if source == "-":
        raw = sys.stdin.buffer.read().decode("utf-8-sig")
    else:
        path = Path(source)
        if not path.is_file():
            raise FileNotFoundError(f"Payload file not found: {source}")
        raw = path.read_text(encoding="utf-8-sig")

    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid JSON payload ({source}): {exc}") from exc

    if not isinstance(payload, dict):
        raise ValueError("Delegate payload must be a JSON object.")

    return json.dumps(payload, ensure_ascii=True).encode("ascii")


def _resolve_command() -> tuple[list[str], dict[str, str]]:
    env = os.environ.copy()

    mcp_call = env.get("T3_ACP_MCP_CALL", "").strip()
    if mcp_call:
        resolved = shutil.which(mcp_call) or mcp_call
        return [resolved, "delegate_task", "-"], env

    mcp_node = env.get("T3_ACP_MCP_NODE", "").strip()
    if mcp_node:
        env["ELECTRON_RUN_AS_NODE"] = "1"
        cmd = [mcp_node]
        entrypoint = env.get("T3_ACP_MCP_ENTRYPOINT", "").strip()
        if entrypoint:
            cmd.append(entrypoint)
        cmd.extend(["acp-mcp-call", "delegate_task", "-"])
        return cmd, env

    raise RuntimeError(
        "Neither T3_ACP_MCP_CALL nor T3_ACP_MCP_NODE is set in the environment."
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Forward a UTF-8 JSON payload to T3 Code ACP delegate_task."
    )
    parser.add_argument(
        "payload",
        help="Path to UTF-8 JSON payload file, or '-' to read from stdin.",
    )
    args = parser.parse_args(argv)

    try:
        encoded = _read_payload(args.payload)
        cmd, env = _resolve_command()
    except (FileNotFoundError, OSError, UnicodeDecodeError, ValueError, RuntimeError) as exc:
        print(f"delegate_task.py: {exc}", file=sys.stderr)
        return 2

    try:
        completed = subprocess.run(cmd, input=encoded, env=env, check=False)
    except OSError as exc:
        print(f"delegate_task.py: failed to execute {cmd[0]!r}: {exc}", file=sys.stderr)
        return 127

    return completed.returncode


if __name__ == "__main__":
    raise SystemExit(main())

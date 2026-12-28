#!/usr/bin/env python3
"""Deterministic TUI regression checks driven through a real pty.

Runs on Linux and macOS (used by CI); no network/model call is made.
"""
import fcntl
import json
import os
import pty
import re
import select
import shutil
import signal
import struct
import sys
import tempfile
import termios
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")


def clean(data: bytes) -> str:
    text = data.decode("utf-8", "replace")
    text = ANSI.sub("", text)
    return text.replace("\r", "")


class Tui:
    def __init__(self, root: Path, workspace: Path):
        self.master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 0, 0))
        env = os.environ.copy()
        env.update(
            {
                "BYT_CONFIG_PATH": str(root / "home" / "config.json"),
                "BYT_SESSIONS_DIR": str(root / "sessions"),
                "TERM": "xterm-256color",
                "CI": "true",
            }
        )
        self.buffer = b""
        self.pid = os.fork()
        if self.pid == 0:
            try:
                os.close(self.master)
                os.setsid()
                fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
                os.dup2(slave, 0)
                os.dup2(slave, 1)
                os.dup2(slave, 2)
                if slave > 2:
                    os.close(slave)
                os.chdir(ROOT)
                os.execvpe(
                    "node",
                    [
                        "node",
                        "--import",
                        "tsx",
                        "src/cli.ts",
                        "--tui",
                        "--no-session",
                        "-C",
                        str(workspace),
                        "--model",
                        "mock-model",
                        "--base-url",
                        "http://127.0.0.1:9/v1",
                        "--api-key",
                        "x",
                    ],
                    env,
                )
            finally:
                os._exit(127)
        os.close(slave)
        self.status = None

    def read_for(self, seconds: float) -> None:
        end = time.time() + seconds
        while time.time() < end:
            ready, _, _ = select.select([self.master], [], [], 0.05)
            if not ready:
                continue
            try:
                chunk = os.read(self.master, 65536)
            except OSError:
                return
            if not chunk:
                return
            self.buffer += chunk

    def poll(self):
        if self.status is not None:
            return self.status
        try:
            waited, status = os.waitpid(self.pid, os.WNOHANG)
        except ChildProcessError:
            return 0
        if waited == 0:
            return None
        self.status = os.waitstatus_to_exitcode(status)
        return self.status

    def wait_text(self, needle: str, label: str, timeout: float = 10.0) -> None:
        end = time.time() + timeout
        while time.time() < end:
            if needle in clean(self.buffer):
                return
            self.read_for(0.1)
        raise AssertionError(
            f"timeout waiting for {label!r} ({needle!r}); status={self.poll()}; tail:\n{clean(self.buffer)[-1500:]}"
        )

    def send(self, data: bytes) -> None:
        os.write(self.master, data)

    def type_line(self, text: str) -> None:
        self.send(text.encode())
        self.wait_text(text, f"echo {text}", timeout=5.0)
        self.read_for(0.2)
        self.send(b"\r")

    def wait_exit(self, timeout: float = 6.0) -> int:
        end = time.time() + timeout
        while time.time() < end:
            self.read_for(0.1)
            code = self.poll()
            if code is not None:
                return code
        self.close()
        raise AssertionError("TUI process did not exit in time; tail:\n" + clean(self.buffer)[-1500:])

    def close(self) -> None:
        try:
            if self.poll() is None:
                os.killpg(self.pid, signal.SIGKILL)
                _, status = os.waitpid(self.pid, 0)
                self.status = os.waitstatus_to_exitcode(status)
        except Exception:
            pass
        try:
            os.close(self.master)
        except OSError:
            pass

def scenario_help(root: Path, workspace: Path) -> None:
    tui = Tui(root, workspace)
    try:
        tui.wait_text("byt-harness", "header")
        tui.wait_text("Enter to send", "input ready")
        tui.type_line("/help")
        tui.wait_text("/help \u00b7 /clear", "help text")
        tui.wait_text("Ctrl+P file picker", "file picker hint")
        tui.type_line("/model")
        tui.wait_text("model mock-model", "model command")
        tui.type_line("/exit")
        code = tui.wait_exit()
        assert code == 0, f"/exit returned {code}"
    finally:
        tui.close()


def scenario_picker(root: Path, workspace: Path) -> None:
    tui = Tui(root, workspace)
    try:
        tui.wait_text("byt-harness", "header")
        tui.wait_text("Enter to send", "input ready")
        tui.read_for(0.2)
        tui.send(b"\x10")  # Ctrl+P
        tui.wait_text("Files", "file picker")
        tui.wait_text("src/beta.ts", "file list")
        tui.send(b"be")
        tui.read_for(0.25)
        tui.wait_text("filter: be", "picker filter")
        tui.send(b"\r")
        tui.wait_text("inserted @src/beta.ts", "picker insertion")
        tui.wait_text("@src/beta.ts", "inserted mention in composer")
        tui.send(b"\x03")  # Ctrl+C exits when idle
        code = tui.wait_exit()
        assert code == 0, f"Ctrl+C returned {code}"
    finally:
        tui.close()


def main() -> int:
    root = Path(tempfile.mkdtemp(prefix="byt-tui-e2e-"))
    workspace = root / "workspace"
    (workspace / "src").mkdir(parents=True)
    (workspace / "docs").mkdir(parents=True)
    (root / "home").mkdir()
    (root / "sessions").mkdir()
    (workspace / "alpha.ts").write_text("alpha\n")
    (workspace / "src" / "beta.ts").write_text("beta\n")
    (workspace / "docs" / "gamma.md").write_text("gamma\n")
    try:
        scenario_help(root, workspace)
        scenario_picker(root, workspace)
        print(json.dumps({"ok": True, "checks": ["help", "model-command", "exit", "ctrl-p-picker", "filter", "insert-mention"]}, indent=2))
        return 0
    except Exception as error:
        print(error, file=sys.stderr)
        return 1
    finally:
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())

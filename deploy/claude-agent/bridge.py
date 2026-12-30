"""Runs the official Claude Code program for IAUT's External Agent option.

GET /status and POST /run are described in internal/agent/agent.go. Only IAUT knows the key, and it
accepts requests from its main account alone. Claude Code signs in and stores its own login; this
program never reads it.
"""
import hmac
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WORK = Path(os.environ.get("WORK_DIR", "/work"))
KEY = os.environ.pop("AGENT_KEY", "")  # removed, so that Claude Code does not inherit it
MAX_FILE = 410 << 20
MAX_TASK = 64 << 20
MAX_SECONDS = 60 * 60
PING = 5

slots = threading.BoundedSemaphore(2)  # a chat stays possible during a long scan


class Refused(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def stop(process):
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def command(model, folder):
    # Commands always run in the sandbox of managed-settings.json, which also hides the login.
    return ["claude", "--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
            "--model", model, "--permission-mode", "dontAsk", "--disallowedTools", "WebFetch,WebSearch",
            "--allowedTools", f"Edit(/{folder}/**)", "--setting-sources", "user",
            "--strict-mcp-config", "--no-session-persistence"]


def content(task):
    """The message for Claude Code: pictures first, then the instructions."""
    prompt, images, model = task["prompt"], task.get("images") or [], task["model"]
    if not isinstance(prompt, str) or not prompt or not all(isinstance(image, str) for image in images):
        raise ValueError
    if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{0,99}", model):
        raise ValueError
    blocks = [{"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": image}} for image in images]
    return model, blocks + [{"type": "text", "text": prompt}]


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def reply(self, status, value):
        raw = json.dumps(value).encode()
        self.close_connection = True
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(raw)

    def answer(self, action):
        try:
            if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), b"Bearer " + KEY.encode()):
                raise Refused(403, "only IAUT can use this agent")
            action()
        except Refused as error:
            self.reply(error.status, {"error": str(error)})
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def do_GET(self):
        if self.path == "/health":
            self.reply(200, {})
        else:
            self.answer(self.status if self.path == "/status" else self.unknown)

    def do_POST(self):
        self.answer(self.run if self.path == "/run" else self.unknown)

    def unknown(self):
        raise Refused(404, "not available")

    def status(self):
        def ask(*args):
            return subprocess.run(["claude", *args], cwd=WORK, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=12)
        try:
            version, login = ask("--version"), ask("auth", "status")
        except (OSError, subprocess.TimeoutExpired):
            raise Refused(503, "Claude Code did not answer") from None
        self.reply(200, {"agent": "claude-code", "version": version.stdout.split(" ")[0].strip(), "signedIn": login.returncode == 0})

    def read(self, size):
        while size > 0:
            data = self.rfile.read(min(size, 1 << 20))
            if not data:
                raise Refused(400, "incomplete request")
            size -= len(data)
            yield data

    def run(self):
        try:
            total, size = int(self.headers["Content-Length"]), int(self.headers["X-Task-Length"])
        except (TypeError, ValueError):
            raise Refused(400, "invalid request") from None
        if not 0 < size <= MAX_TASK or not size <= total <= size + MAX_FILE:
            raise Refused(413, "the request is too large")
        if not slots.acquire(blocking=False):
            raise Refused(429, "Claude Code is busy with other tasks")
        folder = WORK / ("task_" + secrets.token_hex(16))
        try:
            try:
                model, message = content(json.loads(b"".join(self.read(size))))
            except (ValueError, KeyError, TypeError, AttributeError):
                raise Refused(400, "invalid task") from None
            folder.mkdir(mode=0o700)
            if total > size:
                with open(folder / "scan.zip", "wb") as out:
                    for data in self.read(total - size):
                        out.write(data)
            self.work(folder, model, message)
        finally:
            shutil.rmtree(folder, ignore_errors=True)
            slots.release()

    def event(self, kind, **fields):
        self.wfile.write(json.dumps({"event": kind, **fields}).encode() + b"\n")
        self.wfile.flush()

    def work(self, folder, model, message):
        with open(folder / ".errors", "w+b") as errors:
            process = subprocess.Popen(command(model, folder), cwd=folder, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                       stderr=errors, start_new_session=True)
            lines, changed = [], threading.Condition()

            def feed():
                try:
                    process.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": message}}).encode() + b"\n")
                    process.stdin.close()
                except OSError:
                    pass

            def read():
                for line in process.stdout:
                    with changed:
                        lines.append(line)
                        changed.notify()
                with changed:
                    lines.append(None)
                    changed.notify()

            threading.Thread(target=feed, daemon=True).start()
            threading.Thread(target=read, daemon=True).start()
            try:
                self.close_connection = True
                self.send_response(200)
                self.send_header("Content-Type", "application/x-ndjson")
                self.send_header("Connection", "close")
                self.end_headers()
                result, runs, deadline = None, 0, time.monotonic() + MAX_SECONDS
                while True:
                    with changed:
                        if not lines:
                            changed.wait(PING)
                        line = lines.pop(0) if lines else b""
                    if line is None:
                        break
                    if time.monotonic() > deadline:
                        self.event("error", message="Claude Code did not finish in time")
                        return
                    if not line:
                        self.event("ping")  # also notices when IAUT has gone
                        continue
                    try:
                        item = json.loads(line)
                    except ValueError:
                        continue
                    if item.get("type") == "result":
                        result = item
                    elif item.get("type") == "assistant":
                        used = sum(block.get("type") == "tool_use" for block in item["message"].get("content", []))
                        if used:
                            runs += used
                            self.event("progress", runs=runs)
                if result is None or result.get("is_error") or not isinstance(result.get("result"), str):
                    errors.seek(0)
                    reason = (result or {}).get("result") or (result or {}).get("subtype") or errors.read(300).decode(errors="replace") or "it stopped unexpectedly"
                    self.event("error", message="Claude Code: " + str(reason)[:300])
                else:
                    self.event("result", text=result["result"])
            finally:
                stop(process)
                process.wait()


if __name__ == "__main__":
    if len(KEY) < 24:
        raise SystemExit("AGENT_KEY must be set to a random value of at least 24 characters")
    for old in WORK.glob("task_*"):  # left by an interrupted run
        shutil.rmtree(old, ignore_errors=True)
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()

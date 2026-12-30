"""Tests the Claude Code bridge and gate with made-up data; a stand-in replaces `claude`."""
import http.client
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).parent / "claude-agent"
KEY = "made-up-key-for-tests-only"
CLAUDE = """#!/usr/bin/env python3
import json, os, sys, time
assert not any(KEY in value for value in os.environ.values())
if sys.argv[1:] == ["--version"]: print("1.2.3 (Claude Code)"); sys.exit()
if sys.argv[1:] == ["auth", "status"]: sys.exit(0 if os.path.exists(os.environ["CLAUDE_CONFIG_DIR"]) else 1)
task = json.loads(sys.stdin.readline())["message"]["content"]
text = task[-1]["text"]
if text == "wait": time.sleep(60)
if text == "signed out":
    print(json.dumps({"type": "result", "is_error": True, "result": "Not logged in"})); sys.exit(1)
print(json.dumps({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Bash"}]}}), flush=True)
print(json.dumps({"type": "result", "is_error": False, "result": f"{len(task)} {sorted(os.listdir())} " + (open("scan.zip").read() if os.path.exists("scan.zip") else "")}))
"""


def free_ports(count):
    sockets = [socket.create_server(("127.0.0.1", 0)) for _ in range(count)]
    ports = [s.getsockname()[1] for s in sockets]
    for s in sockets:
        s.close()
    return ports


class Bridge(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.TemporaryDirectory()
        cls.root = root = Path(cls.dir.name)
        (root / "bin").mkdir()
        (root / "work").mkdir()
        (root / "bin/claude").write_text(CLAUDE.replace("KEY", repr(KEY)))
        (root / "bin/claude").chmod(0o755)
        bridge, cls.gate, cls.proxy = free_ports(3)
        code = (HERE / "bridge.py").read_text().replace('("0.0.0.0", 8080)', f'("127.0.0.1", {bridge})').replace("PING = 5", "PING = 0.2")
        gate = (HERE / "gate.py").read_text().replace('"0.0.0.0", 8090', f'"127.0.0.1", {cls.gate}').replace('"0.0.0.0", 3128', f'"127.0.0.1", {cls.proxy}')
        gate = gate.replace("BRIDGE, 8080", f'"127.0.0.1", {bridge}')
        env = {"PATH": f"{root}/bin:{os.environ['PATH']}", "WORK_DIR": str(root / "work"), "AGENT_KEY": KEY, "CLAUDE_CONFIG_DIR": str(root / "login")}
        cls.processes = [subprocess.Popen([sys.executable, "-c", source], env=env, stdout=subprocess.DEVNULL) for source in (code, gate)]
        for port in (bridge, cls.gate, cls.proxy):
            for _ in range(100):
                try:
                    socket.create_connection(("127.0.0.1", port), 1).close()
                    break
                except OSError:
                    time.sleep(0.05)

    @classmethod
    def tearDownClass(cls):
        for process in cls.processes:
            process.kill()
            process.wait()
        cls.dir.cleanup()

    def call(self, method, path, body=b"", headers=None, key=KEY, wait=True):
        connection = http.client.HTTPConnection("127.0.0.1", self.gate, timeout=10)
        connection.request(method, path, body, {"Authorization": "Bearer " + key, **(headers or {})})
        response = connection.getresponse()
        return (response.status, response.read().decode()) if wait else response

    def run_task(self, prompt="go", file=b"", model="claude", images=(), **options):
        task = json.dumps({"prompt": prompt, "model": model, "images": images}).encode()
        return self.call("POST", "/run", task + file, {"X-Task-Length": str(len(task))}, **options)

    def assert_clean(self):
        for _ in range(50):
            if not list((self.root / "work").iterdir()):
                return
            time.sleep(0.05)
        self.fail("task files were left behind")

    def test_answers_with_and_without_a_scan_and_keeps_nothing(self):
        status, text = self.run_task(file=b"made-up scan", images=["aaaa"])
        events = [json.loads(line) for line in text.splitlines()]
        self.assertEqual((status, events[0]), (200, {"event": "progress", "runs": 1}))
        self.assertEqual(events[-1], {"event": "result", "text": "2 ['.errors', 'scan.zip'] made-up scan"})
        self.assertIn("1 ['.errors'] ", self.run_task()[1])
        self.assert_clean()

    def test_refuses_callers_without_the_key(self):
        for key in ("", "wrong"):
            self.assertEqual(self.run_task(key=key)[0], 403)
            self.assertEqual(self.call("GET", "/status", key=key)[0], 403)

    def test_refuses_invalid_tasks(self):
        for change in ({"prompt": ""}, {"model": "--help"}, {"model": "../x"}, {"images": [1]}):
            self.assertEqual(self.run_task(**change)[0], 400, change)
        self.assertEqual(self.call("POST", "/run", b"{}")[0], 400)
        self.assertEqual(self.call("POST", "/v1/messages", b"{}")[0], 404)
        self.assert_clean()

    def test_reports_the_login_but_never_shows_it(self):
        self.assertEqual(json.loads(self.call("GET", "/status")[1]), {"agent": "claude-code", "version": "1.2.3", "signedIn": False})
        (self.root / "login").write_text("made-up login")
        self.assertEqual(json.loads(self.call("GET", "/status")[1]), {"agent": "claude-code", "version": "1.2.3", "signedIn": True})
        (self.root / "login").unlink()
        self.assertIn('{"event": "error", "message": "Claude Code: Not logged in"}', self.run_task("signed out")[1])

    def test_stops_when_iaut_leaves(self):
        waiting = [self.run_task("wait", wait=False) for _ in range(2)]
        self.assertEqual(self.run_task()[0], 429)
        for response in waiting:
            response.close()
        for _ in range(50):
            status, _text = self.run_task()
            if status == 200:
                break
            time.sleep(0.1)
        self.assertEqual(status, 200)
        self.assert_clean()

    def test_gate_lets_out_only_what_claude_needs(self):
        for target in ("192.0.2.1:443", "example.com:443", "api.anthropic.com:80", "api.anthropic.com.example.com:443"):
            with socket.create_connection(("127.0.0.1", self.proxy), 5) as s:
                s.sendall(f"CONNECT {target} HTTP/1.1\r\n\r\n".encode())
                self.assertIn(b"403", s.recv(100), target)


if __name__ == "__main__":
    unittest.main()

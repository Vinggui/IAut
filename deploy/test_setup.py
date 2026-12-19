"""Exercise the setup wizard without Docker privileges, network, or live devices."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
DOCKER = """#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
with open(os.environ["DOCKER_CALLS"], "a") as log:
    log.write(json.dumps(args) + "\\n")
if args == ["info"] and os.environ.get("DENY_DOCKER") == "1":
    sys.exit(1)
if "pull" in args and os.environ.get("FAIL_MODEL") == "1":
    sys.exit("model download failed")
if "logs" in args:
    print("#" * 31 + " Token " + "#" * 32)
    print("#  " + "a" * 64 + "  #")
    print("#" * 70)
    print("restarted")
    print("#" * 31 + " Token " + "#" * 32)
    print("#  " + "b" * 64 + "  #")
    print("#" * 70)
    if os.environ.get("CLAIMED") == "1":
        print("IAUT setup is already complete; use a connection invitation.")
if "curl" in args:
    if args[-1].endswith("/api/tags"):
        print('{"models":[{"name":"qwen3.5:9b"}]}')
    else:
        print('{"data":[{"id":"Systran/faster-whisper-small"}]}')
"""


class SetupTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="iaut-setup-test-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root / "deploy").mkdir()
        for name in ("setup.sh", "compose.yaml", "deploy/iaut.container.json",
                     "deploy/compose.gpu.yaml", "deploy/compose.whisper-gpu.yaml"):
            shutil.copyfile(ROOT / name, self.root / name)
        tools = self.root / "tools"
        tools.mkdir()
        docker = tools / "docker"
        docker.write_text(DOCKER)
        docker.chmod(0o700)
        self.calls = self.root / "calls.jsonl"
        self.env = dict(os.environ, PATH=str(tools) + os.pathsep + os.environ["PATH"], DOCKER_CALLS=str(self.calls))

    def run_setup(self, *args, answers=""):
        return subprocess.run(
            ["bash", "setup.sh", *args], input=answers, text=True,
            cwd=self.root, env=self.env, capture_output=True, timeout=15,
        )

    def test_defaults_and_no_overwrite(self):
        first = self.run_setup("--defaults", "--configure-only")
        self.assertEqual(first.returncode, 0, first.stderr)
        path = self.root / "deploy/generated/iaut.json"
        saved = path.read_text()
        self.assertNotIn("initial_ai", json.loads(saved))
        self.assertIn("IAUT_BUILD_TARGET=iaut\n", (self.root / "deploy/generated/.env").read_text())
        self.assertEqual(path.stat().st_mode & 0o777, 0o644)
        second = self.run_setup("--defaults", "--configure-only")
        self.assertNotEqual(second.returncode, 0)
        self.assertEqual(path.read_text(), saved)
        self.assertNotIn(["info"], [json.loads(line) for line in self.calls.read_text().splitlines()])

    def test_bundled_models_and_gpu_selection(self):
        # Port zero is not a user option; reserve then release a real ephemeral port for this test.
        import socket
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        result = self.run_setup(answers=f'My "Home"\nyes\n{port}\nbundled\nyes\nqwen3.5:9b\nbundled\nSystran/faster-whisper-small\nno\nno\n')
        self.assertEqual(result.returncode, 0, result.stderr)
        directory = self.root / "deploy/generated"
        cfg = json.loads((directory / "iaut.json").read_text())
        self.assertEqual(cfg["name"], 'My "Home"')
        self.assertEqual(cfg["initial_ai"]["autonomy"], "query")
        self.assertEqual(cfg["initial_ai"]["local"]["endpoint"], "http://ollama:11434")
        self.assertEqual(cfg["initial_ai"]["messaging"]["transcriptionUrl"], "http://whisper:8000/v1/audio/transcriptions")
        self.assertFalse(cfg["initial_ai"]["messaging"]["telegramEnabled"])
        self.assertIn("COMPOSE_PROFILES=ai,voice", (directory / ".env").read_text())
        self.assertIn("deploy/compose.gpu.yaml", (directory / "compose.sh").read_text())
        self.assertNotIn("deploy/compose.whisper-gpu.yaml", (directory / "compose.sh").read_text())
        calls = self.calls.read_text()
        self.assertIn('"pull", "qwen3.5:9b"', calls)
        self.assertIn('"restart", "iaut"', calls)
        self.assertIn("Services and selected models are ready", result.stdout)
        self.assertIn("#" * 31 + " Token " + "#" * 32 + "\n#  " + "b" * 64 + "  #\n" + "#" * 70, result.stdout)
        self.assertNotIn("a" * 64, result.stdout)

    def test_whisper_gpu_selection_is_independent_of_ollama(self):
        import socket
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        result = self.run_setup(answers=(
            f"Home\nno\n{port}\nexisting\nhttp://host.docker.internal:11434\nqwen3.5:9b\n"
            "bundled\nSystran/faster-whisper-small\nyes\nno\n"
        ))
        self.assertEqual(result.returncode, 0, result.stderr)
        helper = (self.root / "deploy/generated/compose.sh").read_text()
        self.assertNotIn("deploy/compose.gpu.yaml", helper)
        self.assertIn("deploy/compose.whisper-gpu.yaml", helper)

    def test_local_compose_override_is_optional_and_loaded_on_each_run(self):
        result = self.run_setup("--defaults", "--configure-only")
        self.assertEqual(result.returncode, 0, result.stderr)
        helper = self.root / "deploy/generated/compose.sh"

        def compose_call():
            result = subprocess.run([str(helper), "config", "--quiet"], cwd=self.root,
                                    env=self.env, capture_output=True, text=True, timeout=15)
            self.assertEqual(result.returncode, 0, result.stderr)
            return json.loads(self.calls.read_text().splitlines()[-1])

        self.assertNotIn("compose.override.yaml", compose_call())
        local = self.root / "compose.override.yaml"
        local.write_text("services:\n  iaut:\n    environment:\n      LOCAL_TEST: yes\n")
        args = compose_call()
        self.assertIn("compose.override.yaml", args)
        self.assertEqual(args[args.index("compose.override.yaml") - 1], "-f")
        local.unlink()
        self.assertNotIn("compose.override.yaml", compose_call())

    def test_cloudflared_selection_is_persisted_without_enabling_a_tunnel(self):
        result = self.run_setup("--configure-only", answers="Home\nno\n8080\nnone\nyes\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        directory = self.root / "deploy/generated"
        self.assertIn("IAUT_BUILD_TARGET=iaut-cloudflared\n", (directory / ".env").read_text())
        self.assertNotIn("cloudflared", json.loads((directory / "iaut.json").read_text()))

    def test_invalid_cloudflared_selection_does_not_create_config(self):
        result = self.run_setup("--configure-only", answers="Home\nno\n8080\nnone\nmaybe\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Choose yes or no", result.stderr)
        self.assertFalse((self.root / "deploy/generated").exists())

    def test_denied_docker_and_invalid_port_leave_no_config(self):
        self.env["DENY_DOCKER"] = "1"
        result = self.run_setup("--defaults")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Cannot access Docker", result.stderr)
        self.assertFalse((self.root / "deploy/generated").exists())
        self.env.pop("DENY_DOCKER")
        result = self.run_setup("--configure-only", answers="Home\nno\n99999\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root / "deploy/generated").exists())

    def test_existing_endpoint_must_be_container_reachable(self):
        result = self.run_setup("--configure-only", answers="Home\nno\n8080\nexisting\nhttp://127.0.0.1:11434\nmodel\nnone\nno\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Host loopback", result.stderr)
        self.assertFalse((self.root / "deploy/generated").exists())

    def test_download_failure_never_reports_ready(self):
        import socket
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        self.env["FAIL_MODEL"] = "1"
        result = self.run_setup(answers=f"Home\nno\n{port}\nbundled\nno\nqwen3.5:9b\nnone\nno\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("model download failed", result.stderr)
        self.assertNotIn("Services and selected models are ready", result.stdout)
        self.assertTrue((self.root / "deploy/generated/compose.sh").exists())

    def test_existing_claim_does_not_show_old_setup_token(self):
        import socket
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        self.env["CLAIMED"] = "1"
        result = self.run_setup(answers=f"Home\nno\n{port}\nnone\nno\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("IAUT setup is already complete", result.stdout)
        self.assertNotIn("a" * 64, result.stdout)
        self.assertNotIn("b" * 64, result.stdout)

    @unittest.skipUnless(shutil.which("docker"), "Compose CLI is not installed")
    def test_real_compose_profiles_and_private_services(self):
        result = subprocess.run(
            ["docker", "compose", "--profile", "ai", "--profile", "voice",
             "-f", str(ROOT / "compose.yaml"), "-f", str(ROOT / "deploy/compose.gpu.yaml"),
             "-f", str(ROOT / "deploy/compose.whisper-gpu.yaml"),
             "config", "--format", "json"],
            cwd=ROOT, env=dict(os.environ, IAUT_BUILD_TARGET="iaut"),
            capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        services = json.loads(result.stdout)["services"]
        self.assertEqual(services["iaut"]["build"]["target"], "iaut")
        self.assertEqual(services["iaut"]["ports"][0]["host_ip"], "127.0.0.1")
        for name in ("ollama", "whisper"):
            self.assertFalse(services[name].get("ports"))
            self.assertIn("@sha256:", services[name]["image"])
        self.assertEqual(services["ollama"]["deploy"]["resources"]["reservations"]["devices"][0]["capabilities"], ["gpu"])
        self.assertIn(":0.8.3-cuda@", services["whisper"]["image"])
        self.assertEqual(services["whisper"]["environment"]["WHISPER__INFERENCE_DEVICE"], "cuda")
        self.assertEqual(services["whisper"]["environment"]["WHISPER__COMPUTE_TYPE"], "float16")
        self.assertEqual(services["whisper"]["deploy"]["resources"]["reservations"]["devices"][0]["capabilities"], ["gpu"])
        selected = subprocess.run(
            ["docker", "compose", "-f", str(ROOT / "compose.yaml"), "config", "--format", "json"],
            cwd=ROOT, env=dict(os.environ, IAUT_BUILD_TARGET="iaut-cloudflared"),
            capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(selected.returncode, 0, selected.stderr)
        self.assertEqual(json.loads(selected.stdout)["services"]["iaut"]["build"]["target"], "iaut-cloudflared")

    @unittest.skipUnless(shutil.which("docker"), "Compose CLI is not installed")
    def test_existing_installation_can_select_cloudflared_in_local_override(self):
        local = self.root / "compose.override.yaml"
        local.write_text(
            "services:\n  iaut:\n    build:\n      target: iaut-cloudflared\n"
            "    environment:\n      PERSONAL_SETTING: retained\n"
        )
        result = subprocess.run(
            ["docker", "compose", "-f", str(ROOT / "compose.yaml"), "-f", str(local),
             "config", "--format", "json"],
            cwd=ROOT, env=dict(os.environ, IAUT_BUILD_TARGET="iaut"),
            capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        iaut = json.loads(result.stdout)["services"]["iaut"]
        self.assertEqual(iaut["build"]["target"], "iaut-cloudflared")
        self.assertEqual(iaut["environment"]["PERSONAL_SETTING"], "retained")


if __name__ == "__main__":
    unittest.main()

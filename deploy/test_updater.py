"""Tests the updater against a made-up repository; stand-ins replace `docker` and Compose."""
import datetime
import importlib.util
import json
import os
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path

HERE = Path(__file__).parent / "updater"
DOCKER = """#!/bin/sh
case "$1" in
  inspect) cat "$FAKE/revision" ;;
  build) [ ! -e "$FAKE/broken" ] || exit 1; echo "$*" > "$FAKE/built" ;;
esac
"""
COMPOSE = """#!/bin/sh
case "$1" in
  ps) echo container ;;
  config) echo '{"services":{"iaut":{"build":{"target":"iaut"}}}}' ;;
esac
"""


class UpdaterTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = root = Path(temporary.name)
        self.repo, self.home, self.program = root / "repo", root / "home", root / "program"
        for folder in (self.repo, self.home / "deploy/generated/updater", self.program, root / "bin"):
            folder.mkdir(parents=True)
        self.script(root / "bin/docker", DOCKER)
        self.script(self.home / "deploy/generated/compose.sh", COMPOSE)
        self.script(self.program / "update-live.sh", '#!/bin/sh\necho "$1" > "$FAKE/installed"; echo "Updated and healthy."\n')
        old = dict(os.environ)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(old)))
        os.environ.update(IAUT_HOME=str(self.home), IAUT_UPDATE_REPO=str(self.repo), FAKE=str(root), PATH=f"{root}/bin:{os.environ['PATH']}",
                          GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.com", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.com",
                          UPDATER_SOCKET=str(root / "u.sock"))
        spec = importlib.util.spec_from_file_location("updater", HERE / "updater.py")
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)
        self.module.HERE = self.program
        self.git("init", "-q")
        self.first = self.commit("one")
        self.git("tag", "-a", "v1.9.0", "-m", "v1.9.0\n\nOld")
        self.second = self.commit("two")
        self.git("tag", "-a", "v1.10.0", "-m", "v1.10.0\n\n- New lamp\n- Faster")
        self.git("tag", "not-a-release")
        (root / "revision").write_text(self.first)
        self.updater = self.module.Updater()

    @staticmethod
    def script(path, text):
        path.write_text(text)
        path.chmod(0o755)

    def git(self, *arguments):
        return subprocess.run(["git", "-C", self.repo, *arguments], check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, name):
        (self.repo / "file").write_text(name)
        self.git("add", "-A")
        self.git("commit", "-qm", name)
        return self.git("rev-parse", "HEAD")

    def test_offers_the_newest_release_with_its_notes(self):
        self.updater.check()
        status = self.updater.status()
        self.assertEqual(status["installed"], {"version": "v1.9.0", "revision": self.first})
        self.assertEqual((status["latest"]["version"], status["latest"]["revision"]), ("v1.10.0", self.second))
        self.assertEqual(status["latest"]["notes"], "- New lamp\n- Faster")
        self.assertTrue(status["available"])
        self.assertEqual(self.module.Updater().status()["latest"]["version"], "v1.10.0")  # remembered

    def test_never_offers_something_older_or_unrelated(self):
        self.updater.check()
        newer = self.commit("three, not released")
        self.updater.check()
        for revision in (self.second, newer, "", "f" * 40):
            (self.root / "revision").write_text(revision)
            self.assertFalse(self.updater.status()["available"], revision)
            with self.assertRaises(self.module.Failure):
                self.updater.install("v1.10.0")
            self.assertEqual(self.updater.state, "idle")

    def test_a_failed_check_keeps_what_was_known(self):
        self.updater.check()
        checked = self.updater.status()["checkedAt"]
        self.repo.rename(self.root / "away")
        self.updater.check()
        status = self.updater.status()
        self.assertEqual((status["checkError"], status["checkedAt"], status["available"]), ("unreachable", checked, True))

    def test_installs_only_the_release_on_offer(self):
        self.updater.check()
        for version in ("v1.9.0", "", "v1.10.0; true"):
            with self.assertRaises(self.module.Failure):
                self.updater.install(version)
        self.updater.install("v1.10.0", background=False)
        self.assertEqual((self.root / "installed").read_text().strip(), "iaut/release:v1.10.0")
        self.assertIn("IAUT_REVISION=" + self.second, (self.root / "built").read_text())
        self.assertEqual((self.home / "deploy/generated/updater/source/file").read_text(), "two")
        self.assertTrue(self.updater.status()["last"]["ok"])

    def test_a_failed_build_changes_nothing(self):
        self.updater.check()
        (self.root / "broken").touch()
        self.updater.install("v1.10.0", background=False)
        self.assertFalse((self.root / "installed").exists())
        last = self.updater.status()["last"]
        self.assertFalse(last["ok"])
        self.assertIn("Nothing was changed", last["message"])

    def test_reports_the_last_words_of_a_failed_update(self):
        self.updater.check()
        self.script(self.program / "update-live.sh", "#!/bin/sh\necho working; echo The previous version is back.; exit 1\n")
        self.updater.install("v1.10.0", background=False)
        self.assertEqual(self.updater.status()["last"]["message"], "The previous version is back.")

    def test_updates_by_itself_only_when_allowed_and_not_after_a_failure(self):
        self.updater.check()
        self.updater.automatic()
        self.assertFalse((self.root / "installed").exists())
        self.updater.save(auto=True, last={"version": "v1.10.0", "ok": False, "message": "", "at": ""})
        self.updater.automatic()
        self.assertFalse((self.root / "installed").exists())
        self.updater.save(last=None)
        self.updater.automatic()
        self.assertTrue((self.root / "installed").exists())

    def test_undoes_an_update_that_was_cut_off(self):
        self.updater.recover()
        self.updater.save(installing="v1.10.0")
        self.module.Updater().recover()
        self.assertFalse((self.root / "installed").exists())  # it was still building
        (self.home / "deploy/generated/backups").mkdir()
        (self.home / "deploy/generated/backups/update-in-progress").touch()
        self.updater.save(installing="v1.10.0")
        updater = self.module.Updater()
        updater.recover()
        self.assertEqual((self.root / "installed").read_text().strip(), "--undo")
        self.assertIsNone(updater.saved["installing"])
        self.assertFalse(updater.status()["last"]["ok"])

    def test_checks_at_four_in_the_morning(self):
        day = datetime.datetime(2026, 12, 31, 3, 59, tzinfo=datetime.timezone.utc)
        self.assertEqual(self.module.next_check(day).isoformat(), "2026-12-31T04:00:00+00:00")
        self.assertEqual(self.module.next_check(day.replace(hour=4, minute=0)).isoformat(), "2027-01-01T04:00:00+00:00")

    def test_answers_on_its_socket(self):
        self.module.Handler.updater = self.updater
        server = self.module.Server(self.module.SOCKET, self.module.Handler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()

        def call(path, body=None):
            data = [] if body is None else ["-X", "POST", "-d", body]
            out = subprocess.run(["curl", "-s", "--unix-socket", self.module.SOCKET, "-w", "\n%{http_code}", "http://updater" + path, *data], capture_output=True, text=True, check=True).stdout
            text, code = out.rsplit("\n", 1)
            return int(code), json.loads(text)
        self.assertTrue(call("/check", "{}")[1]["available"])
        self.assertTrue(call("/settings", '{"auto":true}')[1]["auto"])
        self.assertEqual(call("/settings", '{"auto":"yes"}')[0], 404)
        self.assertEqual(call("/install", '{"version":"v0.0.1"}')[0], 409)
        self.assertEqual(call("/install", "nonsense")[0], 400)
        self.assertEqual(call("/other")[0], 404)


if __name__ == "__main__":
    unittest.main()

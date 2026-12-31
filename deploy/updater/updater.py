"""Updates IAUT to releases of its repository, when IAUT asks for it.

It looks for a new release once a day and answers IAUT on a Unix socket that only the two share:

    GET  /status    what is installed, what is available, and what it is doing
    POST /check     look for a new release now
    POST /install   {"version": "v1.2.3"}, which must be the release on offer
    POST /settings  {"auto": true} installs new releases at the daily check, without asking

There is no network port. IAUT itself never gets access to Docker, only to these requests.
"""
import datetime
import http.server
import json
import os
import re
import signal
import socketserver
import subprocess
import tempfile
import threading
import time
from pathlib import Path

HOME = Path(os.environ.get("IAUT_HOME", "/nonexistent"))
REPO = os.environ.get("IAUT_UPDATE_REPO", "")
SOCKET = os.environ.get("UPDATER_SOCKET", "/run/iaut-updater/updater.sock")
FILES = HOME / "deploy/generated/updater"
HERE = Path(__file__).parent
CHECK_HOUR = 4  # local time: a quiet hour, because an automatic update restarts IAUT
RELEASE = re.compile(r"v(\d+)\.(\d+)\.(\d+)")


class Failure(Exception):
    """Its text is shown to the administrator."""


def next_check(now):
    """The first daily check after now."""
    today = now.replace(hour=CHECK_HOUR, minute=0, second=0, microsecond=0)
    return today if today > now else today + datetime.timedelta(days=1)


def newest(tags):
    releases = [tag for tag in tags if RELEASE.fullmatch(tag)]
    return max(releases, key=lambda tag: tuple(map(int, RELEASE.fullmatch(tag).groups())), default=None)


class Updater:
    def __init__(self):
        self.lock = threading.Lock()  # held for a whole check or update
        self.saving = threading.Lock()
        self.child = None  # the program doing an update
        self.stopping = False
        self.saved = {"auto": False, "checkedAt": None, "checkError": "", "latest": None, "last": None, "installing": None}
        self.state = "idle"
        try:
            self.saved.update(json.loads((FILES / "state.json").read_text()))
        except (OSError, ValueError):
            pass

    def save(self, **changes):
        with self.saving:
            self.saved.update(changes)
            temporary = FILES / "state.json.new"
            temporary.write_text(json.dumps(self.saved))
            temporary.replace(FILES / "state.json")

    def run(self, *command, timeout=120, log=None, updating=False):
        """Runs a command to its end and returns its output."""
        key = FILES / "deploy_key"
        ssh = f"ssh -i {key} -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 -o UserKnownHostsFile={HERE}/known_hosts -o StrictHostKeyChecking=yes"
        env = {**os.environ, "HOME": "/tmp", "GIT_SSH_COMMAND": ssh, "GIT_TERMINAL_PROMPT": "0", "IAUT_HOME": str(HOME)}
        with tempfile.TemporaryFile("w+") as output:
            child = subprocess.Popen(command, env=env, stdin=subprocess.DEVNULL, stdout=log or output, stderr=log or output, text=True)
            if updating:
                self.child = child
            try:
                code = child.wait(timeout)
            except subprocess.TimeoutExpired:
                child.terminate()
                child.wait()
                raise Failure("It took too long.") from None
            finally:
                if updating:
                    self.child = None
            output.seek(0)
            text = output.read()
        if code:
            print("failed:", *command[:3], text[-2000:])
            raise subprocess.CalledProcessError(code, command, text)
        return text.strip()

    def git(self, *arguments, **options):
        return self.run("git", "-C", str(FILES / "source"), *arguments, **options)

    def compose(self, *arguments, **options):
        return self.run(str(HOME / "deploy/generated/compose.sh"), *arguments, **options)

    def installed(self):
        container = self.compose("ps", "-aq", "iaut").splitlines()
        revision = self.run("docker", "inspect", container[0], "--format", '{{index .Config.Labels "org.opencontainers.image.revision"}}') if container else ""
        version = ""
        if re.fullmatch(r"[0-9a-f]{40}", revision):
            try:
                version = newest(self.git("tag", "--points-at", revision).splitlines()) or ""
            except subprocess.CalledProcessError:
                pass  # built from a commit that is not in the repository
        else:
            revision = ""
        return {"version": version, "revision": revision}

    def newer(self, installed, latest):
        """A release is offered only to an installation built from an earlier commit: an older
        program must never open a database that a newer one changed."""
        if not latest or not installed["revision"] or installed["revision"] == latest["revision"]:
            return False
        try:
            self.git("merge-base", "--is-ancestor", installed["revision"], latest["revision"])
            return True
        except subprocess.CalledProcessError:
            return False

    def status(self):
        try:
            installed = self.installed()
        except (Failure, subprocess.CalledProcessError, OSError):
            installed = {"version": "", "revision": ""}
        latest = self.saved["latest"]
        return {"installed": installed, "latest": latest, "available": self.newer(installed, latest), "state": self.state,
                **{key: self.saved[key] for key in ("auto", "checkedAt", "checkError", "last")}}

    def begin(self, state):
        if self.stopping or not self.lock.acquire(blocking=False):
            raise Failure("The updater is busy.")
        self.state = state

    def end(self):
        self.state = "idle"
        self.lock.release()

    def check(self):
        self.begin("checking")
        try:
            self.look()
        finally:
            self.end()

    def look(self):
        try:
            source = FILES / "source"
            if not (source / ".git").exists():
                self.run("git", "init", "-q", str(source))
            # Tags are replaced and removed as they are in the repository.
            self.git("fetch", "-q", "--prune", "--force", REPO, "+refs/tags/*:refs/tags/*", timeout=300)
            tag = newest(self.git("tag", "--list", "v*").splitlines())
            latest = None
            if tag:
                notes = self.git("tag", "--list", tag, "--format=%(contents:body)")
                latest = {"version": tag, "revision": self.git("rev-list", "-n1", tag), "notes": notes[:8000],
                          "publishedAt": self.git("tag", "--list", tag, "--format=%(creatordate:iso-strict)")}
            self.save(latest=latest, checkError="", checkedAt=now().isoformat())
        except (Failure, subprocess.CalledProcessError, OSError):
            self.save(checkError="unreachable")

    def install(self, version, background=True):
        self.begin("building")
        try:
            latest = self.saved["latest"]
            if not latest or version != latest["version"] or not self.newer(self.installed(), latest):
                raise Failure("That version is not on offer.")
        except BaseException as error:
            self.end()
            if isinstance(error, (subprocess.CalledProcessError, OSError)):
                raise Failure("The installation could not be read.") from error
            raise
        if background:
            threading.Thread(target=self.update, args=(latest,)).start()
        else:
            self.update(latest)

    def update(self, latest):
        ok, message = False, ""
        image = "iaut/release:" + latest["version"]
        try:
            self.save(installing=latest["version"])
            with open(FILES / "update.log", "w") as log:
                try:
                    self.git("checkout", "-q", "--force", "--detach", latest["revision"])
                    self.git("clean", "-ffdxq")
                    target = json.loads(self.compose("config", "--format", "json"))["services"]["iaut"]["build"]["target"]
                    # IAUT keeps running while the new version is built.
                    self.run("docker", "build", "--target", target, "--build-arg", "IAUT_REVISION=" + latest["revision"],
                             "-t", image, str(FILES / "source"), timeout=3600, log=log, updating=True)
                except (Failure, subprocess.CalledProcessError, OSError, KeyError, ValueError):
                    raise Failure("The new version could not be built. Nothing was changed.") from None
                if self.stopping:
                    raise Failure("The updater was stopped. Nothing was changed.")
                self.state = "installing"
                try:
                    message = self.run(str(HERE / "update-live.sh"), image, timeout=1800, updating=True).splitlines()[-1]
                    ok = True
                except subprocess.CalledProcessError as error:
                    log.write(error.output)
                    raise Failure((error.output.strip().splitlines() or ["The update failed."])[-1]) from None
        except Failure as error:
            message = str(error)
        finally:
            print("update to", latest["version"], "succeeded" if ok else "failed", message)
            self.save(installing=None, last={"version": latest["version"], "ok": ok, "message": message, "at": now().isoformat()})
            subprocess.run(["docker", "rmi", image], capture_output=True)  # only the extra name; IAUT's own keeps the image
            self.end()

    def recover(self):
        """Returns to the previous version after this container or the machine went down during an update."""
        version = self.saved["installing"]
        if not version:
            return
        self.begin("installing")
        try:
            message = "The update was interrupted. Nothing was changed."
            if (HOME / "deploy/generated/backups/update-in-progress").exists():
                message = "The update was interrupted, and the previous version was started again."
                try:
                    self.run(str(HERE / "update-live.sh"), "--undo", timeout=1800, updating=True)
                except subprocess.CalledProcessError as error:  # its exit code reports the failed update
                    print(error.output)
            subprocess.run(["docker", "rmi", "iaut/release:" + version], capture_output=True)
            self.save(installing=None, last={"version": version, "ok": False, "message": message, "at": now().isoformat()})
        finally:
            self.end()

    def daily(self):
        checked = self.saved["checkedAt"]
        if not checked or now() - datetime.datetime.fromisoformat(checked) > datetime.timedelta(days=1):
            self.quietly(self.check)
        while True:
            due = next_check(now())
            while now() < due:  # short sleeps, because a sleeping computer stops the clock
                time.sleep(min(60, max(1, (due - now()).total_seconds())))
            self.quietly(self.check)
            self.quietly(self.automatic)

    def automatic(self):
        latest, last = self.saved["latest"], self.saved["last"]
        if not self.saved["auto"] or not latest or self.saved["checkError"]:
            return
        if last and last["version"] == latest["version"] and not last["ok"]:
            return  # it failed before: leave it to a person
        if self.newer(self.installed(), latest):
            self.install(latest["version"], background=False)

    @staticmethod
    def quietly(action):
        try:
            action()
        except Exception as error:  # the daily loop must survive anything
            print("daily check:", error)

    def stop(self, *_):
        """Lets a running update finish or go back before this container stops."""
        self.stopping = True
        child = self.child
        if child:
            child.terminate()
        threading.Thread(target=lambda: (self.lock.acquire(timeout=570), os._exit(0))).start()


def now():
    return datetime.datetime.now().astimezone()


class Handler(http.server.BaseHTTPRequestHandler):
    updater = None
    timeout = 30

    def address_string(self):
        return "iaut"

    def log_message(self, *_):
        pass

    def answer(self, code, value):
        body = json.dumps(value).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/status":
            self.answer(200, self.updater.status())
        else:
            self.answer(404, {"error": "not found"})

    def do_POST(self):
        try:
            size = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(size) or b"{}") if size <= 4096 else None
            if not isinstance(body, dict):
                raise ValueError
            if self.path == "/check":
                self.updater.check()
            elif self.path == "/install":
                self.updater.install(str(body.get("version", "")))
            elif self.path == "/settings" and isinstance(body.get("auto"), bool):
                self.updater.save(auto=body["auto"])
            else:
                return self.answer(404, {"error": "not found"})
            self.answer(200, self.updater.status())
        except ValueError:
            self.answer(400, {"error": "invalid request"})
        except Failure as error:
            self.answer(409, {"error": str(error)})


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def main():
    updater = Handler.updater = Updater()
    signal.signal(signal.SIGTERM, updater.stop)
    Path(SOCKET).unlink(missing_ok=True)
    server = Server(SOCKET, Handler)
    os.chmod(SOCKET, 0o666)  # only IAUT and this container have the folder it is in
    threading.Thread(target=lambda: (updater.quietly(updater.recover), updater.daily()), daemon=True).start()
    print("updater ready")
    server.serve_forever()


if __name__ == "__main__":
    main()

import argparse
from contextlib import closing
import json
import secrets
import time
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

from . import media
from .library import LibraryError
from .store import Invalid, dump, get_run, preview
from .projects import Projects

ROOT = Path(__file__).resolve().parents[1]
ASSETS = {"/": ("web/index.html", "text/html"), "/style.css": ("web/style.css", "text/css"),
          "/app.js": ("dist/app.js", "text/javascript")}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # Never log connection tickets or manuscript data.

    def reply(self, body, status=200, mime="application/json", headers=None):
        data = body if isinstance(body, bytes) else dump(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def authenticated(self):
        cookie = SimpleCookie(self.headers.get("Cookie", "")).get(self.server.cookie_name)
        return cookie and secrets.compare_digest(cookie.value, self.server.secret)

    def do_GET(self):
        s = self.server
        if self.headers.get("Host") != s.host:
            return self.reply({}, 403)
        if self.path.startswith("/login?"):
            ticket = parse_qs(urlsplit(self.path).query).get("key", [""])[0]
            with s.projects.lock:
                if not s.ticket or time.monotonic() > s.expiry or ticket != s.ticket:
                    return self.reply(b"Link expired. Restart Folio to get a new link.", 403, "text/plain")
                s.ticket = None
            return self.reply(b"", 303, "text/plain", {
                "Location": "/", "Set-Cookie": f"{s.cookie_name}={s.secret}; HttpOnly; SameSite=Strict; Path=/"})
        if not self.authenticated():
            return self.reply(b"Open the login link printed by Folio.", 403, "text/plain")
        if self.path in ASSETS:
            path, mime = ASSETS[self.path]
            return self.reply(s.assets[self.path], mime=mime)
        if self.path in ("/state", "/history", "/timeline"):
            with s.projects.lock:
                if self.headers.get("X-Folio-Project", s.projects.token) != s.projects.token:
                    return self.reply({"error": "Project changed. Reload this tab."}, 409)
                key = self.headers.get("X-Folio-Run")
                if self.path == "/state" and key:
                    with s.projects.store.transaction() as db:
                        try:
                            state = {"runs": [get_run(db, key)]}
                        except Invalid as exc:
                            return self.reply({"error": str(exc)}, 409)
                else:
                    history = "timeline" if self.path == "/timeline" else self.path == "/history"
                    state = dict(s.projects.store.state(history), adapter=s.projects.agent.name,
                                 project=s.projects.info(), commandVersion=4)
            return self.reply(state)
        return self.reply({}, 404)

    def do_POST(self):
        s = self.server
        if (self.path not in ("/change", "/preview", "/library", "/projects", "/media", "/approval") or self.headers.get("Host") != s.host
                or self.headers.get("Origin") != "http://" + s.host or not self.authenticated()
                or self.headers.get_content_type() != "application/json"):
            return self.reply({"error": "Session expired. Open a new login link."}, 403)
        try:
            n = int(self.headers["Content-Length"])
            if not 0 < n <= 8_000_000:
                raise Invalid("Request exceeds 8 MB.")
            data = json.loads(self.rfile.read(n))
            with s.projects.lock:
                s.projects.check(self.headers.get("X-Folio-Project"))
                result = self.post(s.projects, data)
        except OSError:
            return self.reply({"error": "Could not access the project folder."}, 409)
        except (Invalid, LibraryError) as exc:
            return self.reply({"error": str(exc)}, 409)
        except (ValueError, KeyError, TypeError, AttributeError):
            return self.reply({"error": "Invalid request."}, 400)
        self.reply(result)

    def post(self, projects, data):
        store, agent = projects.store, projects.agent
        if self.path == "/projects":
            if data["op"] == "list":
                return projects.list()
            if data["op"] == "organize":
                projects.organize(data["name"], data["shelf"])
                return {}
            if data["op"] not in ("create", "open"):
                raise Invalid("Unknown project operation.")
            projects.open(data["name"], data["op"] == "create")
            return projects.info()
        if self.path == "/media":
            return media.handle(store.root, data)
        if self.path == "/approval":
            return store.decide_approval(data)
        if self.path == "/library":
            return store.artefacts(data, agent.preview)
        if self.path == "/preview":
            with store.transaction() as db:
                return preview(data, db, store.root, agent.preview)
        result = store.change(data, agent.name)
        if data["op"] in ("start", "run-task", "feedback"):
            agent.start(result["run"])
        if data["op"] == "cancel":
            agent.stop(result.get("stopKey", data["id"]))
        return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=4174)
    parser.add_argument("--demo", action="store_true", help="Seed a separate bilingual document on first use.")
    parser.add_argument("--test-delay", type=float, help="Use simulated replies after N seconds.")
    parser.add_argument("--backend", choices=("codex", "deepseek"), default="codex",
                        help="Live agent backend when --test-delay is not used (default: codex).")
    parser.add_argument("--model", help="Model override for the live backend (DeepSeek).")
    parser.add_argument("--project", "--data", dest="data", type=Path, default=ROOT / "local",
                        help="Folder for the manuscript database and artefact files (default: local/)")
    args = parser.parse_args()
    args.data = args.data.expanduser().resolve()
    args.data.mkdir(parents=True, exist_ok=True)
    try:
        projects = Projects(args.data, args.demo, args.test_delay, args.backend, args.model)
    except Invalid as exc:
        raise SystemExit(str(exc))
    with closing(projects), ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.projects = projects
        # Keep the JS bundle paired with the Python process that started it.
        server.assets = {url: (ROOT / source).read_bytes() for url, (source, _) in ASSETS.items()}
        server.ticket, server.secret = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        server.expiry = time.monotonic() + 600
        server.host = f"127.0.0.1:{server.server_port}"
        server.cookie_name = f"folio_{server.server_port}"
        print(f"Folio · {projects.agent.name} · {args.data} · open once within 10 minutes\nhttp://{server.host}/login?key={server.ticket}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()

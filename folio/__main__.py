import argparse
import fcntl
import json
import secrets
import time
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

from .library import LibraryError
from .store import Invalid, Store, dump, preview
from .agent import Agent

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
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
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
            with s.agent.lock:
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
        if self.path in ("/state", "/history"):
            return self.reply(dict(s.store.state(self.path == "/history"), adapter=s.agent.name, commandVersion=4))
        return self.reply({}, 404)

    def do_POST(self):
        s = self.server
        if (self.path not in ("/change", "/preview", "/library") or self.headers.get("Host") != s.host
                or self.headers.get("Origin") != "http://" + s.host or not self.authenticated()
                or self.headers.get_content_type() != "application/json"):
            return self.reply({"error": "Session expired. Open a new login link."}, 403)
        try:
            n = int(self.headers["Content-Length"])
            if not 0 < n <= 8_000_000:
                raise Invalid("Request exceeds 8 MB.")
            data = json.loads(self.rfile.read(n))
            if self.path == "/library":
                return self.reply(s.store.artefacts(data))
            if self.path == "/preview":
                return self.reply(preview(data))
            result = s.store.change(data, s.agent.name)
            if data["op"] in ("start", "run-task"):
                s.agent.start(result["run"])
            if data["op"] == "cancel":
                s.agent.stop(data["id"])
        except (Invalid, LibraryError) as exc:
            return self.reply({"error": str(exc)}, 409)
        except (ValueError, KeyError, TypeError, AttributeError):
            return self.reply({"error": "Invalid request."}, 400)
        self.reply(result)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=4174)
    parser.add_argument("--demo", action="store_true", help="Seed a separate bilingual document on first use.")
    parser.add_argument("--test-delay", type=float, help="Use simulated replies after N seconds.")
    parser.add_argument("--project", "--data", dest="data", type=Path, default=ROOT / "local",
                        help="Folder for the manuscript database and artefact files (default: local/)")
    args = parser.parse_args()
    args.data = args.data.expanduser().resolve()
    args.data.mkdir(parents=True, exist_ok=True)
    path = args.data / ("demo.sqlite" if args.demo else "manuscript.sqlite")
    with path.with_suffix(".lock").open("a") as lock, ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("Folio is already running on this document.")
        # Keep the JS bundle paired with the Python process that started it.
        server.assets = {url: (ROOT / source).read_bytes() for url, (source, _) in ASSETS.items()}
        server.store = Store(path, args.demo)
        server.agent = Agent(server.store, args.test_delay)
        server.ticket, server.secret = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        server.expiry = time.monotonic() + 600
        server.host = f"127.0.0.1:{server.server_port}"
        server.cookie_name = f"folio_{server.server_port}"
        print(f"Folio · {server.agent.name} · {args.data} · open once within 10 minutes\nhttp://{server.host}/login?key={server.ticket}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()

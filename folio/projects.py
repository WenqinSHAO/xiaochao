"""One open writing project per server. Never resolve a browser-supplied absolute path."""
import fcntl
import hashlib
import os
import sqlite3
import threading
import zlib
from contextlib import closing

from .agent import Agent
from .project import PROJECTS, component
from .store import Invalid, Store, require, unpack


def summary(path):
    """Read only the latest public headings. Opening a Store would recover live runs."""
    try:
        with closing(sqlite3.connect(path.absolute().as_uri() + "?mode=ro", uri=True, timeout=0.1)) as db:
            at, data = db.execute("SELECT at,doc FROM revisions ORDER BY id DESC LIMIT 1").fetchone()
        headings = [dict(id=b["id"], text=b["text"].strip(), kind=b["kind"])
                    for b in unpack(data) if b["kind"] in ("h1", "h2", "h3", "h4") and b["text"].strip()]
        return dict(edited=float(at), headings=headings)
    except (sqlite3.Error, OSError, TypeError, ValueError, KeyError, AttributeError, zlib.error):
        # A busy or damaged project must not block browsing the others.
        return dict(edited=None, headings=[])


class Projects:
    def __init__(self, root, demo, delay, backend="codex", model=None):
        self.home = root
        self.folder = root / PROJECTS
        self.delay = delay
        self.backend = backend
        self.model = model
        self.demo = demo
        self.lock = threading.RLock()
        self.handle = None
        self.open("", False)
        self.catalog = self.store.path
        self.summaries = {}
        with closing(sqlite3.connect(self.catalog)) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS project_shelf(
                          name TEXT PRIMARY KEY, shelf TEXT NOT NULL)""")

    def close(self):
        if self.handle:
            self.handle.close()

    def info(self):
        return dict(name=self.name, root=str(self.store.root), token=self.token)

    def paths(self):
        yield "", self.catalog
        if self.folder.is_dir() and not self.folder.is_symlink():
            for child in sorted(self.folder.iterdir(), key=lambda p: p.name.casefold()):
                path = child / "manuscript.sqlite"
                if (component(child.name) and not child.is_symlink() and path.is_file()
                        and not path.is_symlink()):
                    yield child.name, path

    def organize(self, name, shelf):
        require(shelf in ("recent", "pinned", "archived"), "Unknown project shelf.")
        require(any(key == name for key, _ in self.paths()), "Unknown project.")
        try:
            with closing(sqlite3.connect(self.catalog)) as db, db:
                db.execute("INSERT OR REPLACE INTO project_shelf VALUES (?,?)", (name, shelf))
        except sqlite3.Error as exc:
            raise Invalid("Could not save your project list.") from exc

    def list(self):
        try:
            with closing(sqlite3.connect(self.catalog)) as db:
                shelves = dict(db.execute("SELECT name,shelf FROM project_shelf"))
        except sqlite3.Error as exc:
            raise Invalid("Could not read your project list.") from exc
        choices = []
        cache = {}
        for name, path in self.paths():
            try:
                info = path.stat()
            except OSError:
                continue
            signature = (info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
            details = self.summaries.get(signature) or summary(path)
            if details["edited"] is not None:
                cache[signature] = details
            title = name or self.home.name + (" · Demo" if self.demo else "")
            choices.append(dict(name=name, title=title, shelf=shelves.get(name, "recent"), **details))
        self.summaries = cache
        return dict(choices=choices, folder=str(self.folder))

    def open(self, name, create):
        require(isinstance(name, str) and (name == "" and not create or
                component(name) and name == name.strip() and len(name.encode()) <= 180),
                "Use a short project name without slashes or a leading dot.")
        if self.handle:
            with self.agent.lock:
                require(not self.agent.tasks, "Wait for Codex to finish or stop the running task.")
            require(create or name != self.name, "This project is already open.")
        demo = self.demo and not name
        root = self.home
        if name:
            require(not self.folder.is_symlink(), "Choose a local projects folder.")
            root = self.folder / name
            if create:
                self.folder.mkdir(exist_ok=True)
                try:
                    root.mkdir()
                except FileExistsError:
                    raise Invalid("That project name is already in use.") from None
            else:
                require(not root.is_symlink() and (root / "manuscript.sqlite").is_file(),
                        "This project is unavailable.")
        path = root / ("demo.sqlite" if demo else "manuscript.sqlite")
        require(not path.is_symlink(), "Choose a local manuscript database.")
        handle = os.fdopen(os.open(path.with_suffix(".lock"), os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, 0o600), "w")
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            store = Store(path, demo)
            with store.transaction() as db:
                identity = db.execute("SELECT id FROM annotation_owner").fetchone()[0]
        except (OSError, sqlite3.Error) as exc:
            handle.close()
            if isinstance(exc, BlockingIOError):
                raise Invalid("Folio is already running on this document.") from None
            raise Invalid("Could not open this project. Check its files and permissions.") from None
        self.close()
        self.handle, self.store, self.name = handle, store, name
        self.agent = Agent(store, self.delay, self.backend, self.model)
        # Include the path so even two copies of a project cannot accept each other's saves.
        self.token = hashlib.sha256(os.fsencode(path) + identity.encode()).hexdigest()

    def check(self, token):
        require(token == self.token, "Project changed in another tab. Reload to see the open project.")

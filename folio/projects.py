"""One open writing project per server. Never resolve a browser-supplied absolute path."""
import fcntl
import hashlib
import os
import sqlite3
import threading

from .agent import Agent
from .project import PROJECTS, component
from .store import Invalid, Store, require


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

    def close(self):
        if self.handle:
            self.handle.close()

    def info(self):
        return dict(name=self.name, root=str(self.store.root), token=self.token)

    def list(self):
        choices = [dict(name="", title=self.home.name + (" · Demo" if self.demo else ""))]
        if self.folder.is_dir() and not self.folder.is_symlink():
            for child in sorted(self.folder.iterdir(), key=lambda p: p.name.casefold()):
                path = child / "manuscript.sqlite"
                if (component(child.name) and not child.is_symlink() and path.is_file()
                        and not path.is_symlink()):
                    choices.append(dict(name=child.name, title=child.name))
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

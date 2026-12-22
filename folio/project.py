"""Project files. Discovery and read access are independent of the write formats."""
from difflib import get_close_matches
import hashlib
import os
import re
import stat
import subprocess
import sys
import threading
from contextlib import contextmanager
from pathlib import Path


class LibraryError(Exception):
    pass


def check(ok, message):
    if not ok:
        raise LibraryError(message)


PROJECTS = "Folio Projects"
KINDS = {".md": "markdown", ".markdown": "markdown", ".txt": "text",
         ".csv": "csv", ".tsv": "tsv", ".json": "text", ".yaml": "text",
         ".yml": "text", ".log": "text", ".rst": "text"}
TEXT_TOOL_KINDS = {**KINDS, ".svg": "svg"}
IMAGE_KINDS = {".png": "image", ".jpg": "image", ".jpeg": "image",
               ".gif": "image", ".webp": "image"}
TOOL_KINDS = {**TEXT_TOOL_KINDS, **IMAGE_KINDS}
EXT = {"text": ".txt", "link": ".md", "markdown": ".md", "csv": ".csv", "tsv": ".tsv"}
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def component(name):
    return (name and not name.startswith(".") and name.casefold() not in ("node_modules", PROJECTS.casefold())
            and not re.search(r'[\\/\x00-\x1f]', name))


def kind(path):
    return KINDS.get(Path(path).suffix.lower())


def filename(title, format):
    # A pasted heading, URL or model reply title is a label, never a path.
    stem = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "-", title).strip(" .") or "Reference"
    stem = stem.encode()[:205].decode(errors="ignore")
    return stem if kind(stem) == format else stem + EXT[format]


def version(info):
    return f"{info.st_ino}-{info.st_size}-{info.st_mtime_ns}-{info.st_ctime_ns}"


def database_name(db):
    return Path(db.execute("PRAGMA database_list").fetchone()[2]).name if db else ""


def visible(relative, database=""):
    """Keep Folio state, sidecars and other projects out of every public file operation."""
    if not isinstance(relative, str) or not all(component(p) for p in relative.split("/")):
        return False
    name = relative.rsplit("/", 1)[-1].casefold()
    if name.endswith(".folio.md") or name in ("demo.lock", "manuscript.lock"):
        return False
    return not any(name == db + tail for db in ("demo.sqlite", "manuscript.sqlite", database.casefold())
                   if db for tail in ("", "-journal", "-wal", "-shm"))


def can_launch(path, info):
    return not (info.st_mode & 0o111 or path.casefold().endswith(
        (".desktop", ".command", ".app", ".workflow", ".action", ".scpt", ".jar", ".exe")))


def scan(root, database=""):
    files = []
    for folder, dirs, names, fd in os.fwalk(root, follow_symlinks=False):
        dirs[:] = [d for d in dirs if component(d)]
        for name in names:
            if not visible(name, database):
                continue
            try:
                info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            except OSError:
                continue
            if stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                relative = (Path(folder) / name).relative_to(root).as_posix()
                files.append(dict(path=relative, title=name, kind=kind(name) or "file",
                                  bytes=info.st_size, canOpen=can_launch(name, info), version=version(info)))
    return sorted(files, key=lambda f: f["path"].casefold())


def path_hint(root, instruction, database=""):
    """Offer at most one close filename in the same folder. Leave source selection to Codex."""
    def file_type(path):
        suffix = Path(path).suffix.lower()
        return TOOL_KINDS.get(suffix, suffix)

    candidates = [s for s in re.findall(r"[\w/-]+(?:\.[\w-]+)+", instruction)
                  if len(s) <= 256 and visible(s, database)]
    if candidates:
        paths = {f["path"] for f in scan(root, database)}
        for path in candidates[:8]:
            if path in paths:
                continue
            folder, _, name = path.rpartition("/")
            kind = file_type(path)
            siblings = [p.rpartition("/")[2] for p in paths
                        if p.rpartition("/")[0] == folder and file_type(p) == kind]
            matches = get_close_matches(name, siblings, n=2, cutoff=.9)
            if len(matches) == 1:
                return dict(missing=path, suggestion=folder + "/" + matches[0] if folder else matches[0])
    return {}


@contextmanager
def parent(root, relative, create=False, *, extensions=KINDS):
    check(isinstance(relative, str), "Choose a project file.")
    parts = relative.split("/")
    check(all(component(p) for p in parts) and
          (Path(relative).suffix.lower() in extensions if extensions is not None
           else not create and visible(relative)), "Use a supported relative file path in the project.")
    try:
        fd = os.open(root, DIRECTORY)
        try:
            for part in parts[:-1]:
                if create:
                    try:
                        os.mkdir(part, dir_fd=fd)
                    except FileExistsError:
                        pass
                child = os.open(part, DIRECTORY, dir_fd=fd)
                os.close(fd)
                fd = child
            yield fd, parts[-1]
        finally:
            os.close(fd)
    except OSError as exc:
        raise LibraryError("Cannot access this project file. Check its location and permissions.") from exc


@contextmanager
def regular_file(root, relative, *, extensions=None):
    with parent(root, relative, extensions=extensions) as (fd, name):
        handle = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(handle, "rb") as stream:
            info = os.fstat(handle)
            check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, "Choose a regular file without links.")
            yield stream, info
            check(version(info) == version(os.fstat(handle)), "File changed while opening. Try again.")


def bytes_of(root, relative, *, extensions=KINDS):
    with regular_file(root, relative, extensions=extensions) as (stream, info):
        data = stream.read(8_000_001)
        check(len(data) <= 8_000_000, "File exceeds the reading limit.")
    return data, version(info)


def desktop(root, relative, expected, reveal, database):
    """Only invoked by the authenticated browser. Never offered as an agent tool."""
    path = root
    args = ["open" if sys.platform == "darwin" else "xdg-open"]
    if relative != "" or not reveal:
        check(visible(relative, database), "Choose a project file.")
        with regular_file(root, relative) as (_, info):
            check(expected == version(info), "The file changed. Refresh Artefacts first.")
            check(reveal or can_launch(relative, info), "Open the containing folder to inspect this file.")
            path = root / relative
            check(path.resolve() == path and version(path.lstat()) == expected,
                  "The file moved. Refresh Artefacts first.")
        if reveal:
            if sys.platform == "darwin":
                args.append("-R")
            else:
                path = path.parent
    args.append(str(path))
    message = "Could not open this location. Use the displayed path in your file manager."
    try:
        process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, start_new_session=True)
        try:
            check(process.wait(timeout=1) == 0, message)
        except subprocess.TimeoutExpired:
            # Some desktop handlers wait until the application exits.
            threading.Thread(target=process.wait, daemon=True).start()
    except OSError as exc:
        raise LibraryError(message) from exc
    return {}


def stamp(root, relative, *, extensions=KINDS):
    with parent(root, relative, extensions=extensions) as (fd, name):
        handle = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        try:
            info = os.fstat(handle)
            check(stat.S_ISREG(info.st_mode), "Choose a regular file.")
        finally:
            os.close(handle)
    return version(info)


def read(root, relative, *, extensions=KINDS):
    from .annotations import load
    data, stamp = bytes_of(root, relative, extensions=extensions)
    if Path(relative).suffix.lower() in KINDS:
        data, entries = load(root, relative, data)
    else:
        entries = []
    check(len(data) <= 2_000_000, "Choose a file up to 2 MB.")
    try:
        text = data.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
    except UnicodeError:
        raise LibraryError("Choose a UTF-8 text file.") from None
    check(len(text) <= 500000 and "\x00" not in text, "Use a text file up to 500,000 characters.")
    return text, hashlib.sha256(data).hexdigest(), stamp, entries


def write(root, relative, text):
    check(not relative.casefold().endswith(".folio.md"), "This filename is reserved for annotations.")
    check(isinstance(text, str) and text.strip() and len(text) <= 500000 and "\x00" not in text,
          "Use nonempty text up to 500,000 characters.")
    return write_bytes(root, relative, text.encode(), extensions=KINDS)


def write_bytes(root, relative, data, *, extensions):
    with parent(root, relative, create=True, extensions=extensions) as (fd, name):
        stem, suffix = os.path.splitext(name)
        for i in range(1, 1001):
            candidate = name if i == 1 else f"{stem} ({i}){suffix}"
            try:
                handle = os.open(candidate, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW,
                                 0o600, dir_fd=fd)
            except FileExistsError:
                continue
            with os.fdopen(handle, "wb") as stream:
                stream.write(data)
            return str(Path(relative).with_name(candidate))
    raise LibraryError("Choose a different filename.")

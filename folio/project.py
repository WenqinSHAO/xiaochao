"""Filesystem project. Only open allowed regular files below the selected directory."""
from difflib import get_close_matches
import hashlib
import os
import re
import stat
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
    return (name and not name.startswith(".") and name not in ("node_modules", PROJECTS)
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


def scan(root, *, extensions=KINDS):
    files = []
    for folder, dirs, names, fd in os.fwalk(root, follow_symlinks=False):
        dirs[:] = [d for d in dirs if component(d)]
        for name in names:
            item_kind = extensions.get(Path(name).suffix.lower())
            if not component(name) or not item_kind or name.casefold().endswith(".folio.md"):
                continue
            try:
                info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            except OSError:
                continue
            if stat.S_ISREG(info.st_mode):
                relative = (Path(folder) / name).relative_to(root).as_posix()
                files.append(dict(path=relative, title=name, kind=item_kind, version=version(info)))
    return sorted(files, key=lambda f: f["path"].casefold())


def path_hint(root, instruction):
    """Offer at most one close filename in the same folder. Leave source selection to Codex."""
    candidates = [s for s in re.findall(r"[\w/-]+(?:\.[\w-]+)+", instruction)
                  if TOOL_KINDS.get(Path(s).suffix.lower()) and len(s) <= 256]
    if candidates:
        paths = {f["path"] for f in scan(root, extensions=TOOL_KINDS)}
        for path in candidates[:8]:
            if path in paths:
                continue
            folder, _, name = path.rpartition("/")
            kind = TOOL_KINDS.get(Path(path).suffix.lower())
            siblings = [p.rpartition("/")[2] for p in paths
                        if p.rpartition("/")[0] == folder
                        and TOOL_KINDS.get(Path(p).suffix.lower()) == kind]
            matches = get_close_matches(name, siblings, n=2, cutoff=.9)
            if len(matches) == 1:
                return dict(missing=path, suggestion=folder + "/" + matches[0] if folder else matches[0])
    return {}


@contextmanager
def parent(root, relative, create=False, *, extensions=KINDS):
    check(isinstance(relative, str), "Choose a project file.")
    parts = relative.split("/")
    check(all(component(p) for p in parts) and Path(relative).suffix.lower() in extensions, "Use a supported relative file path in the project.")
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


def bytes_of(root, relative, *, extensions=KINDS):
    with parent(root, relative, extensions=extensions) as (fd, name):
        handle = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(handle, "rb") as stream:
            info = os.fstat(handle)
            check(stat.S_ISREG(info.st_mode), "Choose a regular file.")
            data = stream.read(8_000_001)
            check(len(data) <= 8_000_000, "File exceeds the reading limit.")
            check(version(info) == version(os.fstat(handle)), "File changed while opening. Try again.")
    return data, version(info)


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

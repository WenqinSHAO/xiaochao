"""Portable, inert annotations. The manuscript owns the live editorial workflow."""
import hashlib
import json
import os
import re
import stat
from uuid import uuid4

from . import project
from .project import LibraryError, check


# Include the separator in the match so even a file with no final newline round-trips.
BLOCK = re.compile(rb"\r?\n\r?\n<!-- folio:v1 ([a-f0-9]{32})\r?\n(.*?)\r?\n-->\r?\n", re.S)
HEADER = b"# Folio annotations\n"


def setup(db):
    db.execute("CREATE TABLE IF NOT EXISTS annotation_owner(id TEXT PRIMARY KEY)")
    db.execute("CREATE TABLE IF NOT EXISTS annotation_exports(path TEXT PRIMARY KEY, digest TEXT)")
    if not db.execute("SELECT id FROM annotation_owner").fetchone():
        db.execute("INSERT INTO annotation_owner VALUES (?)", (uuid4().hex,))


def destination(path):
    if path.lower().endswith((".txt", ".md", ".markdown")):
        return path
    return path + ".folio.md"


def decode(data):
    entries = []
    for match in BLOCK.finditer(data):
        try:
            notes = json.loads(match[2])
        except (ValueError, RecursionError):
            continue
        if not isinstance(notes, list):
            continue
        for note in notes:
            if (isinstance(note, dict) and all(isinstance(note.get(k), str) for k in
                ("id", "status", "comment", "quote", "digest")) and
                    type(note.get("start")) is int and type(note.get("end")) is int):
                entries.append(dict(note, owner=match[1].decode()))
    return BLOCK.sub(b"", data), entries


def load(root, path, data):
    target = destination(path)
    if path == target:
        return decode(data)
    try:
        extra, _ = project.bytes_of(root, target)
    except LibraryError:
        return data, []
    return data, decode(extra)[1] if extra.startswith(HEADER) else []


def replace(root, path, owner, payload, prior):
    target = destination(path)
    companion = target != path
    with project.parent(root, target) as (fd, name):
        try:
            info = os.stat(name, dir_fd=fd, follow_symlinks=False)
        except FileNotFoundError:
            check(companion and payload, "Missing source.")
            handle = os.open(name, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=fd)
            with os.fdopen(handle, "wb") as stream:
                stream.write(HEADER + payload)
            return
        check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_mode & 0o222,
              "Cannot annotate a linked or read-only file.")
        data, _ = project.bytes_of(root, target)
        check(not companion or data.startswith(HEADER), "Companion filename already in use.")
        matches = [m for m in BLOCK.finditer(data) if m[1] == owner]
        check(len(matches) <= 1, "Duplicate annotation blocks.")
        if matches:
            match = matches[0]
            check(match[0] == payload or hashlib.sha256(match[0]).hexdigest() == prior,
                  "Annotation block was edited outside Folio.")
            updated = data[:match.start()] + payload + data[match.end():]
        else:
            check(b"<!-- folio:v1 " + owner not in data, "Incomplete annotation block.")
            updated = data + payload
        if data == updated:
            return
        check(len(updated) <= 8_000_000, "Annotation file is too large.")
        temp = ".folio-" + uuid4().hex
        handle = os.open(temp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=fd)
        try:
            with os.fdopen(handle, "wb") as stream:
                stream.write(updated)
                os.fchmod(handle, stat.S_IMODE(info.st_mode) & 0o777)
            check(project.version(info) == project.version(os.stat(name, dir_fd=fd, follow_symlinks=False)),
                  "File changed during save.")
            os.replace(temp, name, src_dir_fd=fd, dst_dir_fd=fd)
        finally:
            try:
                os.unlink(temp, dir_fd=fd)
            except FileNotFoundError:
                pass


def sync(db, root, doc, runs, pins):
    owner = db.execute("SELECT id FROM annotation_owner").fetchone()[0].encode()
    prior = dict(db.execute("SELECT path,digest FROM annotation_exports"))
    grouped = {path: [] for path in prior}
    latest = {r["commandId"]: r for r in runs if r.get("commandId")}

    def add(ref, key, text, status):
        row = db.execute("SELECT path,digest FROM file_versions WHERE id=?", (ref["source"],)).fetchone()
        if row:
            path, digest = row
            grouped.setdefault(path, []).append(dict(status=status, comment=text, quote=ref["text"],
                start=ref["start"], end=ref["end"], digest=digest, id=key))

    for pin in pins:
        add(pin, pin["id"], pin["note"], "pinned")
    for block in doc:
        if block["kind"] != "note":
            continue
        key = block["id"]
        task = latest.get(key, {})
        row = db.execute("SELECT excerpts FROM source_notes WHERE block=?", (key,)).fetchone()
        for ref in json.loads(row[0]) if row else task.get("sources", []):
            add(ref, key, block["text"], "undone" if task.get("undone") else task.get("status", "comment"))

    warnings = []
    for path, notes in grouped.items():
        # Escape comment terminators in user text, even inside a quoted passage.
        body = json.dumps(notes, ensure_ascii=False, indent=2).replace("--", r"\u002d\u002d")
        payload = b"\n\n<!-- folio:v1 " + owner + b"\n" + body.encode() + b"\n-->\n" if notes else b""
        digest = hashlib.sha256(payload).hexdigest()
        if digest == prior.get(path):
            continue
        try:
            replace(root, path, owner, payload, prior.get(path))
        except LibraryError as exc:
            warnings.append(f"{path} · {exc}")
            continue
        if payload:
            db.execute("INSERT OR REPLACE INTO annotation_exports VALUES (?,?)", (path, digest))
        else:
            db.execute("DELETE FROM annotation_exports WHERE path=?", (path,))
    return warnings

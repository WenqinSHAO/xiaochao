"""Project files and frozen citations. Selection offsets count Unicode characters."""
import csv
import io
import json
from urllib.parse import urlsplit
from uuid import uuid4

from . import project
from .project import LibraryError, check


def setup(db, root):
    db.execute("""CREATE TABLE IF NOT EXISTS artefacts(
               id TEXT PRIMARY KEY, title TEXT, kind TEXT, url TEXT, raw TEXT, body TEXT, run TEXT)""")
    db.execute("""CREATE TABLE IF NOT EXISTS pins(
               id TEXT PRIMARY KEY, source TEXT, start INTEGER, end INTEGER, note TEXT)""")
    db.execute("""CREATE TABLE IF NOT EXISTS source_notes(
               block TEXT PRIMARY KEY, excerpts TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS file_versions(
               id TEXT PRIMARY KEY, path TEXT, digest TEXT, title TEXT, kind TEXT, url TEXT, run TEXT,
               UNIQUE(path,digest))""")
    # Migrate user imports only. Legacy reply snapshots stay in the database.
    for key, title, kind, url, raw, run in db.execute(
            "SELECT id,title,kind,url,raw,run FROM artefacts "
            "WHERE run IS NULL AND id NOT IN (SELECT id FROM file_versions)").fetchall():
        save_file(db, root, title, kind, raw, url, run, key)


def table(raw, kind):
    try:
        rows = list(csv.reader(io.StringIO(raw), delimiter="," if kind == "csv" else "\t", strict=True))
    except csv.Error:
        raise LibraryError("Could not parse this table. Import it as plain text instead.") from None
    check(sum(max(1, len(row)) for row in rows) <= 20000, "Use a table with at most 20,000 cells.")
    return rows


def excerpts(db, ids=None):
    rows = db.execute("""SELECT p.id, a.id, a.title, p.start, p.end, p.note,
                         substr(a.body, p.start+1, p.end-p.start)
                         FROM pins p JOIN artefacts a ON p.source=a.id ORDER BY p.rowid""")
    pins = {k: dict(id=k, source=source, title=title, start=start, end=end, note=note, text=text)
            for k, source, title, start, end, note, text in rows}
    if ids is None:
        return list(pins.values())
    check(isinstance(ids, list) and 1 <= len(ids) <= 12 and
          all(isinstance(k, str) and k in pins for k in ids) and len(ids) == len(set(ids)),
          "Choose up to 12 saved excerpts.")
    return [pins[k] for k in ids]


def save_file(db, root, title, kind, raw, url="", run=None, key=None, path=None):
    if kind in ("csv", "tsv"):
        table(raw, kind)
    text = url + "\n\n" + raw if url and raw != url else raw
    path = project.write(root, path or project.filename(title, kind), text)
    return read_file(db, root, path, (key or uuid4().hex, title, kind, url, run))


def read_file(db, root, path, metadata=None):
    raw, digest, version, annotations = project.read(root, path)
    row = db.execute("SELECT id,title,kind,url,run FROM file_versions WHERE path=? AND digest=?",
                     (path, digest)).fetchone()
    if not row:
        row = metadata or (uuid4().hex, path.split("/")[-1], project.kind(path), "", None)
        db.execute("INSERT INTO file_versions VALUES (?,?,?,?,?,?,?)", (row[0], path, digest, *row[1:]))
    key, title, kind, url, run = row
    if kind == "link" and raw != url:
        raw = raw.removeprefix(url + "\n\n")
    result = dict(id=key, path=path, version=version, title=title, kind=kind, url=url, run=run, raw=raw,
                  annotations=annotations, digest=digest)
    if kind in ("csv", "tsv"):
        result["rows"] = table(raw, kind)
        result["body"] = "\n".join("\t".join(r) for r in result["rows"])
    elif kind != "markdown":
        result["body"] = raw
    return result


def snapshot(db, root, key):
    row = db.execute("""SELECT a.title,a.kind,a.url,a.raw,a.body,a.run,f.path
                      FROM artefacts a JOIN file_versions f ON a.id=f.id WHERE a.id=?""", (key,)).fetchone()
    if row:
        title, kind, url, raw, saved, run, path = row
        source = dict(id=key, title=title, path=path, kind=kind, url=url, raw=raw, body=saved, run=run)
        if kind in ("csv", "tsv"):
            source["rows"] = table(raw, kind)
        try:
            current = read_file(db, root, path)
            if current["id"] == key:
                source.update(version=current["version"], digest=current["digest"], annotations=current["annotations"])
        except LibraryError:
            pass
        return source
    row = db.execute("SELECT path FROM file_versions WHERE id=?", (key,)).fetchone()
    check(row, "Source unavailable.")
    source = read_file(db, root, row[0])
    check(source["id"] == key, "The file changed. Reopen it before selecting a passage.")
    return source


def selection(db, root, data):
    source = snapshot(db, root, data["source"])
    body = source.get("body", data.get("body"))
    check(isinstance(body, str) and len(body) <= 600000 and "\x00" not in body,
          "The reading copy is unavailable. Reopen the file.")
    # Only an actual pin/comment needs an immutable reading copy for future reference.
    db.execute("INSERT OR IGNORE INTO artefacts VALUES (?,?,?,?,?,?,?)",
               (source["id"], source["title"], source["kind"], source["url"],
                source["raw"], body, source["run"]))
    start, end = data["start"], data["end"]
    check(type(start) is int and type(end) is int and 0 <= start < end <= len(body)
          and body[start:end] == data["text"] and data["text"].strip(),
          "Select text from the current source.")
    check(end-start <= 24000, "Select up to 24,000 characters.")
    return dict(id=uuid4().hex, source=data["source"], title=source["title"], start=start, end=end,
                text=data["text"], note="")


def attach(db, root, block, data):
    # Freeze references when the writer creates the note, before any agent call.
    refs = excerpts(db, data["pins"]) if "pins" in data else [selection(db, root, data["selection"])]
    check(not note_sources(db, block), "This comment already has sources.")
    db.execute("INSERT INTO source_notes VALUES (?,?)", (block, json.dumps(refs, ensure_ascii=False)))
    return refs


def note_sources(db, block):
    row = db.execute("SELECT excerpts FROM source_notes WHERE block=?", (block,)).fetchone()
    return json.loads(row[0]) if row else None


def library(db, root, data):
    op = data["op"]
    opened = None
    if op == "add":
        title, kind = data["title"].strip(), data["kind"]
        raw = data["raw"].replace("\r\n", "\n").replace("\r", "\n")
        url = data.get("url", "").strip()
        check(kind in ("text", "markdown", "csv", "tsv", "link"), "Unsupported source type.")
        check(0 < len(title) <= 160 and "\n" not in title, "Enter a short title.")
        if kind == "link":
            parts = urlsplit(url)
            check(parts.scheme in ("http", "https") and parts.hostname and not parts.username
                  and len(url) <= 4096, "Use a full HTTP or HTTPS link without credentials.")
            raw = raw if raw.strip() else url
        else:
            url = ""
        check(raw.strip() and len(raw) <= 500000 and "\x00" not in raw,
              "Use nonempty text up to 500,000 characters.")
        check("run" not in data, "Chat replies remain in the conversation.")
        opened = save_file(db, root, title, kind, raw, url)
    elif op == "read":
        check(project.visible(data["path"], project.database_name(db)), "Choose a project file.")
        opened = read_file(db, root, data["path"])
    elif op == "pin":
        ref = selection(db, root, data)
        start, end, note = ref["start"], ref["end"], data.get("note", "").strip()
        pins = excerpts(db)
        check(len(note) <= 1000 and len(pins) < 12 and
              sum(len(p["text"]) for p in pins) + end-start <= 24000,
              "Use up to 12 excerpts, 24,000 characters in total and 1,000 per note.")
        db.execute("INSERT INTO pins VALUES (?,?,?,?,?)",
                   (ref["id"], data["source"], start, end, note))
    elif op == "unpin":
        db.execute("DELETE FROM pins WHERE id=?", (data["id"],))
    elif op == "open":
        opened = snapshot(db, root, data["id"])
    else:
        check(op == "list", "Unknown library operation.")
    result = dict(root=str(root), items=project.scan(root, project.database_name(db)), pins=excerpts(db))
    if opened:
        owner = db.execute("SELECT id FROM annotation_owner").fetchone()[0]
        if db.execute("SELECT 1 FROM annotation_exports WHERE path=?", (opened["path"],)).fetchone():
            opened["annotations"] = [note for note in opened.get("annotations", []) if note["owner"] != owner]
        opened["related"] = [row[0] for row in db.execute(
            "SELECT id FROM file_versions WHERE path=? AND id!=? AND id IN (SELECT id FROM artefacts)",
            (opened["path"], opened["id"]))]
        result["source"] = opened
    return result

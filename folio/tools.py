"""Bounded read-only tools. The store supplies the saved revision and authorizes each call."""
import base64
import hashlib
import re
import time
from pathlib import Path

from . import artefact_reader, media, project
from .context import find_blocks, manuscript, passage


def tool(name, description, **params):
    return dict(type="function", name=name, description=description,
                inputSchema=dict(type="object", additionalProperties=False, required=list(params),
                                 properties={k: {"type": v} for k, v in params.items()}))


MANUSCRIPT = [
    tool("manuscript_outline", "Page headings from a one-based block number. Start at 1.", start="integer"),
    tool("search_manuscript", "Find literal text from block start (1 for the beginning). Read hits before editing.",
         query="string", start="integer"),
    tool("read_passage", "Read a numbered manuscript block and neighbors. Use offset 0 for a full block, "
         "nextOffset for continuation. Partial excerpts are read-only.", number="integer", offset="integer"),
]


PROJECT = [
    tool("list_project", "List visible project files, start at 0.", start="integer"),
    tool("search_project", "Find literal text in readable project files. Skips binary content. Start at file 0, follow next for more.",
         query="string", start="integer"),
]
FILE = tool("read_artefact", "Read any project file. Returns text (including SVG, PDF and Office text when available) "
            "or a base64 byte range for binary/large files. Start at offset 0, follow nextOffset. Use read_image for pictures.",
            path="string", offset="integer")
FIND = tool("search_artefact", "Search within one permitted file for literal text. "
            "Use offset 0 to start, then read_artefact around result offsets.",
            path="string", query="string", offset="integer")
IMAGE = tool("read_image", "View a project raster image (PNG, JPEG, GIF or WebP). "
             "Use read_artefact for SVG plots as XML. Up to 4 images per turn.",
             path="string")
SOURCE = tool("read_source", "Read around a saved excerpt by one-based source number. "
              "Use offset -1 around the selection, or a zero-based character offset.",
              source="integer", offset="integer")


def readers(run):
    if run.get("reviewing"):
        return []
    specs = []
    if run["mode"] in ("command", "document"):
        mark = tool("mark_edit_scope", "Replace your editing locks with these complete numbered blocks. "
                    "Pass [] to release them. Reading needs no lock.", blocks="array")
        mark["inputSchema"]["properties"]["blocks"]["items"] = {"type": "integer"}
        specs.append(mark)
    if run.get("document") or run["context"].get("coverage") == "partial":
        specs.extend(MANUSCRIPT)
    if run.get("editorial"):
        specs.append(tool("read_editorial", "Read a saved collection (editorialNotes or pendingProposals) "
                          "as JSON, starting at character offset 0. Continue at nextOffset.",
                          collection="string", offset="integer"))
    if run.get("notes") and run["mode"] == "document":
        specs.append(tool("read_decisions", "Inspect earlier proposal decisions, newest requests first. "
                          "Start at 0. Follow next for more. Excludes private decision reasons.",
                          start="integer"))
    if run.get("sources"):
        specs.append(SOURCE)
    if run.get("projectAccess"):
        specs.extend(PROJECT)
    if run.get("fileAccess"):
        specs.extend((FILE, FIND, IMAGE))
    return specs


def excerpt(text, offset):
    if offset > len(text):
        raise ValueError
    page = dict(offset=offset, text=text[offset:offset+4000], length=len(text))
    if offset + 4000 < len(text):
        page["nextOffset"] = offset + 4000
    return page


def file_info(run, path, digest, text):
    item = dict(path=path, digest=digest)
    if project.kind(path) in ("csv", "tsv"):
        item["header"] = text[:512].split("\n", 1)[0]
    for step in run.get("reads", []):
        result = step["result"]
        for old in result.get("results", [result]):
            if old.get("path") == path and old.get("digest") and old["digest"] != digest:
                item["changedSinceRead"] = True
    return item


def allowed_path(run, path):
    named = re.search(r"(?<![\w./-])" + re.escape(path) + r"(?![\w/-]|\.\w)", run["prompt"])
    hint = run["context"].get("fileMatch", {})
    return (run.get("projectAccess") or named or path == hint.get("suggestion")
            or any(path == f["path"] for f in run.get("files", [])))


def image_read(run, path, root):
    if path.casefold().endswith(".folio.md") or not allowed_path(run, path):
        raise ValueError
    suffix = Path(path).suffix.lower()
    if suffix == ".svg":
        raise project.LibraryError("Read SVG plots as XML with read_artefact.")
    if suffix not in media.RASTER:
        raise project.LibraryError("Choose a PNG, JPEG, GIF or WebP image in the project.")
    if sum(step.get("tool") == "read_image" for step in run.get("reads", [])) >= 4:
        raise project.LibraryError("Use at most 4 image reads per turn.")
    try:
        data, mime, _ = media.read_picture(root, path)
    except project.LibraryError:
        raise project.LibraryError("Cannot read that image. Check its relative path and format.") from None
    digest = hashlib.sha256(data).hexdigest()
    info = file_info(run, path, digest, "")
    info.update(mime=mime, bytes=len(data))
    return dict(info, _image=dict(mime=mime,
                  data_url="data:" + mime + ";base64," + base64.b64encode(data).decode("ascii")))


def project_read(run, name, args, root, database):
    if name in ("read_artefact", "search_artefact"):
        path = args["path"]
        if not project.visible(path, database) or not allowed_path(run, path):
            raise ValueError
        digest, text = artefact_reader.read(root, path, args["offset"])
        if isinstance(text, dict):
            if name == "search_artefact":
                raise project.LibraryError("No searchable text. Use read_artefact for byte ranges.")
            return dict(file_info(run, path, digest, ""), **text)
        info = file_info(run, path, digest, text)
        if name == "search_artefact":
            info["matches"] = []
            for match in re.compile(re.escape(args["query"]), re.I).finditer(text, args["offset"]):
                if len(info["matches"]) >= 12:
                    info["nextOffset"] = match.start()
                    break
                offset = max(0, match.start()-80)
                info["matches"].append(dict(offset=offset, preview=text[offset:match.end()+100]))
            return info
        return dict(info, **excerpt(text, args["offset"]))
    files = project.scan(root, database)
    start = args["start"]
    if name == "list_project":
        page = dict(paths=[item["path"] for item in files[start:start+30]])
        if start + 30 < len(files):
            page["next"] = start + 30
        return page
    page = dict(results=[])
    pattern = re.compile(re.escape(args["query"]), re.I)
    size = 0
    deadline = time.monotonic() + 2
    for i, item in enumerate(files[start:], start):
        if i-start >= 40 or size >= 2_000_000 or time.monotonic() >= deadline or len(page["results"]) >= 8:
            page["next"] = i
            break
        path = item["path"]
        suffix = Path(path).suffix.lower()
        if suffix in media.RASTER or item["bytes"] > artefact_reader.MAX_INPUT:
            page["skipped"] = page.get("skipped", 0) + 1
            continue
        size += item["bytes"]
        try:
            digest, text = artefact_reader.read(root, path, 0)
        except project.LibraryError:
            page["skipped"] = page.get("skipped", 0) + 1
            continue
        if isinstance(text, dict):
            page["skipped"] = page.get("skipped", 0) + 1
            continue
        match = pattern.search(text)
        if match:
            start_at = max(0, match.start()-64)
            page["results"].append(dict(file_info(run, path, digest, text),
                                        offset=start_at, preview=text[start_at:start_at+240]))
    return page


def read(run, name, args, doc, db, root):
    spec = next((t for t in readers(run) if t["name"] == name), None)
    if not spec or not isinstance(args, dict):
        raise ValueError
    params = spec["inputSchema"]["properties"]
    if args.keys() != params.keys():
        raise ValueError
    for key, value in args.items():
        if params[key]["type"] == "integer":
            if type(value) is not int or value < (-1 if name == "read_source" and key == "offset" else 0):
                raise ValueError
        elif not isinstance(value, str) or not value.strip() or len(value) > (4096 if key == "path" else 120):
            raise ValueError
    if name == "read_editorial":
        from .context import compact
        if args["collection"] not in run["editorial"]:
            raise ValueError
        return excerpt(compact(run["editorial"][args["collection"]]), args["offset"])
    if name == "read_decisions":
        from .store import decision_page
        return decision_page(db, args["start"])
    if name == "read_source":
        if not 1 <= args["source"] <= len(run["sources"]):
            raise ValueError
        pin = run["sources"][args["source"]-1]
        body, path, digest = db.execute(
            "SELECT a.body,f.path,f.digest FROM artefacts a JOIN file_versions f ON a.id=f.id WHERE a.id=?",
            (pin["source"],)).fetchone()
        offset = args["offset"] if args["offset"] >= 0 else max(0, pin["start"]-1000)
        return dict(path=path, digest=digest, selection=[pin["start"], pin["end"]], **excerpt(body, offset))
    if name == "read_image":
        return image_read(run, args["path"], root)
    if name in ("read_artefact", "search_artefact", "list_project", "search_project"):
        return project_read(run, name, args, root, project.database_name(db))
    blocks = manuscript(doc)
    if name == "read_passage":
        return passage(blocks, **args)
    return find_blocks(blocks, **args)

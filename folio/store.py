"""One local manuscript. Each mutation and its evidence share a transaction."""
import json
import re
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from . import annotations, library, project, tools
from .context import command_context, find_blocks, manuscript, model_context

KINDS = {"p", "h1", "h2", "bullet", "number", "note"}
ACTIVE = {"working", "ready", "conflict"}


class Invalid(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Invalid(message)


def uid():
    return uuid4().hex


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def line(text):
    return isinstance(text, str) and not any(c in text for c in "\r\n\x00")


def validate(doc):
    require(isinstance(doc, list) and doc, "A document needs a block.")
    ids = set()
    for b in doc:
        require(isinstance(b, dict) and set(b) == {"id", "kind", "text"}
                and isinstance(b["id"], str) and re.fullmatch("[a-zA-Z0-9_-]{1,64}", b["id"])
                and b["id"] not in ids and isinstance(b["kind"], str)
                and b["kind"] in KINDS and line(b["text"]), "Invalid or duplicate block.")
        ids.add(b["id"])
    dump(doc).encode()


def block(doc, target):
    return next((b for b in doc if b["id"] == target), None)


def command_sources(db, data):
    if data.get("attached"):
        refs = library.note_sources(db, data["commandId"])
        require(refs and not data.get("pins"), "Reopen the linked note to check its sources.")
        return refs
    if data.get("shortcut") == "source":
        return library.excerpts(db, data["pins"])


def prepare_request(data, doc, parent=None, sources=None, db=None, root=None):
    mode, target = data["mode"], data.get("target")
    require(mode in ("discuss", "revise", "command"), "Unknown mode.")
    prompt = data["prompt"].strip()
    require(len(prompt) <= 12000, "Enter a shorter instruction.")
    base = block(doc, target)
    run = dict(mode=mode, requestMode=mode, target=target, base=base, prompt=prompt)
    if mode == "command":
        command = block(doc, data.get("commandId"))
        require(target is None and command and command["kind"] == "note", "Choose a command line.")
        run["commandId"] = command["id"]
        run["context"] = command_context(doc, command, prompt, data.get("detached", False))
        if parent:
            require(parent.get("commandId") == command["id"] and parent["status"] == "answered"
                    and data["shortcut"] == "now", "Choose an answered command.")
            run["parentId"] = parent["id"]
            run["manual"] = parent.get("manual", parent.get("shortcut") != "now")
            exchange = parent["context"].get("exchange", []) + [
                dict(instruction=parent["prompt"], answer=parent["answer"])]
            run["context"]["exchange"] = exchange[-3:]
            sources = parent.get("sources")
        elif data["shortcut"] == "source":
            require(sources and prompt == command["text"].strip(), "Choose saved excerpts and enter an instruction.")
        elif data["shortcut"] == "note":
            require(prompt == command["text"].strip(), "The editorial note changed.")
            run["context"]["request"] = "Propose one edit based on this editorial note for manual review."
        else:
            match = re.fullmatch(r"@(now|todo|tdodo)\s+(.+)", command["text"].rstrip(), re.I)
            require(match and match[1].lower().replace("tdodo", "todo") == data["shortcut"]
                    and match[2].strip() == prompt, "The command line changed.")
    else:
        if target is not None or mode == "revise":
            require(base and base["kind"] != "note", "Choose a manuscript block.")
        run["context"] = {"paragraph": base["text"]} if base else {}
        if data.get("document") is True:
            run["document"] = True
            blocks = manuscript(doc)
            scope = run["context"]
            scope["totalBlocks"] = len(blocks)
            scope["outline"] = find_blocks(blocks, 1)["results"]
            if base:
                scope["focusedBlock"] = next((b["number"] for b in blocks if b["id"] == target), None)
            if db is not None:
                pairs = [dict(instruction=r["prompt"][:1000], answer=r["answer"][:3000])
                         for r in runs(db) if r.get("document") and r["status"] == "answered"
                         and r["mode"] == "discuss" and not r.get("commandId")]
                if pairs:
                    scope["exchange"] = pairs[-3:]
    if data.get("projectAccess") is True:
        run["projectAccess"] = True
    if mode == "command" or run.get("projectAccess") or run.get("document") or any(
            ext in prompt.lower() for ext in project.KINDS):
        run["fileAccess"] = True
        if root:
            hint = project.path_hint(root, prompt)
            if hint:
                run["context"]["fileMatch"] = hint
    if data.get("shortcut"):
        run["shortcut"] = data["shortcut"]
    if sources:
        run["manual"] = True
        run["sources"] = sources
        run["context"]["sources"] = [{k: p[k] for k in ("title", "text", "note")} for p in sources]
        if db is not None:
            for i, pin in enumerate(sources):
                kind, body = db.execute("SELECT kind,body FROM artefacts WHERE id=?", (pin["source"],)).fetchone()
                if kind in ("csv", "tsv"):
                    run["context"]["sources"][i]["header"] = body[:512].split("\n", 1)[0]
    run["modelContext"] = model_context(run)
    return run


def preview(data, db=None, root=None):
    # Use the same draft and history as submission, without persisting an unsent request.
    require(data["mode"] in ("discuss", "revise"), "Unknown mode.")
    doc = data["doc"] if data.get("document") else ([] if data["passage"] is None else [data["passage"]])
    if doc:
        validate(doc)
    return prepare_request(data, doc, db=db, root=root)["modelContext"]


def event(run, status):
    run["status"] = status
    run["events"].append({"status": status, "at": time.time()})


def get_run(db, key):
    row = db.execute("SELECT data FROM runs WHERE id=?", (key,)).fetchone()
    require(row, "Unknown request.")
    return json.loads(row[0])


def put(db, run):
    db.execute("INSERT INTO runs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
               (run["id"], dump(run)))


def runs(db):
    return [json.loads(row[0]) for row in db.execute("SELECT data FROM runs ORDER BY rowid")]


def head(db):
    rev, data = db.execute("SELECT id,doc FROM revisions ORDER BY id DESC LIMIT 1").fetchone()
    return rev, json.loads(data)


def original(db, run):
    return json.loads(db.execute("SELECT doc FROM revisions WHERE id=?", (run["baseRev"],)).fetchone()[0])


def preceding(doc, anchor):
    previous = None
    for b in doc:
        if b["id"] == anchor:
            return previous
        if b["kind"] != "note" and b["text"].strip():
            previous = b


def check_support(run, doc):
    if "support" not in run or run.get("manual"):
        return False
    previous = preceding(doc, run["commandId"])
    if ((previous and previous["id"]) != run["preceding"] or
            any(block(doc, b["id"]) != b for b in run["support"])):
        run.update(manual=True, staleEvidence=True)
        return True
    return False


def revision(db, doc, actor, action, run=None):
    row = db.execute("SELECT max(id) FROM revisions").fetchone()
    return db.execute("INSERT INTO revisions(parent,at,actor,action,run,doc) VALUES (?,?,?,?,?,?)",
                      (row[0], time.time(), actor, action, run, dump(doc))).lastrowid


class Store:
    def __init__(self, path, demo=False):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.root = self.path.parent.resolve()
        self.annotation_warnings = []
        with self.transaction() as db:
            annotations.setup(db)
            library.setup(db, self.root)
            db.execute("""CREATE TABLE IF NOT EXISTS revisions(
                       id INTEGER PRIMARY KEY, parent INTEGER, at REAL, actor TEXT,
                       action TEXT, run TEXT, doc TEXT)""")
            db.execute("CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, data TEXT)")
            if not db.execute("SELECT 1 FROM revisions").fetchone():
                fixture = Path(__file__).resolve().parents[1] / "fixtures/ferry.json"
                doc = json.loads(fixture.read_text()) if demo else [{"kind": "p", "text": ""}]
                revision(db, [dict(b, id=uid()) for b in doc], "Folio", "Created")
            for r in runs(db):
                if r["status"] == "working":
                    event(r, "interrupted")
                    put(db, r)

    @contextmanager
    def transaction(self):
        db = sqlite3.connect(self.path, timeout=8)
        try:
            db.execute("BEGIN IMMEDIATE")
            with db:
                yield db
            # Disk annotations are a projection. Never roll back manuscript edits on a file conflict.
            if db.total_changes:
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    if any(db.execute("SELECT 1 FROM " + name + " LIMIT 1").fetchone()
                           for name in ("source_notes", "pins", "annotation_exports", "artefacts")):
                        self.annotation_warnings = annotations.sync(db, self.root, head(db)[1],
                                                                    runs(db), library.excerpts(db))
        finally:
            db.close()

    def artefacts(self, data):
        if data["op"] == "tree":
            return {"items": project.scan(self.root), "warnings": self.annotation_warnings}
        with self.transaction() as db:
            if data["op"] == "preview":
                validate(data["doc"])
                data = dict(data, mode="command", shortcut=data.get("shortcut", "source"))
                return prepare_request(data, data["doc"], sources=command_sources(db, data), db=db, root=self.root)["modelContext"]
            return library.library(db, self.root, data)

    def state(self, history=False):
        with self.transaction() as db:
            rev, doc = head(db)
            links = {b["id"]: refs for b in doc if b["kind"] == "note"
                     and (refs := library.note_sources(db, b["id"]))}
            result = dict(rev=rev, doc=doc, runs=runs(db), sourceNotes=links)
            if history:
                db.row_factory = sqlite3.Row
                result["history"] = [dict(row, doc=json.loads(row["doc"]))
                                     for row in db.execute("SELECT * FROM revisions ORDER BY id DESC")]
            return result

    def change(self, data, adapter):
        """Check the client version, flush pending input, then act on the latest text."""
        op = data["op"]
        with self.transaction() as db:
            rev, doc = head(db)
            if op in ("accept", "reject", "cancel"):
                r = get_run(db, data["id"])
                if r["status"] not in ACTIVE:
                    return {"rev": rev, "run": r, "duplicate": True}
            require(data["rev"] == rev, "Another tab saved changes. Copy your unsaved text before reloading.")
            incoming = data["doc"]
            validate(incoming)
            if op == "attach":
                key = data["commandId"]
                note = block(incoming, key)
                require(note and note["kind"] == "note" and not block(doc, key), "Choose a new note.")
                refs = library.attach(db, self.root, key, data)
            current = next((r for r in reversed(runs(db)) if r["status"] in ACTIVE), None)
            if doc != incoming:
                action = data.get("action", "Edited")
                require(action in ("Edited", "Undo", "Redo"), "Invalid action.")
                rev = revision(db, incoming, "You", action)
                doc = incoming
            if current and check_support(current, doc):
                put(db, current)
            if current and current["mode"] == "revise" and (
                block(doc, current["target"]) != current["base"] or data.get("touched") == current["id"]
            ):
                current["overlap"] = True
                if current["status"] == "ready":
                    event(current, "conflict")
                put(db, current)

            if op == "attach":
                return dict(rev=rev, run=current, sources=refs)
            if op == "save":
                return dict(rev=rev, run=current)
            if op in ("start", "queue"):
                require(op == "queue" or not current, "Finish the open request first.")
                shortcut = data.get("shortcut")
                if op == "queue" or shortcut is not None or data["mode"] == "command":
                    require(data["mode"] in ("command", "discuss") and shortcut in ("now", "todo", "note", "source"),
                            "Invalid command.")
                    require(op == "queue" or shortcut != "todo", "To-dos must be queued.")
                    if shortcut in ("note", "source"):
                        require(op == "start" and data["mode"] == "command", "Invalid note request.")
                parent = get_run(db, data["parentId"]) if data.get("parentId") else None
                if parent:
                    require(data["mode"] == "command" and op == "start", "Invalid follow-up.")
                sources = command_sources(db, data) if data["mode"] == "command" else None
                r = prepare_request(data, doc, parent, sources, db, self.root)
                require(r["prompt"], "Enter an instruction.")
                r.update(id=uid(), baseRev=rev, events=[], adapter=adapter, appVersion="0.1")
                if op == "queue" or shortcut in ("note", "source"):
                    r["manual"] = True
                event(r, "queued" if op == "queue" else "working")
                put(db, r)
                return dict(rev=rev, run=r)
            if op in ("run-task", "dismiss"):
                r = get_run(db, data["id"])
                require(r["status"] == "queued" and r["mode"] in ("discuss", "command"), "Task is already closed.")
                if op == "run-task":
                    require(not current, "Finish the open request first.")
                    # Preserve the exact excerpt and request prepared when the task was written.
                    r.setdefault("requestMode", r["mode"])
                    r.update(adapter=adapter, dispatchRev=rev, manual=True)
                    r.pop("activity", None)
                    if r.get("deferred"):
                        r["context"]["todo"] = r["deferred"]["text"]
                    if r["mode"] == "command":
                        scope = r["context"]
                        if "totalBlocks" not in scope:
                            # Preserve old excerpts and their numbers, including a detached task.
                            scope.pop("titleId", None)
                            scope.pop("index", None)
                            count = len(manuscript(original(db, r))) if scope["blocks"] else 0
                            scope.update(totalBlocks=count, sectionPath=[],
                                         coverage="partial" if count > len(scope["blocks"]) else "whole")
                        r["modelContext"] = model_context(r)
                    event(r, "working")
                else:
                    event(r, "dismissed")
                put(db, r)
                return dict(rev=rev, run=r)
            require(op in ("accept", "reject", "cancel"), "Unknown action. Restart Folio to load the latest version.")
            require(current and current["id"] == data["id"], "Request is closed.")
            r = current
            if op == "accept":
                if r["status"] == "conflict":
                    return dict(rev=rev, run=r)
                require(r["status"] == "ready" and block(doc, r["target"]) == r["base"],
                        "No matching proposal.")
                text = data["text"]
                require(line(text) and text.strip(), "Enter one nonempty paragraph.")
                b = block(doc, r["target"])
                adjusted = text != r["proposal"]
                automatic = data.get("automatic", False)
                require(not automatic or (r.get("insertId") and r["target"] == r.get("commandId")
                                          and not r.get("manual") and r.get("shortcut") == "now" and not adjusted),
                        "Only an unchanged insertion can be accepted automatically.")
                if r.get("insertId"):
                    require(not block(doc, r["insertId"]), "Insertion already exists.")
                    doc.insert(doc.index(b)+1, dict(id=r["insertId"], kind="p", text=text))
                    r["automatic"] = bool(automatic)
                else:
                    require(text != b["text"], "The wording is unchanged.")
                    b["text"] = text
                event(r, "adjusted" if adjusted else "accepted")
                r["final"] = text
                decision = "Edited and accepted" if adjusted else "Accepted"
                if automatic:
                    decision = "Inserted after countdown"
                r["revision"] = rev = revision(db, doc, "You + " + r["adapter"] if adjusted else r["adapter"],
                                               decision, r["id"])
            elif op == "cancel":
                # A user can hit Stop while the completed reply is in transit.
                event(r, "cancelled")
            elif op == "reject":
                require(r["status"] in ("ready", "conflict"), "No proposal to reject.")
                event(r, "rejected")
            else:
                raise Invalid("Unknown action.")
            put(db, r)
            return dict(rev=rev, run=r)

    def read_tool(self, key, name, args):
        """Keep the original input immutable. Record what each in-turn tool actually returned."""
        with self.transaction() as db:
            run = get_run(db, key)
            require(run["status"] == "working", "Request is closed.")
            reads = run.setdefault("reads", [])
            try:
                result = tools.read(run, name, args, original(db, run), db, self.root)
            except ValueError:
                raise Invalid("Invalid read request. Check the tool parameters and available scope.") from None
            reads.append(dict(tool=name, arguments=args, result=result))
            run["activity"] = "read"
            if name in ("search_project", "read_artefact", "search_artefact", "read_source"):
                run["manual"] = True
            put(db, run)
            return result

    def _resolve_command(self, db, run, result):
        require(isinstance(result, dict) and set(result).difference({"evidence"}) == {"operation", "target", "text"},
                "Invalid command reply.")
        op, target = result["operation"], result["target"]
        run["operation"] = op
        if op == "todo":
            require(run.get("shortcut") == "source" and not run.get("deferred")
                    and target == "" and line(result["text"]) and 0 < len(result["text"].strip()) <= 1000,
                    "Invalid deferred task.")
            run["deferred"] = dict(text=result["text"], modelContext=run["modelContext"],
                                   reads=run.pop("reads", []))
            for field in ("thread", "turn", "model"):
                if field in run:
                    run["deferred"][field] = run.pop(field)
            event(run, "queued")
            return None
        if op == "answer":
            require(target == "", "Answers cannot target text.")
            run["mode"] = "discuss"
            return {"answer": result["text"]}
        scope = run["context"]
        snapshot = original(db, run)
        supplied = list(scope["blocks"])
        by_number = {b["number"]: b for b in manuscript(snapshot)}
        evidence = result.get("evidence", [])
        available = {b.get("number") for b in supplied} | {h["n"] for h in scope.get("outline", [])}
        for read in run.get("reads", []):
            if read["tool"] == "read_passage":
                for item in read["result"]["blocks"]:
                    available.add(item["n"])
                    if not item.get("partial"):
                        supplied.append(by_number[item["n"]])
            if read["tool"] in ("search_manuscript", "manuscript_outline"):
                available.update(item["n"] for item in read["result"]["results"])
        require(isinstance(evidence, list) and all(type(n) is int and n in available for n in evidence),
                "Unknown evidence reference.")
        run["evidence"] = evidence
        if "totalBlocks" in scope:
            # Resolve references against the saved excerpt, never the current order.
            mapping = {str(b["number"]): b["id"] for b in supplied if "offset" not in b}
            require(isinstance(target, str) and (target in mapping or target == "here"),
                    "The proposed edit is outside the supplied text.")
            target = run["commandId"] if target == "here" else mapping[target]
            result = dict(result, target=target)
        seen = block(supplied, target)
        require((op == "replace" and seen) or
                (op == "insert" and (seen or target == run["commandId"])),
                "The proposed edit is outside the supplied text.")
        # Bind the chosen ID to the original snapshot, even after a queued task
        # has waited through intervening edits. Never rebase by matching text.
        base = block(snapshot, target)
        run.update(mode="revise", target=target, base=base)
        if op == "insert":
            run["insertId"] = uid()
            if target == run["commandId"] and not run.get("manual"):
                previous = preceding(snapshot, target)
                run["preceding"] = previous["id"] if previous else None
                supporting = set(evidence)
                supporting.update(step["arguments"]["number"] for step in run.get("reads", [])
                                  if step["tool"] == "read_passage")
                run["support"] = [block(snapshot, by_number[n]["id"]) for n in sorted(supporting)]
                if previous and previous not in run["support"]:
                    run["support"].append(previous)
                check_support(run, head(db)[1])
        if block(head(db)[1], target) != base:
            run["overlap"] = True
        return dict(operation=op, target=target, text=result["text"])

    def write_output(self, key, path, text):
        """Only explicit file tool calls can create an agent output."""
        with self.transaction() as db:
            run = get_run(db, key)
            require(run["status"] == "working" and run["mode"] != "revise", "No active file request.")
            require(isinstance(path, str) and len(path) <= 500 and
                    Path(path).suffix.lower() in (".md", ".markdown", ".txt", ".csv", ".tsv") and
                    Path(path).name.casefold() not in ("agents.md", "agents.override.md", "skill.md"),
                    "Choose a project-relative Markdown, text, CSV or TSV filename.")
            require(len(run.get("files", [])) < 20, "File limit reached for this turn.")
            source = library.save_file(db, self.root, Path(path).name, project.kind(path), text,
                                       run=run["id"], path=path)
            file = dict(path=source["path"], title=Path(source["path"]).name, kind=source["kind"],
                        source=source["id"])
            run.setdefault("files", []).append(file)
            run["activity"] = "file"
            put(db, run)
            return file["path"]

    def update(self, key, *, result=None, error=None, metadata=None):
        with self.transaction() as db:
            r = get_run(db, key)
            if r["status"] != "working":
                return
            if metadata:
                r.update({k: v for k, v in metadata.items() if k in ("thread", "turn", "model", "activity", "commentary")})
                if "webSearch" in metadata:
                    r.setdefault("webSearches", []).append(metadata["webSearch"])
                    r["activity"] = "web"
                    r["manual"] = True
                if "toolFailure" in metadata:
                    r.setdefault("toolFailures", []).append(metadata["toolFailure"])
                    r["activity"] = "blocked"
            if error:
                event(r, "failed")
                r["error"] = error
            elif result is not None:
                if r["mode"] == "command":
                    result = self._resolve_command(db, r, result)
                    if result is None:
                        put(db, r)
                        return
                if r["mode"] == "discuss":
                    require(isinstance(result, dict) and set(result) == {"answer"}
                            and isinstance(result["answer"], str) and result["answer"].strip(),
                            "Invalid discussion reply.")
                    r["answer"] = result["answer"]
                    event(r, "answered")
                else:
                    require(isinstance(result, dict) and set(result) == {"target", "operation", "text"}
                            and result["target"] == r["target"]
                            and result["operation"] == ("insert" if r.get("insertId") else "replace")
                            and line(result["text"]) and result["text"].strip()
                            and result["text"] != r["base"]["text"], "Invalid or unchanged proposal.")
                    r["proposal"] = result["text"]
                    r["operation"] = result["operation"]
                    event(r, "conflict" if r.get("overlap") else "ready")
            put(db, r)

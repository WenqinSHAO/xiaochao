"""One local manuscript. Each mutation and its evidence share a transaction."""
import json
import re
import sqlite3
import time
import zlib
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from . import annotations, edits, library, media, project, tools
from .context import command_context, find_blocks, manuscript, model_context

KINDS = {"p", "h1", "h2", "h3", "h4", "bullet", "number", "note"}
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
        require(isinstance(data.get("pins"), list) and data["pins"], "Choose saved excerpts.")
        return library.excerpts(db, data["pins"])


def prepare_request(data, doc, parent=None, sources=None, db=None, root=None):
    mode, target = data["mode"], data.get("target")
    require(mode in ("discuss", "revise", "command", "document"), "Unknown mode.")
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
            run["context"]["request"] = "Propose changes based on this editorial note for manual review."
        else:
            match = re.fullmatch(r"@(now|todo|tdodo)\s+(.+)", command["text"].rstrip(), re.I)
            require(match and match[1].lower().replace("tdodo", "todo") == data["shortcut"]
                    and (match[2].strip() == prompt or
                         match[2].strip() == re.sub(r"([\\*~`\[\]])", r"\\\1", prompt)),
                    "The command line changed.")
    else:
        if target is not None or mode == "revise":
            require(base and base["kind"] != "note", "Choose a manuscript block.")
        run["context"] = {"paragraph": base["text"]} if base else {}
        if data.get("document") is True or mode == "document":
            run["document"] = True
            blocks = manuscript(doc)
            scope = run["context"]
            scope["totalBlocks"] = len(blocks)
            scope["outline"] = find_blocks(blocks, 1)["results"]
            if base:
                scope["focusedBlock"] = next((b["number"] for b in blocks if b["id"] == target), None)
            if mode == "document":
                marker = dict(id=uid(), kind="note", text="")
                at = doc.index(base) + 1 if base else len(doc)
                scope = run["context"] = command_context([*doc[:at], marker, *doc[at:]], marker, prompt)
                scope.pop("here")
                if base:
                    scope["focusedBlock"] = next((b["number"] for b in blocks if b["id"] == target), None)
            if db is not None:
                saved = runs(db)
                if mode == "document":
                    numbers = {b["id"]: b["number"] for b in blocks}
                    pending = [pending_summary(r, numbers) for r in saved
                               if r["status"] in ("ready", "conflict")]
                    if pending:
                        scope["pendingProposals"] = pending
                if data.get("notes") is True:
                    run["notes"] = True
                    tasks = {r["commandId"]: r for r in saved if r.get("commandId")}
                    scope["editorialNotes"] = []
                    n = 0
                    for b in doc:
                        if b["kind"] == "note" and b["text"].strip():
                            task = tasks.get(b["id"], {})
                            scope["editorialNotes"].append(dict(afterBlock=n, text=b["text"],
                                status="undone" if task.get("undone") else task.get("status", "note"),
                                todo=task.get("deferred", {}).get("text")))
                        elif b["kind"] != "note" and b["text"].strip():
                            n += 1
                for field in ("editorialNotes", "pendingProposals"):
                    entries = scope.get(field, [])
                    if entries and len(dump(entries)) > 4000:
                        run.setdefault("editorial", {})[field] = entries
                        scope[field] = []
                        scope[field + "Count"] = len(entries)
                pairs = [dict(instruction=r["prompt"][:1000], answer=r["answer"][:3000])
                         for r in saved if r.get("document") and r["status"] == "answered"
                         and (not r.get("notes") or run.get("notes"))
                         and r["mode"] in ("discuss", "document") and not r.get("commandId")]
                if pairs:
                    scope["exchange"] = pairs[-3:]
        selection = data.get("selection")
        if selection is not None:
            require(isinstance(selection, str) and len(selection) <= 12000 and "\x00" not in selection,
                    "Invalid selection.")
            if selection.strip():
                run["context"]["selection"] = selection
    if data.get("projectAccess") is True:
        run["projectAccess"] = True
    if mode == "command" or run.get("projectAccess") or run.get("document") or re.search(r"\w\.\w", prompt):
        run["fileAccess"] = True
        if root:
            hint = project.path_hint(root, prompt, project.database_name(db))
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
    if db is not None and mode in ("command", "document"):
        describe_locks(run, doc, live_runs(db))
    run["modelContext"] = model_context(run)
    return run


def preview(data, db=None, root=None, render=None):
    # Use the same draft and history as submission, without persisting an unsent request.
    require(data["mode"] in ("discuss", "revise", "document"), "Unknown mode.")
    doc = data["doc"] if data.get("document") or data["mode"] == "document" else ([] if data["passage"] is None else [data["passage"]])
    if doc:
        validate(doc)
    run = prepare_request(data, doc, db=db, root=root)
    return render(run) if render else run["modelContext"]


def event(run, status):
    run["status"] = status
    if status not in ("working", "queued"):
        run.pop("approval", None)
    run["events"].append({"status": status, "at": time.time()})


def sync_changes(run, doc, *, transition=True):
    """Derive review state from item decisions and the current manuscript."""
    if not run.get("changes"):
        return False
    states = edits.change_states(run)
    flags = edits.undone_flags(run, states)
    conflicts = edits.change_conflicts(doc, run, states)
    selected = [i for i, state in enumerate(states) if state == "accepted"]
    pending = "pending" in states
    fields = dict(itemStates=states, itemUndone=flags, itemConflicts=conflicts, overlap=any(conflicts),
                  undone=not pending and bool(selected) and all(flags[i] for i in selected))
    if selected or "selected" in run:
        fields["selected"] = selected
    changed = any(run.get(k) != v for k, v in fields.items())
    run.update(fields)
    if transition and run["status"] in ("ready", "conflict"):
        if pending:
            status = "conflict" if any(conflicts) else "ready"
        else:
            status = ("accepted" if len(selected) == len(states) else
                      "adjusted" if selected else "rejected")
        if status != run["status"]:
            event(run, status)
            changed = True
    return changed


def init_changes(run, changes, doc):
    run["changes"] = changes
    run["itemStates"] = ["pending"] * len(changes)
    run["itemUndone"] = [False] * len(changes)
    run.pop("selected", None)
    sync_changes(run, doc, transition=False)
    return run.get("itemConflicts", [])


def decide_changes(db, run, data, doc, rev):
    """Commit a card or a batch, and keep the evidence for each decision."""
    states = edits.change_states(run)
    pending = [i for i, state in enumerate(states) if state == "pending"]
    single = "index" in data
    if single:
        index = data["index"]
        require(type(index) is int and index in pending, "Choose a pending change.")
        pending = [index]
    require(pending, "No pending changes.")
    selected = []
    committed = []
    if data["op"] == "accept":
        require(not data.get("automatic"), "Automatic acceptance is disabled. Review the edit manually.")
        selected = pending if single else data.get("selected")
        require(isinstance(selected, list) and selected and
                all(type(i) is int and i in pending for i in selected) and len(set(selected)) == len(selected),
                "Choose pending changes.")
        selected = sorted(selected)
        require(not any(run["itemConflicts"][i] for i in selected),
                "The target changed. Reject this change or review the current draft.")
        try:
            doc, committed = edits.apply_changes(doc, run, selected)
        except ValueError:
            raise Invalid("Choose edits that leave a document.") from None
        validate(doc)
        rev = revision(db, doc, run["adapter"], "Applied document changes", run["id"])
        run["revision"] = rev

    skipped = [i for i in pending if i not in selected]
    reasons = data.get("itemReasons", {})
    require(isinstance(reasons, dict) and reasons.keys() <= {str(i) for i in pending}
            and all(isinstance(v, str) and len(v) <= 2000 for v in reasons.values()),
            "Invalid decision note.")
    for action, indices in (("Accepted", selected), ("Rejected", skipped)):
        if not indices:
            continue
        record = dict(action=action, indices=indices, at=time.time(), revision=rev)
        if data.get("reason"):
            record["reason"] = data["reason"]
        notes = {str(i): reasons[str(i)] for i in indices if str(i) in reasons}
        if notes:
            record["itemReasons"] = notes
        run.setdefault("decisions", []).append(record)
        for i in indices:
            states[i] = action.lower()
    run["itemStates"] = states
    sync_changes(run, doc)
    put(db, run)
    return doc, dict(rev=rev, run=run, applied=selected, committed=committed)


def get_run(db, key):
    row = db.execute("SELECT data FROM runs WHERE id=?", (key,)).fetchone()
    require(row, "Unknown request.")
    return unpack(row[0])


def index_run(db, run):
    db.execute("""INSERT INTO run_index(id,status,command,undone,has_sources) VALUES (?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET status=excluded.status, undone=excluded.undone""",
               (run["id"], run["status"], run.get("commandId"), bool(run.get("undone")), bool(run.get("sources"))))


def put(db, run):
    db.execute("INSERT INTO runs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
               (run["id"], pack(run)))
    index_run(db, run)


def runs(db):
    return [unpack(row[0]) for row in db.execute("SELECT data FROM runs ORDER BY rowid")]


def live_runs(db):
    return [get_run(db, key) for key, in db.execute(
        "SELECT id FROM run_index WHERE status IN ('working','ready','conflict') ORDER BY rowid")]


def annotation_tasks(db):
    # Older standalone annotations carry their excerpts only in the run.
    for key, cmd, status, undone, legacy in db.execute("""
            SELECT id, command, status, undone, has_sources AND block IS NULL
            FROM run_index LEFT JOIN source_notes ON command=block
            WHERE command IS NOT NULL ORDER BY run_index.rowid"""):
        yield get_run(db, key) if legacy else dict(commandId=cmd, status=status, undone=undone)


def decision_page(db, start):
    keys = db.execute("""SELECT id FROM run_index WHERE status IN ('accepted','adjusted','rejected')
                       ORDER BY rowid DESC LIMIT 6 OFFSET ?""", (start,)).fetchall()
    items = []
    for key, in keys[:5]:
        r = get_run(db, key)
        item = dict(revision=r["baseRev"], request=r["prompt"][:240],
                    outcome="undone" if r.get("undone") else r["status"])
        if r.get("changes"):
            statuses = edits.item_statuses(r)
            if "undone" in statuses and "accepted" in statuses:
                item["outcome"] = "partially undone"
            item.update(changeCount=len(statuses), appliedCount=statuses.count("accepted"),
                        undoneCount=statuses.count("undone"), rejectedCount=statuses.count("rejected"))
        else:
            item.update(proposal=r.get("proposal", "")[:320], final=r.get("final", "")[:320])
        items.append(item)
    return dict(results=items, **({"next": start + 5} if len(keys) > 5 else {}))


def pack(value):
    return zlib.compress(dump(value).encode(), 3)


def unpack(data):
    # Existing text snapshots stay readable. New snapshots can use SQLite BLOB storage.
    return json.loads(zlib.decompress(data) if isinstance(data, bytes) else data)


def head(db):
    rev, data = db.execute("SELECT id,doc FROM revisions ORDER BY id DESC LIMIT 1").fetchone()
    return rev, unpack(data)


def original(db, run):
    return unpack(db.execute("SELECT doc FROM revisions WHERE id=?", (run["baseRev"],)).fetchone()[0])


def preceding(doc, anchor):
    previous = None
    for b in doc:
        if b["id"] == anchor:
            return previous
        if b["kind"] != "note" and b["text"].strip():
            previous = b


def describe_locks(run, snapshot, requests):
    """Translate current locks into this request's own frozen numbering."""
    scope = run["context"]
    locked = other_locks(requests, snapshot, exclude=run.get("id"))
    scope.pop("lockedBlocks", None)
    if locked:
        numbers = [b["number"] for b in manuscript(snapshot) if b["id"] in locked]
        if "__start__" in locked and run["mode"] == "document":
            numbers.insert(0, 0)
        if numbers:
            scope["lockedBlocks"] = numbers


def pending_summary(run, numbers):
    changes = run.get("changes") or [dict(operation=run.get("operation", "replace"),
                                            base=run["base"], after=dict(text=run["proposal"]))]
    states = (edits.item_statuses(run) if run.get("changes") else
              ["conflict" if run["status"] == "conflict" else "pending"])
    return dict(request=run["prompt"], status=run["status"],
                changes=[dict(operation=c["operation"],
                              target=numbers.get(c["base"]["id"], "command" if c["base"]["kind"] == "note"
                                                 else "removed") if c["base"] else 0,
                              proposed=c["after"]["text"] if c["after"] else "",
                              status=states[i] if i < len(states) else "pending")
                         for i, c in enumerate(changes)])


def run_locks(doc, run):
    if run.get("changes"):
        if run["status"] not in ACTIVE:
            return set()
        states = edits.change_states(run)
        conflicts = edits.change_conflicts(doc, run, states)
        ids = set()
        if run["status"] == "working":
            ids.update(run.get("focus") or [])
        pending_ready = 0
        for i, change in enumerate(run["changes"]):
            if states[i] == "pending" and not conflicts[i]:
                pending_ready += 1
                ids.add(change["base"]["id"] if change["base"] else "__start__")
        if run.get("commandId") and (run["status"] == "working" or pending_ready):
            ids.add(run["commandId"])
        return ids
    if run["status"] not in ("working", "ready"):
        return set()
    ids = set(run.get("focus") or []) if run["status"] == "working" else set()
    if run.get("mode") == "revise" and not run.get("changes"):
        ids.add(run["target"])
    if run.get("commandId"):
        ids.add(run["commandId"])
    return ids


def other_locks(previous_runs, doc, exclude=None):
    locked = set()
    for run in previous_runs:
        if run["id"] == exclude or run["status"] not in ACTIVE:
            continue
        locked |= run_locks(doc, run)
    return locked


def check_request_locks(previous_runs, doc, data, exclude=None):
    locked = other_locks(previous_runs, doc, exclude)
    # Assistant selections and discussion targets are reading context.
    candidate = {data["target"]} if data.get("mode") == "revise" else set()
    if data.get("commandId"):
        candidate.add(data["commandId"])
    require(not (candidate & locked), "That paragraph is locked by another pending request.")


def check_support(run, doc):
    if "support" not in run or run.get("manual"):
        return False
    previous = preceding(doc, run["commandId"])
    if ((previous and previous["id"]) != run["preceding"] or
            any(block(doc, b["id"]) != b for b in run["support"])):
        run.update(manual=True, staleEvidence=True)
        return True
    return False


def finish_feedback(r, result=None, error=None):
    exchange = r["discussion"][-1]
    if error:
        exchange["error"] = error
    elif r.get("changes"):
        require(isinstance(result, dict) and set(result) == {"answer", "revisions"} and
                isinstance(result["answer"], str) and result["answer"].strip() and
                isinstance(result["revisions"], list), "Invalid discussion reply.")
        states = edits.change_states(r)
        focus = exchange.get("index")
        seen = set()
        for item in result["revisions"]:
            require(isinstance(item, dict) and set(item) == {"index", "text"}
                    and type(item["index"]) is int and 1 <= item["index"] <= len(r["changes"])
                    and item["index"] not in seen and line(item["text"]) and item["text"].strip(),
                    "Invalid change revision.")
            seen.add(item["index"])
            index = item["index"] - 1
            require(states[index] == "pending", "Only pending changes can be revised.")
            require(not r["itemConflicts"][index], "The target changed during discussion.")
            require(focus is None or index == focus, "Revise the discussed change only.")
            change = r["changes"][index]
            require(change["after"], "A deletion has no wording to revise.")
            after = dict(change["after"], text=item["text"])
            require(after != change["base"], "No change proposed.")
            change["after"] = after
        exchange.update(result)
    else:
        require(isinstance(result, dict) and set(result) == {"answer", "proposal"} and
                isinstance(result["answer"], str) and result["answer"].strip() and
                line(result["proposal"]), "Invalid discussion reply.")
        if result["proposal"].strip():
            require(r.get("insertId") or result["proposal"] != r["base"]["text"], "No change proposed.")
            r["proposal"] = result["proposal"]
        exchange.update(result)
    r.pop("reviewing")
    if r.get("changes"):
        event(r, "conflict" if any(r.get("itemConflicts") or []) else "ready")
    else:
        event(r, "conflict" if r.get("overlap") else "ready")


def revision(db, doc, actor, action, run=None):
    row = db.execute("SELECT max(id) FROM revisions").fetchone()
    return db.execute("INSERT INTO revisions(parent,at,actor,action,run,doc) VALUES (?,?,?,?,?,?)",
                      (row[0], time.time(), actor, action, run, pack(doc))).lastrowid


def timeline(db, requests):
    """Fold consecutive typing saves for display. Keep the revision log lossless."""
    boundaries = {r["baseRev"] for r in requests}
    linked = {o["revision"] for r in requests for o in r.get("outcomes", [])}
    commands = {r["commandId"] for r in requests if r.get("commandId")}
    groups = []
    for key, at, action, run in db.execute("SELECT id,at,action,run FROM revisions ORDER BY id"):
        if (groups and action == groups[-1]["action"] == "Edited" and
                groups[-1]["id"] not in boundaries and at - groups[-1]["at"] <= 300):
            groups[-1].update(id=key, at=at)
        else:
            groups.append(dict(id=key, at=at, action=action, run=run))
    previous = {}
    items = []
    for g in groups:
        doc = original(db, {"baseRev": g["id"]})
        now = {b["id"]: b for b in doc}
        if not g["run"] and g["id"] not in linked:
            changes = [dict(id=k, before=previous.get(k), after=now.get(k))
                       for k in dict.fromkeys([*now, *previous]) if previous.get(k) != now.get(k)]
            if g["action"] == "Edited" and any(c["id"] in commands and not c["before"] for c in changes):
                # The command already has its own history item. Ignore its new trailing blank too.
                changes = [c for c in changes if c["before"] or
                           (c["id"] not in commands and c["after"]["text"])]
            if changes or g["action"] != "Edited":
                if g["action"] == "Edited":
                    first = changes[0]["after"] or changes[0]["before"]
                    g["action"] = ("Edited " if changes[0]["after"] else "Removed ") + (
                        first["text"][:48] or first["kind"])
                    if len(changes) > 1:
                        g["action"] += f" (+{len(changes)-1})"
                items.append(dict(g, delta=changes))
        previous = now
    return items[::-1]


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
            # Rebuildable projection. Autosave needs active requests, not every
            # compressed historical prompt, exchange and tool result.
            db.execute("""CREATE TABLE IF NOT EXISTS run_index(
                       id TEXT PRIMARY KEY, status TEXT, command TEXT, undone INTEGER, has_sources INTEGER)""")
            for data, in db.execute("SELECT data FROM runs WHERE id NOT IN (SELECT id FROM run_index) ORDER BY rowid"):
                index_run(db, unpack(data))
            if not db.execute("SELECT 1 FROM revisions").fetchone():
                fixture = Path(__file__).resolve().parents[1] / "fixtures/ferry.json"
                doc = json.loads(fixture.read_text()) if demo else [{"kind": "p", "text": ""}]
                revision(db, [dict(b, id=uid()) for b in doc], "Folio", "Created")
            current = head(db)[1]
            for r in live_runs(db):
                interrupted = r["status"] == "working"
                if interrupted:
                    if r.get("reviewing"):
                        finish_feedback(r, error="Discussion interrupted.")
                    else:
                        event(r, "interrupted")
                # Older databases have no per-card flags. Resolve them before
                # the browser creates its first editor decorations.
                if sync_changes(r, current) or interrupted:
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
                        tasks = annotation_tasks(db)
                        self.annotation_warnings = annotations.sync(db, self.root, head(db)[1],
                                                                    tasks, library.excerpts(db))
        finally:
            db.close()

    def artefacts(self, data, render=None):
        if data["op"] == "tree":
            return {"items": project.scan(self.root, self.path.name), "warnings": self.annotation_warnings}
        if data["op"] in ("open_external", "show_folder"):
            return project.desktop(self.root, data["path"], data.get("version"),
                                   data["op"] == "show_folder", self.path.name)
        with self.transaction() as db:
            if data["op"] == "preview":
                validate(data["doc"])
                data = dict(data, mode="command", shortcut=data.get("shortcut", "source"))
                run = prepare_request(data, data["doc"], sources=command_sources(db, data), db=db, root=self.root)
                return render(run) if render else run["modelContext"]
            return library.library(db, self.root, data)

    def state(self, history=False):
        with self.transaction() as db:
            rev, doc = head(db)
            links = {b["id"]: refs for b in doc if b["kind"] == "note"
                     and (refs := library.note_sources(db, b["id"]))}
            result = dict(rev=rev, doc=doc, runs=runs(db), sourceNotes=links)
            if history == "timeline":
                result["history"] = timeline(db, result["runs"])
            elif history:
                db.row_factory = sqlite3.Row
                result["history"] = [dict(row, doc=unpack(row["doc"]))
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
            head_doc = doc
            incoming = data["doc"]
            validate(incoming)
            if op == "attach":
                key = data["commandId"]
                note = block(incoming, key)
                require(note and note["kind"] == "note" and not block(doc, key), "Choose a new note.")
                refs = library.attach(db, self.root, key, data)
            previous_runs = live_runs(db)
            working_run = next((r for r in reversed(previous_runs) if r["status"] == "working"), None)
            outcomes = []
            if doc != incoming:
                action = data.get("action", "Edited")
                require(action in ("Edited", "Undo", "Redo"), "Invalid action.")
                rev = revision(db, incoming, "You", action)
                incoming_blocks = {b["id"]: b for b in incoming}
                reversal = None
                if action in ("Undo", "Redo") and data.get("decisionId"):
                    past = get_run(db, data["decisionId"])
                    if edits.track_decision(past, {b["id"]: b for b in doc}, incoming_blocks,
                                            action, rev, data.get("decisionRevision")):
                        reversal = past["id"]
                        past["outcomes"][-1]["at"] = time.time()
                        put(db, past)
                        outcomes.append(past)
                        for index, item in enumerate(previous_runs):
                            if item["id"] == reversal:
                                previous_runs[index] = past

                # Only a verified history step may pass its own sibling locks.
                # Other requests still protect their targets. A failed check
                # rolls back the revision and the outcome together.
                locked = other_locks(previous_runs, doc, exclude=reversal)
                observed = data.get("observedLocks")
                for b in doc:
                    if b["id"] in locked and incoming_blocks.get(b["id"]) != b:
                        # Preserve typing that preceded a newly arriving claim.
                        require(isinstance(observed, list) and b["id"] not in observed,
                                "This paragraph is locked until its proposal is accepted or rejected.")
                doc = incoming
            active_runs = [r for r in previous_runs if r["status"] in ACTIVE]
            touched_raw = data.get("touched")
            touched = {touched_raw} if isinstance(touched_raw, str) else set(touched_raw or [])
            for active in active_runs:
                changed_run = False
                if check_support(active, doc):
                    changed_run = True
                if active.get("focus") and doc is not head_doc:
                    remaining = [key for key in active["focus"] if block(doc, key) == block(head_doc, key)]
                    if remaining != active["focus"]:
                        active["focus"] = remaining
                        changed_run = True
                if active["mode"] == "revise" and not active.get("changes") and (
                    block(doc, active["target"]) != active["base"]
                    or active["id"] in touched
                ):
                    active["overlap"] = True
                    if active["status"] == "ready":
                        event(active, "conflict")
                    changed_run = True
                if active.get("changes"):
                    if sync_changes(active, doc):
                        changed_run = True
                if changed_run:
                    put(db, active)
            if op == "feedback":
                require(not working_run, "Wait for the active turn to finish.")
                r = next((item for item in previous_runs if item["id"] == data["id"]), None)
                require(r and (r.get("proposal") or r.get("changes")),
                        "The proposal changed. Check its current text.")
                prompt = data["prompt"].strip()
                require(0 < len(prompt) <= 12000, "Write a follow-up question or instruction.")
                item_index = data.get("index")
                if r.get("changes"):
                    require(r["status"] in ("ready", "conflict"),
                            "The proposal changed. Check its current text.")
                    states = edits.change_states(r)
                    conflicts = edits.change_conflicts(doc, r, states)
                    if item_index is not None:
                        require(type(item_index) is int and 0 <= item_index < len(states)
                                and states[item_index] == "pending" and not conflicts[item_index],
                                "That change cannot be discussed.")
                    else:
                        require(any(states[i] == "pending" and not conflicts[i]
                                    for i in range(len(states))),
                                "No pending change to discuss.")
                else:
                    require(r["status"] == "ready", "The proposal changed. Check its current text.")
                    item_index = None
                ctx = edits.feedback_context(r, prompt, item_index)
                if r.get("proposal"):
                    r.setdefault("originalProposal", r["proposal"])
                else:
                    r.setdefault("originalChanges", r["changes"])
                    # Replacing a wording must not mutate the preserved original.
                    r["changes"] = [dict(c) for c in r["changes"]]
                exchange = dict(instruction=prompt, before=r.get("proposal"),
                                modelContext=ctx, at=time.time())
                if item_index is not None:
                    exchange["index"] = item_index
                r.setdefault("discussion", []).append(exchange)
                r.update(reviewing=uid(), manual=True)
                event(r, "working")
                put(db, r)
                return dict(rev=rev, run=r)
            if op == "attach":
                return dict(rev=rev, run=active_runs[-1] if active_runs else None,
                            runs=[r for r in previous_runs if r["status"] in ACTIVE], sources=refs)
            if op == "save":
                return dict(rev=rev, run=active_runs[-1] if active_runs else None,
                            runs=[r for r in previous_runs if r["status"] in ACTIVE],
                            outcomes=outcomes)
            if op in ("start", "queue"):
                require(op == "queue" or not working_run, "Wait for the active turn to finish.")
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
                check_request_locks(previous_runs, doc, r)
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
                    require(not working_run, "Wait for the active turn to finish.")
                    check_request_locks(previous_runs, doc, r)
                    # Preserve the exact excerpt and request prepared when the task was written.
                    r.setdefault("requestMode", r["mode"])
                    r.update(adapter=adapter, dispatchRev=rev, manual=True)
                    for field in ("activity", "focus", "commentary", "webSearches", "toolFailures"):
                        r.pop(field, None)
                    if r.get("deferred"):
                        r["context"]["todo"] = r["deferred"]["text"]
                    if r["mode"] == "command":
                        scope = r["context"]
                        describe_locks(r, original(db, r), previous_runs)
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
            r = next((item for item in previous_runs if item["id"] == data["id"]), None)
            require(r and r["status"] in ACTIVE, "Request is closed.")
            if r.get("reviewing"):
                require(op == "cancel", "Wait for the discussion to finish.")
                token = r["reviewing"]
                finish_feedback(r, error="Discussion stopped.")
                put(db, r)
                return dict(rev=rev, run=r, stopKey=token)
            if op in ("accept", "reject") and data.get("reason"):
                require(isinstance(data["reason"], str) and len(data["reason"]) <= 2000, "Shorten the reason.")
                if not r.get("changes") or ("index" not in data and not r.get("decisions")):
                    r["reason"] = data["reason"]
            if r.get("changes") and op in ("accept", "reject"):
                updated, result = decide_changes(db, r, data, doc, rev)
                if result["applied"]:
                    for other in previous_runs:
                        if other is not r and sync_changes(other, updated):
                            put(db, other)
                result["runs"] = [x for x in previous_runs if x["status"] in ACTIVE]
                return result
            if op == "accept":
                if r["status"] == "conflict":
                    return dict(rev=rev, run=r,
                                runs=[x for x in previous_runs if x["status"] in ACTIVE])
                require(not data.get("automatic"), "Automatic acceptance is disabled. Review the edit manually.")
                require(r["status"] == "ready" and block(doc, r["target"]) == r["base"],
                        "No matching proposal.")
                text = data["text"]
                require(line(text) and text.strip(), "Enter one nonempty paragraph.")
                b = block(doc, r["target"])
                adjusted = text != r["proposal"]
                if r.get("insertId"):
                    require(not block(doc, r["insertId"]), "Insertion already exists.")
                    doc.insert(doc.index(b)+1, dict(id=r["insertId"], kind="p", text=text))
                else:
                    require(text != b["text"], "The wording is unchanged.")
                    b["text"] = text
                event(r, "adjusted" if adjusted else "accepted")
                r["final"] = text
                decision = "Edited and accepted" if adjusted else "Accepted"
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
            return dict(rev=rev, run=r,
                        runs=[x for x in previous_runs if x["status"] in ACTIVE])

    def request_approval(self, key, method, title, detail, params):
        with self.transaction() as db:
            run = get_run(db, key)
            require(run["status"] == "working" and not run.get("approval"), "Approval is unavailable.")
            approval = dict(id=uid(), method=method, title=title, detail=detail, params=params,
                            at=time.time())
            run["approval"] = approval
            run["activity"] = "approval"
            put(db, run)
            return approval["id"]

    def approval_state(self, key, approval_id):
        db = sqlite3.connect(self.path, timeout=8)
        try:
            row = db.execute("SELECT data FROM runs WHERE id=?", (key,)).fetchone()
            if not row:
                return {"closed": True}
            run = unpack(row[0])
            if run["status"] != "working":
                return {"closed": True}
            approval = run.get("approval") or {}
            if approval.get("id") != approval_id:
                return {"closed": True}
            return {"decision": approval.get("decision")}
        finally:
            db.close()

    def decide_approval(self, data):
        run_id, approval_id, decision = data["runId"], data["approvalId"], data["decision"]
        require(isinstance(run_id, str) and isinstance(approval_id, str)
                and decision in ("approve", "deny"), "Invalid approval decision.")
        with self.transaction() as db:
            run = get_run(db, run_id)
            require(run["status"] == "working", "Request is closed.")
            approval = run.get("approval")
            require(approval and approval.get("id") == approval_id and not approval.get("decision"),
                    "Approval request changed.")
            approval["decision"] = decision
            approval["decidedAt"] = time.time()
            put(db, run)
            return dict(run=run)

    def clear_approval(self, key, approval_id):
        with self.transaction() as db:
            run = get_run(db, key)
            approval = run.get("approval")
            if run["status"] == "working" and approval and approval.get("id") == approval_id:
                run.setdefault("approvals", []).append(approval)
                run.pop("approval", None)
                run.pop("activity", None)
                put(db, run)

    def record_read(self, key, name, args, result, web=None):
        with self.transaction() as db:
            run = get_run(db, key)
            require(run["status"] == "working", "Request is closed.")
            turn = run["discussion"][-1] if run.get("reviewing") else run
            turn.setdefault("reads", []).append(dict(tool=name, arguments=args, result=result))
            run["activity"] = "web" if web is not None else "read"
            if web is not None:
                turn.setdefault("webSearches", []).append(web)
            run["manual"] = True
            put(db, run)

    def read_tool(self, key, name, args):
        """Keep the original input immutable. Record what each in-turn tool actually returned."""
        with self.transaction() as db:
            run = get_run(db, key)
            require(run["status"] == "working", "Request is closed.")
            if name == "mark_edit_scope":
                require(not run.get("reviewing") and run["mode"] in ("command", "document") and isinstance(args, dict)
                        and set(args) == {"blocks"} and isinstance(args["blocks"], list), "Invalid editing scope.")
                seen = edits.supplied(run, original(db, run))
                require(all(type(n) is int and n in seen for n in args["blocks"]), "Read complete blocks first.")
                focus = [seen[n]["id"] for n in args["blocks"]]
                require(not (set(focus) & other_locks(live_runs(db), head(db)[1], exclude=run["id"])),
                        "That paragraph is locked by another pending request.")
                current = {b["id"]: b for b in head(db)[1]}
                require(all(current.get(seen[n]["id"]) == {k: seen[n][k] for k in ("id", "kind", "text")}
                            for n in args["blocks"]), "That paragraph changed since the request started.")
                run["focus"] = list(dict.fromkeys(focus))
                put(db, run)
                return {"marked": args["blocks"]}
            reads = run.setdefault("reads", [])
            try:
                result = tools.read(run, name, args, original(db, run), db, self.root)
            except ValueError:
                raise Invalid("Invalid read request. Check the tool parameters and available scope.") from None
            # Keep raw payloads out of SQLite and the browser's context inspector.
            recorded = {k: v for k, v in result.items() if k not in ("_image", "base64")}
            reads.append(dict(tool=name, arguments=args, result=recorded))
            run["activity"] = "read"
            if name in ("search_project", "read_artefact", "search_artefact", "read_source", "read_image"):
                run["manual"] = True
            put(db, run)
            return result

    def _resolve_command(self, db, run, result):
        require(isinstance(result, dict), "Invalid command reply.")
        legacy = set(result).difference({"evidence"}) == {"operation", "target", "text"}
        modern = set(result).difference({"evidence"}) == {"operation", "text", "changes"}
        require(legacy or modern, "Invalid command reply.")
        if modern:
            op, text, items = result["operation"], result["text"], result["changes"]
            require(isinstance(op, str) and isinstance(text, str) and isinstance(items, list),
                    "Invalid command reply.")
            if op == "todo":
                require(run.get("shortcut") == "source" and not run.get("deferred") and not items
                        and line(text) and 0 < len(text.strip()) <= 1000, "Invalid deferred task.")
                run["operation"] = "todo"
                deferred = dict(text=text, modelContext=run["modelContext"],
                                reads=run.pop("reads", []))
                for field in ("thread", "turn", "model", "webSearches", "toolFailures",
                              "commentary", "focus"):
                    if field in run:
                        deferred[field] = run.pop(field)
                run["deferred"] = deferred
                event(run, "queued")
                return None
            if op == "answer":
                require(not items and text.strip(), "Invalid discussion reply.")
                run["operation"] = "answer"
                run["mode"] = "discuss"
                return {"answer": text}
            require(op == "changes" and items, "Invalid command reply.")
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
            try:
                changes = edits.command_changes(run, snapshot, items)
            except ValueError:
                raise Invalid("Invalid or out-of-scope change.") from None
            current_doc = head(db)[1]
            candidate = {c["base"]["id"] for c in changes if c["base"]}
            require(not (candidate & other_locks(live_runs(db), current_doc, exclude=run["id"])),
                    "That paragraph is locked by another pending request.")
            run["operation"] = "changes"
            if text.strip():
                run["answer"] = text
            if len(changes) == 1:
                change = changes[0]
                if change["operation"] == "insert" and change["after"]["kind"] == "p":
                    target = change["base"]["id"]
                    run.update(mode="revise", target=target, base=change["base"],
                               insertId=change["after"]["id"])
                    if target == run.get("commandId") and not run.get("manual"):
                        previous = preceding(snapshot, target)
                        run["preceding"] = previous["id"] if previous else None
                        supporting = set(evidence)
                        supporting.update(step["arguments"]["number"] for step in run.get("reads", [])
                                          if step["tool"] == "read_passage")
                        run["support"] = [block(snapshot, by_number[n]["id"]) for n in sorted(supporting)]
                        if previous and previous not in run["support"]:
                            run["support"].append(previous)
                        check_support(run, current_doc)
                    if block(current_doc, target) != change["base"]:
                        run["overlap"] = True
                    return dict(operation="insert", target=target, text=change["after"]["text"])
                if (change["operation"] == "replace"
                        and change["after"]["kind"] == change["base"]["kind"]):
                    target = change["base"]["id"]
                    run.update(mode="revise", target=target, base=change["base"])
                    if block(current_doc, target) != change["base"]:
                        run["overlap"] = True
                    return dict(operation="replace", target=target, text=change["after"]["text"])
            run.update(mode="revise")
            conflicts = init_changes(run, changes, current_doc)
            event(run, "conflict" if any(conflicts) else "ready")
            return None
        op, target = result["operation"], result["target"]
        run["operation"] = op
        if op == "todo":
            require(run.get("shortcut") == "source" and not run.get("deferred")
                    and target == "" and line(result["text"]) and 0 < len(result["text"].strip()) <= 1000,
                    "Invalid deferred task.")
            deferred = dict(text=result["text"], modelContext=run["modelContext"],
                            reads=run.pop("reads", []))
            for field in ("thread", "turn", "model", "webSearches", "toolFailures",
                          "commentary", "focus"):
                if field in run:
                    deferred[field] = run.pop(field)
            run["deferred"] = deferred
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
        candidate = {target}
        require(not (candidate & other_locks(live_runs(db), head(db)[1], exclude=run["id"])),
                "That paragraph is locked by another pending request.")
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
            require(run["status"] == "working" and not run.get("reviewing") and run["mode"] != "revise", "No active file request.")
            require(isinstance(path, str) and len(path) <= 500 and
                    Path(path).suffix.lower() in (".md", ".markdown", ".txt", ".csv", ".tsv", ".svg") and
                    Path(path).name.casefold() not in ("agents.md", "agents.override.md", "skill.md"),
                    "Choose a project-relative Markdown, text, CSV, TSV or SVG filename.")
            require(len(run.get("files", [])) < 20, "File limit reached for this turn.")
            if path.lower().endswith(".svg"):
                require(isinstance(text, str) and len(text) <= 500000, "Use a smaller SVG.")
                actual = media.save(self.root, path, text.encode())
                file = dict(path=actual, title=Path(actual).name, kind="svg")
            else:
                source = library.save_file(db, self.root, Path(path).name, project.kind(path), text,
                                           run=run["id"], path=path)
                file = dict(path=source["path"], title=Path(source["path"]).name, kind=source["kind"],
                            source=source["id"])
            run.setdefault("files", []).append(file)
            run["activity"] = "file"
            put(db, run)
            return file["path"]

    def update(self, key, *, result=None, error=None, metadata=None, feedback=None):
        with self.transaction() as db:
            r = get_run(db, key)
            if r["status"] != "working" or feedback != r.get("reviewing"):
                return
            if feedback and not metadata:
                finish_feedback(r, result, error)
                put(db, r)
                return
            if metadata:
                turn = r["discussion"][-1] if feedback else r
                turn.update({k: v for k, v in metadata.items()
                             if k in ("thread", "turn", "model", "activity", "commentary", "modelContext")})
                if "webSearch" in metadata:
                    turn.setdefault("webSearches", []).append(metadata["webSearch"])
                    r["activity"] = "web"
                    r["manual"] = True
                if "toolFailure" in metadata:
                    turn.setdefault("toolFailures", []).append(metadata["toolFailure"])
                    r["activity"] = "blocked"
            if error:
                event(r, "failed")
                r["error"] = error
            elif result is not None:
                r.pop("focus", None)
                if r["mode"] == "document":
                    try:
                        changes = edits.proposal(r, original(db, r), result)
                    except ValueError:
                        raise Invalid("Invalid document edits or an unread target.") from None
                    candidate = set()
                    for change in changes:
                        anchor = (change.get("base") or {}).get("id")
                        if anchor:
                            candidate.add(anchor)
                        elif change["operation"] == "insert":
                            candidate.add("__start__")
                    require(not (candidate & other_locks(live_runs(db), head(db)[1], exclude=r["id"])),
                            "The proposed edit overlaps a locked paragraph.")
                    r.update(answer=result["answer"], manual=True)
                    conflicts = init_changes(r, changes, head(db)[1])
                    event(r, "answered" if not changes else "conflict" if any(conflicts) else "ready")
                    put(db, r)
                    return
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
                            and (r.get("insertId") or result["text"] != r["base"]["text"]),
                            "Invalid or unchanged proposal.")
                    r["proposal"] = result["text"]
                    r["operation"] = result["operation"]
                    event(r, "conflict" if r.get("overlap") else "ready")
            put(db, r)

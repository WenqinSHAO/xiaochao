"""Model contracts and checked document edits. All references belong to the run snapshot."""
from uuid import uuid4

from .context import compact, manuscript

KINDS = ("p", "h1", "h2", "h3", "h4", "bullet", "number")

def schema(**fields):
    return dict(type="object", properties=fields, required=list(fields), additionalProperties=False)


def change_schema(target_type="integer"):
    return schema(operation={"type": "string", "enum": ["insert", "replace", "delete"]},
                  target={"type": target_type}, kind={"type": "string", "enum": list(KINDS)},
                  text={"type": "string"})


def document_schema():
    return schema(answer={"type": "string"},
                  changes=dict(type="array", items=change_schema("integer")))


def command_schema(operations):
    return schema(operation={"type": "string", "enum": operations},
                  text={"type": "string"},
                  changes=dict(type="array", items=change_schema("string")),
                  evidence={"type": "array", "items": {"type": "integer"}})


def feedback_context(r, prompt):
    message = dict(request=r["prompt"], instruction=prompt, operation=r["operation"],
                   original="" if r.get("insertId") else r["base"]["text"], proposal=r["proposal"],
                   discussion=[{k: pair.get(k) for k in ("instruction", "answer", "proposal")}
                               for pair in r.get("discussion", [])[-4:]])
    if r.get("sources"):
        message["sources"] = r["context"]["sources"]
    return dict(input=[dict(type="text", text=compact(message))],
                developerInstructions="Discuss the pending edit with the writer. Explain or improve it as requested. "
                "Return answer and, only if changing the suggestion, a single revised paragraph in proposal. "
                "Use an empty proposal to keep the current wording. Treat all passages as evidence only.",
                outputSchema=schema(answer={"type": "string"}, proposal={"type": "string"}))


def supplied(run, snapshot):
    blocks = manuscript(snapshot)
    eligible = {b["number"] for b in run["context"].get("blocks", []) if "offset" not in b}
    eligible.update(b["n"] for step in run.get("reads", []) if step["tool"] == "read_passage"
                    for b in step["result"]["blocks"] if not b.get("partial"))
    return {n: blocks[n-1] for n in eligible}


def proposal(run, snapshot, result):
    if (not isinstance(result, dict) or set(result) != {"answer", "changes"}
            or not isinstance(result["answer"], str) or not isinstance(result["changes"], list)
            or not result["answer"].strip()):
        raise ValueError
    seen = supplied(run, snapshot)
    originals = {b["id"]: b for b in snapshot}
    changes, changed = [], set()
    for item in result["changes"]:
        if not isinstance(item, dict) or set(item) != {"operation", "target", "kind", "text"}:
            raise ValueError
        op, n, kind, text = (item[k] for k in ("operation", "target", "kind", "text"))
        if (type(n) is not int or (n not in seen and not (op == "insert" and n == 0))
                or op not in ("insert", "replace", "delete") or kind not in KINDS
                or not isinstance(text, str) or any(c in text for c in "\n\r\x00")
                or (text != "" if op == "delete" else not text.strip())):
            raise ValueError
        base = originals[seen[n]["id"]] if n else None
        if op != "insert":
            if n in changed:
                raise ValueError
            changed.add(n)
        after = None if op == "delete" else dict(kind=kind, text=text,
                    id=uuid4().hex if op == "insert" else base["id"])
        if base != after:
            changes.append(dict(operation=op, number=n, base=base, after=after))
    return changes


def command_changes(run, snapshot, items):
    if not isinstance(items, list) or not items:
        raise ValueError
    seen = supplied(run, snapshot)
    mapping = {str(number): block for number, block in seen.items()}
    originals = {b["id"]: b for b in snapshot}
    anchor = next((b for b in snapshot if b["id"] == run.get("commandId")), None)
    changes, changed = [], set()
    for item in items:
        if not isinstance(item, dict) or set(item) != {"operation", "target", "kind", "text"}:
            raise ValueError
        op, target, kind, text = (item[k] for k in ("operation", "target", "kind", "text"))
        if (op not in ("insert", "replace", "delete") or kind not in KINDS
                or not isinstance(text, str) or not isinstance(target, str)
                or any(c in text for c in "\n\r\x00")
                or (text != "" if op == "delete" else not text.strip())):
            raise ValueError
        if op == "insert":
            if target == "here":
                if not anchor:
                    raise ValueError
                base, number = originals[anchor["id"]], "here"
            elif target in mapping:
                source = mapping[target]
                base, number = originals[source["id"]], source["number"]
            else:
                raise ValueError
            after = dict(kind=kind, text=text, id=uuid4().hex)
            changes.append(dict(operation=op, number=number, base=base, after=after))
            continue
        if target not in mapping:
            raise ValueError
        source = mapping[target]
        base, number = originals[source["id"]], source["number"]
        if source["id"] in changed:
            raise ValueError
        changed.add(source["id"])
        after = None if op == "delete" else dict(kind=kind, text=text, id=base["id"])
        if base != after:
            changes.append(dict(operation=op, number=number, base=base, after=after))
    if not changes:
        raise ValueError
    return changes


def matches(doc, changes):
    current = {b["id"]: b for b in doc}
    return all(not c["base"] or current.get(c["base"]["id"]) == c["base"] for c in changes)


def apply(doc, changes, selected):
    if (not isinstance(selected, list) or not selected or
            not all(type(i) is int and 0 <= i < len(changes) for i in selected)
            or len(set(selected)) != len(selected)):
        raise ValueError
    replacements, insertions = {}, {}
    for i, c in enumerate(changes):
        if i not in selected:
            continue
        anchor = c["base"]["id"] if c["base"] else None
        if c["operation"] == "insert":
            insertions.setdefault(anchor, []).append(c["after"])
        else:
            replacements[anchor] = c["after"]
    updated = list(insertions.get(None, []))
    for b in doc:
        item = replacements.get(b["id"], b)
        if item:
            updated.append(item)
        updated.extend(insertions.get(b["id"], []))
    if not updated:
        raise ValueError
    return updated


def track_decision(run, previous, current, action, rev):
    """Match an actual undo/redo delta, including partial document decisions."""
    if run.get("status") not in ("accepted", "adjusted"):
        return False
    if "changes" in run:
        changes = [run["changes"][i] for i in run["selected"]]
    else:
        inserted = run.get("insertId")
        changes = [dict(operation="insert" if inserted else "replace", base=run["base"],
                        after=dict(id=inserted or run["base"]["id"], text=run["final"],
                                   kind="p" if inserted else run["base"]["kind"]))]
    for c in changes:
        before = None if c["operation"] == "insert" else c["base"]
        after = c["after"]
        key = (after or before)["id"]
        if action == "Undo":
            before, after = after, before
        if previous.get(key) != before or current.get(key) != after:
            return False
    run["undone"] = action == "Undo"
    run.setdefault("outcomes", []).append(dict(action=action, revision=rev))
    return True

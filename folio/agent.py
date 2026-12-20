"""One ephemeral Codex turn per request, with scoped Folio tools."""
import json
import queue
import threading
import time

from .context import compact, model_input
from .tools import readers
from .library import LibraryError
from .rpc import CodexRPC, Problem
from .store import Invalid


def test_reply(run, store):
    # Exercise the same explicit write as a live tool call, separately from the reply.
    prompt = run["prompt"].casefold()
    if run.get("reviewing"):
        discussion = run["discussion"][-1]
        followup = discussion["instruction"]
        if run.get("changes"):
            focus = discussion.get("index")
            revisions = [] if followup.endswith("?") else [
                dict(index=i, text="Updated " + c["after"]["text"])
                for i, c in enumerate(run["changes"], 1)
                if c["after"] and (focus is None or i - 1 == focus)]
            return dict(answer="Test reply — I reviewed these changes.", revisions=revisions)
        return dict(answer="Test reply — I kept the original meaning.",
                    proposal="" if followup.endswith("?") else "By dawn the ferry had arrived.")
    if run["mode"] == "document":
        scope = run["context"]
        blocks = scope["blocks"]
        lower = prompt.lower().strip()
        if lower.endswith("?") or lower.startswith(
                ("what ", "which ", "how ", "why ", "who ", "where ", "when ", "does ",
                 "do ", "is ", "are ", "can ")):
            return dict(answer="Test reply — simulated discussion.", changes=[])
        if lower == "expand the opening" and len(blocks) >= 2:
            return dict(answer="Test proposal across two passages.", changes=[
                dict(operation="replace", target=blocks[0]["number"], kind="p", text="Dawn broke."),
                dict(operation="insert", target=blocks[0]["number"], kind="p", text="A bell rang."),
                dict(operation="replace", target=blocks[1]["number"], kind="p", text="We crossed."),
            ])
        if not blocks or "outline" in lower:
            changes = [dict(operation="insert", target=0, kind=kind, text=text) for kind, text in
                       [("h1", "The crossing"), ("h2", "Before dawn"), ("p", "A boat arrives.")]]
        else:
            focused = scope.get("focusedBlock")
            target = next((b for b in blocks if b["number"] == focused and "offset" not in b), None)
            if target:
                changes = [dict(operation="replace", target=target["number"], kind=target["kind"],
                                text="A revised crossing.")]
            else:
                changes = [dict(operation="replace", target=b["number"], kind=b["kind"],
                                text="Revised " + b["text"])
                           for b in blocks if "offset" not in b][:2]
        return dict(answer="Test proposal for the draft.", changes=changes)
    if run["mode"] != "revise" and prompt == "make a timetable file":
        path = store.write_output(run["id"], "Times.csv", "Route,Time\nEast,06:00")
        answer = "Saved the timetable in " + path + "."
        if run["mode"] == "command":
            return dict(operation="answer", text=answer, changes=[], evidence=[])
        return dict(answer=answer)
    if run["mode"] == "command":
        scope = run["context"]
        if scope.get("sources") and run.get("shortcut") == "source":
            if "todo" not in scope and any(w in prompt for w in ("later", "defer", "稍后", "以后")):
                return dict(operation="todo", text="Review " + scope["sources"][0]["title"],
                            changes=[], evidence=[])
            if prompt.startswith(("add ", "insert ", "write ", "补充")):
                return dict(operation="changes", text="", evidence=[], changes=[
                    dict(operation="insert", target="here", kind="p",
                         text=scope["sources"][0]["text"].splitlines()[0])])
        if prompt.startswith(("add ", "continue ", "write ", "insert ", "续写", "补充")):
            return dict(operation="changes", text="", evidence=[], changes=[
                dict(operation="insert", target="here", kind="p",
                     text="A first strip of sunlight crossed the water.")])
        if prompt.lower().startswith("rewrite section"):
            prior = [b for b in scope["blocks"] if b["number"] <= scope["afterBlock"] and "offset" not in b]
            if prior:
                return dict(operation="changes", text="Reworded the section.", evidence=[],
                            changes=[dict(operation="replace", target=str(b["number"]),
                                          kind=b["kind"], text="Revised " + b["text"])
                                     for b in prior[-2:]])
        if prompt.startswith(("tighten ", "shorten ", "rewrite ", "revise ", "润色", "精简", "改写")):
            prior = [b for b in scope["blocks"] if b["number"] <= scope["afterBlock"] and "offset" not in b]
            if prior:
                b = prior[0] if "opening" in prompt else prior[-1]
                target = str(b["number"]) if "totalBlocks" in scope else b["id"]
                return dict(operation="changes", text="", evidence=[], changes=[
                    dict(operation="replace", target=target, kind=b["kind"],
                         text="A quieter afternoon.")])
        return dict(operation="answer", text="Test reply — simulated discussion.", changes=[], evidence=[])
    if run["base"] is None:
        return {"answer": "Test reply — no passage attached."}
    text = run["base"]["text"]
    if run["mode"] == "discuss":
        return {"answer": "Test reply — this passage has %d characters. Which detail should stand out?" % len(text)}
    if text.startswith("At six, the river"):
        text = ("At six the river is slate. Across the water, the bakery lights float "
                "in the dark before the houses take shape.")
    elif any("\u4e00" <= ch <= "\u9fff" for ch in text):
        text = "天刚亮，" + text.removeprefix("清晨的")
    else:
        text = "By morning, " + text[:1].lower() + text[1:] if text else "The first light reached the river."
    return {"operation": "replace", "target": run["target"], "text": text}


WRITE_ARTEFACT = {
    "type": "function", "name": "write_artefact",
    "description": "Write requested supporting material under the project working directory. Returns the actual relative path, using a fresh name on collision.",
    "inputSchema": {"type": "object", "additionalProperties": False, "required": ["path", "text"],
                    "properties": {"path": {"type": "string", "description": "Relative path ending in .md, .txt, .csv, .tsv or .svg (static UTF-8 plot with no scripts or external references)"},
                                   "text": {"type": "string", "description": "Complete UTF-8 file contents"}}},
}


APPROVALS = {
    "item/commandExecution/requestApproval",
    "item/fileChange/requestApproval",
    "item/permissions/requestApproval",
    "execCommandApproval",
    "applyPatchApproval",
}


def approval_info(method, params):
    params = params if isinstance(params, dict) else {}
    if method in ("item/commandExecution/requestApproval", "execCommandApproval"):
        command = params.get("command")
        if isinstance(command, list):
            command = " ".join(str(part) for part in command)
        detail = command if isinstance(command, str) else ""
        if params.get("reason"):
            detail = (detail + "\n" if detail else "") + str(params["reason"])
        return "Agent requests permission to run a command", detail[:1000]
    if method in ("item/fileChange/requestApproval", "applyPatchApproval"):
        detail = params.get("reason") or ""
        if not detail:
            if params.get("grantRoot"):
                detail = "Access under " + str(params["grantRoot"])
            elif isinstance(params.get("fileChanges"), dict):
                detail = ", ".join(list(params["fileChanges"])[:20])
        return "Agent requests permission to change files", str(detail)[:1000]
    if method == "item/permissions/requestApproval":
        detail = params.get("reason") or "Additional file system or network permissions."
        return "Agent requests additional permissions", str(detail)[:1000]
    return "Agent requests approval", ""


def approval_response(method, params, decision):
    params = params if isinstance(params, dict) else {}
    allow = decision == "approve"
    if method in ("item/commandExecution/requestApproval", "item/fileChange/requestApproval"):
        return {"decision": "accept" if allow else "decline"}
    if method == "item/permissions/requestApproval":
        permissions = params.get("permissions") if isinstance(params.get("permissions"), dict) else {}
        if allow:
            return {"permissions": {"fileSystem": permissions.get("fileSystem"),
                                    "network": permissions.get("network")}, "scope": "turn"}
        return {"permissions": {"fileSystem": None, "network": None}, "scope": "turn"}
    if method in ("execCommandApproval", "applyPatchApproval"):
        return {"decision": "approved" if allow else
                {"denied": {"rejection": "Denied by the writer."}}}
    return {"decision": "decline"}


IDLE_SECONDS = 300
TURN_SECONDS = 1800
# Observe notification names only. Never retain reasoning or incomplete model output.
PROGRESS = {"item/started", "item/completed", "item/agentMessage/delta", "item/plan/delta",
            "item/reasoning/summaryTextDelta", "item/reasoning/summaryPartAdded",
            "item/reasoning/textDelta", "item/mcpToolCall/progress"}


def codex_context(run):
    context = run["discussion"][-1]["modelContext"] if run.get("reviewing") else run["modelContext"]
    files = run["mode"] != "revise" and not run.get("reviewing")
    return dict(context, tools=readers(run) + ([WRITE_ARTEFACT] if files else []))


def live_reply(run, stop, record, store):
    events = queue.Queue()
    cwd = str(store.root)
    context = codex_context(run)
    tools = context["tools"]
    rpc = CodexRPC(["codex", "app-server", "--stdio"], cwd, events.put)
    try:
        rpc.request("initialize", {"capabilities": {"experimentalApi": True},
                                   "clientInfo": {"name": "folio", "title": "Folio", "version": "0.1.0"}})
        rpc.notify("initialized")
        account = rpc.request("account/read", {"refreshToken": False})
        if account.get("requiresOpenaiAuth", True) and not account.get("account"):
            raise Invalid("Run codex login, then try again.")
        thread = rpc.request("thread/start", {
            "cwd": cwd, "sandbox": "read-only", "approvalPolicy": "on-request", "ephemeral": True,
            "environments": [], "config": {"project_doc_max_bytes": 0,
                                             "features": {"shell_tool": False}},
            "dynamicTools": tools,
            "developerInstructions": context["developerInstructions"]})
        tid = thread["thread"]["id"]
        record({"thread": tid, "model": thread.get("model"), "modelContext": context})
        if stop.is_set():
            return
        turn = rpc.request("turn/start", {
            "threadId": tid, "input": context["input"],
            "approvalPolicy": "on-request", "sandboxPolicy": {"type": "readOnly", "networkAccess": False},
            "outputSchema": context["outputSchema"]})
        turn_id = turn["turn"]["id"]
        record({"turn": turn_id})
        started = last_activity = time.monotonic()
        final = ""
        pending_events = []
        while True:
            now = time.monotonic()
            if stop.is_set() or now - started >= TURN_SECONDS or now - last_activity >= IDLE_SECONDS:
                try:
                    rpc.request("turn/interrupt", {"threadId": tid, "turnId": turn_id}, timeout=5)
                except (Problem, OSError):
                    pass  # Closing the subprocess also stops the turn.
                if stop.is_set():
                    return
                if now - started >= TURN_SECONDS:
                    raise Invalid("Codex reached the 30-minute turn limit. Try a smaller request.")
                raise Invalid("No Codex activity for 5 minutes. Your writing is saved. Check the context and retry.")
            if pending_events:
                msg = pending_events.pop(0)
            else:
                try:
                    msg = events.get(timeout=.2)
                except queue.Empty:
                    continue
            method, p = msg.get("method"), msg.get("params", {})
            if "id" in msg:
                if (method == "item/tool/call" and p.get("tool") in {t["name"] for t in tools}
                        and p.get("threadId") == tid and p.get("turnId") == turn_id and not stop.is_set()):
                    args = p.get("arguments")
                    image = None
                    try:
                        if p["tool"] != "write_artefact":
                            result = store.read_tool(run["id"], p["tool"], args)
                            if isinstance(result, dict) and "_image" in result:
                                result = dict(result)
                                image = result.pop("_image")
                            ok, message = True, compact(result)
                        elif not isinstance(args, dict) or set(args) != {"path", "text"}:
                            raise Invalid("Supply path and text.")
                        else:
                            path = store.write_output(run["id"], args["path"], args["text"])
                            ok, message = True, "Created " + path
                    except (LibraryError, Invalid) as e:
                        ok, message = False, str(e)
                        # Keep diagnostics inspectable without recording a failed file's contents.
                        fields = ("path", "query", "number", "source", "start", "offset")
                        operands = {k: v for k, v in args.items() if k in fields and
                                    (type(v) is int or isinstance(v, str) and len(v) <= 500)} if isinstance(args, dict) else {}
                        record({"toolFailure": {"tool": p["tool"], "arguments": operands, "error": message}})
                    last_activity = time.monotonic()
                    items = [{"type": "inputText", "text": message}]
                    if ok and image:
                        items.append({"type": "inputImage", "imageUrl": image["data_url"]})
                    rpc.respond(msg["id"], {"success": ok, "contentItems": items})
                    continue
                if method in APPROVALS and p.get("threadId") in (None, tid):
                    title, detail = approval_info(method, p)
                    try:
                        approval_id = store.request_approval(run["id"], method, title, detail, p)
                    except Invalid as exc:
                        rpc.respond(msg["id"], error={"code": -32000, "message": str(exc)})
                        raise Invalid(str(exc)) from None
                    waiting_since = time.monotonic()
                    decision = None
                    while decision is None:
                        if stop.is_set():
                            return
                        state = store.approval_state(run["id"], approval_id)
                        if state.get("closed"):
                            return
                        decision = state.get("decision")
                        if decision:
                            break
                        try:
                            late = events.get(timeout=.15)
                        except queue.Empty:
                            continue
                        if late.get("method") == "folio/disconnected":
                            raise Invalid("Codex disconnected. Your writing is saved locally.")
                        pending_events.append(late)
                    waited = time.monotonic() - waiting_since
                    started += waited
                    last_activity = time.monotonic()
                    rpc.respond(msg["id"], approval_response(method, p, decision))
                    store.clear_approval(run["id"], approval_id)
                    continue
                rpc.respond(msg["id"], error={"code": -32601, "message": "Unsupported in Folio"})
                raise Invalid("Codex requested an unsupported operation or approval.")
            if method == "folio/disconnected":
                raise Invalid("Codex disconnected. Your writing is saved locally.")
            if p.get("threadId") != tid:
                continue
            if p.get("turnId") == turn_id and method in PROGRESS:
                last_activity = time.monotonic()
                # A message can be an interim update followed by more tool calls.
                if method == "item/started" and p["item"]["type"] == "agentMessage" and p["item"].get("phase") == "final_answer":
                    record({"activity": "final"})
            if method == "item/completed" and p.get("turnId") == turn_id:
                item = p["item"]
                if item["type"] == "agentMessage":
                    if item.get("phase") == "commentary":
                        record({"activity": "commentary", "commentary": item["text"][:600]})
                    elif item.get("phase") != "partial_answer":
                        final = item["text"]
                elif item["type"] == "webSearch":
                    record({"webSearch": {"query": item.get("query"), "action": item.get("action")}})
            if method == "turn/completed" and p["turn"]["id"] == turn_id:
                if p["turn"]["status"] != "completed":
                    raise Invalid("Codex could not finish. Check your connection and account.")
                return json.loads(final)
    finally:
        rpc.close()


class Agent:
    def __init__(self, store, delay=None, backend="codex", model=None):
        self.store = store
        self.delay = delay
        self.backend = backend
        self.model = model
        self.name = "Test adapter" if delay is not None else (
            "DeepSeek" if backend == "deepseek" else "Codex")
        self.tasks = {}
        self.lock = threading.Lock()

    def preview(self, run):
        if self.delay is not None:
            return run["modelContext"]
        if self.backend == "deepseek":
            from .deepseek import deepseek_context
            return deepseek_context(run)
        return codex_context(run)

    def start(self, run):
        stop = threading.Event()
        with self.lock:
            self.tasks[run.get("reviewing", run["id"])] = stop
        threading.Thread(target=self._work, args=(run, stop), daemon=True).start()

    def stop(self, key):
        with self.lock:
            if key in self.tasks:
                self.tasks[key].set()

    def _work(self, run, stop):
        key = run["id"]
        token = run.get("reviewing")
        def update(**fields):
            self.store.update(key, feedback=token, **fields)
        try:
            if self.delay is not None:
                if stop.wait(self.delay):
                    return
                result = test_reply(run, self.store)
            else:
                def record(meta):
                    update(metadata=meta)
                if self.backend == "deepseek":
                    from .deepseek import deepseek_reply
                    result = deepseek_reply(run, stop, record, self.store, model=self.model)
                else:
                    result = live_reply(run, stop, record, self.store)
            if not stop.is_set():
                if not isinstance(result, dict):
                    raise Invalid("No structured reply from Codex.")
                update(result=result)
        except (Invalid, LibraryError) as exc:
            update(error=str(exc))
        except FileNotFoundError:
            update(error="Codex CLI is missing. Install it and run codex login.")
        except Problem as exc:
            message = ("Codex App Server did not acknowledge a request within 30 seconds."
                       if str(exc) == "runtime_timeout" else "Codex App Server failed. Check the CLI and your sign-in.")
            update(error=message)
        except (OSError, ValueError, KeyError, TypeError):
            update(error=("No valid reply from DeepSeek. Check the connection and API key."
                          if self.backend == "deepseek" else
                          "No valid reply from Codex. Check the CLI and your sign-in."))
        except Exception:
            update(error="Folio could not complete this request. Your writing is saved. Try again.")
        finally:
            with self.lock:
                self.tasks.pop(token or key, None)

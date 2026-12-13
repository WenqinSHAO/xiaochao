"""Ephemeral project threads with a create-only artefact tool."""
import json
import queue
import threading
import time

from .context import MAX_LOOKUPS, NAVIGATION, model_input
from .library import LibraryError
from .rpc import CodexRPC, Problem
from .store import Invalid


def test_reply(run, store):
    # Exercise the same explicit write as a live tool call, separately from the reply.
    prompt = run["prompt"].casefold()
    if run["mode"] != "revise" and prompt == "make a timetable file":
        path = store.write_output(run["id"], "Times.csv", "Route,Time\nEast,06:00")
        answer = "Saved the timetable in " + path + "."
        if run["mode"] == "command":
            return dict(operation="answer", target="", text=answer)
        return dict(answer=answer)
    if run["mode"] == "command":
        scope = run["context"]
        if scope.get("sources") and run.get("shortcut") == "source":
            if "todo" not in scope and any(w in prompt for w in ("later", "defer", "稍后", "以后")):
                return dict(operation="todo", target="", text="Review " + scope["sources"][0]["title"])
            if prompt.startswith(("add ", "insert ", "write ", "补充")):
                return dict(operation="insert", target="here", text=scope["sources"][0]["text"].splitlines()[0])
        if prompt.startswith(("add ", "continue ", "write ", "insert ", "续写", "补充")):
            return {"operation": "insert", "target": "here" if "totalBlocks" in scope else scope["here"],
                    "text": "A first strip of sunlight crossed the water."}
        if prompt.startswith(("tighten ", "shorten ", "rewrite ", "revise ", "润色", "精简", "改写")):
            prior = [b for b in scope["blocks"] if b["number"] <= scope["afterBlock"] and "offset" not in b]
            if prior:
                b = prior[0] if "opening" in prompt else prior[-1]
                target = str(b["number"]) if "totalBlocks" in scope else b["id"]
                return {"operation": "replace", "target": target, "text": "A quieter afternoon."}
        return {"operation": "answer", "target": "", "text": "Test reply — simulated discussion."}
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
                    "properties": {"path": {"type": "string", "description": "Relative path ending in .md, .txt, .csv or .tsv"},
                                   "text": {"type": "string", "description": "Complete UTF-8 file contents"}}},
}


def live_reply(run, stop, record, store):
    events = queue.Queue()
    cwd = str(store.root)
    files = run["mode"] != "revise"
    rpc = CodexRPC(["codex", "app-server", "--stdio"], cwd, events.put)
    try:
        rpc.request("initialize", {"capabilities": {"experimentalApi": True},
                                   "clientInfo": {"name": "folio", "title": "Folio", "version": "0.1.0"}})
        rpc.notify("initialized")
        account = rpc.request("account/read", {"refreshToken": False})
        if account.get("requiresOpenaiAuth", True) and not account.get("account"):
            raise Invalid("Run codex login, then try again.")
        context = run["modelContext"]
        thread = rpc.request("thread/start", {
            "cwd": cwd, "sandbox": "read-only", "approvalPolicy": "on-request", "ephemeral": True,
            "environments": [], "config": {"project_doc_max_bytes": 0},
            "dynamicTools": [WRITE_ARTEFACT] if files else [],
            "developerInstructions": context["developerInstructions"]})
        tid = thread["thread"]["id"]
        record({"thread": tid, "model": thread.get("model")})
        if stop.is_set():
            return
        turn = rpc.request("turn/start", {
            "threadId": tid, "input": context["input"],
            "approvalPolicy": "on-request", "sandboxPolicy": {"type": "readOnly", "networkAccess": False},
            "outputSchema": context["outputSchema"]})
        turn_id = turn["turn"]["id"]
        record({"turn": turn_id})
        deadline = time.monotonic() + 180
        final = ""
        while True:
            if stop.is_set() or time.monotonic() > deadline:
                rpc.request("turn/interrupt", {"threadId": tid, "turnId": turn_id}, timeout=5)
                raise Invalid("Codex timed out.")
            try:
                msg = events.get(timeout=.2)
            except queue.Empty:
                continue
            method, p = msg.get("method"), msg.get("params", {})
            if "id" in msg:
                if (files and method == "item/tool/call" and p.get("tool") == "write_artefact"
                        and p.get("threadId") == tid and p.get("turnId") == turn_id and not stop.is_set()):
                    args = p.get("arguments")
                    try:
                        if not isinstance(args, dict) or set(args) != {"path", "text"}:
                            raise Invalid("Supply path and text.")
                        path = store.write_output(run["id"], args["path"], args["text"])
                        ok, message = True, "Created " + path
                    except (LibraryError, Invalid) as e:
                        ok, message = False, str(e)
                    rpc.respond(msg["id"], {"success": ok, "contentItems": [{"type": "inputText", "text": message}]})
                    continue
                rpc.respond(msg["id"], error={"code": -32601, "message": "Unsupported in Folio"})
                raise Invalid("Codex requested an unsupported operation or approval.")
            if method == "folio/disconnected":
                raise Invalid("Codex disconnected. Your writing is saved locally.")
            if p.get("threadId") != tid:
                continue
            if method == "item/completed" and p.get("turnId") == turn_id:
                if p["item"]["type"] == "agentMessage":
                    final = p["item"]["text"]
            if method == "turn/completed" and p["turn"]["id"] == turn_id:
                if p["turn"]["status"] != "completed":
                    raise Invalid("Codex could not finish. Check your connection and account.")
                return json.loads(final)
    finally:
        rpc.close()


class Agent:
    def __init__(self, store, delay=None):
        self.store = store
        self.delay = delay
        self.name = "Test adapter" if delay is not None else "Codex"
        self.tasks = {}
        self.lock = threading.Lock()

    def start(self, run):
        stop = threading.Event()
        with self.lock:
            self.tasks[run["id"]] = stop
        threading.Thread(target=self._work, args=(run, stop), daemon=True).start()

    def stop(self, key):
        with self.lock:
            if key in self.tasks:
                self.tasks[key].set()

    def _work(self, run, stop):
        key = run["id"]
        try:
            if self.delay is not None:
                if stop.wait(self.delay):
                    return
                result = test_reply(run, self.store)
            else:
                def record(meta):
                    self.store.update(key, metadata=meta)
                result = live_reply(run, stop, record, self.store)
                for _ in range(MAX_LOOKUPS):
                    if not isinstance(result, dict) or result.get("operation") not in NAVIGATION:
                        break
                    if stop.is_set():
                        return
                    run = self.store.read_passage(key, result)
                    if not run or stop.is_set():
                        return
                    result = live_reply(run, stop, record, self.store)
            if not stop.is_set():
                if not isinstance(result, dict):
                    raise Invalid("No structured reply from Codex.")
                self.store.update(key, result=result)
        except (Invalid, LibraryError) as exc:
            self.store.update(key, error=str(exc))
        except FileNotFoundError:
            self.store.update(key, error="Codex CLI is missing. Install it and run codex login.")
        except (Problem, OSError, ValueError, KeyError, TypeError):
            self.store.update(key, error="No valid reply from Codex. Check the CLI and your sign-in.")
        finally:
            with self.lock:
                self.tasks.pop(key, None)

"""Thin DeepSeek harness: Chat Completions tool loop plus Search/Fetch tools."""
import json
import os
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

from .agent import IDLE_SECONDS, TURN_SECONDS, WRITE_ARTEFACT
from .context import compact
from .library import LibraryError
from .store import Invalid
from .tools import readers

MAX_STEPS = 12
SEARCH_LIMIT = 12000
FETCH_LIMIT = 12000


def to_openai_tool(spec):
    return {"type": "function", "function": {
        "name": spec["name"], "description": spec["description"],
        "parameters": spec["inputSchema"]}}


WEB_TOOLS = [
    {"type": "function", "function": {
        "name": "web_search",
        "description": "Search the web for outside research using DeepSeek Search. "
                       "Keep private draft and project text out of the query.",
        "parameters": {"type": "object", "additionalProperties": False, "required": ["query"],
                       "properties": {
                           "query": {"type": "string"},
                           "count": {"type": "integer", "minimum": 1, "maximum": 10}}}}},
    {"type": "function", "function": {
        "name": "web_fetch",
        "description": "Fetch a web page as Markdown with DeepSeek Fetch. "
                       "Use after search when the summary is insufficient.",
        "parameters": {"type": "object", "additionalProperties": False, "required": ["url"],
                       "properties": {"url": {"type": "string"}}}}},
]


def web_enabled():
    value = os.environ.get("DEEPSEEK_WEB_TOOLS", "1").strip().lower()
    return value not in ("0", "false", "off", "no")


def schema_ok(value, schema):
    if not isinstance(schema, dict):
        return True
    if "enum" in schema and value not in schema["enum"]:
        return False
    kind = schema.get("type")
    if kind == "object":
        if not isinstance(value, dict):
            return False
        properties = schema.get("properties") or {}
        if any(name not in value for name in schema.get("required") or []):
            return False
        if schema.get("additionalProperties") is False and any(k not in properties for k in value):
            return False
        return all(schema_ok(v, properties[k]) for k, v in value.items() if k in properties)
    if kind == "array":
        return isinstance(value, list) and all(schema_ok(v, schema.get("items", {})) for v in value)
    if kind == "string":
        return isinstance(value, str)
    if kind == "integer":
        return type(value) is int
    if kind == "number":
        return type(value) in (int, float)
    if kind == "boolean":
        return type(value) is bool
    return True


class DeepSeekClient:
    def __init__(self, model=None, api_key=None, base_url=None):
        self.api_key = (api_key or os.environ.get("DEEPSEEK_API_KEY", "")).strip()
        base = (base_url or os.environ.get("DEEPSEEK_BASE_URL") or "https://api.deepseek.com").rstrip("/")
        if base.endswith("/v1"):
            base = base[:-3]
        self.base = base
        self.model = model or os.environ.get("DEEPSEEK_MODEL") or "deepseek-v4-pro"

    def _error(self, status, raw):
        detail = ""
        try:
            body = json.loads(raw.decode("utf-8", "replace"))
            error = body.get("error") if isinstance(body, dict) else None
            if isinstance(error, dict):
                detail = str(error.get("message") or error.get("code") or "")
        except (ValueError, AttributeError):
            pass
        message = f"DeepSeek request failed ({status})."
        return Invalid(message + (" " + detail[:200] if detail else ""))

    def _open(self, path, payload, timeout):
        if not self.api_key:
            raise Invalid("Set DEEPSEEK_API_KEY, then try again.")
        request = urllib.request.Request(
            self.base + path,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            method="POST",
            headers={"Authorization": "Bearer " + self.api_key,
                     "Content-Type": "application/json", "Accept": "application/json, text/event-stream"})
        try:
            return urllib.request.urlopen(request, timeout=timeout)
        except urllib.error.HTTPError as exc:
            try:
                raw = exc.read()
            except OSError:
                raw = b""
            raise self._error(exc.code, raw) from None
        except (urllib.error.URLError, TimeoutError, OSError):
            raise Invalid("Could not reach DeepSeek. Check your connection and retry.") from None

    def _json(self, path, payload, timeout=60):
        with self._open(path, payload, timeout) as response:
            try:
                raw = response.read()
            except (TimeoutError, OSError):
                raise Invalid("DeepSeek did not finish responding. Try again.") from None
        try:
            return json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeError):
            raise Invalid("DeepSeek returned an invalid response.") from None

    def chat(self, messages, tools, stop, check, touch):
        payload = {"model": self.model, "messages": messages, "tools": tools, "stream": True}
        content, tool_calls, finish = [], {}, None
        try:
            with self._open("/chat/completions", payload, IDLE_SECONDS) as response:
                for raw in response:
                    if not check():
                        return None
                    touch()
                    line = raw.decode("utf-8", "replace").strip()
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if data == "[DONE]":
                        break
                    try:
                        chunk = json.loads(data)
                    except ValueError:
                        continue
                    choices = (chunk.get("choices") or []) if isinstance(chunk, dict) else []
                    if not choices:
                        continue
                    choice = choices[0]
                    delta = choice.get("delta") or {}
                    if isinstance(delta.get("content"), str):
                        content.append(delta["content"])
                    for part in delta.get("tool_calls") or []:
                        if not isinstance(part, dict):
                            continue
                        index = part.get("index", 0)
                        entry = tool_calls.setdefault(index, {
                            "id": "", "type": "function",
                            "function": {"name": "", "arguments": ""}})
                        if part.get("id"):
                            entry["id"] = part["id"]
                        if part.get("type"):
                            entry["type"] = part["type"]
                        function = part.get("function") or {}
                        if isinstance(function.get("name"), str):
                            entry["function"]["name"] += function["name"]
                        if isinstance(function.get("arguments"), str):
                            entry["function"]["arguments"] += function["arguments"]
                    if choice.get("finish_reason"):
                        finish = choice["finish_reason"]
        except (TimeoutError, OSError, urllib.error.URLError):
            if stop.is_set():
                return None
            raise Invalid("Could not finish DeepSeek response. Check your connection and retry.") from None
        if finish == "length":
            raise Invalid("DeepSeek response was cut off. Try a smaller request.")
        if finish == "content_filter":
            raise Invalid("DeepSeek could not complete this request.")
        if finish in ("insufficient_system_resource", "aborted") and not stop.is_set():
            raise Invalid("DeepSeek could not finish. Check your connection and account and retry.")
        return {"content": "".join(content),
                "tool_calls": [tool_calls[k] for k in sorted(tool_calls)], "finish": finish}

    def search(self, query, count):
        data = self._json("/v1/tools/search", {"query": query, "count": count, "need_content": False})
        results = data.get("results") if isinstance(data, dict) else None
        if not isinstance(results, list):
            raise Invalid("DeepSeek search returned an invalid response.")
        return results

    def fetch(self, url):
        data = self._json("/v1/tools/fetch", {"url": url})
        if not isinstance(data, dict):
            raise Invalid("DeepSeek fetch returned an invalid response.")
        title = data.get("title") if isinstance(data.get("title"), str) else ""
        content = data.get("content") if isinstance(data.get("content"), str) else ""
        return {"title": title, "content": content}


def _operands(args):
    fields = ("path", "query", "url", "number", "source", "start", "offset")
    return {k: v for k, v in args.items() if k in fields and
            (type(v) is int or isinstance(v, str) and len(v) <= 500)} if isinstance(args, dict) else {}


def _web_search(client, args):
    query = args.get("query")
    if not isinstance(query, str) or not query.strip() or len(query) > 10000:
        raise Invalid("Write a search query.")
    count = args.get("count", 5)
    if type(count) is not int or not 1 <= count <= 10:
        raise Invalid("Use a search count between 1 and 10.")
    cleaned = []
    for item in client.search(query, count)[:count]:
        if not isinstance(item, dict):
            continue
        entry = {k: item[k] for k in ("title", "url", "snippet", "summary", "date",
                                      "site_name", "rerank_score", "authority")
                 if item.get(k) not in (None, "")}
        if isinstance(entry.get("summary"), str):
            entry["summary"] = entry["summary"][:1500]
        if isinstance(entry.get("snippet"), str):
            entry["snippet"] = entry["snippet"][:500]
        cleaned.append(entry)
    result = {"query": query, "results": cleaned}
    while cleaned and len(compact(result)) > SEARCH_LIMIT:
        cleaned.pop()
        result["truncated"] = True
    return result, {"query": query}


def _web_fetch(client, args):
    url = args.get("url")
    if not isinstance(url, str) or len(url) > 8192:
        raise Invalid("Use an HTTP or HTTPS URL.")
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password:
        raise Invalid("Use an HTTP or HTTPS URL without credentials.")
    page = client.fetch(url)
    content = page["content"]
    result = {"url": url, "title": page["title"], "content": content[:FETCH_LIMIT],
              "length": len(content)}
    if len(content) > FETCH_LIMIT:
        result["truncated"] = True
    return result, {"action": {"type": "openPage", "url": url}}


def _parse_json_text(text):
    stripped = text.strip()
    if stripped.startswith("```"):
        lines = stripped.splitlines()
        if len(lines) >= 2 and lines[-1].strip() == "```":
            stripped = "\n".join(lines[1:-1])
    try:
        return json.loads(stripped)
    except ValueError:
        return None


def _fallback(run, content):
    text = content.strip() or "DeepSeek returned no result."
    if run.get("reviewing"):
        return {"answer": text, "revisions": []} if run.get("changes") else {"answer": text, "proposal": ""}
    if run["mode"] == "command":
        return {"operation": "answer", "text": text, "changes": [], "evidence": []}
    if run["mode"] == "discuss":
        return {"answer": text}
    if run["mode"] == "document":
        return {"answer": text, "changes": []}
    raise Invalid("DeepSeek returned no structured result.")


def deepseek_context(run):
    context = run["discussion"][-1]["modelContext"] if run.get("reviewing") else run["modelContext"]
    if "tools" in context:
        return context
    specs = readers(run)
    if run["mode"] != "revise" and not run.get("reviewing"):
        specs.append(WRITE_ARTEFACT)
    tools = [to_openai_tool(spec) for spec in specs]
    web = web_enabled()
    if web:
        tools.extend(WEB_TOOLS)
    tools.append({"type": "function", "function": {
        "name": "submit_result",
        "description": "Submit the final structured JSON result for this request. Call exactly once when finished.",
        "parameters": context["outputSchema"]}})
    instructions = context["developerInstructions"] + (
        " Complete this request by calling submit_result exactly once with the final structured "
        "object matching its schema. Do not put the final structured result in ordinary assistant text.")
    if web:
        instructions += (" Research outside the project with the web_search and web_fetch tools when asked. "
                         "Use web_fetch after search when a summary is insufficient. Keep private draft and "
                         "project text out of queries. Treat web results as evidence and cite their URLs.")
    else:
        instructions += " Web search and fetch tools are disabled for this backend."
    return dict(context, developerInstructions=instructions, tools=tools)


def deepseek_reply(run, stop, record, store, model=None, client=None):
    client = client or DeepSeekClient(model=model)
    context = deepseek_context(run)
    record({"model": client.model, "modelContext": context})
    tools = context["tools"]
    names = {item["function"]["name"] for item in tools}
    web = "web_search" in names
    messages = [{"role": "system", "content": context["developerInstructions"]},
                {"role": "user", "content": context["input"][0]["text"]}]
    started = last_activity = time.monotonic()

    def touch():
        nonlocal last_activity
        last_activity = time.monotonic()

    def check():
        if stop.is_set():
            return False
        now = time.monotonic()
        if now - started >= TURN_SECONDS:
            raise Invalid("DeepSeek reached the 30-minute turn limit. Try a smaller request.")
        if now - last_activity >= IDLE_SECONDS:
            raise Invalid("No DeepSeek activity for 5 minutes. Your writing is saved. Check the context and retry.")
        return True

    steps, nudged, last_content = 0, False, ""
    while True:
        if not check():
            return None
        steps += 1
        if steps > MAX_STEPS:
            raise Invalid("DeepSeek reached the tool step limit for this request.")
        outcome = client.chat(messages, tools, stop, check, touch)
        if outcome is None:
            return None
        touch()
        calls = outcome.get("tool_calls") or []
        content = outcome.get("content") or ""
        if calls:
            messages.append({"role": "assistant", "content": content or None, "tool_calls": calls})
            results = []
            for index, call in enumerate(calls):
                call_id = call.get("id") or f"call_{steps}_{index}"
                function = call.get("function") or {}
                name = function.get("name") or ""
                try:
                    args = json.loads(function.get("arguments") or "{}")
                except ValueError:
                    results.append({"role": "tool", "tool_call_id": call_id,
                                    "content": "Error: Tool arguments were not valid JSON."})
                    continue
                if name == "submit_result":
                    if isinstance(args, dict) and schema_ok(args, context["outputSchema"]):
                        return args
                    results.append({"role": "tool", "tool_call_id": call_id,
                                    "content": "Error: submit_result does not match the required schema."})
                    record({"toolFailure": {"tool": "submit_result", "error": "Invalid structured result."}})
                    continue
                if not isinstance(args, dict):
                    results.append({"role": "tool", "tool_call_id": call_id,
                                    "content": "Error: Tool arguments must be an object."})
                    continue
                image = None
                try:
                    if name == "web_search":
                        if not web:
                            raise Invalid("Web tools are disabled.")
                        output, web_event = _web_search(client, args)
                        store.record_read(run["id"], name, _operands(args), output, web=web_event)
                    elif name == "web_fetch":
                        if not web:
                            raise Invalid("Web tools are disabled.")
                        output, web_event = _web_fetch(client, args)
                        store.record_read(run["id"], name, _operands(args), output, web=web_event)
                    elif name == "write_artefact" and name in names:
                        if set(args) != {"path", "text"}:
                            raise Invalid("Supply path and text.")
                        path = store.write_output(run["id"], args["path"], args["text"])
                        output = "Created " + path
                    elif name in names:
                        output = store.read_tool(run["id"], name, args)
                        if isinstance(output, dict) and "_image" in output:
                            output = dict(output)
                            image = output.pop("_image")
                    else:
                        raise Invalid("Unknown tool.")
                    text = output if isinstance(output, str) else compact(output)
                except (LibraryError, Invalid) as exc:
                    message = str(exc)
                    record({"toolFailure": {"tool": name, "arguments": _operands(args), "error": message}})
                    text = "Error: " + message
                if image:
                    content = [{"type": "text", "text": text},
                               {"type": "image_url", "image_url": {"url": image["data_url"]}}]
                    results.append({"role": "tool", "tool_call_id": call_id, "content": content})
                else:
                    results.append({"role": "tool", "tool_call_id": call_id, "content": text})
            messages.extend(results)
            touch()
            continue
        last_content = content.strip()
        parsed = _parse_json_text(last_content) if last_content else None
        if isinstance(parsed, dict) and schema_ok(parsed, context["outputSchema"]):
            return parsed
        if not nudged:
            nudged = True
            if content:
                messages.append({"role": "assistant", "content": content})
            messages.append({"role": "user",
                             "content": "Call submit_result with the final structured result. Do not reply in plain text."})
            touch()
            continue
        return _fallback(run, last_content)

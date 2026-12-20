import copy
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from folio.deepseek import DeepSeekClient, deepseek_reply, web_enabled
from folio.agent import Agent
from folio.store import Store


def tool_call(identifier, name, args):
    return {"id": identifier, "type": "function",
            "function": {"name": name, "arguments": json.dumps(args)}}


class FakeClient:
    model = "deepseek-test"

    def __init__(self, responses, search=None, fetch=None):
        self.responses = list(responses)
        self.sent = []
        self.search_results = search or []
        self.fetch_results = fetch or {"title": "", "content": ""}
        self.search_calls = []
        self.fetch_calls = []

    def chat(self, messages, tools, stop, check, touch):
        self.sent.append((copy.deepcopy(messages), copy.deepcopy(tools)))
        touch()
        return self.responses.pop(0)

    def search(self, query, count):
        self.search_calls.append((query, count))
        return self.search_results[:count]

    def fetch(self, url):
        self.fetch_calls.append(url)
        return self.fetch_results


class DeepSeekHarness(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = Store(Path(tmp.name) / "test.sqlite")
        self.doc = [dict(id="a", kind="p", text="Alpha."),
                    dict(id="b", kind="p", text="Beta."),
                    dict(id="cmd", kind="note", text="@now Rewrite section"),
                    dict(id="next", kind="p", text="")]
        self.run = self.store.change(dict(op="start", rev=1, doc=self.doc, mode="command",
                                          shortcut="now", commandId="cmd",
                                          prompt="Rewrite section"), "DeepSeek")["run"]

    def reply(self, responses, **kwargs):
        client = FakeClient(responses, **kwargs)
        result = deepseek_reply(self.run, threading.Event(), lambda _: None,
                                self.store, client=client)
        return result, client

    def test_web_tools_and_structured_submit(self):
        submitted = dict(
            operation="changes", text="Rewrote both blocks.", evidence=[1, 2],
            changes=[dict(operation="replace", target="1", kind="p", text="New alpha."),
                     dict(operation="replace", target="2", kind="p", text="New beta.")])
        result, client = self.reply([
            {"content": "", "tool_calls": [
                tool_call("c1", "web_search", {"query": "ferry timetable", "count": 3}),
                tool_call("c2", "web_fetch", {"url": "https://example.com/ferry"}),
            ]},
            {"content": "", "tool_calls": [tool_call("c3", "submit_result", submitted)]},
        ], search=[{"title": "Ferry", "url": "https://example.com/ferry",
                    "summary": "Six o'clock crossing."}],
            fetch={"title": "Timetable", "content": "First ferry 06:00."})
        self.assertEqual(result, submitted)
        tools = {item["function"]["name"] for item in client.sent[0][1]}
        self.assertTrue({"web_search", "web_fetch", "submit_result", "write_artefact",
                         "mark_edit_scope"} <= tools)
        second = client.sent[1][0]
        tool_messages = [m for m in second if m["role"] == "tool"]
        self.assertEqual([m["tool_call_id"] for m in tool_messages], ["c1", "c2"])
        self.assertIn("Six o'clock crossing.", tool_messages[0]["content"])
        self.assertIn("First ferry 06:00.", tool_messages[1]["content"])
        self.assertEqual(client.search_calls, [("ferry timetable", 3)])
        self.assertEqual(client.fetch_calls, ["https://example.com/ferry"])
        self.store.update(self.run["id"], result=result)
        saved = self.store.state()["runs"][-1]
        self.assertEqual((saved["status"], len(saved["changes"])), ("ready", 2))
        self.assertEqual([r["tool"] for r in saved["reads"]], ["web_search", "web_fetch"])
        self.assertEqual(saved["webSearches"][0]["query"], "ferry timetable")
        self.assertEqual(saved["activity"], "web")

    def test_preview_matches_dispatched_context_and_discussion_is_separate(self):
        agent = Agent(self.store, backend="deepseek")
        key = self.run["id"]
        preview = agent.preview(self.run)
        reply = dict(operation="changes", text="Both paragraphs.", evidence=[], changes=[
            dict(operation="replace", kind="p", target=str(n), text=f"Version {n}.") for n in (1, 2)])
        client = FakeClient([{"tool_calls": [tool_call("call", "submit_result", reply)]}])
        result = deepseek_reply(self.run, threading.Event(),
                                lambda meta: self.store.update(key, metadata=meta), self.store, client=client)
        self.store.update(key, result=result)
        saved = self.store.state()["runs"][0]
        self.assertEqual(saved["modelContext"], preview)
        self.assertEqual(preview["developerInstructions"], client.sent[0][0][0]["content"])
        self.assertEqual(preview["tools"], client.sent[0][1])
        turn = self.store.change(dict(op="feedback", id=key, prompt="Check this", doc=self.doc,
                                      rev=self.store.state()["rev"]), agent.name)["run"]
        self.assertNotIn("write_artefact", [t["function"]["name"] for t in agent.preview(turn)["tools"]])
        client = FakeClient([
            {"tool_calls": [tool_call("web", "web_search", {"query": "boats", "count": 1})]},
            {"tool_calls": [tool_call("answer", "submit_result", {"answer": "Checked.", "revisions": []})]}
        ])
        token = turn["reviewing"]
        result = deepseek_reply(turn, threading.Event(), lambda meta: self.store.update(
            key, metadata=meta, feedback=token), self.store, client=client)
        self.store.update(key, result=result, feedback=token)
        saved = self.store.state()["runs"][0]
        self.assertNotIn("reads", saved)
        self.assertEqual(saved["discussion"][0]["reads"][0]["tool"], "web_search")

    def test_read_image_sends_multimodal_tool_result(self):
        self.store.update(self.run["id"], result=dict(operation="answer", text="Done.",
                                                      changes=[], evidence=[]))
        (self.store.root / "plots").mkdir()
        png = b"\x89PNG\r\n\x1a\n" + b"cover plot"
        (self.store.root / "plots" / "cover.png").write_bytes(png)
        run = self.store.change(dict(op="start", rev=self.store.state()["rev"], doc=self.doc,
                                     mode="document", prompt="View cover",
                                     projectAccess=True), "DeepSeek")["run"]
        submitted = dict(answer="Saw the plot.", changes=[])
        client = FakeClient([
            {"content": "", "tool_calls": [
                tool_call("img", "read_image", {"path": "plots/cover.png"})]},
            {"content": "", "tool_calls": [tool_call("done", "submit_result", submitted)]},
        ])
        result = deepseek_reply(run, threading.Event(), lambda _: None, self.store, client=client)
        self.assertEqual(result, submitted)
        self.assertIn("read_image", {item["function"]["name"] for item in client.sent[0][1]})
        tool_message = next(m for m in client.sent[1][0] if m["role"] == "tool")
        self.assertIsInstance(tool_message["content"], list)
        self.assertEqual(tool_message["content"][0]["type"], "text")
        self.assertEqual(tool_message["content"][1]["type"], "image_url")
        url = tool_message["content"][1]["image_url"]["url"]
        self.assertTrue(url.startswith("data:image/png;base64,"))
        saved = self.store.state()["runs"][-1]
        stored = saved["reads"][-1]
        self.assertEqual(stored["tool"], "read_image")
        self.assertEqual(stored["result"]["mime"], "image/png")
        self.assertNotIn("_image", stored["result"])
        self.assertNotIn("base64", json.dumps(saved["reads"]))

    def test_invalid_submit_is_retried(self):
        bad = {"operation": "changes", "text": "missing fields"}
        good = dict(operation="answer", text="An answer.", changes=[], evidence=[])
        result, client = self.reply([
            {"content": "", "tool_calls": [tool_call("bad", "submit_result", bad)]},
            {"content": "", "tool_calls": [tool_call("ok", "submit_result", good)]},
        ])
        self.assertEqual(result, good)
        messages = client.sent[1][0]
        self.assertEqual(messages[-1]["role"], "tool")
        self.assertIn("does not match", messages[-1]["content"])

    def test_plain_text_fallback_answers_without_editing(self):
        responses = [{"content": "Plain answer.", "tool_calls": []},
                     {"content": "Plain answer.", "tool_calls": []}]
        result, client = self.reply(responses)
        self.assertEqual(result, {"operation": "answer", "text": "Plain answer.",
                                  "changes": [], "evidence": []})
        self.assertEqual(len(client.sent), 2)
        self.assertEqual(client.sent[1][0][-1]["role"], "user")

    def test_search_and_fetch_clip_large_results(self):
        long_summary = "x" * 5000
        results = [{"title": "Result " + str(i), "url": "https://example.com/" + str(i),
                    "summary": long_summary} for i in range(10)]
        submitted = dict(operation="answer", text="Done.", changes=[], evidence=[])
        result, _ = self.reply([
            {"content": "", "tool_calls": [
                tool_call("s", "web_search", {"query": "ferry", "count": 10}),
                tool_call("f", "web_fetch", {"url": "https://example.com/big"}),
            ]},
            {"content": "", "tool_calls": [tool_call("ok", "submit_result", submitted)]},
        ], search=results, fetch={"title": "Big", "content": "y" * 20000})
        self.assertEqual(result, submitted)
        saved = self.store.state()["runs"][-1]
        search = saved["reads"][0]["result"]
        self.assertLessEqual(len(json.dumps(search)), 12000)
        fetch = saved["reads"][1]["result"]
        self.assertTrue(fetch["truncated"])
        self.assertEqual(len(fetch["content"]), 12000)

    def test_web_tools_can_be_disabled(self):
        with patch.dict("os.environ", {"DEEPSEEK_WEB_TOOLS": "0"}):
            self.assertFalse(web_enabled())
            submitted = dict(operation="answer", text="Done.", changes=[], evidence=[])
            result, client = self.reply([
                {"content": "", "tool_calls": [tool_call("ok", "submit_result", submitted)]}])
            names = {item["function"]["name"] for item in client.sent[0][1]}
            self.assertNotIn("web_search", names)
            self.assertNotIn("web_fetch", names)
            self.assertEqual(result, submitted)
        self.assertTrue(web_enabled())


class FakeResponse:
    def __init__(self, lines=(), body=b""):
        self.lines = list(lines)
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def __iter__(self):
        return iter(self.lines)

    def read(self):
        return self.body


class DeepSeekHttp(unittest.TestCase):
    def test_chat_stream_accumulates_tool_calls(self):
        chunks = [
            {"choices": [{"delta": {"tool_calls": [{
                "index": 0, "id": "call_1", "type": "function",
                "function": {"name": "web_search", "arguments": '{"query": "fer'}}]}}]},
            {"choices": [{"delta": {"tool_calls": [{
                "index": 0, "function": {"arguments": 'ry", "count": 2}'}}]},
                "finish_reason": "tool_calls"}]},
        ]
        lines = [("data: " + json.dumps(chunk) + "\n").encode("utf-8") for chunk in chunks]
        lines.append(b"data: [DONE]\n")
        seen = {}

        def urlopen(request, timeout=None):
            seen["url"] = request.full_url
            seen["headers"] = dict(request.header_items())
            seen["body"] = json.loads(request.data.decode("utf-8"))
            return FakeResponse(lines)

        client = DeepSeekClient(api_key="secret", base_url="https://api.deepseek.com/v1",
                                model="deepseek-flash")
        with patch("urllib.request.urlopen", side_effect=urlopen):
            result = client.chat([{"role": "user", "content": "hi"}], [],
                                 threading.Event(), lambda: True, lambda: None)
        self.assertEqual(seen["url"], "https://api.deepseek.com/chat/completions")
        self.assertEqual(seen["headers"].get("Authorization"), "Bearer secret")
        self.assertEqual(seen["body"]["model"], "deepseek-flash")
        self.assertTrue(seen["body"]["stream"])
        self.assertEqual(result["tool_calls"][0]["function"]["name"], "web_search")
        self.assertEqual(json.loads(result["tool_calls"][0]["function"]["arguments"]),
                         {"query": "ferry", "count": 2})

    def test_search_and_fetch_tool_api_paths(self):
        calls = []

        def urlopen(request, timeout=None):
            calls.append((request.full_url, json.loads(request.data.decode("utf-8"))))
            if request.full_url.endswith("/v1/tools/search"):
                return FakeResponse(body=json.dumps({"results": [{"title": "A"}]}).encode())
            return FakeResponse(body=json.dumps({"title": "Page", "content": "Body"}).encode())

        client = DeepSeekClient(api_key="secret")
        with patch("urllib.request.urlopen", side_effect=urlopen):
            results = client.search("ferry times", 4)
            page = client.fetch("https://example.com/page")
        self.assertEqual(results, [{"title": "A"}])
        self.assertEqual(page, {"title": "Page", "content": "Body"})
        self.assertEqual(calls[0], ("https://api.deepseek.com/v1/tools/search",
                                    {"query": "ferry times", "count": 4, "need_content": False}))
        self.assertEqual(calls[1], ("https://api.deepseek.com/v1/tools/fetch",
                                    {"url": "https://example.com/page"}))


if __name__ == "__main__":
    unittest.main()

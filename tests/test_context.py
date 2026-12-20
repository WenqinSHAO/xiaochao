import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from folio.agent import live_reply
from folio.store import Invalid, Store, preview


class ContextTest(unittest.TestCase):
    def test_preview_matches_saved_snapshot_and_rpc(self):
        for mode, target in [("discuss", None), ("discuss", "a"), ("revise", "a")]:
            with self.subTest(mode=mode, target=target), tempfile.TemporaryDirectory() as folder:
                store = Store(Path(folder) / "test.sqlite")
                doc = [{"kind": "p", "id": "a", "text": "渡口 · ferry"},
                       {"kind": "note", "id": "b", "text": "PRIVATE"},
                       {"kind": "p", "id": "c", "text": "NEIGHBOR"}]
                data = dict(mode=mode, target=target, prompt="  What now?  ")
                expected = preview(dict(data, passage=doc[0] if target else None))
                run = store.change(dict(data, op="start", rev=1, doc=doc), "Codex")["run"]
                self.assertEqual(expected, run["modelContext"])
                message = json.loads(expected["input"][0]["text"])
                self.assertEqual(message, {"instruction": "What now?", **(
                    {"target": "a", "paragraph": doc[0]["text"]} if target else {})})
                self.assertNotIn("PRIVATE", json.dumps(expected))
                self.assertNotIn("NEIGHBOR", json.dumps(expected))

                sent = {}
                def rpc(method, params):
                    if method == "account/read":
                        return {"account": True}
                    if method == "thread/start":
                        self.assertEqual(params["cwd"], str(store.root))
                        tools = [t["name"] for t in params["dynamicTools"]]
                        self.assertEqual(tools, [] if mode == "revise" else ["write_artefact"])
                        sent["developerInstructions"] = params["developerInstructions"]
                        return {"thread": {"id": "thread"}}
                    if method == "turn/start":
                        sent.update(input=params["input"], outputSchema=params["outputSchema"])
                        emit({"method": "item/completed", "params": {
                            "threadId": "thread", "turnId": "turn",
                            "item": {"type": "agentMessage", "text": "{}"}}})
                        emit({"method": "turn/completed", "params": {
                            "threadId": "thread", "turn": {"id": "turn", "status": "completed"}}})
                        return {"turn": {"id": "turn"}}
                with patch("folio.agent.CodexRPC") as client:
                    def emit(msg):
                        client.call_args.args[2](msg)
                    client.return_value.request.side_effect = rpc
                    live_reply(run, threading.Event(), lambda _: None, store)
                self.assertEqual(sent, expected)

    def test_approval_request_is_proxied_to_writer(self):
        import time
        with tempfile.TemporaryDirectory() as folder:
            store = Store(Path(folder) / "test.sqlite")
            doc = store.state()["doc"]
            run = store.change(dict(op="start", rev=1, doc=doc, mode="discuss",
                                    prompt="List files"), "Codex")["run"]
            responded = {}
            holder = {}

            def emit(message):
                holder["emit"](message)

            def rpc(method, params):
                if method == "account/read":
                    return {"account": True}
                if method == "thread/start":
                    return {"thread": {"id": "thread"}, "model": "gpt"}
                if method == "turn/start":
                    emit({"id": 7, "method": "item/commandExecution/requestApproval",
                          "params": {"threadId": "thread", "turnId": "turn", "itemId": "i",
                                     "command": "ls -la", "cwd": str(store.root), "startedAtMs": 1}})
                    emit({"method": "item/completed", "params": {
                        "threadId": "thread", "turnId": "turn",
                        "item": {"type": "agentMessage", "text": json.dumps({"answer": "Done"})}}})
                    emit({"method": "turn/completed", "params": {
                        "threadId": "thread", "turn": {"id": "turn", "status": "completed"}}})
                    return {"turn": {"id": "turn"}}

            def responder():
                for _ in range(200):
                    saved = store.state()["runs"][-1]
                    approval = saved.get("approval")
                    if approval:
                        store.decide_approval({"runId": saved["id"], "approvalId": approval["id"],
                                               "decision": "approve"})
                        return
                    time.sleep(.01)

            thread = threading.Thread(target=responder)
            thread.start()
            with patch("folio.agent.CodexRPC") as client:
                def emit(message):
                    client.call_args.args[2](message)
                holder["emit"] = emit
                client.return_value.request.side_effect = rpc
                client.return_value.respond.side_effect = (
                    lambda ident, result=None, error=None: responded.update(
                        id=ident, result=result, error=error))
                result = live_reply(run, threading.Event(), lambda _: None, store)
            thread.join()
            self.assertEqual(result, {"answer": "Done"})
            self.assertEqual(responded["id"], 7)
            self.assertEqual(responded["result"], {"decision": "accept"})
            saved = store.state()["runs"][-1]
            self.assertNotIn("approval", saved)
            self.assertEqual(saved["approvals"][-1]["decision"], "approve")

    def test_assistant_document_focuses_selection_and_keeps_tools_available(self):
        with tempfile.TemporaryDirectory() as folder:
            store = Store(Path(folder) / "test.sqlite")
            doc = [dict(id="h", kind="h1", text="Title"),
                   dict(id="a", kind="p", text="Alpha text."),
                   dict(id="n", kind="note", text="Remember to check the citation.")]
            run = store.change(dict(op="start", rev=1, doc=doc, mode="document", target="a",
                                    selection="Alpha text.", document=True, notes=True,
                                    projectAccess=True, prompt="Help with this"), "Codex")["run"]
            self.assertEqual(run["context"]["focusedBlock"], 2)
            self.assertEqual(run["context"]["selection"], "Alpha text.")
            self.assertEqual(run["context"]["editorialNotes"][0]["text"],
                             "Remember to check the citation.")
            self.assertTrue(run["projectAccess"])
            message = json.loads(run["modelContext"]["input"][0]["text"])
            self.assertEqual(message["selection"], "Alpha text.")
            tools = [tool["name"] for tool in run["modelContext"].get("tools", [])]
            self.assertEqual(tools, [])
            from folio.tools import readers
            names = {tool["name"] for tool in readers(run)}
            self.assertTrue({"search_manuscript", "read_passage", "read_artefact",
                             "list_project", "search_project", "read_image"} <= names)

    def test_preview_cannot_attach_notes_or_omit_revision_target(self):
        note = {"id": "note", "kind": "note", "text": "PRIVATE"}
        for mode in ["discuss", "revise"]:
            with self.assertRaises(Invalid):
                preview(dict(mode=mode, prompt="", target="note", passage=note))
        with self.assertRaises(Invalid):
            preview(dict(mode="revise", prompt="", target=None, passage=None))

    def test_command_is_inline_at_start_middle_and_end(self):
        from folio.store import prepare_request
        doc = [dict(id="unique-id-"+str(i),kind="h1" if i==1 else "h2" if i==8 else "p",
                    text="sentence "+str(i)) for i in range(1,25)]
        doc.insert(1, dict(id="private", kind="note", text="PRIVATE"))
        doc.insert(2, dict(id="empty", kind="p", text=""))
        cmd = dict(id="anchor", kind="note", text="@todo Explain this")
        for index, after, path in [(0,0,[]),(10,8,[1,8]),(26,24,[1,8])]:
            r = prepare_request(dict(mode="command", shortcut="todo", commandId="anchor",
                                     prompt="Explain this"), doc[:index]+[cmd]+doc[index:])
            c = r["modelContext"]
            message = json.loads(c["input"][0]["text"])
            self.assertEqual(message["coverage"], "whole")
            self.assertEqual(message["totalBlocks"], 24)
            self.assertEqual(message["afterBlock"], after)
            self.assertEqual(message["sectionPath"], path)
            self.assertEqual(message["blocks"][after], {"kind":"here"})
            self.assertEqual(len(message["blocks"]),25)
            for hidden in ["PRIVATE", "unique-id-", "anchor"]:
                self.assertNotIn(hidden, json.dumps(c))
            self.assertNotIn("read", c["outputSchema"]["properties"]["operation"]["enum"])

    def test_large_paragraph_keeps_nearest_text_and_stays_read_only(self):
        from folio.store import prepare_request
        from folio.context import passage, manuscript
        doc = [dict(id="a",kind="p",text="X"*12001+"above"),
               dict(id="cmd",kind="note",text="@now Help"),
               dict(id="b",kind="p",text="below"+"Y"*13000)]
        r = prepare_request(dict(mode="command",shortcut="now",commandId="cmd",prompt="Help"),doc)
        ctx = r["context"]
        self.assertEqual(ctx["coverage"], "partial")
        self.assertTrue(ctx["blocks"][0]["text"].endswith("above"))
        self.assertTrue(ctx["blocks"][1]["text"].startswith("below"))
        self.assertNotIn("replace",r["modelContext"]["outputSchema"]["properties"]["operation"]["enum"])
        read = passage(manuscript(doc), 2, 500)
        self.assertEqual(read["blocks"][0]["offset"],500)

    def test_four_heading_levels(self):
        from folio.context import heading_path, find_blocks, manuscript
        from folio import edits
        from folio.store import validate
        doc = [dict(id="a", kind="h1", text="One"),
               dict(id="b", kind="h2", text="Two"),
               dict(id="c", kind="h3", text="Three"),
               dict(id="d", kind="h4", text="Four"),
               dict(id="e", kind="p", text="Body"),
               dict(id="f", kind="h2", text="Back")]
        validate(doc)
        blocks = manuscript(doc)
        self.assertEqual(heading_path(blocks, 5), [1, 2, 3, 4])
        self.assertEqual(heading_path(blocks, 6), [1, 6])
        self.assertEqual([h["n"] for h in find_blocks(blocks, 1)["results"]], [1, 2, 3, 4, 6])
        self.assertIn("h3", edits.KINDS)
        self.assertIn("h4", edits.KINDS)

    def test_outline_pagination_and_lookup_limit(self):
        from folio.context import find_blocks, command_context, manuscript
        doc = [dict(id=str(n),kind="h2",text="Heading "+str(n)+"x"*200) for n in range(240)]
        cmd = dict(id="cmd",kind="note",text="@now Help")
        doc.insert(125,cmd)
        ctx = command_context(doc,cmd,"Help")
        self.assertEqual(ctx["afterBlock"],125)
        self.assertEqual(ctx["sectionPath"],[125])
        self.assertLessEqual(len(ctx["outline"]),16)
        page = find_blocks(manuscript(doc), 1)
        self.assertEqual(page["next"], 21)
        page = find_blocks(manuscript(doc), page["next"])
        self.assertEqual(page["results"][0]["n"], 21)
        with self.assertRaises(ValueError):
            find_blocks(manuscript(doc), 241)

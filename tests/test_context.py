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
        from folio.context import navigate
        doc = [dict(id="a",kind="p",text="X"*12001+"above"),
               dict(id="cmd",kind="note",text="@now Help"),
               dict(id="b",kind="p",text="below"+"Y"*13000)]
        r = prepare_request(dict(mode="command",shortcut="now",commandId="cmd",prompt="Help"),doc)
        ctx = r["context"]
        self.assertEqual(ctx["coverage"], "partial")
        self.assertTrue(ctx["blocks"][0]["text"].endswith("above"))
        self.assertTrue(ctx["blocks"][1]["text"].startswith("below"))
        self.assertNotIn("replace",r["modelContext"]["outputSchema"]["properties"]["operation"]["enum"])
        read = navigate(doc,ctx,dict(operation="read",target="2",text="500"))
        self.assertEqual(read["blocks"][1]["offset"],500)

    def test_outline_pagination_and_lookup_limit(self):
        from folio.context import navigate, command_context
        doc = [dict(id=str(n),kind="h2",text="Heading "+str(n)+"x"*200) for n in range(240)]
        cmd = dict(id="cmd",kind="note",text="@now Help")
        doc.insert(125,cmd)
        ctx = command_context(doc,cmd,"Help")
        self.assertEqual(ctx["afterBlock"],125)
        self.assertEqual(ctx["sectionPath"],[125])
        self.assertLessEqual(len(ctx["outline"]),16)
        page = navigate(doc, ctx, dict(operation="outline",target="",text=""))
        self.assertEqual(page["navigation"][0]["next"],21)
        page = navigate(doc, page, dict(operation="outline",target="21",text=""))
        self.assertEqual(page["navigation"][1]["results"][0]["n"],21)
        with self.assertRaises(ValueError):
            navigate(doc, page, dict(operation="read",target="40",text=""))

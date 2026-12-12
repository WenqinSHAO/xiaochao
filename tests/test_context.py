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
                    live_reply(run, threading.Event(), lambda _: None)
                self.assertEqual(sent, expected)

    def test_preview_cannot_attach_notes_or_omit_revision_target(self):
        note = {"id": "note", "kind": "note", "text": "PRIVATE"}
        for mode in ["discuss", "revise"]:
            with self.assertRaises(Invalid):
                preview(dict(mode=mode, prompt="", target="note", passage=note))
        with self.assertRaises(Invalid):
            preview(dict(mode="revise", prompt="", target=None, passage=None))

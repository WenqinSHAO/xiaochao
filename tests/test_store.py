import copy
import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from folio.store import Invalid, Store
from folio.agent import model_input


class Integrity(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = Store(Path(tmp.name) / "test.sqlite")
        self.doc = [{"id": k, "kind": "p", "text": "same"} for k in "ab"]
        self.change("save")
        self.run_id = self.change("start", target="a", mode="revise", prompt="Shorten")["run"]["id"]
        self.result = {"operation": "replace", "target": "a", "text": "proposal"}

    def change(self, op, **extra):
        data = dict(op=op, rev=self.store.state()["rev"], doc=self.doc, id=getattr(self,"run_id",None))
        return self.store.change(dict(data, **extra), "Test adapter")

    def test_merge_and_replay(self):
        self.doc[1]["text"] = "human"
        self.store.update(self.run_id, result=self.result)
        self.change("accept", text="adjusted")
        state = self.store.state(True)
        r = state["runs"][0]
        self.assertEqual((r["baseRev"], r["revision"], r["proposal"], r["final"]), (2,4,"proposal","adjusted"))
        self.assertEqual([b["text"] for b in state["doc"]], ["adjusted","human"])
        self.assertEqual(state["history"][0]["parent"], 3)
        self.change("save", action="Undo")
        self.assertEqual(Store(self.store.path).state()["doc"], self.doc)

    def test_accept_twice(self):
        self.store.update(self.run_id, result=self.result)
        with ThreadPoolExecutor(2) as pool:
            receipts = list(pool.map(lambda _: self.change("accept", rev=2, text="proposal"), range(2)))
        self.assertEqual(sum(bool(x.get("duplicate")) for x in receipts), 1)
        self.assertEqual(self.store.state()["rev"],3)

    def test_deleted_before_reply(self):
        self.doc.pop(0)
        self.change("save")
        self.store.update(self.run_id, result=self.result)
        self.assertEqual(self.change("accept", text="bad")["run"]["status"],"conflict")
        self.assertEqual(self.store.state()["doc"],self.doc)

    def test_overlap_at_click(self):
        self.store.update(self.run_id, result=self.result)
        self.doc[0]["text"]="mine"
        r = self.change("accept", text="bad")["run"]
        self.assertEqual(r["status"],"conflict")
        self.assertEqual(self.store.state()["doc"],self.doc)
        self.change("reject")
        self.assertEqual(self.store.state()["rev"],3)

    def test_invalid_operation(self):
        for result in (dict(self.result,target="b"), dict(self.result,doc=self.doc),
                       dict(self.result,operation="replaceAll"), dict(self.result,text="a\nb")):
            with self.assertRaises(Invalid):
                self.store.update(self.run_id,result=result)
        self.assertEqual(self.store.state()["doc"],self.doc)

    def test_cancel_and_late_reply(self):
        self.change("cancel")
        self.store.update(self.run_id,result=self.result)
        self.change("accept",text="bad")
        self.assertEqual(self.store.state()["rev"],2)
        self.assertEqual(self.store.state()["runs"][0]["status"],"cancelled")

    def test_discuss(self):
        self.change("cancel")
        self.run_id = self.change("start",target="a",mode="discuss",prompt="why")["run"]["id"]
        with self.assertRaises(Invalid):
            self.store.update(self.run_id,result=self.result)
        self.store.update(self.run_id,result={"answer":"OK"})
        self.change("accept",text="bad")
        self.assertEqual(self.store.state()["rev"],2)

    def test_discuss_without_passage(self):
        self.change("cancel")
        with self.assertRaises(Invalid):
            self.change("start", target=None, mode="revise", prompt="shorten")
        run = self.change("start", target=None, mode="discuss", prompt="why")["run"]
        self.assertIsNone(run["base"])
        self.assertEqual(run["context"], {})
        self.assertEqual(json.loads(model_input(run)), {"instruction": "why"})
        self.store.update(run["id"], result={"answer": "OK"})
        self.assertEqual(self.store.state()["rev"], 2)

    def test_stale_and_duplicate_blocks(self):
        with self.assertRaises(Invalid):
            self.change("save",rev=1)
        self.doc.append(copy.deepcopy(self.doc[0]))
        with self.assertRaises(Invalid):
            self.change("save")
        self.assertEqual(self.store.state()["rev"],2)

    def test_restart(self):
        state=Store(self.store.path).state()
        self.assertEqual(state["runs"][0]["status"],"interrupted")
        self.assertEqual(state["doc"],self.doc)

    def test_stop_racing_completion(self):
        self.store.update(self.run_id, result=self.result)
        self.change("cancel")
        self.assertEqual(self.store.state()["runs"][0]["status"], "cancelled")
        self.assertEqual(self.store.state()["rev"], 2)

    def test_missing_codex_does_not_disable_saving(self):
        from unittest.mock import patch
        from threading import Event
        from folio.agent import Agent
        run = self.store.state()["runs"][0]
        with patch("folio.agent.CodexRPC", side_effect=FileNotFoundError):
            Agent(self.store)._work(run, Event())
        self.assertEqual(self.store.state()["runs"][0]["status"], "failed")
        self.doc[0]["text"] = "Writing offline"
        self.change("save")
        self.assertEqual(Store(self.store.path).state(True)["history"][0]["doc"], self.doc)

    def test_todo_keeps_original_context_and_requires_explicit_dispatch(self):
        item = self.change("queue", mode="discuss", shortcut="todo", target="b", prompt="Explain")["run"]
        self.assertEqual(item["status"], "queued")
        with self.assertRaises(Invalid):
            self.change("run-task", id=item["id"])
        self.change("cancel")
        self.doc[1]["text"] = "changed"
        self.change("save")
        self.store = Store(self.store.path)
        self.assertEqual(self.store.state()["runs"][-1], item)
        started = self.change("run-task", id=item["id"])["run"]
        self.assertEqual(started["status"], "working")
        self.assertEqual(started["modelContext"], item["modelContext"])
        self.assertEqual((started["baseRev"], started["dispatchRev"]), (2, 3))
        self.store.update(item["id"], result={"answer":"OK"})
        with self.assertRaises(Invalid):
            self.change("run-task", id=item["id"])
        self.assertEqual(self.store.state()["rev"], 3)

    def test_shortcuts_never_grant_writes(self):
        self.change("cancel")
        for op, shortcut in (("start", "now"), ("queue", "todo")):
            with self.assertRaises(Invalid):
                self.change(op, mode="revise", shortcut=shortcut, target="a", prompt="Edit")
        item = self.change("queue", mode="discuss", shortcut="todo", target=None, prompt="Plan")["run"]
        self.change("dismiss", id=item["id"])
        with self.assertRaises(Invalid):
            self.change("run-task", id=item["id"])
        self.assertEqual(self.store.state()["runs"][-1]["status"], "dismissed")
        self.assertEqual(self.store.state()["rev"], 2)

    def command(self, shortcut="now", detached=False):
        self.change("cancel")
        self.doc.extend([dict(id="cmd", kind="note", text="@"+shortcut+" Make it crisp"),
                         dict(id="next", kind="p", text="")])
        run = self.change("queue" if shortcut == "todo" else "start", mode="command",
                          shortcut=shortcut, commandId="cmd", detached=detached,
                          prompt="Make it crisp")["run"]
        self.run_id = run["id"]
        return run

    def test_insert_only_after_command(self):
        r = self.command()
        self.assertIsNone(r["target"])
        with self.assertRaises(Invalid):
            self.store.update(self.run_id, result=dict(operation="replace",target="cmd",text="bad"))
        self.store.update(self.run_id, result=dict(operation="insert",target="cmd",text="new"))
        self.doc[-1]["text"] = "still typing"
        with self.assertRaises(Invalid):
            self.change("accept", text="different", automatic=True)
        self.change("accept", text="new", automatic=True)
        state = self.store.state()
        self.assertEqual([b["text"] for b in state["doc"]][-3:],
                         ["@now Make it crisp","new","still typing"])
        self.assertTrue(state["runs"][-1]["automatic"])
        self.assertEqual(state["doc"][-2]["id"],state["runs"][-1]["insertId"])

    def test_edited_command_blocks_insertion(self):
        self.command()
        self.store.update(self.run_id, result=dict(operation="insert",target="cmd",text="new"))
        self.doc[-2]["text"]="Changed my mind"
        self.assertEqual(self.change("accept",text="new",automatic=True)["run"]["status"],"conflict")
        self.assertEqual(self.store.state()["doc"],self.doc)

    def test_revise_above_needs_manual_acceptance(self):
        self.command()
        self.store.update(self.run_id, result=dict(operation="replace",target="b",text="new"))
        with self.assertRaises(Invalid):
            self.change("accept",text="new",automatic=True)
        self.assertEqual(self.store.state()["doc"], self.doc)
        self.change("accept",text="new")
        self.assertEqual(self.store.state()["doc"][1]["text"], "new")

    def test_command_chooses_one_supplied_block_by_id(self):
        self.command()
        self.doc[1]["text"] = "unrelated edit"
        self.change("save")
        self.store.update(self.run_id, result=dict(operation="replace", target="a", text="new"))
        r = self.change("accept", text="new")["run"]
        self.assertEqual((r["target"], r["base"]["text"]), ("a", "same"))
        self.assertEqual([b["text"] for b in self.store.state()["doc"][:2]], ["new", "unrelated edit"])

    def test_command_bounded_scope_and_forward_target(self):
        self.doc.extend(dict(id="p"+str(i), kind="p", text="无关") for i in range(20))
        self.doc[3]["text"] = "夜间的渡口"
        self.doc.extend([dict(id="private", kind="note", text="渡口 PRIVATE"),
                         dict(id="cmd", kind="note", text="@now 改写渡口的描写"),
                         dict(id="below", kind="p", text="The ferry."),
                         dict(id="long", kind="p", text="渡口"*7000)])
        self.change("cancel")
        r = self.change("start", mode="command", shortcut="now", commandId="cmd",
                        prompt="改写渡口的描写")["run"]
        scope = json.loads(r["modelContext"]["input"][0]["text"])
        ids = [b["id"] for b in scope["blocks"]]
        self.assertIn("p1", ids)
        self.assertIn("below", ids)
        self.assertLessEqual(len(ids), 8)
        self.assertLessEqual(sum(len(b["text"]) for b in scope["blocks"]), 12000)
        self.assertNotIn("PRIVATE", json.dumps(r["modelContext"]))
        for target in ["cmd", "private", "long", "p10", "absent"]:
            with self.assertRaises(Invalid):
                self.store.update(r["id"], result=dict(operation="replace",target=target,text="bad"))
        self.store.update(r["id"], result=dict(operation="insert",target="below",text="new"))
        with self.assertRaises(Invalid):
            self.change("accept", id=r["id"], text="new", automatic=True)
        self.change("accept", id=r["id"], text="new")
        self.assertEqual(self.store.state()["doc"][-2]["text"], "new")

    def test_detached_command_and_answer(self):
        r = self.command(detached=True)
        self.assertEqual(r["context"]["blocks"], [])
        self.assertNotIn("same", json.dumps(r["modelContext"]))
        for op in ("answer", "replace", "insert"):
            with self.assertRaises(Invalid):
                self.store.update(self.run_id, result=dict(operation=op,target="a",text="bad"))
        self.store.update(self.run_id, result=dict(operation="answer",target="",text="Which passage?"))
        self.assertEqual(self.store.state()["runs"][-1]["status"], "answered")
        self.assertEqual(self.store.state()["doc"], self.doc)

    def test_queued_command_conflicts_on_changed_target(self):
        r = self.command("todo")
        self.doc[0]["text"] = "changed before dispatch"
        started = self.change("run-task")["run"]
        self.assertEqual(started["modelContext"], r["modelContext"])
        self.store.update(self.run_id, result=dict(operation="replace", target="a", text="new"))
        self.assertEqual(self.change("accept", text="new")["run"]["status"], "conflict")
        self.assertEqual(self.store.state()["doc"], self.doc)

    def test_command_target_deleted_while_working(self):
        self.command()
        self.doc.pop(0)
        self.change("save")
        self.store.update(self.run_id, result=dict(operation="replace", target="a", text="new"))
        self.assertEqual(self.store.state()["runs"][-1]["status"], "conflict")

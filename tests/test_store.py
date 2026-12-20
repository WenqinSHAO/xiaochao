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

    def test_locked_target_cannot_be_deleted(self):
        original = copy.deepcopy(self.doc)
        self.doc.pop(0)
        with self.assertRaises(Invalid):
            self.change("save")
        self.assertEqual(self.store.state()["doc"], original)
        self.doc[:] = original
        self.change("cancel")
        self.doc.pop(0)
        self.change("save")
        self.assertEqual([b["id"] for b in self.store.state()["doc"]], ["b"])

    def test_locked_target_cannot_be_edited_at_click(self):
        self.store.update(self.run_id, result=self.result)
        original = copy.deepcopy(self.doc)
        self.doc[0]["text"]="mine"
        with self.assertRaises(Invalid):
            self.change("accept", text="bad")
        self.assertEqual(self.store.state()["doc"], original)
        self.doc[:] = original
        self.change("reject")
        self.assertEqual(self.store.state()["doc"], original)
        self.assertEqual(self.store.state()["runs"][0]["status"], "rejected")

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
        self.store.update(self.run_id, result=dict(operation="insert",target="here",text="new"))
        self.doc[-1]["text"] = "still typing"
        self.change("save")
        with self.assertRaises(Invalid):
            self.change("accept", text="different", automatic=True)
        with self.assertRaises(Invalid):
            self.change("accept", text="new", automatic=True)
        self.assertEqual(self.store.state()["doc"], self.doc)
        self.change("accept", text="new")
        state = self.store.state()
        self.assertEqual([b["text"] for b in state["doc"]][-3:],
                         ["@now Make it crisp","new","still typing"])
        self.assertFalse(state["runs"][-1].get("automatic"))
        self.assertEqual(state["doc"][-2]["id"],state["runs"][-1]["insertId"])

    def test_insert_may_repeat_anchor_text_and_feedback_is_empty_original(self):
        self.command()
        self.store.update(self.run_id, result=dict(operation="insert", target="1", text="same"))
        self.assertEqual(self.store.state()["runs"][-1]["status"], "ready")
        fb = self.change("feedback", id=self.run_id, prompt="Why?")["run"]
        message = json.loads(fb["discussion"][-1]["modelContext"]["input"][0]["text"])
        self.assertEqual(message["operation"], "insert")
        self.assertEqual(message["original"], "")
        self.change("cancel", id=self.run_id)
        self.change("accept", text="same")
        state = self.store.state()
        self.assertEqual(state["doc"][1], dict(id=state["runs"][-1]["insertId"], kind="p", text="same"))
        self.assertEqual(state["doc"][0]["text"], "same")

    def test_locked_command_anchor_cannot_be_edited(self):
        self.command()
        self.store.update(self.run_id, result=dict(operation="insert",target="here",text="new"))
        original = copy.deepcopy(self.doc)
        self.doc[-2]["text"]="Changed my mind"
        with self.assertRaises(Invalid):
            self.change("accept", text="new")
        self.assertEqual(self.store.state()["doc"], original)

    def test_revise_above_needs_manual_acceptance(self):
        self.command()
        self.store.update(self.run_id, result=dict(operation="replace",target="2",text="new"))
        with self.assertRaises(Invalid):
            self.change("accept",text="new",automatic=True)
        self.assertEqual(self.store.state()["doc"], self.doc)
        self.change("accept",text="new")
        self.assertEqual(self.store.state()["doc"][1]["text"], "new")

    def test_command_chooses_one_supplied_block_by_id(self):
        self.command()
        self.doc[1]["text"] = "unrelated edit"
        self.change("save")
        self.store.update(self.run_id, result=dict(operation="replace", target="1", text="new"))
        r = self.change("accept", text="new")["run"]
        self.assertEqual((r["target"], r["base"]["text"]), ("a", "same"))
        self.assertEqual([b["text"] for b in self.store.state()["doc"][:2]], ["new", "unrelated edit"])

    def test_command_bounded_scope_and_forward_target(self):
        self.doc.extend(dict(id="p"+str(i), kind="p", text="无关"*60) for i in range(200))
        self.doc[3]["text"] = "夜间的渡口"
        self.doc.extend([dict(id="private", kind="note", text="渡口 PRIVATE"),
                         dict(id="cmd", kind="note", text="@now 改写渡口的描写"),
                         dict(id="below", kind="p", text="The ferry."),
                         dict(id="long", kind="p", text="渡口"*7000)])
        self.change("cancel")
        r = self.change("start", mode="command", shortcut="now", commandId="cmd",
                        prompt="改写渡口的描写")["run"]
        scope = json.loads(r["modelContext"]["input"][0]["text"])
        ids = [b["id"] for b in r["context"]["blocks"]]
        self.assertIn("p1", ids)
        self.assertIn("below", ids)
        self.assertEqual(scope["coverage"], "partial")
        self.assertNotIn("PRIVATE", json.dumps(r["modelContext"]))
        self.assertNotIn("p1", json.dumps(r["modelContext"]))
        for target in ["here", "private", "204", "13", "absent", "below"]:
            with self.assertRaises(Invalid):
                self.store.update(r["id"], result=dict(operation="replace",target=target,text="bad"))
        self.store.update(r["id"], result=dict(operation="insert",target="203",text="new"))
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
        self.store.update(self.run_id, result=dict(operation="replace", target="1", text="new"))
        self.assertEqual(self.change("accept", text="new")["run"]["status"], "conflict")
        self.assertEqual(self.store.state()["doc"], self.doc)

    def test_command_target_deleted_while_working(self):
        self.command()
        self.doc.pop(0)
        self.change("save")
        self.store.update(self.run_id, result=dict(operation="replace", target="1", text="new"))
        self.assertEqual(self.store.state()["runs"][-1]["status"], "conflict")

    def test_search_then_read_original_revision(self):
        from unittest.mock import patch
        from threading import Event
        from folio.agent import Agent
        self.doc.extend(dict(id="p"+str(i), kind="p", text="unrelated "*25) for i in range(240))
        self.doc.insert(39, dict(id="secret", kind="note", text="PRIVATE"))
        self.doc[40]["text"] = "Long passage " + "x"*100 + " end"
        r = self.command()
        number = "40"
        self.assertNotIn("PRIVATE", json.dumps(r["modelContext"]))
        self.assertNotIn("Long passage", json.dumps(r["modelContext"]))
        with self.assertRaises(Invalid):
            self.store.read_tool(self.run_id, "read_passage", dict(number=999, offset=0))
        self.doc[40]["text"] = "Human edit during lookup"
        self.change("save")
        reply = dict(operation="replace", target=number, text="short", evidence=[40])
        def turn(run, stop, record, store):
            result = store.read_tool(run["id"], "search_manuscript", dict(query="long passage", start=1))
            self.assertEqual(result["results"][0]["n"], 40)
            with self.assertRaises(Invalid):
                store.update(run["id"], result=reply)
            result = store.read_tool(run["id"], "read_passage", dict(number=40, offset=0))
            self.assertIn("Long passage", str(result))
            return reply
        with patch("folio.agent.live_reply", side_effect=turn) as rpc:
            Agent(self.store)._work(r, Event())
            self.assertEqual(rpc.call_count, 1)
        saved = self.store.state()["runs"][-1]
        self.assertEqual(saved["modelContext"], r["modelContext"])
        self.assertNotIn("read", saved["modelContext"]["outputSchema"]["properties"]["operation"]["enum"])
        self.assertNotIn("PRIVATE", str(saved["reads"]))
        self.assertNotIn("Human edit", str(saved["reads"]))
        self.assertEqual(saved["status"], "conflict")
        self.assertEqual(saved["evidence"], [40])
        self.assertEqual(saved["requestMode"], "command")

    def test_todo_and_note_insertions_require_review(self):
        self.command("todo")
        self.change("run-task")
        proposal = dict(operation="insert", target="here", text="new")
        self.store.update(self.run_id, result=proposal)
        with self.assertRaises(Invalid):
            self.change("accept", text="new", automatic=True)
        self.change("reject")
        self.doc[-2]["text"] = "Add another example."
        note = self.change("start", mode="command", shortcut="note", commandId="cmd",
                           prompt="Add another example.")["run"]
        self.run_id = note["id"]
        self.store.update(self.run_id, result=proposal)
        with self.assertRaises(Invalid):
            self.change("accept", text="new", automatic=True)
        self.assertEqual(self.store.state()["doc"], self.doc)
        self.change("accept", text="new")
        self.assertEqual(self.store.state()["doc"][-2]["text"], "new")

    def test_follow_up_only_carries_its_own_exchange(self):
        r = self.command()
        self.store.update(self.run_id, result=dict(operation="answer", target="", text="First or second?"))
        self.doc.append(dict(id="other", kind="note", text="@now PRIVATE"))
        with self.assertRaises(Invalid):
            self.change("start", mode="command", shortcut="now", commandId="other",
                        parentId=r["id"], prompt="Second")
        reply = self.change("start", mode="command", shortcut="now", commandId="cmd",
                            parentId=r["id"], prompt="Second")["run"]
        self.assertEqual(reply["context"]["exchange"], [
            dict(instruction=r["prompt"], answer="First or second?")])
        self.assertNotIn("PRIVATE", json.dumps(reply["modelContext"]))

    def test_number_maps_to_same_block_after_reordering(self):
        r = self.command("todo")
        self.doc.insert(0, dict(kind="h2", id="new", text="New heading"))
        self.change("run-task")
        self.store.update(r["id"], result=dict(operation="replace", target="2", text="revised"))
        self.change("accept", text="revised")
        self.assertEqual(self.store.state()["doc"][2], dict(id="b",kind="p",text="revised"))

    def test_search_result_is_not_yet_a_target(self):
        self.doc.extend(dict(id="p"+str(i),kind="p",text="passage "*30) for i in range(150))
        self.doc[21]["text"] = "One distant passage"
        self.command()
        expanded = self.store.read_tool(self.run_id,"search_manuscript",dict(start=1,query="distant"))
        self.assertEqual(expanded["results"][0]["n"],22)
        with self.assertRaises(Invalid):
            self.store.update(self.run_id,result=dict(operation="replace",target="22",text="new"))
        self.change("cancel")
        with self.assertRaises(Invalid):
            self.store.read_tool(self.run_id,"read_passage",dict(number=22,offset=0))

    def stale_support(self, changed, before):
        self.command()

        def edit():
            self.doc[changed]["text"] = "later"
            self.change("save")

        if before:
            edit()
        self.store.update(self.run_id, result=dict(operation="insert", target="here", text="new", evidence=[1]))
        if not before:
            edit()
        self.assertTrue(self.store.state()["runs"][-1]["staleEvidence"])
        with self.assertRaises(Invalid):
            self.change("accept", text="new", automatic=True)
        self.change("accept", text="new")
        self.assertEqual(self.store.state()["doc"][changed]["text"], "later")

    def test_previous_paragraph_changed_before_reply(self):
        self.stale_support(changed=1, before=True)

    def test_cited_paragraph_changed_after_reply(self):
        self.stale_support(changed=0, before=False)

    def test_pending_proposals_lock_only_their_scoped_blocks(self):
        with tempfile.TemporaryDirectory() as folder:
            store = Store(Path(folder) / "test.sqlite")
            doc = [dict(id="a", kind="p", text="Alpha."),
                   dict(id="b", kind="p", text="Beta."),
                   dict(id="c", kind="p", text="Gamma.")]

            def change(op, **extra):
                return store.change(dict(op=op, rev=store.state()["rev"], doc=doc, **extra),
                                    "Test")

            def start_revise(target, prompt="Revise"):
                return change("start", mode="revise", target=target, prompt=prompt)["run"]

            first = start_revise("a")
            with self.assertRaises(Invalid):
                start_revise("b", "While working")
            store.update(first["id"], result=dict(operation="replace", target="a", text="One."))
            self.assertEqual(store.state()["runs"][-1]["status"], "ready")
            # A pending review does not block a turn on a different paragraph.
            second = start_revise("b")
            store.update(second["id"], result=dict(operation="replace", target="b", text="Two."))
            self.assertEqual([r["status"] for r in store.state()["runs"]], ["ready", "ready"])
            for mode, target in [("revise", "a"), ("revise", "b")]:
                with self.assertRaises(Invalid):
                    change("start", mode=mode, target=target, prompt="Blocked")
            detached = change("start", mode="discuss", target="a", prompt="Question")["run"]
            store.update(detached["id"], result={"answer": "Answer"})
            review = change("start", mode="document", target="a", prompt="Revise elsewhere")["run"]
            self.assertEqual(len(review["context"]["pendingProposals"]), 2)
            self.assertEqual(review["context"]["pendingProposals"][0]["changes"][0]["proposed"], "One.")
            store.read_tool(review["id"], "read_passage", dict(number=1, offset=0))
            with self.assertRaises(Invalid):
                store.read_tool(review["id"], "mark_edit_scope", dict(blocks=[1]))
            with self.assertRaises(Invalid):
                store.update(review["id"], result=dict(answer="Conflict", changes=[
                    dict(operation="replace", target=2, kind="p", text="Wrong.")]))
            store.update(review["id"], result=dict(answer="Elsewhere", changes=[
                dict(operation="replace", target=3, kind="p", text="Three.")]))
            change("reject", id=review["id"])
            change("accept", id=first["id"], text="One.")
            doc[0]["text"] = "One."
            self.assertEqual(store.state()["runs"][0]["status"], "accepted")
            self.assertEqual(store.state()["runs"][1]["status"], "ready")
            with self.assertRaises(Invalid):
                start_revise("b", "Still locked")
            change("reject", id=second["id"])
            third = start_revise("b", "After release")
            self.assertEqual(third["status"], "working")

    def test_command_and_document_scope_locks(self):
        with tempfile.TemporaryDirectory() as folder:
            store = Store(Path(folder) / "test.sqlite")
            doc = [dict(id="a", kind="p", text="Alpha."),
                   dict(id="b", kind="p", text="Beta."),
                   dict(id="cmd", kind="note", text="@now Rewrite this")]

            def change(op, **extra):
                return store.change(dict(op=op, rev=store.state()["rev"], doc=doc, **extra),
                                    "Test")

            command = change("start", mode="command", shortcut="now", commandId="cmd",
                             prompt="Rewrite this")["run"]
            store.update(command["id"], result=dict(operation="replace", target="1", text="New."))
            ready = store.state()["runs"][-1]
            self.assertEqual(ready["status"], "ready")
            with self.assertRaises(Invalid):
                change("start", mode="revise", target="a", prompt="Conflict")
            other = change("start", mode="revise", target="b", prompt="Elsewhere")["run"]
            store.update(other["id"], result=dict(operation="replace", target="b", text="Changed."))
            change("reject", id=command["id"])
            change("cancel", id=other["id"])
            # Document review locks every proposed target and excludes other requests.
            review = change("start", mode="document", prompt="Outline")["run"]
            store.update(review["id"], result=dict(answer="Plan", changes=[
                dict(operation="replace", target=1, kind="p", text="Revised.")]))
            self.assertEqual(store.state()["runs"][-1]["status"], "ready")
            with self.assertRaises(Invalid):
                change("start", mode="revise", target="a", prompt="Blocked")
            target_b = change("start", mode="revise", target="b", prompt="Allowed")
            self.assertEqual(target_b["run"]["status"], "working")

    def test_command_scope_and_result_cannot_overlap_a_lock(self):
        with tempfile.TemporaryDirectory() as folder:
            store = Store(Path(folder) / "test.sqlite")
            doc = [dict(id="a", kind="p", text="Alpha."),
                   dict(id="b", kind="p", text="Beta."),
                   dict(id="cmd", kind="note", text="@now Revise"),
                   dict(id="next", kind="p", text="")]
            revise = store.change(dict(op="start", rev=1, doc=doc, mode="revise",
                                       target="a", prompt="Revise"), "Test")["run"]
            store.update(revise["id"], result=dict(operation="replace", target="a",
                                                   text="New alpha."))
            command = store.change(dict(op="start", rev=store.state()["rev"], doc=doc,
                                        mode="command", shortcut="now", commandId="cmd",
                                        prompt="Revise"), "Test")["run"]
            with self.assertRaises(Invalid):
                store.read_tool(command["id"], "mark_edit_scope", {"blocks": [1]})
            with self.assertRaises(Invalid):
                store.update(command["id"], result=dict(operation="replace", target="1",
                                                        text="Conflicting."))
            self.assertEqual(store.state()["doc"], doc)

    def test_command_changes_review_and_partial_apply(self):
        with tempfile.TemporaryDirectory() as folder:
            store = Store(Path(folder) / "test.sqlite")
            doc = [dict(id="h", kind="h2", text="1. Section"),
                   dict(id="a", kind="p", text="Intro."),
                   dict(id="b", kind="bullet", text="First."),
                   dict(id="c", kind="bullet", text="Second."),
                   dict(id="cmd", kind="note", text="@now Rewrite section 1"),
                   dict(id="next", kind="p", text="")]
            run = store.change(dict(op="start", rev=1, doc=doc, mode="command", shortcut="now",
                                    commandId="cmd", prompt="Rewrite section 1"), "Test")["run"]
            result = dict(operation="changes", text="Reworded the section.", evidence=[1, 2],
                          changes=[
                              dict(operation="replace", target="1", kind="h2", text="New heading"),
                              dict(operation="replace", target="2", kind="p", text="New intro."),
                              dict(operation="delete", target="4", kind="bullet", text=""),
                              dict(operation="insert", target="here", kind="p", text="New closing."),
                          ])
            store.update(run["id"], result=result)
            ready = store.state()["runs"][-1]
            self.assertEqual((ready["status"], ready["mode"], len(ready["changes"])),
                             ("ready", "revise", 4))
            self.assertEqual(ready["changes"][3]["base"]["id"], "cmd")
            # All proposed targets are locked read-only.
            changed = copy.deepcopy(doc)
            changed[0]["text"] = "Mine"
            with self.assertRaises(Invalid):
                store.change(dict(op="save", rev=1, doc=changed), "Test")
            store.change(dict(op="accept", id=run["id"], selected=[0, 2, 3],
                              rev=store.state()["rev"], doc=doc), "Test")
            saved = store.state()
            self.assertEqual(saved["runs"][-1]["status"], "adjusted")
            self.assertEqual(saved["runs"][-1]["selected"], [0, 2, 3])
            self.assertEqual([(b["id"], b["kind"], b["text"]) for b in saved["doc"]], [
                ("h", "h2", "New heading"),
                ("a", "p", "Intro."),
                ("b", "bullet", "First."),
                ("cmd", "note", "@now Rewrite section 1"),
                (saved["runs"][-1]["changes"][3]["after"]["id"], "p", "New closing."),
                ("next", "p", ""),
            ])

    def test_legacy_task_keeps_frozen_excerpts(self):
        from folio.store import put
        r = self.command("todo")
        r.pop("requestMode")
        r["context"] = dict(blocks=[dict(self.doc[0], number=1)], here="cmd", afterBlock=2,
                            index=[dict(number=2, kind="p", preview="same")])
        with self.store.transaction() as db:
            put(db, r)
        self.doc[1]["text"] = "Human edit"
        launched = self.change("run-task")["run"]
        self.assertEqual(launched["context"]["coverage"], "partial")
        self.assertEqual(launched["requestMode"], "command")
        found = self.store.read_tool(r["id"], "read_passage", dict(number=2, offset=0))
        self.assertEqual(found["blocks"][1]["text"], "same")
        self.store.update(self.run_id, result=dict(operation="replace", target="2", text="new"))
        self.assertEqual(self.store.state()["runs"][-1]["status"], "conflict")

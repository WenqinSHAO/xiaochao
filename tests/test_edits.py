import copy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from folio import media, project
from folio.store import Invalid, Store
from folio.tools import readers


class WritingTests(TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.store = Store(self.root / "test.sqlite")
        self.doc = [dict(id="a", kind="p", text="Before dawn."),
                    dict(id="n", kind="note", text="@todo Explain."),
                    dict(id="b", kind="p", text="The ferry came.")]

    def change(self, op, **args):
        return self.store.change(dict(op=op, rev=self.store.state()["rev"], doc=self.doc, **args),
                                 "Test")["run"]

    def document(self, notes=False):
        return self.change("start", mode="document", prompt="Improve this.", notes=notes)

    def test_scoped_document_review(self):
        self.change("queue", mode="command", shortcut="todo", commandId="n", prompt="Explain.")
        run = self.document()
        self.assertNotIn("@todo", run["modelContext"]["input"][0]["text"])
        self.change("cancel", id=run["id"])
        run = self.document(notes=True)
        key = run["id"]
        payload = json.loads(run["modelContext"]["input"][0]["text"])
        self.assertEqual(payload["editorialNotes"][0]["status"], "queued")
        self.assertEqual(payload["editorialNotes"][0]["afterBlock"], 1)
        self.assertNotIn("here", payload)
        self.store.read_tool(key, "mark_edit_scope", {"blocks": [1, 2]})
        self.assertEqual(self.store.state()["runs"][-1]["focus"], ["a", "b"])
        with self.assertRaises(Invalid):
            self.store.read_tool(key, "mark_edit_scope", {"blocks": [3]})
        replace = dict(operation="replace", kind="p", text="At sunrise.", target=1)
        for changes in [[dict(replace, target=3)], [replace, replace], [dict(replace, text="a\nb")]]:
            with self.assertRaises(Invalid):
                self.store.update(key, result=dict(answer="Test", changes=changes))
        self.store.update(key, result=dict(answer="Review", changes=[
            dict(operation="insert", kind="h1", text="Trip", target=0),
            replace, dict(operation="delete", kind="p", text="", target=2),
            dict(operation="insert", kind="h2", text="Next", target=1)]))
        with self.assertRaises(Invalid):
            self.change("accept", id=key, selected=[0, 0])
        run = self.change("accept", id=key, selected=[0, 2, 3], reason="Keep the opening.")
        self.assertEqual(run["status"], "adjusted")
        after = self.store.state()["doc"]
        self.assertEqual([b["text"] for b in after], ["Trip", "Before dawn.", "Next", "@todo Explain."])
        self.change("save", action="Undo", decisionId=key)
        self.assertTrue(self.store.state()["runs"][-1]["undone"])
        self.doc = after
        self.change("save", action="Redo", decisionId=key)
        run = self.store.state()["runs"][-1]
        self.assertFalse(run["undone"])
        self.assertEqual([item["action"] for item in run["outcomes"]], ["Undo", "Redo"])
        self.assertEqual(run["reason"], "Keep the opening.")

    def test_conflict_after_scope_signal(self):
        key = self.document()["id"]
        self.doc[2]["text"] = "New wording."
        self.change("save")
        self.store.update(key, result=dict(answer="Review", changes=[
            dict(operation="replace", kind="p", text="Different.", target=2)]))
        self.assertEqual(self.store.state()["runs"][-1]["status"], "conflict")
        with self.assertRaises(Invalid):
            self.change("accept", id=key, selected=[0])
        self.assertEqual(self.store.state()["doc"], self.doc)

    def test_selection_is_read_only_context_and_scope_is_replaceable(self):
        key = self.change("start", mode="document", target="a", prompt="Look around")["id"]
        self.doc[0]["text"] = "Changed before any claim"
        self.change("save")
        with self.assertRaises(Invalid):
            self.store.read_tool(key, "mark_edit_scope", dict(blocks=[1]))
        self.store.read_tool(key, "mark_edit_scope", dict(blocks=[2]))
        self.doc[2]["text"] = "Working draft"
        with self.assertRaises(Invalid):
            self.change("save", observedLocks=["b"])
        self.store.read_tool(key, "mark_edit_scope", dict(blocks=[]))
        self.change("save")
        self.store.update(key, result=dict(answer="No changes.", changes=[]))
        self.assertEqual(self.store.state()["doc"], self.doc)

    def test_scope_and_autosave_race_preserves_earlier_typing(self):
        key = self.document()["id"]
        self.doc[0]["text"] = "Already typed"
        self.store.read_tool(key, "mark_edit_scope", dict(blocks=[1, 2]))
        self.change("save", observedLocks=[])
        self.assertEqual(self.store.state()["runs"][0]["focus"], ["b"])
        self.store.update(key, result=dict(answer="Old snapshot", changes=[
            dict(operation="replace", kind="p", target=1, text="Stale")]))
        self.assertEqual(self.store.state()["runs"][0]["status"], "conflict")
        self.change("reject", id=key)
        self.assertEqual(self.store.state()["doc"], self.doc)

    def test_undoing_human_edit_does_not_reverse_matching_decision(self):
        key = self.change("start", mode="revise", target="a", prompt="Shorter")["id"]
        self.store.update(key, result=dict(operation="replace", target="a", text="Dawn."))
        self.change("accept", id=key, text="Dawn.", reason="A private decision.")
        self.change("save")
        self.doc[0]["text"] = "Dawn."
        self.change("save")
        self.doc[0]["text"] = "Before dawn."
        self.change("save", action="Undo")
        self.assertNotIn("undone", self.store.state()["runs"][0])
        request = self.document(notes=True)
        page = self.store.read_tool(request["id"], "read_decisions", {"start": 0})
        self.assertEqual(page["results"][0]["outcome"], "accepted")
        self.assertNotIn("private decision", json.dumps(page))

    def test_large_editorial_collection_can_be_read_incrementally(self):
        self.doc[1]["text"] = "Note " * 1200
        request = self.document(notes=True)
        self.assertNotIn(self.doc[1]["text"], request["modelContext"]["input"][0]["text"])
        self.assertEqual(request["context"]["editorialNotesCount"], 1)
        read = lambda offset: self.store.read_tool(request["id"], "read_editorial",
            dict(collection="editorialNotes", offset=offset))
        first = read(0)
        second = read(first["nextOffset"])
        self.assertEqual(json.loads(first["text"] + second["text"])[0]["text"], self.doc[1]["text"])
        with self.assertRaises(Invalid):
            self.store.read_tool(request["id"], "read_editorial", dict(collection="draft", offset=0))

    def test_multi_discussion_preserves_original_and_cannot_retarget(self):
        key = self.document()["id"]
        self.store.update(key, result=dict(answer="Plan", changes=[
            dict(operation="replace", kind="p", target=1, text="Dawn."),
            dict(operation="delete", kind="p", target=2, text="")]))
        turn = self.change("feedback", id=key, prompt="Try again.")
        self.assertFalse(readers(turn))
        with self.assertRaises(Invalid):
            self.store.write_output(key, "draft.md", "No.")
        with self.assertRaises(Invalid):
            self.store.update(key, feedback=turn["reviewing"],
                              result=dict(answer="Invalid", revisions=[dict(index=2, text="Changed.")]))
        self.store.update(key, feedback=turn["reviewing"],
                          result=dict(answer="Better", revisions=[dict(index=1, text="First light.")]))
        updated = self.change("accept", id=key, selected=[0])
        self.assertEqual(updated["originalChanges"][0]["after"]["text"], "Dawn.")
        self.assertEqual(self.store.state()["doc"][0]["text"], "First light.")
        self.assertEqual(self.store.state()["doc"][2], self.doc[2])

    def test_proposal_discussion_survives_stop_and_restart(self):
        key = self.change("start", mode="revise", target="a", prompt="Shorter")["id"]
        self.store.update(key, result=dict(operation="replace", target="a", text="Early."))
        run = self.change("feedback", id=key, prompt="Why?")
        self.assertFalse(readers(run))
        first = run["reviewing"]
        self.change("cancel", id=key)
        run = self.change("feedback", id=key, prompt="Try again.")
        self.store.update(key, result=dict(answer="Late", proposal="Wrong."), feedback=first)
        self.store.update(key, result=dict(answer="Better", proposal="Dawn."), feedback=run["reviewing"])
        run = self.change("feedback", id=key, prompt="Why?")
        self.store = Store(self.store.path)
        run = self.store.state()["runs"][-1]
        self.assertEqual((run["status"], run["originalProposal"], run["proposal"]),
                         ("ready", "Early.", "Dawn."))
        self.assertEqual(len(run["discussion"]), 3)
        self.assertIn("interrupted", run["discussion"][-1]["error"])
        self.change("accept", id=key, text="At dawn.")
        self.change("save", action="Undo", decisionId=key)
        run = self.store.state()["runs"][-1]
        self.assertTrue(run["undone"])
        self.assertEqual(run["status"], "adjusted")

    def test_timeline_groups_saves_and_reads_legacy_json(self):
        self.change("save")
        with self.store.transaction() as db:
            db.execute("UPDATE revisions SET doc=? WHERE id=2", (json.dumps(self.doc),))
        for i in range(10):
            self.doc[0]["text"] += "A" * 100
            self.change("save")
        self.assertEqual(len(self.store.state(True)["history"]), 12)
        items = self.store.state("timeline")["history"]
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["delta"][0]["after"], self.doc[0])
        with self.store.transaction() as db:
            self.assertLess(db.execute("SELECT length(doc) FROM revisions WHERE id=12").fetchone()[0], 500)

    def test_inline_plot_and_image_boundaries(self):
        key = self.document()["id"]
        svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1L4 2"/></svg>'
        path = self.store.write_output(key, "plots/chart.svg", svg)
        url = media.handle(self.root, {"op": "read", "path": path})["url"]
        self.assertTrue(url.startswith("data:image/svg+xml;base64,"))
        self.assertNotEqual(path, self.store.write_output(key, path, svg))
        (self.root / "alias").symlink_to(self.root / "plots")
        for bad in ["alias/chart.svg", "../chart.svg", "test.sqlite"]:
            with self.assertRaises(project.LibraryError):
                media.handle(self.root, {"op": "read", "path": bad})
        for fragment in ["<script/>", "<foreignObject/>", '<path onload="bad"/>',
                         '<use href="https://example.com"/>']:
            with self.assertRaises(project.LibraryError):
                self.store.write_output(key, "plot.svg", svg.replace("</svg>", fragment + "</svg>"))
        first = media.handle(self.root, {"op": "versions", "paths": [path, "missing.png"]})["versions"]
        self.assertIsNotNone(first[path])
        self.assertIsNone(first["missing.png"])
        (self.root / path).write_text(svg.replace("M1 1L4 2", "M1 1L4 3"))
        second = media.handle(self.root, {"op": "versions", "paths": [path]})["versions"]
        self.assertNotEqual(first[path], second[path])


class ItemDecisionTests(TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = Store(Path(folder.name) / "test.sqlite")
        self.doc = [dict(id="a", kind="p", text="Alpha."),
                    dict(id="b", kind="p", text="Beta."),
                    dict(id="c", kind="p", text="Gamma.")]

    def change(self, op, **data):
        data.setdefault("rev", self.store.state()["rev"])
        data.setdefault("doc", self.doc)
        return self.store.change(dict(op=op, **data), "Test")

    def document(self, changes):
        run = self.change("start", mode="document", prompt="Rewrite.")["run"]
        self.store.update(run["id"], result=dict(answer="Plan", changes=changes))
        return run["id"]

    def test_item_level_accept_reject_releases_locks(self):
        key = self.document([
            dict(operation="replace", target=1, kind="p", text="New alpha."),
            dict(operation="replace", target=2, kind="p", text="New beta."),
            dict(operation="replace", target=3, kind="p", text="New gamma."),
        ])
        run = self.store.state()["runs"][-1]
        self.assertEqual(run["status"], "ready")
        self.assertEqual(run["itemStates"], ["pending", "pending", "pending"])
        self.assertEqual(run["itemConflicts"], [False, False, False])
        locked = copy.deepcopy(self.doc)
        locked[0]["text"] = "Mine."
        with self.assertRaises(Invalid):
            self.change("save", doc=locked)
        first = self.change("accept", id=key, index=0)
        self.assertEqual(first["applied"], [0])
        self.assertEqual((first["run"]["status"], first["run"]["itemStates"],
                          first["run"]["selected"]), ("ready", ["accepted", "pending", "pending"], [0]))
        self.assertEqual(self.store.state()["doc"][0]["text"], "New alpha.")
        # The accepted block is unlocked. A pending target remains read-only.
        self.doc = self.store.state()["doc"]
        self.doc[0]["text"] = "Mine alpha."
        self.change("save")
        self.assertEqual(self.store.state()["doc"][0]["text"], "Mine alpha.")
        blocked = copy.deepcopy(self.store.state()["doc"])
        blocked[1]["text"] = "Mine beta."
        with self.assertRaises(Invalid):
            self.change("save", doc=blocked)
        rejected = self.change("reject", id=key, index=2)
        self.assertEqual(rejected["run"]["status"], "ready")
        self.assertEqual(rejected["run"]["itemStates"], ["accepted", "pending", "rejected"])
        self.assertEqual(self.store.state()["runs"][-1]["itemStates"][2], "rejected")
        self.doc = self.store.state()["doc"]
        self.doc[2]["text"] = "Mine gamma."
        self.change("save")
        final = self.change("reject", id=key, index=1)["run"]
        self.assertEqual((final["status"], final["itemStates"], final["selected"]),
                         ("adjusted", ["accepted", "rejected", "rejected"], [0]))
        self.assertEqual([b["text"] for b in self.store.state()["doc"]],
                         ["Mine alpha.", "Beta.", "Mine gamma."])

    def test_item_discussion_is_scoped_to_pending_change(self):
        key = self.document([
            dict(operation="replace", target=1, kind="p", text="New alpha."),
            dict(operation="replace", target=2, kind="p", text="New beta."),
        ])
        turn = self.change("feedback", id=key, index=0, prompt="Make the first shorter.")["run"]
        self.assertEqual(turn["discussion"][-1]["index"], 0)
        with self.assertRaises(Invalid):
            self.store.update(key, feedback=turn["reviewing"],
                              result=dict(answer="No.", revisions=[dict(index=2, text="Changed beta.")]))
        self.store.update(key, feedback=turn["reviewing"],
                          result=dict(answer="Shorter.", revisions=[dict(index=1, text="Alpha!")]))
        run = self.store.state()["runs"][-1]
        self.assertEqual((run["status"], run["changes"][0]["after"]["text"],
                          run["changes"][1]["after"]["text"]), ("ready", "Alpha!", "New beta."))
        self.change("accept", id=key, index=0)
        with self.assertRaises(Invalid):
            self.change("feedback", id=key, index=0, prompt="Again?")
        with self.assertRaises(Invalid):
            self.change("accept", id=key, index=0)

    def test_item_conflict_is_isolated_and_other_items_remain_usable(self):
        key = self.document([
            dict(operation="replace", target=1, kind="p", text="New alpha."),
            dict(operation="replace", target=2, kind="p", text="New beta."),
        ])
        changed = copy.deepcopy(self.doc)
        changed[1]["text"] = "Typed before seeing the lock."
        self.change("save", doc=changed, observedLocks=[])
        self.doc = self.store.state()["doc"]
        run = self.store.state()["runs"][-1]
        self.assertEqual((run["status"], run["itemConflicts"], run["itemStates"]),
                         ("conflict", [False, True], ["pending", "pending"]))
        accepted = self.change("accept", id=key, index=0)["run"]
        self.assertEqual((accepted["status"], accepted["itemStates"],
                          accepted["itemConflicts"]), ("conflict", ["accepted", "pending"], [False, True]))
        self.assertEqual(self.store.state()["doc"][0]["text"], "New alpha.")
        with self.assertRaises(Invalid):
            self.change("accept", id=key, index=1)
        final = self.change("reject", id=key, index=1)["run"]
        self.assertEqual((final["status"], final["itemStates"]), ("adjusted", ["accepted", "rejected"]))

    def test_out_of_order_inserts_keep_order_and_item_undo(self):
        self.doc = [dict(id="a", kind="p", text="Alpha.")]
        key = self.document([
            dict(operation="insert", target=0, kind="h1", text="H"),
            dict(operation="insert", target=0, kind="p", text="P"),
            dict(operation="insert", target=1, kind="p", text="A1"),
            dict(operation="insert", target=1, kind="p", text="A2"),
        ])
        for index, expected in [(3, ["Alpha.", "A2"]), (2, ["Alpha.", "A1", "A2"]),
                                (1, ["P", "Alpha.", "A1", "A2"]),
                                (0, ["H", "P", "Alpha.", "A1", "A2"])]:
            self.change("accept", id=key, index=index)
            self.doc = self.store.state()["doc"]
            self.assertEqual([b["text"] for b in self.doc], expected)
        without_h = [dict(b) for b in self.doc if b["text"] != "H"]
        self.change("save", action="Undo", decisionId=key, doc=without_h)
        run = self.store.state()["runs"][-1]
        self.assertEqual((run["itemStates"], run["itemUndone"], run["undone"]),
                         (["accepted"] * 4, [True, False, False, False], False))
        self.change("save", action="Redo", decisionId=key, doc=self.doc)
        run = self.store.state()["runs"][-1]
        self.assertEqual((run["itemUndone"], run["undone"]),
                         ([False, False, False, False], False))
        self.assertEqual([item["action"] for item in run["outcomes"]], ["Undo", "Redo"])

    def test_sibling_lock_allows_only_verified_replacement_undo_redo(self):
        key = self.document([
            dict(operation="replace", target=1, kind="p", text="New alpha."),
            dict(operation="insert", target=1, kind="p", text="After alpha."),
        ])
        receipt = self.change("accept", id=key, index=0)
        self.assertEqual(receipt["run"]["itemConflicts"], [False, False])
        edited = self.store.state()["doc"]
        with self.assertRaises(Invalid):
            self.change("save", observedLocks=["a"])
        with self.assertRaises(Invalid):
            self.change("save", action="Undo", decisionId=key, observedLocks=["a"],
                        decisionRevision=receipt["rev"] + 1)
        self.assertEqual(self.store.state()["rev"], receipt["rev"])
        for action, doc in [("Undo", self.doc), ("Redo", edited)]:
            run = self.change("save", action=action, decisionId=key, observedLocks=["a"],
                              decisionRevision=receipt["rev"], doc=doc)["outcomes"][0]
            self.assertEqual(run["itemConflicts"], [False, False])
            self.assertFalse(run["undone"])
        applied = self.change("accept", id=key, index=1, doc=edited)
        self.assertEqual(applied["committed"][0]["base"], edited[0])
        self.assertEqual([b["text"] for b in self.store.state()["doc"]],
                         ["New alpha.", "After alpha.", "Beta.", "Gamma."])

    def test_external_change_to_replaced_anchor_is_still_a_conflict(self):
        key = self.document([
            dict(operation="insert", target=1, kind="p", text="Extra."),
            dict(operation="replace", target=1, kind="p", text="New alpha."),
        ])
        self.change("accept", id=key, index=1)
        self.doc[0]["text"] = "Unrelated typing."
        self.change("save", observedLocks=[])
        self.assertEqual(self.store.state()["runs"][-1]["itemConflicts"], [True, False])
        with self.assertRaises(Invalid):
            self.change("accept", id=key, index=0)
        self.assertEqual(self.store.state()["doc"], self.doc)

    def test_order_survives_adjacent_deletions_and_insertions_in_any_order(self):
        from itertools import permutations
        from folio import edits
        # The model reported the later insertion first. Original anchors
        # still decide document order when both collapse to the same gap.
        changes = [
            dict(operation="insert", target=2, kind="p", text="After B."),
            dict(operation="delete", target=1, kind="p", text=""),
            dict(operation="insert", target=1, kind="p", text="After A."),
            dict(operation="delete", target=2, kind="p", text=""),
            dict(operation="insert", target=1, kind="p", text="More A."),
        ]
        self.document(changes)
        proposal = self.store.state()["runs"][-1]
        expected = edits.apply(self.doc, proposal["changes"], list(range(len(changes))))
        self.assertEqual([b["text"] for b in expected], ["After A.", "More A.", "After B.", "Gamma."])
        for order in permutations(range(len(changes))):
            run, doc = copy.deepcopy(proposal), self.doc
            for index in order:
                doc, _ = edits.apply_changes(doc, run, [index])
                run["itemStates"][index] = "accepted"
            self.assertEqual(doc, expected, order)

    def test_decision_notes_survive_partial_undo_but_stay_private(self):
        key = self.document([dict(operation="replace", target=i, kind="p", text=f"New {i}.")
                             for i in [1, 2, 3]])
        first = self.change("accept", id=key, index=0, reason="Private alpha.")
        self.change("save", action="Undo", decisionId=key, decisionRevision=first["rev"])
        second = self.change("accept", id=key, index=1, reason="Private beta.")
        self.doc = self.store.state()["doc"]
        run = second["run"]
        self.assertEqual(run["itemUndone"], [True, False, False])
        self.assertFalse(run["undone"])
        request = self.change("start", mode="document", notes=True, prompt="Review.")["run"]
        summary = request["context"]["pendingProposals"][0]
        self.assertEqual([item["status"] for item in summary["changes"]], ["undone", "accepted", "pending"])
        self.assertNotIn("Private", json.dumps(request["modelContext"]))
        self.change("cancel", id=request["id"])
        turn = self.change("feedback", id=key, index=2, prompt="Explain.")["run"]
        context = turn["discussion"][-1]["modelContext"]
        self.assertIn("undone", json.dumps(context))
        self.assertNotIn("Private", json.dumps(context))
        self.change("cancel", id=key)
        final = self.change("reject", id=key, index=2, reason="Private gamma.")["run"]
        self.assertEqual([d["reason"] for d in final["decisions"]],
                         ["Private alpha.", "Private beta.", "Private gamma."])
        self.assertEqual([d["indices"] for d in final["decisions"]], [[0], [1], [2]])
        self.assertEqual([d["revision"] for d in final["decisions"]],
                         [first["rev"], second["rev"], second["rev"]])
        self.assertEqual(final["outcomes"][0]["indices"], [0])
        self.assertTrue(all(d["at"] for d in final["decisions"] + final["outcomes"]))
        request = self.change("start", mode="document", notes=True, prompt="Review decisions.")["run"]
        page = self.store.read_tool(request["id"], "read_decisions", dict(start=0))
        self.assertNotIn("Private", json.dumps(page))
        result = page["results"][0]
        self.assertEqual(result["outcome"], "partially undone")
        self.assertEqual((result["appliedCount"], result["undoneCount"], result["rejectedCount"]), (1, 1, 1))

    def test_batch_notes_and_reversal_are_atomic(self):
        key = self.document([dict(operation="replace", target=i, kind="p", text=f"New {i}.")
                             for i in [1, 2]])
        rev = self.store.state()["rev"]
        with self.assertRaises(Invalid):
            self.change("accept", id=key, selected=[0, 1], itemReasons={"2": "Out of range."})
        self.assertEqual(self.store.state()["rev"], rev)
        notes = {"0": "Better.", "1": "Shorter."}
        batch = self.change("accept", id=key, selected=[1, 0], itemReasons=notes)
        self.assertEqual(batch["rev"], rev + 1)
        self.assertEqual(batch["run"]["decisions"][0]["itemReasons"], notes)
        from folio import edits
        current = {b["id"]: b for b in self.store.state()["doc"]}
        partial = dict(current, a=self.doc[0])
        self.assertFalse(edits.track_decision(batch["run"], current, partial, "Undo", rev + 2, batch["rev"]))
        undo = self.change("save", action="Undo", decisionId=key, decisionRevision=batch["rev"])
        self.assertEqual(undo["outcomes"][0]["outcomes"][0]["indices"], [0, 1])

    def test_reopen_pending_legacy_proposal_initializes_flags(self):
        from folio.store import get_run, put
        key = self.document([dict(operation="replace", target=i, kind="p", text=f"New {i}.")
                             for i in [1, 2]])
        with self.store.transaction() as db:
            run = get_run(db, key)
            for field in ("itemStates", "itemConflicts", "itemUndone"):
                run.pop(field)
            put(db, run)
        self.store = Store(self.store.path)
        run = self.store.state()["runs"][-1]
        self.assertEqual(run["itemStates"], ["pending", "pending"])
        self.assertEqual(run["itemConflicts"], [False, False])
        self.assertEqual(self.change("accept", id=key, index=0)["run"]["itemStates"], ["accepted", "pending"])

    def test_sibling_gap_survives_reload_but_not_removal_of_its_boundary(self):
        key = self.document([
            dict(operation="delete", target=2, kind="p", text=""),
            dict(operation="insert", target=2, kind="p", text="Between."),
        ])
        self.change("accept", id=key, index=0)
        self.store = Store(self.store.path)
        self.doc = self.store.state()["doc"]
        self.assertEqual(self.store.state()["runs"][-1]["itemConflicts"], [False, False])
        self.doc.pop(0)
        self.change("save")
        self.assertEqual(self.store.state()["runs"][-1]["itemConflicts"], [False, True])
        with self.assertRaises(Invalid):
            self.change("accept", id=key, index=1)
        self.assertEqual(self.store.state()["doc"], self.doc)

    def test_undo_cannot_bypass_another_proposals_lock(self):
        first = self.document([dict(operation="replace", target=1, kind="p", text="New.")])
        original = self.doc
        receipt = self.change("accept", id=first, index=0)
        self.doc = self.store.state()["doc"]
        other = self.document([dict(operation="replace", target=1, kind="p", text="Other.")])
        reversal = dict(doc=original, action="Undo", decisionId=first,
                        decisionRevision=receipt["rev"], observedLocks=["a"])
        with self.assertRaises(Invalid):
            self.change("save", **reversal)
        self.assertNotIn("outcomes", self.store.state()["runs"][0])
        self.assertEqual(self.store.state()["doc"], self.doc)
        self.change("reject", id=other)
        self.assertTrue(self.change("save", **reversal)["outcomes"][0]["undone"])

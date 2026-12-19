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
        self.change("save", action="Undo")
        self.assertTrue(self.store.state()["runs"][-1]["undone"])
        self.doc = after
        self.change("save", action="Redo")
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
        self.change("save", action="Undo")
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

import tempfile
import unittest
from pathlib import Path

from folio.library import LibraryError
from folio.store import Invalid, Store


class Project(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "project"
        self.store = Store(self.root / "manuscript.sqlite")
        self.notes = self.root / "research"
        self.notes.mkdir()

    def lib(self, op, **args):
        return self.store.artefacts(dict(op=op, **args))

    def test_external_change_does_not_move_a_comment(self):
        path = self.notes / "渡口.txt"
        path.write_text("before 🍐 ferry")
        source = self.lib("read", path="research/渡口.txt")["source"]
        with self.store.transaction() as db:
            self.assertFalse(db.execute("SELECT * FROM artefacts").fetchall())
        pin, = self.lib("pin", source=source["id"], text="ferry", start=9, end=14)["pins"]
        path.write_text("ferry, a different sentence")
        new = self.lib("read", path=source["path"])["source"]
        self.assertNotEqual(source["id"], new["id"])
        old = self.lib("open", id=pin["source"])["source"]
        self.assertEqual(old["body"], source["body"])
        self.assertNotIn("version", old)
        path.rename(self.notes / "moved.txt")
        self.store = Store(self.store.path)
        self.assertEqual(self.lib("open", id=pin["source"])["source"]["body"], source["body"])
        self.assertEqual([x["path"] for x in self.lib("tree")["items"]], ["research/moved.txt"])

    def test_stale_selection_is_not_bound_to_new_version(self):
        path = self.root / "notes.txt"
        path.write_text("ferry")
        first = self.lib("read", path="notes.txt")["source"]
        path.write_text("ferry amended")
        with self.assertRaises(LibraryError):
            self.lib("pin", source=first["id"], text="ferry", start=0, end=5)

    def test_legacy_sources_export_once_without_replacing_files(self):
        existing = self.root / "draft.md"
        existing.write_text("original")
        with self.store.transaction() as db:
            db.execute("INSERT INTO artefacts VALUES ('a','draft.md','markdown','','# Old','Old',NULL)")
            db.execute("INSERT INTO pins VALUES ('p','a',0,3,'')")
        self.store = Store(self.store.path)
        self.assertEqual(existing.read_text(), "original")
        copy = self.root / "draft (2).md"
        self.assertTrue(copy.read_text().startswith("# Old\n\n<!-- folio:v1"))
        self.assertEqual(self.lib("list")["pins"][0]["source"], "a")
        copy.rename(self.root / "renamed.md")
        self.store = Store(self.store.path)
        self.assertFalse(copy.exists())
        self.assertEqual(self.lib("open", id="a")["source"]["body"], "Old")

    def test_migration_does_not_publish_legacy_replies(self):
        with self.store.transaction() as db:
            db.execute("INSERT INTO artefacts VALUES ('a','Chat','markdown','','Answer','Answer','run-id')")
        self.store = Store(self.store.path)
        self.assertEqual(self.lib("list")["items"], [])
        self.assertFalse((self.root / "Chat.md").exists())

    def test_project_boundary_and_in_progress_output(self):
        other = self.root.parent / "other.txt"
        other.write_text("private")
        (self.root / "linked.txt").symlink_to(other)
        (self.root / "away").symlink_to(other.parent)
        (self.root / ".private.md").write_text("private")
        self.assertEqual(self.lib("list")["items"], [])
        run = self.store.change(dict(op="start", rev=1, doc=self.store.state()["doc"],
                                     mode="discuss", prompt="Prepare notes"), "Codex")["run"]
        for path in ["../other.txt", str(other), ".private.md", "away/other.txt", "manuscript.sqlite"]:
            with self.subTest(path=path):
                with self.assertRaises(LibraryError):
                    self.lib("read", path=path)
                with self.assertRaises((Invalid, LibraryError)):
                    self.store.write_output(run["id"], path, "unexpected")
        with self.assertRaises(LibraryError):
            self.lib("read", path="linked.txt")
        self.assertEqual(other.read_text(), "private")
        self.assertEqual(self.store.write_output(run["id"], "one/two/note.md", "# First"), "one/two/note.md")
        self.assertEqual(self.store.write_output(run["id"], "one/two/note.md", "# Next"), "one/two/note (2).md")
        self.assertEqual((self.root / "one/two/note.md").read_text(), "# First")
        self.assertEqual(len(self.lib("tree")["items"]), 2)
        self.assertEqual(self.store.state()["runs"][0]["status"], "working")
        self.store.change(dict(op="cancel", rev=1, doc=self.store.state()["doc"], id=run["id"]), "Codex")
        with self.assertRaises(Invalid):
            self.store.write_output(run["id"], "late.md", "too late")
        self.assertFalse((self.root / "late.md").exists())

    def test_portable_comment_and_task_state_roundtrip(self):
        for suffix in ("md", "txt", "csv", "tsv"):
            with self.subTest(suffix=suffix):
                root = self.root / suffix
                root.mkdir()
                self.store = Store(root / "manuscript.sqlite")
                source = root / ("ferry." + suffix)
                original = "渡口\r\nFerry".encode("utf-8")
                source.write_bytes(original)
                item = self.lib("read", path=source.name)["source"]
                doc = self.store.state()["doc"] + [dict(id="note", kind="note", text="@todo Review --> ferry")]
                data = dict(source=item["id"], text="渡口", start=0, end=2, body="渡口\nFerry")
                rev = self.store.change(dict(op="attach", rev=1, doc=doc, selection=data,
                                             commandId="note"), "Test")["rev"]
                path = source if suffix in ("md", "txt") else source.with_name(source.name + ".folio.md")
                self.assertIn('"status": "comment"', path.read_text())
                run = self.store.change(dict(op="queue", mode="command", shortcut="todo",
                    commandId="note", prompt="Review --> ferry", attached=True, rev=rev, doc=doc), "Test")["run"]
                self.assertIn('"status": "queued"', path.read_text())
                self.assertEqual(path.read_text().count("<!-- folio:"), 1)
                self.assertEqual(path.read_text().count("-->"), 1)
                self.assertNotIn("folio:v1", str(run["modelContext"]))
                self.assertEqual(self.lib("read", path=source.name)["source"]["id"], item["id"])
                if suffix in ("csv", "tsv"):
                    self.assertEqual(source.read_bytes(), original)
                self.store.change(dict(op="run-task", id=run["id"], rev=rev, doc=doc), "Test")
                self.assertIn('"status": "working"', path.read_text())
                self.store.update(run["id"], result=dict(operation="answer", target="", text="Done"))
                self.assertIn('"status": "answered"', path.read_text())
                other = Store(root / "other.sqlite")
                copy = other.artefacts(dict(op="read", path=source.name))["source"]
                self.assertEqual(copy["raw"], "渡口\nFerry")
                self.assertEqual(copy["annotations"][0]["comment"], doc[-1]["text"])
                self.assertEqual(copy["annotations"][0]["status"], "answered")
                self.assertFalse(other.state()["runs"])
                self.store.change(dict(op="save", rev=rev, doc=doc[:-1]), "Test")
                self.assertNotIn("folio:v1", path.read_text())
                self.assertEqual(source.read_bytes(), original)

    def test_external_edits_are_preserved(self):
        source = self.root / "file.txt"
        source.write_text("before")
        key = self.lib("read", path=source.name)["source"]["id"]
        doc = [dict(id="n", kind="note", text="First")]
        data = dict(source=key, text="before", start=0, end=6)
        self.store.change(dict(op="attach", rev=1, doc=doc, selection=data, commandId="n"), "Test")
        source.write_text(source.read_text().replace("before\n", "new text\n"))
        doc[0]["text"] = "Second"
        self.store.change(dict(op="save", rev=2, doc=doc), "Test")
        self.assertTrue(source.read_text().startswith("new text\n"))
        self.assertIn("Second", source.read_text())
        source.write_text(source.read_text().replace("Second", "Changed elsewhere"))
        doc[0]["text"] = "Third"
        self.store.change(dict(op="save", rev=3, doc=doc), "Test")
        self.assertIn("Changed elsewhere", source.read_text())
        self.assertTrue(self.store.annotation_warnings)
        self.assertEqual(self.store.state()["doc"], doc)

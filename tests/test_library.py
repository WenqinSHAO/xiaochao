import json
import tempfile
import unittest
from pathlib import Path

from folio.library import LibraryError
from folio.store import Invalid, Store


class Artefacts(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = Store(Path(tmp.name) / "notes.sqlite")
        self.doc = [dict(id="a",kind="p",text="Original"),dict(id="n",kind="note",text="Use these")]
        source = self.lib("add", title="Diary", kind="text", raw="🍐渡口 today 渡口 PRIVATE")["source"]
        self.source = source["id"]
        self.pin = self.lib("pin", source=self.source, start=10, end=12, text="渡口", note="Second mention")["pins"][0]
        self.data = dict(mode="command", shortcut="source", prompt="Use these", commandId="n",
                         pins=[self.pin["id"]], doc=self.doc)

    def lib(self, op, **extra):
        return self.store.artefacts(dict(op=op, **extra))

    def change(self,op,**extra):
        return self.store.change(dict(op=op,rev=self.store.state()["rev"],doc=self.doc)|extra,"Test adapter")

    def test_exact_pins_preview_and_history(self):
        table = self.lib("add",title="Times",kind="csv",raw='name,time\n"Ferry, East",06:00')["source"]
        self.assertEqual(table["rows"][1],["Ferry, East","06:00"])
        start=table["body"].index("06:00")
        pins=self.lib("pin",source=table["id"],start=start,end=start+5,text="06:00")["pins"]
        self.data["pins"]=[p["id"] for p in pins]
        expected=self.lib("preview", **self.data)
        self.assertEqual(self.store.state()["rev"],1)
        self.store=Store(self.store.path)
        self.assertEqual(self.lib("list")["pins"],pins)
        r=self.change("start",**self.data)["run"]
        self.assertEqual(r["modelContext"],expected)
        self.assertIn("todo",expected["outputSchema"]["properties"]["operation"]["enum"])
        message=json.loads(expected["input"][0]["text"])
        self.assertEqual([p["text"] for p in message["sources"]],["渡口","06:00"])
        self.assertEqual(message["sources"][0]["note"],"Second mention")
        self.assertNotIn("PRIVATE",str(expected))
        self.assertNotIn("Ferry, East",str(expected))
        self.lib("unpin",id=pins[0]["id"])
        self.store.update(r["id"],result=dict(operation="replace",target="1",text="Revised"))
        with self.assertRaises(Invalid):
            self.change("accept",id=r["id"],text="Revised",automatic=True)
        self.change("accept",id=r["id"],text="Revised")
        self.assertEqual(self.store.state()["runs"][0]["sources"],pins)
        self.assertEqual(self.lib("open",id=self.source)["source"]["body"],"🍐渡口 today 渡口 PRIVATE")

    def test_deferred_once_preserves_evidence(self):
        r=self.change("start",**self.data)["run"]
        result=dict(operation="todo",target="",text="Check ferry times")
        self.store.update(r["id"],result=result)
        self.assertEqual(self.store.state()["runs"][0]["status"],"queued")
        self.lib("unpin",id=self.pin["id"])
        self.store=Store(self.store.path)
        relaunched=self.change("run-task",id=r["id"])["run"]
        self.assertNotIn("todo",relaunched["modelContext"]["outputSchema"]["properties"]["operation"]["enum"])
        self.assertEqual(relaunched["context"]["sources"],r["context"]["sources"])
        self.assertEqual(relaunched["deferred"]["modelContext"],r["modelContext"])
        with self.assertRaises(Invalid):
            self.store.update(r["id"],result=result)
        self.store.update(r["id"],result=dict(operation="insert",target="here",text="New paragraph"))
        with self.assertRaises(Invalid):
            self.change("accept",id=r["id"],text="New paragraph",automatic=True)
        self.assertEqual(self.store.state()["doc"],self.doc)

    def test_linked_comment_is_private_and_retains_its_own_selection(self):
        ref = dict(source=self.source, start=1, end=3, text="渡口")
        with self.assertRaises(LibraryError):
            self.change("attach", commandId="n", selection=dict(ref, text="wrong"))
        self.assertEqual(self.store.state()["rev"], 1)
        self.change("attach", commandId="n", selection=ref)
        self.store = Store(self.store.path)
        state = self.store.state()
        self.assertEqual(state["runs"], [])
        self.assertEqual(state["sourceNotes"]["n"][0]["start"], 1)
        self.doc[1]["text"] = "@now add a sentence"
        request = dict(commandId="n", mode="command", shortcut="now", attached=True,
                       prompt="add a sentence")
        preview = self.lib("preview", doc=self.doc, **request)
        run = self.change("start", **request)["run"]
        self.assertEqual(run["modelContext"], preview)
        self.assertEqual(run["context"]["sources"], [dict(title="Diary", text="渡口", note="")])
        self.assertNotIn("PRIVATE", str(preview))
        self.assertTrue(run["manual"])
        self.store.update(run["id"], result=dict(operation="insert", target="here", text="Edit"))
        with self.assertRaises(Invalid):
            self.change("accept", id=run["id"], text="Edit", automatic=True)

    def test_linked_todo_survives_unpin_before_submission(self):
        self.change("attach", commandId="n", pins=[self.pin["id"]])
        self.lib("unpin", id=self.pin["id"])
        self.doc[1]["text"] = "@todo verify"
        run = self.change("queue", commandId="n", attached=True, mode="command",
                          shortcut="todo", prompt="verify")["run"]
        self.assertEqual(run["sources"], [self.pin])
        self.assertEqual(run["status"], "queued")
        self.assertEqual(self.change("run-task", id=run["id"])["run"]["sources"], [self.pin])

    def test_named_code_blocks_remain_in_replies(self):
        # A linked note may update its annotation status in Diary.txt.
        def paths():
            return [item["path"] for item in self.lib("tree")["items"]]
        before = paths()
        answer = "Example\n```csv times.csv\nRoute,Time\nEast,06:00\n```\n```markdown notes.md\n# Notes\n```"
        for mode in ("command", "discuss"):
            data = self.data if mode == "command" else dict(mode=mode, prompt="Show examples")
            run = self.change("start", **data)["run"]
            result = dict(operation="answer", target="", text=answer) if mode == "command" else dict(answer=answer)
            self.store.update(run["id"], result=result)
            saved = self.store.state()["runs"][-1]
            self.assertEqual(saved["answer"], answer)
            self.assertNotIn("files", saved)
            with self.assertRaises(LibraryError):
                self.lib("add", run=run["id"], kind="markdown", title="Notes", raw=answer)
            self.assertEqual(paths(), before)
        self.store = Store(self.store.path)
        self.assertEqual(paths(), before)

    def test_explicit_file_survives_reply_without_publishing_the_reply(self):
        run = self.change("start", mode="discuss", prompt="Create the timetable file")["run"]
        path = self.store.write_output(run["id"], "research/times.csv", "Route,Time\nEast,06:00")
        before = self.lib("tree")
        answer = "Saved the timetable.\n```text another.txt\nOnly an example\n```"
        self.store.update(run["id"], result={"answer": answer})
        saved = self.store.state()["runs"][-1]
        self.assertEqual(saved["answer"], answer)
        self.assertEqual([f["path"] for f in saved["files"]], [path])
        self.assertEqual(self.lib("tree"), before)
        self.assertEqual(self.lib("read", path=path)["source"]["rows"][1], ["East", "06:00"])

    def test_bad_excerpts_and_links(self):
        with self.assertRaises(LibraryError):
            self.lib("add",title="Link",kind="link",url="javascript:alert(1)",raw="")
        with self.assertRaises(LibraryError):
            self.lib("pin",source=self.source,start=1,end=3,text="FAKE")
        with self.assertRaises(LibraryError):
            self.change("start",**dict(self.data,pins=["bad"]))
        self.assertEqual(self.store.state()["rev"],1)
        link = self.lib("add",title="Link",kind="link",url="https://example.com",raw="")["source"]
        self.assertEqual(link["body"],link["url"])

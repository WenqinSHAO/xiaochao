import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from threading import Event

from folio.agent import live_reply
from folio.project import LibraryError
from folio.projects import Projects
from folio.store import Invalid, Store, preview


class Tools(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.store = Store(self.root / "manuscript.sqlite")
        self.doc = [dict(id="h", kind="h1", text="First"),
                    dict(id="n", kind="note", text="PRIVATE"),
                    dict(id="a", kind="p", text="The ferry leaves at dawn.")]

    def start(self, **args):
        data = dict(op="start", rev=self.store.state()["rev"], doc=self.doc, mode="discuss", prompt="Plan this")
        self.run = self.store.change(dict(data, **args), "Codex")["run"]
        return self.run

    def read(self, tool, **args):
        return self.store.read_tool(self.run["id"], tool, args)

    def test_planning_preview_and_detach(self):
        r = self.start(document=True)
        self.assertEqual(self.read("manuscript_outline", start=1)["results"][0]["preview"], "First")
        self.assertNotIn("PRIVATE", str(self.read("read_passage", number=2, offset=0)))
        self.store.update(r["id"], result=dict(answer="One or two?"))
        data = dict(mode="discuss", target="a", document=True, prompt="Use the second option")
        with self.store.transaction() as db:
            expected = preview(dict(data, doc=self.doc), db)
        follow = self.start(**data)
        self.assertEqual(follow["modelContext"], expected)
        self.assertEqual(follow["context"]["exchange"][0]["answer"], "One or two?")
        self.assertEqual(follow["context"]["focusedBlock"], 2)
        self.store.update(follow["id"], result=dict(answer="Done"))
        self.assertEqual(self.start()["context"], {})
        with self.assertRaises(Invalid):
            self.read("read_passage", number=1, offset=0)

    def test_fixed_target_and_bounds(self):
        r = self.start(mode="revise", target="a", document=True)
        for _ in range(11):
            self.read("manuscript_outline", start=1)
        with self.assertRaises(Invalid):
            self.read("read_passage", number=3, offset=0)
        with self.assertRaises(Invalid):
            self.store.update(r["id"], result=dict(operation="replace",target="h",text="New"))

    def test_long_approved_file_keeps_reading_across_pages(self):
        text = "a"*220000 + "last"
        (self.root / "discussion.md").write_text(text)
        self.start(prompt="Check discussion.md")
        parts = []
        offset = 0
        while offset is not None:
            result = self.read("read_artefact", path="discussion.md", offset=offset)
            self.assertLessEqual(len(result["text"]), 4000)
            parts.append(result["text"])
            offset = result.get("nextOffset")
        self.assertEqual("".join(parts), text)
        with self.assertRaises(Invalid):
            self.read("read_artefact", path="other.md", offset=0)

    def test_offsets_retained_and_clips_read_only(self):
        self.doc[-1]["text"] = "BEGIN" + "x"*30000 + "ENDING"
        self.doc.append(dict(id="c",kind="note",text="@now Compare"))
        r = self.start(mode="command", shortcut="now", commandId="c",prompt="Compare")
        original = r["modelContext"]
        self.assertIn("ENDING", str(original))
        first = self.read("read_passage", number=2, offset=0)["blocks"][-1]
        self.assertTrue(first["text"].startswith("BEGIN"))
        self.read("read_passage", number=2, offset=first["nextOffset"])
        saved = self.store.state()["runs"][-1]
        self.assertEqual(saved["modelContext"], original)
        self.assertIn("BEGIN", str(saved["reads"][0]))
        with self.assertRaises(Invalid):
            self.store.update(r["id"], result=dict(operation="replace",target="2",text="New"))

    def test_project_scope_and_changes(self):
        (self.root/"a.csv").write_text("Route,Time\nEast,06:00")
        (self.root/"a.csv.folio.md").write_text("PRIVATE")
        (self.root/"other.txt").write_text("Other\n\n<!-- folio:v1 "+"a"*32+"\nPRIVATE\n-->\n")
        (self.root/"link.md").symlink_to(self.root/"other.txt")
        r = self.start(prompt="Check a.csv.")
        for path in ["other.txt", "../a.csv", "a.csv.folio.md"]:
            with self.assertRaises(Invalid):
                self.read("read_artefact", path=path, offset=0)
        with self.assertRaises(Invalid):
            self.read("list_project", start=0)
        item = self.read("read_artefact", path="a.csv", offset=11)
        self.assertEqual(item["header"], "Route,Time")
        (self.root/"a.csv").write_text("Route,Time\nEast,07:00")
        self.assertTrue(self.read("read_artefact", path="a.csv", offset=0)["changedSinceRead"])
        self.store.update(r["id"], result=dict(answer="done"))
        self.start(projectAccess=True)
        self.assertEqual(self.read("list_project",start=0)["paths"], ["a.csv", "other.txt"])
        self.assertEqual(self.read("search_project",query="PRIVATE", start=0)["results"], [])
        self.assertEqual(self.read("search_project",query="07:00", start=0)["results"][0]["path"], "a.csv")
        for path in ["a.csv.folio.md", "link.md", "../a.csv", "manuscript.sqlite", ".env.txt"]:
            with self.assertRaises((Invalid, LibraryError)):
                self.read("read_artefact", path=path, offset=0)

    def test_source_uses_cited_version(self):
        path = self.root/"a.csv"
        path.write_text("Route,Time\nEast,06:00")
        source = self.store.artefacts(dict(op="read",path="a.csv"))["source"]
        pin, = self.store.artefacts(dict(op="pin",source=source["id"],start=16,end=21,text="06:00"))["pins"]
        path.write_text("Route,Time\nEast,11:00")
        self.doc.append(dict(id="c",kind="note",text="Compare"))
        r = self.start(mode="command", prompt="Compare", shortcut="source",commandId="c",pins=[pin["id"]])
        self.assertEqual(r["context"]["sources"][0]["header"], "Route\tTime")
        evidence = self.read("read_source",source=1,offset=-1)
        self.assertIn("East\t06:00",evidence["text"])
        self.assertNotIn("11:00",evidence["text"])

    def test_close_match_and_long_file_search(self):
        path = self.root / "travl_notes.md"
        path.write_text("x"*210000+"target")
        r = self.start(prompt="Consult travel_notes.md")
        self.assertEqual(r["context"]["fileMatch"]["suggestion"], path.name)
        page = self.read("search_artefact", path=path.name, offset=0, query="target")
        self.assertGreater(page["matches"][0]["offset"], 200000)
        with self.assertRaises(Invalid):
            self.read("search_artefact", path="unrelated.md",offset=0,query="test")
        self.store.update(r["id"], result=dict(answer="done"))
        (self.root / "travel_note.md").write_text("different")
        self.assertNotIn("fileMatch", self.start(prompt="Consult travel_notes.md")["context"])
        with self.assertRaises(Invalid):
            self.read("read_artefact",path=path.name,offset=0)

    def test_watchdog_counts_only_activity_for_current_turn(self):
        r = self.start()
        with patch("folio.agent.CodexRPC") as client, patch("folio.agent.time") as clock:
            def request(method, params, **kwargs):
                if method == "account/read":
                    return {"account": True}
                if method == "thread/start":
                    return {"thread":{"id":"a"}}
                if method == "turn/start":
                    emit = client.call_args.args[2]
                    def event(method, turn_id="b", **params):
                        emit(dict(method=method,params=dict(threadId="a",turnId=turn_id,**params)))
                    event("item/completed", item=dict(type="webSearch",query="public query",results=["discard"]))
                    event("item/agentMessage/delta",turn_id="different",delta="other task")
                    event("item/completed",item=dict(type="agentMessage",text=json.dumps(dict(answer="done"))))
                    event("turn/completed",turn=dict(id="b",status="completed"))
                    return {"turn":{"id":"b"}}
            client.return_value.request.side_effect = request
            def invoke(times):
                clock.monotonic.side_effect = times
                return live_reply(r, Event(), lambda data:self.store.update(r["id"],metadata=data), self.store)
            self.assertEqual(invoke([0,200,200,305,320,320,322]), {"answer":"done"})
            web = self.store.state()["runs"][-1]["webSearches"]
            self.assertEqual(web, [{"query":"public query","action":None}])
            with self.assertRaisesRegex(Invalid,"No Codex activity"):
                invoke([0,200,200,450,501])
            with self.assertRaisesRegex(Invalid,"30-minute"):
                invoke([0,1800])
            self.assertEqual(sum(call.args[0]=="turn/interrupt" for call in client.return_value.request.call_args_list),2)

    def test_rpc_tool_and_result_share_turn(self):
        r = self.start(document=True)
        with patch("folio.agent.CodexRPC") as client:
            def request(method, params):
                if method == "account/read":
                    return {"account": True}
                if method == "thread/start":
                    self.assertIn("read_passage", [t["name"] for t in params["dynamicTools"]])
                    return {"thread":{"id":"a"}}
                if method == "turn/start":
                    emit = client.call_args.args[2]
                    def event(method, **params):
                        return dict(method=method,params=dict(threadId="a",turnId="b",**params))
                    emit(event("item/agentMessage/delta",delta="interim"))
                    emit(event("item/completed",item=dict(type="agentMessage",phase="commentary",text="Looking for a passage.")))
                    emit(dict(event("item/tool/call",tool="read_passage",arguments=dict(number=20,offset=1)),id=1))
                    emit(dict(event("item/tool/call",tool="read_passage",arguments=dict(number=2,offset=0)),id=2))
                    emit(event("item/completed",item=dict(type="agentMessage",text=json.dumps(dict(answer="dawn")))))
                    emit(event("turn/completed",turn=dict(id="b",status="completed")))
                    return {"turn":{"id":"b"}}
            client.return_value.request.side_effect = request
            def record(meta):
                self.store.update(r["id"],metadata=meta)
            self.assertEqual(live_reply(r, Event(), record,self.store), dict(answer="dawn"))
            self.assertEqual(client.return_value.respond.call_count, 2)
            self.assertIn("dawn",str(client.return_value.respond.call_args))
            saved = self.store.state()["runs"][-1]
            self.assertEqual(saved["toolFailures"][0]["arguments"],dict(number=20,offset=1))
            self.assertEqual(saved["commentary"],"Looking for a passage.")
            self.assertEqual(saved["activity"],"read")
            self.assertNotIn("responding",saved)
            self.assertEqual(len(saved["reads"]),1)


class ProjectSwitch(unittest.TestCase):
    def test_boundary_and_lock(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            projects = Projects(root, True, 0)
            self.addCleanup(projects.close)
            token = projects.token
            for name in ("", "../escape", "/bad", ".hidden"):
                with self.assertRaises(Invalid):
                    projects.open(name, True)
            projects.open("Two", True)
            with self.assertRaises(Invalid):
                projects.check(token)
            self.assertEqual(projects.store.state()["doc"][0]["text"], "")
            (projects.store.root/"private.md").write_text("secret")
            with self.assertRaises(Invalid):
                Projects(projects.store.root, False, 0)
            projects.open("", False)
            self.assertEqual(projects.store.artefacts(dict(op="tree"))["items"], [])
            with self.assertRaises(LibraryError):
                projects.store.artefacts(dict(op="read",path="Folio Projects/Two/private.md"))
            self.assertEqual(projects.list()["choices"][-1]["name"],"Two")
            projects.close()

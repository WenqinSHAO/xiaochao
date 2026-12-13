"""Opt-in live model call with a temporary copy of the public fixture."""
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import time

from .agent import Agent
from .store import Store


def smoke(command=False):
    with TemporaryDirectory() as folder:
        path = Path(folder) / "smoke.sqlite"
        store = Store(path, True)
        agent = Agent(store)
        doc = store.state()["doc"]
        if command:
            prompt = "Make the paragraph about the bakery lights shorter, keeping the time of day."
            doc.append(dict(id="cmd", kind="note", text="@now " + prompt))
            data = dict(mode="command", shortcut="now", commandId="cmd", prompt=prompt)
        else:
            data = dict(mode="revise", target=doc[1]["id"], prompt="Shorten this paragraph to one sentence.")
        r = store.change(dict(op="start", rev=1, doc=doc, **data), agent.name)["run"]
        agent.start(r)
        while r["status"] == "working":
            time.sleep(.25)
            r = store.state()["runs"][0]
        if r["status"] != "ready":
            raise SystemExit(r.get("error", r["status"]))
        assert r["target"] == doc[1]["id"] and not r.get("insertId")
        store.change(dict(op="accept", rev=r["baseRev"], doc=doc, id=r["id"], text=r["proposal"]), agent.name)
        doc[1]["text"] = r["proposal"]
        assert Store(path).state()["doc"] == doc
        print("Live Codex proposal accepted and reopened:", r["proposal"])


def examples():
    # Keep both retries on disposable fixture text, including a Chinese block
    # immediately before the request to translate into Chinese.
    for prompt, index, expected in [
        ("translate the above line into chinese and add here", 3, "insert"),
        ("propose some alternative titles", 5, "answer"),
    ]:
        with TemporaryDirectory() as folder:
            store = Store(Path(folder) / "smoke.sqlite", True)
            agent = Agent(store)
            doc = store.state()["doc"]
            doc.insert(index, dict(id="cmd", kind="note", text="@now " + prompt))
            r = store.change(dict(op="start", rev=1, doc=doc, mode="command",
                                  shortcut="now", commandId="cmd", prompt=prompt), agent.name)["run"]
            agent.start(r)
            while r["status"] == "working":
                time.sleep(.25)
                r = store.state()["runs"][0]
            print(prompt, r.get("operation"), r.get("answer") or r.get("proposal") or r.get("error"))
            assert r.get("operation") == expected
            if expected == "insert":
                assert r["target"] == "cmd" and r["status"] == "ready"
            assert store.state()["doc"] == doc


def navigation():
    """The first match is absent from the initial excerpts. Later matches are visible."""
    with TemporaryDirectory() as folder:
        store = Store(Path(folder) / "smoke.sqlite")
        agent = Agent(store)
        doc = [dict(id="p"+str(i), kind="p", text=f"Day {i}. The morning ferry crossed the harbor.")
               for i in range(1, 241)]
        for n in (40, 180, 210, 220):
            doc[n-1]["text"] = f"Day {n}. There was a violinist who was waiting for a boat."
        prompt = "Shorten the first paragraph mentioning a violinist. Check earlier passages for that word."
        doc.append(dict(id="cmd", kind="note", text="@now "+prompt))
        r = store.change(dict(op="start", rev=1, doc=doc, mode="command",
                              shortcut="now", commandId="cmd", prompt=prompt), agent.name)["run"]
        assert not any(b["number"] == 40 for b in r["context"]["blocks"])
        agent.start(r)
        while r["status"] == "working":
            time.sleep(.25)
            r = store.state()["runs"][0]
        print([(step["tool"], step["arguments"]) for step in r.get("reads", [])])
        print(r.get("target"), r.get("proposal") or r.get("answer") or r.get("error"))
        assert r.get("target") == "p40" and r["status"] == "ready" and r["operation"] == "replace"
        assert store.state()["doc"] == doc


def sources(case="both"):
    """Exercise both source decisions without accessing the writer's library."""
    for expected, prompt in [
        ("insert", "Add one brief sentence here giving the time of the first ferry from the timetable."),
        ("todo", "Later, after the winter timetable arrives, compare these times and update the draft."),
    ]:
        if case not in ("both", expected):
            continue
        with TemporaryDirectory() as folder:
            store = Store(Path(folder) / "smoke.sqlite", True)
            source = store.artefacts(dict(op="add", kind="text", title="Timetable",
                                          raw="First ferry 06:15. Additional private material."))["source"]
            pin = store.artefacts(dict(op="pin", source=source["id"], start=0, end=18,
                                       text="First ferry 06:15."))["pins"][0]
            doc = store.state()["doc"]
            doc.append(dict(id="cmd", kind="note", text=prompt))
            agent = Agent(store)
            run = store.change(dict(op="start", rev=1, doc=doc, mode="command",
                                    prompt=prompt, shortcut="source", pins=[pin["id"]],
                                    commandId="cmd"), agent.name)["run"]
            assert "Additional private material" not in str(run["modelContext"])
            assert "todo" in run["modelContext"]["outputSchema"]["properties"]["operation"]["enum"]
            agent.start(run)
            while run["status"] == "working":
                time.sleep(.25)
                run = store.state()["runs"][0]
            print(run.get("operation"), run.get("proposal") or run.get("deferred", {}).get("text")
                  or run.get("answer") or run.get("error"))
            assert run.get("operation") == expected and run["manual"]
            assert run["status"] == ("queued" if expected == "todo" else "ready")
            assert store.state()["doc"] == doc


def project_output():
    with TemporaryDirectory() as folder:
        store = Store(Path(folder) / "smoke.sqlite")
        agent = Agent(store)
        prompt = ("In the project, create a CSV file called notes/Times.csv with the header "
                  "Route,Time and a single row East,06:00. Answer with its path.")
        run = store.change(dict(op="start", rev=1, doc=store.state()["doc"], mode="discuss",
                                prompt=prompt), agent.name)["run"]
        agent.start(run)
        while run["status"] == "working":
            time.sleep(.25)
            run = store.state()["runs"][0]
        if run["status"] != "answered":
            raise SystemExit(run.get("error", run["status"]))
        assert run.get("files") and run["files"][0]["path"] == "notes/Times.csv", run["answer"]
        source = store.artefacts(dict(op="read", path="notes/Times.csv"))["source"]
        assert source["rows"] == [["Route", "Time"], ["East", "06:00"]]
        print("Live Codex project output created and reopened.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--command", action="store_true")
    parser.add_argument("--examples", action="store_true")
    parser.add_argument("--navigate", action="store_true")
    parser.add_argument("--sources", nargs="?", const="both", choices=("both", "insert", "todo"))
    parser.add_argument("--output", action="store_true")
    args = parser.parse_args()
    if args.output:
        project_output()
    elif args.sources:
        sources(args.sources)
    elif args.navigate:
        navigation()
    elif args.examples:
        examples()
    else:
        smoke(args.command)

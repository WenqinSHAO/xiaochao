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


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--command", action="store_true")
    smoke(parser.parse_args().command)

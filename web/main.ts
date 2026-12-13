import { projects, Project } from "./projects";
import { workspace, Pin, Attachment } from "./workspace";
import { Node } from "prosemirror-model";
import { Decoration } from "prosemirror-view";
import { diffWordsWithSpace } from "diff";
import { editor, Block, Shortcut, parseShortcut } from "./editor";
import {
  inspectContext,
  ModelContext,
  Lookup,
  Read,
  Failure,
  WebAction,
  describeRead,
  describeWeb,
  describeFailure,
} from "./context";
import { $, el, button, details, icon } from "./ui";

type Mode = "discuss" | "revise";
type RevisionTarget = { mode: "revise"; target: string; base: Block };
type Discussion = { mode: "discuss" | "command"; target: string | null; base: Block | null };
type Run = (RevisionTarget | Discussion) & {
  id: string;
  baseRev: number;
  status: string;
  prompt: string;
  adapter: string;
  modelContext?: ModelContext;
  shortcut?: Shortcut["kind"] | "note" | "source";
  sources?: Pin[];
  deferred?: { text: string; modelContext: ModelContext; reads?: Read[] };
  manual?: boolean;
  commandId?: string;
  parentId?: string;
  lookup?: { number: number; modelContext: ModelContext };
  lookups?: Lookup[];
  reads?: Read[];
  evidence?: number[];
  support?: Block[];
  staleEvidence?: boolean;
  preceding?: string | null;
  insertId?: string;
  automatic?: boolean;
  proposal?: string;
  answer?: string;
  files?: { path?: string }[];
  error?: string;
  activity?: "read" | "web" | "blocked" | "final" | "file" | "commentary";
  commentary?: string;
  webSearches?: WebAction[];
  toolFailures?: Failure[];
  final?: string;
  revision?: number;
  overlap?: boolean;
  events: { status: string; at: number }[];
};
type Revision = {
  id: number;
  parent: number;
  doc: Block[];
  action: string;
  actor: string;
  at: number;
};
type State = {
  project: Project;
  commandVersion?: number;
  doc: Block[];
  rev: number;
  runs: Run[];
  adapter: string;
  history: Revision[];
  sourceNotes: Record<string, Pin[]>;
};
type Response = { sources?: Pin[]; rev: number; run?: Run; duplicate?: boolean };
const draftAccess = $<HTMLInputElement>("#document-access"),
  projectAccess = $<HTMLInputElement>("#project-access"),
  explore = $<HTMLInputElement>("#explore");
function access() {
  return { document: draftAccess.checked, projectAccess: projectAccess.checked };
}
const prompt = $<HTMLTextAreaElement>("#prompt"),
  panel = $("#panel"),
  log = $("#log");
const narrow = () => window.matchMedia("(max-width:840px)").matches;
const active = (r: Run) => ["working", "ready", "conflict"].includes(r.status);
const same = (b: Block | undefined, c: Block) =>
  b?.id === c.id && b.text === c.text && b.kind === c.kind;
const before = (b: Block) => b.text || "(empty paragraph)";
const stamp = (time: number) => new Date(time * 1000).toLocaleString();
const statusName = (s: string) =>
  ({
    queued: "Queued",
    dismissed: "Dismissed",
    adjusted: "Edited and accepted",
    conflict: "Target changed",
    ready: "Ready to review",
    working: "Working…",
    answered: "Discuss only",
    accepted: "Accepted",
    rejected: "Rejected",
    cancelled: "Cancelled",
    failed: "Failed",
    interrupted: "Interrupted",
  })[s] || s;
let side: ReturnType<typeof workspace>;
const sourceNotes = new Map<string, Pin[]>();
function updateReader() {
  side?.update(ed.get(), sourceNotes, runs);
}
let rev = 0,
  adapter = "",
  runs: Run[] = [],
  ed: ReturnType<typeof editor>;
let mode: Mode = "discuss",
  busy = false,
  historyOpen = false,
  pending = false,
  dirty = false,
  failed = false;
let touched = "",
  timer = 0,
  serial = Promise.resolve(),
  pollTimer = 0;
let draft: string | undefined;
let targetMissing = false;
let commandVersion = 0;
let detached = false;
let batch: string[] = [];
let launchedCommand = "";
let tasksOpen = false;
const queued = () => runs.filter((r) => r.status === "queued");
function current() {
  return runs.find(active);
}
function block(id: string) {
  return ed.get().find((b) => b.id === id);
}
function selected() {
  return block(ed.current().id);
}
function alertUser(message = "") {
  $("#error").hidden = !message;
  $("#error").textContent = message;
}
let projectToken = "";
class Rejected extends Error {}
async function request(path: string, data?: object) {
  const headers = new Headers();
  if (projectToken) headers.set("X-Folio-Project", projectToken);
  if (data) headers.set("Content-Type", "application/json");
  const res = await fetch(path, {
    headers,
    method: data ? "POST" : "GET",
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!res.headers.get("content-type")?.includes("application/json"))
    throw Error("Folio disconnected. Keep this tab open and copy unsaved text.");
  const result = await res.json();
  if (res.status === 409) throw new Rejected(result.error);
  if (!res.ok) throw Error(result.error || "Session expired. Open a new login link.");
  return result;
}
function saved() {
  const s = $("#save");
  if (failed) s.textContent = "Unsaved";
  else if (pending || dirty) s.textContent = "Saving…";
  else s.replaceChildren(icon("saved"), "Saved");
}
const words = new Intl.Segmenter(undefined, { granularity: "word" });
function updateCount() {
  const text = ed
    .get()
    .filter((b) => b.kind !== "note")
    .map((b) => b.text)
    .join(" ");
  let count = 0;
  for (const part of words.segment(text)) if (part.isWordLike) count++;
  $("#count").textContent = count + " word" + (count === 1 ? "" : "s");
  document.title =
    (ed
      .get()
      .find((b) => b.kind === "h1")
      ?.text.slice(0, 60) || "Untitled") + " · Folio";
}
function staleSupport(r: Run) {
  if (!r.support || !r.commandId) return false;
  const doc = ed.get();
  const index = doc.findIndex((b) => b.id === r.commandId);
  const previous = doc
    .slice(0, index)
    .reverse()
    .find((b) => b.kind !== "note" && b.text.trim());
  return (
    (previous?.id ?? null) !== r.preceding ||
    r.support.some(
      (expected) =>
        !same(
          doc.find((b) => b.id === expected.id),
          expected,
        ),
    )
  );
}
function observeTarget() {
  const r = current();
  if (r?.mode === "revise" && !same(block(r.target), r.base)) touched = r.id;
  if (r && !r.manual && staleSupport(r)) {
    r.manual = r.staleEvidence = true;
    stopInsertion();
    queueMicrotask(() => ed.refresh());
  }
}
function changed(action: string) {
  updateCount();
  updateReader();
  if (action === "Accepted") return;
  const old = touched;
  observeTarget();
  const r = current();
  const missing = r?.mode === "revise" && !block(r.target);
  if (old !== touched || missing !== targetMissing)
    queueMicrotask(() => {
      ed.refresh();
      conversation();
    });
  dirty = true;
  saved();
  clearTimeout(timer);
  if (action === "Undo" || action === "Redo") void change({ op: "save", action });
  else timer = window.setTimeout(() => flush(), 430);
}
function flush() {
  if (ed.view.composing) {
    clearTimeout(timer);
    timer = window.setTimeout(() => flush(), 200);
  } else if (dirty) void change({ op: "save" });
  return serial;
}
// Serialize immutable snapshots. A response never replaces the live editor state.
function change(command: { op: string; [key: string]: unknown }, snapshot = ed.get()) {
  clearTimeout(timer);
  dirty = false;
  pending = true;
  saved();
  const touch = touched;
  const job = serial
    .then(async () => {
      if (failed) return;
      const input = { doc: snapshot, rev, touched: touch };
      let response: Response;
      try {
        response = await request("/change", { ...command, ...input });
      } catch (error) {
        // A rejected task transaction rolls back its document save too. Retry just
        // the version-checked save, never a turn or an optimistic acceptance.
        if (
          !(error instanceof Rejected) ||
          !(command.shortcut || ["run-task", "dismiss", "attach"].includes(command.op))
        )
          throw error;
        response = await request("/change", { ...input, op: "save" });
        batch = [];
        alertUser(
          (command.op === "attach" ? "Excerpt not attached. " : "Task not started. ") +
            error.message +
            " Your writing was saved.",
        );
      }
      if (response.duplicate && command.op === "accept")
        throw Error("Request was already decided. Reload to review the saved version.");
      if (command.op === "attach" && response.sources)
        sourceNotes.set(String(command.commandId), response.sources);
      rev = response.rev;
      const r = response.run;
      if (command.op === "accept" && r?.status !== "accepted" && r?.status !== "adjusted")
        throw Error("Acceptance could not be confirmed. Reload to compare the saved text.");
      if (r) {
        if (r.manual && r.id === autoId) {
          stopInsertion();
          queueMicrotask(() => ed.refresh());
        }
        if (r.mode === "command" && command.op === "start" && r.shortcut === "now" && !r.manual)
          launchedCommand = r.id;
        const index = runs.findIndex((v) => v.id === r.id);
        const previous = runs[index]?.status;
        if (index < 0) runs.push(r);
        else runs[index] = r;
        if (command.op !== "save" || previous !== r.status) {
          showResult(r);
        }
        if (r.status === "working") poll();
      }
    })
    .catch((err) => {
      failed = true;
      alertUser(String(err.message) + " Local edits may be unsaved. Copy them before reloading.");
    })
    .finally(() => {
      if (serial === job) pending = false;
      saved();
    });
  serial = job;
  return job;
}
window.addEventListener("beforeunload", (event) => {
  if (dirty || pending || failed) {
    event.preventDefault();
    event.returnValue = true;
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && ed) flush();
});

// A save can deliver the first completed proposal just as polling can.
function showResult(r: Run) {
  observeTarget();
  if (r.id === launchedCommand && r.status !== "working") {
    launchedCommand = "";
    if (r.status === "ready" && r.insertId && r.target === r.commandId && !r.manual && !conflict(r))
      armInsertion(r.id);
  }
  render();
  if (!busy) advanceBatch(r);
}
function advanceBatch(r: Run) {
  if (batch[0] !== r.id || active(r)) return;
  if (["answered", "accepted", "adjusted", "rejected"].includes(r.status)) batch.shift();
  else batch = [];
  if (batch.length) void runTask(batch[0]);
}

function latestAction(r: Run) {
  const read = r.reads?.at(-1),
    web = r.webSearches?.at(-1);
  switch (r.activity) {
    case "final":
      return "Writing the reply…";
    case "commentary":
      return r.commentary;
    case "file":
      return "Created " + r.files?.at(-1)?.path;
    case "read":
      if (read) return describeRead(read);
      break;
    case "web":
      if (web) return describeWeb(web);
      break;
    case "blocked":
      return "Codex is still working…";
  }
  return r.adapter + " is working…";
}

function progress(r: Run) {
  const status = el("div", "", "run-progress");
  const latest = el("span", "", "last-action");
  latest.setAttribute("role", "status");
  const timer = el("small");
  timer.id = "elapsed";
  const issue = el("small", "", "run-warning");
  status.append(latest, timer, issue);
  updateProgress(status, r);
  return status;
}

function updateProgress(status: HTMLElement, r: Run) {
  const seconds = Math.max(0, Math.floor(Date.now() / 1000 - r.events[r.events.length - 1].at));
  const timer = status.querySelector("#elapsed")!;
  timer.textContent =
    seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";
  const latest = status.querySelector<HTMLElement>(".last-action")!;
  const label = latestAction(r) || "Codex is working…";
  if (latest.textContent !== label) {
    latest.textContent = label;
    latest.title = label;
  }
  const issue = status.querySelector<HTMLElement>(".run-warning")!;
  const failure = r.toolFailures?.at(-1);
  issue.hidden = !failure;
  if (failure) issue.textContent = describeFailure(failure);
}

function poll() {
  clearTimeout(pollTimer);
  pollTimer = window.setTimeout(async () => {
    const r = current();
    if (!r || r.status !== "working" || failed) return;
    if (ed.view.composing || busy) {
      poll();
      return;
    }
    try {
      const data: State = await request("/state");
      saved();
      const next = data.runs.find((a) => a.id === r.id);
      if (current() !== r || busy || ed.view.composing) {
        poll();
        return;
      }
      if (next && next.status !== "working") {
        runs[runs.indexOf(r)] = next;
        showResult(next);
        return;
      }
      if (next) {
        Object.assign(r, next);
        const status = $(".run-progress");
        if (status) updateProgress(status, next);
      }
    } catch {
      if (!failed) $("#save").textContent = "Reconnecting…";
    }
    poll();
  }, 400);
}

function openPanel(show: boolean, history = false) {
  if (show && side?.overlay()) side.close();
  historyOpen = history && show;
  panel.hidden = !show;
  $("#assistant").setAttribute("aria-expanded", String(show && !historyOpen));
  $("#history").setAttribute("aria-pressed", String(historyOpen));
  $("#panel-title").textContent = historyOpen ? "Revision history" : "Codex";
  $("#timeline").hidden = !historyOpen;
  $("#adapter").textContent = adapter === "Codex" || historyOpen ? "" : adapter;
  log.hidden = historyOpen;

  compose();
  if (show && !historyOpen) log.scrollTop = log.scrollHeight;
}
function attachment(b: Block | undefined) {
  if (!b || b.kind === "note" || (mode === "discuss" && (detached || !b.text))) return null;
  return b;
}
function setDetached(value: boolean) {
  detached = value;
  draftAccess.checked = !value;
  if (value) explore.checked = projectAccess.checked = false;
  ed.refresh();
  $("#excerpt").hidden = true;
  compose();
  prompt.focus();
}
function compose() {
  const b = selected(),
    r = current();
  $("#assistant").classList.toggle("has-work", !!r && !r.commandId);
  $("#locate-command").hidden = !r?.commandId;
  $("#revise").hidden = !!r?.commandId;
  if (r?.commandId)
    $("#locate-command span").textContent = r.status === "working" ? "Working…" : "Review";
  const count = queued().length;
  $("#task-count").textContent = count ? String(count) : "";
  $("#todos").hidden = !count;
  const ok = !!b && b.kind !== "note";
  prompt.disabled = busy || failed;
  const revise = mode === "revise";
  const empty = !b?.text;
  $("#compose").hidden = historyOpen || !!r;
  $<HTMLButtonElement>("#revise").disabled = !ok || !!r || busy;
  $("#revise span").textContent = empty ? "Draft" : "Revise";
  $("#discuss").setAttribute("aria-pressed", String(!revise));
  $("#rewrite").setAttribute("aria-pressed", String(revise));
  const passage = attachment(b);
  $("#attachment").hidden = !passage && !revise;
  $("#remove-context").hidden = revise || !passage;
  $("#attach").hidden = revise || !!passage || !ok || empty;
  if (!passage) $("#excerpt").hidden = true;
  $("#context").setAttribute("aria-expanded", String(!$("#excerpt").hidden));
  const excerpt = passage ? before(passage) : revise ? "Choose a manuscript paragraph" : "";
  $("#scope").textContent = passage
    ? "1 block attached"
    : revise
      ? "Choose a block"
      : draftAccess.checked
        ? "Draft access"
        : projectAccess.checked
          ? "Project access"
          : "Question only";
  $<HTMLButtonElement>("#preview-context").disabled = busy || (revise && !passage);
  $("#context").textContent = excerpt;
  $("#excerpt").textContent = excerpt;
  $("#hint").textContent = revise
    ? empty
      ? "Draft in empty block"
      : "Replace this paragraph"
    : "Discuss only · no edits";
  prompt.placeholder = revise
    ? "How should this read?"
    : passage
      ? "Ask about this paragraph…"
      : "Ask a question…";
  $<HTMLButtonElement>("#send").disabled =
    (revise && !passage) || busy || !prompt.value.trim() || failed;
}
function setMode(m: Mode) {
  mode = m;
  openPanel(true);
  prompt.focus();
}
async function start() {
  const b = attachment(selected());
  if ((!b && mode === "revise") || busy || current() || failed || !prompt.value.trim()) return;
  const instruction = prompt.value.trim();
  alertUser();
  busy = true;
  compose();
  touched = "";
  draft = undefined;
  await change({ op: "start", target: b?.id ?? null, mode, prompt: instruction, ...access() });
  busy = false;
  if (!failed) {
    prompt.value = "";
    $("#excerpt").hidden = true;
    if (narrow()) openPanel(false);
  }
  compose();
}
function conflict(r: Run) {
  return r.status === "conflict" || r.overlap || r.id === touched;
}
// Only the tab that issued this insertion may count down. A restored proposal
// always waits for manual review. Count visible time, never background time.
let autoId = "",
  autoTimer = 0;
function stopInsertion() {
  clearInterval(autoTimer);
  autoId = "";
}
function armInsertion(id: string) {
  stopInsertion();
  autoId = id;
  let remaining = 10000;
  autoTimer = window.setInterval(() => {
    const r = current();
    if (!r || r.id !== id || !r.insertId || conflict(r) || failed || draft !== undefined)
      return stopInsertion();
    const clock = $(".insert-clock span");
    if (!clock || r.status !== "ready") return;
    const rect = clock.getBoundingClientRect();
    const visible =
      !document.hidden &&
      document.hasFocus() &&
      !busy &&
      !ed.view.composing &&
      !document.querySelector("dialog[open]") &&
      rect.top > $("#tools").getBoundingClientRect().bottom &&
      rect.bottom < window.innerHeight &&
      document.elementFromPoint(rect.left + 2, rect.top + 2) === clock;
    if (visible) remaining -= 250;
    clock.textContent = (visible ? "Insert in " : "Paused · ") + Math.ceil(remaining / 1000) + "s";
    if (remaining <= 0) void decide(r, "accept", r.proposal, true);
  }, 250);
}
async function decide(r: Run, op: string, text?: string, automatic = false) {
  if (busy || failed || ed.view.composing || current()?.id !== r.id) return;
  const snapshot = ed.get();
  if (op === "accept") {
    if (r.mode !== "revise" || (automatic && (r.manual || staleSupport(r)))) return;
    if (conflict(r) || !same(block(r.target), r.base)) return;
    if (!text?.trim() || /[\r\n]/.test(text) || text === r.base.text) {
      alertUser("Use a single paragraph with new wording.");
      return;
    }
    // Queue subsequent typing after the acceptance snapshot.
    busy = true;
    if (r.insertId) ed.insertAfter(r.target, r.insertId, text);
    else ed.replace(r.target, text);
    if (!automatic) ed.view.focus();
  } else busy = true;
  if (op === "cancel") batch = [];
  alertUser();
  if (r.insertId) stopInsertion();
  await change({ op, id: r.id, text, automatic }, snapshot);
  busy = false;
  draft = undefined;
  render();
  const decided = runs.find((run) => run.id === r.id);
  if (decided) advanceBatch(decided);
}
function compare(r: Run & RevisionTarget, b: Block) {
  const area = el("div", "", "review");
  area.contentEditable = "false";
  area.setAttribute("role", "group");
  area.setAttribute("aria-label", "Review suggestion");
  const actions = el("div", "", "actions");
  if (conflict(r) || !same(b, r.base)) {
    area.append(
      el("div", "Target changed", "label"),
      el("p", "Original · " + before(r.base)),
      el("p", "Current · " + before(b)),
      el("p", "Suggested · " + r.proposal),
    );
    if (!r.insertId && b.kind !== "note" && !batch.length)
      actions.append(
        button(
          "Retry on current text",
          async () => {
            await decide(r, "reject");
            if (!failed) {
              ed.jump(r.target);
              prompt.value = r.prompt;
              setMode("revise");
              await start();
            }
          },
          true,
        ),
      );
    actions.append(button("Discard", () => decide(r, "reject")));
  } else {
    area.append(el("div", r.adapter + (r.insertId ? " · insert below" : " suggestion"), "label"));
    if (r.staleEvidence)
      area.append(el("p", "Supporting text changed. Review before inserting.", "meta"));
    if (draft === undefined) {
      const proposal = el("div");
      const diff = el("details");
      diff.append(el("summary", "Compare changes"));
      // Bound tokenization and edit distance on the UI thread. Only emphasis is optional.
      const original = r.insertId ? "" : r.base.text,
        proposed = r.proposal!;
      const parts =
        original.length + proposed.length <= 32768
          ? diffWordsWithSpace(original, proposed, { maxEditLength: 256 })
          : undefined;
      if (!parts) {
        proposal.textContent = proposed;
        diff.append(el("p", "Original · " + before(r.base)), el("p", "Suggested · " + proposed));
      }
      for (const part of parts ?? []) {
        if (!part.removed) proposal.append(el(part.added ? "ins" : "span", part.value));
        diff.append(el(part.added ? "ins" : part.removed ? "del" : "span", part.value));
      }
      area.append(proposal);
      if (!r.insertId) area.append(diff);
      if (r.insertId && autoId === r.id) {
        const clock = el("div", "", "insert-clock");
        clock.append(
          el("span", "Insert in 10s"),
          button("Review manually", () => {
            stopInsertion();
            clock.remove();
          }),
        );
        area.append(clock);
      }
      actions.append(
        button("Accept", () => decide(r, "accept", r.proposal), true),
        button("Edit", () => {
          stopInsertion();
          draft = r.proposal;
          ed.refresh();
          $<HTMLTextAreaElement>(".review textarea")?.focus();
        }),
      );
    } else {
      const input = document.createElement("textarea");
      input.rows = 4;
      input.setAttribute("aria-label", "Edit proposal");
      input.value = draft;
      input.oninput = () => {
        draft = input.value;
      };
      area.append(input);
      actions.append(
        button("Accept edit", () => decide(r, "accept", input.value), true),
        button("Reset", () => {
          draft = undefined;
          ed.refresh();
        }),
      );
    }
    actions.append(button("Reject", () => decide(r, "reject")));
  }
  area.append(actions);
  return area;
}
async function removeNote(id: string, task?: Run) {
  if (busy || failed || ed.view.composing || (task && (active(task) || batch.includes(task.id))))
    return;
  busy = true;
  ed.removeNote(id);
  await change(task?.status === "queued" ? { op: "dismiss", id: task.id } : { op: "save" });
  busy = false;
  render();
}

function followUp(r: Run) {
  const box = el("div", "", "follow-up");
  const input = document.createElement("textarea");
  input.rows = 2;
  input.maxLength = 12000;
  input.placeholder = "Reply to this answer…";
  input.setAttribute("aria-label", "Follow-up");
  const send = () => {
    const instruction = input.value.trim();
    if (!instruction || busy || failed || current()) return;
    void submitShortcut({ kind: "now", commandId: r.commandId!, instruction }, r.id);
  };
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      box.remove();
      ed.view.focus();
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };
  box.append(input, button("Send", send, true));
  return box;
}

function retryCommand(id: string, actions: HTMLElement) {
  actions.append(
    button("Retry @now", () => {
      if (busy || failed || current() || ed.view.composing) return;
      const command = parseShortcut(block(id)?.text || "", id);
      if (command?.kind !== "now" || !command.instruction)
        return alertUser("Enter an @now instruction to retry.");
      void submitShortcut(command);
    }),
  );
}

function inlineNote(id: string, task: Run | undefined, targetExists: boolean, action: string) {
  const area = el("div", "", "note-tools");
  area.contentEditable = "false";
  area.dataset.note = id;
  const actions = el("div", "", "note-actions");
  const sources = task?.sources || sourceNotes.get(id);
  if (sources) {
    const links = el("div", "", "source-links");
    sources.forEach((pin, i) => {
      const link = button(i + 1 + " · " + pin.title, () => side.open(pin.source, pin));
      link.title = pin.text;
      links.append(link);
    });
    area.append(links);
    if (!task) {
      const preview = button("Preview context", () => void sourceRequest(id, true));
      preview.className = "source-preview";
      const send = button(action, () => void sourceRequest(id, false), true);
      send.classList.add("source-send");
      actions.append(preview, send);
    }
  }
  if (task) {
    if (task.deferred && task.status === "queued")
      area.append(el("div", task.deferred.text, "deferred-task"));
    if (task.parentId) {
      const parent = runs.find((r) => r.id === task.parentId);
      if (parent) area.append(details("Previous answer", parent.answer || ""));
      area.append(el("div", task.prompt, "follow-up-prompt"));
    }
    if (task.answer || task.error) {
      const reply = agentResponse(task, "inline-answer");
      reply.setAttribute("role", "status");
      area.append(reply);
      if (task.answer && !current())
        actions.append(
          button("Reply", () => {
            if (!area.querySelector(".follow-up")) area.append(followUp(task));
            area.querySelector("textarea")?.focus();
          }),
        );
    }
    if (
      task.shortcut === "now" &&
      !task.parentId &&
      !current() &&
      ["failed", "interrupted", "cancelled"].includes(task.status)
    )
      retryCommand(id, actions);
    if (task.status === "queued") actions.append(taskActions(task, true));
    if (task.status === "working") {
      area.append(progress(task));
      actions.append(button("Stop", () => decide(task, "cancel")));
    } else if (active(task) && task.mode === "revise") {
      if (!targetExists) {
        area.append(details("Target deleted · suggested wording", task.proposal!));
        actions.append(button("Discard", () => decide(task, "reject")));
      } else if (task.target !== id) {
        actions.append(button("Review edit", () => jump(task), true));
      }
    }
    actions.append(savedContext(task));
  }
  if (!sources && (!task || task.shortcut === "note") && !current()) {
    const propose = button("Propose edit", () => {
      const instruction = block(id)?.text.trim();
      if (!instruction) return alertUser("Write an editorial note first.");
      if (instruction.length > 12000) return alertUser("Shorten the note to 12,000 characters.");
      if (!busy && !current() && !failed)
        void submitShortcut({ kind: "note", commandId: id, instruction });
    });
    propose.title = "Send this note and relevant manuscript passages for a suggestion";
    actions.append(propose);
  }
  if (!task || (!active(task) && !batch.includes(task.id))) {
    const remove = button("Remove", () => removeNote(id, task));
    remove.title = "Remove from document · Undo restores the note";
    actions.append(remove);
  }
  area.append(actions);
  return area;
}

function decorations(doc: Node) {
  const r = current(),
    out: Decoration[] = [];
  const commands = new Map(runs.filter((x) => x.commandId).map((x) => [x.commandId, x]));
  const targetExists =
    r?.mode === "revise" && doc.content.content.some((node) => node.attrs.id === r.target);
  doc.forEach((node, pos) => {
    if (node.attrs.kind !== "note") return;
    const id = node.attrs.id;
    const task = commands.get(id);
    const action =
      sourceNotes.has(id) && parseShortcut(node.textContent, id)?.kind === "todo"
        ? "Queue to-do"
        : "Ask Codex";
    if (!task && sourceNotes.has(id)) {
      out.push(
        Decoration.node(pos, pos + node.nodeSize, {
          class: "source-note",
          "data-empty": node.textContent ? "false" : "true",
        }),
      );
    }
    if (task) {
      const label = task.automatic
        ? "Inserted"
        : task.status === "answered"
          ? "Answered"
          : statusName(task.status);
      out.push(
        Decoration.node(pos, pos + node.nodeSize, {
          class: "command-note",
          "data-status": task.shortcut === "note" ? "Editorial note · " + label : label,
          "data-action": task.shortcut || "now",
        }),
      );
    }
    out.push(
      Decoration.widget(pos + node.nodeSize, () => inlineNote(id, task, !!targetExists, action), {
        key: [
          "note",
          id,
          sourceNotes.has(id),
          action,
          task?.id,
          task?.status,
          r?.id,
          targetExists,
          batch.includes(task?.id || ""),
        ].join(":"),
        side: -1,
        stopEvent: () => true,
        ignoreSelection: true,
      }),
    );
  });
  if (r?.mode !== "revise" || (busy && r.status !== "working")) return out;
  doc.forEach((n, pos) => {
    if (n.attrs.id !== r.target) return;
    const working = r.status === "working";
    const changed = conflict(r) || n.textContent !== r.base.text || n.attrs.kind !== r.base.kind;
    const end = pos + n.nodeSize;
    if (!changed)
      out.push(
        Decoration.node(pos, end, {
          class: "target" + (working ? " working" : ""),
          "data-working": r.adapter + " drafting…",
        }),
      );
    if (!working)
      out.push(
        Decoration.widget(
          end,
          () => compare(r, { kind: n.attrs.kind, id: r.target, text: n.textContent }),
          {
            key: [
              r.id,
              n.attrs.kind,
              changed,
              changed ? n.textContent : "",
              r.staleEvidence,
              draft !== undefined,
            ].join(":"),
            side: -1,
            stopEvent: () => true,
            ignoreSelection: true,
          },
        ),
      );
  });
  return out;
}
function jump(r: Run & RevisionTarget) {
  if (narrow()) openPanel(false);
  ed.jump(r.target);
  $("#editor .review")?.scrollIntoView({ block: "center" });
}
function savedContext(r: Run) {
  const context = r.modelContext;
  // Older runs have no saved instructions. Never substitute today's template.
  if (!context)
    return r.base
      ? details("Context supplied · r" + r.baseRev, before(r.base))
      : el("p", "No passage attached", "meta");
  const link = button("View context · r" + r.baseRev, () => {
    const saved = runs.find((item) => item.id === r.id) ?? r;
    return inspectContext(
      context,
      r.mode,
      r.adapter,
      r.baseRev,
      r.lookup,
      r.lookups,
      saved.reads ?? (saved.status === "queued" ? saved.deferred?.reads : []),
      saved.evidence,
      saved.toolFailures,
      saved.webSearches,
    );
  });
  link.className = "context-link";
  link.setAttribute("aria-haspopup", "dialog");
  return link;
}
function shortcutBlocked(command: Shortcut) {
  if (commandVersion !== 4) return "Restart Folio to enable commands. Shift+Enter keeps this text.";
  if (failed) return "Saving is unavailable. Keep this line until reconnected.";
  if (!command.instruction) return "Type an instruction.";
  if (command.instruction.length > 12000) return "Shorten this instruction to 12,000 characters.";
  return "";
}
function shortcutHint(command: Shortcut) {
  const operation = command.kind === "todo" || current() || busy ? "Save for later" : "Run now";
  return "Enter · " + operation + " · Auto-select passages   /   Shift+Enter · Keep text";
}
async function submitShortcut(
  command: Omit<Shortcut, "kind"> & { kind: "now" | "todo" | "note" | "source" },
  parentId?: string,
) {
  const { kind, commandId, instruction } = command;
  const queue = kind === "todo" || !!current() || busy;
  if (kind === "source" && queue) return alertUser("Finish the open request or use @todo.");
  if (!queue) {
    busy = true;
    draft = undefined;
    touched = "";
  }
  alertUser();

  await change({
    op: queue ? "queue" : "start",
    mode: "command",
    shortcut: kind,
    attached: !parentId && sourceNotes.has(commandId) && block(commandId)?.kind === "note",
    commandId,
    parentId,
    projectAccess: projectAccess.checked,
    prompt: instruction,
  });
  if (!queue) busy = false;
  ed.refresh();
}
async function runTask(id: string) {
  if (current() || busy || failed) return;
  busy = true;
  compose();
  touched = "";
  draft = undefined;
  await change({ op: "run-task", id });
  busy = false;
  if (failed) batch = [];
  compose();
}
function taskActions(r: Run, inline = false) {
  const actions = el("div", "", "task-row");
  if (!current()) actions.append(button("Run", () => runTask(r.id)));
  if (!inline && !batch.includes(r.id))
    actions.append(
      button("Dismiss", async () => {
        if (busy || failed) return;
        busy = true;
        await change({ op: "dismiss", id: r.id });
        busy = false;
        render();
      }),
    );
  return actions;
}

function taskList() {
  const tasks = $("#tasks");
  const waiting = queued();
  if (!waiting.length) tasksOpen = false;
  tasks.hidden = !tasksOpen;
  $("#todos").setAttribute("aria-expanded", String(tasksOpen));
  tasks.replaceChildren();
  if (!tasksOpen) return;
  const heading = el("div", "", "task-row");
  heading.append(el("strong", "To-dos · " + waiting.length));
  if (!current()) {
    heading.append(
      button(
        "Run all",
        () => {
          if (busy || current() || failed) return;
          tasksOpen = false;
          taskList();
          batch = waiting.map((r) => r.id);
          void runTask(batch[0]);
        },
        true,
      ),
    );
  } else if (batch.length > 1) heading.append(el("small", "Batch in progress"));
  heading.append(
    button("Close", () => {
      tasksOpen = false;
      taskList();
    }),
  );
  tasks.append(heading);
  for (const r of waiting) {
    const row = el("div", "", "task");
    const go = () => {
      tasksOpen = false;
      taskList();
      ed.jump(r.commandId!);
    };
    const task = r.deferred?.text || r.prompt;
    const label = r.commandId && block(r.commandId) ? button(task, go) : el("div", task);
    const actions = taskActions(r);
    if (r.commandId && block(r.commandId)?.kind === "note" && !batch.includes(r.id))
      actions.append(button("Remove", () => removeNote(r.commandId!, r)));
    actions.prepend(savedContext(r));
    row.append(label, actions);
    tasks.append(row);
  }
}

function conversation() {
  const open = current();
  targetMissing = open?.mode === "revise" && !block(open.target);
  taskList();
  log.replaceChildren();

  // Deferred requests belong at their actual dispatch time in the conversation.
  const notes = new Set(
    ed
      .get()
      .filter((b) => b.kind === "note")
      .map((b) => b.id),
  );
  const messages = runs.filter(
    (r) =>
      r.status !== "queued" &&
      r.status !== "dismissed" &&
      (!r.commandId || (active(r) && !notes.has(r.commandId))),
  );
  if (!messages.length) log.append($<HTMLTemplateElement>("#welcome").content.cloneNode(true));
  const started = (r: Run) => r.events.find((e) => e.status === "working")?.at ?? 0;
  messages.sort((a, b) => started(a) - started(b));
  for (const r of messages) {
    const row = el("article");
    row.append(
      el("div", (r.shortcut ? "@" + r.shortcut + " " : "") + r.prompt, "request"),
      savedContext(r),
    );
    const changed = active(r) && conflict(r);
    row.append(
      el(
        "strong",
        r.adapter +
          " · " +
          (changed
            ? "Target changed"
            : r.automatic
              ? "Inserted after countdown"
              : statusName(r.status)),
      ),
    );

    if (r.answer || r.error) row.append(agentResponse(r, "reply"));
    if (r.proposal && !active(r)) row.append(details("Original suggestion", r.proposal));
    const actions = el("div", "", "actions");
    if (active(r)) {
      if (r.status === "working") {
        if (r.mode === "revise" && block(r.target))
          actions.append(button("Jump to target", () => jump(r)));
        actions.append(button("Stop", () => decide(r, "cancel")));
        row.append(progress(r));
      } else if (r.mode === "revise" && block(r.target)) {
        actions.append(button("Review in document", () => jump(r), true));
      } else {
        row.append(
          el("p", "The target was deleted. Your suggestion is kept here."),
          details("Suggested wording", r.proposal!),
        );
        actions.append(button("Discard", () => decide(r, "reject")));
      }
    } else if (
      ["failed", "cancelled", "interrupted"].includes(r.status) &&
      !current() &&
      !r.insertId &&
      (!r.target || block(r.target))
    ) {
      actions.append(
        button("Use instruction again", () => {
          if (r.target) ed.jump(r.target);
          if (r.mode === "discuss") detached = !r.target;
          prompt.value = r.prompt;
          setMode(r.mode === "revise" ? "revise" : "discuss");
        }),
      );
    }
    row.append(actions);
    log.append(row);
  }
  log.scrollTop = log.scrollHeight;
}
function render() {
  updateReader();
  ed.refresh();
  conversation();
  compose();
}
async function historyView() {
  if (historyOpen) {
    openPanel(false);
    return;
  }
  await flush();
  const data: State = await request("/history");
  const t = $("#timeline");
  t.replaceChildren(el("h3", "Document versions"));
  data.history.forEach((v, i) => {
    const old = data.history[i + 1]?.doc || [];
    const d = details(
      "r" + v.id + " · " + v.action + " · " + v.actor,
      stamp(v.at) + (v.parent ? " · from r" + v.parent : ""),
    );
    for (const b of v.doc) {
      const prev = old.find((p) => p.id === b.id);
      if (!same(prev, b)) {
        if (prev) d.append(el("del", before(prev)), el("br"));
        d.append(el("ins", b.kind + " · " + before(b)), el("br"));
      }
    }
    for (const b of old) if (!v.doc.some((p) => p.id === b.id)) d.append(el("del", before(b)));
    d.append(details("Full version", v.doc.map((b) => b.kind + " · " + b.text).join("\n\n")));
    t.append(d);
  });
  t.append(el("h3", "Requests and decisions"));
  for (const r of data.runs.reverse()) {
    const d = details(
      (r.automatic ? "Inserted after countdown" : statusName(r.status)) + " · " + r.prompt,
      r.base
        ? "Based on r" + r.baseRev + " · " + r.adapter + "\n" + before(r.base)
        : r.adapter + " · Based on r" + r.baseRev,
    );
    if (r.modelContext) d.append(savedContext(r));
    if (r.deferred)
      d.append(
        el("p", "Deferred · " + r.deferred.text),
        button("Initial context", () =>
          inspectContext(
            r.deferred!.modelContext,
            "command",
            r.adapter,
            r.baseRev,
            undefined,
            [],
            r.deferred!.reads,
          ),
        ),
      );
    if (r.proposal) d.append(el("p", "Original suggestion\n" + r.proposal));
    if (r.final) d.append(el("p", "Accepted in r" + r.revision + "\n" + r.final));
    if (r.answer || r.error) d.append(el("p", r.answer || r.error));
    r.events.forEach((e) =>
      d.append(el("div", stamp(e.at) + " · " + statusName(e.status), "meta")),
    );
    t.append(d);
  }
  openPanel(true, true);
}
function agentResponse(r: Run, cls: string) {
  const reply = el("div", r.answer || r.error, cls);
  const links = el("div", "", "source-links");
  for (const { path } of r.files || []) {
    if (path) links.append(button(path, () => side.open(path)));
  }
  if (links.childElementCount) reply.append(links);
  return reply;
}

async function comment(refs: Attachment, prefix: string) {
  if (failed || ed.view.composing || busy) return alertUser("Finish the current action first.");
  const commandId = crypto.randomUUID();
  const anchor = ed.current().id;
  alertUser();
  ed.insertAfter(anchor, commandId, prefix, "note");
  await change({ op: "attach", commandId, ...refs });
  render();
  if (sourceNotes.has(commandId) && ed.current().id === anchor) ed.jump(commandId, true);
}

async function sourceRequest(commandId: string, preview: boolean) {
  const text = block(commandId)?.text || "";
  const command = parseShortcut(text, commandId) || {
    kind: "source" as const,
    commandId,
    instruction: text.trim(),
  };
  const { kind, instruction } = command;
  if (!instruction && (!preview || kind !== "source"))
    return alertUser("Write a comment or instruction first.");
  if (instruction.length > 12000) return alertUser("Shorten the instruction to 12,000 characters.");
  if (!preview && !failed && !busy) return submitShortcut(command);
  if (!preview) return;
  const data = {
    op: "preview",
    projectAccess: projectAccess.checked,
    attached: true,
    commandId,
    shortcut: kind,
    prompt: instruction,
    doc: ed.get(),
  };
  await inspectContext(request("/library", data), "command", adapter);
}

async function boot() {
  const state: State = await request("/state");
  projectToken = state.project.token;
  projects(
    state.project,
    request,
    () => ed.get(),
    async () => {
      if (busy || ed.view.composing || current()?.status === "working")
        throw Error("Finish the current action before switching.");
      if (
        draft !== undefined ||
        prompt.value.trim() ||
        Array.from(document.querySelectorAll<HTMLTextAreaElement>(".follow-up textarea")).some(
          (t) => t.value.trim(),
        )
      )
        throw Error("Finish or clear your unsent draft before switching.");
      await flush();
      if (failed || dirty || pending) throw Error("Save your writing before switching.");
    },
  );
  commandVersion = state.commandVersion ?? 0;
  rev = state.rev;
  runs = state.runs;
  adapter = state.adapter;
  for (const [id, refs] of Object.entries(state.sourceNotes)) sourceNotes.set(id, refs);
  ed = editor(state.doc, {
    linkedNote: (id) => sourceNotes.has(id) && !runs.some((r) => r.commandId === id),
    change: changed,
    shortcut: submitShortcut,
    shortcutHint,
    shortcutBlocked,
    select: compose,
    decorations,
    flush,
    revise: () => {
      if (!current()) setMode("revise");
    },
  });
  side = workspace({
    request,
    hideAssistant: () => openPanel(false),
    comment,
    jump: (id) => ed.jump(id, true),
  });
  updateReader();
  $("#locate-command").onclick = () => {
    if (side.overlay()) side.close();
    const r = current();
    if (!r?.commandId) return;
    tasksOpen = false;
    taskList();
    if (r.mode === "revise" && block(r.target)) jump(r);
    else if (block(r.commandId)?.kind === "note") ed.jump(r.commandId);
    else openPanel(true);
  };
  $("#revise").onclick = () => setMode("revise");
  $("#discuss").onclick = () => setMode("discuss");
  $("#rewrite").onclick = () => setMode("revise");
  $("#todos").onclick = () => {
    if (narrow()) openPanel(false);
    if (side.overlay()) side.close();
    tasksOpen = !tasksOpen;
    taskList();
  };
  $("#assistant").onclick = () => openPanel(!!panel.hidden || historyOpen);
  $("#history").onclick = () => historyView().catch((e) => alertUser(e.message));
  $("#close").onclick = () => {
    openPanel(false);
    ed.view.focus();
  };
  $("#context").onclick = () => {
    $("#excerpt").hidden = !$("#excerpt").hidden;
    $("#context").setAttribute("aria-expanded", String(!$("#excerpt").hidden));
  };
  draftAccess.onchange = compose;
  projectAccess.onchange = () => {
    explore.checked = projectAccess.checked;
    compose();
  };
  explore.onchange = () => {
    projectAccess.checked = explore.checked;
    compose();
  };
  $("#remove-context").onclick = () => setDetached(true);
  $("#attach").onclick = () => setDetached(false);
  $("#attachment").onkeydown = (e) => {
    if (mode === "discuss" && (e.key === "Backspace" || e.key === "Delete")) {
      e.preventDefault();
      setDetached(true);
    }
  };
  $("#preview-context").onclick = () => {
    const passage = attachment(selected());
    const preview = request("/preview", {
      mode,
      target: passage?.id ?? null,
      passage,
      ...access(),
      doc: draftAccess.checked ? ed.get() : undefined,
      prompt: prompt.value.trim(),
    });
    void inspectContext(preview, mode, adapter);
  };
  $("#send").onclick = start;
  prompt.oninput = compose;
  prompt.onkeydown = (e) => {
    if (!e.isComposing && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      start();
    }
  };
  document.addEventListener("keydown", (e) => {
    if (
      !e.defaultPrevented &&
      e.key === "Escape" &&
      !e.isComposing &&
      !document.querySelector("dialog[open]")
    ) {
      if (side.visible() && panel.hidden) side.close();
      else openPanel(false);
      ed.view.focus();
    }
  });
  ed.toolbar();
  updateCount();
  saved();
  openPanel(
    !narrow() && !runs.at(-1)?.commandId && (state.doc.some((b) => !!b.text) || !!runs.length),
  );
  conversation();
  if (current()?.status === "working") poll();
  if (commandVersion !== 4)
    alertUser("This server needs a restart for commands. Save your writing and restart Folio.");
}
boot().catch((err) => alertUser(err.message));

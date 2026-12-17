import { picture, image, upload, reference } from "./media";
import { projects, Project } from "./projects";
import { workspace, Pin, Attachment } from "./workspace";
import { Node } from "prosemirror-model";
import { Decoration } from "prosemirror-view";
import { diffWordsWithSpace } from "diff";
import { editor, Block, Edit, Shortcut, parseShortcut } from "./editor";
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

type Mode = "discuss" | "revise" | "document";
type RevisionTarget = { mode: "revise"; target: string; base: Block };
type Discussion = {
  mode: "discuss" | "command" | "document";
  target: string | null;
  base: Block | null;
};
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
  focus?: string[];
  changes?: Edit[];
  selected?: number[];
  reviewing?: string;
  originalProposal?: string;
  discussion?: {
    instruction: string;
    before: string;
    answer?: string;
    error?: string;
    proposal?: string;
    modelContext: ModelContext;
  }[];
  undone?: boolean;
  outcomes?: { action: string; revision: number }[];
  reason?: string;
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
  delta: { id: string; before?: Block; after?: Block }[];
  id: number;
  action: string;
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
type Response = { outcomes?: Run[]; sources?: Pin[]; rev: number; run?: Run; duplicate?: boolean };
const includeNotes = $<HTMLInputElement>("#include-notes");
const draftAccess = $<HTMLInputElement>("#document-access"),
  projectAccess = $<HTMLInputElement>("#project-access"),
  explore = $<HTMLInputElement>("#explore");
function access() {
  return {
    document: draftAccess.checked || mode === "document",
    notes: includeNotes.checked,
    projectAccess: projectAccess.checked,
  };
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
function outcome(r: Run) {
  if (r.undone) return "Undone";
  if (r.automatic) return "Inserted after countdown";
  if (r.selected && r.changes) return "Applied " + r.selected.length + " of " + r.changes.length;
  return statusName(r.status);
}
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
const reasons = new Map<string, string>();
const choices = new Map<string, Set<number>>();
const collapsedAnswers = new Set<string>();
function reasonBox(r: Run) {
  const box = document.createElement("details");
  box.className = "decision-reason";
  const entry = document.createElement("textarea");
  entry.placeholder = "What influenced your decision?";
  entry.setAttribute("aria-label", "Decision note");
  entry.maxLength = 2000;
  entry.value = reasons.get(r.id) ?? "";
  entry.oninput = () => {
    reasons.set(r.id, entry.value);
  };
  box.append(el("summary", "Add a reason"), entry);
  box.ontoggle = () => {
    if (box.open && r.id === autoId) {
      stopInsertion();
      $(".insert-clock")?.remove();
    }
  };
  return box;
}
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
async function request(path: string, data?: object, runId?: string) {
  const headers = new Headers();
  if (runId) headers.set("X-Folio-Run", runId);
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
    .filter((b) => b.kind !== "note" && !(b.kind === "p" && picture(b.text)))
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
          !(command.shortcut || ["run-task", "dismiss", "attach", "feedback"].includes(command.op))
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
      for (const updated of response.outcomes || []) {
        const index = runs.findIndex((r) => r.id === updated.id);
        if (index >= 0) runs[index] = updated;
      }
      if (response.outcomes?.length) render();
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
  if (active(r) || current() || failed || busy) return;
  if (r.status === "cancelled" || r.status === "failed") {
    batch = [];
    return;
  }
  batch = batch.filter((id) => queued().some((task) => task.id === id));
  const next = batch[0] || queued().find((task) => task.shortcut === "now")?.id;
  if (next) void runTask(next);
}

function latestAction(r: Run) {
  if (r.reviewing) return "Considering your follow-up…";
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
  const failure = !r.reviewing && r.toolFailures?.at(-1);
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
      const data: Pick<State, "runs"> = await request("/state", undefined, r.id);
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
        const focusChanged = JSON.stringify(r.focus) !== JSON.stringify(next.focus);
        Object.assign(r, next);
        if (focusChanged) ed.refresh();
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
  if (
    mode === "document" ||
    !b ||
    b.kind === "note" ||
    (mode === "discuss" && (detached || !b.text))
  )
    return null;
  return b;
}
function setDetached(value: boolean) {
  detached = value;
  draftAccess.checked = !value;
  if (value) includeNotes.checked = false;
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
  $("#discuss").setAttribute("aria-pressed", String(mode === "discuss"));
  $("#whole-draft").setAttribute("aria-pressed", String(mode === "document"));
  draftAccess.disabled = mode === "document";
  includeNotes.disabled = !draftAccess.checked;
  if (includeNotes.disabled) includeNotes.checked = false;
  $("#rewrite").setAttribute("aria-pressed", String(revise));
  const passage = attachment(b);
  $("#attachment").hidden = !passage && !revise;
  $("#remove-context").hidden = revise || !passage;
  $("#attach").hidden = mode === "document" || revise || !!passage || !ok || empty;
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
  $("#hint").textContent =
    mode === "document"
      ? "Review edits across the draft"
      : revise
        ? empty
          ? "Draft in empty block"
          : "Replace this paragraph"
        : "Discuss only · no edits";
  prompt.placeholder =
    mode === "document"
      ? "Draft an outline or revise several sections…"
      : revise
        ? "How should this read?"
        : passage
          ? "Ask about this paragraph…"
          : "Ask a question…";
  $<HTMLButtonElement>("#send").disabled =
    (revise && !passage) || busy || !prompt.value.trim() || failed;
}
function setMode(m: Mode) {
  mode = m;
  if (m === "document") draftAccess.checked = true;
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
async function decide(r: Run, op: string, text?: string, automatic = false, selected?: number[]) {
  if (busy || failed || ed.view.composing || current()?.id !== r.id) return;
  const snapshot = ed.get();
  if (op === "accept" && r.mode === "document" && r.changes) {
    if (r.status !== "ready" || !selected?.length || automatic) return;
    if (r.changes.some((c) => c.base && !same(block(c.base.id), c.base)))
      return alertUser("A target changed. Review the current draft.");
    const chosen = r.changes.filter((_, i) => selected.includes(i));
    if (
      chosen.filter((c) => c.operation === "delete").length === snapshot.length &&
      !chosen.some((c) => c.operation === "insert")
    )
      return alertUser("Keep at least one block.");
    busy = true;
    ed.applyEdits(chosen);
  } else if (op === "accept") {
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
  await change({ op, id: r.id, text, automatic, selected, reason: reasons.get(r.id) }, snapshot);
  if (op !== "cancel") {
    reasons.delete(r.id);
    choices.delete(r.id);
  }
  busy = false;
  draft = undefined;
  render();
  const decided = runs.find((run) => run.id === r.id);
  if (decided) advanceBatch(decided);
}
function transcript(r: Run, container: HTMLElement) {
  for (const turn of r.discussion || []) {
    const row = el("div", "", "proposal-turn");
    row.append(el("strong", turn.instruction), el("p", turn.answer || turn.error || "Working…"));
    if (turn.proposal) row.append(el("blockquote", turn.proposal));
    row.append(
      button("View discussion context", () =>
        inspectContext(turn.modelContext, "revise", r.adapter, r.baseRev),
      ),
    );
    container.append(row);
  }
}
function discussEdit(r: Run, area: HTMLElement) {
  stopInsertion();
  area.querySelector(".insert-clock")?.remove();
  if (area.querySelector(".proposal-question")) return;
  const box = el("div", "", "follow-up proposal-question");
  const input = document.createElement("textarea");
  input.placeholder = "Ask about this wording or suggest a change…";
  input.setAttribute("aria-label", "Discuss suggestion");
  input.maxLength = 12000;
  const send = async () => {
    if (!input.value.trim() || busy || failed || current()?.id !== r.id) return;
    busy = true;
    await change({ op: "feedback", id: r.id, prompt: input.value.trim() });
    busy = false;
    render();
  };
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
    if (e.key === "Escape") {
      e.stopPropagation();
      box.remove();
    }
  };
  box.append(
    input,
    button("Send", send, true),
    button("Close", () => box.remove()),
  );
  area.append(box);
  input.focus();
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
    if (r.discussion?.length) {
      area.append(details("Original suggestion", r.originalProposal!));
      transcript(r, area);
      area.append(el("div", "Current suggestion", "label"));
    }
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
      const ref = picture(proposed);
      if (ref) area.append(previewPicture(ref));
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
        button("Discuss", () => discussEdit(r, area)),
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
    area.append(reasonBox(r));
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
    if (task.proposal && !active(task)) {
      const record = details(
        task.undone ? "Undone · show decision" : statusName(task.status) + " · show decision",
        task.prompt,
      );
      record.className = "resolved-edit";
      record.append(
        el("p", "Original suggestion"),
        el("blockquote", task.originalProposal || task.proposal),
      );
      transcript(task, record);
      if (task.final) record.append(el("p", "Accepted wording"), el("blockquote", task.final));
      if (task.reason) record.append(el("p", task.reason));
      for (const outcome of task.outcomes || [])
        record.append(el("small", outcome.action + " · r" + outcome.revision + " "));
      area.append(record);
    }
    if (task.deferred && task.status === "queued")
      area.append(el("div", task.deferred.text, "deferred-task"));
    if (task.parentId) {
      const prior = el("details");
      prior.append(el("summary", "Earlier exchanges"));
      for (const earlier of runs) {
        if (earlier.id === task.id) break;
        if (earlier.commandId === task.commandId && earlier.answer)
          prior.append(
            el("strong", earlier.prompt),
            el("p", earlier.answer),
            savedContext(earlier),
          );
      }
      area.append(prior);
      area.append(el("div", task.prompt, "follow-up-prompt"));
    }
    if (task.answer || task.error) {
      const reply = agentResponse(task, "inline-answer");
      reply.setAttribute("role", "status");
      if (task.answer) {
        const answer = document.createElement("details");
        answer.className = "answer-thread";
        answer.open = !collapsedAnswers.has(task.id);
        answer.ontoggle = () => {
          if (answer.open) collapsedAnswers.delete(task.id);
          else collapsedAnswers.add(task.id);
        };
        answer.append(el("summary", "Answer"), reply);
        area.append(answer);
      } else area.append(reply);
      if (task.answer && !current())
        actions.append(
          button("Reply", () => {
            area.querySelector("details.answer-thread")?.setAttribute("open", "");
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

function placePicture(path: string, anchor = ed.current().id) {
  if (!block(anchor) || failed || ed.view.composing)
    return alertUser("Choose an insertion point and try again.");
  const id = crypto.randomUUID();
  ed.insertAfter(anchor, id, reference(path), "p", "Edited");
  ed.jump(id, true);
}
function previewPicture(ref: { path: string; alt: string }) {
  const figure = el("figure", "", "picture");
  figure.contentEditable = "false";
  image(ref.path, ref.alt, request)
    .then((img) => figure.append(img))
    .catch((e) => {
      figure.textContent = e.message;
    });
  return figure;
}
function decorations(doc: Node) {
  const r = current(),
    out: Decoration[] = [];
  if (r && r.mode !== "revise") {
    const marked = new Set(r.focus ?? []);
    const proposed = new Set(r.changes?.map((c) => c.base?.id) || []);
    let preceding: string | undefined, near: string | undefined;
    doc.forEach((n) => {
      if (n.attrs.id === r.commandId) near = preceding;
      if (n.attrs.kind !== "note" && n.textContent.trim()) preceding = n.attrs.id;
    });
    doc.forEach((n, pos) => {
      const id = n.attrs.id;
      const label =
        r.status === "working"
          ? marked.has(id)
            ? "Codex drafting"
            : !marked.size && id === near
              ? "Near active command"
              : ""
          : proposed.has(id)
            ? "Proposed change"
            : "";
      if (label)
        out.push(
          Decoration.node(pos, pos + n.nodeSize, {
            class: "target working scope-marker",
            "data-working": label,
          }),
        );
    });
  }
  const commands = new Map(runs.filter((x) => x.commandId).map((x) => [x.commandId, x]));
  const targetExists =
    r?.mode === "revise" && doc.content.content.some((node) => node.attrs.id === r.target);
  doc.forEach((node, pos) => {
    if (node.attrs.kind === "p" && node.textContent.startsWith("![")) {
      const ref = picture(node.textContent);
      if (ref)
        out.push(
          Decoration.node(pos, pos + node.nodeSize, { class: "image-reference" }),
          Decoration.widget(pos + node.nodeSize, () => previewPicture(ref), {
            key: "image-" + node.attrs.id + node.textContent,
            side: -1,
          }),
        );
    }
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
      const label = task.undone
        ? "Undone"
        : task.automatic
          ? "Inserted"
          : task.status === "answered"
            ? "Answered"
            : statusName(task.status);
      out.push(
        Decoration.node(pos, pos + node.nodeSize, {
          class:
            (task.proposal || task.answer) && !active(task)
              ? "command-note resolved"
              : "command-note",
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
          task?.undone,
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
  const operation =
    command.kind === "todo" ? "Save for later" : current() || busy ? "Run next" : "Run now";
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
  if (queue && kind === "now" && !current() && !busy && !failed) {
    const next = queued().find((task) => task.shortcut === "now");
    if (next) void runTask(next.id);
  }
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
  else if (r.shortcut === "now" || batch.includes(r.id))
    actions.append(el("small", "Waiting to run"));
  else
    actions.append(
      button("Run next", () => {
        batch.push(r.id);
        render();
      }),
    );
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
  if (!batch.length) {
    heading.append(
      button(
        "Run all",
        () => {
          if (busy || failed) return;
          tasksOpen = false;
          taskList();
          batch = waiting.map((r) => r.id);
          if (!current()) void runTask(batch[0]);
          else render();
        },
        true,
      ),
    );
  } else
    heading.append(
      el("small", "Batch in progress"),
      button("Pause batch", () => {
        batch = [];
        render();
      }),
    );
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

function documentReview(r: Run, row: HTMLElement, actions: HTMLElement) {
  const selected = choices.get(r.id) ?? new Set((r.changes || []).map((_, i) => i));
  choices.set(r.id, selected);
  const accept = button(
    "Apply selected",
    () => decide(r, "accept", undefined, false, [...selected]),
    true,
  ) as HTMLButtonElement;
  accept.disabled = !selected.size;
  const conflict = r.status === "conflict";
  if (conflict)
    row.append(el("p", "A target changed. Discard and request edits on the current draft."));
  (r.changes || []).forEach((c, i) => {
    const card = el("div", "", "change-card");
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.checked = selected.has(i);
    toggle.disabled = conflict;
    toggle.onchange = () => {
      if (toggle.checked) selected.add(i);
      else selected.delete(i);
      accept.disabled = !selected.size;
    };
    const label = el("label");
    label.append(
      toggle,
      document.createTextNode(
        c.operation +
          (c.number ? " · block " + c.number : " · start of draft") +
          " · " +
          (c.after?.kind || c.base?.kind),
      ),
    );
    card.append(label);
    if (c.base) {
      card.append(
        button("Locate", () => {
          if (narrow()) openPanel(false);
          ed.jump(c.base!.id);
        }),
      );
      if (c.operation !== "insert") card.append(el("del", c.base.text));
    }
    if (c.after) {
      card.append(el("ins", c.after.text));
      const ref = c.after.kind === "p" && picture(c.after.text);
      if (ref) card.append(previewPicture(ref));
    }
    row.append(card);
  });
  row.append(reasonBox(r));
  if (!conflict) actions.append(accept);
  actions.append(button("Reject all", () => decide(r, "reject")));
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
    row.append(el("strong", r.adapter + " · " + (changed ? "Target changed" : outcome(r))));

    if (r.answer || r.error) row.append(agentResponse(r, "reply"));
    if (r.proposal && !active(r)) {
      const record = details("Original suggestion", r.originalProposal || r.proposal);
      transcript(r, record);
      if (r.final) record.append(el("p", "Accepted wording · " + r.final));
      row.append(record);
    }
    const actions = el("div", "", "actions");
    if (active(r)) {
      if (r.status === "working") {
        if (r.mode === "revise" && block(r.target))
          actions.append(button("Jump to target", () => jump(r)));
        actions.append(button("Stop", () => decide(r, "cancel")));
        row.append(progress(r));
      } else if (r.mode === "document") {
        documentReview(r, row, actions);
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
          setMode(r.mode === "document" ? "document" : r.mode === "revise" ? "revise" : "discuss");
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
  const data: State = await request("/timeline");
  const t = $("#timeline");
  t.replaceChildren(el("h3", "Writing history"));
  const entries: { at: number; node: HTMLElement }[] = [];
  for (const v of data.history) {
    const d = details(v.action + " · r" + v.id, stamp(v.at));
    for (const delta of v.delta || []) {
      if (delta.before) d.append(el("del", before(delta.before)), el("br"));
      if (delta.after) d.append(el("ins", before(delta.after)), el("br"));
      if (block(delta.id))
        d.append(
          button("Locate", () => {
            if (narrow()) openPanel(false);
            ed.jump(delta.id);
          }),
        );
    }
    entries.push({ at: v.at, node: d });
  }
  for (const r of data.runs) {
    const d = details(
      outcome(r) + " · " + r.prompt.slice(0, 90),
      r.base
        ? "Based on r" + r.baseRev + " · " + r.adapter + "\n" + before(r.base)
        : r.adapter + " · Based on r" + r.baseRev,
    );
    d.append(el("p", r.prompt));
    const anchor = r.commandId || r.target;
    if (anchor && block(anchor))
      d.append(
        button("Locate", () => {
          if (narrow()) openPanel(false);
          ed.jump(anchor);
        }),
      );
    if (r.modelContext) d.append(savedContext(r));
    if (r.reason) d.append(el("p", "Decision note · " + r.reason));
    for (const [idx, c] of (r.changes || []).entries()) {
      d.append(
        el(
          "p",
          (r.selected?.includes(idx) ? "Applied" : "Not applied") +
            " · " +
            c.operation +
            " · " +
            c.number,
        ),
      );
      if (c.base && c.operation !== "insert") d.append(el("del", c.base.text));
      if (c.after) d.append(el("ins", c.after.text));
    }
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
    if (r.proposal) d.append(el("p", "Original suggestion\n" + (r.originalProposal || r.proposal)));
    transcript(r, d);
    for (const outcome of r.outcomes || [])
      d.append(el("p", outcome.action + " · r" + outcome.revision));
    if (r.final) {
      d.append(el("p", "Accepted in r" + r.revision + "\n" + r.final));
      const now = block(r.insertId || r.target!);
      if (!r.undone && now?.text !== r.final)
        d.append(el("p", now ? "Current wording · " + before(now) : "Block since removed"));
    }
    if (r.answer || r.error) d.append(el("p", r.answer || r.error));
    r.events.forEach((e) =>
      d.append(el("div", stamp(e.at) + " · " + statusName(e.status), "meta")),
    );
    entries.push({ at: r.events.at(-1)!.at, node: d });
  }
  for (const entry of entries.sort((a, b) => b.at - a.at)) t.append(entry.node);
  openPanel(true, true);
}
function agentResponse(r: Run, cls: string) {
  const reply = el("div", r.answer || r.error, cls);
  const links = el("div", "", "source-links");
  for (const { path } of r.files || []) {
    if (path?.toLowerCase().endsWith(".svg")) {
      links.append(
        previewPicture({ path, alt: path }),
        button("Insert " + path, () => placePicture(path)),
      );
    } else if (path) links.append(button(path, () => side.open(path)));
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
  const picker = $<HTMLInputElement>("#picture-file");
  $("#picture").onclick = () => picker.click();
  picker.onchange = async () => {
    const file = picker.files?.[0],
      anchor = ed.current().id;
    picker.value = "";
    if (!file || failed) return;
    try {
      placePicture(await upload(file, request), anchor);
    } catch (e) {
      alertUser((e as Error).message);
    }
  };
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
  $("#whole-draft").onclick = () => setMode("document");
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

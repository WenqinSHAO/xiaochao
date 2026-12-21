import { picture, image, upload, reference } from "./media";
import { projects, Project } from "./projects";
import { workspace, Pin, Attachment } from "./workspace";
import { Node } from "prosemirror-model";
import { Decoration } from "prosemirror-view";
import { diffWordsWithSpace } from "diff";
import { editor, Block, Edit, Shortcut, parseShortcut, serializeBlock } from "./editor";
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
type ChangeState = "pending" | "accepted" | "rejected";
type RevisionTarget = { mode: "revise"; target: string; base: Block };
type Discussion = {
  mode: "discuss" | "command" | "document";
  target: string | null;
  base: Block | null;
};
type Approval = {
  id: string;
  method: string;
  title: string;
  detail?: string;
  params?: unknown;
  decision?: "approve" | "deny";
  decidedAt?: number;
};
type DecisionRecord = {
  action: string;
  revision: number;
  indices?: number[];
  at?: number;
  reason?: string;
  itemReasons?: Record<string, string>;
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
  deferred?: {
    text: string;
    modelContext: ModelContext;
    reads?: Read[];
    webSearches?: WebAction[];
    toolFailures?: Failure[];
    commentary?: string;
    focus?: string[];
  };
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
  itemStates?: ChangeState[];
  itemConflicts?: boolean[];
  itemUndone?: boolean[];
  deletedAnchors?: Record<string, string | null>;
  selected?: number[];
  reviewing?: string;
  originalProposal?: string;
  originalChanges?: Edit[];
  discussion?: {
    instruction: string;
    before: string | null;
    index?: number;
    revisions?: { index: number; text: string }[];
    reads?: Read[];
    webSearches?: WebAction[];
    toolFailures?: Failure[];
    answer?: string;
    error?: string;
    proposal?: string;
    modelContext: ModelContext;
  }[];
  undone?: boolean;
  decisions?: DecisionRecord[];
  outcomes?: DecisionRecord[];
  reason?: string;
  answer?: string;
  files?: { path?: string }[];
  error?: string;
  approval?: Approval;
  approvals?: Approval[];
  activity?: "read" | "web" | "blocked" | "final" | "file" | "commentary" | "approval";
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
type Response = {
  outcomes?: Run[];
  sources?: Pin[];
  rev: number;
  run?: Run;
  runs?: Run[];
  applied?: number[];
  committed?: Edit[];
  duplicate?: boolean;
  rejected?: boolean;
  rejection?: string;
};
const assistantAccess = { document: true, notes: true, projectAccess: true };
const prompt = $<HTMLTextAreaElement>("#prompt"),
  panel = $("#panel"),
  log = $("#log");
const narrow = () => window.matchMedia("(max-width:740px)").matches;
const active = (r: Run) => ["working", "ready", "conflict"].includes(r.status);
const same = (b: Block | undefined, c: Block) =>
  b?.id === c.id && b.text === c.text && b.kind === c.kind;
function changeStates(r: Run): ChangeState[] {
  const n = r.changes?.length ?? 0;
  if (!n) return [];
  if (r.itemStates?.length === n) return r.itemStates;
  if (r.selected || ["accepted", "adjusted", "rejected"].includes(r.status)) {
    const selected = new Set(r.selected || []);
    return r.changes!.map((_, i) => (selected.has(i) ? "accepted" : "rejected"));
  }
  return r.changes!.map(() => "pending");
}
function pendingChanges(r: Run) {
  return changeStates(r).flatMap((state, i) => (state === "pending" ? [i] : []));
}
function changeConflicts(r: Run): boolean[] {
  const n = r.changes?.length ?? 0;
  const states = changeStates(r);
  if (r.itemConflicts?.length === n) return r.itemConflicts;
  return states.map((state) => state === "pending" && r.status === "conflict");
}
function changeConflict(r: Run, i: number) {
  return changeStates(r)[i] === "pending" && !!changeConflicts(r)[i];
}
function changeUndone(r: Run, i: number) {
  if (r.itemUndone && r.itemUndone.length === r.changes?.length) return !!r.itemUndone[i];
  return !!r.undone && changeStates(r)[i] === "accepted";
}
function changeLabel(r: Run, i: number) {
  const state = changeStates(r)[i];
  if (state === "accepted") return changeUndone(r, i) ? "Undone" : "Accepted";
  if (state === "rejected") return "Rejected";
  return changeConflict(r, i) ? "Target changed" : "Pending";
}
function hasAnyConflict(r: Run) {
  if (r.changes) return changeConflicts(r).some((value, i) => value && changeStates(r)[i] === "pending");
  return r.status === "conflict" || r.overlap || touched.has(r.id);
}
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
    answered: "Answered",
    accepted: "Accepted",
    rejected: "Rejected",
    cancelled: "Cancelled",
    failed: "Failed",
    interrupted: "Interrupted",
  })[s] || s;
function outcome(r: Run) {
  if (r.undone) return "Undone";
  if (r.automatic) return "Inserted after countdown";
  if (r.changes?.length && r.status !== "working") return changeCountsText(r);
  return statusName(r.status);
}
let side: ReturnType<typeof workspace>;
const sourceNotes = new Map<string, Pin[]>();
function updateReader() {
  side?.update(ed.get(), sourceNotes, runs);
  if (notesOpen) noteList();
}
let rev = 0,
  adapter = "",
  runs: Run[] = [],
  ed: ReturnType<typeof editor>;
let busy = false,
  historyOpen = false,
  notesOpen = false,
  pending = false,
  dirty = false,
  failed = false;
const touched = new Set<string>();
let timer = 0,
  serial: Promise<unknown> = Promise.resolve(),
  pollTimer = 0;
const drafts = new Map<string, string>();
const questions = new Map<string, string>();
const replies = new Map<string, string>();
let observedLocks: string[] | undefined;
let accepting: { edits?: Edit[] } | undefined;
const reasons = new Map<string, string>();
const collapsedAnswers = new Set<string>();
const pictureVersions = new Map<string, string | null>();
function pictureKey(path: string) {
  return pictureVersions.has(path) ? (pictureVersions.get(path) ?? "missing") : "pending";
}
async function refreshPictures() {
  if (!ed || failed || document.hidden) return;
  const paths = [
    ...new Set(
      ed
        .get()
        .filter((b) => b.kind === "p")
        .map((b) => picture(b.text)?.path)
        .filter((path): path is string => !!path),
    ),
  ];
  if (!paths.length) {
    if (pictureVersions.size) {
      pictureVersions.clear();
      ed.refresh();
    }
    return;
  }
  try {
    const { versions } = await request("/media", { op: "versions", paths });
    let changed = false;
    for (const path of paths) {
      const next = versions?.[path] ?? null;
      if (!pictureVersions.has(path) || pictureVersions.get(path) !== next) {
        pictureVersions.set(path, next);
        changed = true;
      }
    }
    for (const path of [...pictureVersions.keys()]) {
      if (!paths.includes(path)) {
        pictureVersions.delete(path);
        changed = true;
      }
    }
    if (changed) ed.refresh();
  } catch {
    /* keep the last preview until the server is reachable */
  }
}
const openResolved = new Set<string>();
function decisionHistory(r: Run, container: HTMLElement) {
  if (r.reason && !r.decisions?.length) container.append(el("p", "Decision note · " + r.reason));
  const events = [...(r.decisions || []), ...(r.outcomes || [])];
  for (const event of events.sort((a, b) => (a.at ?? 0) - (b.at ?? 0))) {
    const items = event.indices?.map((i) => "#" + (i + 1)).join(", ");
    const label = [event.action, items, "r" + event.revision, event.at && stamp(event.at)];
    container.append(el("div", label.filter(Boolean).join(" · "), "meta"));
    if (event.reason) container.append(el("p", event.reason));
    if (event.itemReasons) {
      for (const [i, note] of Object.entries(event.itemReasons))
        container.append(el("p", "#" + (Number(i) + 1) + " · " + note));
    }
  }
}
function reasonBox(r: Run, index?: number) {
  const key = questionKey(r.id, index);
  const box = document.createElement("details");
  box.className = "decision-reason";
  const entry = document.createElement("textarea");
  entry.placeholder = "What influenced your decision?";
  entry.setAttribute("aria-label", "Decision note");
  entry.maxLength = 2000;
  entry.value = reasons.get(key) ?? "";
  box.open = !!entry.value;
  entry.oninput = () => {
    reasons.set(key, entry.value);
  };
  box.append(el("summary", "Add a reason"), entry);
  return box;
}
let targetMissing = false;
let commandVersion = 0;
let batch: string[] = [];
let tasksOpen = false;
const queued = () => runs.filter((r) => r.status === "queued");
const working = () => runs.find((r) => r.status === "working");
function commandRun() {
  const w = working();
  if (w?.commandId) return w;
  return [...runs].reverse().find((r) => active(r) && r.commandId);
}
function block(id: string) {
  return ed.get().find((b) => b.id === id);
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
function runLocks(r: Run) {
  const ids = new Set<string>();
  if (!active(r)) return ids;
  if (r.changes) {
    if (r.status === "working") for (const id of r.focus || []) ids.add(id);
    const states = changeStates(r), conflicts = changeConflicts(r);
    let pendingReady = 0;
    for (let i = 0; i < states.length; i++) {
      if (states[i] !== "pending" || conflicts[i]) continue;
      pendingReady++;
      const change = r.changes[i];
      if (change.base?.id) ids.add(change.base.id);
      else if (change.operation === "insert") ids.add("__start__");
    }
    if (r.commandId && (r.status === "working" || pendingReady)) ids.add(r.commandId);
    return ids;
  }
  if (r.status === "conflict") return ids;
  if (r.status === "working") for (const id of r.focus || []) ids.add(id);
  if (r.mode === "revise" && r.target) ids.add(r.target);
  if (r.commandId) ids.add(r.commandId);
  return ids;
}
function lockedBlocks(exclude?: string) {
  const ids = new Set<string>();
  for (const r of runs) if (active(r) && r.id !== exclude) for (const id of runLocks(r)) ids.add(id);
  return ids;
}
function observeTarget() {
  const current = new Map(ed.get().map((b) => [b.id, b]));
  for (const r of runs) {
    if (!active(r)) continue;
    if (r.mode === "revise" && !r.changes && !same(current.get(r.target), r.base)) touched.add(r.id);
    if (!r.manual && staleSupport(r)) {
      r.manual = r.staleEvidence = true;
      queueMicrotask(() => ed.refresh());
    }
  }
}
function changed(action: string, decisionId?: string, decisionRevision?: number) {
  updateCount();
  updateReader();
  if (action === "Accepted") return;
  const old = [...touched].join(",");
  observeTarget();
  const missing = runs.some((r) => active(r) && r.mode === "revise" && !block(r.target));
  if (old !== [...touched].join(",") || missing !== targetMissing)
    queueMicrotask(() => {
      ed.refresh();
      conversation();
    });
  observedLocks ??= [...lockedBlocks()];
  dirty = true;
  saved();
  clearTimeout(timer);
  if (action === "Undo" || action === "Redo") void change({ op: "save", action, decisionId, decisionRevision });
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
function change(command: { op: string; [key: string]: unknown }, edits?: Edit[]) {
  // A queued snapshot can contain fresh typing but still predate the preceding
  // acceptance. Replay that exact transaction only if it actually committed.
  const snapshot = ed.view.state;
  const preceding = accepting;
  const receipt: { edits?: Edit[] } | undefined = edits ? {} : undefined;
  if (receipt) accepting = receipt;
  const locks = observedLocks;
  observedLocks = undefined;
  clearTimeout(timer);
  dirty = false;
  pending = true;
  saved();
  const touch = [...touched];
  const job = serial
    .then(async (): Promise<Response | undefined> => {
      if (failed) return;
      const input = { doc: ed.get(snapshot, preceding?.edits), rev, touched: touch, observedLocks: locks };
      let response: Response;
      try {
        response = await request("/change", { ...command, ...input });
      } catch (error) {
        // A rejected task transaction rolls back its document save too. Retry just
        // the version-checked save, never a turn or an optimistic acceptance.
        if (
          !(error instanceof Rejected) ||
          !(command.shortcut ||
            ["start", "run-task", "dismiss", "attach", "feedback", "accept", "reject"].includes(command.op))
        )
          throw error;
        response = await request("/change", { ...input, op: "save" });
        batch = [];
        response = { ...response, rejected: true, rejection: error.message };
        if (command.op === "accept") {
          alertUser("Edit not accepted. " + error.message + " Your writing was saved.");
        } else if (command.op === "reject") {
          alertUser("Decision not saved. " + error.message + " Your writing was saved.");
        } else if (command.op === "start" && command.mode !== "command") {
          alertUser("Request not started. " + error.message + " Your writing was saved.");
        } else {
          alertUser(
            (command.op === "attach" ? "Excerpt not attached. " : "Task not started. ") +
              error.message +
              " Your writing was saved.",
          );
        }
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
      let runsChanged = Boolean(response.outcomes?.length);
      const previous = runs.find((v) => v.id === response.run?.id)?.status;
      const runningId = working()?.id;
      for (const updated of response.runs || []) {
        const index = runs.findIndex((v) => v.id === updated.id);
        if (index < 0) {
          runs.push(updated);
          runsChanged = true;
        } else {
          const existing = runs[index];
          if (
            existing.status !== updated.status ||
            JSON.stringify(existing.focus) !== JSON.stringify(updated.focus) ||
            JSON.stringify(existing.approval) !== JSON.stringify(updated.approval) ||
            JSON.stringify(existing.itemStates) !== JSON.stringify(updated.itemStates) ||
            JSON.stringify(existing.itemConflicts) !== JSON.stringify(updated.itemConflicts) ||
            JSON.stringify(existing.itemUndone) !== JSON.stringify(updated.itemUndone) ||
            JSON.stringify(existing.selected) !== JSON.stringify(updated.selected) ||
            existing.discussion?.length !== updated.discussion?.length ||
            existing.staleEvidence !== updated.staleEvidence ||
            existing.manual !== updated.manual
          )
            runsChanged = true;
          runs[index] = updated;
        }
      }
      const r = response.run;
      const finished = response.runs?.find((item) => item.id === runningId && item.status !== "working");
      if (r) {
        const index = runs.findIndex((v) => v.id === r.id);
        if (index < 0) runs.push(r);
        else runs[index] = r;
        const applied =
          !response.rejected &&
          !!(response.applied?.length || (!r.changes && ["accepted", "adjusted"].includes(r.status)));
        if (receipt && edits && applied) {
          const actual = response.committed ?? edits;
          receipt.edits = actual;
          ed.applyEdits(actual, r.id, response.rev);
        }
        if (finished && command.op === "save") {
          showResult(finished);
        } else if (!response.rejected && (command.op !== "save" || previous !== r.status)) {
          showResult(r);
        } else if (runsChanged) render();
        if (r.status === "working") poll();
        if (command.op === "accept" && !applied) response = { ...response, rejected: true };
      } else if (runsChanged) render();
      if (historyOpen && (response.outcomes?.length || command.op === "accept" || command.op === "reject"))
        void historyView(true).catch((e) => alertUser(e.message));
      return response;
    })
    .catch((err) => {
      failed = true;
      alertUser(String(err.message) + " Local edits may be unsaved. Copy them before reloading.");
      return undefined;
    })
    .finally(() => {
      if (receipt) accepting = undefined;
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
  render();
  if (!busy) advanceBatch(r);
}
function advanceBatch(r: Run) {
  if (working() || failed || busy) return;
  if (r.status === "cancelled" || r.status === "failed") batch = [];
  batch = batch.filter((id) => queued().some((task) => task.id === id));
  // Legacy manual batches pause for review. Immediate commands use the free turn.
  const next = queued().find((task) => task.shortcut === "now")?.id || (!active(r) && batch[0]);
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
      return r.adapter + " is still working…";
    case "approval":
      return "Waiting for your approval…";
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
  const label = latestAction(r) || r.adapter + " is working…";
  if (latest.textContent !== label) {
    latest.textContent = label;
    latest.title = label;
  }
  const issue = status.querySelector<HTMLElement>(".run-warning")!;
  const failure = !r.reviewing && r.toolFailures?.at(-1);
  issue.hidden = !failure;
  if (failure) issue.textContent = describeFailure(failure);
}

function approvalBox(r: Run) {
  const approval = r.approval;
  if (!approval) return null;
  const box = el("div", "", "approval-request");
  box.append(el("strong", approval.title || "Agent approval request"));
  if (approval.detail) box.append(el("p", String(approval.detail)));
  if (approval.params !== undefined) {
    const extra = document.createElement("details");
    extra.append(
      el("summary", "Request details"),
      el("pre", JSON.stringify(approval.params, null, 2), "approval-detail"),
    );
    box.append(extra);
  }
  if (approval.decision) {
    box.append(
      el(
        "p",
        (approval.decision === "approve" ? "Approved" : "Denied") + ". Waiting for the agent…",
        "meta",
      ),
    );
  } else {
    const actions = el("div", "", "actions");
    actions.append(
      button("Approve", () => void respondApproval(r, "approve"), true),
      button("Deny", () => void respondApproval(r, "deny")),
    );
    box.append(actions);
  }
  return box;
}
async function respondApproval(r: Run, decision: "approve" | "deny") {
  const approval = r.approval;
  if (!approval || approval.decision) return;
  try {
    const response = await request("/approval", {
      runId: r.id,
      approvalId: approval.id,
      decision,
    });
    const index = runs.findIndex((item) => item.id === r.id);
    if (index >= 0 && response.run) runs[index] = response.run;
    render();
  } catch (error) {
    alertUser((error as Error).message);
  }
}

function poll() {
  clearTimeout(pollTimer);
  pollTimer = window.setTimeout(async () => {
    const r = working();
    if (!r || failed) return;
    if (ed.view.composing || busy) {
      poll();
      return;
    }
    try {
      const data: Pick<State, "runs"> = await request("/state", undefined, r.id);
      saved();
      const next = data.runs.find((a) => a.id === r.id);
      if (working() !== r || busy || ed.view.composing) {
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
        const approvalChanged = JSON.stringify(r.approval) !== JSON.stringify(next.approval);
        Object.assign(r, next);
        if (approvalChanged) render();
        else if (focusChanged) ed.refresh();
        const status = $(".run-progress");
        if (status) updateProgress(status, next);
      }
    } catch {
      if (!failed) $("#save").textContent = "Reconnecting…";
    }
    poll();
  }, 400);
}

const desk = $("main");
const wide = matchMedia("(min-width: 1160px)");
let outlineWanted = wide.matches;
let marginNotes = true;

function layout() {
  const margins = wide.matches && panel.hidden && marginNotes;
  desk.classList.toggle("margin-notes", margins);
  $("#notes").setAttribute("aria-pressed", String(margins || notesOpen));
  ed.showOutline(outlineWanted && !side.visible() && (wide.matches || !!panel.hidden));
}
function focusMode(enabled: boolean) {
  desk.classList.toggle("focused", enabled);
  $("#focus").setAttribute("aria-pressed", String(enabled));
  $("#focus span").textContent = enabled ? "Exit focus" : "Focus";
  $("#focus").title = enabled ? "Exit focus" : "Focus";
}
function noteList() {
  const list = $("#note-list");
  list.replaceChildren();
  const commands = new Set(runs.filter((r) => r.shortcut !== "note").map((r) => r.commandId));
  for (const b of ed.get()) {
    if (b.kind !== "note" || commands.has(b.id)) continue;
    const item = button(b.text || "Empty note", () => {
      openPanel(false);
      ed.jump(b.id, true);
    });
    list.append(item);
  }
  if (!list.childElementCount)
    list.append(el("p", "Use @note in the manuscript to leave an editorial note.", "side-empty"));
}
function openPanel(show: boolean, history = false, notes = false) {
  if (show) {
    focusMode(false);
    if (side.overlay() && side.visible()) side.close();
  }
  historyOpen = history && show;
  notesOpen = notes && show;
  panel.hidden = !show;
  const chat = show && !historyOpen && !notesOpen;
  $("#assistant").setAttribute("aria-expanded", String(chat));
  $("#history").setAttribute("aria-pressed", String(historyOpen));
  $("#panel-title").textContent = historyOpen ? "Revision history" : notesOpen ? "Notes" : "Assistant";
  $("#timeline").hidden = !historyOpen;
  $("#note-list").hidden = !notesOpen;
  if (notesOpen) noteList();
  $("#adapter").textContent = chat ? adapter : "";
  log.hidden = !chat;
  layout();
  compose();
  if (chat) log.scrollTop = log.scrollHeight;
}
function pendingProposals() {
  return runs.some(
    (r) => active(r) && (runLocks(r).size > 0 || (!!r.changes && pendingChanges(r).length > 0)),
  );
}
function compose() {
  const w = working(),
    command = commandRun(),
    blocked = pendingProposals();
  $("#assistant").classList.toggle(
    "has-work",
    runs.some((r) => active(r) && !r.commandId),
  );
  $("#locate-command").hidden = !command;
  if (command)
    $("#locate-command span").textContent = command.status === "working" ? "Working…" : "Review";
  const count = queued().length;
  $("#task-count").textContent = count ? String(count) : "";
  $("#todos").hidden = !count;
  $<HTMLButtonElement>("#preview-context").disabled = busy;
  prompt.disabled = busy || failed || !!w;
  $("#compose").hidden = historyOpen || notesOpen || !!w;
  $("#pending-notice").hidden = !blocked;
  $("#pending-notice").textContent = blocked
    ? "You can discuss pending proposals or request changes to other paragraphs."
    : "";
  $("#scope").textContent = "Draft · project files · notes";
  prompt.placeholder = "Ask, research, or review the draft…";
  $<HTMLButtonElement>("#send").disabled =
    busy || !!w || !prompt.value.trim() || failed;
}
async function start() {
  if (busy || working() || failed || !prompt.value.trim()) return;
  const instruction = prompt.value.trim();
  const selection = ed.selectionContext();
  alertUser();
  busy = true;
  compose();
  const response = await change({
    op: "start",
    mode: "document",
    target: selection.blockId,
    selection: selection.text || undefined,
    prompt: instruction,
    ...assistantAccess,
  });
  busy = false;
  if (!failed && !response?.rejected) {
    prompt.value = "";
    if (narrow()) openPanel(false);
  }
  compose();
}
function conflict(r: Run) {
  return r.status === "conflict" || r.overlap || touched.has(r.id);
}
function questionKey(runId: string, index?: number) {
  return index === undefined ? runId : `${runId}:${index}`;
}
function clearQuestions(runId: string, index?: number) {
  if (index === undefined) {
    questions.delete(runId);
    for (const key of [...questions.keys()]) if (key.startsWith(runId + ":")) questions.delete(key);
  } else questions.delete(questionKey(runId, index));
}
async function decide(
  r: Run,
  op: string,
  text?: string,
  selected?: number[],
  index?: number,
) {
  const live = runs.find((item) => item.id === r.id);
  if (busy || failed || ed.view.composing || !live || !active(live)) return;
  const snapshot = ed.get();
  const states = live.changes ? changeStates(live) : [];
  const conflicts = live.changes ? changeConflicts(live) : [];
  let chosen: Edit[] | undefined;
  if (op === "accept" && live.changes) {
    if (selected?.length) {
      if (selected.some((i) => states[i] !== "pending" || conflicts[i])) {
        alertUser("A target changed. Review the current draft.");
        return;
      }
      const ordered = [...new Set(selected)].sort((a, b) => a - b);
      chosen = ordered.map((i) => live.changes![i]);
      if (
        chosen.filter((c) => c.operation === "delete").length === snapshot.length &&
        !chosen.some((c) => c.operation === "insert")
      ) {
        alertUser("Keep at least one block.");
        return;
      }
    } else if (index !== undefined) {
      if (states[index] !== "pending") return;
      if (conflicts[index]) {
        alertUser("The target changed. Reject this change or review the current draft.");
        return;
      }
      chosen = [live.changes![index]];
      if (chosen[0].operation === "delete" && snapshot.length === 1) {
        alertUser("Keep at least one block.");
        return;
      }
    } else return;
  } else if (op === "accept") {
    if (live.mode !== "revise") return;
    if (conflict(live) || !same(block(live.target), live.base)) return;
    if (!text?.trim() || /[\r\n]/.test(text) || (!live.insertId && text === live.base.text)) {
      alertUser("Use a single paragraph with new wording.");
      return;
    }
    chosen = [{
      operation: live.insertId ? "insert" : "replace",
      number: 0,
      base: live.base,
      after: { id: live.insertId || live.target, kind: live.insertId ? "p" : live.base.kind, text },
    }];
  }
  busy = true;
  if (op === "cancel") batch = [];
  alertUser();
  const key = questionKey(r.id, index);
  const itemReasons = live.changes && index === undefined
    ? Object.fromEntries(pendingChanges(live).flatMap((i) => {
        const note = reasons.get(questionKey(r.id, i));
        return note?.trim() ? [[i, note]] : [];
      }))
    : undefined;
  const response = await change(
    { op, id: r.id, text, selected, index, reason: reasons.get(key), itemReasons },
    chosen,
  );
  const applied =
    !!response &&
    !response.rejected &&
    !!response.run &&
    (!!response.applied?.length ||
      (op === "accept" && !response.run.changes &&
        ["accepted", "adjusted"].includes(response.run.status)));
  if (op === "accept" && !applied && !failed && response && !response.rejection) {
    const changed = response.run?.status === "conflict" ||
      (index !== undefined && live.changes && conflicts[index]);
    alertUser(
      changed
        ? "The target changed. Review the current draft."
        : "The edit was not accepted. Review the request.",
    );
  }
  busy = false;
  if (applied || (op === "reject" && response?.run && !response.rejected)) {
    reasons.delete(key);
    for (const i of Object.keys(itemReasons ?? {})) reasons.delete(questionKey(r.id, Number(i)));
    if (index !== undefined) clearQuestions(r.id, index);
    else {
      drafts.delete(r.id);
      clearQuestions(r.id);
    }
  }
  render();
  const decided = runs.find((run) => run.id === r.id);
  if (decided && !active(decided)) touched.delete(decided.id);
  if (decided) advanceBatch(decided);
}
function transcript(r: Run, container: HTMLElement, index?: number | null) {
  if (r.originalChanges && index === undefined)
    container.append(details("Original proposal", r.originalChanges
      .map((c, i) => (i + 1) + ". " + (c.after?.text ?? "Delete " + c.base?.text)).join("\n")));
  for (const turn of r.discussion || []) {
    if (index === null && turn.index !== undefined) continue;
    if (typeof index === "number" && turn.index !== index) continue;
    const row = el("div", "", "proposal-turn");
    row.append(el("strong", turn.instruction), el("p", turn.answer || turn.error || "Working…"));
    if (turn.proposal) row.append(el("blockquote", turn.proposal));
    for (const item of turn.revisions ?? [])
      row.append(el("blockquote", item.index + ". " + item.text));
    row.append(
      button("View discussion context", () =>
        inspectContext(turn.modelContext, "discussion", r.adapter, r.baseRev, undefined, [],
          turn.reads, [], turn.toolFailures, turn.webSearches),
      ),
    );
    container.append(row);
  }
}
function discussEdit(r: Run, area: HTMLElement, focus = true, index?: number) {
  if (area.querySelector(".proposal-question")) return;
  const key = questionKey(r.id, index);
  const box = el("div", "", "follow-up proposal-question");
  const input = document.createElement("textarea");
  input.placeholder =
    index === undefined ? "Ask about this wording or suggest a change…" : "Ask about this change or suggest new wording…";
  input.setAttribute("aria-label", "Discuss suggestion");
  input.value = questions.get(key) ?? "";
  input.oninput = () => questions.set(key, input.value);
  const close = () => {
    questions.delete(key);
    box.remove();
  };
  input.maxLength = 12000;
  const send = async () => {
    const live = runs.find((item) => item.id === r.id);
    if (!input.value.trim() || busy || failed || !live || !active(live)) return;
    if (working()) return alertUser("Wait for the active turn to finish.");
    busy = true;
    const response = await change({
      op: "feedback",
      id: r.id,
      prompt: input.value.trim(),
      ...(index === undefined ? {} : { index }),
    });
    if (response?.run?.reviewing) {
      questions.delete(key);
      close();
    }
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
      close();
    }
  };
  box.append(
    input,
    button("Send", send, true),
    button("Close", close),
  );
  area.append(box);
  if (focus) input.focus();
}
function compare(r: Run & RevisionTarget, b: Block) {
  const area = el("div", "", "review");
  area.contentEditable = "false";
  area.setAttribute("role", "group");
  area.dataset.review = r.id;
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
              openPanel(true);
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
    const draft = drafts.get(r.id);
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
      actions.append(
        button("Discuss", () => discussEdit(r, area)),
        button("Accept", () => decide(r, "accept", r.proposal), true),
        button("Edit", () => {
          drafts.set(r.id, r.proposal!);
          ed.refresh();
          document.querySelector<HTMLTextAreaElement>(`[data-review="${r.id}"] textarea`)?.focus();
        }),
      );
    } else {
      const input = document.createElement("textarea");
      input.rows = 4;
      input.setAttribute("aria-label", "Edit proposal");
      input.value = draft;
      input.oninput = () => {
        drafts.set(r.id, input.value);
      };
      area.append(input);
      actions.append(
        button("Accept edit", () => decide(r, "accept", input.value), true),
        button("Reset", () => {
          drafts.delete(r.id);
          ed.refresh();
        }),
      );
    }
    area.append(reasonBox(r));
    actions.append(button("Reject", () => decide(r, "reject")));
  }
  area.append(actions);
  if (questions.has(r.id) && !conflict(r)) discussEdit(r, area, false);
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
  input.value = replies.get(r.id) ?? "";
  input.oninput = () => replies.set(r.id, input.value);
  const send = () => {
    const instruction = input.value.trim();
    if (!instruction || busy || failed || working()) return;
    void submitShortcut({ kind: "now", commandId: r.commandId!, instruction }, r.id);
  };
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      replies.delete(r.id);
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
      if (busy || failed || working() || ed.view.composing) return;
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
  if (task && !active(task) && task.status !== "queued") {
    const record = document.createElement("details");
    record.className = "resolved-command";
    record.open = openResolved.has(task.id);
    record.ontoggle = () => {
      if (!record.isConnected) return;
      if (record.open) openResolved.add(task.id);
      else openResolved.delete(task.id);
    };
    const label = task.undone
      ? "Undone"
      : task.answer && !task.proposal && !task.changes
        ? "Answered"
        : outcome(task);
    const title = task.deferred?.text || task.prompt || "Command";
    record.append(el("summary", label + " · " + title));
    if (sources) {
      const links = el("div", "", "source-links");
      sources.forEach((pin, i) => {
        const link = button(i + 1 + " · " + pin.title, () => side.open(pin.source, pin));
        link.title = pin.text;
        links.append(link);
      });
      record.append(links);
    }
    if (task.answer || task.error) {
      const reply = agentResponse(task, "inline-answer");
      reply.setAttribute("role", "status");
      record.append(reply);
    }
    if (task.changes) {
      transcript(task, record);
      for (const [idx, c] of task.changes.entries()) {
        record.append(
          el(
            "p",
            "#" + (idx + 1) + " · " + changeLabel(task, idx) +
              " · " +
              c.operation +
              (c.number === "here"
                ? " · at command"
                : c.number
                  ? " · block " + c.number
                  : " · start of draft"),
          ),
        );
        if (c.base && c.operation !== "insert") record.append(el("del", c.base.text), el("br"));
        if (c.after) record.append(el("ins", c.after.text), el("br"));
      }
    }
    if (task.proposal) {
      record.append(el("p", "Original suggestion"), el("blockquote", task.originalProposal || task.proposal));
      transcript(task, record);
      if (task.final) record.append(el("p", "Accepted wording"), el("blockquote", task.final));
    }
    if (task.deferred) record.append(el("p", "Deferred · " + task.deferred.text));
    if (task.parentId) {
      const prior = el("details");
      prior.append(el("summary", "Earlier exchanges"));
      for (const earlier of runs) {
        if (earlier.id === task.id) break;
        if (earlier.commandId === task.commandId && earlier.answer)
          prior.append(el("strong", earlier.prompt), el("p", earlier.answer), savedContext(earlier));
      }
      record.append(prior, el("div", task.prompt, "follow-up-prompt"));
    }
    decisionHistory(task, record);
    const inside = el("div", "", "note-actions");
    if (task.status === "answered" && task.answer && !working())
      inside.append(
        button("Reply", () => {
          if (!record.querySelector(".follow-up")) record.append(followUp(task));
          record.querySelector<HTMLTextAreaElement>(".follow-up textarea")?.focus();
        }),
      );
    if (
      task.shortcut === "now" &&
      !task.parentId &&
      !working() &&
      ["failed", "interrupted", "cancelled"].includes(task.status)
    )
      retryCommand(id, inside);
    inside.append(
      button("Remove", () => removeNote(id, task)),
    );
    inside.append(savedContext(task));
    record.append(inside);
    area.append(record);
    return area;
  }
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
      if (task.status === "answered" && task.answer && !working())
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
      !working() &&
      ["failed", "interrupted", "cancelled"].includes(task.status)
    )
      retryCommand(id, actions);
    if (task.status === "queued") actions.append(taskActions(task, true));
    if (task.status === "working") {
      if (task.approval) area.append(approvalBox(task)!);
      area.append(progress(task));
      actions.append(button("Stop", () => decide(task, "cancel")));
    } else if (active(task) && task.changes) {
      renderChangeReview(task, area, actions);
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
  if (!sources && (!task || (task.shortcut === "note" && !active(task))) && !working()) {
    const propose = button("Propose edit", () => {
      const instruction = block(id)?.text.trim();
      if (!instruction) return alertUser("Write an editorial note first.");
      if (instruction.length > 12000) return alertUser("Shorten the note to 12,000 characters.");
      if (!busy && !working() && !failed)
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
function runStateKey(r: Run) {
  return [
    r.id,
    r.status,
    r.undone ? 1 : 0,
    r.selected?.join(",") || "",
    (r.itemStates || []).join(","),
    (r.itemConflicts || []).map((value) => (value ? 1 : 0)).join(","),
    (r.itemUndone || []).map((value) => (value ? 1 : 0)).join(","),
    r.reviewing || "",
    r.discussion?.length || 0,
  ].join(":");
}
function decorations(doc: Node) {
  const out: Decoration[] = [];
  const activeList = runs.filter(active);
  const w = working();
  const proposed = new Set<string>();
  for (const run of activeList) {
    if (!run.changes) continue;
    const states = changeStates(run), conflicts = changeConflicts(run);
    for (let i = 0; i < run.changes.length; i++) {
      if (states[i] !== "pending" || conflicts[i]) continue;
      const change = run.changes[i];
      if (change.base?.id) proposed.add(change.base.id);
    }
  }
  let marked = new Set<string>();
  let near: string | undefined;
  if (w && w.mode !== "revise") {
    marked = new Set(w.focus ?? []);
    let preceding: string | undefined;
    doc.forEach((n) => {
      if (n.attrs.id === w.commandId) near = preceding;
      if (n.attrs.kind !== "note" && n.textContent.trim()) preceding = n.attrs.id;
    });
  }
  doc.forEach((n, pos) => {
    const id = n.attrs.id;
    let label = "";
    if (w && w.mode !== "revise" && w.status === "working") {
      label = marked.has(id)
        ? w.adapter + " drafting"
        : !marked.size && id === near
          ? "Near active command"
          : "";
    }
    if (!label && proposed.has(id)) label = "Proposed change";
    if (label)
      out.push(
        Decoration.node(pos, pos + n.nodeSize, {
          class: "target working scope-marker",
          "data-working": label,
        }),
      );
  });
  const commands = new Map(runs.filter((x) => x.commandId).map((x) => [x.commandId, x]));
  const activeKey = activeList.map(runStateKey).join(",");
  doc.forEach((node, pos) => {
    if (node.attrs.kind === "p" && node.textContent.startsWith("![")) {
      const ref = picture(node.textContent);
      if (ref)
        out.push(
          Decoration.node(pos, pos + node.nodeSize, { class: "image-reference" }),
          Decoration.widget(pos + node.nodeSize, () => previewPicture(ref), {
            key: ["image", node.attrs.id, node.textContent, pictureKey(ref.path)].join(":"),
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
        : "Ask Assistant";
    if (!task && !sourceNotes.has(id)) {
      out.push(Decoration.node(pos, pos + node.nodeSize, { class: "editorial-note" }));
    }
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
          : outcome(task);
      out.push(
        Decoration.node(pos, pos + node.nodeSize, {
          class:
            (task.proposal || task.answer || task.changes?.length) && !active(task)
              ? "command-note resolved"
              : "command-note",
          "data-status": task.shortcut === "note" ? "Editorial note · " + label : label,
          "data-action": task.shortcut || "now",
        }),
      );
    }
    const targetExists =
      task?.mode === "revise" &&
      doc.content.content.some((node) => node.attrs.id === task.target);
    out.push(
      Decoration.widget(pos + node.nodeSize, () => inlineNote(id, task, !!targetExists, action), {
        key: [
          "note",
          id,
          sourceNotes.has(id),
          action,
          task ? runStateKey(task) : "",
          task?.target,
          task?.approval?.id,
          task?.approval?.decision,
          activeKey,
          targetExists,
          batch.includes(task?.id || ""),
        ].join(":"),
        side: -1,
        stopEvent: () => true,
        ignoreSelection: true,
      }),
    );
  });
  // Keep command reviews local. In Assistant reviews, co-locate only
  // changes sharing an anchor, in the order they were proposed.
  const positions = new Map<string, number>();
  doc.forEach((node, pos) => positions.set(node.attrs.id, pos + node.nodeSize));
  for (const r of activeList) {
    if (!r.changes || r.status === "working" || (r.commandId && positions.has(r.commandId))) continue;
    const groups = new Map<number, number[]>();
    r.changes.forEach((change, i) => {
      // A sibling may have removed the target. Display the group at
      // the gap recorded by the server, or at the top for missing targets.
      let id = change.base?.id;
      const visited = new Set<string>();
      while (id && !positions.has(id) && !visited.has(id)) {
        visited.add(id);
        id = r.deletedAnchors?.[id] ?? undefined;
      }
      const anchor = id ? positions.get(id) ?? 0 : 0;
      if (!groups.has(anchor)) groups.set(anchor, []);
      groups.get(anchor)!.push(i);
    });
    const states = changeStates(r);
    const key = runStateKey(r);
    for (const [anchor, indices] of groups) {
      if (!indices.some((i) => states[i] === "pending")) continue;
      out.push(
        Decoration.widget(anchor, () => assistantReview(r, indices), {
          key: ["document", key, indices.join(","), w?.id].join(":"),
          side: -1,
          stopEvent: () => true,
          ignoreSelection: true,
        }),
      );
    }
  }
  for (const r of activeList) {
    if (r.mode !== "revise") continue;
    if (r.changes) continue;
    doc.forEach((n, pos) => {
      if (n.attrs.id !== r.target) return;
      const isWorking = r.status === "working";
      const text = serializeBlock(n);
      const changed = conflict(r) || text !== r.base.text || n.attrs.kind !== r.base.kind;
      const end = pos + n.nodeSize;
      if (!changed)
        out.push(
          Decoration.node(pos, end, {
            class: "target" + (isWorking ? " working" : ""),
            "data-working": r.adapter + " drafting…",
          }),
        );
      if (!isWorking)
        out.push(
          Decoration.widget(
            end,
            () => compare(r, { kind: n.attrs.kind, id: r.target, text }),
            {
              key: [
                r.id,
                n.attrs.kind,
                changed,
                changed ? text : "",
                r.staleEvidence,
                drafts.has(r.id),
              ].join(":"),
              side: -1,
              stopEvent: () => true,
              ignoreSelection: true,
            },
          ),
        );
    });
  }
  return out;
}
function jump(r: Run & RevisionTarget) {
  if (narrow()) openPanel(false);
  ed.jump(r.target);
  document.querySelector(`[data-review="${r.id}"]`)?.scrollIntoView({ block: "center" });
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
      saved.modelContext ?? context,
      r.mode,
      r.adapter,
      r.baseRev,
      r.lookup,
      r.lookups,
      saved.reads ?? (saved.status === "queued" ? saved.deferred?.reads : []),
      saved.evidence,
      saved.toolFailures ?? (saved.status === "queued" ? saved.deferred?.toolFailures : []),
      saved.webSearches ?? (saved.status === "queued" ? saved.deferred?.webSearches : []),
    );
  });
  link.className = "context-link";
  link.setAttribute("aria-haspopup", "dialog");
  return link;
}
function shortcutBlocked(command: Shortcut) {
  if (commandVersion !== 4) return "Restart Folio to enable commands. Shift+Enter keeps this text.";
  if (failed) return "Saving is unavailable. Keep this line until reconnected.";
  if (!command.instruction) return command.kind === "note" ? "Type a note." : "Type an instruction.";
  if (command.instruction.length > 12000) return "Shorten this instruction to 12,000 characters.";
  return "";
}
function shortcutHint(command: Shortcut) {
  if (command.kind === "note") return "Enter · Save note   /   Shift+Enter · Keep text";
  const operation =
    command.kind === "todo" ? "Save for later" : working() || busy ? "Run next" : "Run now";
  return "Enter · " + operation + " · Auto-select passages   /   Shift+Enter · Keep text";
}
async function submitShortcut(
  command: Omit<Shortcut, "kind"> & { kind: "now" | "todo" | "note" | "source" },
  parentId?: string,
) {
  const { kind, commandId, instruction } = command;
  const queue = kind === "todo" || !!working() || busy ||
    (kind === "now" && !parentId && queued().some((task) => task.shortcut === "now"));
  if (kind === "source" && queue) return alertUser("Finish the open request first.");
  if (!queue) busy = true;
  alertUser();

  const result = await change({
    op: queue ? "queue" : "start",
    mode: "command",
    shortcut: kind,
    attached: !parentId && sourceNotes.has(commandId) && block(commandId)?.kind === "note",
    commandId,
    parentId,
    projectAccess: true,
    prompt: instruction,
  });
  if (parentId && result?.run && !result.rejected) replies.delete(parentId);
  if (!queue) busy = false;
  ed.refresh();
  if (queue && kind === "now" && !working() && !busy && !failed) {
    const next = queued().find((task) => task.shortcut === "now");
    if (next) void runTask(next.id);
  }
}
async function runTask(id: string) {
  if (working() || busy || failed) return;
  busy = true;
  compose();
  await change({ op: "run-task", id });
  busy = false;
  if (failed) batch = [];
  compose();
}
function taskActions(r: Run, inline = false) {
  const actions = el("div", "", "task-row");
  if (!working()) actions.append(button("Run", () => runTask(r.id)));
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
          if (!working()) void runTask(batch[0]);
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

function changeCountsText(r: Run) {
  const states = changeStates(r);
  const accepted = states.filter((state) => state === "accepted").length;
  const rejected = states.filter((state) => state === "rejected").length;
  const pending = states.filter((state) => state === "pending").length;
  const undone = states.filter((state, i) => state === "accepted" && changeUndone(r, i)).length;
  const conflicts = changeConflicts(r).filter((value, i) => value && states[i] === "pending").length;
  const parts: string[] = [];
  if (pending) parts.push(pending + " pending");
  if (conflicts) parts.push(conflicts + " target changed");
  if (accepted > undone) parts.push(accepted - undone + " accepted");
  if (rejected) parts.push(rejected + " rejected");
  if (undone) parts.push(undone + " undone");
  return parts.join(" · ");
}
function reviewCard(r: Run, i: number, change: Edit) {
  const state = changeStates(r)[i];
  const conflicted = state === "pending" && changeConflict(r, i);
  const card = el(
    "div",
    "",
    "change-card " + state + (conflicted ? " conflict" : ""),
  );
  card.dataset.changeIndex = String(i);
  const description =
    "#" + (i + 1) + " · " + change.operation +
    (change.number === "here"
      ? " · at command"
      : change.number
        ? " · block " + change.number
        : " · start of draft") +
    " · " +
    (change.after?.kind || change.base?.kind || "");
  card.append(el("div", changeLabel(r, i) + " · " + description, "change-card-title"));
  if (state !== "pending") return card;
  card.tabIndex = -1;
  if (change.base && !conflicted && !(r.deletedAnchors && change.base.id in r.deletedAnchors)) {
    card.append(
      button("Locate", () => {
        if (narrow()) openPanel(false);
        ed.jump(change.base!.id);
      }),
    );
  }
  if (change.base && change.operation !== "insert") card.append(el("del", change.base.text));
  if (change.after) {
    card.append(el("ins", change.after.text));
    const ref = change.after.kind === "p" && picture(change.after.text);
    if (ref) card.append(previewPicture(ref));
  }
  if (conflicted)
    card.append(el("p", "Target changed. Reject this change or request edits on the current draft.", "meta"));
  const actions = el("div", "", "actions");
  const discuss = button("Discuss", () => discussEdit(r, card, true, i));
  const accept = button("Accept", () => decide(r, "accept", undefined, undefined, i), true);
  const reject = button("Reject", () => decide(r, "reject", undefined, undefined, i));
  discuss.disabled = conflicted || !!working();
  accept.disabled = conflicted;
  actions.append(discuss, accept, reject);
  if (!r.commandId && pendingChanges(r).length > 1)
    actions.append(
      button("Previous", () => locateReview(r, card, -1)),
      button("Next", () => locateReview(r, card, 1)),
    );
  card.append(reasonBox(r, i), actions);
  if (questions.has(questionKey(r.id, i)) && !conflicted) discussEdit(r, card, false, i);
  transcript(r, card, i);
  return card;
}
function batchActions(r: Run, actions: HTMLElement) {
  const pending = pendingChanges(r);
  const conflicts = changeConflicts(r);
  const applyAll = button("Apply all remaining", () => decide(r, "accept", undefined, pending), true);
  applyAll.disabled = !pending.length || pending.some((i) => conflicts[i]);
  actions.append(applyAll, button("Reject all remaining", () => decide(r, "reject")));
}
function renderChangeReview(r: Run, container: HTMLElement, actions: HTMLElement) {
  transcript(r, container, null);
  (r.changes || []).forEach((change, i) => container.append(reviewCard(r, i, change)));
  batchActions(r, actions);
}
function assistantReview(r: Run, indices: number[]) {
  const box = el("div", "", "review document-review");
  box.contentEditable = "false";
  box.dataset.documentReview = r.id;
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Proposed changes");
  for (const i of indices) box.append(reviewCard(r, i, r.changes![i]));
  return box;
}
function locateReview(r: Run, from?: HTMLElement, direction = 1) {
  if (narrow()) openPanel(false);
  const cards = Array.from(document.querySelectorAll<HTMLElement>(
    `[data-document-review="${r.id}"] .change-card.pending`,
  ));
  if (cards.length) {
    const index = from ? (cards.indexOf(from) + direction + cards.length) % cards.length : 0;
    cards[index].focus({ preventScroll: true });
    cards[index].scrollIntoView({ block: "center" });
    return;
  }
  const pending = pendingChanges(r);
  const target = pending.map((i) => r.changes![i].base?.id).find((id) => id && block(id));
  if (target) ed.jump(target);
  else ed.view.focus();
}
function assistantProposalSummary(r: Run, row: HTMLElement, actions: HTMLElement) {
  row.append(el("p", "Proposal · " + changeCountsText(r), "proposal-summary"));
  actions.append(button("Review in document", () => locateReview(r), true));
  batchActions(r, actions);
}
function conversation() {
  targetMissing = runs.some(
    (r) => active(r) && r.mode === "revise" && !block(r.target),
  );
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
    const changed = active(r) && hasAnyConflict(r);
    const status = r.changes?.length ? (active(r) ? statusName(r.status) : "Reviewed") : outcome(r);
    row.append(el("strong", r.adapter + " · " + (changed ? "Target changed" : status)));

    if (r.answer || r.error) row.append(agentResponse(r, "reply"));
    if (r.changes?.length && !active(r)) {
      row.append(el("p", "Proposal · " + changeCountsText(r), "meta"));
      transcript(r, row);
    }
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
        if (r.approval) row.append(approvalBox(r)!);
        row.append(progress(r));
      } else if (r.changes) {
        assistantProposalSummary(r, row, actions);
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
      !working() &&
      !r.insertId &&
      (!r.target || block(r.target))
    ) {
      actions.append(
        button("Use instruction again", () => {
          if (r.target) ed.jump(r.target);
          prompt.value = r.prompt;
          openPanel(true);
          prompt.focus();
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
let historyRequest = 0;
async function historyView(refresh = false) {
  const requestId = ++historyRequest;
  if (historyOpen && !refresh) {
    openPanel(false);
    return;
  }
  if (!refresh) await flush();
  const data: State = await request("/timeline");
  if (requestId !== historyRequest || (refresh && !historyOpen)) return;
  const t = $("#timeline");
  const expanded = new Set(Array.from(t.querySelectorAll<HTMLElement>("[data-history][open]"),
    (node) => node.dataset.history));
  t.replaceChildren(el("h3", "Writing history"));
  const entries: { at: number; node: HTMLElement }[] = [];
  for (const v of data.history) {
    const d = details(v.action + " · r" + v.id, stamp(v.at));
    d.dataset.history = "r" + v.id;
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
    d.dataset.history = "run-" + r.id;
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
    for (const [idx, c] of (r.changes || []).entries()) {
      d.append(
        el(
          "p",
          "#" + (idx + 1) + " · " + changeLabel(r, idx) +
            " · " +
            c.operation +
            " · " +
            (c.number === "here" ? "at command" : c.number || "start of draft"),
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
            [],
            r.deferred!.toolFailures ?? [],
            r.deferred!.webSearches ?? [],
          ),
        ),
      );
    if (r.proposal) d.append(el("p", "Original suggestion\n" + (r.originalProposal || r.proposal)));
    transcript(r, d);
    decisionHistory(r, d);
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
    const at = Math.max(r.events.at(-1)!.at, r.decisions?.at(-1)?.at ?? 0, r.outcomes?.at(-1)?.at ?? 0);
    entries.push({ at, node: d });
  }
  for (const entry of entries.sort((a, b) => b.at - a.at)) {
    if (expanded.has(entry.node.dataset.history)) entry.node.setAttribute("open", "");
    t.append(entry.node);
  }
  if (!refresh) openPanel(true, true);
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
  if (!block(anchor)) return alertUser("Place the cursor in a manuscript block.");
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
    projectAccess: true,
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
      if (busy || ed.view.composing || working())
        throw Error("Finish the current action before switching.");
      if (
        drafts.size ||
        [...questions.values(), ...replies.values(), ...reasons.values()].some((text) => text.trim()) ||
        prompt.value.trim() ||
        Array.from(document.querySelectorAll<HTMLTextAreaElement>(".follow-up textarea")).some(
          (t) => t.value.trim(),
        )
      )
        throw Error("Finish or clear your unsent draft before switching.");
      await flush();
      if (failed || dirty || pending) throw Error("Save your writing before switching.");
    },
    (id) => ed.jump(id),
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
    locked: lockedBlocks,
    lockedBlocked: () =>
      alertUser("This paragraph is locked until its proposal is accepted or rejected."),
    select: compose,
    decorations,
    flush,
  });
  side = workspace({
    request,
    showLibrary: (open) => {
      if (open) focusMode(false);
      if (open && !wide.matches) openPanel(false);
      else layout();
    },
    comment,
    jump: (id) => ed.jump(id, true),
  });
  $("#outline-toggle").onclick = () => {
    outlineWanted = !!$("#outline").hidden;
    if (side.visible()) side.close();
    if (!wide.matches) openPanel(false);
    layout();
  };
  $("#outline").onclick = (e) => {
    if (narrow() && (e.target as Element).closest("button")) {
      outlineWanted = false;
      layout();
    }
  };
  $("#notes").onclick = () => {
    if (wide.matches) {
      marginNotes = !desk.classList.contains("margin-notes");
      openPanel(false);
    } else openPanel(!notesOpen, false, true);
  };
  wide.addEventListener("change", () => {
    outlineWanted = wide.matches;
    if (notesOpen || (side.visible() && !wide.matches)) openPanel(false);
    else layout();
  });
  $("#focus").onclick = () => {
    focusMode(!desk.classList.contains("focused"));
    ed.view.focus();
  };
  // Handle Focus before ProseMirror's Escape binding selects the parent node.
  ed.view.dom.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.isComposing && desk.classList.contains("focused")
        && !ed.view.dom.querySelector(".shortcut-menu")) {
      e.preventDefault();
      e.stopPropagation();
      focusMode(false);
    }
  }, true);
  updateReader();
  $("#locate-command").onclick = () => {
    if (side.overlay()) side.close();
    const r = commandRun();
    if (!r?.commandId) return;
    tasksOpen = false;
    taskList();
    if (r.mode === "revise" && block(r.target)) jump(r);
    else if (block(r.commandId)?.kind === "note") ed.jump(r.commandId);
    else openPanel(true);
  };
  $("#todos").onclick = () => {
    if (narrow()) openPanel(false);
    if (side.overlay()) side.close();
    tasksOpen = !tasksOpen;
    taskList();
  };
  $("#assistant").onclick = () => openPanel(!!panel.hidden || historyOpen || notesOpen);
  $("#history").onclick = () => historyView().catch((e) => alertUser(e.message));
  $("#close").onclick = () => {
    openPanel(false);
    ed.view.focus();
  };
  $("#preview-context").onclick = () => {
    const instruction = prompt.value.trim();
    const selection = ed.selectionContext();
    const requestMode = "document";
    const preview = request("/preview", {
      mode: requestMode,
      target: selection.blockId,
      selection: selection.text || undefined,
      prompt: instruction,
      ...assistantAccess,
      doc: ed.get(),
    });
    void inspectContext(preview, requestMode, adapter);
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
      if (desk.classList.contains("focused")) focusMode(false);
      else if (side.visible() && panel.hidden) side.close();
      else openPanel(false);
      ed.view.focus();
    }
  });
  ed.toolbar();
  updateCount();
  saved();
  openPanel(false);
  conversation();
  if (history.state?.project === projectToken && history.state.heading) {
    ed.jump(history.state.heading);
    history.replaceState(null, "");
  }
  if (working()) poll();
  window.setInterval(() => void refreshPictures(), 2000);
  window.addEventListener("focus", () => void refreshPictures());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refreshPictures();
  });
  void refreshPictures();
  if (commandVersion !== 4)
    alertUser("This server needs a restart for commands. Save your writing and restart Folio.");
}
boot().catch((err) => alertUser(err.message));

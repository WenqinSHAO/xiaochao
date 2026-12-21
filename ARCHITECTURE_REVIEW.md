# Folio architecture

## Current design · 20 December 2026

Folio is a local single-editor workspace. The browser edits and reviews; the local
Python server is the authority for saved state; an agent adapter runs one model
turn at a time against a frozen revision and returns structured results.

```text
Browser app ── snapshots, decisions ──▶ Local Python server (authority)
     ▲                                      │ builds model context + tools
     │ committed edits, revisions           ▼
     └──────────────────────────────── Agent adapter ── model API / Codex
```

## Boundaries

### Browser app (`web/`)

- ProseMirror owns flat blocks with stable IDs, headings 1–4, inline Markdown
  marks, keyboard commands, selections, outline and in-session undo.
- [main.ts](web/main.ts) renders review cards, locks, pending summaries, history
  and the context inspector. It captures immutable editor snapshots and serializes
  saves; a response never replaces live editor state. Accepted edits are replayed
  from the server's committed operations.
- [workspace.ts](web/workspace.ts) reads project files and citations; annotations
  are displayed separately from source text. [projects.ts](web/projects.ts)
  handles project switching and public exports.
- Editor history carries the request ID and acceptance revision through undo/redo;
  the server verifies the reversal before accepting it.

### Local server (`folio/`)

- [store.py](folio/store.py) owns SQLite transactions, revisions, requests, locks,
  approvals, project state and the recovery rules for interrupted turns.
- [edits.py](folio/edits.py) validates numbered operations against the frozen
  revision, tracks per-change states, resolves pending changes against applied
  siblings and deletion gaps, and returns both the updated document and exact
  editor replay operations.
- [tools.py](folio/tools.py) implements the scoped read-only tools plus
  create-only `write_artefact`; [context.py](folio/context.py) packs supplied
  context; [project.py](folio/project.py), [library.py](folio/library.py),
  [annotations.py](folio/annotations.py) and [media.py](folio/media.py) guard
  filesystem, citation, annotation and picture boundaries.
- [projects.py](folio/projects.py) allows one open project per server, enforces
  file locks and refuses switching while an agent task is active.
- Writer edits are revisioned normally; only acceptance and explicit
  `write_artefact` calls let an agent change local state.

### Agent adapters

Both backends share one turn contract: build `modelContext` and tool schemas,
run the turn, record tool reads, return a structured result; never write the
manuscript directly.

- **Codex App Server** ([agent.py](folio/agent.py), [rpc.py](folio/rpc.py)):
  ephemeral read-only thread, disabled built-in shell, scoped dynamic tools,
  approvals proxied to the writer, and App Server `inputText`/`inputImage`
  content items for tool results.
- **DeepSeek thin harness** ([deepseek.py](folio/deepseek.py)): in-process
  streaming Chat Completions loop with the same tools, `submit_result`, optional
  Search/Fetch web tools and multimodal tool messages for images. See
  [CONTEXT_REVIEW.md](CONTEXT_REVIEW.md) for the context loop.
- Both enforce a 30-minute turn limit and a 5-minute inactivity limit. An
  interrupted turn is marked interrupted on restart and never replayed.

## Review and persistence

One agent turn runs at a time; pending review does not occupy the turn. Each
proposal change has `pending`, `accepted` or `rejected` state, its own lock and
its own decision record. Disjoint proposals can coexist; existing edits and locks
are checked on every save and acceptance.

A card or batch is one revision and one undo step. Insertions follow their own
anchor's applied replacement or recorded deletion gap, ordered by original block
order and proposal index, regardless of acceptance order. A conflict affects only
that change; other cards remain usable. Rejection creates no revision and keeps
the suggestion in history. History is a view over the lossless revision log;
decisions retain indices, revision, timestamp, per-card notes and verified
undo/redo outcomes.

SQLite stores compressed revisions and runs, a small run index for autosave,
source excerpts, file versions, pins and annotations. [Projects](folio/projects.py)
isolate databases and files under `Folio Projects/`. [Exports](web/projects.ts)
omit editorial blocks and include only public text and pictures; annotations
travel with files separately from publication content.

The project browser reads the latest revision through a read-only SQLite
connection for each project and caches its public headings and edit time until
the database file changes. Listing a project never starts its agent or triggers
run recovery. The home database holds a `project_shelf` table keyed by project
folder name for pinning and archiving. These settings are local to the library,
independent of manuscript revisions and invisible to the agent.

## Records and the RSI surface

Folio deliberately records enough to inspect, replay and improve its own
behavior:

- **Manuscript history**: every revision, grouped typing changes and the
  relationship between snapshot revisions and requests.
- **Run records**: prompt, mode, base revision, events, answer, changes,
  discussion turns, original suggestions, per-change states/conflicts and
  reversible outcomes.
- **Supplied context**: the exact `modelContext` user JSON, developer
  instructions, response schema and tool schemas; supplied excerpts, gaps,
  selection and editorial notes.
- **Observed work**: tool arguments/results (bounded pages, files, SVG and image
  metadata), tool failures, web activity, progress/commentary updates, created
  files, approvals and timing events.
- **Decisions**: accepted/rejected indices, revision, timestamp, optional local
  reasons and per-card notes; undo/redo records identify the verified decision
  and revision.

Deliberately **not** recorded: hidden model reasoning, verified attention, raw
streamed output that was not returned, or image bytes in run history. Decision
reasons stay local and are excluded from model context and `read_decisions`.
There is no telemetry or automatic training.

This record is the substrate for **recursive self-improvement** work: an agent or
developer can replay turns, inspect failure and conflict patterns, compare tool
use and context packing, and evaluate prompt, tool or harness changes offline.
Today that loop is explicit and developer-driven; Folio does not rewrite itself,
train on runs or call models in the background.

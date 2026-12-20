# Folio architecture review

## Current design · 20 December 2026

Folio is a local single-editor workspace. The writer edits a flat ProseMirror
manuscript, delegates local work with inline `@now`/`@note` commands, uses a
single-prompt Assistant for research and coordinated edits, and browses evidence
in Artefacts. The agent can inspect more material within its granted scope and
returns validated proposals; Folio applies the writer’s decision. See
[README.md](README.md) for controls and
[DOCUMENT_OPERATIONS.md](DOCUMENT_OPERATIONS.md) for the operation contract.

### Requests and authority

| Entry point | Starting information | Permitted manuscript result |
| --- | --- | --- |
| Inline `@now` | Instruction, command position, numbered draft and linked excerpts | Answer or one or more inserts, replacements or deletions for manual selection |
| Inline `@note` | Line text | Editorial note stored locally; no agent call; included in later Assistant context |
| Assistant | Instruction, highlighted selection/current paragraph, numbered draft, editorial notes, project-file tools and recent exchanges | Discussion of pending work or coordinated changes to unlocked targets |
| Discuss on any pending proposal | Original request, base, current proposal, excerpts and recent follow-ups | Explanation or new wording for the same operation and target |

Legacy `@todo` notes and queued tasks remain readable under To-dos; the command
menu offers `@now` and `@note`.

### Concurrency and locks

One agent turn runs at a time. The next queued `@now` can start while earlier
proposals await review. Legacy manual batches still pause for a decision.
Each task keeps its original revision and its dispatch revision.

Selectors and reads convey context. The agent can replace its intended target
set while drafting. On completion, only proposed targets and the inline anchor
stay locked. The editor checks content, formatting and identity. The server
rechecks locks, target snapshots and revision numbers. A save identifies locks
visible when typing began so a newly arriving lock preserves earlier typing
and invalidates stale suggestions.

The save queue captures immutable editor states. When an acceptance succeeds,
the editor applies the same transaction to live writing and to snapshots queued
during the request. Each change has pending, accepted or rejected state and its
own lock. Assistant cards group at their manuscript targets with navigation
between pending cards. Inline reviews stay at the command. Both use the same
card and batch controls. Follow-ups have separate cancellation tokens.

### Navigation, evidence and adapters

[Context assembly](folio/context.py) and [the store](folio/store.py) build the
initial input and freeze revisions. Two backends share the same run contract:

- **Codex App Server** ([agent.py](folio/agent.py), [rpc.py](folio/rpc.py)):
  ephemeral read-only threads, disabled built-in shell, scoped dynamic tools and
  transparent writer approval proxying for command/file/permission requests.
- **DeepSeek thin harness** ([deepseek.py](folio/deepseek.py)): in-process
  streaming Chat Completions tool loop with the same scoped tools, a
  `submit_result` schema tool and optional `web_search`/`web_fetch` tools over
  DeepSeek Search/Fetch APIs. Both enforce 5-minute inactivity and 30-minute turn
  limits.

Tools ([tools.py](folio/tools.py)):

- `manuscript_outline`, `search_manuscript`, `read_passage` navigate a frozen
  revision; only complete blocks from input or complete reads are edit targets.
- `mark_edit_scope` replaces a turn’s editing locks. Every edit still needs review.
- `read_editorial` pages larger note and proposal collections. Assistant can use
  `read_decisions` for earlier choices without access to decision reasons.
- `read_source` reads cited versions; `read_artefact`, `search_artefact`,
  `list_project` and `search_project` read permitted project text and SVG plots
  with digests to flag changes. `read_image` validates and sends permitted
  raster images to the model while keeping only metadata in run history.
- `write_artefact` creates fresh project files inside the project root (text,
  CSV/TSV, validated static SVG). Ordinary replies never create files.

### Review, persistence and export

[Edits](folio/edits.py) validate numbered operations against the run snapshot.
Insertions follow the original block (`0` = start in Assistant, `here` = command
anchor inline); replace/delete a block once; multiple inserts at one anchor keep
proposal order even when accepted individually. The server resolves positions
against the live manuscript, accounting for replacements and deletion gaps
from this proposal. Its response includes the exact operations for the editor
and queued snapshots. A card or batch is one revision and one undo step. Conflicts are isolated per change. Every accepted edit is an explicit
writer action; automatic acceptance is disabled.

SQLite stores compressed revisions, requests, source excerpts and file versions.
A small run index lets autosave retrieve active requests without unpacking the
full history. The store records each decision with its card indices, time,
revision and optional private reasons. ProseMirror carries the request ID and
acceptance revision through undo and redo. The store checks the exact changes
against that decision before allowing a reversal through a sibling lock.
Other requests retain their locks. History groups consecutive typing and
shows reversals alongside their decisions.

[Projects](folio/projects.py) isolate database and files under `Folio Projects/`.
[Exports](web/projects.ts) omit editorial blocks, preserve inline Markdown and
picture references, and embed validated images in HTML. [Annotations](folio/annotations.py)
travel with files separately from publication text.

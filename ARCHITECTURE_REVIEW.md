# Folio architecture review

## Current design · 19 December 2026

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
| Assistant | Instruction, highlighted selection/current paragraph, numbered draft, editorial notes, project-file tools and recent exchanges | Answer or coordinated changes for manual selection; answer-only while proposals are pending |
| Discuss on a pending single-block suggestion | Original request, base, current proposal, excerpts and recent follow-ups | Explanation or new wording for the same operation and target |

Legacy `@todo` notes and queued tasks remain readable under To-dos; the command
menu offers `@now` and `@note`.

### Concurrency and locks

One agent turn runs at a time; pending proposals do not occupy the turn. Each
active request derives a lock set from its `mark_edit_scope` focus, fixed target,
command anchor and proposed change targets. Pending requests may overlap only
when locks are disjoint. Locked blocks are read-only: the editor rejects
transactions touching them and server saves refuse changes. Locks release on
accept, reject, cancel, failure or interruption. A document-wide Assistant
request is refused while any block is locked.

The browser schedules waiting tasks and pauses batches at proposals. The store
preserves each task’s original revision and records the launch revision. Later
tasks never move to a newer snapshot automatically. Proposal follow-ups have
separate cancellation tokens.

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
- `mark_edit_scope` reports advisory target highlights/locks; it grants no edits.
- `read_source` reads cited versions; `read_artefact`, `search_artefact`,
  `list_project` and `search_project` read permitted project text with digests
  to flag changes.
- `write_artefact` creates fresh project files inside the project root (text,
  CSV/TSV, validated static SVG). Ordinary replies never create files.

### Review, persistence and export

[Edits](folio/edits.py) validate numbered operations against the run snapshot.
Insertions follow the original block (`0` = start in Assistant, `here` = command
anchor inline); replace/delete a block once; multiple inserts at one anchor keep
order. Acceptance rechecks all anchors and applies the selected subset atomically
in one revision and one undo step. Every accepted edit is an explicit writer
action; automatic acceptance is disabled.

SQLite stores revisions, requests, locks, source excerpts and file versions
(compressed for new records). History combines grouped typing changes with
decisions, reasons and reversals; undo/redo affects document text, not proposal
status.

[Projects](folio/projects.py) isolate database and files under `Folio Projects/`.
[Exports](web/projects.ts) omit editorial blocks, preserve inline Markdown and
picture references, and embed validated images in HTML. [Annotations](folio/annotations.py)
travel with files separately from publication text.

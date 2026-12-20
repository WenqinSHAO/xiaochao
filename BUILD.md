# Folio · build brief

Folio is a local, single-editor writing workspace powered by a live agent backend
(Codex App Server or the in-process DeepSeek thin harness). See [README.md](README.md)
for usage, [DOCUMENT_OPERATIONS.md](DOCUMENT_OPERATIONS.md) for the agent operation
contract, [ARCHITECTURE_REVIEW.md](ARCHITECTURE_REVIEW.md) for design decisions and
[NEXT_SESSION.md](NEXT_SESSION.md) for the current handoff.

## Product goals

- **Write in the manuscript.** Block-level `@now` commands delegate immediate work;
  `@note` leaves an editorial note without calling the agent. Answers, proposals and
  decisions stay inline with their command, with resolved commands compacted into one
  expandable line.
- **Plan in Assistant.** One prompt and one send action handles background research,
  answers and coordinated edits across the whole draft. The draft, editorial notes,
  project-file tools and a highlighted selection are available without mode switches.
  Pending proposals remain available for discussion. The agent can propose
  changes to other blocks. Locked passages remain readable as context.
- **Browse project files in Artefacts.** Import or watch project files, link selected
  evidence to manuscript notes and preserve the source body with portable annotations.
  Only explicit file creation produces an agent artefact; chat replies stay in chat.
- **Review before apply.** The agent proposes explicit block operations. Every change
  requires manual acceptance; automatic acceptance is disabled.
- **Preserve decisions.** Keep the original suggestion, discussion, accepted wording
  or selected changes, optional reason, undo/redo outcomes and grouped typing history.
- **Local-first integrity.** The editor works offline. SQLite stores manuscript,
  revisions, requests, locks and sources locally. Exports contain only public text.

## Interaction and editing model

- Public blocks are `p`, `h1`–`h4`, `bullet` and `number`. Notes are editorial blocks.
- Inline Markdown formatting is supported through the toolbar and shortcuts: bold,
  italic, strikethrough, inline code and safe links.
- Inline commands: `@now` runs now; `@note` stores an editorial note. Legacy `@todo`
  tasks remain readable under To-dos.
- Assistant: single prompt, single send, no user-facing mode or context checkboxes.
- Selected text/current paragraph is highlighted context, not the only context and not
  an edit restriction; the agent can inspect the draft and project files with tools.
- The agent claims intended edit targets early and can revise that set. A ready
  proposal locks its actual targets. Unrelated writing continues during review.
- Both inline commands and Assistant can propose multiple changes. Each change
  has pending, accepted or rejected state, its own lock and review card in the
  manuscript. Assistant groups cards at each target and offers navigation
  between pending changes. Inline reviews stay at the command. Both support
  batch decisions.
- One agent turn runs at a time; pending review does not occupy the turn.

## Integrity invariants

- Questions grant zero manuscript writes. Proposals name complete snapshot blocks and
  valid operations; invalid, partial or stale targets fail closed.
- Acceptance rechecks targets atomically against current state, preserves unrelated
  edits and applies each accepted change or batch of remaining changes in one
  revision and one undo step. The final pending change on a block releases its lock.
  Insertions follow sibling replacements or a known deletion gap in proposal order.
- An independently changed or deleted target produces **Target changed** for that change only;
  unaffected changes remain usable. Rejection creates no manuscript revision and
  remains in history.
- History records revisions, requests, alternatives, decisions, reasons and reversals.
  Undo and redo identify one accepted card or batch by request, revision and
  verified text changes. Decided cards stay closed. Reasons stay local.
- Exports omit notes, pending suggestions, conversation, history and internal paths;
  HTML sanitizes/escapes content and embeds validated pictures; Markdown keeps
  project-relative picture references and inline Markdown.
- Agent-created files stay inside the project folder, use validated types, and are
  create-only (numbered copy on collision). The test adapter is visibly labelled and
  makes no model calls.

## Remaining scope

Arbitrary text-span edits, manual panel resizing, a separate reader preview, named
checkpoints, history management controls and remote page capture remain deferred.
No automated learning or external telemetry is implemented.

## Regression checks

| Exercise | Expected result |
| --- | --- |
| Enter `@note` and `@now` commands while writing. | Notes persist without agent calls and appear in later Assistant context; immediate tasks run one at a time. |
| Format text and headings, undo/redo, reopen. | Headings 1–4 and inline Markdown persist and render correctly in both exports. |
| Ask Assistant for an outline while notes exist and proposals are pending. | Assistant can discuss pending proposals and propose a disjoint outline. Decide changes individually or apply remaining changes in one undo step. |
| Type while a proposal arrives or acceptance is saving. | Earlier typing survives the lock. After reload, accepted wording and unrelated typing both remain. |
| Edit or delete a locked block. | Edit is refused; proposal remains reviewable. |
| Import a picture and export both formats. | HTML embeds the image; Markdown keeps a relative reference; editorial content is omitted. |

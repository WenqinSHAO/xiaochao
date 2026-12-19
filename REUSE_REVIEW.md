# Folio reuse review

Folio keeps a small local stack and adds no upstream application code. An earlier
source review (12 December 2026) compared six public agent/editor projects; none
was adopted because their distributed sync, editing frameworks or storage stacks
would duplicate Folio’s responsibilities. The implementation keeps authorization,
review and history in Folio regardless of backend.

## Choices

- **Editor — ProseMirror (MIT).** Flat blocks, stable IDs, undo/history and inline
  marks are implemented directly in [editor.ts](web/editor.ts). Canonical inline
  Markdown parsing/rendering lives in [inline.ts](web/inline.ts); bounded word
  diffs use jsdiff (BSD-3-Clause); Markdown references use Marked and DOMPurify.
  Avoid pulling a second rich-text framework for the narrow schema.
- **Storage — SQLite + Python stdlib.** Revisions, requests, locks, file versions
  and excerpts live in SQLite; new records use stdlib zlib compression. History
  grouping is a view over the lossless revision log. Selective undo of arbitrary
  earlier edits remains deferred.
- **Agents — two backends over one turn contract.** The Codex adapter uses the
  App Server protocol through the Pickles-derived JSON-RPC transport
  ([rpc.py](folio/rpc.py)); the DeepSeek thin harness uses stdlib HTTP streaming
  Chat Completions plus the Search/Fetch tool APIs ([deepseek.py](folio/deepseek.py)).
  Both share Folio’s context, tools and validation. Keep adapters replaceable; do
  not move edit authority into a backend.
- **Scope and review — retained in Folio.** Server-side snapshot/target checks,
  read-only locks, approval proxying and proposal validation stay independent of
  model or transport. Context never grants edit rights, and anchors are never
  silently relocated.
- **Artefacts — files on disk.** Markdown/plain-text annotations embed an inert
  marked JSON block; structured files use an `.folio.md` companion. The source
  body stays intact and annotation markup is excluded from model input.

If future source extraction is needed, preserve license notices, check nested
dependencies and avoid copyleft code unless compatible with Folio’s use.

# Folio handoff · 20 December 2026

Run `npm ci` on a fresh checkout. Start with `npm run demo` (delayed test
adapter), `npm start` (live Codex) or `npm start -- --backend deepseek` (thin
DeepSeek harness). See [README.md](README.md) for usage,
[BUILD.md](BUILD.md) for product goals and
[DOCUMENT_OPERATIONS.md](DOCUMENT_OPERATIONS.md) for the operation contract.

## Where to start

| Concern | Implementation and decisions |
| --- | --- |
| Editing | [Editor](web/editor.ts) owns flat ProseMirror blocks, stable IDs, h1–h4, inline Markdown marks (bold/italic/strike/code/link), keyboard input, outline and undo. Formatting round-trips through canonical Markdown ([inline.ts](web/inline.ts)). |
| Requests | [Context](folio/context.py) assembles public passages, notes, selection and tools. [Store](folio/store.py) freezes revision, sources and access, and enforces locks. [Inspector](web/context.ts) distinguishes supplied input from later reads. |
| Codex | [Adapter](folio/agent.py) opens an ephemeral App Server thread per turn through [rpc.py](folio/rpc.py); scoped tools, read-only sandbox, disabled shell and writer-proxied approvals. |
| DeepSeek | [Thin harness](folio/deepseek.py) runs streaming Chat Completions tool calls in-process with the same tools/validation, a `submit_result` tool and optional Search/Fetch web tools (`DEEPSEEK_WEB_TOOLS=0` disables). Select with `--backend deepseek`. |
| Decisions | [Edit validation](folio/edits.py) resolves numbered targets against the saved revision; acceptance rechecks anchors and applies a selected subset in one undo step. Decisions keep original suggestion, discussion, final wording, reason and reversals. |
| Projects / exports | [Projects](folio/projects.py) isolate SQLite and files under `Folio Projects/`. [Exports](web/projects.ts) include only public blocks, preserve inline Markdown, embed images in HTML and use relative picture paths in Markdown. |
| Artefacts | [Reader](web/workspace.ts) sanitizes Markdown with Marked/DOMPurify. [Library](folio/library.py) checks selections and freezes cited versions. [Annotations](folio/annotations.py) persist in files/companions, excluded from model input. |

## Invariants

- One turn at a time. Queued `@now` requests proceed while disjoint proposals
  await review. Legacy `@todo` batches still pause. Use `@note` for deferred work.
- Assistant can inspect pending work and propose disjoint edits. Reading and
  selection take no locks. `mark_edit_scope` replaces early editing locks.
  Ready proposals lock their targets. Earlier unsaved typing takes priority.
- Discuss works per pending change (and for legacy single suggestions). Each
  change has pending, accepted or rejected state and its own lock. Review cards
  group at each Assistant target or at an inline command. Assistant shows
  counts and batch actions. The server resolves shared anchors and returns
  committed edits for replay. Undo and redo carry the request ID and acceptance
  revision. History retains per-card reasons and reversals without reopening
  decided cards.
- All proposals require manual acceptance; automatic acceptance is disabled.
  Ordinary replies stay in conversation; requested files use create-only
  `write_artefact` inside the project folder.
- Flush pending input before decisions; a failed save stops saving and warns.
  History is grouped from a lossless revision log; new records use zlib BLOBs,
  legacy JSON stays readable.
- Keep secrets out of tracked files; `local/` and `test-results/` are ignored.

## Verification

**20 December 2026.** `npm test` passed the TypeScript build, 97 Python tests and
both Playwright walkthroughs on Linux with Node 24 and Python 3.14. Tests use
temporary projects and simulated replies; screenshots go to ignored
`test-results/`.

- Python: store/edits/tools/context/project/library and DeepSeek harness tests
  (mocked HTTP, streaming tool calls, Search/Fetch clipping, schema retry).
- Browser: projects, sources/annotations/pictures, queue/tasks, locks/conflicts,
  countdown removal, compact resolved commands, `@note`, pending notice,
  formatting, delayed acceptance, disjoint reviews, scope races, code spans,
  per-target navigation, shared anchors, private reasons and partial undo.

Earlier live checks used disposable data with Codex CLI 0.177.3 and the writer
also exercised the DeepSeek backend live with their own key. Automated suite
never calls external models.

## Remaining work

Arbitrary span edits, manual panel resizing, reader preview, named checkpoints,
history management and remote page capture remain deferred. No automated
learning or telemetry is implemented.

# Folio development handoff · 20 December 2026

Run `npm ci` on a fresh checkout. For real use see [README.md](README.md)
(`npm start` for Codex, `npm start -- --backend deepseek` for DeepSeek). For local
UI work without a model, `npm run demo` starts the bilingual ferry sample with
the delayed test adapter; `npm start -- --test-delay 3` uses other documents with
the same adapter. Product intent is in [BUILD.md](BUILD.md), the shared contract
in [DOCUMENT_OPERATIONS.md](DOCUMENT_OPERATIONS.md), and architecture/records in
[ARCHITECTURE_REVIEW.md](ARCHITECTURE_REVIEW.md).

## Where to start

| Concern | Implementation |
| --- | --- |
| Editing | [editor.ts](web/editor.ts): flat ProseMirror blocks, stable IDs, h1–h4, inline Markdown marks, shortcuts, outline, undo. Canonical Markdown round-trip in [inline.ts](web/inline.ts). |
| Requests and context | [context.py](folio/context.py) packs public passages, notes, selection and tools; [store.py](folio/store.py) freezes revisions/access and enforces locks; [context.ts](web/context.ts) inspector distinguishes supplied context from later reads. |
| Codex | [agent.py](folio/agent.py) opens an ephemeral App Server thread per turn via [rpc.py](folio/rpc.py): scoped tools, read-only sandbox, disabled shell, proxied approvals, inline image tool results. |
| DeepSeek | [deepseek.py](folio/deepseek.py): in-process streaming Chat Completions tool loop, same tools/validation, `submit_result`, optional Search/Fetch web tools, image content parts. |
| Decisions and history | [edits.py](folio/edits.py) resolves numbered targets against the frozen revision, applies per-change/batch decisions, and tracks insertion gaps and sibling replacements; [store.py](folio/store.py) records decisions, reasons, verified undo/redo provenance and timeline grouping. |
| Projects, files, exports | [projects.py](folio/projects.py) isolates SQLite/files under `Folio Projects/`; [tools.py](folio/tools.py) and [project.py](folio/project.py) guard project reads, SVG and image access and create-only `write_artefact`; [projects.ts](web/projects.ts) exports public Markdown/HTML. |
| Artefacts | [workspace.ts](web/workspace.ts) renders sanitized Markdown; [library.py](folio/library.py) checks selections and freezes cited versions; [annotations.py](folio/annotations.py) keeps portable file annotations excluded from model input. |

## Invariants

- One agent turn at a time; queued `@now` work and disjoint pending reviews can
  coexist. Ready proposals lock their targets read-only; each change releases its
  lock on accept/reject. Conflicted changes are isolated. Earlier unsaved typing
  wins over a newly arriving lock.
- `@now`/`@note` are inline commands; Assistant is a single prompt/send. Review
  cards live in the manuscript; Assistant shows counts and batch actions. Every
  change requires manual acceptance.
- Conversations stay in UI; only explicit `write_artefact` creates files. Project
  reads cover text, SVG plots and raster images; image bytes go inline to the
  backend while run history keeps metadata only.
- Flush pending input before decisions; abort further saves on failure. New
  revisions/runs use zlib BLOBs; legacy JSON stays readable; history stays a
  lossless log.
- Keep secrets out of tracked files. `local/`, `dist/` and `test-results/` are
  ignored.

## Verification

**20 December 2026.** `npm test` passes the TypeScript build, 101 Python tests and
both Playwright walkthroughs on Linux with Node 24 and Python 3.14. Tests use
temporary projects and simulated replies; screenshots go to ignored
`test-results/`.

- Python: store/edits/tools/projects/library/media/context and DeepSeek harness
  tests (mocked HTTP, streaming tool calls, Search/Fetch clipping, schema retry,
  image metadata and tool messages).
- Browser: projects, sources/annotations/pictures, queues/tasks, locks/conflicts,
  compact commands, `@note`, formatting/headings, per-item review navigation,
  shared anchors, private reasons, partial undo/redo, command whitespace handling
  and exports.

Live checks historically used disposable data with Codex CLI 0.177.3, and the
writer has exercised the DeepSeek backend with their own key. Automated tests
never call external models.

## Remaining work

Arbitrary text-span edits, manual panel resizing, reader preview, named
checkpoints, history management controls and remote page capture remain deferred.
No automated learning or telemetry is implemented.

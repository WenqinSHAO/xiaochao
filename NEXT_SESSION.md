# Folio handoff · 19 December 2026

Run `npm ci` on a fresh checkout, then `npm run demo` for the delayed test adapter, `npm start` for live Codex or `npm start -- --backend deepseek` for the thin DeepSeek harness. See the [usage guide](README.md) for a walkthrough and the [build brief](BUILD.md) for product goals.

## Where to start

| Concern | Implementation and decisions |
| --- | --- |
| Editing | [Editor](web/editor.ts) owns flat ProseMirror blocks, stable IDs, keyboard input, outline controls and session undo. [Main UI](web/main.ts) adds the task queue, highlights and review widgets. Typing remains possible during a request. |
| Requests | [Context](folio/context.py) assembles public passages around a command. [Store](folio/store.py) freezes the revision, source excerpts and requested access. [Inspector](web/context.ts) distinguishes supplied input from later reads. See [context rules](CONTEXT_REVIEW.md). |
| Codex | [Adapter](folio/agent.py) starts an ephemeral App Server thread per turn through the [Pickles-derived transport](folio/rpc.py). Folio runs independently. Scoped [tools](folio/tools.py) allow navigation and advisory target signals. Native search follows Codex configuration. The turn limits are five minutes idle and 30 minutes total. |
| DeepSeek | [Thin harness](folio/deepseek.py) runs streaming Chat Completions tool calls in-process with the same scoped tools, `submit_result` validation and optional Search/Fetch web tools (`DEEPSEEK_WEB_TOOLS=0` disables web). Select with `--backend deepseek`. |
| Decisions | [Edit validation](folio/edits.py) resolves numbered blocks against the saved revision. The server checks current anchors again at acceptance. A Document selection is one transaction and one undo step. The original request, discussion, proposal, adjustment or selection, reason and reversals remain distinguishable. |
| Projects | [Project switching](folio/projects.py) checks project identity and holds a document lock. Each folder owns its SQLite file and supporting files. [Exports](web/projects.ts) include only public manuscript blocks. [Pictures](folio/media.py) stay on disk. HTML embeds them and Markdown retains relative paths. |
| Artefacts | [Reader](web/workspace.ts) uses Marked and DOMPurify for Markdown. [Library](folio/library.py) checks selection offsets and freezes cited versions. [Annotations](folio/annotations.py) persist in text files or table companions. Keep that metadata out of model input and source digests. |

## Invariants for the next change

- Use one browser tab. Run one agent turn at a time; pending proposals can coexist when their marked/proposed blocks are disjoint and are released on accept/reject/cancel/fail. New requests overlapping a locked block are rejected; document-wide requests require no locks. Locked blocks are read-only in the editor and server saves touching them are rejected. The browser schedules batches and waiting `@now` requests. SQLite preserves queued snapshots across restarts. Stop or failure leaves unstarted work queued. Proposal follow-ups have separate cancellation tokens.
- Inline `@now` and single-send Assistant can propose coordinated multi-block changes for selectable manual acceptance; `@note` stores editorial notes that Assistant sees later; legacy queued tasks remain under To-dos. Assistant shows a notice and runs answer-only while proposals are pending. Selection context does not restrict tool navigation. Highlights grant no edit authority. All proposals require manual acceptance. Source-linked suggestions always need review. The operation contract is in [document operations](DOCUMENT_OPERATIONS.md).
- Keep ordinary RPC replies in the conversation. Requested output files use create-only `write_artefact` inside the project folder. Agent approval requests pause the turn and proxy to the writer; the built-in Codex shell tool is disabled, and the DeepSeek harness exposes no shell tool. The active project defaults to ignored `local/`. New projects live under `Folio Projects/`. Pins and comments can change files on disk, so use disposable folders for tests.
- Flush pending input before decisions. The browser sends the pre-acceptance snapshot and decision together, then queues subsequent typing. A failed save stops further saves and warns the writer.
- The History panel fetches grouped changes from `/timeline` when opened. Authenticated `/history` returns the full revision log. New SQLite revisions and requests use zlib-compressed BLOBs. Legacy JSON remains readable. Older builds expect JSON, so keep a pre-upgrade backup if rollback matters. Compression leaves existing records in place and full snapshots still accumulate.

See the [architecture review](ARCHITECTURE_REVIEW.md) for the navigation experiments and [reuse review](REUSE_REVIEW.md) for dependency decisions.

## Verification

**19 December 2026.** `npm test` passed the TypeScript build, 77 Python tests and both Playwright walkthroughs on Linux with Node 24 and Python 3.14. The tests use temporary projects and simulated replies. Screenshots are under ignored `test-results/`.

- [Decision tests](tests/test_edits.py) cover checked targets, scope reporting, partial selection, cancellation, legacy snapshots, compression and image boundaries.
- [DeepSeek tests](tests/test_deepseek.py) cover the thin harness tool loop, streaming tool-call parsing, Search/Fetch request shapes and clipping, `submit_result` validation/retry and web-tool disabling with mocked HTTP responses.
- [Workspace checks](tests/workspace.mjs) cover projects, linked sources, discussion, consecutive to-dos, partial outline approval, undo and redo, picture preview and both exports.
- [Editor checks](tests/browser.mjs) cover concurrent typing, queue order, batches, conflicts, interruption, manual-only review, retries and reopening. The browser checks include narrow layouts and simulated Chinese composition. Physical IME, touch, Safari and Firefox remain unverified.

**Earlier live checks.** These used disposable data and were separate from the 19 December test run. The DeepSeek backend was also exercised live by the writer with their own API key; the automated suite uses mocked HTTP responses.

- Codex marked two paragraphs and returned coordinated changes. In a separate inline request it marked one paragraph and revised the proposed wording after a follow-up.
- `python3 -m folio.smoke --output` created and reopened `notes/Times.csv` in a temporary project. Live Codex proposed a ferry departure sentence and deferred a comparison against a future timetable on disposable data. The deferred live test passed on retry after an interrupted turn.
- Live checks passed with codex-cli 0.177.3 on disposable fixture data. `python3 -m folio.smoke` accepted an unmodified structured suggestion and reopened it. `FOLIO_LIVE=1 node tests/browser.mjs` edited another paragraph and inserted a heading during drafting, adjusted the real proposal, accepted, undid and reopened. Live cancellation and account failure were not exercised. Subsequent minor changes to error handling, formatting and save ordering were covered by the local suite.
- Live sample checks with `python3 -m folio.smoke --examples` returned a Chinese insertion based on the nearest preceding English paragraph and eight alternative titles. The live `--navigate` test found the earliest mention of a violinist in a 240-paragraph fixture by searching, reading block 40 and returning a manual proposal there.
- The live command check (`python3 -m folio.smoke --command`) selected the earlier bakery paragraph from a command at the end of the fixture. Acceptance and reopening preserved the other blocks. Browser command tests used simulated replies.

## Remaining work

Try the writing loop on a real draft before expanding it. The deferred scope includes remote page capture, library management, arbitrary span edits, panel resizing, reader preview and history management controls. No automated learning or external telemetry has been added.

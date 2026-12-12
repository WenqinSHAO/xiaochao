# Folio handoff · 2026-12-12

The agreed prototype covers the writing and paragraph review loop in BUILD.md. Run `npm run demo` to try it. The original brief has a larger set of acceptance criteria.

## Decisions

- A ProseMirror document has one level of text blocks with stable IDs. Headings, plain paragraphs, list items and standalone private notes are block kinds. Lists are flat. Paste imports plain text. Enter at the start of a paragraph preserves the original paragraph ID on the text below.
- Inline commands specify timing. Responses, follow-ups, to-dos and review controls live in document decorations. The To-dos drawer runs tasks in order and waits on proposals. Removing a queued note dismisses its task. Undo restores the note without triggering work. History keeps the request.
- Document commands select context independently of Discuss. The model sees the command marker in document order, section path and public block count. Short manuscripts fit in one request. Longer drafts allow up to two searches, outline pages or passage reads on the same saved revision. Inspect the snapshot and raw requests under View context. Resolve numbered targets against the original stable ID map. A reply includes up to three prior exchanges on the same note.
- The server validates the chosen ID against the original snapshot. Only an unchanged insertion at an immediate `@now` command can use the visible countdown. Other edits require manual approval. Propose edit on an editorial note explicitly shares that note.
- The Revise composer targets one complete manuscript block, including an explicit draft action on an empty one. The browser uses decorations to display proposals outside the editable content. The local acceptance transaction updates the editor immediately. An ordered queue sends the pre-click snapshot and decision together, then sends later typing. SQLite checks the head version, target, original content and open request under a write lock. An unconfirmed write stops the queue with a visible warning.
- The database stores full snapshots with parent IDs and a separate request log with status transitions. A submitted instruction, original proposal and accepted wording remain distinguishable. Use the authenticated `/history` endpoint for the full local JSON. Snapshots and the history panel will need size management for long manuscripts.
- The transport in `folio/rpc.py` was adapted from Pickles. Folio runs independently. The CLI's generated schema was inspected for structured outputs, sandbox policy and interruption. The current adapter uses one ephemeral thread per model call, avoiding implicit carryover of previously shared passages. The transcript persists locally. There is no tool approval UI, streaming prose or automatic retry.
- The first version uses a single editor tab and one pending operation. Undo is session-local. A full history view survives restarts. A newly opened History panel fetches a snapshot. Reopen the panel to see subsequent actions.

## Verification

- `npm test` passed the TypeScript build, 32 Python tests and the delayed-adapter Chrome walkthrough. Checks included duplicate text, invalid operations, repeated acceptance, pending edits at acceptance, late replies, interruption, missing CLI, and save recovery.
- Browser checks included 1366×900 and 390×780 layouts, Chinese composition simulated through Chrome DevTools, mixed text, paste, lists, note persistence, discussion, target conflicts on both sides of reply arrival, cursor retention in a different block, review edits, undo and restart. A physical IME, touch interaction, Safari and Firefox remain unverified.
- Live checks passed with codex-cli 0.177.3 on disposable fixture data. `python3 -m folio.smoke` accepted an unmodified structured suggestion and reopened it. `FOLIO_LIVE=1 node tests/browser.mjs` edited another paragraph and inserted a heading during drafting, adjusted the real proposal, accepted, undid and reopened. Live cancellation and account failure were not exercised. Subsequent minor changes to error handling, formatting and save ordering were covered by the local suite.
- Live sample checks with `python3 -m folio.smoke --examples` returned a Chinese insertion based on the nearest preceding English paragraph and eight alternative titles. The live `--navigate` test found the earliest mention of a violinist in a 240-paragraph fixture by searching, reading block 40 and returning a manual proposal there.
- The live command check (`python3 -m folio.smoke --command`) selected the earlier bakery paragraph from a command at the end of the fixture. Acceptance and reopening preserved the other blocks. Browser command tests used simulated replies.
- Tested on Linux with Node 24 and Python 3.14. The tests use temporary directories. Browser screenshots are under ignored `test-results/`.

## Remaining work

Try the writing loop on a real draft before expanding it. The deferred scope includes source artefacts, excerpt pins, attached instructions, arbitrary span edits, three-panel layout, reader preview, HTML and Markdown exports, and history management controls. No automated learning or external telemetry has been added.

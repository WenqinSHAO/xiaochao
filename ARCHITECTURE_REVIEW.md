# Folio feature and architecture review

## Current design · 19 December 2026

The writer delegates in the manuscript, plans in Assistant and points to evidence in Artefacts. Folio captures a revision and a request. The agent can inspect more material within the granted scope and return proposals. Folio validates the proposal and applies the writer’s decision. See the [usage guide](README.md) for the controls.

### Requests and authority

| Entry point | Starting information | Permitted manuscript result |
| --- | --- | --- |
| Inline `@now` | Instruction, position, numbered draft passages, editorial notes and any linked excerpts | Answer or one or more inserts, replacements or deletions for manual selection. |
| Inline `@note` | Line text | Editorial note stored in the manuscript; no agent call. Later Assistant requests include it as context. |
| Assistant | Question or instruction, selected passage/paragraph as highlighted context, numbered draft, editorial notes, project-file tools and recent exchanges | Answer or coordinated changes for manual selection. When a proposal is already pending, the request is answer-only with a visible notice. |
| Discuss on a pending single-block suggestion | Original instruction, base, current proposal, attached excerpts and recent follow-ups | Explanation or new wording for the same operation and target. |

Legacy `@todo` notes and queued tasks remain readable by the server and appear under To-dos; the command menu now offers `@now` and `@note`.

One agent turn runs at a time, but proposals awaiting review do not occupy the turn. Pending requests may coexist when their marked or proposed blocks do not overlap. [The store](folio/store.py) derives a lock set for each active request from its `mark_edit_scope` focus, fixed revise target, command anchor and proposed change targets. New requests that overlap a lock are rejected; a document-wide request requires no active locks. Accepting, rejecting, cancelling or failing a request releases its lock. Locked blocks are read-only: the editor refuses document transactions that change them, and server saves touching them are rejected. [The browser](web/main.ts) schedules queued work and pauses at each proposal. The store preserves each task’s original revision and records the revision at launch. A batch selection is local to the tab. Later tasks never silently move to a newer manuscript snapshot. A follow-up on a pending edit uses its own cancellation token. Stopping or interrupting that follow-up preserves the proposal.

### Navigation and evidence

[Request assembly](folio/context.py) and [the store](folio/store.py) supply the initial context. [The Codex adapter](folio/agent.py) opens an ephemeral App Server thread for each turn. [The DeepSeek thin harness](folio/deepseek.py) runs the same turn contract in-process over DeepSeek Chat Completions streaming tool calls, uses the same scoped tools and final validation, and adds optional `web_search`/`web_fetch` tools over DeepSeek’s Search and Fetch APIs with a `submit_result` tool for the structured proposal. The model can make multiple [tool calls](folio/tools.py) in that turn. Each read is paged. Turn duration and inactivity limits apply. See [context selection](CONTEXT_REVIEW.md) for the exact rules.

- `manuscript_outline`, `search_manuscript` and `read_passage` operate on a frozen revision. Only complete blocks from the input or passage reads qualify as numbered edit targets.
- `mark_edit_scope` reports intended targets for inline or Assistant edit work. It updates highlights without changing text or authorizing edits. A nearby command marker is provisional; fixed targets are known immediately.
- `read_source` uses cited versions. `read_artefact` and `search_artefact` read permitted current project files. Project search adds `list_project` and `search_project`. File digests help flag changes between reads. With Codex, native web search depends on the local Codex configuration; the DeepSeek thin harness exposes `web_search` and `web_fetch` over the DeepSeek Search/Fetch tool APIs, recorded in **View context** and clipped before model input.
- `write_artefact` creates a fresh project file for requested supporting material. Ordinary RPC replies stay in the conversation. The prompt governs when to create a file. The server enforces path, file type and run restrictions. Single-block revision requests and proposal follow-ups have no file creation tool.
- The Codex thread disables its built-in shell tool, runs read-only and keeps `write_artefact` inside the project folder. Server-initiated approval requests for commands, file changes or extra permissions pause the turn and are proxied to the writer for an explicit Approve or Deny decision before the adapter returns the protocol response to Codex.

### Review, persistence and export

[Inline command and Assistant proposals](folio/edits.py) use numbered targets on the base revision; the full operation contract is in [document operations](DOCUMENT_OPERATIONS.md). Insertions follow the original block, with zero meaning the start in Assistant proposals and `here` the command anchor inline. Several inserts at one anchor retain proposal order. A block can be replaced or deleted once. Folio checks all proposed anchors again before applying the selected subset, so one stale target blocks the set. [The editor](web/editor.ts) groups the accepted subset in one undo step. Every accepted edit requires an explicit writer action; automatic acceptance is disabled.

SQLite stores revisions and request records. The History panel combines grouped typing changes with the same decisions shown inline. Undo and redo can reverse an acceptance while leaving the task resolved. New records use compression. The [handoff](NEXT_SESSION.md) covers storage compatibility and testing.

[Projects](folio/projects.py) isolate the active database and local files. The menu creates and resumes work under `Folio Projects/`. [Public exports](web/projects.ts) omit editorial blocks. Markdown keeps project-relative picture links. HTML embeds [validated images](folio/media.py). [Portable annotations](folio/annotations.py) travel with references and remain separate from publication content.

## Earlier navigation experiments

The following measurements compare the original build at `cff0113` with the introduction of same-turn tools. They predate coordinated Document review.

I compared the old loop with the new tools on disposable drafts using Codex CLI 0.177.3. The first comparison held the initial context constant. The last column also removes the long-draft filler and sampled positions while retaining local text, the opening, term matches and outline. Figures are elapsed seconds and serialized user-input characters. They exclude tool results, schemas and instructions. One successful sample per cell cannot establish average latency or token cost.

| Task | Baseline | Same-turn tools | Smaller starting context |
| --- | --- | --- | --- |
| Local translation, no lookup | 6.8 s · 381 | 6.5 s · 381 | Same short-draft input |
| Find and revise the earliest matching paragraph | 20.9 s · 17,869 | 12.8 s · 5,503 | 11.8 s · 731 |
| Compare colors on days 40 and 152 | 20.2 s · 17,518 | 10.3 s · 5,472 | 10.6 s · 433 |
| Edit the target during retrieval | 19.7 s · 17,869 | 13.4 s · 5,503 | Not repeated |

The distant edit targeted block 40. The comparison returned amber and green. Concurrent edits produced a conflict. An initial run exposed a validator mismatch with the new evidence array. Folio now records evidence separately before validating the normalized edit. A separate live run found a departure time by listing and searching project files and reading the draft. A command naming just the CSV used the file reader and proposed the correct time.

A subsequent live check used a misspelled filename and a disposable long document. Codex searched the suggested file, read the matching range and used native web search in the same turn. Folio retains the configured [Codex web search mode](https://developers.openai.com/codex/config-basic/) and records reported search activity. A read-only local shell policy alone does not establish whether native search is available.

### Findings at the original baseline

At `cff0113`, Discuss received at most one paragraph. An outline request in the [ferry fixture](fixtures/ferry.json) therefore had less context in Assistant than at an inline command. An inline lookup ended the turn and restarted the process with a larger input. Two lookups exhausted the allowance. The project offered file creation alone. Codex could neither navigate a named file nor retrieve the text surrounding a cited excerpt.

- **Navigation.** In 240 synthetic paragraphs, a scripted search for “violinist” found omitted block 40. A read made it eligible for revision. The three serialized user inputs measured 12,165, 12,469 and 14,083 characters. These figures measure payload size alone. In a separate 30,000-character paragraph, reading the opening displaced the ending from the next input. That lookup code retained one excerpt per block number.
- **Evidence.** A synthetic source excerpt passed through the request builder as title, text and note. A value like `06:00` carried no row, column, source handle or version to retrieve more. Folio already retained the selected range and source identity locally.
- **Stale insertion.** In a disposable store I requested a translation, changed “six” to “seven” above the command and submitted a simulated translation of “six” at `here`. Automatic acceptance succeeded in that build. Folio now disables automatic acceptance entirely and flags changed supporting text for manual review. The command anchor was unchanged. This tested the server without a browser timer.
- **Live feasibility.** Using Codex CLI 0.177.3, a disposable directory and synthetic text, I registered a read-only `read_passage` stub. In one App Server turn Codex called it once for block 42 and returned a schema-valid replacement using the reference available only in the tool result. It changed just “blue” to “gold”. This established transport feasibility before the comparisons above.

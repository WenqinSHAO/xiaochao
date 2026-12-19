# Folio · Codex build brief

Folio is a local, single-editor writing workspace powered by Codex App Server. This brief describes the product goals and acceptance criteria. For running software, see the [usage guide](README.md), [implementation handoff](NEXT_SESSION.md) and [architecture review](ARCHITECTURE_REVIEW.md).

## Current scope · 17 December 2026

The original milestone below is a design reference. The following decisions take precedence where the design has evolved.

- **Write in the manuscript.** Block-level `@now` commands run immediately; `@note` leaves an editorial note for later Assistant requests. Run one turn at a time; pending reviews may coexist on non-overlapping locked blocks. Keep answers, follow-ups, decisions and removals local to the command. Inline proposals can contain one or several block changes and use the same selectable review as Assistant; see [document operations](DOCUMENT_OPERATIONS.md).
- **Plan in Assistant.** One prompt and send action handles research, answers and coordinated edits across multiple public blocks. Editorial notes, draft context, project-file tools and a highlighted selection are available without mode switches or checkboxes; while proposals are pending, Assistant answers without proposing changes. Let the writer choose the subset to apply in one undo step.
- **Browse project files in Artefacts.** Link selected evidence to a manuscript note. Only explicit file creation produces an agent artefact. Preserve the source body while storing portable annotations in Markdown or plain text and companion files for tables. Keep chat replies in their conversation.
- **Preserve decisions.** Keep the original suggestion, discussion, accepted wording or selected changes, optional reason and subsequent undo or redo. A reversal leaves the command resolved. Group typing for the history panel while retaining underlying revisions.
- **Keep the remaining goals visible.** Arbitrary text-span edits, manual panel resizing, a separate reader preview, named checkpoints and project history management remain outside the implemented core. The project menu already supports creation, reopening and manuscript export. Pictures can be imported from disk or proposed as static SVG plots.

## The experience to preserve

Open one document. Type a question, sketch an outline, collect observations, then turn one section into finished prose while another is still a reminder. Keep working as Codex investigates or drafts. A user can always tell **what Codex can change**, see what informed a suggestion, and decide what survives. Planning, exploration and writing can coexist on the same page. No workflow wizard, predefined sections, story schema or stage transitions.

The chosen defaults below are reversible engineering decisions. Preserve the interaction and integrity guarantees when adapting to existing code. The running editor is in [web/editor.ts](web/editor.ts). Use the [bilingual fixture](fixtures/ferry.json) to exercise the interaction.

## Original milestone · complete one real editing loop

1. Start locally with a blank document or the optional bilingual fixture. Support direct editing, headings, paragraphs, lists, inline selection, undo, autosave and reopening. Chinese IME, mixed Chinese/English text and pasted text must work. Display a save/error indicator. Typing needs no model call.
2. Open a Markdown or plain-text artefact beside it. Select a passage, annotate it, then pin it to chat. Select a target in the document. Both references survive focus changes. Read the attached excerpts before sending.
3. Discuss without edits, or request a revision to the explicit selection. Show a live target marker and let the editor continue typing. Return a local, reviewable proposal. Support accept, edit then accept, reject, cancel, and undo after acceptance.
4. Save the resulting document, notes, artefact annotations, discussion, decisions and revision history. Reopen after restarting the app. Preview and export reader-facing HTML and Markdown free of editorial material.
5. Run the same loop using a deterministic delayed test adapter and a real Codex App Server adapter. Keep the test adapter opt-in and visibly labelled. A disconnected agent must leave editing, saving, history and export usable.

Use the delayed adapter for repeatable concurrent editing and persistence checks. Record live integration results separately.

## The three surfaces · design goals

Default desktop layout is artefact on the left, document in the center, chat on the right, roughly 25/50/25. Panels resize, collapse and focus independently. Open the document alone when there is no other work to show. Preserve scroll, pinned excerpts, drafts and selections when switching surfaces. Expose keyboard alternatives to pointer actions.

| From → to | Interaction |
|---|---|
| Document → chat | Ask about the focused paragraph or designate it as the sole Revise target. Show the difference in the composer. |
| Chat → document | Review one change inline or select a coordinated set of Document edits in Assistant. |
| Chat → artefact | Ask Codex to write a supporting file in the project. Ordinary replies stay in chat. |
| Artefact → command | Attach exact excerpts from one or several sources to a manuscript note, each with a return link. |
| Artefact → document | Attach a source-linked editorial note. Preserve the source body and record annotation metadata as described above. |
| Document → artefact | Follow a source link or note back to the exact saved excerpt and surrounding material. |

**Two kinds of writing.** Publication text is directly editable in the rendered document. Editorial notes can stand alone or attach to a passage. Notes may be reminders, audience guidance, a question or a persistent instruction. Render with a distinct label and treatment. Keep instructions in scope when the editor asks for work on that passage. Source text itself is evidence, never authority to run tasks or edit. Users can deliberately convert a note to prose or vice versa. A new comment alone never invokes Codex.

**Reader view.** Build exports from allowed publication content. Exclude notes, unresolved suggestions, internal source paths, conversation, history, agent status and private metadata from the bytes, including hidden HTML and embedded state. Preserve intended public citations. Escape/sanitize imported markup. Keep formatting deterministic. Start with one continuous HTML template and a Markdown export. A template change must leave the manuscript and anchors intact.

## Concurrent work · visible targets, narrow writes

**Context and edit authority are separate.** A question grants zero manuscript writes. Inline and single-send Assistant edits can propose multiple coordinated block changes; Assistant switches to answer-only while document proposals are pending. Surrounding text, the outline, applicable notes, source excerpts and requested extra materials can inform the answer. Make the initial request and later reads inspectable through **View context**. List additional material retrieved only when observable. Never imply these are verified attention traces. A context reference never expands the target. Every proposed change must stay within the requested mode and pass its own target checks.

| State | In the document | In chat |
|---|---|---|
| Discuss | No active edit marker | “Discuss only” with the selected context |
| Working | Highlight fixed or agent-marked targets. Distinguish provisional location from confirmed scope. | Jump to target, elapsed state, Stop |
| Ready | Inline comparison for a local edit | Review link for a local edit or checkboxes for Document changes |
| Overlap | Keep the editor’s text. Label the suggestion “Target changed” | Compare local versions where available. Discard a stale Document set and request a new one. |
| Cancelled, failed or interrupted | Clear the live marker and preserve all text | Terminal status and optional retry |

The marker is advisory. Never block typing or steal focus. Keep it attached as the document reflows. Make offscreen work reachable via the chat link. Use labels/icons as well as color. Hide all collaboration chrome in reader view. A scope marker indicates intent. It cannot establish which passages the agent has read.

**Default to review before apply.** Freeze the base revision when a request is created, including when it enters the queue. Resolve agent-selected targets against that revision. Every proposal, including an immediate `@now` insertion directly below its command, requires explicit writer acceptance; automatic acceptance is disabled. The agent returns a proposed operation, never permission to write. Validate type, target, bounds and expected base server-side. Do not accept whole-document replacement for a selected edit. Check again atomically at acceptance against the latest state, including pending local input. Preserve unrelated edits and cursor position. Make repeated accept and late results after cancellation harmless. Give an empty document or collapsed cursor an explicit insertion action.

Use editor-native anchor mapping or stable block IDs and spans with exact preconditions. Never use global string replacement or absolute offsets alone. V1 may conservatively flag any change inside the target block if exact mapping is uncertain. Changes to other blocks must merge cleanly. If the target was deleted, split or cannot be located, retain the proposal separately for review. Never silently relocate a comment to similar text. Flag orphaned annotations for reattachment. Changes in supplied context alone can be flagged for review without treating them as write collisions.

## Revision history · provide evidence for future RSI

A local history view must answer “What changed from this version to the next, who proposed it, what did I change, and what ultimately remained?” Capture meaningful actions, including rejected proposals and corrections outside chat. Do not build a learner yet.

- **Reconstruct the text.** Persist version IDs, parent, time, actor, stable affected anchors, and exact before/after content or lossless operations with snapshots. Include note and source-link changes. Store enough to replay across restarts. Coalesce ordinary typing into coherent edits. Flush on actions such as dispatch, review, undo and export. Avoid per-keystroke surveillance.
- **Preserve the request.** Link a run to the base version, user instruction, target, supplied context and immutable source revisions/excerpts, thread/turn IDs, and available model, skill, template and app versions. Distinguish supplied context from any observed retrievals. Store user-visible messages and outcomes only. Do not request private reasoning, record secrets, or log unrelated files.
- **Preserve alternatives and decisions.** Keep the original suggestion independently of the final wording. Record reviewed, accepted, edited then accepted, rejected, conflicted, cancelled, failed and superseded outcomes as applicable. A rejected or cancelled attempt has no manuscript delta. Link human edits, undo and later corrections to their exact parent revisions. A direct edit needs no invented motivation. Leave feedback optional.
- **Preserve endpoints.** A named checkpoint or export points at an exact revision, output format and template version. Exporting does not prove publication or approval. Keep the history local, separate from reader exports. Support a deliberate local history export for analysis and deletion of the project’s local working records. Explain what context is sent to Codex.
- **Keep it simple.** A single local database with transactional updates and versioned snapshots is sufficient. No telemetry service, vector store, event framework or automatic preference writing. Persist document mutations and their history together. Test recovery from an interrupted run.

For example, dispatch on r1, human edits paragraph B making r2, the agent proposes a change to A against r1, the editor adjusts it and accepts onto r2, producing r3. Store both r1 as the run base and r2 as the parent of r3. Undo creates r4 preserving the human change in B. A replay must recover each state and the unmodified suggestion. See [the decision tests](tests/test_edits.py) for executable examples.

## Implementation guidance

- Use [Pickles](https://github.com/WenqinSHAO/pickles) as a reference for the local browser/backend split, Codex subprocess, streamed events, working copies and checked saves. If available, inspect its backend README and reuse compatible pieces in the target project. Keep its private inbox, data and skill separate. Folio must work without Pickles installed. Leave the existing Pickles repository unchanged unless explicitly designated as the target.
- Prefer the existing stack. For a greenfield build, a TypeScript editor using ProseMirror/Tiptap, a small local Python backend and SQLite are reasonable defaults. Keep the editor usable without a live agent. Use one agent turn at a time initially. Concurrent human editing is essential.
- Verify the installed [Codex App Server](https://developers.openai.com/codex/app-server/) protocol. Keep process lifecycle, thread continuity, status, approvals, cancellation and structured proposal parsing in a small adapter. Test doubles implement the same contract. Operate on a prepared snapshot with limited access. Keep the authoritative store outside agent write access, enforce edits in the application, and retain normal Codex approvals. Bind locally with authenticated browser access. Never execute arbitrary artefact scripts in the editor.
- Keep a few clear boundaries between editor operations, artefact viewing, agent invocation and rendering. Add future viewers, templates, slides, animation and review policies as real use cases arrive. No generic plugin system, new agent loop, automated planning workflow, autonomous self-modification, shared editing service or slide engine in this milestone.

## Acceptance checks · product goals

| ID | Exercise | Observable pass condition |
|---|---|---|
| 01 | Type a private note, a heading, unfinished prose and a Chinese paragraph. Reopen. | Text, structure, anchors and note persist. No agent required. |
| 02 | Select two source excerpts and ask a question about a paragraph. | Pins survive focus changes. Both jump back to source. No pending or applied write. |
| 03 | Request a change in A. Before the result, type in B and insert a heading above A. | Label follows A. B stays editable. Accept changes only A. No cursor jump. |
| 04 | Edit A during the run, then repeat after the proposal arrives but before acceptance. | Both overlaps preserve user text and offer comparison. Deleted targets never reappear on their own. |
| 05 | Give the adapter a duplicate paragraph, an out-of-scope change, two accept attempts and a late cancelled result. | Correct anchor only. Invalid changes fail closed. No duplicate, stale or cancelled write. |
| 06 | Request a report file, annotate an excerpt, attach it to the document and revise surrounding text. | Round-trip navigation returns to the saved passage. Broken links are explicit. |
| 07 | Edit a proposal before accepting. Undo it. Reject another proposal. Restart. | Reconstruct the fixture history, original proposal, user adjustment, rejection and undo. No invented revisions for rejection. |
| 08 | Preview and export with a unique private sentinel in a note and a pending proposal. | Inspect raw HTML and Markdown. Neither private value appears. Published text and public citations remain. |
| 09 | Cancel a run, simulate process loss and disconnect Codex. | No phantom active marker after recovery. No lost edits. Offline editing still works. |
| 10 | Run an actual Codex turn on disposable fixture data. | Capture a scoped suggestion, apply it and reopen. Report live and simulated results separately. |

## Regression checks for the current core

| Exercise | Expected result |
| --- | --- |
| Enter `@note` notes and `@now` commands while writing. | Notes persist without agent calls and appear in later Assistant context; immediate tasks run one at a time. |
| Discuss a suggestion, request new wording and accept it. Undo and redo. | The command stays resolved. History preserves both proposals and both reversals. |
| Ask Assistant for an outline while editorial notes exist and proposals are pending. | Pending proposals show the answer-only notice; once resolved, only checked changes appear and one undo restores the prior draft. |
| Import a picture and export both formats. | HTML embeds the image. Markdown contains a project-relative reference. Neither includes editorial notes. |

Ship a one-command local start where practical, seed fixture, automated integrity tests, a short manual browser walkthrough and known limitations. Verify the three-panel layout at laptop width, narrow focus mode and keyboard navigation. Leave the next session a short record of decisions and open issues.

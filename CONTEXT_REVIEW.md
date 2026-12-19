# How Folio assembles context

## Current behavior · 17 December 2026

An inline command expresses timing and intent. Its position helps resolve phrases such as “above” and “here”. A queued task keeps the revision captured when written. [The context builder](folio/context.py) and [request assembly](folio/store.py) keep block IDs local for numbered requests and resolve references against the saved revision.

### Inline commands and Assistant

1. **Number the public manuscript.** Count nonempty publication blocks, including headings and list items, starting at one. Preserve order and kind. A paragraph looks like `{"n":2,"kind":"p","text":"At six…"}`. Place a distinct `here` marker at the command. Include the number of preceding blocks, total count, heading path and first H1 number when present.
2. **Fit the draft.** Send all public blocks when their serialized array fits 12,000 characters. For a longer draft, include a sampled outline of up to 16 headings, passages on either side, the heading path, title, nearby blocks, up to three wording matches and the opening as space permits. Mark clipped blocks with their offset and full length. The budget covers manuscript selection. Instructions, exchanges, notes and linked excerpts add to the total.
3. **Let Codex look further.** On partial drafts the agent can page through headings, search literal text and read passages from the original revision. Search and outline return up to 20 previews per page. A passage read can include neighbors and a continuation offset. Only complete supplied blocks or complete passage reads qualify as numbered targets. The former two-lookup limit is gone. Folio bounds individual responses and stops turns after 30 minutes or five minutes of inactivity.
4. **Keep the review scope explicit.** An inline request can answer, defer a task or propose one or more changes, including a whole-section rewrite. Assistant Document uses the same packing logic starting at the end of the draft, without a command marker. It always has manuscript navigation and can propose several changes, including inserts at target zero for an empty document. See [document operations](DOCUMENT_OPERATIONS.md). A `mark_edit_scope` call can highlight intended targets before drafting. It grants no additional access.

### Other context choices

- **Assistant** receives the numbered draft, editorial notes (including `@note`) with position, status and deferred task text, up to three recent eligible answered discussions (instruction limited to 1,000 characters and answer to 3,000), project-file navigation tools and an optional highlighted selection/current paragraph. The selection is context, not an edit target or a restriction on tool exploration.
- Assistant requests normally propose coordinated changes. When pending proposals already lock the document, the client sends an answer-only request and shows a notice that Assistant cannot propose document changes until pending proposals are resolved.
- **Reply** on an inline answer uses a fresh snapshot and up to three earlier exchanges on that command. **Discuss** on a pending edit uses [a focused follow-up](folio/edits.py) with the original request, operation, base text, current suggestion, any attached excerpts and up to four previous follow-ups. That turn has no Folio navigation or file tools.
- **Source references** include the selected passages and table headers where available. Codex can inspect their saved surroundings. Named paths, a single close filename suggestion and files created during the turn permit scoped project reads. Wider listing and search require **Project files**. See [the tool definitions](folio/tools.py) and [access controls](README.md#choosing-context).

### Inspecting the result

[The inspector](web/context.ts) shows supplied inline passages, the command position, gaps, clipped text and later reads. Expand the raw request to see Folio’s instructions, input and schema. Proposal follow-ups have separate context links. These records show what Folio supplied and what tools returned. They cannot establish what the model attended to.

## Earlier live check

In a 240-paragraph test the initial excerpts omitted the earliest of four matching passages. Codex searched for “violinist”, requested block 40 and returned a manual revision of that block. The test verified that the draft remained unchanged. Literal search can still miss indirect references. The [architecture review](ARCHITECTURE_REVIEW.md) records comparative measurements.

## Baseline at 63cfa74

The original picker sent up to eight complete blocks within 12,000 characters, plus up to 40 previews of 80 characters. Heading previews came first. Codex could request one indexed block and its neighbors. Folio retrieved these from the original revision and recorded both requests.

I tested the picker locally with “propose some alternative titles”. The samples used 36-character IDs. The compact alternative used JSON with the instruction, command position and numbered blocks containing kind and text. Counts are input characters, excluding developer instructions and response schema. These measure packing overhead. Token cost and response quality need separate tests.

| Draft | Baseline input | Compact whole draft | Observation |
| --- | ---: | ---: | --- |
| Bilingual ferry fixture, 6 public blocks | 1,116 | 671 | Both contain the entire public text. |
| 24 short blocks, 1,232 characters of prose and headings | 2,690 | 2,025 | All 19 previews already contained the complete text. Only five blocks were eligible for edits. |

Two other probes exposed limits that shortening IDs alone cannot fix.

- In a 240-block sample with a heading every five blocks and the command at the end, headings occupied all 40 previews. “Who witnessed the incident?” could never reach block 40, “The only witness was a violinist.” Even counting every possible lookup and its neighbors, only 126 blocks were reachable. “Find the violinist” surfaced it immediately through exact word matching.
- A single 12,001-character paragraph disappeared from both the supplied blocks and the index. A writer asking about the line immediately above could unknowingly get an answer about a different passage.

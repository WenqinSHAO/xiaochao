# Document operations and agent boundaries

This document defines what the agent may observe, propose and change in the
manuscript environment. It is the reference for request assembly, response
schemas, validation, review UI and locks.

## Principles

1. **Only public manuscript blocks are editable.** Public blocks are nonempty
   blocks of kind `p`, `h1`, `h2`, `h3`, `h4`, `bullet` or `number`. Notes, empty
   paragraphs, source files, annotations and SQLite state are not edit targets.
2. **The agent proposes; the writer decides.** Every document change waits for
   manual acceptance. There is no automatic insertion or acceptance.
3. **Targets are resolved against a frozen snapshot.** Numbered targets refer
   to the run's base revision, not the current editor order. Block IDs bind a
   proposal to the exact original block.
4. **Operations are explicit and bounded.** There is no whole-document or
   string-replacement operation. Every change names a block operation, a target
   block, a resulting kind and one line of text.
5. **Locks prevent concurrent overlap.** Reading is unrestricted by locks.
   Early claims reserve intended targets. Ready proposals reserve their actual
   editing targets and command anchors.

## Canonical change operation

Every document mutation is a `Change` object:

```json
{
  "operation": "insert | replace | delete",
  "target": "<block reference>",
  "kind": "p | h1 | h2 | h3 | h4 | bullet | number",
  "text": "<one line; nonempty except delete>"
}
```

| Operation | Meaning | Target | Kind | Text |
| --- | --- | --- | --- | --- |
| `insert` | Add a new block after the target anchor. | Anchor block, `"here"` (command anchor), or `0` for start of document in Assistant proposals. | Kind of new block. | Nonempty single line. |
| `replace` | Replace an existing block in place, preserving its ID. | One complete public block. | Kind of resulting block (usually unchanged). | Nonempty single line. |
| `delete` | Remove an existing public block. | One complete public block. | Block kind. | Empty string. |

Rules:

- Targets must be complete blocks from the supplied input or from a complete
  `read_passage` result. Clipped excerpts, search previews and outline entries
  are read-only.
- A block may be replaced or deleted at most once in one proposal. Several
  `insert` operations may share one anchor; they apply in proposal order.
- A replace whose resulting kind and text equal the original is dropped as a
  no-op. A proposal with no effective changes is invalid.
- Text is a single line: `\r`, `\n` and NUL are rejected. Block kinds come from
  the flat manuscript schema (`p`, `h1`–`h4`, `bullet`, `number`). Text may
  use inline Markdown: bold (`**`), italic (`*`), bold italic (`***`),
  strikethrough (`~~`), inline code (backticks) and safe links
  (`[label](http(s)://…)`); there is no arbitrary HTML.
- Changes are validated against the run snapshot. At acceptance, every
  proposed target is checked again against current state; any stale target
  rejects the set. The writer chooses a nonempty subset to apply atomically in
  one revision and one undo step.

## Result forms by surface

### Inline commands, editorial notes and command follow-ups

An inline `@now`, source comment, `Propose edit` or command Reply follow-up returns:
(Legacy queued `@todo` tasks remain readable and appear under To-dos.)

```json
{
  "operation": "answer | changes | todo",
  "text": "<answer, brief note, or deferred task>",
  "changes": [
    {
      "operation": "insert | replace | delete",
      "target": "here | <block number as string>",
      "kind": "p | h1 | h2 | h3 | h4 | bullet | number",
      "text": "<one line>"
    }
  ],
  "evidence": [1, 2]
}
```

- `answer`: `text` is the reply; `changes` is empty. No document change.
- `changes`: one or more `Change` objects against the command snapshot.
  `target` for `insert` is `"here"` (directly after the command note) or a block
  number string (insert after that block). `replace` and `delete` use a block
  number string and never `"here"`. `text` may hold a brief note or be empty.
  A section rewrite, outline or coordinated edit is returned as multiple
  entries in `changes`.
- `todo`: only for plain source-linked comments. `text` is a concise task,
  `changes` is empty; the task is queued with its frozen snapshot and can be
  launched later.
- `evidence` lists manuscript block numbers used as sources. It is advisory and
  must refer to supplied blocks, outline/search results or read passages.

Review presentation:

- A proposal containing exactly one paragraph insertion (`kind: "p"`) or a
  single same-kind replacement is presented in place at its block with
  **Accept**, **Edit**, **Discuss** and **Reject**, with the original wording,
  current wording and suggestion.
- Multi-block proposals, single deletions and kind changes use change cards in
  the manuscript. Each pending card offers **Discuss**, **Accept** and **Reject**.
  Accept applies that change as its own revision and undo step; Reject records
  it without a revision; both release that change's lock. Batch **Apply all
  remaining** applies all pending changes in one revision and undo step and fails
  if any pending target conflicts; **Reject all remaining** rejects pending
  changes. Assistant shows proposal counts in its panel; inline commands expose
  batch actions beside the cards.
- Legacy single-operation results (`operation: insert|replace`, `target`,
  `text`) remain readable by the server for stored runs and compatibility, but
  the model contract uses `answer | changes | todo`.

### Assistant

One prompt and one send action; there are no user-facing mode buttons or
context checkboxes.

```json
{
  "answer": "<brief answer or research response>",
  "changes": [Change with integer target]
}
```

- `target` is an integer: `0` inserts at the start; `1..N` inserts after block N
  or replaces/deletes block N.
- Zero or more changes may be proposed; the writer decides each pending change
  individually or batches the remaining pending changes. Empty changes is an
  answer-only result.
- Assistant requests include the numbered draft, editorial notes (including
  `@note`), recent eligible answers and tools for manuscript/project navigation.
  A selected passage or current paragraph is supplied as highlighted context;
  it is not the only context and does not restrict tool exploration.
- Assistant can inspect pending proposals and propose edits to disjoint
  targets. The response schema remains the same throughout. Assistant cards
  group by target in manuscript order. Previous and Next skip decided cards.
  Inline reviews stay at their command.
- Each card keeps its original index across partial decisions. The agent
  and user see one-based numbers. The local API and stored decision records
  use zero-based indices. Each decision records its revision, time and indices.
  Batch decisions preserve separate notes for each card. Reasons stay local.
- A legacy single-block revision request remains available to the server API
  and inline single-block proposals: fixed target, one replacement, no file
  tools. It is not a separate visible Assistant mode.

### Discuss on a pending suggestion

Single-text suggestions use this response shape.

```json
{ "answer": "<explanation>", "proposal": "<replacement paragraph or empty>" }
```

- `proposal` empty keeps the current wording; nonempty replaces the suggestion
  for the same target and operation. No new targets, deletes or extra changes.
- Card-based proposals use one-based change indices. The following reply
  changes only the second card. A card discussion may focus on one pending
  change; only its wording may be revised and other changes stay unchanged.

```json
{ "answer": "Shortened the second paragraph.", "revisions": [{"index": 2, "text": "Dawn broke."}] }
```

- An empty revisions array keeps the current proposal. Each index can appear
  once. A deletion has no editable wording. The agent cannot retarget, change
  kinds, add operations or write files in a proposal follow-up.
- Follow-up turns have no Folio navigation or file tools.

## Scope signals, locks and concurrency

- `mark_edit_scope(blocks)` replaces the current claim with complete supplied
  block numbers. An empty array releases it. Invalid or overlapping claims
  leave the previous claim intact. Reading or selecting a block takes no lock.
- A ready result replaces the early claim with its actual edit targets.
  Inline command anchors remain protected. A legacy fixed revision locks
  its explicit target immediately.
- The editor refuses changes to locked content, marks and identity. If the
  writer typed before observing a new claim, their save takes precedence
  and a stale proposal becomes a conflict.
- Accepting or rejecting one change releases that change's lock immediately;
  remaining pending changes stay locked. When no pending changes remain, the
  request closes as `accepted` (all accepted), `rejected` (none accepted) or
  `adjusted` (mixed). Stopping, failing or interrupting releases all locks.
  Stopping discussion leaves the original proposal available for review.
- One agent turn runs at a time. Independent pending reviews can coexist.
  The agent can read all locked passages and propose disjoint edits.
- Locks cover exact marked/proposed blocks. A heading lock does not implicitly
  lock its section body.

## Tools and non-document operations

| Capability | May change manuscript? | May change project files? | Notes |
| --- | --- | --- | --- |
| `manuscript_outline`, `search_manuscript`, `read_passage` | No | No | Read frozen revision, paged/bounded. Complete read blocks become eligible targets. |
| `read_editorial`, `read_decisions` | No | No | Page larger editorial collections or inspect past choices. Decision reasons remain local. |
| `mark_edit_scope`, `list_project`, `search_project`, `read_artefact`, `search_artefact`, `read_source` | No | No | Scoped reads; Assistant and inline commands have project navigation tools by default, covering visible project text formats and static SVG plots. `search_project` searches text and SVG content only. |
| `read_image` | No | No | View a project PNG, JPEG, GIF or WebP image; same path permissions; up to 5 MB and four images per turn. The validated image is sent inline to the configured model; the run record and context inspector keep only path, format, size and digest. Use `read_artefact` for SVG plots as XML. |
| `write_artefact` | No | Create only | Relative path inside project folder; `.md`, `.txt`, `.csv`, `.tsv`, static `.svg`; collision creates numbered copy; at most 20 files per turn; not available in single-block revision requests or proposal follow-ups. |
| `write_artefact` with `.svg` | No | New validated static image | SVG validation rejects scripts, DTD, external references, animation, images and event attributes. |
| Codex built-in shell tool | Disabled | Disabled | Read-only sandbox, minimal environment, project directory as cwd. |
| DeepSeek backend | Disabled | Disabled | Thin Chat Completions tool loop; no shell tool, only scoped Folio tools, optional Search/Fetch web tools and `submit_result`. |
| Native web search | No | No | Follows local Codex configuration; status reports reported activity; private draft text excluded from queries by instruction. |
| Approval requests | Escalation only | Escalation only | Commands, file changes and extra permissions pause the turn and are proxied to the writer for explicit Approve/Deny. |
| `web_search`, `web_fetch` (DeepSeek thin harness) | No | No | Optional read-only external calls to DeepSeek Search/Fetch tool APIs; results clipped and recorded in View context; disable with `DEEPSEEK_WEB_TOOLS=0`. |
| `submit_result` (DeepSeek thin harness) | Proposal only | No | Final structured result tool; arguments are validated against the same mode schema before normal store acceptance/validation. |
| Provider/model replies | No direct write | No direct write | Only validated proposals and explicit create-only artefact calls affect local state. |

Only Folio writes manuscript revisions to SQLite, and only after acceptance.
Agent-created files always stay under the active project root. Agent replies,
code blocks and conversation text never create files or manuscript changes.

## Same-turn reads, evidence and limits

- A turn may make multiple tool calls. Reads target the run's frozen snapshot;
  each call has its own page bound. No cumulative local read count or character
  cap applies, but turn time (30 minutes) and inactivity (5 minutes) limits do.
- `evidence` records block numbers the model cites. It is not verified
  attention. Tools record actual arguments/results separately in **View
  context**.
- A changed project-file digest on a later read is flagged; annotations are
  stripped from source text before model input.

## Failure and conflict rules

- Unknown targets, partial targets, invalid kinds, newlines, duplicate
  replace/delete targets, empty proposals and locked overlaps fail closed.
- A replacement accepted from the same proposal becomes the expected anchor
  for a pending insertion. A deletion records the preceding block or start
  of the draft. Adjacent deletions can share a gap. Original block order,
  then proposal order, determines placement. The server returns the exact
  committed operations to the editor without changing the frozen proposal.
- An independent change to a target or loss of the saved gap produces
  **Target changed** for that change. Other pending cards remain usable.
- Rejection produces no manuscript revision and keeps the proposal record in
  history so the agent's rejected suggestions remain visible.
- Undo and redo leave decided cards closed. The editor supplies the request ID
  and acceptance revision. The server verifies the entire change or batch
  before recording a reversal and allowing it through a sibling lock.
  Other requests keep their locks. An undone change is excluded from the
  applied count in History, the Assistant summary and agent context.

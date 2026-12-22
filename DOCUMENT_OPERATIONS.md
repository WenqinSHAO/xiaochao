# Document operations and tool contract

This is the shared contract for what an agent may observe, propose and change in
Folio. Both the Codex and DeepSeek adapters use the same manuscript rules, tools,
validation and review state.

## Principles

1. **Only public blocks are editable.** Public blocks are nonempty `p`, `h1`–`h4`,
   `bullet` or `number` blocks. Notes, empty paragraphs, source files,
   annotations and SQLite state are not edit targets.
2. **The agent proposes; the writer decides.** Every manuscript change waits for
   manual acceptance. Automatic acceptance is disabled.
3. **Targets resolve against a frozen snapshot.** Numbered targets refer to the
   run's base revision; block IDs bind proposals to exact original blocks.
4. **Operations are explicit and bounded.** There is no whole-document or
   string-replacement operation. Each change names an operation, block, kind and
   one line of text.
5. **Locks prevent overlapping intent.** Reading is unrestricted. Early scope
   claims, command anchors and proposed targets reserve exact blocks read-only
   until resolved.

## Change operation

```json
{
  "operation": "insert | replace | delete",
  "target": "<block reference>",
  "kind": "p | h1 | h2 | h3 | h4 | bullet | number",
  "text": "<one line; nonempty except delete>"
}
```

- `insert` adds a block after its anchor (a complete block, `"here"` for the
  inline command anchor, or `0` for the start of an Assistant proposal).
- `replace` changes an existing block in place, preserving its ID; `delete`
  removes it with empty text.
- Targets must be complete blocks from supplied input or complete `read_passage`
  results. Clipped excerpts, search previews and outline entries are read-only.
- A block may be replaced or deleted once per proposal. Several inserts may share
  an anchor; they keep proposal order, including when accepted out of order.
- Replacements with no effective change are dropped; a proposal with no changes is
  invalid. Text forbids newlines/NUL and may use inline Markdown (`**bold**`,
  `*italic*`, `~~strike~~`, backtick code, safe links); no raw HTML.
- At acceptance, targets are rechecked against current state. A conflict affects
  only that change; independent changes remain usable.

## Result forms

### Inline command results

An `@now`, source comment, `Propose edit` or command Reply returns:

```json
{
  "operation": "answer | changes | todo",
  "text": "<answer, note or deferred task>",
  "changes": [
    {
      "operation": "insert | replace | delete",
      "target": "here | <block number>",
      "kind": "p | h1 | h2 | h3 | h4 | bullet | number",
      "text": "<one line>"
    }
  ],
  "evidence": [1, 2]
}
```

- `answer`: reply only; no changes.
- `changes`: one or more changes against the command snapshot. Insert targets are
  `"here"` or a block number; replace/delete use block numbers. A section rewrite,
  outline or coordinated edit is returned as multiple entries.
- `todo`: only for source-linked comments; queues a task with its frozen snapshot.
  Legacy `@todo` tasks remain readable under To-dos.
- `evidence` is an advisory list of block numbers the model cites.

### Assistant results

```json
{ "answer": "<answer or research response>",
  "changes": [Change with integer target] }
```

`target` is an integer: `0` inserts at the start; `1..N` inserts after or
replaces/deletes block N. An empty `changes` array is an answer-only result.
Pending changes on one target stay one-based in the UI/model view and zero-based
in the local API and stored decision records.

### Discussion results

A single-block suggestion follows `{ "answer": "...", "proposal": "..." }`;
empty `proposal` keeps current wording. Card proposals return
`{ "answer": "...", "revisions": [{"index": 1, "text": "..."}] }` using one-based
change indices. A discussion may focus on one pending change; only pending wording
may change, never target, kind or operation. Deletions cannot have wording
revised. Discussion turns have no Folio navigation or file tools.

### Review and decisions

- A single paragraph insertion or same-kind replacement appears in place with
  **Accept**, **Edit**, **Discuss**, **Reject**.
- Multi-block proposals, deletions and kind changes use review cards in the
  manuscript. Each pending card has **Discuss**, **Accept**, **Reject**. Accept
  applies that change as its own revision and undo step; Reject records it with no
  revision; either releases that change's lock.
- Batch **Apply all remaining** applies pending changes in one revision and undo
  step (failing if any pending target conflicts); **Reject all remaining** rejects
  pending changes. Assistant shows counts and batch actions in its panel; inline
  reviews keep controls at the command.
- A request closes as `accepted` (all accepted), `rejected` (none accepted) or
  `adjusted` (mixed). Reasoning notes are stored per card or batch; decision
  reasons stay local.
- Legacy single-operation results remain readable for stored runs and API
  compatibility.

## Scope signals, locks and concurrency

- `mark_edit_scope(blocks)` replaces a turn's claimed targets with complete
  supplied block numbers; `[]` releases them. Invalid/overlapping claims leave the
  previous claim intact. Reading or selecting takes no lock.
- Ready proposals lock their actual targets and inline command anchors. Each
  change owns its lock; resolving one releases only that change. One turn runs at
  a time, but pending reviews do not occupy the turn, and disjoint proposals can
  coexist. A document-wide Assistant request can proceed only on unlocked targets.
- Locks cover exact blocks: a heading lock does not lock its section body.
- The editor and server reject edits to locked blocks. Typing started before a
  lock arrived may be saved; the stale change becomes a conflict.

## Shared tools

| Tool(s) | Effect | Boundaries |
| --- | --- | --- |
| `manuscript_outline`, `search_manuscript`, `read_passage` | Read frozen manuscript | Bounded/paged; complete read blocks become edit targets. |
| `read_editorial`, `read_decisions` | Read larger editorial collections or past decision summaries | Reasons remain local; conflicts/reversals distinguished. |
| `mark_edit_scope` | Set/replace editing locks | Advisory scope; grants no edit rights. |
| `list_project`, `search_project` | List visible files of every format and search available text | Requires project access. Search skips binary ranges. |
| `read_artefact`, `search_artefact` | Read any permitted file and search text including SVG, PDF and Office extracts | Project access or named, suggested or newly created path. Text pages hold up to 4,000 characters. Binary and over-8-MB files return up to 3,000 bytes encoded as base64 with byte offsets. Digests flag changes. Folio annotations are excluded. |
| `read_source` | Read around a linked excerpt | Uses its saved version. |
| `open_external`, `show_folder` | Open a file or locate it on the desktop | Browser actions only. The server checks the current project and file version. Executables and launchers can only be located. |
| `read_image` | View project PNG/JPEG/GIF/WebP | Same path permissions; ≤5 MB, ≤4 per turn; sends validated image inline to the model; history stores metadata only. SVG plots are read as XML via `read_artefact`. |
| `write_artefact` | Create a project file | Create-only inside the project root; `.md`, `.txt`, `.csv`, `.tsv`, static `.svg`; numbered copy on collision; ≤20 files/turn; unavailable to single-block revisions/follow-ups. |
| DeepSeek `web_search`, `web_fetch` | Read external web/search results | DeepSeek Search/Fetch APIs; clipped and recorded in View context; disable with `DEEPSEEK_WEB_TOOLS=0`. |
| DeepSeek `submit_result` | Submit final structured result | Validated against the same mode schema before normal store validation. |
| Codex native web search | Read external web results | Follows local Codex configuration; reported activity recorded. |
| Codex shell / commands | Disabled by default | Built-in shell disabled, read-only sandbox; approval requests pause the turn and proxy to the writer. |
| Provider/model replies | No direct write | Only validated proposals and explicit create-only `write_artefact` calls change local state. |

Only Folio writes manuscript revisions, and only after review. Agent-created files
stay under the active project root.

## Reads, evidence, failures and reversals

- A turn may make multiple bounded tool calls on the frozen revision; no
  cumulative local read count applies, but 5-minute inactivity and 30-minute turn
  limits do. `evidence` cites blocks; it is not verified attention. Actual tool
  arguments/results appear in **View context**.
- Invalid targets, kinds, newlines, duplicate replace/delete targets, empty
  proposals and locked overlaps fail closed.
- Pending inserts follow an applied sibling replacement or recorded deletion gap;
  original block order then proposal order determines placement. The server
  returns exact committed operations for editor replay without changing the
  frozen proposal.
- Rejection creates no revision and keeps the suggestion visible in history.
- Undo/redo affect document text only. They carry request ID and acceptance
  revision; the server verifies the exact change or whole batch before recording
  a reversal or allowing it through a sibling lock. Decided cards stay closed.
  Other requests keep their locks. Undone changes are excluded from applied counts
  in History, Assistant context and summaries.

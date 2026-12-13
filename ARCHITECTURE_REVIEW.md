# Folio feature and architecture review

Baseline `cff0113` · The findings below describe the pre-implementation build.

## Implementation and checks

Folio now exposes manuscript and project readers within one App Server turn, keeps the initial input distinct from subsequent evidence and validates the final structured proposal against the revision. Assistant includes optional draft and chat context. The project menu creates and resumes work and downloads the public manuscript as Markdown or HTML. See [the usage guide](README.md) for scope and limits.

I compared the old loop with the new tools on disposable drafts using Codex CLI 0.177.3. The first comparison held the initial context constant. The last column also removes the long-draft filler and sampled positions while retaining local text, the opening, term matches and outline. Figures are elapsed seconds and serialized user-input characters. They exclude tool results, schemas and instructions. One successful sample per cell cannot establish average latency or token cost.

| Task | Baseline | Same-turn tools | Smaller starting context |
| --- | --- | --- | --- |
| Local translation, no lookup | 6.8 s · 381 | 6.5 s · 381 | Same short-draft input |
| Find and revise the earliest matching paragraph | 20.9 s · 17,869 | 12.8 s · 5,503 | 11.8 s · 731 |
| Compare colors on days 40 and 152 | 20.2 s · 17,518 | 10.3 s · 5,472 | 10.6 s · 433 |
| Edit the target during retrieval | 19.7 s · 17,869 | 13.4 s · 5,503 | Not repeated |

The distant edit targeted block 40. The comparison returned amber and green. Concurrent edits produced a conflict. An initial run exposed a validator mismatch with the new evidence array. Folio now records evidence separately before validating the normalized edit. A separate live run found a departure time by listing and searching project files and reading the draft. A command naming just the CSV used the file reader and proposed the correct time.

A subsequent live check used a misspelled filename and a disposable long document. Codex searched the suggested file, read the matching range and used native web search in the same turn. Folio retains the configured [Codex web search mode](https://developers.openai.com/codex/config-basic/) and records reported search activity. A read-only local shell policy alone does not establish whether native search is available.

## Original review

**Keep writing in the manuscript. Give Codex a small starting context and the ability to look further within a visible scope. Let Folio own every manuscript change.** The most useful next experiment is to move manuscript navigation into a single Codex App Server turn. The current editor, project files, SQLite history and review UI can stay.

## What the writer can do today

| Writing task | What works | Where the interaction breaks |
| --- | --- | --- |
| Delegate without leaving the paragraph | `@now`, `@todo`, notes, replies and review live beside the writing. The writer can keep typing. The agent chooses whether to answer, insert or revise. | A pending review occupies the single active slot. Another `@now` can become a queued task. A queued task sees the draft from when it was written, even if launched much later. |
| Plan the piece and revisit editorial decisions | Assistant supports questions, one-block revision and a visible history. | Discuss receives zero or one block. It cannot consult the outline or earlier chat turns. “Use the second option” has no reliable referent. Inline Reply already carries up to three exchanges. |
| Bring supporting evidence into the draft | Artefacts browses real files. A selection or several pins can inform a linked manuscript note. Requested files appear in the tree. Ordinary replies stay in their conversation. | The writer has to locate the evidence. Codex cannot follow a filename, read around a quotation or reopen a file it made. A selected table value can lose its column heading. |

Keep the surfaces distinct. The manuscript is for delegation in place. Assistant is for reasoning across the piece and continuing a discussion. Artefacts is for finding, reading and pointing to evidence. All three can use the same request and proposal machinery. A suggested skeleton can stay in conversation while the writer considers it. Applying a multi-heading skeleton would require a separate structural review design.

See [composer and inline actions](web/main.ts#L328), [request assembly](folio/store.py#L63) and [source snapshots](folio/library.py#L80).

## What the harness actually sees

**Manuscript.** [The context builder](folio/context.py#L62) supplies numbered public blocks, heading kinds, a section path and a `here` marker. Short drafts travel whole within a 12,000-character serialized block budget. Longer drafts mix nearby text, sampled headings, lexical matches and representative positions. Private notes stay out unless submitted as instructions.

For partial drafts, Codex can return `outline`, `search` or `read` as its **final answer** twice. [The adapter](folio/agent.py#L151) starts a fresh process, thread and turn after each lookup. [The store](folio/store.py#L320) reconstructs the input from the original revision. This preserves the snapshot, but Folio is orchestrating discovery itself. One search and one read exhaust the budget. The agent cannot then follow a second lead.

**Project.** [The adapter](folio/agent.py#L63) sets the project as the working directory, disables the shell environment and offers only `write_artefact` for Discuss and commands. Revise has no file tool. The create-only tool checks paths and preserves existing files. The instruction to create files only on request is enforced by prompting. The server checks the run and file constraints, without independently establishing the writer's intent. There is no Folio tool for project reads or web research.

Simply enabling shell access here would expose manuscript databases, history and private annotations alongside ordinary files. Even read-only access to raw Markdown would bypass Folio's separation of text from embedded comments.

## Checks against this build

- **Planning.** “Propose a new outline for this piece” in Discuss with the opening paragraph attached sent that paragraph and its ID. At the end of the [ferry fixture](fixtures/ferry.json), the same inline request sent all six public blocks, the title and section position. The global planning surface had less context than the inline one.
- **Navigation.** In 240 synthetic paragraphs, a scripted search for “violinist” found omitted block 40. A read made it eligible for revision. The three serialized user inputs measured 12,165, 12,469 and 14,083 characters. These are payload sizes, not token or latency measurements. In a separate 30,000-character paragraph, reading the opening displaced the ending from the next input. [The lookup code](folio/context.py#L126) retains one excerpt per block number.
- **Evidence.** A synthetic source excerpt passed through the request builder as title, text and note. A value like `06:00` carried no row, column, source handle or version to retrieve more. Folio already retains the selected range and source identity locally.
- **Stale insertion.** In a disposable store I requested a translation, changed “six” to “seven” above the command and submitted a simulated translation of “six” at `here`. [Automatic acceptance](folio/store.py#L283) succeeded. The command anchor was unchanged. This tested the server, without running a browser countdown.
- **Live feasibility.** Using Codex CLI 0.177.3, a disposable directory and synthetic text, I registered a read-only `read_passage` stub. In one App Server turn Codex called it once for block 42 and returned a schema-valid replacement using the reference available only in the tool result. It changed just “blue” to “gold”. This verifies the transport. It leaves autonomous discovery, reliability and cost to be evaluated.

## Proposed boundary

1. **Folio supplies the starting point.** Send the instruction, location, title, section, nearby blocks and explicitly attached evidence. Keep whole short drafts where helpful. For planning, start with the outline and recent relevant exchanges. Show document access in Assistant and preserve a genuinely detached question. An explicit Revise target stays fixed even if more text becomes readable. Avoid adding special rules for individual writing tasks.
2. **Codex chooses what to inspect.** Expose read-only manuscript tools for outline, literal search and passage reads through the existing dynamic tool channel. Reuse [navigation](folio/context.py#L106) against the run's frozen revision. Return typed block references, kinds, coverage and continuation positions. Keep earlier ranges available. Bound total text, calls and time. Show initial material and subsequent reads separately in [View context](web/context.ts#L225).
3. **Project reads follow the same principle.** Start with linked sources and explicitly referenced relative paths. For “look through my research”, allow scoped listing and search across the visible project. Reuse [project scanning and reading](folio/project.py#L46), filter companion files and embedded annotations, and include table headers with relevant rows. Preserve cited snapshots. Record the version and actual excerpt of each new read, and flag changes on reread. File content is evidence. Only writer instructions can authorize a task. Treat internet research as a separate access decision.
4. **Codex returns one proposal.** Keep structured final results for answers, replacements, insertions and eligible deferrals. A result such as `{"operation":"replace","target":"42","text":"…"}` is sufficient. Folio resolves the reference against complete blocks actually supplied in this run, including tool reads. Search previews grant no edit rights. A static list of targets fixed at turn start would exclude newly read blocks. Validate against the run on the server.
5. **Folio renders and commits.** Preserve the original request type separately from the result. Normalize edits to operation, stable anchor, base revision, before text, proposed text and evidence references. Reuse the [local comparison](web/main.ts#L506) and [transactional acceptance](folio/store.py#L283). The model need not generate diffs, editor positions or database writes. Keep replacement review mandatory. For timed insertions, downgrade to manual review when the immediate source passage or other identified supporting text changed. Typing in the unrelated next paragraph should remain uninterrupted.

## Agreed direction and next experiment

Give Codex the tools to gather relevant context from the manuscript and supporting files. Have it return structured edit proposals that Folio can validate, render and present for review.

**Test manuscript reads first.** Hold initial packing constant and compare the current loop with same-turn tools on a local translation, a distant passage, two separated excerpts and a target edited mid-run. Require correct references, no unnecessary lookup for a simple local task, inspectable reads, cancellation and preserved conflicts. Measure repeated input, elapsed time and task success. A single App Server turn may involve multiple model calls.

If that works, remove the restart loop and overloaded lookup fields, then test a smaller initial context. Give Assistant the same reader for planning and add scoped source reads. Keep one reviewable edit at a time. Defer a general filesystem shell, persistent agent sessions, bulk structural edits and panel redesign until real writing tasks demonstrate the need.

## Separate follow-up · Project management in the web interface

Writers should be able to do all three from within Folio, without restarting the server or changing command-line options.

- Create a new writing project.
- Choose an existing project and resume editing it.
- Export a project to a file.

The writer chose a simple manuscript file. The menu offers both Markdown and HTML. The complete working project remains on disk.

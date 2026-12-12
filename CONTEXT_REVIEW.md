# What an @ command should see

Design recommendation for `63cfa74`. The same rules should apply to `@now` and `@todo`. Timing is the only choice a writer needs to make.

**Send the complete public draft when it fits comfortably. For longer drafts, send a coherent local passage, a document outline and a way to read more.** Preserve document structure in both cases. Keep private notes, unrelated conversations and pending suggestions out. A deliberately submitted note supplies the instruction.

## Baseline at 63cfa74

[Folio’s picker](folio/context.py) sends up to eight complete blocks within 12,000 characters, plus up to 40 previews of 80 characters. Heading previews come first. Codex can request one indexed block and its neighbors. [The store](folio/store.py) retrieves these from the original revision and records both requests. Only complete blocks can become proposal targets.

I tested the picker locally with “propose some alternative titles”. The samples used 36-character IDs. The compact alternative used JSON with the instruction, command position and numbered blocks containing kind and text. Counts are input characters, excluding developer instructions and response schema. These measure packing overhead. Token cost and response quality need separate tests.

| Draft | Current input | Compact whole draft | Observation |
| --- | ---: | ---: | --- |
| Bilingual ferry fixture, 6 public blocks | 1,116 | 671 | Both contain the entire public text. |
| 24 short blocks, 1,232 characters of prose and headings | 2,690 | 2,025 | All 19 previews already contained the complete text. Only five blocks were eligible for edits. |

Two other probes exposed limits that shortening IDs alone cannot fix.

- In a 240-block sample with a heading every five blocks and the command at the end, headings occupied all 40 previews. “Who witnessed the incident?” could never reach block 40, “The only witness was a violinist.” Even counting every possible lookup and its neighbors, only 126 blocks were reachable. “Find the violinist” surfaced it immediately through exact word matching.
- A single 12,001-character paragraph disappeared from both the supplied blocks and the index. A writer asking about the line immediately above could unknowingly get an answer about a different passage.

## Design decisions

1. **Keep the structure lightweight.** Send ordered blocks such as `{"n":2,"kind":"p","text":"At six…"}`, with the command placed after block 3 and a distinct `here` insertion anchor. Keep heading levels, list kinds and paragraph boundaries. Bare prose loses useful distinctions. HTML and editor internals add noise. Treat manuscript text as data. Resolve short references through the immutable revision’s ID map, never through the current position in the editor.
2. **Choose scope by size.** Start by testing the existing 12,000-character allowance against the serialized manuscript portion, including structure. Reserve space separately for the instruction, follow-up, schema and answer. For larger documents, prioritize the title, heading path, contiguous text on both sides and explicit references. Mark gaps and partial blocks. Include an excerpt of an oversized neighbor, labelled read-only. For document-wide questions such as titles, include opening and closing passages and representative sections. Tell the agent when coverage is partial.
3. **Let Codex navigate a long draft.** Extend the existing structured read request with a paged outline, text search across public blocks, and reading a range or section. Keep all reads tied to the same revision. Return numbered excerpts with surrounding headings. Allow a small bounded number of reads so search can lead to reading the passage. Show each lookup, cap returned text and stop on cancellation. Measure extra calls and latency before adding more infrastructure. A search miss is weak evidence for a claim about the whole manuscript.
4. **Separate reading from approval.** Preserve the one-target rule, server-side ID and base checks, manual review of changes to existing text and the existing narrow insertion countdown. Previews and search results can inform an answer. Require the complete original block before offering a replacement.

## What the writer should see

[View context](web/context.ts) should open on a readable snapshot with the title, section headings, the command in place, visible gaps and labels for previews and additional reads. Keep the exact request, instructions and schema expandable. Distinguish what Folio supplied from what the model may have used.

## Implementation check

The new inspector renders the supplied blocks with the command in place and keeps raw requests expandable. On the 240-paragraph live test, the initial excerpts omitted the earliest of four matching passages. Codex searched for “violinist”, requested block 40 and returned a manual revision of that block. The test verified that the document remained unchanged. The two-lookup limit and literal search bound cost and can miss indirect references. The 12,000-character initial block budget is a starting point for use on real drafts.

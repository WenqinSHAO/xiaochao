# How Folio assembles context

## Current behavior · 19 December 2026

[Context assembly](folio/context.py) and [the store](folio/store.py) build the
model input from the saved revision. Block IDs stay local; numbered references
resolve against that revision.

### Inline commands and Assistant

1. **Number the public manuscript.** Count nonempty publication blocks
   (paragraphs, headings h1–h4, list items) from 1. Preserve kind and text; skip
   notes and blank lines. Include the command `here` marker, preceding/total
   counts, section heading path and first H1 when present.
2. **Fit the draft.** Send the full numbered draft when blocks plus JSON fit
   12,000 characters. Otherwise include a sampled outline (up to 16 headings),
   passages on both sides of the command, heading path, title, nearby blocks, up
   to three wording matches and the opening as space allows. Clipped blocks carry
   offset/length and are read-only.
3. **Let the agent look further.** On partial drafts it can page headings,
   search literal text and read passages with continuation offsets. Search and
   outline return up to 20 previews per page. Only complete supplied blocks or
   complete `read_passage` blocks are valid edit targets. Responses are bounded;
   turns stop after 30 minutes or 5 minutes of inactivity.
4. **Keep review scope explicit.** Inline commands can answer or propose one or
   more changes, including a section rewrite. Assistant uses the same packing
   without a command marker and always has manuscript navigation tools.

### Assistant context

- The numbered draft, editorial notes (including `@note`) with positions,
  statuses and deferred task text, and up to three recent eligible answered
  exchanges (instruction capped at 1,000 characters, answer at 3,000).
- Project-file navigation tools and an optional highlighted selection/current
  paragraph. The selection is context, not an edit target and not a restriction
  on tool exploration.
- Normally the request may answer or propose coordinated changes. While
  proposals are pending on the document, it runs answer-only and the composer
  shows a notice that Assistant cannot propose document changes.
- A source reference includes selected text and table headers when available;
  the agent can inspect its saved surroundings with `read_source`.

### Other follow-ups

- **Reply** on an inline answer uses a fresh snapshot and up to three earlier
  exchanges on that command.
- **Discuss** on a pending single-block suggestion uses a focused follow-up
  (original request, operation, base text, current suggestion, linked excerpts
  and up to four previous follow-ups) with no Folio tools.

### Inspecting the result

[The inspector](web/context.ts) shows supplied inline passages, the command
position, gaps, clipped text, highlighted selection, shared notes and later
tool reads. Raw request details include the exact user JSON, instructions and
response schema. Records show what Folio supplied and tools returned; they cannot
prove what the model attended to.

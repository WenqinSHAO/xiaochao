# Context and backend harnesses

## Frozen snapshot and packing

[Context](folio/context.py) and [the store](folio/store.py) build model input from
the saved revision. Block IDs stay local; one-based manuscript numbers resolve
against that revision.

1. **Number public blocks.** Count nonempty paragraphs, headings h1–h4 and list
   items from 1; skip notes and blank lines. Include command position `here`,
   preceding/total counts, section heading path and first H1 where relevant.
2. **Fit the draft.** Inline a numbered draft when blocks plus JSON fit 12,000
   characters. Otherwise include a sampled outline (up to 16 headings), passages
   around the command, heading path, title, nearby blocks, up to three wording
   matches and the opening as space allows. Clipped blocks carry offset/length
   and are read-only.
3. **Let the agent navigate.** On partial drafts it can page headings, search
   literal text and read passages with continuation offsets (up to 20 previews
   per search/outline page). Only complete supplied blocks or complete
   `read_passage` blocks become edit targets.
4. **Assistant context.** The numbered draft, editorial notes (`@note` and legacy
   tasks) with positions/statuses, up to three recent eligible answered exchanges
   (instruction capped at 1,000 characters, answer at 3,000), optional highlighted
   selection/current paragraph, and tools for manuscript and project navigation.
   Selection is context, not a target or a restriction on tool exploration.
   Locked blocks remain readable; the agent sees numbered locks and pending
   proposals and may propose edits to unlocked blocks.
5. **Large collections.** When editorial notes or pending proposals exceed 4,000
   JSON characters, the initial context carries counts and `read_editorial` pages
   the frozen collection. `read_decisions` pages earlier decision summaries,
   distinguishing conflicts, reversals and applied/rejected/undone counts without
   private reasons.
6. **Follow-ups.** Command Reply uses a fresh snapshot and recent exchanges.
   Discuss uses the original request, target/change, current wording, attached
   excerpts and up to four previous follow-ups, with no Folio tools.

## Codex backend

The adapter opens an ephemeral App Server thread per turn with the prepared
developer instructions, user input, output schema and dynamic tools. It uses a
read-only sandbox, disables the built-in shell and proxies approval requests to
the writer. Codex supplies its own runtime context and reports tool reads,
web searches and final structured output. See [agent.py](folio/agent.py).

## DeepSeek thin harness

[deepseek.py](folio/deepseek.py) runs the same turn contract in-process:

- **Prompting**: system instructions (Folio context plus tool-use rules) and the
  user input from `modelContext`; OpenAI-compatible tool schemas are generated
  from the shared readers, `write_artefact`, optional `web_search`/`web_fetch`
  and the final `submit_result` schema.
- **Loop**: streaming `/chat/completions` SSE; accumulate text and streamed tool
  calls; execute scoped tools; append tool results; repeat up to 12 model steps.
  Images from `read_image` become `tool` content parts with a text metadata block
  and an inline `image_url`; other tool results are compact JSON/text. Tool
  failures are recorded and returned as text so the model can recover.
- **Completion**: the turn normally ends through `submit_result`, validated
  against the same output schema as Codex. An invalid submission returns an
  error tool result for the model to retry; a plain-text reply gets one nudge to
  call `submit_result`, then falls back to an answer-only result. Search/Fetch
  results and image metadata are clipped/bounded before entering model context.
- **Limits**: 5 minutes without activity or 30 minutes total interrupts the turn.
  The harness has no shell tool and uses only the shared Folio tools plus the
  optional DeepSeek Search/Fetch APIs. `DEEPSEEK_WEB_TOOLS=0` disables web tools.
- **Recording**: `modelContext` (instructions, input, schema and tools), model
  name, tool reads/failures, web activity and commentary updates are recorded for
  inspection. `submit_result` is validated by the store before any review state
  is created.

## Inspecting context

[The inspector](web/context.ts) shows supplied inline passages, command position,
gaps, clipped text, highlighted selection, shared notes, and later tool reads.
Raw request details show the exact user JSON, developer instructions, response
schema and offered tools. Read entries record what Folio supplied and what tools
returned. For images and binary ranges, the inspector retains metadata and omits the raw payload. These records cannot
prove what the model attended to.

# Folio · intentions and philosophy

Folio is a local, single-editor manuscript workspace with an AI collaborator inside
it. The product is not "chat that writes for you"; it is a writing surface where
an agent can do real work while the writer keeps ownership of every change.

## Why Folio exists

Most AI writing tools separate the draft from the conversation. The agent returns
prose you must copy, reconcile and re-prompt; the manuscript, the conversation and
your last edit drift apart. Folio keeps one source of truth—the manuscript—and
treats agent output as concrete proposals attached to it.

## Principles

1. **Own your writing.** The writer holds final authority. The agent proposes;
   the writer decides. Every manuscript change waits for manual acceptance, and
   automatic insertion or acceptance does not exist.
2. **Review in place.** Proposals refer to complete manuscript blocks at a frozen
   revision. Review cards sit on or near their targets with the before/after
   wording, so judgment happens in context instead of in a chat panel.
3. **Small, explicit operations.** There is no whole-document rewrite or
   string-replacement shortcut. Changes are insert, replace or delete of one
   block, with a known kind and one line of text.
4. **Fine-grained control.** A multi-block proposal is a set of individually
   addressable changes. Each change can be discussed, accepted or rejected on its
   own, or the remaining changes can be applied or rejected as a batch. Each
   decision is its own revision and undo step; a batch is one revision and one
   undo step.
5. **Locks protect intent, not the whole draft.** Proposed blocks are read-only
   until their changes are resolved. Unrelated writing and disjoint proposals
   remain possible. A conflict affects only the change whose target changed.
6. **Context is not permission.** Selected text, editorial notes and a numbered
   draft help the agent understand the task, but the agent navigates with scoped
   tools. Reading or selecting never grants edit rights; the server validates
   every target and operation.
7. **Conversation stays conversation.** Answers stay in chat; inline replies stay
   with their command. Files are created only when explicitly requested, inside
   the project folder, and never overwrite existing files.
8. **Local-first and portable.** The editor works offline. Revisions, decisions,
   context records and project files live locally in SQLite and ordinary files.
   Exports contain only public manuscript text and pictures.

## Surfaces

- **Manuscript**: paragraphs, headings 1–4, lists, inline Markdown formatting,
  pictures, undo/redo and history.
- **Inline commands**: `@now` delegates immediate work at a command position;
  `@note` leaves an editorial note for later Assistant context. Legacy `@todo`
  tasks remain readable under To-dos.
- **Assistant**: one prompt, one send action. It researches, answers, discusses
  pending work and proposes coordinated changes across the draft. Pending cards
  appear in the manuscript; the Assistant panel shows counts and batch actions.
- **Artefacts** lists project files of any format with folder and default-app
  actions. Text references support assigned excerpts and portable annotations.
  Pictures can appear in the manuscript.
- **Projects and history**: a searchable library of isolated projects, pinned
  and archived shelves, Markdown/HTML export, grouped typing history, decision
  notes and verified undo/redo provenance.

On wide screens the manuscript stays centred between two margins. Outline and
Artefacts share the left. Ordinary notes use the right until the writer opens
Assistant or History. These notes remain editable manuscript blocks, with the
same IDs, undo history and context rules in either position. Focus clears the
margins. Narrow screens use one panel at a time.

## Deliberately out of scope

No automated learning, telemetry or background model calls. Arbitrary text-span
edits, manual panel resizing, a separate reader preview, named checkpoints,
history-cleaning controls and remote page capture remain deferred.

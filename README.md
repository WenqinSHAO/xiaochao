# Folio

> **Write with an AI collaborator that works alongside you and changes nothing in your manuscript without your approval.**

A local, single-editor writing workspace. Delegate a paragraph while you keep writing, ask for a coordinated revision in Assistant, or bring in evidence from project files.

| What you want to do | Where to start |
| --- | --- |
| Ask a question or request edits as you type | [Inline commands](#ask-while-writing) |
| Plan an outline, apply several changes or discuss a suggestion | [Reviewing edits](#reviewing-edits) |
| Read supporting material or insert a plot | [Artefacts and pictures](#navigate-and-work-with-sources) |
| Check which text the agent received | [Context inspector](#inspect-the-context) |
| Create, reopen or export a manuscript | [Projects and export](#projects-and-export) |

## Start

Use Linux or macOS with Python 3.10+, Node 22+ and npm. The Python server uses the standard library. From a fresh checkout, install the locked dependencies with `npm ci`. Then pick a start command.

| Command | Document | Assistant |
| --- | --- | --- |
| `npm run demo` | Bilingual ferry sample | Labelled test adapter with a five-second delay |
| `npm start` | Initially blank | Live Codex on demand |
| `npm start -- --demo` | Bilingual ferry sample | Live Codex on demand |
| `npm start -- --backend deepseek` | Initially blank | Thin DeepSeek harness on demand |
| `npm start -- --demo --backend deepseek` | Bilingual ferry sample | Thin DeepSeek harness on demand |
| `npm start -- --test-delay 3` | Initially blank | Test adapter with a three-second delay |

Open the single-use login URL in the terminal within ten minutes. Use one browser tab. Stop with Ctrl+C and restart for a fresh link. The server binds to 127.0.0.1 on port 4174. Add `--port 4175` after the npm argument separator to change ports. Restart the Python server after rebuilding or updating Folio. Each server keeps its matching browser bundle in memory. The blank and demo documents are independent. Each resumes its own saved state, including when you change adapters. For a fresh sample, use `npm run demo -- --data /tmp/another-folio` with a new directory.

The project directory defaults to `local/`. To use another folder, run `npm start -- --project "/path/to/my book"`. The previous `--data` flag is an alias. The path appears in the terminal and Artefacts. Use a separate directory for each project. Demo and regular sessions in the same folder share files but keep separate manuscript databases.

The default live adapter needs a signed-in Codex CLI on PATH. Use `codex login` if needed. The optional DeepSeek backend needs `DEEPSEEK_API_KEY`; it uses `deepseek-v4-pro` by default (`DEEPSEEK_MODEL=deepseek-flash` selects the faster model, `DEEPSEEK_BASE_URL` changes the endpoint and `--model` overrides the model). No model request is made at startup, when typing, or when creating a note. The test adapter uses canned replies. Try `@now Tighten this.` after a paragraph for a revision, `@now Add an ending.` for an insertion or `Make an outline` in Assistant. Only the live backends (Codex or DeepSeek) interpret arbitrary instructions.

## Projects and export

Open **Folio** at the top left to create a blank project, continue an existing one or download the manuscript as Markdown or HTML. The menu includes the startup project and writing projects in its reserved `Folio Projects/` directory. Each new project has a folder named after it, a manuscript database and its own supporting files. The server opens the startup project on restart. Use the menu to resume another project. Finish or stop an active agent turn before switching. Folio saves pending typing before switching and rejects saves from a tab still showing another project.

Both exports contain the current public manuscript, including headings and lists. HTML embeds pictures. Markdown uses paths relative to the project folder. Save the Markdown file in that folder or copy the referenced images alongside it with the same directory structure. Private notes, unaccepted suggestions, history and other supporting files stay in the project. Keep the project directory for editing and backup.

## Try the editing loop

1. Start the demo. Click the first English paragraph, press Enter to start a new line, and type `@now Tighten this.` then Enter. The command becomes a private editorial note with a status label and opens a fresh paragraph for continued writing.
2. Continue typing in the Chinese paragraph and insert a heading above the target. The gutter marker and lock should stay with the original paragraph.
3. Read the proposal in place. Expand **Compare changes**, then **Edit** and **Accept edit**. Undo once. Your other edits should remain. **History** shows the original suggestion and the accepted wording. A resolved command collapses into one expandable line.
4. Try **Reject** or **Edit** on another proposal. Each block unlocks when you decide the last pending change targeting it. Use **Stop** while a reply is pending.
5. For broader questions, research or document-wide review, open **Assistant** and send one message. A selected passage or current paragraph is included as highlighted context, while the agent can still navigate the draft and project files. For an editorial reminder visible to Assistant and omitted from export, place the cursor in a separate block and either toggle **Note** or type `@note your reminder` at the line start.
6. Wait for **Saved**, stop the app and reopen it. Check the notes, conversation and history. After a server interruption, an unfinished request is marked interrupted and is never automatically replayed.

Use Ctrl+Enter in Assistant to send a prompt, Ctrl+Alt+1/2/3/4/0 for heading levels 1–4 or paragraph, Ctrl+B/I for bold and italic, Ctrl+Shift+X for strikethrough, Ctrl+E for inline code, Ctrl+K for a link, Ctrl+Alt+N to toggle a note, Ctrl+Z to undo and Ctrl+Shift+Z to redo. On macOS use Command in place of Ctrl. Escape closes the side panel. Tab reaches the toolbar, review buttons and composer.

## Navigate and work with sources

**Outline** in the document toolbar shows Heading 1 through Heading 4 alongside the manuscript, or above the text when space is tight. It follows the cursor and updates as headings change. Choose a heading to jump there. **Artefacts** opens independently, so you can keep a source in view while navigating the draft.

1. Open **Artefacts** to browse references and agent outputs. Import or drop UTF-8 Markdown, plain text, CSV or TSV files. You can also paste Markdown or a URL into the list. To include a web clipping, put the URL on its own first line and paste the passage below. Folio never fetches the page.
2. Place your cursor in the manuscript. Select a passage in the reader and choose **Comment**, **@now** or **Pin**. Write directly in the linked editorial note after the current block. A plain comment saves locally without calling the agent. Highlighted passages and the reader’s comments list take you back to the note.
3. For several excerpts, choose **Pin** on each selection, then **Comment on pins**. The note keeps those exact excerpts even if you unpin them. A direct comment on one selection only uses that selection. Follow the links under the note to reopen the passages.
4. **Preview context** shows the instruction, selected sources and manuscript context. **Ask Assistant** on a plain comment lets the agent answer or propose a change. For immediate work, choose **@now** and add an instruction, then press Enter. All source-linked proposals require manual acceptance.

### Project files

Artefacts follows the folder tree on disk. Save a reference in the project or a subfolder, or import it through Folio to create a copy. The open panel checks for changes every two seconds. Use **Open latest** to switch from an earlier reading copy. Hidden entries, symbolic links, `node_modules` and database files stay out of the tree. Folio reads UTF-8 Markdown, plain text, CSV, TSV, JSON, YAML, logs and reStructuredText. Text is limited to 2 MB and 500,000 characters, tables to 20,000 cells and pinned excerpts to 12 passages totaling 24,000 characters.

The file tree lists supporting documents on disk. Chat replies stay in Assistant and inline replies stay with their commands. Code blocks in replies never create files.

When you ask for a supporting file, the agent can write Markdown, text, CSV, TSV or a static SVG plot under the active project directory. For example, ask it to put a comparison table in `research/comparison.csv`. The table appears in Artefacts as soon as Folio detects the file, even while the task is running. The response includes a link to the created file. Name collisions produce numbered copies. Files already written remain if the task stops. In the simulated demo, try `@now Make a timetable file` and open **Times.csv**.

**Annotations travel with the files.** Pinning or commenting on Markdown and plain text writes a marked JSON block at the end of the file. It includes the selected text, comment, position, source fingerprint and current status. Tables and other structured files use a neighbouring Markdown file such as `times.csv.folio.md`. Include that file when copying a table. Anyone with the annotated file can read the notes. Check these files before sharing them.

Folio renders annotations separately from source text and excludes their storage markup from model context. A copied comment is a reading aid. It cannot run commands. Edit live comments in the manuscript. Manual changes to Folio’s generated annotation block can prevent further updates. The reader reports write conflicts, and your manuscript remains saved. When source content changes, existing links retain their cited version. Ordinary Assistant requests and unrelated commands do not pick up pinned excerpts.

### Pictures

Use **Insert picture** to copy a PNG, JPEG, GIF, WebP or static SVG up to 5 MB into `media/` and insert it below the current block. The image preview follows an editable Markdown paragraph such as `![Ferry times](plots/times.svg)`. Use a project-relative path and percent-encode spaces and parentheses. The manuscript stores the reference. Folio checks referenced picture files in the background, on focus and when the tab becomes visible again, and refreshes the preview when the file changes. Future exports use the current file. For a change of plot, prefer inserting a new picture through Folio or asking the agent to create a new file and update the manuscript reference rather than editing or copying files in place. The text reader in Artefacts still lists text files. Ask the agent to create a self-contained SVG and insert it, or use the Insert button on its file reply. Undo removes the manuscript reference and keeps the file.

## Ask while writing

Type `@` at the beginning of a plain paragraph to see the menu: **@now** runs an immediate task; **@note** turns the line into an editorial note without calling the agent. `@now` keeps the command as a private editorial note with a status label and opens a fresh paragraph for continued writing. `@note` stores the remaining text as an editorial note that Assistant requests can see and act on later. Shift+Enter keeps literal text. Pasting, opening a document, undo and redo never submit commands.

Folio runs one turn at a time, but a proposal awaiting review does not occupy the turn. A resolved command collapses into one compact expandable line. Use **Reply** to continue an exchange with an answered command, **Review edit** to jump to a proposal elsewhere on the page, and expand the line for its suggestion, exchanges, final wording, context and removal. History retains the request and its decisions.

Commands entered while the agent is busy run in order as turns become available. A proposal can wait for your review while the next command runs. Use `@note` for work to revisit later. Ask Assistant to review the notes together. It can distinguish requests such as “Check these dates” from guidance such as “Keep the ending open.” Older `@todo` tasks remain usable under To-dos.

| Example | Expected response |
| --- | --- |
| `@now What could make the opening more vivid?` | Advice below the command |
| `@now Continue with the ferry arriving at dawn.` | A new paragraph at the command |
| `@now Make the paragraph about the bakery lights shorter.` | An inline suggestion at the relevant paragraph |
| `@note Check the ferry timetable later` | An editorial note with no agent call |

Editable blocks support inline Markdown formatting through the toolbar and shortcuts: bold, italic, strikethrough, inline code and links. Exports preserve this formatting: Markdown keeps the inline syntax and HTML renders it safely. Headings support levels 1–4.

Folio marks the command’s position between the original manuscript blocks and records its section headings. Block numbers count nonempty publication text, including headings and list items. Blank lines and private notes are skipped. The numbers refer to the saved revision even if the draft changes before a legacy queued task runs.

**Short drafts** are supplied in full when the numbered blocks fit within 12,000 serialized characters. **Longer drafts** include both sides of the command, nearby headings, a sampled outline, wording matches and the opening as space permits. The instruction and prior exchange are separate from that budget. Clipped passages are read-only.

For partial context, the agent can search literal text, page through headings and read passages from the saved revision within one turn. Each search or outline page returns up to 20 previews. Passage reads include nearby text and continuation offsets. Only a complete supplied block can become a replacement target. Folio bounds each read and lets the agent follow continuation offsets through long files. There is no cumulative local read count or character cap. The same file permissions and original manuscript revision apply on every call. A turn can involve several model calls. Active turns can continue for up to 30 minutes. Five minutes without activity from the current turn triggers an interruption. **Stop** remains available. Use **Retry @now** on a failed or stopped command to run the current wording against a fresh snapshot. Previously created files stay on disk.

The agent can answer or propose one or more block changes with insert, replace and delete operations. Under an inline command, a section rewrite or other multi-block edit returns change cards in the manuscript like Assistant; a single paragraph insertion or same-kind replacement appears in place at its block. The agent can ask for clarification when context is insufficient. Every change to existing text requires manual acceptance. A changed or deleted target produces a conflict for that change. See [document operations](DOCUMENT_OPERATIONS.md) for the full operation contract.

Every suggestion, including an immediate `@now` insertion directly below its command, waits for manual acceptance. Folio does not insert or edit automatically. **Discuss** or **Edit** changes the review before accepting; **Reject** discards the proposal. Changing or deleting the target produces a conflict. If the preceding passage, a passage requested directly or another block cited by the agent changes, the suggestion is marked as having changed supporting text. Reopening a pending proposal requires manual review. Undo removes an accepted insertion without removing your subsequent paragraph.

Choose **Propose edit** on an editorial note to send just that note as the instruction along with public manuscript context. Editorial notes created with `@note` also appear in Assistant context when you later ask the Assistant to process them.

### Reviewing edits

**Near active command** marks the location of the request. The agent can read any public paragraph, including one under review. As it identifies intended edits, Folio highlights and locks those blocks. The agent can narrow or move its editing scope. Once a proposal arrives, each pending target stays locked until you accept or reject that change. If you already typed a change before a lock appeared, Folio saves your wording and flags an outdated proposal for review.

**Discuss** on a change card asks about that change or requests new wording. The follow-up keeps the same target, kind and operation and updates only that pending change; other cards are unchanged. Accepted or rejected changes are no longer editable by discussion. **Add a reason** saves a private note for that card, even when you decide several cards together. Expand a resolved command for the original proposal, exchanges, final wording and any reversal.

**Assistant** can answer, research, discuss pending work and propose changes elsewhere in the draft. Choose **Review in document** to jump to the first pending card. Assistant cards appear beside each affected block, grouped by insertion point. **Previous** and **Next** move between pending cards in manuscript order. Inline commands keep their cards together at the command.

Each pending card offers **Discuss**, **Accept** and **Reject**. **Apply all remaining** commits the pending cards in one revision and undo step. **Reject all remaining** leaves your manuscript unchanged. A block stays locked until its last pending change is decided. You can accept a replacement and an insertion after it in either order. If a target changes independently, you can still review the unaffected cards. Reject the stale change and request a fresh edit.

**History** groups consecutive typing saves up to five minutes apart, splitting at request snapshots and decisions. Open a record to compare wording and locate surviving blocks. Each decision records the card numbers, time, manuscript revision and any reason you supplied. Undo marks only the affected acceptance or batch as undone. The cards stay resolved and other pending cards remain available. Redo restores the applied count. Folio retains the full revision log and compresses new snapshots and request records. Existing database records are read as saved. This does not shrink an existing database or train a model.

## Choosing context

- Assistant starts from the selection or current paragraph, a numbered draft or excerpts, recent exchanges, editorial notes and pending proposals. Larger collections are available through paged reads. A selection does not lock a paragraph.
- When you ask about editing history, Assistant can inspect previous decisions in small batches. These summaries can include earlier instructions, proposed and accepted wording, applied, rejected and undone counts. Decision reasons remain local.
- Project-file navigation is available to Assistant and inline commands without a checkbox. File access covers the project’s visible text formats, static SVG plots, and raster images (PNG, JPEG, GIF and WebP). `list_project` includes all of them; the agent reads SVG plots as XML with `read_artefact` and explicitly views raster images with `read_image` (up to 5 MB each and four reads per turn). Folio removes embedded annotation records from text files, excludes annotation companions and records the digest and returned excerpt; a changed digest on a later read is flagged. Viewed images are validated locally, sent inline to the configured model service, and recorded in **View context** by path, format, size and digest rather than stored image bytes.
- Name a project-relative file in the instruction, for example `Check research/times.csv for the first ferry`. The agent can search within a long named file before reading selected ranges. A linked excerpt also lets it read around the selection from its saved version. Table excerpts include the header. Files and manuscript text are evidence. The writer supplies the instruction.
- With the Codex backend, Codex can use its native web search for outside research when available in your [Codex configuration](https://developers.openai.com/codex/config-basic/). Folio does not override that setting or enable shell access. With the DeepSeek backend, `web_search` and `web_fetch` use DeepSeek’s Search and Fetch tool APIs (`/v1/tools/search` and `/v1/tools/fetch`); results are clipped before entering context and queries appear in **View context**. Set `DEEPSEEK_WEB_TOOLS=0` to disable them. Direct calls to those tool APIs are billed separately from model tokens. Search queries can leave the project. Folio instructs the model to keep private writing out of queries. During a turn, the status line shows the latest reported activity, public update or tool result, and elapsed time. **View context** records web activity and unsuccessful tool requests, including relevant paths, queries and offsets. It cannot verify that the model used a particular source.

## Inspect the context

Open **Preview context** below the Assistant composer. Expand **Raw request** to inspect the exact user text JSON, Folio’s developer instructions and the structured response schema for the current draft, and expand **Shared notes and tasks** to check editorial notes. A highlighted selection is shown above the draft. Live previews also list the tools Folio offers the selected backend. Preview is local. It does not submit a turn or save the draft.

After submission, choose **View context** below the command, in the conversation or in **History**. For inline commands the inspector displays the supplied manuscript with a **Command here** marker. It labels gaps, partial passages and additional reads. Expand **Additional reads** entries for the exact tool arguments and results, including the text delivered after the initial request. Cited manuscript block numbers are reported by the model. Open **Raw request** to inspect the actual JSON, instructions and output schema. Use **View discussion context** beside a proposal follow-up to inspect that turn separately. Older snapshots may lack a total block count.

Folio saves what it prepared, even if a run failed before delivery. Older requests retain their original excerpt if one was supplied. The test adapter shows the equivalent simulated request. A live backend may add its own runtime context and instructions. The inspector cannot verify what the model attended to.

## Data and access

The project contains ordinary files alongside `manuscript.sqlite` or `demo.sqlite`. SQLite stores the manuscript and revisions, pins, note links, request history, file metadata and snapshots of cited versions. On first startup with an older database, Folio exports user-imported sources into the project and retains their old IDs. Older chat records stay in SQLite. Files already written to disk are left in place. Back up the entire folder with Folio stopped. Keep a backup from before the upgrade if you need to return to a build that only reads uncompressed records. Storage is unencrypted. Removing a database leaves project files, embedded annotations and any provider-side records in place.

Live requests send the instruction, selected text and block identifiers to the configured agent service (Codex or DeepSeek), along with editing instructions and an output schema. Assistant requests include the draft, editorial notes, recent exchanges and tools for additional reads. Inline commands can include the entire manuscript as described above and use revision-local block numbers in place of editor IDs. Notes are excluded from inline commands unless you submit one as a command or choose Propose edit on it.

The DeepSeek backend is a thin tool loop rather than a full coding harness. It sends the same assembled instructions, context, tool schemas and response contract to the configured DeepSeek model API. It runs in the Python server with no shell tool, exposes only the scoped Folio tools plus the optional Search/Fetch web tools and `submit_result`, and validates the returned object through the same store logic. Its requests run through `/chat/completions` with streaming tool calls; cancellation, turn limits and inactivity limits apply as with Codex. Search results and fetched Markdown are clipped before entering context, and queries and returned excerpts appear in **View context**. Queries can leave the project, so keep private writing out of them. Direct calls to the Search/Fetch tool APIs are billed separately from model tokens; set `DEEPSEEK_WEB_TOOLS=0` to disable them.

The Codex backend starts each ephemeral thread in the project directory. Folio disables Codex’s built-in shell tool, passes a minimal environment, uses a read-only sandbox and offers a create-only App Server tool called `write_artefact` for Assistant and inline commands. It validates relative paths and file types. Proposal follow-ups have no file creation tool. File reads go through scoped tools by default, and agent-created files stay inside the project folder. The instruction to create files only on request is part of the prompt. The server independently checks the active run, file type and destination, and prevents overwriting. When Codex asks for approval, for example for a command, file change or additional permissions outside the default project scope, the turn pauses and Folio shows the request with **Approve** and **Deny** controls inline or in the conversation. The decision is returned to Codex; denying lets it continue where the protocol allows. Approvals can grant access beyond the default project scope, so review them before deciding. The CLI inherits local Codex configuration and authentication. Only Folio commits manuscript changes to SQLite after acceptance. The test adapter makes no model calls.

Autosave waits for a short typing pause. A stale browser revision or an unconfirmed save stops further saves and displays an error. Copy any unsaved writing before reloading. The in-session undo stack resets on reload. Saved history remains available. Unsent prompts and unaccepted adjustments to a proposal are temporary.

## Verification

Run `npm test` for the type check, build, Python tests and Playwright walkthrough. On Linux the walkthrough uses Google Chrome at the standard installation path when present. Otherwise install Playwright Chromium with `npx playwright install chromium`. Screenshots go to `test-results/`. Automated tests create disposable data directories.

The smoke helpers exercise the default Codex backend. For a live project file test, run `python3 -m folio.smoke --output`. It creates and reads a small CSV in a disposable subdirectory. For other optional real model calls, run `python3 -m folio.smoke` for the backend, `python3 -m folio.smoke --command` for automatic passage selection, `python3 -m folio.smoke --examples` for translation and titles, `python3 -m folio.smoke --navigate` for a search and read across 240 synthetic paragraphs, `python3 -m folio.smoke --sources` for source-based proposals and legacy to-dos or `npm run build && FOLIO_LIVE=1 node tests/browser.mjs` for the browser. These use disposable data and can consume account usage.

## Project documentation

- [Build brief](BUILD.md) and [handoff](NEXT_SESSION.md) cover product goals, implemented scope, outstanding work and verification.
- [Architecture review](ARCHITECTURE_REVIEW.md) and [context review](CONTEXT_REVIEW.md) explain the agent tools, proposal checks and manuscript selection.
- [Document operations](DOCUMENT_OPERATIONS.md) defines the agent's document operations, schemas, locks and permission boundaries.
- [Reuse review](REUSE_REVIEW.md) records dependency choices.

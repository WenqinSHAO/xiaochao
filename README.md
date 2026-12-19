# Folio

A local, single-editor writing workspace. Delegate a paragraph while you keep writing, ask for a coordinated revision in Assistant, or bring in evidence from project files.

| What you want to do | Where to start |
| --- | --- |
| Ask a question or request one edit as you type | [Inline commands](#ask-while-writing) |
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

The default live adapter needs a signed-in Codex CLI on PATH. Use `codex login` if needed. The optional DeepSeek backend needs `DEEPSEEK_API_KEY`; it uses `deepseek-v4-pro` by default (`DEEPSEEK_MODEL=deepseek-flash` selects the faster model, `DEEPSEEK_BASE_URL` changes the endpoint and `--model` overrides the model). No model request is made at startup, when typing, or when creating a note. The test adapter uses canned replies. Try `@now Tighten this.` after a paragraph for a revision, `@now Add an ending.` for an insertion or `Make an outline` in Assistant’s Document mode. Only the live backends (Codex or DeepSeek) interpret arbitrary instructions.

## Projects and export

Open **Folio** at the top left to create a blank project, continue an existing one or download the manuscript as Markdown or HTML. The menu includes the startup project and writing projects in its reserved `Folio Projects/` directory. Each new project has a folder named after it, a manuscript database and its own supporting files. The server opens the startup project on restart. Use the menu to resume another project. Finish or stop an active agent turn before switching. Folio saves pending typing before switching and rejects saves from a tab still showing another project.

Both exports contain the current public manuscript, including headings and lists. HTML embeds pictures. Markdown uses paths relative to the project folder. Save the Markdown file in that folder or copy the referenced images alongside it with the same directory structure. Private notes, unaccepted suggestions, history and other supporting files stay in the project. Keep the project directory for editing and backup.

## Try the editing loop

1. Start the demo. Click the first English paragraph and choose **Revise**. Expand the passage in the composer to check the whole target. A selection inside a paragraph always targets that entire block.
2. Ask for a shorter version and send it. Type in the Chinese paragraph and insert a heading above the target. The gutter marker should stay with the original paragraph.
3. Read the proposal in place. Expand **Compare changes**, then **Edit** and **Accept edit**. Undo once. Your other edits should remain. **History** shows the original suggestion and the accepted wording.
4. Repeat while changing the target itself. Compare the three versions, then retry or discard. Try **Stop** while a reply is pending.
5. For a question without a proposal, open **Assistant** and choose **Discuss**. Use **×** beside the passage or focus it and press Delete to send only your question. **Attach current paragraph** restores context. For a private reminder, place the cursor in a separate block and toggle **Note**. Use **Draft** on an empty paragraph to request new text.
6. Wait for **Saved**, stop the app and reopen it. Check the notes, conversation and history. After a server interruption, an unfinished request is marked interrupted and is never automatically replayed.

Use Ctrl+Enter to open Revise or send a prompt, Ctrl+Alt+1/2/0 for heading levels or paragraph, Ctrl+Alt+N to toggle a note, Ctrl+Z to undo and Ctrl+Shift+Z to redo. On macOS use Command in place of Ctrl. Escape closes the side panel. Tab reaches the toolbar, review buttons and composer.

## Navigate and work with sources

**Outline** in the document toolbar shows Heading 1 and Heading 2 alongside the manuscript, or above the text when space is tight. It follows the cursor and updates as headings change. Choose a heading to jump there. **Artefacts** opens independently, so you can keep a source in view while navigating the draft.

1. Open **Artefacts** to browse references and agent outputs. Import or drop UTF-8 Markdown, plain text, CSV or TSV files. You can also paste Markdown or a URL into the list. To include a web clipping, put the URL on its own first line and paste the passage below. Folio never fetches the page.
2. Place your cursor in the manuscript. Select a passage in the reader and choose **Comment**, **@now** or **@todo**. Write directly in the linked editorial note after the current block. A plain comment saves locally without calling the agent. Highlighted passages and the reader’s comments list take you back to the note.
3. For several excerpts, choose **Pin** on each selection, then **Comment on pins**. The note keeps those exact excerpts even if you unpin them. A direct comment on one selection only uses that selection. Follow the links under the note to reopen the passages.
4. **Preview context** shows the instruction, selected sources and manuscript context. **Ask Codex** on a plain comment lets the agent answer, propose a change or defer a task. For explicit timing, type `@now` or `@todo` and an instruction, then press Enter. Launch saved tasks from **To-dos**. All source-linked proposals require manual acceptance.

### Project files

Artefacts follows the folder tree on disk. Save a reference in the project or a subfolder, or import it through Folio to create a copy. The open panel checks for changes every two seconds. Use **Open latest** to switch from an earlier reading copy. Hidden entries, symbolic links, `node_modules` and database files stay out of the tree. Folio reads UTF-8 Markdown, plain text, CSV, TSV, JSON, YAML, logs and reStructuredText. Text is limited to 2 MB and 500,000 characters, tables to 20,000 cells and pinned excerpts to 12 passages totaling 24,000 characters.

The file tree lists supporting documents on disk. Chat replies stay in Assistant and inline replies stay with their commands. Code blocks in replies never create files.

When you ask for a supporting file, the agent can write Markdown, text, CSV, TSV or a static SVG plot under the active project directory. For example, ask it to put a comparison table in `research/comparison.csv`. The table appears in Artefacts as soon as Folio detects the file, even while the task is running. The response includes a link to the created file. Name collisions produce numbered copies. Files already written remain if the task stops. In the simulated demo, try `@now Make a timetable file` and open **Times.csv**.

**Annotations travel with the files.** Pinning or commenting on Markdown and plain text writes a marked JSON block at the end of the file. It includes the selected text, comment, position, source fingerprint and current status. Tables and other structured files use a neighbouring Markdown file such as `times.csv.folio.md`. Include that file when copying a table. Anyone with the annotated file can read the notes. Check these files before sharing them.

Folio renders annotations separately from source text and excludes their storage markup from model context. A copied comment is a reading aid. It cannot run commands. Edit live comments in the manuscript. Manual changes to Folio’s generated annotation block can prevent further updates. The reader reports write conflicts, and your manuscript remains saved. When source content changes, existing links retain their cited version. Ordinary Discuss, Revise and unrelated commands do not pick up pinned excerpts.

### Pictures

Use **Insert picture** to copy a PNG, JPEG, GIF, WebP or static SVG up to 5 MB into `media/` and insert it below the current block. The image preview follows an editable Markdown paragraph such as `![Ferry times](plots/times.svg)`. Use a project-relative path and percent-encode spaces and parentheses. The manuscript stores the reference. Folio checks referenced picture files in the background, on focus and when the tab becomes visible again, and refreshes the preview when the file changes. Future exports use the current file. For a change of plot, prefer inserting a new picture through Folio or asking the agent to create a new file and update the manuscript reference rather than editing or copying files in place. The text reader in Artefacts still lists text files. Ask the agent to create a self-contained SVG and insert it, or use the Insert button on its file reply. Undo removes the manuscript reference and keeps the file.

## Ask while writing

Type `@` at the beginning of a plain paragraph to see the menu. Use the arrow keys and Tab or Enter to complete a command, or click an option. Enter at the end of the instruction keeps the command as a private editorial note with a status label and opens a fresh paragraph for continued writing. Shift+Enter keeps literal text. Pasting, opening a document, undo and redo never submit commands.

Choose when to run the task. Use `@now` for immediate work and `@todo` to queue it. You can keep entering either command while Folio works or waits for review. Waiting `@now` requests start automatically in order after the current turn and any active batch finish. Folio runs one turn at a time, but a proposal awaiting review does not occupy the turn. Stop or failure leaves the remaining tasks available for manual launch. The typo `@tdodo` is accepted.

While a request is working or its proposal awaits review, its marked and proposed blocks are locked and read-only in the editor. Saves that try to change them are rejected too. New Assistant requests and inline commands on other paragraphs are allowed. A request that overlaps a locked block is refused with a message and your writing is saved. A document-wide Assistant request is refused while any block is locked. Accepting, rejecting, cancelling or failing a request releases its lock. You can keep writing in unlocked blocks.

| Example | Expected response |
| --- | --- |
| `@now What could make the opening more vivid?` | Advice below the command |
| `@now Continue with the ferry arriving at dawn.` | A new paragraph at the command |
| `@now Make the paragraph about the bakery lights shorter.` | An inline suggestion at the relevant paragraph |
| `@todo 给这一段想三个小标题` | Three title ideas when you run the task |

Answers and controls appear directly under the command. Use **Reply** and press Enter to continue the exchange. A follow-up includes up to three prior question and answer pairs from this command and a fresh snapshot of the surrounding manuscript. **Review edit** jumps to a proposal elsewhere on the page. **Remove** takes the note and its interaction off the page. Undo restores the note. History retains the request and its decisions.

Folio marks the command’s position between the original manuscript blocks and records its section headings. Block numbers count nonempty publication text, including headings and list items. Blank lines and private notes are skipped. The numbers refer to the saved revision even if the draft changes before a queued task runs. Removing an attachment in Discuss affects only that composer.

**Short drafts** are supplied in full when the numbered blocks fit within 12,000 serialized characters. **Longer drafts** include both sides of the command, nearby headings, a sampled outline, wording matches and the opening as space permits. The instruction and prior exchange are separate from that budget. Clipped passages are read-only.

For partial context, the agent can search literal text, page through headings and read passages from the saved revision within one turn. Each search or outline page returns up to 20 previews. Passage reads include nearby text and continuation offsets. Only a complete supplied block can become a replacement target. Folio bounds each read and lets the agent follow continuation offsets through long files. There is no cumulative local read count or character cap. The same file permissions and original manuscript revision apply on every call. A turn can involve several model calls. Active turns can continue for up to 30 minutes. Five minutes without activity from the current turn triggers an interruption. **Stop** remains available. Use **Retry @now** on a failed or stopped command to run the current wording against a fresh snapshot. Previously created files stay on disk.

The agent can answer or propose one or more block changes with insert, replace and delete operations. Under an inline command, a section rewrite or other multi-block edit returns selectable change cards like Document mode; a single paragraph insertion or same-kind replacement appears in place at its block. The agent can ask for clarification when context is insufficient. Every change to existing text requires manual acceptance. So do to-do and editorial note proposals. A changed or deleted target produces a conflict. See [document operations](DOCUMENT_OPERATIONS.md) for the full operation contract.

Every suggestion, including an immediate `@now` insertion directly below its command, waits for manual acceptance. Folio does not insert or edit automatically. **Discuss** or **Edit** changes the review before accepting; **Reject** discards the proposal. Changing or deleting the target produces a conflict. If the preceding passage, a passage requested directly or another block cited by the agent changes, the suggestion is marked as having changed supporting text. File evidence also requires review. Reopening a pending proposal requires manual review. Undo removes an accepted insertion without removing your subsequent paragraph.

Use **Run** on a queued task or **Run next** to add it to the waiting batch during another request. **To-dos → Run all** takes the current queue in order and pauses at each proposal until you decide. **Pause batch** leaves the current request running. Newly added to-dos wait unless you add them to the batch. Each task uses the manuscript snapshot from when you wrote it. Stop, a failed turn or closing the tab leaves unstarted tasks queued. **Dismiss** keeps the note and closes the task. **Remove** also removes the note. Undo restores document content without reactivating a dismissed task.

Choose **Propose edit** on an editorial note to send just that note as the instruction along with public manuscript context. The Assistant has a separate opt-in for sharing notes together.

### Reviewing edits

The preceding paragraph may be labelled **Near active command** while the agent decides where to work. When the agent signals its intended blocks, Folio highlights and locks them for this request. Revise marks its fixed target immediately. The lock does not change text or grant edit authority. Locked blocks are read-only until the request is accepted, rejected or stopped. You can keep writing in unlocked blocks. A queued task keeps its original snapshot, so a changed target still prevents stale edits from being applied.

**Discuss** on a pending paragraph suggestion lets you ask why or request different wording. Folio sends the original request, target, suggestion, attached excerpts and up to four previous follow-ups. Stopping a follow-up leaves the suggestion available. **Add a reason** records an optional local decision note. Expand a resolved command to see the suggestion, exchanges, final wording and any reversal.

In **Assistant → Document**, ask for an outline or coordinated edits. Check **Notes & tasks** to include all notes still in the manuscript, their positions, statuses and deferred instructions. This option is off initially. It applies to Assistant requests with draft access while checked. Use **Preview context** to verify the selection. Only public manuscript blocks are editable. Select the changes you want, then choose **Apply selected**. The others are recorded as skipped. If any proposed target has changed, reject the set and ask again against the current draft. One undo reverses the selection. Using tasks as context leaves the task queue unchanged. Multi-block inline command proposals use the same selectable change cards.

**History** groups consecutive typing saves up to five minutes apart, splitting at request snapshots and decisions. Open a record to compare wording and locate surviving blocks. Undoing an accepted suggestion keeps the task resolved and marks it undone. Redo restores the applied status. Folio retains the full revision log and compresses new snapshots and request records. Existing database records are read as saved. This does not shrink an existing database or train a model.

## Choosing context

- In Assistant, **Draft & recent chat** starts enabled. Discuss and Revise can include the first outline page, an attached block and up to three recent draft discussions. Document always has draft access and starts with numbered manuscript passages. The agent can inspect more public text on that revision. Revise keeps its single target.
- **Notes & tasks** requires draft access. With it off, Folio also omits recent discussions that included private notes. Removing the Discuss attachment turns off draft access, notes and project search. A filename you type can still authorize a scoped read.
- Name a project-relative file in the instruction, for example `Check research/times.csv for the first ferry`. For a missing name, Folio can suggest one close filename in the same folder and allow the agent to read that candidate. Ambiguous matches grant no extra file access. **View context** shows the suggestion and the paths actually read. The agent can search within a long named file before reading selected ranges. A linked excerpt also lets it read around the selection from its saved version. Table excerpts include the header. Files and manuscript text are evidence. The writer supplies the instruction.
- To let the agent look for relevant files itself, enable **Project files** in Assistant or **Let Codex search project files** in Artefacts. These control the same setting for new requests in this tab, including inline commands. It starts off. A queued task keeps its original scope. File access is limited to the project’s visible text formats. Folio removes its embedded annotation records, excludes companions and records the digest and returned excerpt. A changed digest on a later read is flagged.
- With the Codex backend, Codex can use its native web search for outside research when available in your [Codex configuration](https://developers.openai.com/codex/config-basic/). Folio does not override that setting or enable shell access. With the DeepSeek backend, `web_search` and `web_fetch` use DeepSeek’s Search and Fetch tool APIs (`/v1/tools/search` and `/v1/tools/fetch`); results are clipped before entering context and queries appear in **View context**. Set `DEEPSEEK_WEB_TOOLS=0` to disable them. Direct calls to those tool APIs are billed separately from model tokens. Search queries can leave the project. Folio instructs the model to keep private writing out of queries. During a turn, the status line shows the latest reported activity, public update or tool result, and elapsed time. **View context** records web activity and unsuccessful tool requests, including relevant paths, queries and offsets. It cannot verify that the model used a particular source.

## Inspect the context

In any Assistant mode, open **Preview context** below the composer. For Document, expand **Raw request**. When notes are included, expand **Shared notes and tasks** to check them. It shows the exact user text JSON, Folio’s developer instructions and the structured response schema for the current draft. Preview is local. It does not submit a turn or save the draft. Removing a Discuss passage removes both the paragraph and its block ID from the user input.

After submission, choose **View context** below the command, in the conversation or in **History**. For inline commands the inspector displays the supplied manuscript with a **Command here** marker. It labels gaps, partial passages and additional reads. Expand **Additional reads** entries for the exact tool arguments and results, including the text delivered after the initial request. Cited manuscript block numbers are reported by the model. Open **Raw request** to inspect the actual JSON, instructions and output schema. Use **View discussion context** beside a proposal follow-up to inspect that turn separately. Older snapshots may lack a total block count.

Folio saves what it prepared, even if a run failed before delivery. Older requests retain their original excerpt if one was supplied. The test adapter shows the equivalent simulated request. A live backend may add its own runtime context and instructions. The inspector cannot verify what the model attended to.

## Data and access

The project contains ordinary files alongside `manuscript.sqlite` or `demo.sqlite`. SQLite stores the manuscript and revisions, pins, note links, request history, file metadata and snapshots of cited versions. On first startup with an older database, Folio exports user-imported sources into the project and retains their old IDs. Older chat records stay in SQLite. Files already written to disk are left in place. Back up the entire folder with Folio stopped. Keep a backup from before the upgrade if you need to return to a build that only reads uncompressed records. Storage is unencrypted. Removing a database leaves project files, embedded annotations and any provider-side records in place.

Live requests send the instruction, selected text and block identifiers to the configured agent service (Codex or DeepSeek), along with editing instructions and an output schema. Discuss and Revise can include the outline, prior exchanges and additional reads according to the controls above. Inline commands can include the entire manuscript as described above. They use revision-local block numbers in place of editor IDs. Notes are excluded unless you submit a command, choose Propose edit on that note or enable Notes & tasks in Assistant.

The DeepSeek backend is a thin tool loop rather than a full coding harness. It sends the same assembled instructions, context, tool schemas and response contract to the configured DeepSeek model API. It runs in the Python server with no shell tool, exposes only the scoped Folio tools plus the optional Search/Fetch web tools and `submit_result`, and validates the returned object through the same store logic. Its requests run through `/chat/completions` with streaming tool calls; cancellation, turn limits and inactivity limits apply as with Codex. Search results and fetched Markdown are clipped before entering context, and queries and returned excerpts appear in **View context**. Queries can leave the project, so keep private writing out of them. Direct calls to the Search/Fetch tool APIs are billed separately from model tokens; set `DEEPSEEK_WEB_TOOLS=0` to disable them.

The Codex backend starts each ephemeral thread in the project directory. Folio disables Codex’s built-in shell tool, passes a minimal environment, uses a read-only sandbox and offers a create-only App Server tool called `write_artefact` for Discuss, Document and inline commands. It validates relative paths and file types. Revise has no file creation tool. File reads go through scoped tools by default, and agent-created files stay inside the project folder. The instruction to create files only on request is part of the prompt. The server independently checks the active run, file type and destination, and prevents overwriting. When Codex asks for approval, for example for a command, file change or additional permissions outside the default project scope, the turn pauses and Folio shows the request with **Approve** and **Deny** controls inline or in the conversation. The decision is returned to Codex; denying lets it continue where the protocol allows. Approvals can grant access beyond the default project scope, so review them before deciding. The CLI inherits local Codex configuration and authentication. Only Folio commits manuscript changes to SQLite after acceptance. The test adapter makes no model calls.

Autosave waits for a short typing pause. A stale browser revision or an unconfirmed save stops further saves and displays an error. Copy any unsaved writing before reloading. The in-session undo stack resets on reload. Saved history remains available. Unsent prompts and unaccepted adjustments to a proposal are temporary.

## Verification

Run `npm test` for the type check, build, Python tests and Playwright walkthrough. On Linux the walkthrough uses Google Chrome at the standard installation path when present. Otherwise install Playwright Chromium with `npx playwright install chromium`. Screenshots go to `test-results/`. Automated tests create disposable data directories.

The smoke helpers exercise the default Codex backend. For a live project file test, run `python3 -m folio.smoke --output`. It creates and reads a small CSV in a disposable subdirectory. For other optional real model calls, run `python3 -m folio.smoke` for the backend, `python3 -m folio.smoke --command` for automatic passage selection, `python3 -m folio.smoke --examples` for translation and titles, `python3 -m folio.smoke --navigate` for a search and read across 240 synthetic paragraphs, `python3 -m folio.smoke --sources` for source-based proposals and to-dos or `npm run build && FOLIO_LIVE=1 node tests/browser.mjs` for the browser. These use disposable data and can consume account usage.

## Project documentation

- [Build brief](BUILD.md) and [handoff](NEXT_SESSION.md) cover product goals, implemented scope, outstanding work and verification.
- [Architecture review](ARCHITECTURE_REVIEW.md) and [context review](CONTEXT_REVIEW.md) explain the agent tools, proposal checks and manuscript selection.
- [Document operations](DOCUMENT_OPERATIONS.md) defines the agent's document operations, schemas, locks and permission boundaries.
- [Reuse review](REUSE_REVIEW.md) records dependency choices and the original upstream investigation.

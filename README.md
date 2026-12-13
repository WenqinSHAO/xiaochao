# Folio

A local, single-editor writing workspace. Work on one paragraph while Codex drafts a proposal for another. Every change to the manuscript stays under your control.

## Start

Use Linux or macOS with Python 3.10+, Node 22+ and npm. The Python server uses the standard library. From a fresh checkout, install the locked dependencies with `npm ci`. Then pick a start command.

| Command | Document | Assistant |
| --- | --- | --- |
| `npm run demo` | Bilingual ferry sample | Labelled test adapter with a five-second delay |
| `npm start` | Initially blank | Live Codex on demand |
| `npm start -- --demo` | Bilingual ferry sample | Live Codex on demand |
| `npm start -- --test-delay 3` | Initially blank | Test adapter with a three-second delay |

Open the single-use login URL in the terminal within ten minutes. Use one browser tab. Stop with Ctrl+C and restart for a fresh link. The server binds to 127.0.0.1 on port 4174. Add `--port 4175` after the npm argument separator to change ports. Restart the Python server after rebuilding or updating Folio. Each server keeps its matching browser bundle in memory. The blank and demo documents are independent. Each resumes its own saved state, including when you change adapters. For a fresh sample, use `npm run demo -- --data /tmp/another-folio` with a new directory.

The project directory defaults to `local/`. To use another folder, run `npm start -- --project "/path/to/my book"`. The previous `--data` flag is an alias. The path appears in the terminal and Artefacts. Use a separate directory for each project. Demo and regular sessions in the same folder share files but keep separate manuscript databases.

The live adapter needs a signed-in Codex CLI on PATH. Use `codex login` if needed. No model request is made at startup, when typing, or when creating a note. The test adapter uses canned replies. Try `Tighten this.` for a revision or `Add an ending.` for an insertion. Only live Codex interprets arbitrary instructions.

## Try the editing loop

1. Start the demo. Click the first English paragraph and choose **Revise**. Expand the passage in the composer to check the whole target. A selection inside a paragraph always targets that entire block.
2. Ask for a shorter version and send it. Type in the Chinese paragraph and insert a heading above the target. The gutter marker should stay with the original paragraph.
3. Read the proposal in place. Expand **Compare changes**, then **Edit** and **Accept edit**. Undo once. Your other edits should remain. **History** shows the original suggestion and the accepted wording.
4. Repeat while changing the target itself. Compare the three versions, then retry or discard. Try **Stop** while a reply is pending.
5. For a question without a proposal, open **Assistant** and choose **Discuss**. Use **×** beside the passage or focus it and press Delete to send only your question. **Attach current paragraph** restores context. For a private reminder, place the cursor in a separate block and toggle **Note**. Use **Draft** on an empty paragraph to request new text.
6. Wait for **Saved**, stop the app and reopen it. Check the notes, conversation and history. After a server interruption, an unfinished request is marked interrupted and is never automatically replayed.

Use Ctrl (Command on macOS) with Enter to open Revise or send a prompt, Alt+1/2/0 to choose heading levels or paragraph, Alt+N to toggle a note, Z to undo and Shift+Z to redo. Escape closes the side panel. Tab reaches the toolbar, review buttons and composer.

## Navigate and work with sources

**Outline** in the document toolbar shows Heading 1 and Heading 2 alongside the manuscript, or above the text when space is tight. It follows the cursor and updates as headings change. Choose a heading to jump there. **Artefacts** opens independently, so you can keep a source in view while navigating the draft.

1. Open **Artefacts** to browse references and agent outputs. Import or drop UTF-8 Markdown, plain text, CSV or TSV files. You can also paste Markdown or a URL into the list. To include a web clipping, put the URL on its own first line and paste the passage below. Folio never fetches the page.
2. Place your cursor in the manuscript. Select a passage in the reader and choose **Comment**, **@now** or **@todo**. Write directly in the linked editorial note after the current block. A plain comment saves locally without calling Codex. Highlighted passages and the reader’s comments list take you back to the note.
3. For several excerpts, choose **Pin** on each selection, then **Comment on pins**. The note keeps those exact excerpts even if you unpin them. A direct comment on one selection only uses that selection. Follow the links under the note to reopen the passages.
4. **Preview context** shows the instruction, selected sources and manuscript context. **Ask Codex** on a plain comment lets Codex answer, propose a change or defer a task. For explicit timing, type `@now` or `@todo` and an instruction, then press Enter. Launch saved tasks from **To-dos**. All source-linked proposals require manual acceptance.

### Project files

Artefacts follows the folder tree on disk. Save a reference in the project or a subfolder, or import it through Folio to create a copy. The open panel checks for changes every two seconds. Use **Open latest** to switch from an earlier reading copy. Hidden entries, symbolic links, `node_modules` and database files stay out of the tree. Folio reads UTF-8 Markdown, plain text, CSV, TSV, JSON, YAML, logs and reStructuredText. Text is limited to 2 MB and 500,000 characters, tables to 20,000 cells and pinned excerpts to 12 passages totaling 24,000 characters.

The file tree lists supporting documents on disk. Chat replies stay in Assistant and inline replies stay with their commands. Code blocks in replies never create files.

When you ask for a supporting file, Codex can write Markdown, text, CSV or TSV under the active project directory. For example, ask it to put a comparison table in `research/comparison.csv`. The table appears in Artefacts as soon as Folio detects the file, even while the task is running. The response includes a link to the created file. Name collisions produce numbered copies. Files already written remain if the task stops. In the simulated demo, try `@now Make a timetable file` and open **Times.csv**.

**Annotations travel with the files.** Pinning or commenting on Markdown and plain text writes a marked JSON block at the end of the file. It includes the selected text, comment, position, source fingerprint and current status. Tables and other structured files use a neighbouring Markdown file such as `times.csv.folio.md`. Include that file when copying a table. Anyone with the annotated file can read the notes. Check these files before sharing them.

Folio renders annotations separately from source text and excludes their storage markup from model context. A copied comment is a reading aid. It cannot run commands. Edit live comments in the manuscript. Manual changes to Folio’s generated annotation block can prevent further updates. The reader reports write conflicts, and your manuscript remains saved. When source content changes, existing links retain their cited version. Ordinary Discuss, Revise and unrelated commands do not pick up pinned excerpts.

## Ask while writing

Type `@` at the beginning of a plain paragraph to see the menu. Use the arrow keys and Tab or Enter to complete a command, or click an option. Enter at the end of the instruction keeps the command as a private editorial note with a status label and opens a fresh paragraph for continued writing. Shift+Enter keeps literal text. Pasting, opening a document, undo and redo never submit commands.

Choose when to run the task. Use `@now` for immediate work and `@todo` to queue it. If Folio is already working or awaiting review, `@now` also queues. The typo `@tdodo` is accepted.

| Example | Expected response |
| --- | --- |
| `@now What could make the opening more vivid?` | Advice in the conversation |
| `@now Continue with the ferry arriving at dawn.` | A new paragraph at the command |
| `@now Make the paragraph about the bakery lights shorter.` | An inline suggestion at the relevant paragraph |
| `@todo 给这一段想三个小标题` | Three title ideas when you run the task |

Answers and controls appear directly under the command. Use **Reply** and press Enter to continue the exchange. A follow-up includes up to three prior question and answer pairs from this command and a fresh snapshot of the surrounding manuscript. **Review edit** jumps to a proposal elsewhere on the page. **Remove** takes the note and its interaction off the page. Undo restores the note. History retains the request and its decisions.

Folio marks the command’s position between the original manuscript blocks and records its section headings. Block numbers count nonempty publication text, including headings and list items. Blank lines and private notes are skipped. The numbers refer to the saved revision even if the draft changes before a queued task runs. Removing an attachment in Discuss affects only that composer.

**Short drafts** are supplied in full when the numbered blocks fit within 12,000 serialized characters. **Longer drafts** include both sides of the command, nearby headings, a sampled outline, wording matches and representative passages as space permits. The instruction and prior exchange are separate from that budget. Clipped passages are read-only.

For partial context, Codex can request up to two lookups on the saved revision. It can search for literal text, page through headings, or read a numbered block and nearby passages. Search and outline pages contain up to 20 previews. Each passage read can add up to 12,000 serialized characters, with offsets for very long paragraphs. Each lookup uses an additional model call. Requests can miss relevant passages. Only a complete supplied block can become a replacement target.

Codex can answer, propose a new paragraph or revise one complete supplied block. It can ask for clarification when context is insufficient. Every change to existing text requires manual acceptance. So do to-do and editorial note proposals. A changed or deleted target produces a conflict.

Only an immediate `@now` insertion without source attachments directly below its command counts down to automatic acceptance. It needs ten seconds with the timer visible in the focused tab. **Review manually** or **Edit** stops it. **Reject** discards the proposal. Changing or deleting its anchor prevents automatic insertion. Reopening a pending proposal requires manual review. Undo removes an accepted insertion without removing your subsequent paragraph.

Use **Run** on a queued task or open **To-dos** above the document to find tasks and **Run all**. Folio processes the current queue in order and pauses for outstanding reviews. It uses each task's original snapshot. Tasks added during a batch wait for the next one. Stop, a failed turn or closing the tab leaves unstarted tasks queued. **Dismiss** keeps the note and closes the task. **Remove** also removes the note. Undo restores document content without reactivating a dismissed task.

A plain editorial note stays private until you choose **Propose edit**. This sends that note as the instruction along with manuscript context. Other notes are excluded.

## Inspect the context

In **Discuss** or **Revise**, open **Preview context** below the composer. It shows the exact user text JSON, Folio’s developer instructions and the structured response schema for the current draft. Preview is local. It does not submit a turn or save the draft. Removing a Discuss passage removes both the paragraph and its block ID from the user input.

After submission, choose **View context** below the command, in the conversation or in **History**. For inline commands the inspector displays the supplied manuscript with a **Command here** marker. It labels gaps, partial passages and additional reads. Expand the lookup entries to see search results or requested passages. Open **Raw request** to inspect the actual JSON, instructions and output schema. Older snapshots may lack a total block count.

Folio saves what it prepared, even if a run failed before delivery. Older requests retain their original excerpt if one was supplied. The test adapter shows the equivalent simulated request. Codex may add its own runtime context and instructions. The inspector cannot verify what the model attended to.

## Data and access

The project contains ordinary files alongside `manuscript.sqlite` or `demo.sqlite`. SQLite stores the manuscript and revisions, pins, note links, request history, file metadata and snapshots of cited versions. On first startup with an older database, Folio exports user-imported sources into the project and retains their old IDs. Older chat records stay in SQLite. Files already written to disk are left in place. Back up the entire folder with Folio stopped. Storage is unencrypted. Removing a database leaves project files, embedded annotations and any provider-side records in place.

Live requests send the instruction, selected text and block identifiers to the configured Codex service, along with editing instructions and an output schema. Discuss and Revise can include one block. Inline commands can include the entire manuscript as described above. They use revision-local block numbers in place of editor IDs. Only an explicit inline reply includes prior exchanges. Notes are excluded unless you submit a command or choose Propose edit on that note.

Each ephemeral Codex thread starts in the project directory. Folio disables the thread’s shell environment, uses a read-only sandbox and offers a create-only App Server tool called `write_artefact` for Discuss and document commands. It validates relative paths and file types. Revise has no file tool. Folio does not send the folder contents to Codex or approve arbitrary operations. The CLI inherits local Codex configuration and authentication. Only Folio commits manuscript changes to SQLite after acceptance. The test adapter makes no Codex calls.

Autosave waits for a short typing pause. A stale browser revision or an unconfirmed save stops further saves and displays an error. Copy any unsaved writing before reloading. The in-session undo stack resets on reload. Saved history remains available. Unsent prompts and unaccepted adjustments to a proposal are temporary.

## Verification

Run `npm test` for the type check, build, Python tests and Playwright walkthrough. On Linux the walkthrough uses Google Chrome at the standard installation path when present. Otherwise install Playwright Chromium with `npx playwright install chromium`. Screenshots go to `test-results/`. Automated tests create disposable data directories.

For a live project file test, run `python3 -m folio.smoke --output`. It creates and reads a small CSV in a disposable subdirectory. For other optional real model calls, run `python3 -m folio.smoke` for the backend, `python3 -m folio.smoke --command` for automatic passage selection, `python3 -m folio.smoke --examples` for translation and titles, `python3 -m folio.smoke --navigate` for a search and read across 240 synthetic paragraphs, `python3 -m folio.smoke --sources` for source-based proposals and to-dos or `npm run build && FOLIO_LIVE=1 node tests/browser.mjs` for the browser. These use disposable data and can consume account usage.

See [the handoff](NEXT_SESSION.md) for scope, implementation choices and test results.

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

The live adapter needs a signed-in Codex CLI on PATH. Use `codex login` if needed. No model request is made at startup, when typing, or when creating a note. The test adapter uses canned replies. Try `Tighten this.` for a revision or `Add an ending.` for an insertion. Only live Codex interprets arbitrary instructions.

## Try the editing loop

1. Start the demo. Click the first English paragraph and choose **Revise**. Expand the passage in the composer to check the whole target. A selection inside a paragraph always targets that entire block.
2. Ask for a shorter version and send it. Type in the Chinese paragraph and insert a heading above the target. The gutter marker should stay with the original paragraph.
3. Read the proposal in place. Expand **Compare changes**, then **Edit** and **Accept edit**. Undo once. Your other edits should remain. **History** shows the original suggestion and the accepted wording.
4. Repeat while changing the target itself. Compare the three versions, then retry or discard. Try **Stop** while a reply is pending.
5. For a question without a proposal, open **Assistant** and choose **Discuss**. Use **×** beside the passage or focus it and press Delete to send only your question. **Attach current paragraph** restores context. For a private reminder, place the cursor in a separate block and toggle **Note**. Use **Draft** on an empty paragraph to request new text.
6. Wait for **Saved**, stop the app and reopen it. Check the notes, conversation and history. After a server interruption, an unfinished request is marked interrupted and is never automatically replayed.

Use Ctrl (Command on macOS) with Enter to open Revise or send a prompt, Alt+1/2/0 to choose heading levels or paragraph, Alt+N to toggle a note, Z to undo and Shift+Z to redo. Escape closes the side panel. Tab reaches the toolbar, review buttons and composer.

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

Only an immediate `@now` insertion directly below its command counts down to automatic acceptance. It needs ten seconds with the timer visible in the focused tab. **Review manually** or **Edit** stops it. **Reject** discards the proposal. Changing or deleting its anchor prevents automatic insertion. Reopening a pending proposal requires manual review. Undo removes an accepted insertion without removing your subsequent paragraph.

Use **Run** on a queued task or open **To-dos** above the document to find tasks and **Run all**. Folio processes the current queue in order and pauses for outstanding reviews. It uses each task's original snapshot. Tasks added during a batch wait for the next one. Stop, a failed turn or closing the tab leaves unstarted tasks queued. **Dismiss** keeps the note and closes the task. **Remove** also removes the note. Undo restores document content without reactivating a dismissed task.

A plain editorial note stays private until you choose **Propose edit**. This sends that note as the instruction along with manuscript context. Other notes are excluded.

## Inspect the context

In **Discuss** or **Revise**, open **Preview context** below the composer. It shows the exact user text JSON, Folio’s developer instructions and the structured response schema for the current draft. Preview is local. It does not submit a turn or save the draft. Removing a Discuss passage removes both the paragraph and its block ID from the user input.

After submission, choose **View context** below the command, in the conversation or in **History**. For inline commands the inspector displays the supplied manuscript with a **Command here** marker. It labels gaps, partial passages and additional reads. Expand the lookup entries to see search results or requested passages. Open **Raw request** to inspect the actual JSON, instructions and output schema. Older snapshots may lack a total block count.

Folio saves what it prepared, even if a run failed before delivery. Older requests retain their original excerpt if one was supplied. The test adapter shows the equivalent simulated request. Codex may add its own runtime context and instructions. The inspector cannot verify what the model attended to.

## Data and access

Folio stores the manuscript, notes, submitted instructions, replies, decisions and complete revision snapshots in `local/manuscript.sqlite` or `local/demo.sqlite`. Override the parent directory with `--data`. This is unencrypted local storage. With Folio stopped, back up or remove the relevant database to keep or clear the working record. Removing a local database does not delete provider-side records.

Live requests send the instruction, selected text and block identifiers to the configured Codex service, along with editing instructions and an output schema. Discuss and Revise can include one block. Inline commands can include the entire manuscript as described above. They use revision-local block numbers in place of editor IDs. Each request uses a fresh ephemeral thread in an empty temporary directory. Only an explicit inline reply includes prior exchanges. Notes are excluded unless you submit a command or choose Propose edit on that note. The CLI inherits local Codex configuration and authentication. The read-only sandbox limits writes. It does not isolate all reads of host files. Folio instructs Codex to use no tools and stops on unsupported tool or approval requests. Only Folio commits proposals to SQLite, after manual approval or a visible countdown for insertions at the command. The test adapter makes no Codex calls.

Autosave waits for a short typing pause. A stale browser revision or an unconfirmed save stops further saves and displays an error. Copy any unsaved writing before reloading. The in-session undo stack resets on reload. Saved history remains available. Unsent prompts and unaccepted adjustments to a proposal are temporary.

## Verification

Run `npm test` for the type check, build, Python tests and Playwright walkthrough. On Linux the walkthrough uses Google Chrome at the standard installation path when present. Otherwise install Playwright Chromium with `npx playwright install chromium`. Screenshots go to `test-results/`. Automated tests create disposable data directories.

For optional real model calls, run `python3 -m folio.smoke` for the backend, `python3 -m folio.smoke --command` for automatic passage selection, `python3 -m folio.smoke --examples` for translation and titles, `python3 -m folio.smoke --navigate` for a search and read across 240 synthetic paragraphs or `npm run build && FOLIO_LIVE=1 node tests/browser.mjs` for the browser. These use disposable data and can consume account usage.

See [the handoff](NEXT_SESSION.md) for scope, implementation choices and test results.

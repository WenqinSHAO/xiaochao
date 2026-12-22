import { chromium } from "playwright";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
mkdirSync("test-results", { recursive: true });
const browser = await chromium.launch(
  existsSync("/usr/bin/google-chrome") ? { channel: "chrome" } : {},
);
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
const errors = [];
page.on("pageerror", (err) => errors.push(err.message));
page.setDefaultTimeout(5000);
const project = mkdtempSync(join(tmpdir(), "folio-library-"));
mkdirSync(join(project, "research"));
writeFileSync(join(project, "research", "Notes.md"), "# Research\n\nData from disk.");
writeFileSync(join(project, "research", "Field report.pdf"), Buffer.from("%PDF-1.7"));
const app = spawn(
  "python3",
  ["-m", "folio", "--port", "0", "--demo", "--test-delay", "0.35", "--project", project],
  { stdio: ["ignore", "pipe", "inherit"] },
);
const find = (s) => page.locator(s);
const shot = (name) => page.screenshot({ path: "test-results/" + name + ".png" });
const state = () => page.evaluate(() => fetch("/state").then((r) => r.json()));
const click = (s) => find(s).click();
const saved = () => page.getByText("Saved", { exact: true }).waitFor();
const settled = () =>
  page.waitForFunction(() =>
    fetch("/state")
      .then((r) => r.json())
      .then((s) => {
        const run = s.runs.at(-1);
        return run && !["working", "queued"].includes(run.status);
      }),
  );
async function add(name, text) {
  await find("#source-file").setInputFiles({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(text),
  });
  await page.getByText(name, { exact: true }).filter({ visible: true }).first().waitFor();
  await find("#reader").waitFor();
}
async function writeComment(selector, text) {
  await click(selector);
  await find(".source-note").waitFor();
  await page.waitForFunction(
    () =>
      getSelection()?.anchorNode?.parentElement?.closest(".source-note") ||
      getSelection()?.anchorNode?.classList?.contains("source-note"),
  );
  await page.keyboard.insertText(text);
  await saved();
}
async function select(selector, text) {
  await find(selector).evaluate((b, t) => {
    const node = b.firstChild;
    const start = node.data.indexOf(t);
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + t.length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    b.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  }, text);
  await find("#pin-bar").waitFor();
}
try {
  await page.goto(String((await once(app.stdout, "data"))[0]).split("\n")[1]);
  await saved();
  assert.ok(await find("#outline").isVisible());
  assert.ok(await find("#panel").isHidden());
  const editor = await find("#editor").boundingBox();
  assert.ok((await find(".ProseMirror [data-kind=note]").boundingBox()).x > editor.x + editor.width);
  let priorWidth = editor.width;
  for (const width of [1440, 1920, 2560, 3440]) {
    await page.setViewportSize({ width, height: 900 });
    const text = await find("#editor").boundingBox();
    const note = await find(".editorial-note").boundingBox();
    assert.equal((await find("main").boundingBox()).width, width);
    assert.ok(Math.abs(text.x + text.width / 2 - width / 2) < 1);
    assert.ok(text.width <= 880 && (width > 2560 || text.width > priorWidth));
    assert.ok(note.x > text.x + text.width && note.x + note.width <= width);
    assert.ok(await find("#writing").evaluate((el) => el.scrollWidth <= el.clientWidth));
    priorWidth = text.width;
  }
  await page.setViewportSize({ width: 1366, height: 900 });
  await shot("writing-desk");
  const headingTop = (await find(".ProseMirror h2").boundingBox()).y;
  await click("#focus");
  assert.ok(await find("#outline").isHidden());
  assert.ok(await find(".editorial-note").isHidden());
  assert.equal((await find("#editor").boundingBox()).x, editor.x);
  assert.equal((await find(".ProseMirror h2").boundingBox()).y, headingTop);
  await page.keyboard.press("Escape");
  const originalNote = (await state()).doc[3].text;
  await click(".editorial-note");
  await page.keyboard.press("End");
  await page.keyboard.insertText(" At dawn.");
  await saved();
  assert.match((await state()).doc[3].text, /At dawn\./);
  await click("#undo");
  await saved();
  assert.equal((await state()).doc[3].text, originalNote);
  assert.ok(await find("#outline").isVisible());
  assert.ok(await find("#workspace").isHidden());
  assert.deepEqual(await find("#outline button").allTextContents(), [
    "The first ferry",
    "Across the water",
  ]);
  await click("#outline [data-level=h2]");
  await page.keyboard.press("End");
  await page.keyboard.insertText(" at dawn");
  await saved();
  assert.equal(
    await find("#outline [aria-current=location]").textContent(),
    "Across the water at dawn",
  );
  assert.equal(await find("#type select").inputValue(), "h2");
  await find("#type select").selectOption("p");
  assert.equal(await find("#outline button").count(), 1);
  await find("#type select").selectOption("h2");
  await saved();
  assert.equal(await find("#outline button").count(), 2);
  await shot("outline");
  await click("#library-toggle");
  await find("#source-list summary").filter({ hasText: "research" }).waitFor();
  assert.equal(await find("#project-root").textContent(), project);
  assert.ok(!(await find("#source-list").textContent()).includes("demo.sqlite"));
  const launches = [];
  const mockDesktop = async (route) => {
    const data = route.request().postDataJSON();
    if (!["open_external", "show_folder"].includes(data.op)) return route.continue();
    launches.push(data);
    await route.fulfill({ json: {} });
  };
  await page.route("**/library", mockDesktop);
  const report = "research/Field report.pdf";
  for (const action of ["file-open", "file-folder"]) {
    const before = launches.length;
    await click('#source-list button[title="' + report + '"]');
    await find("#file-options").waitFor();
    assert.equal(launches.length, before);
    assert.equal(await find("#file-path").textContent(), join(project, report));
    if (!before) await shot("external-file");
    await click("#" + action);
    await find("#file-options").waitFor({ state: "hidden" });
    assert.equal(launches.at(-1).path, report);
    assert.ok(launches.at(-1).version);
  }
  assert.deepEqual(launches.map((item) => item.op), ["open_external", "show_folder"]);
  await page.unroute("**/library", mockDesktop);
  await click('#source-list button[title="research/Notes.md"]');
  await find("#source-body h1").waitFor();
  assert.match(await find("#source-body").textContent(), /Data from disk/);
  writeFileSync(join(project, "research", "Notes.md"), "# New version");
  await find("#disk-status button").waitFor();
  await click("#disk-status button");
  await page.waitForFunction(() =>
    document.querySelector("#source-body").textContent.includes("New version"),
  );
  await click("#browse");
  await add(
    "Field notes.md",
    "# Observations\n\n🍐 The **first ferry** arrives at six.\n\nUnselected details.\n\n<script>alert(1)</script>\n\n[Unsafe](javascript:alert(1))",
  );
  assert.equal(await find("#source-body script,#source-body a[href]").count(), 0);
  assert.match(readFileSync(join(project, "Field notes.md"), "utf8"), /first ferry/);
  await select("#source-body strong", "first ferry");
  await click("#pin");
  await find("#pinned .pin-row").waitFor();
  await click("#browse");
  await add("Timetable.csv", 'Route,Time\n"Crossing, east",06:00');
  await select("#source-body td:last-child", "06:00");
  await click("#pin");
  await find("#pinned .pin-row").nth(1).waitFor();
  const tableId = await find("#sources").inputValue();
  assert.ok(tableId);
  await find("#sources").selectOption({ label: "Field notes.md" });
  await find("#source-body strong").waitFor();
  await find("#sources").selectOption(tableId);
  await find("#source-body td").first().waitFor();
  assert.equal(await find("#type select").inputValue(), "h2");
  assert.equal(await find("#workspace textarea").count(), 0);
  await writeComment("#use-pins", "Add a line about the ferry");
  assert.equal((await state()).runs.length, 0);
  await click("#outline-toggle");
  await click("#outline [data-level=h1]");
  assert.equal(await find("#type select").inputValue(), "h1");
  await click("#library-toggle");
  assert.ok(await find("#outline").isHidden());
  assert.ok(await find("#reader").isVisible());
  await click("#outline-toggle");
  await click("#outline [data-level=h2]");
  assert.ok(await find("#reader").isHidden());
  await click("#library-toggle");
  assert.ok(await find("#reader").isVisible());
  assert.equal(await find("#sources").inputValue(), tableId);
  assert.equal(await find("#pinned .pin-row").count(), 2);
  assert.equal(await find(".source-note").textContent(), "Add a line about the ferry");
  await click("#assistant");
  assert.equal((await find("#editor").boundingBox()).x, editor.x);
  assert.equal((await find("#editor").boundingBox()).width, editor.width);
  await shot("sources");
  await page.setViewportSize({ width: 2560, height: 1080 });
  assert.ok(await find("#source-list").isVisible());
  assert.ok(await find("#sources").isHidden());
  const tree = await find("#source-list").boundingBox();
  const file = await find("#reader").boundingBox();
  const panel = await find("#panel").boundingBox();
  assert.ok(tree.x + tree.width <= file.x && file.width > 350);
  assert.equal(panel.x + panel.width, 2560);
  assert.equal((await find("#editor").boundingBox()).width, priorWidth);
  await click('#source-list button[title="Field notes.md"]');
  await find("#source-body strong").waitFor();
  assert.equal(await find('#source-list button[aria-current="true"]').getAttribute("title"), "Field notes.md");
  await click('#source-list button[title="Timetable.csv"]');
  await find("#source-body td").first().waitFor();
  await page.setViewportSize({ width: 1920, height: 900 });
  assert.ok(await find("#source-list").isHidden());
  assert.ok(await find("#sources").isVisible());
  assert.equal(await find("#sources").inputValue(), tableId);
  assert.equal(await find("#pinned .pin-row").count(), 2);
  for (const width of [1366, 1200, 1051, 960, 768]) {
    await page.setViewportSize({ width, height: 900 });
    if (width <= 1050) await find("#panel").waitFor({ state: "hidden" });
    const reader = await find("#workspace").boundingBox();
    assert.ok(await find("#outline").isHidden());
    const writing = await find("#writing").boundingBox();
    assert.ok(reader.x + reader.width <= writing.x + 1, "Overlapping panels at " + width);
    assert.ok(await find("#tools").evaluate((el) => el.scrollWidth <= el.clientWidth));
  }
  await page.setViewportSize({ width: 1366, height: 900 });
  await click(".source-preview");
  await find("#inspector .source-evidence").waitFor();
  const preview = await find("#inspector .model-input").textContent();
  const input = JSON.parse(preview);
  assert.deepEqual(
    input.sources.map((p) => p.text),
    ["first ferry", "06:00"],
  );
  assert.ok(!preview.includes("Unselected details"));
  assert.equal(input.afterBlock, 4);
  await page.keyboard.press("Escape");
  await click(".source-send");
  await find(".review").waitFor();
  assert.equal(await find(".insert-clock").count(), 0);
  assert.equal((await state()).runs.at(-1).modelContext.input[0].text, preview);
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await saved();
  const prior = await state();
  assert.equal(prior.doc[6].text, "first ferry");
  await find(".resolved-command summary").first().click();
  await find(".source-links button").first().click();
  await find("#source-body strong mark").first().waitFor();
  assert.equal(await find("#source-body mark").first().textContent(), "first ferry");
  await writeComment("#use-pins", "Check the timetable later");
  await click(".source-send");
  await find("#todos").waitFor();
  assert.equal((await state()).runs.at(-1).status, "queued");
  await page.reload();
  await saved();
  await click("#library-toggle");
  await click("#pin-count");
  await find("#pinned .pin-row").nth(1).waitFor();
  await find("#pinned .pin-row").first().getByRole("button", { name: /Unpin/ }).click();
  await page.waitForFunction(() => document.querySelectorAll(".pin-row").length === 1);
  await find(".note-actions").getByText("Run", { exact: true }).click();
  await settled();
  const answered = find(".resolved-command summary").filter({ hasText: /^Answered · Review/ });
  await answered.waitFor();
  await answered.click();
  await find(".resolved-command .inline-answer").waitFor();
  const rerun = (await state()).runs.at(-1);
  assert.equal(rerun.context.sources.length, 2);
  assert.equal(rerun.status, "answered");
  assert.match(await find(".inline-answer").textContent(), /simulated discussion/);
  const filesBeforeChat = await find("#sources option").allTextContents();
  assert.ok(!filesBeforeChat.includes("Check the timetable later"));
  if (await find("#panel").isHidden()) await click("#assistant");
  await find("#prompt").fill("Which detail stands out?");
  await click("#send");
  await find("#log .reply").last().waitFor();
  assert.match(await find("#log .reply").last().textContent(), /Test reply/);
  await click("#refresh-files");
  assert.deepEqual(await find("#sources option").allTextContents(), filesBeforeChat);
  assert.equal(await find("#source-list button").count(), 4);
  assert.equal(await page.getByText("Open in artefacts", { exact: true }).count(), 0);
  assert.ok(!(await find("#source-list").textContent()).includes("Which detail stands out?"));
  await shot("library");
  await click("#close");
  await click('#source-list button[title="research/Notes.md"]');
  await find("#source-body h1").waitFor();
  await select("#source-body h1", "New version");
  await writeComment("#comment", "@todo Check this again");
  await page.keyboard.press("Enter");
  await find("#todos").waitFor();
  const todo = (await state()).runs.at(-1);
  assert.equal(todo.status, "queued");
  assert.equal(todo.shortcut, "todo");
  const referencePath = await find("#sources").inputValue();
  const annotated = readFileSync(join(project, referencePath), "utf8");
  assert.match(annotated, /"status": "queued"/);
  assert.match(annotated, /@todo Check this again/);
  assert.match(
    readFileSync(join(project, "Timetable.csv.folio.md"), "utf8"),
    /"status": "accepted"/,
  );
  assert.ok(!readFileSync(join(project, "Timetable.csv"), "utf8").includes("folio:v1"));
  copyFileSync(join(project, referencePath), join(project, "Copied.md"));
  await click("#browse");
  await find("#source-list button").filter({ hasText: "Copied.md" }).click();
  await find("#source-body mark").waitFor();
  assert.ok(!(await find("#source-body").textContent()).includes("folio:v1"));
  await click("#source-body mark");
  await find(".file-comment").waitFor();
  assert.match(await find(".file-comment").textContent(), /@todo Check this again/);
  assert.equal((await state()).runs.at(-1).id, todo.id);
  await shot("portable-comment");
  assert.deepEqual(
    todo.sources.map((p) => p.text),
    ["New version"],
  );
  await click("#browse");
  await find("#source-list").evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text/plain", "https://example.com/notes\nAn excerpt from the website.");
    el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: data }));
  });
  await find("#reader").waitFor();
  assert.equal(await find("#source-heading a").getAttribute("href"), "https://example.com/notes");
  assert.equal(await find("#source-body").textContent(), "An excerpt from the website.");
  await select("#source-body", "excerpt");
  await shot("source-actions");
  await writeComment("#comment", "Review accuracy");
  assert.equal((await state()).runs.at(-1).id, todo.id);
  await page.reload();
  await saved();
  await click("#library-toggle");
  await find("#source-list button").filter({ hasText: "example.com" }).click();
  await click("#source-comments summary");
  await click("#comment-list button");
  assert.equal(await find(".source-note").textContent(), "Review accuracy");
  await shot("source-comment");
  await find(".source-note + .note-tools").getByText("Remove").click();
  await find("#source-comments").waitFor({ state: "hidden" });
  await select("#source-body", "website");
  await writeComment("#source-now", "How reliable is this?");
  await page.keyboard.press("Enter");
  await settled();
  const answeredNow = find(".resolved-command summary").filter({ hasText: /^Answered · How reliable/ });
  await answeredNow.waitFor();
  await answeredNow.click();
  await find(".resolved-command[open] .inline-answer").waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".inline-answer").length === 2);
  const immediate = (await state()).runs.at(-1);
  assert.equal(immediate.shortcut, "now");
  assert.equal(immediate.status, "answered");
  assert.equal(immediate.manual, true);
  assert.deepEqual(
    immediate.context.sources.map((p) => p.text),
    ["website"],
  );
  assert.ok(!immediate.modelContext.input[0].text.includes("Review accuracy"));
  await select("#source-body", "An");
  await writeComment("#source-now", "Make a timetable file");
  await page.keyboard.press("Enter");
  await settled();
  await click("#browse");
  await find("#source-list button").filter({ hasText: "Times.csv" }).click();
  await find("#source-body td").first().waitFor();
  assert.equal(await find("#source-body td").last().textContent(), "06:00");
  assert.match(readFileSync(join(project, "Times.csv"), "utf8"), /East,06:00/);
  const answeredFile = find(".resolved-command summary").filter({ hasText: /^Answered · Make a timetable/ });
  await answeredFile.waitFor();
  await answeredFile.click();
  const fileRecord = find(".resolved-command").filter({ hasText: /Answered · Make a timetable/ });
  await fileRecord.locator(".inline-answer button").filter({ hasText: "Times.csv" }).waitFor();
  assert.match(
    await fileRecord.locator(".inline-answer").textContent(),
    /Saved the timetable in Times\.csv/,
  );
  await shot("agent-file");
  await click("#browse");
  await fileRecord.locator(".inline-answer button").filter({ hasText: "Times.csv" }).click();
  await find("#source-body td").first().waitFor();
  assert.equal(await find("#sources option").filter({ hasText: "Times.csv" }).count(), 1);
  await page.setViewportSize({ width: 390, height: 780 });
  await click("#workspace-close");
  if (await find("#panel").isVisible()) await click("#close");
  await click("#outline-toggle");
  await shot("outline-mobile");
  await click("#outline [data-level=h1]");
  assert.ok(await find("#outline").isHidden());
  assert.equal(await find("#workspace").isVisible(), false);
  await click("#outline-toggle");
  assert.ok(await find("#tools").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await click("#library-toggle");
  await shot("sources-mobile");
  await click("#workspace-close");
  assert.ok(await find("#outline").isVisible());
  assert.equal(await find("#outline-toggle").getAttribute("aria-expanded"), "true");
  await click("#notes");
  await find("#note-list button").filter({ hasText: "keeping the sounds" }).click();
  assert.equal(await find("#type select").inputValue(), "note");
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 390);
  await page.setViewportSize({ width: 1366, height: 900 });
  const first = await state();
  await click("#projects");
  await find("#project-list button").first().waitFor();
  await shot("projects");
  await page.keyboard.press("Escape");
  await click("#project-options");
  for (const format of ["md", "html"]) {
    const event = page.waitForEvent("download");
    await click("#export-" + format);
    const download = await event;
    assert.ok(download.suggestedFilename().endsWith("." + format));
    const text = readFileSync(await download.path(), "utf8");
    assert.ok(text.includes(first.doc.find((b) => b.kind === "h1").text));
    for (const b of first.doc.filter((b) => b.kind === "note" && b.text))
      assert.ok(!text.includes(b.text));
    assert.ok(!text.includes(first.project.root));
  }
  await page.keyboard.press("Escape");
  await click("#projects");
  await click("#new-project");
  await find("#project-name").fill("Second book");
  await Promise.all([page.waitForNavigation(), click("#create-project button")]);
  await saved();
  assert.equal((await state()).project.name, "Second book");
  await click(".ProseMirror");
  await page.keyboard.insertText("A new beginning <script>alert(1)</script>");
  await click("#projects");
  await find("#project-search").fill("across the water");
  await find(".project-open").filter({ hasText: "Across the water" }).waitFor();
  assert.equal(await find(".project-open").count(), 1);
  await click('button[title="Pin"]');
  await find('button[title="Unpin"]').waitFor();
  await Promise.all([page.waitForNavigation(), click(".project-open")]);
  await saved();
  assert.deepEqual((await state()).doc, first.doc);
  assert.equal(await find("#type select").inputValue(), "h2");
  await click("#projects");
  await find('button[title="Unpin"]').waitFor();
  await click('[aria-label="Archive Second book"]');
  await find('[aria-label="Archive Second book"]').waitFor({ state: "detached" });
  await click("#archive");
  await click('[aria-label="Restore Second book"]');
  await find('[aria-label="Restore Second book"]').waitFor({ state: "detached" });
  await click("#archive");
  await Promise.all([
    page.waitForNavigation(),
    find("#project-list button").filter({ hasText: "Second book" }).click(),
  ]);
  await saved();
  assert.match((await state()).doc[0].text, /A new beginning/);
  await click("#project-options");
  const download = page.waitForEvent("download");
  await click("#export-html");
  const output = readFileSync(await (await download).path(), "utf8");
  assert.ok(output.includes("&lt;script&gt;") && !output.includes("<script>"));
  console.log("PASS create, save before switching, resume and clean manuscript exports");
  await page.keyboard.press("Escape");
  await click(".ProseMirror");
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("@now Add a translation.");
  await page.keyboard.press("Enter");
  await find(".review").waitFor();
  assert.equal(await find(".insert-clock").count(), 0);
  await find(".ProseMirror > p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" Correction.");
  await find(".review")
    .getByText(/Supporting text changed/)
    .waitFor();
  await saved();
  assert.equal((await state()).runs.at(-1).manual, true);
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await saved();
  assert.match((await state()).doc[0].text, /Correction/);
  console.log("PASS changed source flags stale supporting text without losing typing");
  await find(".ProseMirror > p").last().click();
  await page.keyboard.type("@now Tighten this.");
  await page.keyboard.press("Enter");
  await find(".scope-marker").first().waitFor();
  const review = find(".review");
  for (const [i, instruction] of ["Why?", "Try another wording."].entries()) {
    await review.getByRole("button", { name: "Discuss", exact: true }).click();
    await review.getByLabel("Discuss suggestion").fill(instruction);
    await review.getByLabel("Discuss suggestion").press("Enter");
    await review.locator(".proposal-turn").nth(i).waitFor();
  }
  await review.locator(".decision-reason summary").click();
  await review.getByLabel("Decision note").fill("I like this rhythm.");
  await review.getByRole("button", { name: "Accept", exact: true }).click();
  await saved();
  const accepted = (await state()).runs.at(-1);
  assert.equal(accepted.discussion.length, 2);
  assert.equal(accepted.reason, "I like this rhythm.");
  assert.equal(accepted.final, "By dawn the ferry had arrived.");
  await click("#undo");
  await saved();
  await find(".resolved-command summary")
    .last()
    .filter({ hasText: /Undone/ })
    .waitFor();
  await click("#redo");
  await saved();
  assert.equal((await state()).runs.at(-1).undone, false);
  await click("#history");
  await find("#timeline")
    .getByText(/I like this rhythm/)
    .waitFor({ state: "attached" });
  await click("#close");
  console.log("PASS discussion, reason and resolved inline undo/redo history");
  await find(".ProseMirror > p").last().click();
  for (const text of ["@todo Check first", "@todo Check second"]) {
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
  }
  await saved();
  const priorDraft = await state();
  assert.deepEqual(
    priorDraft.runs.slice(-2).map((r) => r.status),
    ["queued", "queued"],
  );
  await click("#assistant");
  await find("#prompt").fill("Make an outline");
  await click("#preview-context");
  await find("#inspector")
    .getByText(/Shared notes and tasks/)
    .waitFor();
  await page.keyboard.press("Escape");
  await click("#send");
  await find(".document-review .change-card").nth(2).waitFor();
  await find(".document-review .change-card")
    .nth(1)
    .getByRole("button", { name: "Reject", exact: true })
    .click();
  await saved();
  assert.equal((await state()).runs.at(-1).itemStates[1], "rejected");
  await find("#log")
    .getByRole("button", { name: "Apply all remaining", exact: true })
    .click();
  await saved();
  const newDraft = await state();
  assert.deepEqual(
    newDraft.doc.slice(0, 2).map((b) => b.kind),
    ["h1", "p"],
  );
  assert.deepEqual(newDraft.runs.at(-1).selected, [0, 2]);
  assert.equal(newDraft.runs.at(-1).context.editorialNotes.length, 4);
  await click("#undo");
  await saved();
  assert.deepEqual((await state()).doc, priorDraft.doc);
  assert.ok((await state()).runs.at(-1).undone);
  await click("#close");
  console.log("PASS consecutive typed todos, notes access, partial outline and one-step undo");
  await find("#picture-file").setInputFiles({
    name: "Ferry (plot).svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><circle cx="30" cy="30" r="20"/></svg>',
    ),
  });
  await page.waitForFunction(() => document.querySelector(".picture img")?.naturalWidth === 60);
  await saved();
  await page.reload();
  await find(".picture img").waitFor();
  await click("#project-options");
  for (const format of ["md", "html"]) {
    const waiting = page.waitForEvent("download");
    await click("#export-" + format);
    const text = readFileSync(await (await waiting).path(), "utf8");
    assert.ok(
      text.includes(
        format === "md" ? "(media/Ferry%20%28plot%29.svg)" : "data:image/svg+xml;base64,",
      ),
    );
  }
  const projectRoot = (await state()).project.root;
  writeFileSync(
    join(projectRoot, "media", "Ferry (plot).svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><circle cx="40" cy="40" r="30"/></svg>',
  );
  await page.waitForFunction(() => document.querySelector(".picture img")?.naturalWidth === 80);
  console.log("PASS project picture, preview reload, and portable HTML / relative Markdown exports");
  await checkCoordination();
  await checkCardReview();
  assert.deepEqual(errors, []);
  console.log(
    "PASS outline, Markdown, CSV, pin selection, preview, manual approval, source return, deferred tasks, restart, chat and project file separation, mobile",
  );
} catch (e) {
  console.log(await find("body").innerText(), errors);
  await shot("source-failure");
  throw e;
} finally {
  app.kill();
  await browser.close();
}

async function checkCoordination() {
  await page.keyboard.press("Escape");
  await click("#projects");
  await click("#new-project");
  await find("#project-name").fill("Coordination");
  await Promise.all([page.waitForNavigation(), click("#create-project button")]);
  await saved();
  const paragraphs = find(".ProseMirror > p[data-kind=p]");
  const reviews = find(".review");
  const key = (k) => page.keyboard.press(k);
  const type = (text) => page.keyboard.insertText(text);
  const line = async (text) => {
    await type(text);
    await key("Enter");
  };
  await paragraphs.first().click();
  await key("Control+b");
  await type("A bold paragraph.");
  await key("Control+b");
  await key("Enter");
  await line("@now Tighten [this] and *that*.");
  await line("Another paragraph.");
  await line("@now Add one line.");
  await reviews.nth(1).waitFor();
  const pending = await state();
  assert.equal(pending.runs[0].prompt, "Tighten [this] and *that*.");
  assert.equal(pending.runs[1].events[0].status, "queued");
  assert.deepEqual(pending.runs.map((r) => r.status), ["ready", "ready"]);
  await reviews.last().getByText("Edit", { exact: true }).click();
  const edit = find('textarea[aria-label="Edit proposal"]');
  assert.equal(await edit.count(), 1);
  assert.ok(await edit.evaluate((input) => document.activeElement === input));
  await edit.fill("My unsent wording.");
  await paragraphs.first().locator("strong").dblclick();
  assert.ok(await page.evaluate(() => getSelection().toString().trim()));
  await key("Control+b");
  assert.match(await find("#error").textContent(), /locked/i);
  assert.equal(await paragraphs.first().locator("strong").count(), 1);

  // Hold only the acceptance response until an autosave is already queued.
  let release, received;
  const gate = new Promise((resolve) => (release = resolve));
  const committed = new Promise((resolve) => (received = resolve));
  const delay = async (route) => {
    if (route.request().postDataJSON().op !== "accept") return route.continue();
    const response = await route.fetch();
    received();
    await gate;
    await route.fulfill({ response });
  };
  await page.route("**/change", delay);
  await reviews.first().getByText("Accept", { exact: true }).click();
  await committed;
  await paragraphs.last().click();
  await type("Fresh writing.");
  await page.waitForTimeout(600);
  release();
  await saved();
  await page.unroute("**/change", delay);
  assert.equal(await edit.inputValue(), "My unsent wording.");
  assert.equal((await state()).doc[0].text, pending.runs[0].proposal);
  assert.equal((await state()).doc.at(-1).text, "Fresh writing.");
  await reviews.last().getByText("Reject", { exact: true }).click();
  await saved();
  await page.reload();
  await saved();
  assert.equal(await paragraphs.first().innerText(), pending.runs[0].proposal);
  assert.equal(await paragraphs.last().innerText(), "Fresh writing.");
  console.log("PASS queued reviews, Markdown commands, independent drafts and delayed acceptance");

  await paragraphs.last().click();
  await key("End");
  await key("Enter");
  await key("Control+e");
  await type("prefix`suffix");
  await key("Control+e");
  await saved();
  await page.reload();
  await saved();
  assert.equal(await paragraphs.last().locator("code").innerText(), "prefix`suffix");
  await paragraphs.last().click();
  await key("End");
  await key("Enter");
  await line("Original text.");
  await line("@now Tighten this.");
  await paragraphs.nth(-2).click();
  await key("End");
  await type(" Still writing.");
  await saved();
  await reviews.getByText("Target changed", { exact: true }).waitFor();
  assert.equal((await state()).doc.at(-3).text, "Original text. Still writing.");
  await reviews.getByText("Discard", { exact: true }).click();
  await saved();
  console.log("PASS code-span reload and typing before an editing claim");

  await paragraphs.last().click();
  await line("@now Rewrite section");
  await find(".note-tools .change-card").nth(1).waitFor();
  const firstChange = find(".note-tools .change-card").first();
  await firstChange.getByRole("button", { name: "Discuss", exact: true }).click();
  await firstChange.locator(".proposal-question textarea").fill("More direct please");
  await firstChange.locator(".proposal-question button").first().click();
  await firstChange.locator(".proposal-turn").waitFor();
  assert.match(await firstChange.locator("ins").first().innerText(), /^Updated /);
  if (await find("#panel").isHidden()) await click("#assistant");
  await find("#prompt").fill("Make an outline");
  await click("#send");
  await find(".document-review .change-card").nth(2).waitFor();
  assert.deepEqual((await state()).runs.slice(-2).map((r) => r.status), ["ready", "ready"]);
  await find("#log")
    .getByRole("button", { name: "Apply all remaining", exact: true })
    .click();
  await saved();
  await find(".note-tools")
    .getByRole("button", { name: "Apply all remaining", exact: true })
    .click();
  await saved();
  await click("#undo");
  await saved();
  const decisions = (await state()).runs.slice(-2);
  assert.ok(decisions[0].undone);
  assert.ok(!decisions[1].undone);
  console.log("PASS multi-block discussion, disjoint Assistant edit and exact undo attribution");

  if (await find("#panel").isVisible()) await click("#close");
  await paragraphs.last().click();
  await key("End");
  await key("Enter");
  await type("Target one.");
  await key("Enter");
  await type("Target two.");
  await key("Enter");
  await line("@now Rewrite section");
  await find(".note-tools .change-card").nth(1).waitFor();
  const itemRun = (await state()).runs.at(-1);
  const targetOneId = itemRun.changes[0].base.id;
  const targetTwoId = itemRun.changes[1].base.id;
  const targetOne = find(`.ProseMirror [data-id="${targetOneId}"]`);
  const targetTwo = find(`.ProseMirror [data-id="${targetTwoId}"]`);
  await targetOne.click();
  await key("End");
  await type(" Mine.");
  assert.match(await find("#error").textContent(), /locked/i);
  await find(".note-tools .change-card")
    .nth(0)
    .getByRole("button", { name: "Accept", exact: true })
    .click();
  await saved();
  let itemState = (await state()).runs.at(-1);
  assert.equal(itemState.status, "ready");
  assert.deepEqual(itemState.itemStates, ["accepted", "pending"]);
  assert.equal((await state()).doc.find((b) => b.id === targetOneId).text, "Revised Target one.");
  await click("#undo");
  await saved();
  itemState = (await state()).runs.at(-1);
  assert.equal(itemState.itemUndone[0], true);
  assert.equal((await state()).doc.find((b) => b.id === targetOneId).text, "Target one.");
  await click("#redo");
  await saved();
  itemState = (await state()).runs.at(-1);
  assert.equal(itemState.itemUndone[0], false);
  await targetOne.click();
  await key("End");
  await type(" Edited.");
  await saved();
  assert.equal((await state()).doc.find((b) => b.id === targetOneId).text, "Revised Target one. Edited.");
  await targetTwo.click();
  await key("End");
  await type(" Mine.");
  assert.match(await find("#error").textContent(), /locked/i);
  const secondChange = find(".note-tools .change-card").nth(1);
  await secondChange.getByRole("button", { name: "Discuss", exact: true }).click();
  await secondChange.locator(".proposal-question textarea").fill("More direct please");
  await secondChange.locator(".proposal-question button").first().click();
  await secondChange.locator(".proposal-turn").waitFor();
  assert.match(await secondChange.locator("ins").first().innerText(), /^Updated /);
  await secondChange.getByRole("button", { name: "Reject", exact: true }).click();
  await saved();
  itemState = (await state()).runs.at(-1);
  assert.equal(itemState.status, "adjusted");
  assert.deepEqual(itemState.itemStates, ["accepted", "rejected"]);
  await targetTwo.click();
  await key("End");
  await type(" Free.");
  await saved();
  assert.equal((await state()).doc.find((b) => b.id === targetTwoId).text, "Target two. Free.");
  console.log("PASS per-item accept, discuss, reject, lock release and item undo/redo");

  if (await find("#panel").isHidden()) await click("#assistant");
  await find("#prompt").fill("Make an outline");
  await click("#send");
  await find(".document-review .change-card").nth(2).waitFor();
  await find(".document-review .change-card")
    .nth(1)
    .getByRole("button", { name: "Accept", exact: true })
    .click();
  await saved();
  let outlineDoc = (await state()).doc;
  assert.deepEqual([outlineDoc[0].kind, outlineDoc[0].text], ["h2", "Before dawn"]);
  assert.match(await find("#log").innerText(), /1 accepted/);
  await find(".document-review .change-card")
    .nth(0)
    .getByRole("button", { name: "Accept", exact: true })
    .click();
  await saved();
  outlineDoc = (await state()).doc;
  assert.deepEqual(outlineDoc.slice(0, 2).map((b) => [b.kind, b.text]), [
    ["h1", "The crossing"],
    ["h2", "Before dawn"],
  ]);
  assert.deepEqual(
    await page.locator(".ProseMirror > [data-kind]").evaluateAll((items) =>
      items.slice(0, 2).map((item) => [item.getAttribute("data-kind"), item.textContent]),
    ),
    [
      ["h1", "The crossing"],
      ["h2", "Before dawn"],
    ],
  );
  await find(".document-review .change-card")
    .nth(2)
    .getByRole("button", { name: "Accept", exact: true })
    .click();
  await saved();
  outlineDoc = (await state()).doc;
  assert.deepEqual(outlineDoc.slice(0, 3).map((b) => [b.kind, b.text]), [
    ["h1", "The crossing"],
    ["h2", "Before dawn"],
    ["p", "A boat arrives."],
  ]);
  assert.equal((await state()).runs.at(-1).status, "accepted");
  await find(".document-review").waitFor({ state: "detached" });
  console.log("PASS Assistant per-item out-of-order outline acceptance and summary");
}

async function checkCardReview() {
  await click("#projects");
  await click("#new-project");
  await find("#project-name").fill("Card review");
  await Promise.all([page.waitForNavigation(), click("#create-project button")]);
  await saved();
  const lines = find(".ProseMirror > p[data-kind=p]");
  const press = (key) => page.keyboard.press(key);
  await lines.first().click();
  for (const text of ["First.", "Last."]) {
    await page.keyboard.insertText(text);
    await press("Enter");
  }
  await saved();
  if (await find("#panel").isHidden()) await click("#assistant");
  await find("#prompt").fill("Expand the opening");
  await click("#send");
  const groups = find(".document-review");
  const card = (i) => find('.change-card[data-change-index="' + i + '"]');
  const action = (i, name) => card(i).getByRole("button", { name, exact: true });
  const note = async (i, text) => {
    await card(i).locator(".decision-reason summary").click();
    await card(i).getByLabel("Decision note").fill(text);
  };
  await groups.nth(1).waitFor();
  await page.reload();
  await groups.nth(1).waitFor();
  assert.equal(await groups.count(), 2);
  assert.deepEqual(
    await groups.evaluateAll((items) => items.map((n) => n.previousElementSibling.textContent)),
    ["First.", "Last."],
  );
  assert.equal(await groups.first().locator(".change-card").count(), 2);
  assert.ok(await action(0, "Accept").isEnabled());
  await action(0, "Previous").click();
  assert.ok(await card(2).evaluate((n) => document.activeElement === n));
  await action(2, "Next").click();
  assert.ok(await card(0).evaluate((n) => document.activeElement === n));
  await note(0, "A stronger start.");
  await note(1, "Keep the sound.");
  await action(0, "Accept").click();
  await saved();
  assert.equal(await lines.first().innerText(), "Dawn broke.");
  assert.equal(await card(1).getByLabel("Decision note").inputValue(), "Keep the sound.");
  await click("#undo");
  await saved();
  assert.equal(await lines.first().innerText(), "First.");
  assert.ok(await action(1, "Accept").isEnabled());
  await click("#redo");
  await saved();
  assert.equal(await lines.first().innerText(), "Dawn broke.");
  assert.ok(await action(1, "Accept").isEnabled());
  if (await find("#panel").isHidden()) await click("#assistant");
  await find("#prompt").fill("What is the theme?");
  await click("#send");
  await find('.document-review [data-change-index="1"] button:disabled').first().waitFor();
  await action(2, "Reject").click();
  await saved();
  await find('.document-review [data-change-index="1"] button:disabled').first().waitFor({ state: "detached" });
  assert.ok(await action(1, "Discuss").isEnabled());
  await find("#log").getByRole("button", { name: "Apply all remaining" }).click();
  await saved();
  await groups.waitFor({ state: "detached" });
  const result = await state();
  assert.deepEqual(result.doc.map((b) => b.text), ["Dawn broke.", "A bell rang.", "Last.", ""]);
  assert.deepEqual(await lines.allTextContents(), result.doc.map((b) => b.text));
  const decisions = result.runs[0].decisions;
  assert.equal(decisions[0].reason, "A stronger start.");
  assert.deepEqual(decisions[2].itemReasons, { 1: "Keep the sound." });
  await click("#history");
  for (const text of ["A stronger start.", "Keep the sound."])
    await find("#timeline").getByText(text, { exact: false }).waitFor({ state: "attached" });
  const review = find("#timeline > details").filter({ hasText: "A stronger start." });
  await review.locator("summary").first().click();
  await click("#undo");
  await saved();
  await review.getByText(/Undo · #2 · r/).waitFor();
  assert.match(await review.innerText(), /1 accepted · 1 rejected · 1 undone/);
  await click("#redo");
  await saved();
  await review.getByText(/Redo · #2 · r/).waitFor();
  assert.match(await review.innerText(), /2 accepted · 1 rejected/);
  await click("#close");
  console.log("PASS review navigation, shared anchor undo/redo, unrelated turn and per-card notes");

  await lines.last().click();
  await page.keyboard.insertText("@now Rewrite section");
  await press("Enter");
  await action(1, "Accept").waitFor();
  for (const i of [0, 1]) {
    await action(i, "Accept").click();
    await saved();
  }
  const record = find(".resolved-command");
  await record.locator("summary").first().click();
  await click("#undo");
  await saved();
  assert.match(await record.innerText(), /1 accepted · 1 undone/);
  assert.match(await record.innerText(), /Undone · replace/);
  await click("#redo");
  await saved();
  assert.match(await record.innerText(), /2 accepted/);
  assert.equal(await find(".change-card").count(), 0);
  console.log("PASS resolved inline review updates in place after partial undo and redo");

  await lines.last().click();
  await page.keyboard.insertText(" ");
  await press("Home");
  await page.keyboard.insertText("@");
  await find(".shortcut-menu").waitFor();
  await page.getByRole("option", { name: /@note/ }).click();
  await page.keyboard.insertText("keep this reminder");
  await press("Enter");
  await saved();
  let spaced = await state();
  assert.equal(spaced.doc.at(-2).kind, "note");
  assert.equal(spaced.doc.at(-2).text, "keep this reminder");
  await lines.last().click();
  await page.keyboard.insertText(" @now Tighten this.");
  await find('.shortcut[data-action="now"]').waitFor();
  await press("Enter");
  await find(".review").waitFor();
  spaced = await state();
  assert.equal(spaced.doc.at(-2).kind, "note");
  assert.equal(spaced.doc.at(-2).text, "@now Tighten this.");
  await find(".review").getByRole("button", { name: "Reject", exact: true }).click();
  await saved();
  console.log("PASS command detection ignores stray leading and trailing whitespace");
}

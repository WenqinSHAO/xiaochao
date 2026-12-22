import { chromium } from "playwright";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const live = process.env.FOLIO_LIVE === "1";
const folder = mkdtempSync(join(tmpdir(), "folio-test-"));
mkdirSync("test-results", { recursive: true });
const browser = await chromium.launch(
  existsSync("/usr/bin/google-chrome") ? { channel: "chrome" } : {},
);
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
page.setDefaultTimeout(live ? 200000 : 5500);
const errors = [];
page.on("pageerror", (err) => {
  errors.push(err);
  console.error(err);
});
const find = (s) => page.locator(s);
const click = (s) => find(s).click();
const press = (key) => page.keyboard.press(key);
const type = (text) => page.keyboard.insertText(text);
const state = () => page.evaluate(() => fetch("/state").then((r) => r.json()));
const saved = () => page.getByText("Saved", { exact: true }).waitFor();
const waitRuns = async (predicate) => {
  for (let i = 0; i < 150; i++) {
    const current = await state();
    if (predicate(current.runs)) return current;
    await page.waitForTimeout(100);
  }
  throw new Error("Timed out waiting for runs");
};
const shot = (name) => page.screenshot({ path: "test-results/" + name + ".png" });
let app;
async function start(demo = true) {
  app = spawn(
    "python3",
    [
      "-m",
      "folio",
      "--port",
      "0",
      "--data",
      folder,
      ...(demo ? ["--demo"] : []),
      ...(live ? [] : ["--test-delay", "1.6"]),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const url = String((await once(app.stdout, "data"))[0]).split("\n")[1];
  assert.equal((await page.request.get(new URL("/", url).href)).status(), 403);
  await page.goto(url);
  await find(".ProseMirror").waitFor();
  await saved();
}
async function stop() {
  app.kill();
  await once(app, "exit");
}
async function previewContext() {
  const prior = await state();
  await click("#preview-context");
  await find("#inspector .model-input").waitFor({ state: "attached" });
  const message = find("#inspector .model-input");
  if (!(await message.isVisible().catch(() => false))) {
    await find("#inspector summary").filter({ hasText: "Raw request" }).click();
  }
  await message.waitFor();
  const context = {
    input: [{ type: "text", text: await find("#inspector .model-input").textContent() }],
    developerInstructions: await find("#inspector .model-instructions").textContent(),
    outputSchema: JSON.parse(await find("#inspector .model-schema").textContent()),
  };
  await press("Escape");
  assert.equal(await find("#panel").isVisible(), true);
  assert.deepEqual(await state(), prior);
  return context;
}
const ask = async (target, inspect = false) => {
  await click(target);
  if (await find("#panel").isHidden()) await click("#assistant");
  await find("#prompt").fill("Shorten the paragraph to one sentence.");
  const preview = inspect ? await previewContext() : null;
  await click("#send");
  await find(".run-progress").last().waitFor();
  if (preview) assert.deepEqual((await state()).runs.at(-1).modelContext, preview);
};
const a = ".ProseMirror [data-kind=p] >> nth=0";
const b = ".ProseMirror [data-kind=p] >> nth=1";
try {
  await start();
  await shot("desktop");
  assert.deepEqual(
    await page.locator(".ProseMirror > [data-block-number]").evaluateAll((items) =>
      items.map((item) => item.getAttribute("data-block-number")),
    ),
    ["1", "2", "3", "4", "5", "6"],
  );
  assert.equal(await page.locator('.ProseMirror > [data-kind="note"][data-block-number]').count(), 0);
  const original = await state();
  const target = '[data-id="' + original.doc[1].id + '"]';
  await ask(a, true);
  await click(b);
  await press("ArrowDown");
  await press("End");
  await type(" 仍在写作。");
  await click("h1");
  await press("End");
  await press("Enter");
  await type("Before sunrise");
  await press("Control+Alt+2");
  await click(b);
  await press("End");
  await shot("working");
  await find(".document-review .change-card").first().waitFor();
  await shot("review");
  await find(".document-review")
    .getByRole("button", { name: "Accept", exact: true })
    .click();
  await find(".document-review").waitFor({ state: "detached" });
  await saved();
  const revised = await state();
  assert.equal(revised.doc[2].id, original.doc[1].id);
  assert.equal(revised.doc[2].text, "A revised crossing.");
  assert.equal(revised.doc[1].kind, "h2");
  assert.match(revised.doc[3].text, /仍在写作。/);
  assert.equal(revised.runs[0].status, "accepted");
  await click("#undo");
  await saved();
  const undone = await state();
  assert.deepEqual(undone.doc[2], original.doc[1]);
  assert.deepEqual(undone.doc[3], revised.doc[3]);
  await stop();
  await start();
  assert.deepEqual(await state(), undone);
  await click("#assistant");
  await click("#log .context-link");
  assert.equal(
    await find("#inspector .model-input").textContent(),
    revised.runs[0].modelContext.input[0].text,
  );
  await click("#inspector button");
  console.log("PASS concurrent typing, heading, change acceptance, undo and restart");
  if (!live) {
    const lockedBefore = (await state()).doc[2].text;
    await ask(a);
    // Selection supplies context. Only an explicit claim or proposal locks it.
    await find(".document-review .change-card").first().waitFor();
    await click(a);
    await press("End");
    await type(" Human edit.");
    assert.match(await find("#error").textContent(), /locked/i);
    assert.equal((await state()).doc[2].text, lockedBefore);
    await find(".document-review .change-card").first().waitFor();
    await page.reload();
    await find(".document-review .change-card").first().waitFor();
    await click(a);
    await press("End");
    await type(" Still blocked.");
    assert.match(await find("#error").textContent(), /locked/i);
    assert.equal((await state()).doc[2].text, lockedBefore);
    await click("#assistant");
    await find("#log")
      .getByRole("button", { name: "Reject all remaining", exact: true })
      .click();
    await saved();
    assert.equal((await state()).runs.at(-1).status, "rejected");
    assert.doesNotMatch((await state()).doc[2].text, /Human edit|Still blocked/);
    await click(a);
    await press("End");
    await type(" Allowed edit.");
    await saved();
    assert.match((await state()).doc[2].text, /Allowed edit\./);
    await ask(a);
    await click(b);
    await press("Home");
    await find(".document-review .change-card").first().waitFor();
    await find(".document-review")
      .getByRole("button", { name: "Accept", exact: true })
      .click();
    await saved();
    await type("Cursor check.");
    await saved();
    assert.match((await state()).doc[3].text, /Cursor check/);
    await click(b);
    await find("#prompt").fill("What can you hear?");
    const preDiscuss = (await state()).rev;
    const discussion = await previewContext();
    const discussionInput = JSON.parse(discussion.input[0].text);
    assert.equal(discussionInput.selection, (await state()).doc[3].text);
    assert.equal(discussionInput.blocks[0].text, "The first ferry");
    const repliesBefore = await find(".reply").count();
    await click("#send");
    await page.waitForFunction(
      (n) => document.querySelectorAll(".reply").length > n,
      repliesBefore,
    );
    await find(".reply").last().waitFor();
    assert.equal((await state()).rev, preDiscuss);
    assert.equal((await state()).runs.at(-1).status, "answered");
    const manuscript = (await state()).doc;
    await find("#prompt").fill("How do I structure an essay?");
    const followUp = JSON.parse((await previewContext()).input[0].text);
    assert.equal(followUp.exchange.at(-1).instruction, "What can you hear?");
    assert.equal(followUp.selection, (await state()).doc[3].text);
    const repliesBeforeFollowUp = await find(".reply").count();
    await click("#send");
    await page.waitForFunction(
      (n) => document.querySelectorAll(".reply").length > n,
      repliesBeforeFollowUp,
    );
    const detached = await state();
    console.log("PASS local preview, saved context after restart and selection context");
    assert.equal(detached.runs.at(-1).prompt, "How do I structure an essay?");
    assert.equal(detached.runs.at(-1).status, "answered");
    assert.equal(detached.rev, preDiscuss);
    assert.deepEqual(detached.doc, manuscript);
    await click(a);
    await press("Home");
    await press("Shift+ArrowRight");
    await press("Delete");
    await saved();
    assert.equal((await state()).doc[2].text.length, manuscript[2].text.length - 1);
    await press("Control+z");
    await saved();
    assert.deepEqual((await state()).doc, manuscript);
    console.log("PASS selection context, recent exchange and manuscript selection deletion");
    await ask(a);
    await page.getByText("Stop", { exact: true }).click();
    await saved();
    assert.equal((await state()).runs.at(-1).status, "cancelled");
    await ask(a);
    await stop();
    await start();
    assert.equal((await state()).runs.at(-1).status, "interrupted");
    await click("#history");
    await find("#timeline details").first().waitFor();
    await shot("history");
    console.log("PASS overlaps before and after results, rejection, cancellation and interruption");
    await stop();
    await start(false);
    await page.setViewportSize({ width: 390, height: 780 });
    await click(".ProseMirror");
    await type("开头 · Beginning");
    await press("Control+Alt+1");
    await press("Enter");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", {
      text: "zhengwen",
      selectionStart: 8,
      selectionEnd: 8,
    });
    await cdp.send("Input.insertText", { text: "正文" });
    await type(" mixed text");
    await press("Enter");
    await type("For my eyes only");
    await press("Control+Alt+n");
    await saved();
    await page.reload();
    await find("[data-kind=note][data-id]").waitFor();
    await shot("mobile");
    assert.deepEqual(
      (await state()).doc.map((b) => b.kind),
      ["h1", "p", "note"],
    );
    assert.equal((await state()).doc[1].text, "正文 mixed text");
    await click("p[data-kind=note]");
    await press("End");
    await press("Enter");
    await page.evaluate(() => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "pasted text\n第二行");
      clipboardData.setData("text/html", "<img src=x onerror=alert(1)>");
      document.activeElement.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    });
    await saved();
    assert.deepEqual(
      (await state()).doc.slice(-2).map((b) => b.text),
      ["pasted text", "第二行"],
    );
    await click("button[data-kind=bullet]");
    await press("Enter");
    await type("List item");
    await saved();
    assert.equal((await state()).doc.at(-1).kind, "bullet");
    console.log("PASS narrow layout, blank start, bilingual input and note reopening");

    // Native edit menu actions bypass Folio's toolbar and shortcut handlers.
    const list = (await state()).doc.at(-1);
    await press("Control+Alt+2");
    const nativeHistory = async (inputType) => {
      await find(".ProseMirror").evaluate((root, inputType) => {
        root.dispatchEvent(
          new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true }),
        );
      }, inputType);
      await saved();
      return page.evaluate(async () => (await (await fetch("/history")).json()).history);
    };
    const afterUndo = await nativeHistory("historyUndo");
    assert.equal(afterUndo[0].action, "Undo");
    assert.deepEqual(afterUndo[0].doc.at(-1), list);
    assert.deepEqual(afterUndo[1].doc.at(-1), { ...list, kind: "h2" });
    const afterRedo = await nativeHistory("historyRedo");
    assert.equal(afterRedo[0].action, "Redo");
    assert.deepEqual(afterRedo[0].doc, afterUndo[1].doc);
    await click(".ProseMirror h2");
    await press("Home");
    await press("Enter");
    await saved();
    const split = (await state()).doc;
    assert.deepEqual(split.at(-1), { ...list, kind: "h2" });
    assert.equal(split.at(-2).text, "");
    assert.notEqual(split.at(-2).id, list.id);
    console.log("PASS native undo/redo attribution and block identity");

    await page.setViewportSize({ width: 1200, height: 800 });
    await click(".ProseMirror h2");
    await press("End");
    await press("Enter");
    const longText = "At six, the river " + "渡".repeat(1800);
    await type(longText);
    await press("End");
    await press("Enter");
    await type("@now Tighten this.");
    await press("Enter");
    await find(".review").waitFor();
    const diffRun = (await state()).runs.at(-1);
    const proposal = diffRun.proposal;
    assert.equal(await find(".review > div").nth(1).textContent(), proposal);
    await click(".review summary:has-text('Compare changes')");
    assert.deepEqual(await find(".review details p").allTextContents(), [
      "Original · " + longText,
      "Suggested · " + proposal,
    ]);
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    await saved();
    assert.equal(
      (await state()).doc.find((b) => b.id === diffRun.target).text,
      proposal,
    );
    console.log("PASS bounded diff preserves both texts and acceptance");

    if (await find("#panel").isVisible()) await click("#close");
    await click(".ProseMirror > p:last-child");
    await press("Control+End");
    await press("Enter");
    await type("@todo Explain the ferry");
    await find(".shortcut").waitFor();
    await press("Enter");
    await saved();
    const firstTask = (await state()).runs.at(-1);
    assert.equal(firstTask.status, "queued");
    assert.equal(firstTask.context.blocks.at(-1).text, proposal);
    assert.equal(firstTask.prompt, "Explain the ferry");
    assert.equal((await state()).doc.at(-1).text, "");
    await type("@now 渡口是什么意思？");
    await press("Enter");
    await find("#elapsed").waitFor();
    const markerStyle = await find(".scope-marker").first().evaluate((node) => {
      const label = getComputedStyle(node, "::after");
      const number = getComputedStyle(node, "::before");
      return [label.content, label.whiteSpace, label.height, number.content, node.dataset.blockNumber];
    });
    assert.equal(markerStyle[0], '"Command context"');
    assert.equal(markerStyle[1], "nowrap");
    assert.equal(markerStyle[2], "17px");
    assert.equal(markerStyle[3], '"' + markerStyle[4] + '"');
    await shot("command-context");
    await type("@now Please wait");
    await press("Enter");
    await saved();
    assert.equal((await state()).runs.at(-1).status, "queued");
    await type("@todo Later too");
    await press("Enter");
    await type("Writing continues.");
    await saved();
    await waitRuns((runs) => runs.at(-2)?.status === "answered" && runs.at(-3)?.status === "answered");
    assert.equal((await state()).runs.at(-2).status, "answered");
    assert.equal((await state()).runs.at(-3).status, "answered");
    assert.equal((await state()).doc.at(-1).text, "Writing continues.");
    assert.equal(await find("#panel").isVisible(), false);
    await click("#todos");
    assert.equal(await find("#tasks .task").count(), 2);
    await stop();
    await start(false);
    assert.equal(await find("#panel").isVisible(), false);
    await click("#todos");
    assert.equal(await find("#tasks .task").count(), 2);
    await page.getByRole("button", { name: "Run all", exact: true }).click();
    const done = await waitRuns((runs) => runs.slice(-4).every((r) => r.status === "answered"));
    const finished = done.runs.slice(-4);
    assert.ok(finished.every((r) => r.status === "answered"));
    assert.equal(finished[0].modelContext.input[0].text, firstTask.modelContext.input[0].text);
    assert.ok(finished[0].events.at(-1).at <= finished[3].events[1].at);
    await find("#elapsed").waitFor({ state: "detached" });
    await click(".ProseMirror > p:last-child");
    await press("End");
    await press("Enter");
    await type("@now literal text");
    await press("Shift+Enter");
    await type("@todo remove me");
    await press("Enter");
    await click("#todos");
    await page.getByRole("button", { name: "Dismiss" }).click();
    await saved();
    const dismissed = await state();
    assert.equal(dismissed.runs.at(-1).status, "dismissed");
    assert.equal(dismissed.doc.at(-3).text, "@now literal text");
    assert.equal(dismissed.doc.at(-2).text, "@todo remove me");
    assert.ok(!dismissed.runs.some((r) => r.prompt === "literal text"));
    await click(".ProseMirror > p:last-child");
    await page.evaluate(() => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "@now pasted example");
      document.activeElement.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    });
    await press("Enter");
    await saved();
    assert.equal((await state()).runs.length, dismissed.runs.length);
    assert.equal((await state()).doc.at(-2).text, "@now pasted example");
    console.log("PASS @now, queued @todo, batch, restart, literal text and dismissal");
    await type("A quiet afternoon.");
    await press("Enter");
    await type("@");
    await find(".shortcut-menu").waitFor();
    assert.equal(await find(".shortcut-menu button").count(), 2);
    await page.waitForFunction(
      () =>
        document.querySelector(".shortcut-menu")?.getBoundingClientRect().bottom <= innerHeight + 1,
    );
    await shot("commands");
    await press("ArrowDown");
    await press("ArrowUp");
    await press("Enter");
    await type("Tighten this.");
    await press("Enter");
    await type("This next line is mine.");
    await find(".review").waitFor();
    await saved();
    const beforeReview = await state();
    assert.equal(beforeReview.runs.at(-1).base.text, "A quiet afternoon.");
    assert.equal(beforeReview.doc.at(-2).text, "@now Tighten this.");
    assert.equal(beforeReview.doc.at(-2).kind, "note");
    assert.equal(await find(".insert-clock").count(), 0);
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    await saved();
    assert.equal((await state()).doc.at(-3).text, beforeReview.runs.at(-1).proposal);
    await click(".ProseMirror > p:last-child");
    await press("End");
    await press("Enter");
    await type("@");
    await page.getByRole("option", { name: /@now/ }).click();
    await type("Add an ending.");
    await press("Enter");
    await type("Continue typing.");
    await find(".review").waitFor();
    assert.equal(await find(".insert-clock").count(), 0);
    await saved();
    assert.equal((await state()).runs.at(-1).status, "ready");
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    await saved();
    const inserted = await state();
    assert.ok(!inserted.runs.at(-1).automatic);
    assert.equal(inserted.runs.at(-1).status, "accepted");
    assert.deepEqual(
      inserted.doc.slice(-3).map((b) => b.text),
      ["@now Add an ending.", inserted.runs.at(-1).proposal, "Continue typing."],
    );
    await press("Control+z");
    await saved();
    assert.equal((await state()).runs.at(-1).undone, true);
    assert.deepEqual(
      (await state()).doc.slice(-2).map((b) => b.text),
      ["@now Add an ending.", "Continue typing."],
    );
    await click(".ProseMirror > p:last-child");
    await press("End");
    await press("Enter");
    await type("@now Write another ending.");
    await press("Enter");
    await find(".review").waitFor();
    assert.equal(await find(".insert-clock").count(), 0);
    await page.reload();
    await find(".review").waitFor();
    assert.equal(await find(".insert-clock").count(), 0);
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    await saved();
    await click(".ProseMirror > p:last-child");
    await type("@todo Revise the opening.");
    await press("Enter");
    await type("@todo What happens next?");
    await press("Enter");
    await saved();
    const waiting = await state();
    const edit = waiting.runs.at(-2);
    assert.equal(edit.prompt, "Revise the opening.");
    assert.equal(edit.target, null);
    assert.ok(edit.context.blocks.length > 1);
    assert.ok(edit.context.blocks.every((b) => b.kind !== "note"));
    await click("#todos");
    await find("#tasks .context-link").first().click();
    const marker = find("#inspector .context-here");
    await marker.waitFor();
    assert.match(await marker.innerText(), /Revise the opening/);
    assert.equal(await find("#inspector .context-block").count(), edit.context.totalBlocks);
    assert.equal(await find("#inspector .context-here + .context-block").count(), 0);
    assert.equal(await find("#inspector .model-input").isVisible(), false);
    assert.doesNotMatch(await find("#inspector").innerText(), /For my eyes only/);
    await shot("context");
    await find("#inspector").getByText("Raw request", { exact: true }).click();
    assert.equal(
      await find("#inspector .model-input").textContent(),
      edit.modelContext.input[0].text,
    );
    await press("Escape");
    await page.getByRole("button", { name: "Run all", exact: true }).click();
    await find(".review").waitFor();
    const paused = await state();
    assert.equal(paused.runs.at(-2).target, waiting.doc[0].id);
    assert.equal(paused.runs.at(-1).status, "queued");
    await click("#locate-command");
    assert.ok(await find(".review").isVisible());
    assert.equal(await find(".insert-clock").count(), 0);
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    const lastNote = find(".note-tools").last();
    await waitRuns((runs) => runs.at(-1)?.status === "answered");
    await lastNote.locator(".resolved-command > summary").click();
    await lastNote.locator(".inline-answer").waitFor();
    const resumed = await state();
    assert.equal(resumed.runs.at(-1).status, "answered");
    assert.deepEqual(resumed.doc, waiting.doc);
    console.log("PASS automatic context, earlier edit target and batch pause for manual review");
    await lastNote.getByText("Reply", { exact: true }).click();
    await lastNote.locator(".follow-up textarea").fill("What did you mean?");
    await lastNote.locator(".follow-up textarea").press("Enter");
    await waitRuns((runs) => runs.at(-1)?.status === "answered" && runs.at(-1).prompt === "What did you mean?");
    await lastNote.locator(".resolved-command > summary").click();
    await lastNote.locator(".follow-up-prompt").waitFor();
    await lastNote.locator(".inline-answer").waitFor();
    assert.equal((await state()).runs.at(-1).context.exchange[0].instruction, "What happens next?");
    assert.equal(await find("#panel").isVisible(), false);
    await shot("inline");
    await lastNote.getByText("Remove", { exact: true }).click();
    await saved();
    assert.equal((await state()).doc.length, resumed.doc.length - 1);
    await click("#undo");
    await saved();
    assert.deepEqual((await state()).doc, resumed.doc);
    await click(".ProseMirror > p:last-child");
    await press("Control+End");
    await type("@todo Write a transition.");
    await press("Enter");
    await saved();
    await lastNote.getByText("Run", { exact: true }).click();
    await find(".review").waitFor();
    assert.equal(await find(".insert-clock").count(), 0);
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    await saved();
    await click(".ProseMirror > p:last-child");
    await press("Control+End");
    await type("@todo Remove this task");
    await press("Enter");
    await saved();
    await lastNote.getByText("Remove", { exact: true }).click();
    await saved();
    assert.equal((await state()).runs.at(-1).status, "dismissed");
    assert.equal(await find("#todos").isVisible(), false);
    await click(".ProseMirror > p:last-child");
    await press("Control+End");
    await type("Add some detail.");
    await press("Control+Alt+n");
    await lastNote.getByText("Propose edit", { exact: true }).click();
    await find(".review").waitFor();
    assert.equal(await find(".insert-clock").count(), 0);
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    await saved();
    await lastNote.locator(".resolved-command > summary").click();
    await lastNote.getByText("Remove", { exact: true }).click();
    await saved();
    assert.ok(!(await state()).doc.some((b) => b.text === "Add some detail."));
    console.log("PASS inline replies, removal, undo, queued and editorial note review");
    await find(".ProseMirror > p[data-id]:not(.resolved)").last().click();
    await press("Control+End");
    await press("Enter");
    await type("@tdodo Test typo");
    await press("Enter");
    await saved();
    assert.equal((await state()).runs.at(-1).status, "queued");
    await page.route("**/change", async (route) => {
      if (route.request().postDataJSON().op === "queue")
        return route.fulfill({ status: 409, json: { error: "Request is closed." } });
      await route.continue();
    });
    await type("@todo Save despite rejection");
    await press("Enter");
    await saved();
    await type("Autosave still works.");
    await saved();
    assert.deepEqual(
      (await state()).doc.slice(-3).map((b) => b.text),
      ["@tdodo Test typo", "@todo Save despite rejection", "Autosave still works."],
    );
    console.log(
      "PASS command menu, retained lines, revision, manual review, undo, typo and save recovery",
    );
    await page.unroute("**/change");
    await press("Enter");
    await page.evaluate(() => {
      const clipboardData = new DataTransfer();
      const lines = Array.from(
        { length: 160 },
        (_, i) => "Line " + i + " " + "A long sentence. ".repeat(i === 80 ? 1 : 7),
      );
      clipboardData.setData("text/plain", lines.join("\n"));
      document.activeElement.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    });
    const middle = find(".ProseMirror > p").filter({ hasText: "Line 80 " });
    await middle.click();
    await press("End");
    await press("Enter");
    await type("@todo Check continuity.");
    await press("Enter");
    await saved();
    const middleRun = (await state()).runs.at(-1);
    assert.equal(middleRun.context.coverage, "partial");
    await find('[data-note="' + middleRun.commandId + '"] .context-link').click();
    await marker.waitFor();
    assert.match(await marker.innerText(), /Check continuity/);
    assert.match(await find(".context-here + .context-block").innerText(), /Line 81 /);
    assert.match(
      await marker.evaluate((node) => node.previousElementSibling.innerText),
      /Line 80 /,
    );
    assert.ok((await find(".context-gap").count()) > 0);
    await shot("context-middle");
    await press("Escape");
    console.log(
      "PASS long draft context shows gaps and the command between its original neighbors",
    );
    writeFileSync(join(folder, "travl_notes.md"), "A crossing.");
    await middle.click();
    await press("End");
    await press("Enter");
    await type("@now Look in travel_notes.md");
    await press("Enter");
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await saved();
    await find(".resolved-command summary")
      .filter({ hasText: /^Cancelled · Look in travel_notes\.md/ })
      .click();
    await page.route("**/state", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      const active = json.runs.at(-1);
      if (active.status === "working") {
        active.responding = true;
        active.activity = "web";
        active.webSearches = [{ query: "crossing times" }];
        active.toolFailures = Array(3).fill({
          tool: "read_artefact",
          error: "Read limit reached. Finish using the available evidence.",
        });
      }
      await route.fulfill({ response, json });
    });
    await find(".resolved-command[open]").getByRole("button", { name: "Retry @now", exact: true }).click();
    await find("#elapsed").waitFor();
    await find(".run-progress").getByText("Searched the web for “crossing times”").waitFor();
    assert.equal(await find(".run-warning").count(), 1);
    assert.doesNotMatch(await find(".run-progress").innerText(), /Responding|tool errors/);
    await shot("agent-progress");
    await page.unrouteAll({ behavior: "wait" });
    await find("#elapsed").waitFor({ state: "detached" });
    const retry = (await state()).runs.at(-1);
    assert.equal(retry.status, "answered");
    assert.equal(retry.context.fileMatch.suggestion, "travl_notes.md");
    console.log("PASS inline retry with a scoped filename suggestion");

    // @note creates a local editorial note without running the agent; Assistant sees it.
    const runsBeforeNote = (await state()).runs.length;
    await find(".ProseMirror > p[data-id]:not(.resolved)").last().click();
    await press("Control+End");
    await press("Enter");
    await type("@");
    await find(".shortcut-menu").waitFor();
    const menuLabels = await find(".shortcut-menu button").allTextContents();
    assert.ok(menuLabels.some((label) => label.includes("@note")));
    assert.ok(!menuLabels.some((label) => label.includes("@todo")));
    await page.getByRole("option", { name: /@note/ }).click();
    await type("Remember to check the citation.");
    await press("Enter");
    await saved();
    const noted = await state();
    assert.equal(noted.runs.length, runsBeforeNote);
    assert.deepEqual(noted.doc.at(-2), {
      ...noted.doc.at(-2),
      kind: "note",
      text: "Remember to check the citation.",
    });
    assert.equal(noted.doc.at(-1).text, "");
    if (await find("#panel").isHidden()) await click("#assistant");
    const repliesBeforeNoteQuestion = await find(".reply").count();
    await find("#prompt").fill("Which note is open?");
    await click("#send");
    await waitRuns(
      (runs) => runs.at(-1)?.status === "answered" && runs.at(-1)?.prompt === "Which note is open?",
    );
    await page.waitForFunction(
      (n) => document.querySelectorAll(".reply").length > n,
      repliesBeforeNoteQuestion,
    );
    const noteQuestion = (await state()).runs.at(-1);
    assert.ok(noteQuestion.context.editorialNotes.some((n) => n.text === "Remember to check the citation."));
    assert.equal(noteQuestion.mode, "document");

    // Assistant can inspect pending work and propose changes elsewhere.
    await find(".ProseMirror > p[data-id]:not(.resolved)").last().click();
    await press("Control+End");
    await type("@now Tighten this.");
    await press("Enter");
    await find(".review").waitFor();
    if (await find("#panel").isHidden()) await click("#assistant");
    await find("#pending-notice").waitFor();
    assert.match(await find("#pending-notice").textContent(), /other paragraphs/i);
    const repliesBeforePending = await find(".reply").count();
    await find("#prompt").fill("What can you hear?");
    await click("#send");
    await waitRuns(
      (runs) => runs.at(-1)?.status === "answered" && runs.at(-1)?.prompt === "What can you hear?",
    );
    await page.waitForFunction(
      (n) => document.querySelectorAll(".reply").length > n,
      repliesBeforePending,
    );
    const pendingQuestion = (await state()).runs.at(-1);
    assert.equal(pendingQuestion.mode, "document");
    assert.deepEqual(pendingQuestion.changes, []);
    assert.ok(pendingQuestion.context.pendingProposals.length);
    await find(".review").getByRole("button", { name: "Reject", exact: true }).click();
    await saved();
    assert.equal(await find("#pending-notice").isHidden(), true);
    console.log("PASS @note editorial context and pending proposal inspection");

    // Markdown formatting toolbar and four heading levels.
    if (await find("#panel").isVisible()) await click("#close");
    await find(".ProseMirror > p[data-id]:not(.resolved)").last().click();
    await press("Control+End");
    await press("Enter");
    await type("Alpha beta gamma delta link.");
    const selectRange = async (start, length) => {
      await press("Home");
      for (let i = 0; i < start; i++) await press("ArrowRight");
      for (let i = 0; i < length; i++) await press("Shift+ArrowRight");
    };
    await selectRange(0, 5);
    await click('button[data-format="strong"]');
    await selectRange(6, 4);
    await click('button[data-format="em"]');
    await selectRange(11, 5);
    await click('button[data-format="strike"]');
    await selectRange(17, 5);
    await click('button[data-format="code"]');
    await selectRange(23, 4);
    page.once("dialog", (dialog) => dialog.accept("https://example.com"));
    await click('button[data-format="link"]');
    await saved();
    const formatted = (await state()).doc.find((b) => b.text.includes("Alpha"));
    assert.equal(
      formatted.text,
      "**Alpha** *beta* ~~gamma~~ `delta` [link](https://example.com).",
    );
    await press("End");
    await press("Enter");
    await type("Deep heading");
    await press("Control+Alt+3");
    await saved();
    assert.equal((await state()).doc.at(-1).kind, "h3");
    await press("Control+Alt+4");
    await saved();
    assert.equal((await state()).doc.at(-1).kind, "h4");
    assert.equal((await state()).doc.at(-1).text, "Deep heading");
    if (await find("#outline").isHidden()) await click("#outline-toggle");
    assert.ok(await find('#outline button[data-level="h4"]').isVisible());
    await click("#outline-toggle");
    await click("#project-options");
    for (const format of ["md", "html"]) {
      const waiting = page.waitForEvent("download");
      await click("#export-" + format);
      const text = readFileSync(await (await waiting).path(), "utf8");
      if (format === "md") {
        assert.ok(text.includes("**Alpha** *beta* ~~gamma~~ `delta` [link](https://example.com)."));
        assert.ok(text.includes("#### Deep heading"));
      } else {
        assert.ok(text.includes("<strong>Alpha</strong>"));
        assert.ok(text.includes("<em>beta</em>"));
        assert.ok(text.includes("<s>gamma</s>"));
        assert.ok(text.includes("<code>delta</code>"));
        assert.ok(text.includes('<a href="https://example.com"'));
        assert.ok(text.includes("<h4"));
      }
    }
    await press("Escape");
    console.log("PASS Markdown formatting toolbar, headings 1-4 and formatted exports");
  }
  assert.deepEqual(errors, []);
} catch (err) {
  console.error(await find("body").innerText());
  await shot("failure");
  throw err;
} finally {
  if (app?.exitCode === null && !app.killed) app.kill();
  await browser.close();
}

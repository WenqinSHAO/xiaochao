import { $, el } from "./ui";

export type ModelContext = {
  developerInstructions: string;
  input: { type: "text"; text: string }[];
  outputSchema: { properties: { operation?: { enum: string[] } } };
};

const dialog = $<HTMLDialogElement>("#inspector");

// The saved snapshot is the prepared input, even if a run failed before delivery.
export async function inspectContext(
  source: ModelContext | Promise<ModelContext>,
  mode: "discuss" | "revise" | "command",
  adapter: string,
  revision?: number,
  lookup?: { number: number; modelContext: ModelContext },
) {
  const body = el("div", "Preparing preview…");
  $("#context-body").replaceChildren(body);
  $("#inspector-title").textContent = revision ? "Saved context · r" + revision : "Context preview";
  dialog.showModal();
  try {
    const context = await source;
    const message = context.input[0].text;
    const input = JSON.parse(message);
    const hasPassage = Object.hasOwn(input, "paragraph");
    const scope = input.blocks
      ? "Command · " + input.blocks.length + " manuscript blocks supplied"
      : context.outputSchema.properties.operation?.enum[0] === "insert"
        ? "Insert · new paragraph"
        : mode === "revise"
          ? "Revise · one block"
          : hasPassage
            ? "Discuss · passage attached"
            : "Discuss · question only";
    body.replaceChildren(el("div", scope, "label"));
    if (lookup) {
      const first = el("details");
      first.append(
        el("summary", "First request · Codex requested block " + lookup.number),
        el("pre", JSON.stringify(lookup.modelContext, null, 2)),
      );
      body.append(first);
    }
    if (adapter === "Test adapter") {
      body.append(el("p", "Test adapter · Simulated request. No model call."));
    }
    body.append(
      el("h3", "User input"),
      el("pre", message, "model-input"),
      el("h3", "Folio instructions"),
      el("pre", context.developerInstructions, "model-instructions"),
    );
    const schema = el("details");
    schema.append(
      el("summary", "Response schema"),
      el("pre", JSON.stringify(context.outputSchema, null, 2)),
    );
    body.append(
      schema,
      el(
        "p",
        "Folio starts a fresh thread with only the input shown here from your document. Codex may add its own instructions and runtime context outside this view.",
        "meta",
      ),
    );
  } catch (error) {
    body.textContent = "Could not load context. " + (error instanceof Error ? error.message : "");
  }
}

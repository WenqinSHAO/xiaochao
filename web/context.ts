import { $, el, button } from "./ui";

export type ModelContext = {
  tools?: unknown[];
  developerInstructions: string;
  input: { type: "text"; text: string }[];
  outputSchema: { properties: { operation?: { enum: string[] } } };
};
export type Read = {
  tool: string;
  arguments: Record<string, unknown>;
  result: Record<string, unknown>;
};
export type Failure = { tool: string; arguments?: Record<string, unknown>; error: string };
export type WebAction = {
  query?: string;
  action?: {
    type: string;
    query?: string;
    queries?: string[];
    url?: string;
    pattern?: string;
  } | null;
};

export function describeRead(step: Pick<Read, "tool" | "arguments">) {
  const { path, query, source, start, number } = step.arguments;
  switch (step.tool) {
    case "manuscript_outline":
      return "Checked the outline from block " + start;
    case "search_manuscript":
      return "Searched the draft for “" + query + "”";
    case "read_passage":
      return "Read the passage around block " + number;
    case "read_source":
      return "Read around excerpt " + source;
    case "read_editorial":
      return "Inspected " + (step.arguments.collection === "editorialNotes" ? "editorial notes" : "pending proposals");
    case "read_decisions":
      return "Checked previous editing decisions";
    case "list_project":
      return "Listed project files";
    case "search_project":
      return "Searched project files for “" + query + "”";
    case "read_image":
      return "Viewed image " + path;
    case "read_artefact":
      return "Read part of " + path;
    case "search_artefact":
      return "Searched " + path + " for “" + query + "”";
    case "web_search":
      return "Searched the web for “" + query + "”";
    case "web_fetch":
      return "Opened " + (step.arguments.url || "a web page");
    default:
      return step.tool;
  }
}
export function describeWeb(search: WebAction) {
  const action = search.action;
  if (action?.url) {
    let source = action.url;
    try {
      source = new URL(source).hostname;
    } catch {
      /* Keep the returned label. */
    }
    if (action.type === "findInPage" && action.pattern)
      return "Looked for “" + action.pattern + "” on " + source;
    return "Opened a page on " + source;
  }
  const query = action?.query || action?.queries?.[0] || search.query;
  return query ? "Searched the web for “" + query + "”" : "Checked a web source";
}
export function describeFailure(failure: Failure) {
  if (/^(Read limit|Reading budget) reached/.test(failure.error))
    return "Folio reached its local reading limit and skipped further reads.";
  if (failure.error.startsWith("Invalid read request"))
    return "Folio couldn’t supply the requested passage or file.";
  return failure.error;
}
export type Lookup = {
  modelContext: ModelContext;
  request: { operation: string; target: string; text: string };
};
type Passage = {
  kind: string;
  n: number;
  text: string;
  partial?: boolean;
  offset?: number;
  length?: number;
};
type Snapshot = {
  instruction: string;
  coverage?: "whole" | "partial";
  blocks: Passage[];
  totalBlocks?: number;
  afterBlock: number;
  title?: number;
  sectionPath: number[];
  outline?: Passage[];
  headingCount?: number;
  exchange?: { instruction: string; answer: string }[];
  request?: string;
  sources?: { title: string; text: string; note: string; header?: string }[];
  todo?: string;
  navigation?: {
    operation: string;
    start: number;
    query?: string;
    supplied?: number[];
    results?: { n: number; preview: string }[];
    next?: number;
  }[];
};
const dialog = $<HTMLDialogElement>("#inspector");

function raw(context: ModelContext, label: string) {
  const section = el("details");
  section.append(
    el("summary", label),
    el("h3", "User input"),
    el("pre", context.input[0].text, "model-input"),
    el("h3", "Folio instructions"),
    el("pre", context.developerInstructions, "model-instructions"),
    el("h3", "Response schema"),
    el("pre", JSON.stringify(context.outputSchema, null, 2), "model-schema"),
  );
  return section;
}

function manuscript(body: HTMLElement, input: Snapshot) {
  const { blocks, afterBlock, totalBlocks } = input;
  const marker = el("div", "", "context-here");

  const position = !blocks.some((b) => b.kind !== "here")
    ? "No manuscript text"
    : !afterBlock
      ? "Before block 1"
      : afterBlock === totalBlocks
        ? "End of draft"
        : "After block " + afterBlock;
  const heading = el("div", "", "context-location");
  const count = totalBlocks + (totalBlocks === 1 ? " block" : " blocks");
  const coverage =
    totalBlocks === undefined
      ? "Saved excerpts"
      : input.coverage === "whole"
        ? "Whole draft · " + count
        : "Excerpts from " + count;
  marker.append(
    el(
      "div",
      "Command here · " +
        position +
        (totalBlocks && afterBlock > 0 && afterBlock < totalBlocks ? " of " + totalBlocks : ""),
      "label",
    ),
    el("div", input.instruction),
  );
  heading.append(
    el("strong", coverage),
    button(position + " ↓", () => marker.scrollIntoView({ block: "center" })),
  );
  body.append(heading);
  const path = input.sectionPath.map((n) => blocks.find((b) => b.n === n)?.text || "Block " + n);
  if (path.length) body.append(el("div", path.join("  ›  "), "context-path"));
  if (input.sources?.length) {
    const sources = el("details", "", "source-evidence");
    sources.setAttribute("open", "");
    sources.append(
      el(
        "summary",
        input.sources.length + " source excerpt" + (input.sources.length === 1 ? "" : "s"),
      ),
    );
    input.sources.forEach((p, i) => {
      const row = el("div");
      row.append(el("strong", i + 1 + " · " + p.title), el("blockquote", p.text));
      if (p.header) row.append(el("small", "Table header · " + p.header));
      if (p.note) row.append(el("p", "Note · " + p.note));
      sources.append(row);
    });
    body.append(sources);
    marker.append(button("See source excerpts", () => sources.scrollIntoView({ block: "center" })));
  }
  if (input.todo) body.append(el("p", "Saved task · " + input.todo));
  if (input.request) body.append(el("p", input.request));
  if (input.exchange?.length) {
    const thread = el("details");
    thread.append(el("summary", "Earlier replies · " + input.exchange.length));
    for (const pair of input.exchange)
      thread.append(el("strong", pair.instruction), el("p", pair.answer));
    body.append(thread);
  }
  if (input.outline?.length) {
    const outline = el("details");
    outline.append(
      el(
        "summary",
        "Outline · " + input.outline.length + " of " + input.headingCount + " headings",
      ),
    );
    for (const h of input.outline) outline.append(el("div", h.n + " · " + h.text));
    body.append(outline);
  }
  const added = new Set<number>();
  for (const step of input.navigation || []) {
    const d = el("details");
    const label =
      step.operation === "search"
        ? "Search for “" + step.query + "”"
        : (step.operation === "outline" ? "Outline from block " : "Read around block ") +
          step.start;
    d.append(el("summary", label));
    if (step.supplied) {
      step.supplied.forEach((n) => added.add(n));
      d.append(
        el(
          "p",
          step.supplied.length
            ? "Loaded blocks " + step.supplied.join(", ")
            : "No additional blocks.",
        ),
      );
    }
    for (const hit of step.results || []) d.append(el("p", hit.n + " · " + hit.preview));
    if (step.results?.length === 0) d.append(el("p", "No matches."));
    if (step.next) d.append(el("small", "More results from block " + step.next));
    body.append(d);
  }

  const page = el("div", "", "context-page");
  let next = 1;
  function gap(end: number) {
    if (end < next) return;
    page.append(
      el(
        "div",
        (next === end ? "Block " + end : "Blocks " + next + "–" + end) + " omitted",
        "context-gap",
      ),
    );
    next = end + 1;
  }
  for (const b of blocks) {
    if (b.kind === "here") {
      gap(afterBlock);
      page.append(marker);
      continue;
    }
    gap(b.n - 1);
    const row = el("div", "", "context-block");
    row.dataset.kind = b.kind;
    const kind =
      b.n === input.title
        ? "Title"
        : (
            { h1: "Heading", h2: "Section", h3: "Subheading", h4: "Heading 4", bullet: "Bullet", number: "List item" } as Record<
              string,
              string
            >
          )[b.kind];
    const label = [
      b.n,
      kind,
      added.has(b.n) ? "Additional read" : "",
      b.partial
        ? "Excerpt · characters " +
          (b.offset! + 1) +
          "–" +
          (b.offset! + b.text.length) +
          " of " +
          b.length +
          " · read only"
        : "",
    ];
    row.append(el("small", label.filter(Boolean).join(" · ")), el("div", b.text));
    page.append(row);
    next = b.n + 1;
  }
  if (totalBlocks !== undefined) gap(totalBlocks);
  body.append(page);
  // Keep the command in view for long snapshots without scrolling the editor.
  requestAnimationFrame(() => {
    if (
      marker.isConnected &&
      dialog.open &&
      marker.getBoundingClientRect().bottom > dialog.getBoundingClientRect().bottom
    )
      dialog.scrollTop +=
        marker.getBoundingClientRect().top -
        dialog.getBoundingClientRect().top -
        dialog.clientHeight / 2;
  });
}

// Render only the saved input. Never reconstruct old requests from the live draft.
export async function inspectContext(
  source: ModelContext | Promise<ModelContext>,
  mode: "discuss" | "revise" | "command" | "document" | "discussion",
  adapter: string,
  revision?: number,
  lookup?: { number: number; modelContext: ModelContext },
  lookups: Lookup[] = [],
  reads: Read[] = [],
  evidence: number[] = [],
  failures: Failure[] = [],
  searches: WebAction[] = [],
) {
  const body = el("div", "Preparing preview…");
  $("#context-body").replaceChildren(body);
  $("#inspector-title").textContent = revision ? "Saved context · r" + revision : "Context preview";
  dialog.showModal();
  dialog.scrollTop = 0;
  try {
    const context = await source;
    const message = context.input[0].text;
    const input = JSON.parse(message);
    body.replaceChildren();
    if (input.lockedBlocks?.length)
      body.append(el("p", "Read-only targets · " + input.lockedBlocks.join(", ")));
    if (typeof input.selection === "string" && input.selection.trim()) {
      const selected = el("div", "", "context-selection");
      selected.append(el("strong", "Highlighted selection"), el("blockquote", input.selection));
      body.append(selected);
    }
    if (input.editorialNotesCount)
      body.append(el("p", input.editorialNotesCount + " notes available on request"));
    if (input.pendingProposalsCount)
      body.append(el("p", input.pendingProposalsCount + " pending proposals available on request"));
    if (input.pendingProposals?.length) {
      const section = el("details");
      section.append(el("summary", "Pending proposals · " + input.pendingProposals.length));
      for (const proposal of input.pendingProposals) {
        section.append(el("strong", proposal.request));
        for (const change of proposal.changes)
          section.append(el("p", [change.status, change.operation, change.target, change.proposed].filter((v) => v != null).join(" · ")));
      }
      body.append(section);
    }
    if (input.editorialNotes?.length) {
      const notes = el("details");
      notes.append(el("summary", "Shared notes and tasks · " + input.editorialNotes.length));
      for (const note of input.editorialNotes)
        notes.append(
          el("p", "After block " + note.afterBlock + " · " + note.status + " · " + note.text),
        );
      body.append(notes);
    }
    if (mode === "document") {
      body.append(
        el("p", "Document review · " + input.totalBlocks + " public blocks"),
        raw(context, "Raw request"),
      );
    } else if (Array.isArray(input.blocks)) {
      if (!input.coverage) {
        // Legacy command inputs stored numbers without a total or an inline marker.
        const items = input.blocks.map((b: { number: number; kind: string; text: string }) => ({
          n: b.number,
          kind: b.kind,
          text: b.text,
        }));
        const at = items.filter((b: Passage) => b.n <= input.afterBlock).length;
        items.splice(at, 0, { kind: "here" });
        manuscript(body, { ...input, blocks: items, sectionPath: [] });
      } else manuscript(body, input);
      if (lookup)
        body.append(
          raw(lookup.modelContext, "First request · " + adapter + " requested block " + lookup.number),
        );
      for (const [i, step] of lookups.entries()) {
        body.append(
          raw(step.modelContext, "Raw request " + (i + 1) + " · " + step.request.operation),
        );
      }
      body.append(raw(context, lookups.length ? "Raw final request" : "Raw request"));
    } else {
      const scope =
        context.outputSchema.properties.operation?.enum[0] === "insert"
          ? "Insert · new paragraph"
          : mode === "discussion"
            ? "Discuss suggestion · wording follow-up"
            : mode === "revise"
              ? "Revise · one block"
              : input.totalBlocks !== undefined
              ? "Discuss · manuscript access"
              : Object.hasOwn(input, "paragraph")
                ? "Discuss · passage attached"
                : "Discuss · question only";
      body.append(el("div", scope, "label"));
      const schema = el("details");
      schema.append(
        el("summary", "Response schema"),
        el("pre", JSON.stringify(context.outputSchema, null, 2)),
      );
      body.append(
        el("h3", "User input"),
        el("pre", message, "model-input"),
        el("h3", "Folio instructions"),
        el("pre", context.developerInstructions, "model-instructions"),
        schema,
      );
    }
    if (context.tools?.length) {
      const row = el("details");
      row.append(el("summary", "Tools supplied by Folio · " + context.tools.length),
        el("pre", JSON.stringify(context.tools, null, 2)));
      body.append(row);
    }
    if (failures.length) {
      const row = el("details");
      row.append(el("summary", "Unsuccessful requests · " + failures.length));
      for (const failure of failures)
        row.append(el("p", describeFailure(failure)), el("pre", JSON.stringify(failure, null, 2)));
      body.append(row);
    }
    if (input.fileMatch)
      body.append(
        el("p", "Suggested file · " + input.fileMatch.missing + " → " + input.fileMatch.suggestion),
      );
    if (searches.length) {
      const row = el("details");
      row.append(el("summary", adapter + " web activity · " + searches.length));
      for (const search of searches)
        row.append(el("p", describeWeb(search)), el("pre", JSON.stringify(search, null, 2)));
      body.append(row);
    }
    if (reads.length) body.append(el("h3", "Additional reads · " + reads.length));
    for (const step of reads) {
      const row = el("details");
      const summary = describeRead(step);
      row.append(
        el("summary", summary),
        el("pre", JSON.stringify({ tool: step.tool, arguments: step.arguments }, null, 2)),
        el("pre", JSON.stringify(step.result, null, 2)),
      );
      if (step.result.changedSinceRead)
        row.prepend(el("strong", "Source changed since an earlier read"));
      body.append(row);
    }
    if (evidence.length)
      body.append(el("p", "Manuscript blocks cited by " + adapter + " · " + evidence.join(", ")));
    if (adapter === "Test adapter")
      body.append(el("p", "Test adapter · Simulated request. No model call."));
    body.append(
      el(
        "p",
        "A live backend may add its own context and instructions outside this view.",
        "meta",
      ),
    );
  } catch (error) {
    body.textContent = "Could not load context. " + (error instanceof Error ? error.message : "");
  }
}

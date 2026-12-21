import { Schema, Node, Fragment, Slice, Mark } from "prosemirror-model";
import { EditorState, Plugin, Transaction, Command, TextSelection } from "prosemirror-state";
import { EditorView, Decoration, DecorationSet } from "prosemirror-view";
import { Step, StepResult } from "prosemirror-transform";
import { baseKeymap, chainCommands, splitBlockAs, toggleMark } from "prosemirror-commands";
import { keymap } from "prosemirror-keymap";
import {
  history,
  undo,
  redo,
  closeHistory,
  undoDepth,
  redoDepth,
  isHistoryTransaction,
} from "prosemirror-history";
import { $, el, button } from "./ui";
import { safeHref, serializeInline, parseInline, isPictureMarkdown, type InlineToken } from "./inline";

export type Block = { kind: string; id: string; text: string };
export type Edit = {
  operation: "replace" | "insert" | "delete";
  number: number | string;
  base: Block | null;
  after: Block | null;
};
export type Shortcut = {
  kind: "now" | "note" | "todo";
  commandId: string;
  instruction: string;
};
// A no-op step travels with the edit through ProseMirror undo and redo. An
// ordinary transaction's metadata would be lost when history inverts it.
class DecisionStep extends Step {
  constructor(readonly runId: string, readonly revision: number) { super(); }
  apply(doc: Node) { return StepResult.ok(doc); }
  invert() { return this; }
  map() { return this; }
  toJSON() { return { stepType: "folioDecision", runId: this.runId, revision: this.revision }; }
}
export function parseShortcut(line: string, commandId: string): Shortcut | null {
  const match = /^@(now|todo|tdodo|note)(?:\s+(.+))?$/i.exec(line.trimEnd());
  if (!match) return null;
  const word = match[1].toLowerCase();
  return {
    kind: word === "now" ? "now" : word === "note" ? "note" : "todo",
    instruction: match[2]?.trim() || "",
    commandId,
  };
}
const uuid = () => crypto.randomUUID();
const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    block: {
      content: "inline*",
      attrs: { id: { default: null }, kind: { default: "p" } },
      toDOM(n) {
        const k = n.attrs.kind;
        const tag = ["h1", "h2", "h3", "h4"].includes(k) ? k : "p";
        return [tag, { "data-kind": k, "data-id": n.attrs.id }, 0];
      },
    },
    text: { group: "inline" },
  },
  marks: {
    strong: { toDOM: () => ["strong", 0] },
    em: { toDOM: () => ["em", 0] },
    strike: { toDOM: () => ["s", 0] },
    code: { toDOM: () => ["code", 0] },
    link: {
      attrs: { href: { default: "" } },
      inclusive: false,
      toDOM(mark) {
        const href = safeHref(mark.attrs.href);
        return href
          ? ["a", { href, rel: "noopener noreferrer", target: "_blank" }, 0]
          : ["span", { "data-link": mark.attrs.href }, 0];
      },
    },
  },
});
function inlineNodes(text: string) {
  if (!text) return [];
  if (isPictureMarkdown(text)) return [schema.text(text)];
  return parseInline(text).map((token) => {
    const marks: Mark[] = [];
    if (token.bold) marks.push(schema.marks.strong.create());
    if (token.italic) marks.push(schema.marks.em.create());
    if (token.strike) marks.push(schema.marks.strike.create());
    if (token.code) marks.push(schema.marks.code.create());
    if (token.href) marks.push(schema.marks.link.create({ href: token.href }));
    return schema.text(token.text, marks);
  });
}
// Preserve the exact source of unchanged blocks, including legacy plain text.
// ProseMirror nodes are immutable, so typing creates a fresh cache key.
const sources = new WeakMap<Node, string>();
function make(b: Block) {
  const node = schema.node("block", { id: b.id, kind: b.kind }, inlineNodes(b.text));
  sources.set(node, b.text);
  return node;
}
export function serializeBlock(node: Node) {
  const source = sources.get(node);
  if (source !== undefined) return source;
  if (node.attrs.kind === "p" && isPictureMarkdown(node.textContent)) return node.textContent;
  const tokens: InlineToken[] = [];
  node.forEach((child) => {
    const marks = new Set(child.marks.map((mark) => mark.type.name));
    const link = child.marks.find((mark) => mark.type.name === "link");
    tokens.push({
      text: child.text || "",
      bold: marks.has("strong"),
      italic: marks.has("em"),
      strike: marks.has("strike"),
      code: marks.has("code"),
      href: link?.attrs.href,
    });
  });
  const text = serializeInline(tokens);
  sources.set(node, text);
  return text;
}
function blocks(doc: Node) {
  const out: Block[] = [];
  doc.forEach((n) => out.push({ kind: n.attrs.kind, id: n.attrs.id, text: serializeBlock(n) }));
  return out;
}

function lockedTouched(before: Node, after: Node, locked: Set<string>) {
  if (!locked.size) return false;
  const present = new Map<string, Node>();
  after.forEach((node) => {
    present.set(node.attrs.id, node);
  });
  let touched = false;
  before.forEach((node) => {
    if (!locked.has(node.attrs.id)) return;
    const now = present.get(node.attrs.id);
    if (!now?.eq(node)) touched = true;
  });
  return touched;
}

export function editor(
  initial: Block[],
  ui: {
    change: (action: string, decisionId?: string, decisionRevision?: number) => void;
    flush: () => void;
    select: () => void;
    linkedNote: (id: string) => boolean;
    shortcut: (command: Shortcut) => void;
    shortcutHint: (command: Shortcut) => string;
    shortcutBlocked: (command: Shortcut) => string;
    locked: (exclude?: string) => Set<string>;
    lockedBlocked: () => void;
    decorations: (doc: Node) => Decoration[];
  },
) {
  let view: EditorView;
  const current = () => view.state.selection.$from.parent.attrs;
  const refresh = () => view.dispatch(view.state.tr.setMeta("addToHistory", false));
  const get = (state = view.state, edits?: Edit[]) =>
    blocks(edits ? editTransaction(state, edits).doc : state.doc);
  function format(kind: string) {
    const tr = view.state.tr;
    const { from, to } = tr.selection;
    tr.doc.nodesBetween(from, to, (n, pos) => {
      if (n.isBlock && n.attrs.kind !== kind) tr.setNodeAttribute(pos, "kind", kind);
    });
    view.dispatch(closeHistory(tr));
    view.focus();
    return true;
  }
  function toggle(kind: string) {
    return format(current().kind === kind ? "p" : kind);
  }
  // Only a freshly edited paragraph can become a command. Loading, pasting,
  // accepting a suggestion or replaying undo history never arms a shortcut.
  let typedBlock: string | null = null;
  const choices = [
    ["@now", "Do this now"],
    ["@note", "Save as editorial note"],
  ];
  let menuIndex = 0,
    dismissed = false;
  function commandLine(s: EditorState) {
    const { $from, empty } = s.selection;
    const node = $from.parent;
    if (!empty ||
        node.attrs.id !== typedBlock ||
        (node.attrs.kind !== "p" && !(node.attrs.kind === "note" && ui.linkedNote(node.attrs.id))) ||
        node.textContent.slice($from.parentOffset).trim())
      return "";
    return node.textContent.trim();
  }
  function options(s: EditorState) {
    const line = commandLine(s).toLowerCase();
    if (!line || dismissed || !line.startsWith("@")) return [];
    return choices.filter(([name]) => name.startsWith(line));
  }
  function choose(s: EditorState, index: number) {
    const option = options(s)[index];
    if (!option || view.composing) return false;
    const { $from } = s.selection;
    view.dispatch(s.tr.insertText(option[0] + " ", $from.start(), $from.end()).scrollIntoView());
    view.focus();
    return true;
  }
  const moveOption =
    (direction: number): Command =>
    (s) => {
      const count = options(s).length;
      if (!count || view.composing) return false;
      menuIndex = (menuIndex + direction + count) % count;
      refresh();
      return true;
    };
  function shortcut(s: EditorState): Shortcut | null {
    return parseShortcut(commandLine(s), s.selection.$from.parent.attrs.id);
  }
  const submitShortcut: Command = (s, dispatch) => {
    if (view.composing) return false;
    if (options(s).length) return choose(s, menuIndex);
    const command = shortcut(s);
    if (!command) return false;
    if (!dispatch || ui.shortcutBlocked(command)) return true;
    const { $from } = s.selection;
    if (command.kind === "note") {
      const instruction = command.instruction;
      if (!instruction) return true;
      const start = $from.start();
      const tr = closeHistory(s.tr);
      tr.insertText(instruction, start, $from.end());
      tr.setNodeAttribute($from.before(), "kind", "note");
      tr.split(start + instruction.length, 1,
               [{ type: schema.nodes.block, attrs: { kind: "p", id: uuid() } }]);
      typedBlock = null;
      dispatch(tr.scrollIntoView());
      view.dispatch(closeHistory(view.state.tr));
      return true;
    }
    if ($from.parent.attrs.kind === "note") {
      typedBlock = null;
      refresh();
      ui.shortcut(command);
      return true;
    }
    // Keep the command as a private note. The next paragraph belongs to the writer.
    const line = commandLine(s);
    const start = $from.start();
    const tr = closeHistory(s.tr);
    if (line !== $from.parent.textContent) tr.insertText(line, start, $from.end());
    tr.setNodeAttribute($from.before(), "kind", "note");
    tr.split(start + line.length, 1, [{ type: schema.nodes.block, attrs: { kind: "p", id: uuid() } }]);
    dispatch(tr.scrollIntoView());
    view.dispatch(closeHistory(view.state.tr));
    ui.shortcut(command);
    return true;
  };
  const enter: Command = (s, dispatch) => {
    const b = s.selection.$from.parent;
    if (!b.textContent && b.attrs.kind !== "p") return format("p");
    return splitBlockAs((n, atEnd) => ({
      type: schema.nodes.block,
      attrs: {
        id: uuid(),
        kind: atEnd && !["bullet", "number"].includes(n.attrs.kind) ? "p" : n.attrs.kind,
      },
    }))(s, (tr) => {
      // Enter at the start inserts a new block ABOVE the existing paragraph.
      const { $from, empty } = s.selection;
      if (empty && !$from.parentOffset && b.textContent) {
        const original = tr.selection.$from.before();
        tr.setNodeMarkup($from.before(), undefined, { id: uuid(), kind: "p" });
        tr.setNodeAttribute(original, "id", b.attrs.id);
      }
      dispatch?.(tr);
    });
  };
  const normalize = new Plugin({
    appendTransaction(transactions, _, state) {
      if (!transactions.some((tr) => tr.docChanged)) return;
      const seen = new Set<string>();
      const tr = state.tr;
      state.doc.forEach((n, pos) => {
        let id = n.attrs.id;
        if (!id || seen.has(id)) {
          id = uuid();
          tr.setNodeAttribute(pos, "id", id);
        }
        seen.add(id);
      });
      return tr.docChanged ? tr : undefined;
    },
  });
  const select = $<HTMLSelectElement>("#type select");
  const outline = $("#outline");
  const outlineToggle = $("#outline-toggle");
  let lastOutline = "";
  function updateOutline() {
    if (outline.hidden) return;
    const headings: Block[] = [];
    let active = "";
    const cursor = view.state.selection.$from.index(0);
    view.state.doc.forEach((node, _, index) => {
      const { id, kind } = node.attrs;
      if (!["h1", "h2", "h3", "h4"].includes(kind)) return;
      headings.push({ id, kind, text: node.textContent });
      if (index <= cursor) active = id;
    });
    const key = JSON.stringify(headings);
    if (key !== lastOutline) {
      lastOutline = key;
      outline.replaceChildren();
      if (!headings.length)
        outline.append(
          el("p", "Choose a heading level in the editor to add a section.", "side-empty"),
        );
      for (const h of headings) {
        const link = button(h.text.trim() || "Untitled section", () => jump(h.id));
        link.dataset.level = h.kind;
        link.dataset.block = h.id;
        outline.append(link);
      }
    }
    for (const item of outline.querySelectorAll("button")) {
      const current = item.dataset.block === active;
      if (current && item.getAttribute("aria-current") !== "location")
        item.scrollIntoView({ block: "nearest" });
      item.setAttribute("aria-current", current ? "location" : "false");
    }
  }
  function showOutline(show: boolean) {
    outline.hidden = !show;
    outlineToggle.setAttribute("aria-expanded", String(show));
    updateOutline();
  }
  function applyLink(): boolean {
    if (view.state.selection.empty) return true;
    const { from, to } = view.state.selection;
    let existing = "";
    view.state.doc.nodesBetween(from, to, (node) => {
      if (node.isText) {
        const link = schema.marks.link.isInSet(node.marks);
        if (link && !existing) existing = link.attrs.href;
      }
    });
    const input = window.prompt("Link URL", existing);
    if (input === null) return true;
    const href = input.trim() ? safeHref(input) : "";
    if (input.trim() && !href) {
      window.alert("Use an http://, https://, mailto: or # link.");
      return true;
    }
    const tr = closeHistory(view.state.tr);
    if (href) tr.addMark(from, to, schema.marks.link.create({ href }));
    else tr.removeMark(from, to, schema.marks.link);
    view.dispatch(tr);
    view.dispatch(closeHistory(view.state.tr));
    view.focus();
    return true;
  }
  function toolbar() {
    updateOutline();
    select.value = current().kind || "p";
    $<HTMLButtonElement>("#undo").disabled = !undoDepth(view.state);
    $<HTMLButtonElement>("#redo").disabled = !redoDepth(view.state);
    document
      .querySelectorAll<HTMLElement>("button[data-kind]")
      .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.kind === current().kind)));
    const marks = new Set(
      (view.state.storedMarks || view.state.selection.$from.marks()).map((mark) => mark.type.name),
    );
    document
      .querySelectorAll<HTMLElement>("button[data-format]")
      .forEach((b) => {
        const key = b.dataset.format === "link" ? "link" : b.dataset.format;
        b.setAttribute("aria-pressed", String(marks.has(key || "")));
      });
    if (view.state.selection.empty && view.state.storedMarks) {
      // Stored marks are reflected above until the next input.
    }
    ui.select();
  }
  view = new EditorView($("#editor"), {
    state: EditorState.create({
      doc: schema.node("doc", null, initial.map(make)),
      plugins: [
        normalize,
        history(),
        keymap({
          "Mod-z": undo,
          "Mod-Shift-z": redo,
          "Mod-y": redo,
          "Mod-Alt-n": () => toggle("note"),
          "Mod-Alt-1": () => format("h1"),
          "Mod-Alt-2": () => format("h2"),
          "Mod-Alt-3": () => format("h3"),
          "Mod-Alt-4": () => format("h4"),
          "Mod-Alt-0": () => format("p"),
          "Mod-b": toggleMark(schema.marks.strong),
          "Mod-i": toggleMark(schema.marks.em),
          "Mod-Shift-x": toggleMark(schema.marks.strike),
          "Mod-e": toggleMark(schema.marks.code),
          "Mod-k": () => applyLink(),
          // A trailing noneditable note widget can confuse native End navigation.
          "Mod-End": (s, dispatch) => {
            dispatch?.(s.tr.setSelection(TextSelection.atEnd(s.doc)).scrollIntoView());
            return true;
          },
          ArrowDown: moveOption(1),
          ArrowUp: moveOption(-1),
          Tab: (s) => choose(s, menuIndex),
          Escape: (s) => {
            if (!options(s).length) return false;
            dismissed = true;
            refresh();
            return true;
          },
          Enter: chainCommands(submitShortcut, enter),
          "Shift-Enter": enter,
          Backspace: (s) =>
            s.selection.empty && !s.selection.$from.parentOffset && current().kind !== "p"
              ? format("p")
              : false,
        }),
        keymap(baseKeymap),
      ],
    }),
    attributes: {
      "aria-label": "Document",
      role: "textbox",
      "aria-multiline": "true",
      spellcheck: "true",
    },
    handlePaste(v, event) {
      const text = event.clipboardData?.getData("text/plain");
      if (!text) return true;
      const lines = text.replace(/\r\n?/g, "\n").split("\n");
      const nodes = lines.map((text) => make({ kind: "p", id: uuid(), text }));
      v.dispatch(
        v.state.tr
          .replaceSelection(new Slice(Fragment.from(nodes), 1, 1))
          .setMeta("paste", true)
          .scrollIntoView(),
      );
      return true;
    },
    handleDrop: () => true,
    decorations(s) {
      const deco = ui.decorations(s.doc);
      const command = shortcut(s),
        menu = options(s);
      if (command || menu.length) {
        const { $from } = s.selection;
        const hint = menu.length
          ? ""
          : command
            ? ui.shortcutBlocked(command) || ui.shortcutHint(command)
            : "";
        deco.push(
          Decoration.node($from.before(), $from.after(), {
            class: "shortcut",
            "data-hint": hint,
            "data-action": command?.kind || "menu",
          }),
        );
        if (menu.length) {
          deco.push(
            Decoration.widget(
              $from.after(),
              () => {
                const list = el("div", "", "shortcut-menu");
                list.setAttribute("role", "listbox");
                list.setAttribute("aria-label", "Agent commands");
                menu.forEach(([name, label], i) => {
                  const item = button("", () => choose(view.state, i));
                  item.setAttribute("role", "option");
                  item.setAttribute("aria-selected", String(menuIndex === i));
                  item.onmousedown = (e) => e.preventDefault();
                  item.append(el("strong", name), el("span", label));
                  list.append(item);
                });
                // Native scrolling follows the caret, which may leave the menu offscreen.
                requestAnimationFrame(() => {
                  if (list.isConnected) list.scrollIntoView({ block: "nearest" });
                });
                return list;
              },
              {
                key: "commands:" + menuIndex + ":" + commandLine(s),
                side: -1,
                stopEvent: () => true,
                ignoreSelection: true,
              },
            ),
          );
        }
      }
      let number = 0, blockNumber = 0;
      s.doc.forEach((b, pos) => {
        const attrs: Record<string, string> = {};
        if (b.attrs.kind === "number") attrs["data-number"] = String(++number);
        else number = 0;
        // Focus keeps ordinary notes quiet until the selection reaches them.
        if (b.attrs.kind === "note" && pos < s.selection.to && pos + b.nodeSize > s.selection.from)
          attrs["data-selected"] = "true";
        if (b.attrs.kind !== "note" && b.textContent.trim())
          attrs["data-block-number"] = String(++blockNumber);
        if (Object.keys(attrs).length)
          deco.push(Decoration.node(pos, pos + b.nodeSize, attrs));
      });
      if (
        s.doc.childCount === 1 &&
        !s.doc.firstChild!.textContent &&
        s.doc.firstChild!.attrs.kind === "p"
      )
        deco.push(
          Decoration.node(0, s.doc.content.size, {
            class: "empty",
            "data-placeholder": "Start writing…",
          }),
        );
      return DecorationSet.create(s.doc, deco);
    },
    dispatchTransaction(tr: Transaction) {
      const previous = view.state;
      const next = previous.apply(tr);
      const decision = tr.steps.find((s) => s instanceof DecisionStep);
      if (tr.docChanged && lockedTouched(previous.doc, next.doc, ui.locked(decision?.runId))) {
        ui.lockedBlocked();
        toolbar();
        return;
      }
      if (tr.docChanged) {
        menuIndex = 0;
        dismissed = false;
        const node = next.selection.$from.parent;
        typedBlock =
          !isHistoryTransaction(tr) &&
          !tr.getMeta("paste") &&
          !tr.getMeta("action") &&
          node.textContent.trimStart().startsWith("@") &&
          node.textContent !== previous.selection.$from.parent.textContent
            ? node.attrs.id
            : null;
      }
      let action = tr.getMeta("action") || "Edited";
      // Browser beforeinput, shortcuts and toolbar actions all pass through here.
      if (isHistoryTransaction(tr)) {
        ui.flush();
        action = redoDepth(next) > redoDepth(previous) ? "Undo" : "Redo";
      }
      view.updateState(next);
      if (tr.docChanged) ui.change(action, decision?.runId, decision?.revision);
      toolbar();
    },
  });
  function selectionContext() {
    const state = view.state;
    const { from, to } = state.selection;
    if (from === to) {
      const node = state.selection.$from.parent;
      if (node.attrs?.id && node.attrs.kind && node.attrs.kind !== "note" && node.textContent.trim())
        return { blockId: node.attrs.id as string, text: node.textContent.slice(0, 12000) };
      return { blockId: null, text: "" };
    }
    const text = state.doc.textBetween(from, to, "\n", "\n");
    if (!text.trim()) return { blockId: null, text: "" };
    const ids: string[] = [];
    state.doc.forEach((node, pos) => {
      if (pos + node.nodeSize > from && pos < to && node.attrs.kind !== "note")
        ids.push(node.attrs.id as string);
    });
    return { blockId: ids.length === 1 ? ids[0] : null, text: text.slice(0, 12000) };
  }

  function locate(id: string, doc = view.state.doc) {
    let pos = -1;
    doc.forEach((n, p) => {
      if (n.attrs.id === id) pos = p;
    });
    return pos;
  }
  function insertAfter(
    id: string,
    newId: string,
    text: string,
    kind: "p" | "note" = "p",
    action = kind === "note" ? "Edited" : "Accepted",
  ) {
    const pos = locate(id);
    if (pos < 0 || locate(newId) >= 0) throw Error("Invalid insertion point");
    const tr = closeHistory(view.state.tr);
    tr.insert(pos + tr.doc.nodeAt(pos)!.nodeSize, make({ id: newId, kind, text }));
    view.dispatch(tr.setMeta("action", action));
    view.dispatch(closeHistory(view.state.tr));
  }
  function editTransaction(state: EditorState, changes: Edit[]) {
    const tr = closeHistory(state.tr);
    const groups = new Map<number, Edit[]>();
    for (const c of changes) {
      const pos = c.base ? locate(c.base.id, state.doc) : -1;
      if (c.base && pos < 0) throw Error("Target missing");
      const list = groups.get(pos) || [];
      list.push(c);
      groups.set(pos, list);
    }
    // Merge a leading insertion with a first-block deletion. Otherwise deleting the
    // last remaining block makes ProseMirror synthesize a paragraph the server lacks.
    const first = groups.get(0);
    const prefix = groups.get(-1);
    const prepend = prefix && first?.some((c) => c.operation === "delete");
    if (prepend) groups.delete(-1);
    // Work backwards so all original offsets remain valid. One history step, even for an outline.
    for (const [pos, list] of [...groups].sort(([a], [b]) => b - a)) {
      const old = pos < 0 ? null : tr.doc.nodeAt(pos)!;
      const change = list.find((c) => c.operation !== "insert");
      const content = list.filter((c) => c.operation === "insert").map((c) => make(c.after!));
      if (change?.after) content.unshift(make(change.after));
      if (pos === 0 && prepend) content.unshift(...prefix!.map((c) => make(c.after!)));
      const end = old ? pos + old.nodeSize : 0;
      tr.replaceWith(change ? pos : end, end, content);
    }
    return tr;
  }
  function applyEdits(changes: Edit[], runId: string, revision: number) {
    const tr = editTransaction(view.state, changes);
    view.dispatch(tr.step(new DecisionStep(runId, revision)).setMeta("action", "Accepted"));
    if (!view.state.doc.eq(tr.doc)) throw Error("The editor could not show the saved edit.");
    view.dispatch(closeHistory(view.state.tr));
  }
  function removeNote(id: string) {
    const pos = locate(id);
    const doc = view.state.doc;
    const node = pos < 0 ? null : doc.nodeAt(pos);
    if (!node || node.attrs.kind !== "note") return;
    const tr = closeHistory(view.state.tr);
    if (doc.childCount === 1)
      tr.replaceWith(pos, pos + node.nodeSize, make({ kind: "p", id: uuid(), text: "" }));
    else tr.delete(pos, pos + node.nodeSize);
    view.dispatch(tr);
    view.dispatch(closeHistory(view.state.tr));
    view.focus();
  }
  function jump(id: string, end = false) {
    const p = locate(id);
    if (p < 0) return;
    const tr = view.state.tr;
    const offset = end ? tr.doc.nodeAt(p)!.content.size : 0;
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, p + 1 + offset)));
    (view.nodeDOM(p) as HTMLElement)?.scrollIntoView({ block: "center" });
    view.focus();
  }
  select.onchange = () => format(select.value);
  $("#tools").onmousedown = (e) => {
    if ((e.target as Element).closest("button")) e.preventDefault();
  };
  for (const [selector, command] of [
    ["#undo", undo],
    ["#redo", redo],
  ] as const) {
    $(selector).onclick = () => {
      command(view.state, view.dispatch);
      view.focus();
    };
  }
  document
    .querySelectorAll<HTMLElement>("button[data-kind]")
    .forEach((b) => (b.onclick = () => toggle(b.dataset.kind!)));
  document.querySelectorAll<HTMLElement>("button[data-format]").forEach((b) => {
    b.onclick = () => {
      const format = b.dataset.format!;
      if (format === "link") applyLink();
      else if (format === "strong") toggleMark(schema.marks.strong)(view.state, view.dispatch);
      else if (format === "em") toggleMark(schema.marks.em)(view.state, view.dispatch);
      else if (format === "strike") toggleMark(schema.marks.strike)(view.state, view.dispatch);
      else if (format === "code") toggleMark(schema.marks.code)(view.state, view.dispatch);
      view.dispatch(closeHistory(view.state.tr));
      view.focus();
    };
  });
  view.dom.addEventListener("click", (event) => {
    if ((event.target as Element).closest("a")) event.preventDefault();
  });
  return {
    get,
    current,
    selectionContext,
    refresh,
    applyEdits,
    insertAfter,
    removeNote,
    jump,
    showOutline,
    toolbar,
    view,
  };
}

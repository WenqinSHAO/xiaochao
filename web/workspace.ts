import { marked } from "marked";
import DOMPurify from "dompurify";
import { $, el, button } from "./ui";
import type { Block } from "./editor";

export type Pin = {
  id: string;
  source: string;
  title: string;
  text: string;
  start: number;
  end: number;
  note: string;
};
type Item = { path: string; version: string; kind: string; title: string };
type DiskFile = Item & { bytes: number; canOpen: boolean };
type Annotation = {
  id: string;
  quote: string;
  comment: string;
  status: string;
  digest: string;
  start: number;
  end: number;
};
type Source = Item & {
  annotations?: Annotation[];
  digest?: string;
  id: string;
  related: string[];
  body?: string;
  raw: string;
  url: string;
  rows?: string[][];
};
type Library = { root: string; items: DiskFile[]; pins: Pin[]; source?: Source };
type Selection = Pick<Pin, "source" | "start" | "end" | "text"> & { body?: string };
type SourceTask = {
  undone?: boolean;
  commandId?: string;
  status: string;
  sources?: Pin[];
};
export type Attachment = { selection: Selection } | { pins: string[] };
const label: Record<string, string> = {
  text: "Text",
  markdown: "Markdown",
  csv: "CSV",
  tsv: "TSV",
  link: "Web link",
};
const size = (text: string) => Array.from(text).length;
function fileType(item: DiskFile) {
  const suffix = item.title.match(/\.([^./]{1,12})$/)?.[1];
  return label[item.kind] || suffix?.toUpperCase() || "File";
}

function external(a: HTMLAnchorElement) {
  if (!/^https?:\/\//i.test(a.getAttribute("href") || "")) a.removeAttribute("href");
  else {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.referrerPolicy = "no-referrer";
  }
}

// The immutable text projection is also the coordinate system for selections.
// Only rendered text becomes evidence. Images, scripts, styles and embeds stay out.
function markdown(raw: string) {
  const frag = DOMPurify.sanitize(marked.parse(raw, { async: false }), {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "p",
      "ul",
      "ol",
      "li",
      "blockquote",
      "pre",
      "code",
      "strong",
      "em",
      "del",
      "a",
      "br",
      "hr",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
    ],
    ALLOWED_ATTR: ["href"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  if (!frag) throw Error("This Markdown could not be displayed.");
  frag.querySelectorAll("a").forEach(external);
  frag.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
  frag.querySelectorAll("tr").forEach((row) => {
    [...row.children].forEach((cell, i) => {
      if (i) cell.before("\t");
    });
  });
  return frag;
}
function readingCopy(source: Source) {
  const root = $("#source-body");
  root.replaceChildren();
  if (source.kind === "markdown") root.append(markdown(source.raw));
  else if (source.rows) {
    const table = el("table");
    source.rows.forEach((row, i) => {
      const tr = el("tr");
      row.forEach((cell, j) => {
        if (j) tr.append("\t");
        tr.append(el(i ? "td" : "th", cell));
      });
      if (i) table.append("\n");
      table.append(tr);
    });
    root.append(table);
  }
  // Old snapshots must remain selectable even if a renderer changes.
  if (source.body === undefined) source.body = root.textContent || "";
  else if (root.textContent !== source.body) root.textContent = source.body;
}
function highlight(pin: Pick<Pin, "start" | "end">, note?: string) {
  const root = $("#source-body");
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walk.nextNode()) nodes.push(walk.currentNode as Text);
  let pos = 0;
  for (const node of nodes) {
    const chars = Array.from(node.data);
    const start = Math.max(0, pin.start - pos),
      end = Math.min(chars.length, pin.end - pos);
    pos += chars.length;
    if (start >= end) continue;
    const mark = el("mark", chars.slice(start, end).join(""));
    if (note) {
      mark.dataset.comment = note;
      mark.title = "Go to comment";
    }
    node.replaceWith(chars.slice(0, start).join(""), mark, chars.slice(end).join(""));
  }
  if (!note) root.querySelector("mark:not([data-comment])")?.scrollIntoView({ block: "center" });
}

export function workspace(ui: {
  request: (path: string, data: object) => Promise<any>;
  showLibrary: (open: boolean) => void;
  comment: (refs: Attachment, prefix: string) => void;
  jump: (id: string) => void;
}) {
  const panel = $("#workspace"),
    list = $("#source-list"),
    reader = $("#reader"),
    sourcePicker = $<HTMLSelectElement>("#sources"),
    files = $<HTMLInputElement>("#source-file"),
    sourceBody = $("#source-body");
  let active: Source | undefined, selection: Selection | undefined;
  let items: DiskFile[] = [],
    pins: Pin[] = [];
  const collapsed = new Set<string>();
  let comments: { id: string; text: string; refs: Pin[]; status?: string }[] = [];
  let loaded = false,
    marks = "",
    rows = "";
  const positions = new Map<string, number>();
  const compact = matchMedia("(max-width: 1159px)");
  const overlay = () => compact.matches;
  const error = (message = "") => {
    $("#source-error").textContent = message;
    $("#source-error").hidden = !message;
  };
  const problem = (e: unknown) => error(e instanceof Error ? e.message : String(e));
  $("#project-root").onclick = () => {
    error();
    void ui.request("/library", { op: "show_folder", path: "" }).catch(problem);
  };
  function fileDetails(item: DiskFile, message = "") {
    const dialog = $<HTMLDialogElement>("#file-options");
    const launch = $<HTMLButtonElement>("#file-open");
    const folder = $<HTMLButtonElement>("#file-folder");
    $("#file-title").textContent = item.title;
    $("#file-info").textContent = fileType(item) + " · " + item.bytes.toLocaleString() + " bytes";
    $("#file-path").textContent = $("#project-root").textContent + "/" + item.path;
    $("#file-message").textContent = item.canOpen ? message : "Inspect this file in its containing folder.";
    launch.hidden = !item.canOpen;
    async function desktop(op: string) {
      launch.disabled = folder.disabled = true;
      try {
        await ui.request("/library", { op, path: item.path, version: item.version });
        dialog.close();
      } catch (e) {
        $("#file-message").textContent = (e as Error).message;
      } finally {
        launch.disabled = folder.disabled = false;
      }
    }
    launch.onclick = () => void desktop("open_external");
    folder.onclick = () => void desktop("show_folder");
    dialog.showModal();
  }
  function show(open = true) {
    panel.hidden = !open;
    ui.showLibrary(open);
    $("#library-toggle").setAttribute("aria-expanded", String(open));
  }
  const close = () => show(false);
  $("#library-toggle").onclick = () => {
    show(!!panel.hidden);
    if (!panel.hidden && reader.hidden) list.focus();
    if (!panel.hidden) void load({ op: "list" }).catch(problem);
  };
  $("#workspace-close").onclick = close;
  $("#refresh-files").onclick = () => void load({ op: "list" }).catch(problem);
  let scanning = false;
  window.setInterval(async () => {
    if (!loaded || scanning || panel.hidden || document.hidden) return;
    scanning = true;
    const previous = items;
    try {
      const { items: next, warnings } = await ui.request("/library", { op: "tree" });
      const warning = $("#annotation-warning");
      warning.hidden = !warnings.length;
      warning.textContent = warnings.length
        ? "Saved in Folio. File annotation pending · " + warnings[0]
        : "";
      if (previous === items && JSON.stringify(next) !== JSON.stringify(items)) {
        items = next;
        render();
      }
    } catch (e) {
      problem(e);
    } finally {
      scanning = false;
    }
  }, 2000);
  function diskStatus() {
    const status = $("#disk-status");
    status.replaceChildren();
    const file = items.find((item) => item.path === active?.path);
    status.hidden = !active || (!!file && file.version === active.version);
    if (status.hidden || !active) return;
    // A Folio annotation changes the file timestamp without changing its source text.
    if (file && active.version) {
      const shown = active;
      void ui
        .request("/library", { op: "read", path: file.path })
        .then(({ source }) => {
          if (active === shown && source.id === shown.id && source.version === file.version) {
            shown.version = source.version;
            status.hidden = true;
            status.replaceChildren();
          }
        })
        .catch(problem);
    }
    status.append(
      el("small", file ? "Showing an earlier version." : "File no longer in the project."),
    );
    if (file) status.append(button("Open latest", () => open(file.path)));
  }

  function update(doc: Block[], links: Map<string, Pin[]>, runs: SourceTask[]) {
    const tasks = new Map(runs.filter((r) => r.commandId).map((r) => [r.commandId, r]));
    comments = [];
    for (const block of doc) {
      if (block.kind !== "note") continue;
      const task = tasks.get(block.id);
      const refs = links.get(block.id) || task?.sources;
      if (refs)
        comments.push({
          id: block.id,
          text: block.text,
          refs,
          status: task?.undone ? "undone" : task?.status,
        });
    }
    showComments();
  }
  function jump(id: string) {
    if (matchMedia("(max-width: 740px)").matches) close();
    ui.jump(id);
  }
  function showComments(focus?: Pin) {
    const section = $<HTMLDetailsElement>("#source-comments");
    const relevant = comments.filter((c) =>
      c.refs.some((ref) => ref.source === active?.id || active?.related.includes(ref.source)),
    );
    const portable = active?.annotations || [];
    const count = relevant.length + portable.length;
    section.hidden = !count;
    const ids = relevant.map((c) => c.id).join(",");
    if (active && (marks !== ids || focus)) {
      marks = ids;
      const top = reader.scrollTop;
      readingCopy(active);
      if (portable.length) {
        const chars = Array.from(active.body || "");
        for (const [i, entry] of portable.entries()) {
          if (
            entry.digest === active.digest &&
            entry.start >= 0 &&
            entry.end <= chars.length &&
            chars.slice(entry.start, entry.end).join("") === entry.quote
          )
            highlight(entry, "file:" + i);
        }
      }
      for (const c of relevant)
        for (const ref of c.refs) if (ref.source === active.id) highlight(ref, c.id);
      reader.scrollTop = top;
      if (focus) highlight(focus);
    }
    const key = JSON.stringify([active?.id, relevant.map((c) => [c.id, c.text, c.status])]);
    if (key === rows) return;
    rows = key;
    section.querySelector("summary")!.textContent =
      count + (count === 1 ? " comment" : " comments");
    const box = $("#comment-list");
    box.replaceChildren();
    for (const entry of portable) {
      const card = el("div", "", "file-comment");
      card.append(
        el(
          "small",
          (entry.digest === active?.digest ? "From file" : "Other version") + " · " + entry.status,
        ),
        el("blockquote", entry.quote),
        el("div", entry.comment),
      );
      box.append(card);
    }
    for (const c of relevant) {
      const here = c.refs.some((ref) => ref.source === active?.id);
      const old = here ? undefined : c.refs.find((ref) => active?.related.includes(ref.source));
      const row = button("", () => {
        if (old) open(old.source, old);
        jump(c.id);
      });
      row.append(
        el("small", (old ? "Other version · " : "") + (c.status || "Editorial note")),
        el("span", c.text || "Write a comment…"),
      );
      box.append(row);
    }
  }
  sourceBody.onclick = (event) => {
    const mark = (event.target as Element).closest<HTMLElement>("mark[data-comment]");
    const key = mark?.dataset.comment;
    if (!key || !getSelection()?.isCollapsed || mark?.closest("a")) return;
    if (key.startsWith("file:")) {
      $<HTMLDetailsElement>("#source-comments").open = true;
      document
        .querySelectorAll(".file-comment")
        [Number(key.slice(5))]?.scrollIntoView({ block: "nearest" });
    } else jump(key);
  };
  function clearSelection() {
    selection = undefined;
    $("#pin-bar").hidden = true;
  }
  function view(next: "read" | "list") {
    clearSelection();
    reader.hidden = next !== "read";
    $("#library").classList.toggle("reading", next === "read");
    sourcePicker.hidden = $("#browse").hidden = reader.hidden;
    sourcePicker.value = active?.path || "";
    markCurrentFile();
    diskStatus();
  }
  function markCurrentFile() {
    for (const file of list.querySelectorAll("button"))
      file.setAttribute("aria-current", String(!reader.hidden && file.title === active?.path));
  }
  function showSource(s: Source, pin?: Pin) {
    if (active) positions.set(active.id, reader.scrollTop);
    active = s;
    marks = "-";
    rows = "";
    view("read");
    const heading = $("#source-heading");
    heading.replaceChildren(el("strong", s.title));
    heading.append(button("File options", () => {
      const current = items.find((file) => file.path === s.path);
      if (current) fileDetails(current);
      else error("This file is no longer in the project.");
    }));
    if (s.url) {
      const a = document.createElement("a");
      a.href = s.url;
      external(a);
      a.textContent = "Open webpage ↗";
      heading.append(a);
    }
    showComments(pin);
    if (!pin) reader.scrollTop = positions.get(s.id) || 0;
  }
  function render() {
    list.replaceChildren();
    sourcePicker.replaceChildren(new Option("All artefacts", ""));
    function entry(parent: HTMLElement, name: string, path: string, type: string) {
      sourcePicker.append(new Option(path, path));
      const b = button("", () => open(path));
      b.title = path;
      b.append(el("span", name), el("small", type));
      parent.append(b);
    }
    const dirs = new Map<string, HTMLElement>([["", list]]);
    for (const item of items) {
      const segments = item.path.split("/");
      let prefix = "";
      for (const name of segments.slice(0, -1)) {
        const parent = dirs.get(prefix)!;
        prefix += name + "/";
        if (!dirs.has(prefix)) {
          const key = prefix;
          const folder = document.createElement("details");
          folder.open = !collapsed.has(key);
          folder.ontoggle = () => {
            if (folder.open) collapsed.delete(key);
            else collapsed.add(key);
          };
          folder.append(el("summary", name));
          parent.append(folder);
          dirs.set(key, folder);
        }
      }
      entry(dirs.get(prefix)!, item.title, item.path, fileType(item));
    }
    if (!items.length)
      list.append(
        el(
          "p",
          "Import text or paste a link. For other file types, open the project folder above and add files there.",
          "side-empty",
        ),
      );
    if (!reader.hidden && active) sourcePicker.value = active.path;
    markCurrentFile();
    diskStatus();
    $("#source-compose").hidden = !pins.length;
    $("#pin-count").textContent = pins.length + " pinned excerpt" + (pins.length === 1 ? "" : "s");
    const tray = $("#pinned");
    tray.replaceChildren();
    for (const p of pins) {
      const row = el("div", "", "pin-row");
      const source = button("", () => open(p.source, p));
      source.append(el("strong", p.title), el("span", p.text));
      if (p.note) source.append(el("small", p.note));
      const remove = button("×", () => void load({ op: "unpin", id: p.id }).catch(problem));
      remove.setAttribute("aria-label", "Unpin " + p.title);
      row.append(source, remove);
      tray.append(row);
    }
  }
  async function load(data: object, pin?: Pin) {
    const result: Library = await ui.request("/library", data);
    loaded = true;
    error();
    $("#project-root").textContent = result.root;
    $("#project-root").title = "Open project folder · " + result.root;
    items = result.items;
    pins = result.pins;
    render();
    if (result.source) showSource(result.source, pin);
  }
  function open(id: string, pin?: Pin) {
    show();
    if (pin) void load({ op: "open", id }, pin).catch(problem);
    else if (id) {
      const item = items.find((file) => file.path === id);
      if (item?.kind === "file") {
        sourcePicker.value = active?.path || "";
        fileDetails(item);
        return;
      }
      void load({ op: "read", path: id }).catch((e) => {
        sourcePicker.value = active?.path || "";
        if (item) fileDetails(item, e.message);
        else problem(e);
      });
    }
    else {
      if (active) positions.set(active.id, reader.scrollTop);
      active = undefined;
      view("list");
      showComments();
      list.focus();
      void load({ op: "list" }).catch(problem);
    }
  }
  sourcePicker.onchange = () => open(sourcePicker.value);
  $("#browse").onclick = () => open("");
  $("#import-files").onclick = () => files.click();
  async function importFiles(input: File[]) {
    for (const file of input) {
      try {
        if (file.size > 2000000) throw Error("Use a text file up to 2 MB.");
        const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
        const ext = file.name.split(".").pop()?.toLowerCase();
        const kind =
          ext === "csv" || ext === "tsv"
            ? ext
            : ext === "md" || ext === "markdown"
              ? "markdown"
              : "text";
        await add(file.name, kind, text);
      } catch (e) {
        problem(e);
        return;
      }
    }
    if (input.length > 1) open("");
  }
  files.onchange = () => {
    void importFiles(Array.from(files.files || []));
    files.value = "";
  };
  panel.ondragover = (e) => {
    if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
  };
  panel.ondrop = (e) => {
    e.preventDefault();
    if (e.dataTransfer?.files.length) void importFiles(Array.from(e.dataTransfer.files));
  };
  function titleOf(text: string) {
    return (
      text
        .trim()
        .replace(/^#+\s*/, "")
        .split(/[\r\n]/)[0]
        .slice(0, 100) || "Untitled"
    );
  }
  panel.onpaste = (e) => {
    const text = e.clipboardData?.getData("text/plain")?.trim();
    if (!text) return;
    e.preventDefault();
    const [first, ...rest] = text.split(/\r?\n/);
    const url = /^https?:\/\/\S+$/i.test(first) ? first : "";
    void add(titleOf(text), url ? "link" : "markdown", url ? rest.join("\n") : text, url).catch(
      problem,
    );
  };
  async function add(title: string, type: string, raw: string, url = "") {
    await load({ op: "add", title, kind: type, raw, url });
  }

  function selected() {
    const sel = getSelection();
    if (!active || reader.hidden || !sel?.rangeCount || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (!sourceBody.contains(range.commonAncestorContainer)) return;
    const text = range.toString();
    if (!text.trim()) return;
    const prefix = range.cloneRange();
    prefix.selectNodeContents(sourceBody);
    prefix.setEnd(range.startContainer, range.startOffset);
    const start = size(prefix.toString());
    selection = {
      source: active.id,
      start,
      end: start + size(text),
      text,
      body: active.kind === "markdown" ? active.body : undefined,
    };
    $("#selection-size").textContent = size(text) + " characters selected";
    $("#pin-bar").hidden = false;
  }
  // Wait for pointer-up before making room for the selection actions. Changing the
  // reader's height mid-drag can move the selection under the pointer.
  let dragging = false;
  sourceBody.onpointerdown = () => {
    dragging = true;
    clearSelection();
  };
  document.addEventListener("pointerup", () => {
    if (!dragging) return;
    dragging = false;
    requestAnimationFrame(selected);
  });
  document.addEventListener("pointercancel", () => {
    dragging = false;
  });
  sourceBody.onkeydown = (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      getSelection()?.selectAllChildren(sourceBody);
    }
  };
  document.addEventListener("selectionchange", () => {
    const node = getSelection()?.anchorNode;
    if (!dragging && !panel.hidden && node && sourceBody.contains(node)) selected();
  });
  const pinButton = $<HTMLButtonElement>("#pin");
  pinButton.onclick = async () => {
    if (!selection) return;
    const pin = selection;
    pinButton.disabled = true;
    try {
      await load({ op: "pin", ...pin });
      if (selection === pin) clearSelection();
      $<HTMLDetailsElement>("#pin-details").open = true;
    } catch (e) {
      problem(e);
    } finally {
      pinButton.disabled = false;
    }
  };
  function comment(refs: Attachment, prefix = "") {
    if ("selection" in refs && size(refs.selection.text) > 24000)
      return error("Select up to 24,000 characters.");
    clearSelection();
    if (matchMedia("(max-width: 740px)").matches) close();
    ui.comment(refs, prefix);
  }
  for (const [id, prefix] of [
    ["comment", ""],
    ["source-now", "@now "],
  ])
    $("#" + id).onclick = () => {
      if (selection) comment({ selection }, prefix);
    };
  $("#use-pins").onclick = () => comment({ pins: pins.map((p) => p.id) });
  return { update, close, overlay, open, visible: () => !panel.hidden };
}

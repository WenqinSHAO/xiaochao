import { image, picture } from "./media";
import type { Block } from "./editor";
import { $, button, el, icon } from "./ui";
import { parseInline, plainText, safeHref } from "./inline";

export type Project = { name: string; token: string; root: string };
type Shelf = "recent" | "pinned" | "archived";
type Choice = {
  name: string;
  title: string;
  shelf: Shelf;
  edited: number | null;
  headings: Block[];
};

function inlineContent(text: string) {
  const fragment = document.createDocumentFragment();
  for (const token of parseInline(text)) {
    let node: Node = document.createTextNode(token.text);
    if (token.code) {
      const code = document.createElement("code");
      code.textContent = token.text;
      node = code;
    }
    if (token.strike) {
      const strike = document.createElement("s");
      strike.append(node);
      node = strike;
    }
    if (token.italic) {
      const em = document.createElement("em");
      em.append(node);
      node = em;
    }
    if (token.bold) {
      const strong = document.createElement("strong");
      strong.append(node);
      node = strong;
    }
    if (token.href) {
      const link = document.createElement("a");
      link.href = safeHref(token.href) || "#";
      link.rel = "noopener noreferrer";
      link.append(node);
      node = link;
    }
    fragment.append(node);
  }
  return fragment;
}

async function download(
  doc: Block[],
  html: boolean,
  request: (path: string, data: object) => Promise<any>,
) {
  const blocks = doc.filter(
    (b) =>
      ["h1", "h2", "h3", "h4", "p", "number", "bullet"].includes(b.kind) &&
      b.text.trim(),
  );
  const title = plainText(
    blocks.find((b) => b.kind === "h1")?.text || "Manuscript",
  );
  const article = document.createElement("article");
  const lines: string[] = [];
  let list: HTMLElement | null = null;
  for (const { kind, text } of blocks) {
    const ref = kind === "p" && picture(text);
    if (ref) {
      list = null;
      if (html) article.append(await image(ref.path, ref.alt, request));
      if (lines.length) lines.push("");
      lines.push(text);
      continue;
    }
    const tag = kind === "bullet" ? "ul" : kind === "number" ? "ol" : "";
    if (!tag) list = null;
    else if (!list || (list as HTMLElement).localName !== tag) {
      list = document.createElement(tag);
      article.append(list);
    }
    const node = document.createElement(tag ? "li" : kind);
    node.append(inlineContent(text));
    (list ?? article).append(node);
    const prefix = /^h[1-4]$/.test(kind)
      ? "#".repeat(Number(kind[1])) + " "
      : kind === "bullet"
        ? "- "
        : kind === "number"
          ? list!.childElementCount + ". "
          : "";
    const literal = text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/^([#+-])/, "\\$1")
      .replace(/^(\d+)([.)]) /, "$1\\$2 ");
    if (lines.length && (!list || list.childElementCount === 1)) lines.push("");
    lines.push(prefix + literal);
  }
  const heading = document.createElement("title");
  heading.textContent = title;
  const content = html
    ? '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      heading.outerHTML +
      "<style>img{max-width:100%}article{max-width:42em;margin:4em auto;padding:0 1em;font:18px/1.65 Georgia,serif;overflow-wrap:anywhere}</style></head><body>" +
      article.outerHTML +
      "</body></html>"
    : lines.join("\n") + "\n";
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([content], {
      type: html ? "text/html;charset=utf-8" : "text/markdown;charset=utf-8",
    }),
  );
  a.download =
    title.slice(0, 80).replace(/[\\/:*?"<>|]/g, "-") + (html ? ".html" : ".md");
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

export function projects(
  active: Project,
  request: (path: string, data: object) => Promise<any>,
  doc: () => Block[],
  prepare: () => Promise<void>,
  jump: (id: string) => void,
) {
  const dialog = $<HTMLDialogElement>("#project-picker");
  const input = $<HTMLInputElement>("#project-name");
  const search = $<HTMLInputElement>("#project-search");
  const list = $("#project-list");
  const error = $("#project-error");
  const options = $<HTMLDialogElement>("#project-options-dialog");
  $("#active-folder").textContent = active.root;
  $("#active-project").textContent =
    active.name || active.root.split("/").pop() || "Current project";
  $("#project-options").onclick = () => {
    $("#export-error").textContent = "";
    options.showModal();
  };
  for (const html of [false, true]) {
    $(html ? "#export-html" : "#export-md").onclick = () =>
      download(doc(), html, request).catch((e) => {
        $("#export-error").textContent = e.message;
      });
  }
  let choices: Choice[] = [];
  let archive = false;
  let busy = false;
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  async function perform(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    error.textContent = "";
    dialog.inert = true;
    try {
      await action();
    } catch (e) {
      error.textContent = (e as Error).message;
    } finally {
      busy = false;
      dialog.inert = false;
    }
  }
  async function open(name: string, create = false, heading?: string) {
    if (!create && name === active.name) {
      dialog.close();
      if (heading) jump(heading);
      return;
    }
    await prepare();
    const next: Project = await request("/projects", {
      op: create ? "create" : "open",
      name,
    });
    if (heading) history.replaceState({ project: next.token, heading }, "");
    location.reload();
  }
  function organize(project: Choice, shelf: Shelf) {
    void perform(async () => {
      await request("/projects", { op: "organize", name: project.name, shelf });
      project.shelf = shelf;
      render();
    });
  }
  const date = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  function render() {
    const term = search.value.trim().toLocaleLowerCase();
    const matches = (text: string) => text.toLocaleLowerCase().includes(term);
    list.replaceChildren();
    $("#archive").setAttribute("aria-pressed", String(archive));
    $("#archive").textContent = archive ? "All active" : "Archive";
    const shelves: Shelf[] = archive ? ["archived"] : ["pinned", "recent"];
    for (const shelf of shelves) {
      const group = el("section");
      for (const item of choices) {
        if (item.shelf !== shelf) continue;
        const { name, title, headings, edited } = item;
        const heading = term
          ? headings.find((h) => matches(h.text))
          : undefined;
        if (!matches(title) && !heading) continue;
        const current = name === active.name;
        const row = el("div", "", "project-row");
        const go = button(
          "",
          () => void perform(() => open(name, false, heading?.id)),
        );
        go.className = "project-open";
        if (current) go.setAttribute("aria-current", "true");
        const label = el("span");
        const first = headings.find((h) => h.kind === "h1");
        const section = heading || headings.at(-1);
        const description = [...new Set([first?.text, section?.text])].filter(
          (text): text is string => !!text && text !== title,
        );
        label.append(el("strong", title + (current ? " · Open" : "")));
        if (description.length)
          label.append(el("small", description.join("  /  ")));
        go.append(
          label,
          el(
            "small",
            edited ? date.format(edited * 1000) : "Preview unavailable",
          ),
        );
        row.append(go);
        function action(text: string, target: Shelf, glyph?: string) {
          const control = button(glyph ? "" : text, () =>
            organize(item, target),
          );
          control.title = text;
          control.setAttribute("aria-label", text + " " + title);
          if (glyph) control.append(icon(glyph));
          row.append(control);
        }
        if (archive) action("Restore", "recent");
        else {
          const pinned = shelf === "pinned";
          action(pinned ? "Unpin" : "Pin", pinned ? "recent" : "pinned", "pin");
          action("Archive", "archived", "archive");
        }
        group.append(row);
      }
      if (group.childElementCount) {
        group.prepend(
          el(
            "h3",
            {
              pinned: "Pinned",
              recent: "Recently edited",
              archived: "Archived",
            }[shelf],
          ),
        );
        list.append(group);
      }
    }
    if (!list.childElementCount)
      list.textContent = term
        ? "No matching projects."
        : archive
          ? "No archived projects."
          : "No active projects.";
  }
  search.oninput = render;
  search.onkeydown = (event) => {
    if (event.key === "Enter" && !event.isComposing)
      list.querySelector<HTMLButtonElement>(".project-open")?.click();
  };
  $("#archive").onclick = () => {
    archive = !archive;
    render();
  };
  const create = $("#create-project");
  $("#new-project").onclick = () => {
    create.hidden = !create.hidden;
    $("#new-project").setAttribute("aria-expanded", String(!create.hidden));
    if (!create.hidden) input.focus();
  };
  $("#projects").onclick = async () => {
    error.textContent = "";
    archive = false;
    $("#archive").textContent = "Archive";
    $("#archive").setAttribute("aria-pressed", "false");
    search.value = "";
    choices = [];
    list.textContent = "Loading…";
    dialog.showModal();
    dialog.scrollTop = 0;
    try {
      const result = await request("/projects", { op: "list" });
      $("#projects-folder").textContent = "Saved in " + result.folder;
      choices = result.choices;
      const current = choices.find((item) => item.name === active.name);
      if (current)
        current.headings = doc().filter((b) => /^h[1-4]$/.test(b.kind));
      for (const item of choices)
        item.headings = item.headings.map((h) => ({
          ...h,
          text: plainText(h.text),
        }));
      choices.sort((a, b) => (b.edited || 0) - (a.edited || 0));
      render();
    } catch (e) {
      list.textContent = (e as Error).message;
    }
  };
  create.onsubmit = (e) => {
    e.preventDefault();
    void perform(() => open(input.value.trim(), true));
  };
}

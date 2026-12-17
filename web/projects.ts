import { image, picture } from "./media";
import type { Block } from "./editor";
import { $, button } from "./ui";

export type Project = { name: string; token: string; root: string };
type Choices = { choices: { name: string; title: string }[]; folder: string };

async function download(
  doc: Block[],
  html: boolean,
  request: (path: string, data: object) => Promise<any>,
) {
  const blocks = doc.filter(
    (b) => ["h1", "h2", "p", "number", "bullet"].includes(b.kind) && b.text.trim(),
  );
  const title = blocks.find((b) => b.kind === "h1")?.text || "Manuscript";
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
    node.textContent = text;
    (list ?? article).append(node);
    const prefix =
      kind === "h1"
        ? "# "
        : kind === "h2"
          ? "## "
          : kind === "bullet"
            ? "- "
            : kind === "number"
              ? list!.childElementCount + ". "
              : "";
    const literal = text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/[\\`*_[\]~]/g, "\\$&")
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
    new Blob([content], { type: html ? "text/html;charset=utf-8" : "text/markdown;charset=utf-8" }),
  );
  a.download = title.slice(0, 80).replace(/[\\/:*?"<>|]/g, "-") + (html ? ".html" : ".md");
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

export function projects(
  active: Project,
  request: (path: string, data: object) => Promise<any>,
  doc: () => Block[],
  prepare: () => Promise<void>,
) {
  const dialog = $<HTMLDialogElement>("#project-picker");
  const input = $<HTMLInputElement>("#project-name");
  const error = $("#project-error");
  $("#active-folder").textContent = active.root;
  $("#active-project").textContent = active.name || "Projects";
  let switching = false;
  dialog.oncancel = (e) => {
    if (switching) e.preventDefault();
  };
  async function open(name: string, create = false) {
    if (switching) return;
    switching = true;
    const buttons = dialog.querySelectorAll<HTMLButtonElement>("button:enabled");
    buttons.forEach((b) => (b.disabled = true));
    try {
      await prepare();
      await request("/projects", { op: create ? "create" : "open", name });
      location.reload();
    } catch (e) {
      switching = false;
      buttons.forEach((b) => (b.disabled = false));
      error.textContent = (e as Error).message;
    }
  }
  $("#projects").onclick = async () => {
    error.textContent = "";
    dialog.showModal();
    const list = $("#project-list");
    list.textContent = "Loading…";
    try {
      const result: Choices = await request("/projects", { op: "list" });
      $("#projects-folder").textContent = "New projects are saved in " + result.folder;
      list.replaceChildren(
        ...result.choices.map(({ name, title }) => {
          const current = name === active.name;
          const row = button(title + (current ? " · Open" : ""), () =>
            open(name),
          ) as HTMLButtonElement;
          row.disabled = current;
          return row;
        }),
      );
    } catch (e) {
      list.textContent = (e as Error).message;
    }
  };
  $("#create-project").onsubmit = (e) => {
    e.preventDefault();
    void open(input.value.trim(), true);
  };
  $("#export-md").onclick = () => download(doc(), false, request);
  $("#export-html").onclick = () =>
    download(doc(), true, request).catch((e) => {
      error.textContent = e.message;
    });
}

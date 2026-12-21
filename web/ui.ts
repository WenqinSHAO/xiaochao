export const $ = <T extends HTMLElement = HTMLElement>(q: string) => document.querySelector<T>(q)!;
const paths: Record<string, string> = {
  focus: "M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6",
  more: "M5 12h.2M12 12h.2M19 12h.2M5 11v2m7-2v2m7-2v2",
  pin: "m14 3 7 7-2 1-4 4-1 5-10-10 5-1 4-4zM9 15l-6 6",
  archive: "M3 4h18v5H3zM5 9v11h14V9M10 13h4",
  picture: "M3 4h18v16H3zM3 17l6-6 4 4 3-3 5 5M16 8a1 1 0 1 0 2 0a1 1 0 1 0-2 0",
  refresh: "M20 5v6h-6M20 11a8 8 0 1 0-1 6",
  outline: "M3 5h18M8 10h13M8 15h13M3 20h18",
  library: "M3 4h4v16H3zM10 4h3v16h-3zM16 5l3-1 4 15-3 1z",
  undo: "M9 5 3 11l6 6M4 11h10a6 6 0 0 1 6 6v2",
  redo: "m15 5 6 6-6 6m5-6H10a6 6 0 0 0-6 6v2",
  history: "M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2",
  panel: "M4 3.5h16q2 0 2 2v13q0 2-2 2H4q-2 0-2-2v-13q0-2 2-2ZM15 4v16",
  down: "m6 9 6 6 6-6",
  up: "M12 20V4m-7 7 7-7 7 7",
  bullet: "M8 5h13M8 12h13M8 19h13M3 5h.7M3 12h.7M3 19h.7",
  number: "M10 6h11M10 17h11M3 4l1.5-1v6M2 15c.2-3 5-2.6 4 0L2 20h5",
  note: "M4 5q0-2 2-2h12q2 0 2 2v10l-6 6H6q-2 0-2-2ZM14 21v-6h6M8 8h8M8 12h4",
  pen: "m3 21 5-1L21 7q1-1 0-2l-2-2q-1-1-2 0L4 16ZM14 6l4 4M13 21h8",
  star: "M12 1v22M1 12h22M4 4l16 16M20 4 4 20M7 2l10 20M2 7l20 10M2 17 22 7M7 22 17 2",
  close: "M6 6l12 12M6 18 18 6",
  chat: "M21 11a9 8.5 0 0 1-13 8L3 21l1.5-5A9 8.5 0 1 1 21 11Z",
  saved: "M7 18H6A5 5 0 0 1 5 8a7 7 0 0 1 13 1 4.5 4.5 0 0 1 0 9M9 15l3 3 6-6",
  link: "M10 13a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1l-1 1M14 11a5 5 0 0 0-7.1 0l-2 2a5 5 0 0 0 7.1 7.1l1-1",
};
export function icon(name: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  for (const [k, v] of Object.entries({
    viewBox: "0 0 24 24",
    width: "18",
    height: "18",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.8",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }))
    svg.setAttribute(k, v);
  return svg;
}
document
  .querySelectorAll<HTMLElement>("[data-icon]")
  .forEach((i) => i.replaceWith(icon(i.dataset.icon!)));
export function el(tag: string, text = "", cls = "") {
  const n = document.createElement(tag);
  n.textContent = text;
  n.className = cls;
  return n;
}
export function button(text: string, click: () => void, primary = false): HTMLButtonElement {
  const b = el("button", text, primary ? "primary" : "") as HTMLButtonElement;
  b.onclick = click;
  return b;
}
export function details(summary: string, content: string) {
  const d = el("details");
  d.append(el("summary", summary), el("p", content));
  return d;
}

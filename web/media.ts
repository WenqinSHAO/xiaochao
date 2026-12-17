// The reference stays editable in the manuscript. Only local pictures are fetched.
type Request = (path: string, data: object) => Promise<any>;
export function picture(text: string) {
  const match = /^!\[([^\[\]<>\\]*)\]\(([^\s()<>\\]+\.(?:png|jpe?g|gif|webp|svg))\)$/i.exec(text);
  if (!match) return;
  try {
    const path = decodeURIComponent(match[2]);
    if (path.includes(":") || path.split("/").some((part) => !part || part.startsWith("."))) return;
    return { alt: match[1], path };
  } catch {
    return;
  }
}

export function reference(path: string) {
  const alt = path
    .split("/")
    .at(-1)!
    .replace(/\.[^.]+$/, "")
    .replace(/[\[\]<>\\]/g, " ");
  return (
    "![" +
    alt +
    "](" +
    path
      .split("/")
      .map((part) => encodeURIComponent(part).replaceAll("(", "%28").replaceAll(")", "%29"))
      .join("/") +
    ")"
  );
}

export async function upload(file: File, request: Request) {
  if (file.size > 5000000) throw Error("Choose a picture up to 5 MB.");
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(Error("Could not read the picture."));
    reader.readAsDataURL(file);
  });
  return (await request("/media", { op: "import", path: file.name, data })).path as string;
}

export async function image(path: string, alt: string, request: Request) {
  const img = document.createElement("img");
  img.alt = alt;
  img.src = (await request("/media", { op: "read", path })).url;
  return img;
}

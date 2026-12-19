export type InlineToken = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  href?: string;
};

type Marks = Omit<InlineToken, "text">;

export function isPictureMarkdown(text: string) {
  return /^!\[[^\[\]<>\\]*\]\([^\s()<>\\]+\.(?:png|jpe?g|gif|webp|svg)\)$/i.test(text);
}

export function safeHref(value: string) {
  const href = value.trim();
  if (/^(https?:|mailto:)/i.test(href) || href.startsWith("#")) return href;
  return "";
}

function closeIndex(text: string, start: number, delimiter: string) {
  for (let i = start; i <= text.length - delimiter.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (!text.startsWith(delimiter, i)) continue;
    if (delimiter === "*" && (text[i + 1] === "*" || text[i - 1] === "*")) continue;
    if (delimiter === "**" && text[i - 1] === "*") continue;
    return i;
  }
  return -1;
}

function parse(text: string, active: Marks): InlineToken[] {
  const tokens: InlineToken[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer) tokens.push({ text: buffer, ...active });
    buffer = "";
  };
  for (let i = 0; i < text.length; ) {
    const char = text[i];
    if (char === "\\" && i + 1 < text.length && "\\`*_[]()~".includes(text[i + 1])) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }
    if (char === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i) {
        flush();
        tokens.push({ text: text.slice(i + 1, end), ...active, code: true });
        i = end + 1;
        continue;
      }
    }
    if (char === "*") {
      let run = 1;
      while (text[i + run] === "*") run++;
      if (run >= 3 && !active.bold && !active.italic) {
        const end = closeIndex(text, i + 3, "***");
        if (end >= 0) {
          flush();
          tokens.push(...parse(text.slice(i + 3, end), { ...active, bold: true, italic: true }));
          i = end + 3;
          continue;
        }
      }
      if (run >= 2 && !active.bold) {
        const end = closeIndex(text, i + 2, "**");
        if (end >= 0) {
          flush();
          tokens.push(...parse(text.slice(i + 2, end), { ...active, bold: true }));
          i = end + 2;
          continue;
        }
      }
      if (!active.italic) {
        const end = closeIndex(text, i + 1, "*");
        if (end >= 0) {
          flush();
          tokens.push(...parse(text.slice(i + 1, end), { ...active, italic: true }));
          i = end + 1;
          continue;
        }
      }
      buffer += text.slice(i, i + run);
      i += run;
      continue;
    }
    if (char === "~" && text.startsWith("~~", i) && !active.strike) {
      const end = closeIndex(text, i + 2, "~~");
      if (end >= 0) {
        flush();
        tokens.push(...parse(text.slice(i + 2, end), { ...active, strike: true }));
        i = end + 2;
        continue;
      }
    }
    if (char === "[" && !active.href) {
      let close = -1;
      for (let j = i + 1; j < text.length; j++) {
        if (text[j] === "\\") {
          j++;
          continue;
        }
        if (text[j] === "]") {
          close = j;
          break;
        }
      }
      if (close > i && text[close + 1] === "(") {
        const end = text.indexOf(")", close + 2);
        if (end > close + 1) {
          const href = safeHref(text.slice(close + 2, end));
          if (href) {
            flush();
            tokens.push(...parse(text.slice(i + 1, close), { ...active, href }));
            i = end + 1;
            continue;
          }
        }
      }
    }
    buffer += char;
    i++;
  }
  flush();
  return tokens;
}

export function parseInline(text: string) {
  return parse(text, {});
}

function escapeText(text: string) {
  return text.replace(/[\\*~`\[\]]/g, "\\$&");
}

function codeSpan(text: string) {
  const runs = text.match(/`+/g) || [];
  const ticks = "`".repeat(Math.max(0, ...runs.map((run) => run.length)) + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return ticks + pad + text + pad + ticks;
}

export function serializeInline(input: InlineToken[]) {
  const tokens: InlineToken[] = [];
  for (const token of input) {
    if (!token.text) continue;
    const last = tokens.at(-1);
    if (
      last &&
      Boolean(last.bold) === Boolean(token.bold) &&
      Boolean(last.italic) === Boolean(token.italic) &&
      Boolean(last.strike) === Boolean(token.strike) &&
      Boolean(last.code) === Boolean(token.code) &&
      last.href === token.href
    )
      last.text += token.text;
    else tokens.push({ ...token });
  }
  return tokens
    .map((token) => {
      let text = token.code ? codeSpan(token.text) : escapeText(token.text);
      if (token.bold && token.italic) text = "***" + text + "***";
      else if (token.bold) text = "**" + text + "**";
      else if (token.italic) text = "*" + text + "*";
      if (token.strike) text = "~~" + text + "~~";
      if (token.href) text = "[" + text + "](" + token.href + ")";
      return text;
    })
    .join("");
}

export function plainText(text: string) {
  return parseInline(text)
    .map((token) => token.text)
    .join("");
}

// Build 4.0 S2c — a profile file opened for editing in the window. A text box keeps neither a byte-order mark nor
// Windows line ends, so both are taken off when the file is opened and put back when it is saved: an edit changes the
// words the person changed and nothing else. Pure.

const BOM = "\uFEFF";

export interface TextShape {
  /** The file starts with a byte-order mark. */
  bom: boolean;
  /** Every line of the file ends with CR LF. */
  crlf: boolean;
  /** The file mixes CR LF and LF line ends: a save makes them all LF (the text box cannot keep both). */
  mixed: boolean;
}

/** What the text box shows (`body`: no mark, LF line ends) and what a save must put back. */
export function openText(raw: string): TextShape & { body: string } {
  const bom = raw.startsWith(BOM);
  const s = bom ? raw.slice(1) : raw;
  const crlfCount = (s.match(/\r\n/g) ?? []).length;
  const lfCount = (s.match(/\n/g) ?? []).length;
  const crlf = crlfCount > 0 && crlfCount === lfCount;
  const mixed = crlfCount > 0 && crlfCount !== lfCount;
  return { body: crlfCount > 0 ? s.replace(/\r\n/g, "\n") : s, bom, crlf, mixed };
}

/** The text to store for what the text box holds now. */
export function saveText(body: string, shape: Pick<TextShape, "bom" | "crlf">): string {
  const lf = body.replace(/\r\n/g, "\n");
  return (shape.bom ? BOM : "") + (shape.crlf ? lf.replace(/\n/g, "\r\n") : lf);
}

/**
 * A Markdown file as a few plain lines for a card (S2a): headings without their marks, list items behind a dot,
 * emphasis and code marks dropped, links as their words, front matter and code fences left out. Only for reading at a
 * glance; the file itself is shown formatted (and edited as written) in its own panel.
 */
export function plainPreview(markdown: string): string {
  let s = openText(markdown).body;
  // Front matter belongs to the tool that reads the file, not to the person reading the card.
  s = s.replace(/^---\n[\s\S]*?\n---\n?/, "");
  const out: string[] = [];
  for (const raw of s.split("\n")) {
    let line = raw.replace(/\s+$/, "");
    if (/^\s*(```|~~~)/.test(line)) continue;
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) continue; // a rule
    line = line
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .replace(/^\s{0,3}>\s?/, "")
      .replace(/^(\s*)[-*+]\s+(\[[ xX]\]\s+)?/, "$1• ")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
      .replace(/(?<![\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*])/g, "$1")
      .replace(/(?<![\w_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\w_])/g, "$1")
      .replace(/`([^`\n]+)`/g, "$1");
    // One empty line between paragraphs is enough on a card.
    if (line === "" && (out.length === 0 || out[out.length - 1] === "")) continue;
    out.push(line);
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  return out.join("\n");
}

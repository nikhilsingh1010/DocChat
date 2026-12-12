import type { Block } from "./types.js";

/**
 * Splits markdown (or plain text) into blocks. Used for .md/.txt uploads and for DOCX,
 * which is converted to markdown first. GitHub-style pipe tables become table blocks.
 */
export function parseMarkdown(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];

  const flush = () => {
    const joined = para.join(" ").replace(/\s+/g, " ").trim();
    if (joined) blocks.push({ kind: "paragraph", text: joined, page: null });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", text: stripInline(heading[2]), page: null, level: heading[1].length });
      continue;
    }
    if (isTableRow(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      flush();
      const rows: string[][] = [splitRow(line)];
      i += 2; // skip header and separator
      while (i < lines.length && isTableRow(lines[i])) rows.push(splitRow(lines[i++]));
      i--;
      blocks.push({ kind: "table", rows, page: null });
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    // Keep list items as separate lines within the paragraph flow.
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line) && para.length > 0) flush();
    para.push(stripInline(line.trim()));
  }
  flush();
  return blocks;
}

const isTableRow = (line: string) => /^\s*\|.*\|\s*$/.test(line) || (line.includes("|") && line.split("|").length >= 3);

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => stripInline(c.trim().replace(/\\\|/g, "|")));
}

/** Remove markdown emphasis/link syntax that would only add noise to search. */
function stripInline(s: string): string {
  return s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(^|\W)[*_](\S.*?)[*_](?=\W|$)/g, "$1$2")
    .replace(/`([^`]*)`/g, "$1");
}

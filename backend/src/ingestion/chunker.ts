import type { Block } from "./parsers/types.js";

export interface Chunk {
  index: number;
  content: string;
  kind: "text" | "table";
  pageStart: number | null;
  pageEnd: number | null;
  /** Nearest heading above the chunk, for context in search and citations. */
  section: string | null;
}

export interface ChunkOptions {
  /** bge-small reads at most 512 tokens, so chunks stay well under that (~4 chars/token). */
  maxChars: number;
  /** Text chunks repeat this much of the previous chunk's tail, so a fact split across a boundary is still found. */
  overlapChars: number;
}

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = { maxChars: 1500, overlapChars: 200 };

/**
 * Packs blocks into retrieval chunks.
 * - Text: paragraphs are packed up to maxChars; a chunk never crosses a heading.
 *   Oversized paragraphs are split at sentence boundaries.
 * - Tables: never mixed with prose. Split by rows, and every piece repeats the
 *   header row, so a chunk from the middle of a long table still says what its columns mean.
 */
export function chunkBlocks(blocks: Block[], opts: ChunkOptions = DEFAULT_CHUNK_OPTIONS): Chunk[] {
  const chunks: Chunk[] = [];
  let section: string | null = null;
  let buf: { text: string; page: number | null; heading?: boolean }[] = [];

  const push = (content: string, kind: Chunk["kind"], pages: (number | null)[]) => {
    const nums = pages.filter((p): p is number => p !== null);
    chunks.push({
      index: chunks.length,
      content,
      kind,
      pageStart: nums.length ? Math.min(...nums) : null,
      pageEnd: nums.length ? Math.max(...nums) : null,
      section,
    });
  };

  const bufLength = () => buf.reduce((n, b) => n + b.text.length + 2, 0);

  const flush = (carryOverlap: boolean) => {
    // A heading with no body after it (e.g. directly above a table) is not worth a chunk of its own:
    // the section name already travels with the next chunks.
    if (buf.every((b) => b.heading)) {
      buf = [];
      return;
    }
    push(buf.map((b) => b.text).join("\n\n"), "text", buf.map((b) => b.page));
    const last = buf[buf.length - 1];
    buf = carryOverlap && opts.overlapChars > 0 ? [{ text: tail(last.text, opts.overlapChars), page: last.page }] : [];
  };

  for (const block of blocks) {
    if (block.kind === "heading") {
      flush(false);
      section = block.text.slice(0, 200);
      // The heading itself is searchable text too ("Termination" should match the Termination section).
      buf.push({ text: block.text, page: block.page, heading: true });
      continue;
    }
    if (block.kind === "table") {
      flush(false);
      for (const piece of tableChunks(block.rows, opts.maxChars)) push(piece, "table", [block.page]);
      continue;
    }
    for (const piece of splitLongText(block.text, opts.maxChars - opts.overlapChars)) {
      if (bufLength() + piece.length > opts.maxChars && buf.length > 0) flush(true);
      buf.push({ text: piece, page: block.page });
    }
  }
  flush(false);
  return chunks.filter((c) => c.content.trim().length > 0);
}

/** Render rows as a markdown table, splitting into pieces that each repeat the header. */
export function tableChunks(rows: string[][], maxChars: number): string[] {
  const clean = rows.filter((r) => r.some((c) => c.trim() !== ""));
  if (clean.length === 0) return [];
  const width = Math.max(...clean.map((r) => r.length));
  const render = (r: string[]) =>
    "| " + Array.from({ length: width }, (_, i) => (r[i] ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ")).join(" | ") + " |";
  const header = render(clean[0]);
  const separator = "|" + " --- |".repeat(width);
  const head = `${header}\n${separator}`;
  if (clean.length === 1) return [head];

  const pieces: string[] = [];
  let current: string[] = [];
  let size = head.length;
  for (const row of clean.slice(1)) {
    let line = render(row);
    if (head.length + line.length > maxChars) line = line.slice(0, Math.max(200, maxChars - head.length - 4)) + " …";
    if (size + line.length + 1 > maxChars && current.length > 0) {
      pieces.push([head, ...current].join("\n"));
      current = [];
      size = head.length;
    }
    current.push(line);
    size += line.length + 1;
  }
  if (current.length > 0) pieces.push([head, ...current].join("\n"));
  return pieces;
}

/** Split text longer than max at sentence (then word) boundaries. */
export function splitLongText(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const sentences = text.match(/[^.!?]+(?:[.!?]+["')\]]*\s*|$)/g) ?? [text];
  const out: string[] = [];
  let cur = "";
  for (const raw of sentences) {
    const s = raw.trim();
    if (!s) continue;
    if (s.length > max) {
      if (cur) out.push(cur);
      cur = "";
      let i = 0;
      while (i < s.length) {
        // Cut at the last space inside the window to avoid splitting words.
        let end = Math.min(i + max, s.length);
        if (end < s.length) {
          const space = s.lastIndexOf(" ", end);
          if (space > i + max / 2) end = space;
        }
        out.push(s.slice(i, end).trim());
        i = end;
      }
      continue;
    }
    if (cur && cur.length + 1 + s.length > max) {
      out.push(cur);
      cur = s;
    } else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) out.push(cur);
  return out;
}

/** Last ~n characters of text, starting at a word boundary. */
function tail(text: string, n: number): string {
  if (text.length <= n) return text;
  const slice = text.slice(-n);
  const space = slice.indexOf(" ");
  return "…" + (space >= 0 ? slice.slice(space + 1) : slice);
}

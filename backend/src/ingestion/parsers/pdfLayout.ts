import type { Block } from "./types.js";

/**
 * Turns positioned PDF text items into reading-order blocks: headings, paragraphs and tables.
 *
 * PDFs have no notion of "table" or "paragraph"; they only place glyph runs at coordinates.
 * We rebuild structure geometrically:
 *   1. items -> lines (same baseline, within a tolerance)
 *   2. lines -> cells (split where the horizontal gap is much wider than a space)
 *   3. runs of multi-cell lines -> a table if the cells are short (data-like),
 *      or two text columns if the cells are long prose
 *   4. remaining lines -> paragraphs, split on vertical gaps and font-size changes
 *
 * Kept free of pdfjs so it can be unit tested with synthetic items.
 */

export interface TextItem {
  text: string;
  x: number;
  y: number; // baseline, PDF coordinates (grows upward)
  width: number;
  fontSize: number;
}

export interface Cell {
  x: number;
  xEnd: number;
  text: string;
}

export interface Line {
  y: number;
  fontSize: number;
  cells: Cell[];
}

export const lineText = (line: Line) => line.cells.map((c) => c.text).join(" ");

export function groupIntoLines(items: TextItem[]): Line[] {
  // pdfjs emits whitespace-only "spacer" items that span the gap between columns (e.g. " " with
  // width 158). Keeping them would glue table cells together, so drop them: spacing is
  // reconstructed from glyph positions below.
  const sorted = items.filter((i) => i.text.trim().length > 0).sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: { y: number; fontSize: number; items: TextItem[] }[] = [];
  for (const item of sorted) {
    const tolerance = Math.max(2, item.fontSize * 0.45);
    const row = rows.find((r) => Math.abs(r.y - item.y) <= tolerance);
    if (row) {
      row.items.push(item);
      row.fontSize = Math.max(row.fontSize, item.fontSize);
    } else {
      rows.push({ y: item.y, fontSize: item.fontSize, items: [item] });
    }
  }
  return rows
    .sort((a, b) => b.y - a.y)
    .map((r) => ({ y: r.y, fontSize: r.fontSize, cells: splitCells(r.items) }))
    .filter((l) => l.cells.length > 0);
}

function splitCells(items: TextItem[]): Cell[] {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  const cells: Cell[] = [];
  for (const item of sorted) {
    const prev = cells[cells.length - 1];
    const gap = prev ? item.x - prev.xEnd : Infinity;
    // A gap of ~2+ character widths separates columns; anything smaller is inside a phrase.
    const columnGap = Math.max(item.fontSize * 1.6, 8);
    if (prev && gap < columnGap) {
      const needsSpace = gap > item.fontSize * 0.15 && !prev.text.endsWith(" ") && !item.text.startsWith(" ");
      prev.text += (needsSpace ? " " : "") + item.text;
      prev.xEnd = Math.max(prev.xEnd, item.x + item.width);
    } else {
      cells.push({ x: item.x, xEnd: item.x + item.width, text: item.text });
    }
  }
  const clean = cells
    .map((c) => ({ ...c, text: c.text.replace(/\s+/g, " ").trim() }))
    .filter((c) => c.text.length > 0);
  // A list marker followed by an indent ("•    text", "3.   text") is one item, not two columns.
  if (clean.length >= 2 && LIST_MARKER.test(clean[0].text)) {
    clean[1] = { x: clean[0].x, xEnd: clean[1].xEnd, text: `${clean[0].text} ${clean[1].text}` };
    clean.shift();
  }
  return clean;
}

const LIST_MARKER = /^([•▪●◦‣·\-–—*]|\(?[0-9]{1,2}[.)]|\(?[a-zA-Z][.)]|\(?[ivxIVX]{1,4}[.)])$/;

/** Normalised text for spotting running headers/footers: digits ignored ("Page 3 of 40"). */
export const boilerplateKey = (text: string) => text.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();

/**
 * Finds lines repeated at the top or bottom of many pages (running headers, footers,
 * page numbers). They add noise to every chunk and to keyword search.
 */
export function findBoilerplate(pages: Line[][]): Set<string> {
  const counts = new Map<string, number>();
  for (const lines of pages) {
    const edge = [...lines.slice(0, 2), ...lines.slice(-2)];
    const seen = new Set(edge.map((l) => boilerplateKey(lineText(l))));
    for (const key of seen) if (key.length > 0) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const threshold = Math.max(3, Math.ceil(pages.length * 0.5));
  return new Set([...counts].filter(([, n]) => n >= threshold).map(([k]) => k));
}

export function linesToBlocks(lines: Line[], page: number, bodyFontSize: number): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  let para: Line[] = [];

  const flushParagraph = () => {
    if (para.length === 0) return;
    const text = joinLines(para.map(lineText));
    const fontSize = para[0].fontSize;
    const isHeading = para.length <= 2 && text.length <= 120 && fontSize >= bodyFontSize * 1.2 && !/[.:;,]$/.test(text);
    blocks.push(isHeading ? { kind: "heading", text, page, level: fontSize >= bodyFontSize * 1.6 ? 1 : 2 } : { kind: "paragraph", text, page });
    para = [];
  };

  while (i < lines.length) {
    // A run of consecutive multi-cell lines is either a table or multi-column prose.
    if (lines[i].cells.length >= 2) {
      let j = i;
      while (j < lines.length && lines[j].cells.length >= 2 && (j === i || lineGap(lines[j - 1], lines[j]) < 3)) j++;
      const run = lines.slice(i, j);
      if (run.length >= 2) {
        flushParagraph();
        const avgCellLength = average(run.flatMap((l) => l.cells.map((c) => c.text.length)));
        const twoColumns = run.every((l) => l.cells.length === 2);
        if (twoColumns && avgCellLength > 40) {
          // Two-column prose: read the left column top to bottom, then the right.
          blocks.push({ kind: "paragraph", text: joinLines(run.map((l) => l.cells[0].text)), page });
          blocks.push({ kind: "paragraph", text: joinLines(run.map((l) => l.cells[1].text)), page });
        } else {
          blocks.push({ kind: "table", rows: alignColumns(run), page });
        }
        i = j;
        continue;
      }
    }
    const line = lines[i];
    const prev = para[para.length - 1];
    if (prev && (lineGap(prev, line) > 1.6 || Math.abs(prev.fontSize - line.fontSize) > 1)) flushParagraph();
    para.push(line);
    i++;
  }
  flushParagraph();
  return blocks;
}

/** Vertical distance between baselines, in multiples of the line's font size. */
function lineGap(a: Line, b: Line): number {
  return (a.y - b.y) / Math.max(a.fontSize, 1);
}

/**
 * Assign every cell in a table run to a column, using cell start positions clustered across
 * all rows. Rows with merged or missing cells still line up under the right header.
 */
export function alignColumns(run: Line[]): string[][] {
  const starts = run.flatMap((l) => l.cells.map((c) => c.x)).sort((a, b) => a - b);
  const anchors: number[] = [];
  for (const x of starts) {
    if (anchors.length === 0 || x - anchors[anchors.length - 1] > 12) anchors.push(x);
  }
  return run.map((line) => {
    const row: string[] = new Array(anchors.length).fill("");
    for (const cell of line.cells) {
      let col = 0;
      for (let k = 0; k < anchors.length; k++) if (cell.x >= anchors[k] - 12) col = k;
      row[col] = row[col] ? `${row[col]} ${cell.text}` : cell.text;
    }
    return row;
  });
}

/** Join wrapped lines into a paragraph, repairing hyphenated line breaks. */
export function joinLines(lines: string[]): string {
  let out = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!out) out = line;
    else if (/[a-z]-$/.test(out) && /^[a-z]/.test(line)) out = out.slice(0, -1) + line;
    else out += " " + line;
  }
  return out;
}

const average = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Most common font size across the document, weighted by text length: the body text size. */
export function dominantFontSize(pages: Line[][]): number {
  const weight = new Map<number, number>();
  for (const lines of pages)
    for (const l of lines) {
      const size = Math.round(l.fontSize * 2) / 2;
      weight.set(size, (weight.get(size) ?? 0) + lineText(l).length);
    }
  let best = 10;
  let bestWeight = -1;
  for (const [size, w] of weight) if (w > bestWeight) [best, bestWeight] = [size, w];
  return best;
}

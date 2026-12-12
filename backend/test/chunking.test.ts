import { describe, expect, it } from "vitest";
import { CitationCollector } from "../src/chat/citations.js";
import { detectFileKind, titleFromFilename } from "../src/documents/fileTypes.js";
import { chunkBlocks, splitLongText, tableChunks } from "../src/ingestion/chunker.js";
import { parseCsvRows } from "../src/ingestion/parsers/csv.js";
import { parseMarkdown } from "../src/ingestion/parsers/markdown.js";
import type { Block } from "../src/ingestion/parsers/types.js";
import type { RetrievedChunk } from "../src/rag/retrieve.js";
import { citableSegments } from "../src/rag/answer.js";

describe("chunking", () => {
  it("does not make a chunk out of a heading that only introduces a table", () => {
    const chunks = chunkBlocks([
      { kind: "heading", text: "Daily allowances", level: 2, page: 1 },
      { kind: "table", rows: [["Tier", "Cap"], ["1", "280"]], page: 1 },
    ]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ kind: "table", section: "Daily allowances" });
  });

  it("repeats the table header in every piece of a long table", () => {
    const rows = [["Code", "Description", "Amount"], ...Array.from({ length: 200 }, (_, i) => [`C${i}`, `Line item number ${i}`, `$${i * 10}`])];
    const pieces = tableChunks(rows, 600);
    expect(pieces.length).toBeGreaterThan(3);
    for (const p of pieces) {
      expect(p.startsWith("| Code | Description | Amount |")).toBe(true);
      expect(p.length).toBeLessThanOrEqual(600);
    }
    // Every data row appears exactly once across the pieces.
    const all = pieces.join("\n");
    for (let i = 0; i < 200; i++) expect(all.split(`| C${i} |`).length - 1).toBe(1);
  });

  it("never mixes table rows into prose chunks, and keeps page numbers", () => {
    const blocks: Block[] = [
      { kind: "heading", text: "Fees", page: 2, level: 1 },
      { kind: "paragraph", text: "The fees are listed below.", page: 2 },
      { kind: "table", rows: [["Plan", "Price"], ["Basic", "$10"]], page: 3 },
      { kind: "paragraph", text: "Fees are due monthly.", page: 3 },
    ];
    const chunks = chunkBlocks(blocks);
    expect(chunks.map((c) => c.kind)).toEqual(["text", "table", "text"]);
    expect(chunks[1]).toMatchObject({ pageStart: 3, pageEnd: 3, section: "Fees" });
    expect(chunks[0].content).toContain("Fees");
  });

  it("starts a new chunk at each heading and records the section", () => {
    const blocks: Block[] = [
      { kind: "heading", text: "Payment", page: 1, level: 1 },
      { kind: "paragraph", text: "Pay within 30 days.", page: 1 },
      { kind: "heading", text: "Termination", page: 2, level: 1 },
      { kind: "paragraph", text: "Either party may terminate with 60 days notice.", page: 2 },
    ];
    const chunks = chunkBlocks(blocks);
    expect(chunks).toHaveLength(2);
    expect(chunks[1]).toMatchObject({ section: "Termination", pageStart: 2 });
    expect(chunks[1].content).not.toContain("30 days");
  });

  it("keeps chunks under the size limit, with overlap between neighbours", () => {
    const para = (i: number) => `Paragraph ${i}. ` + "This sentence adds length to the paragraph. ".repeat(8);
    const blocks: Block[] = Array.from({ length: 20 }, (_, i) => ({ kind: "paragraph", text: para(i), page: 1 }));
    const chunks = chunkBlocks(blocks, { maxChars: 1200, overlapChars: 150 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(1200 + 160);
    expect(chunks[1].content.startsWith("…")).toBe(true);
  });

  it("splits a giant paragraph at sentence boundaries", () => {
    const text = Array.from({ length: 50 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
    const parts = splitLongText(text, 200);
    expect(parts.every((p) => p.length <= 200)).toBe(true);
    expect(parts.every((p) => p.endsWith("."))).toBe(true);
    expect(parts.join(" ")).toBe(text);
  });
});

describe("text parsers", () => {
  it("parses markdown headings, paragraphs and pipe tables", () => {
    const md = "# Title\n\nSome **bold** intro.\n\n| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nAfter.";
    const blocks = parseMarkdown(md);
    expect(blocks).toEqual([
      { kind: "heading", text: "Title", page: null, level: 1 },
      { kind: "paragraph", text: "Some bold intro.", page: null },
      { kind: "table", rows: [["A", "B"], ["1", "2"], ["3", "4"]], page: null },
      { kind: "paragraph", text: "After.", page: null },
    ]);
  });

  it("parses CSV with quotes, commas and newlines inside fields", () => {
    const rows = parseCsvRows('name,note\n"Smith, J","said ""hi""\nthen left"\nLee,ok\n');
    expect(rows).toEqual([
      ["name", "note"],
      ["Smith, J", 'said "hi"\nthen left'],
      ["Lee", "ok"],
    ]);
  });
});

describe("file type detection", () => {
  it("rejects a file whose bytes don't match its extension", () => {
    expect(detectFileKind("x.pdf", Buffer.from("hello"))).toHaveProperty("error");
    expect(detectFileKind("x.docx", Buffer.from("hello"))).toHaveProperty("error");
    expect(detectFileKind("x.exe", Buffer.from("MZ"))).toHaveProperty("error");
    expect(detectFileKind("x.pdf", Buffer.from("%PDF-1.7\n..."))).toMatchObject({ kind: "pdf" });
    expect(detectFileKind("notes.md", Buffer.from("# hi"))).toMatchObject({ kind: "markdown" });
  });
});

describe("titles from filenames", () => {
  it("drops version suffixes so a new version matches the existing document", () => {
    expect(titleFromFilename("Northwind SLA v2.pdf")).toBe("Northwind SLA");
    expect(titleFromFilename("Report_v1.3.docx")).toBe("Report");
    expect(titleFromFilename("Report version 4 - final.pdf")).toBe("Report");
    expect(titleFromFilename("Budget (1).csv")).toBe("Budget");
    expect(titleFromFilename("Plan Final Copy.md")).toBe("Plan");
  });
  it("keeps names that only look similar", () => {
    expect(titleFromFilename("Vitamin v. Mineral.pdf")).toBe("Vitamin v. Mineral");
    expect(titleFromFilename("Q2 Review.pdf")).toBe("Q2 Review");
    expect(titleFromFilename("v2.pdf")).toBe("v2");
    expect(titleFromFilename("Top 10.md")).toBe("Top 10");
    expect(titleFromFilename("Semifinal.pdf")).toBe("Semifinal");
    expect(titleFromFilename("Recopy.txt")).toBe("Recopy");
  });
});

describe("citable segments", () => {
  it("splits prose into sentences that join back to the exact original", () => {
    const text = "The rent is $4,000. It is due on the 1st.\nLate fees apply (5%). See clause 4.2 for details!";
    const segs = citableSegments(text, "text");
    expect(segs.join("")).toBe(text);
    expect(segs.length).toBeGreaterThanOrEqual(3);
    expect(segs.some((s) => s.startsWith("Late fees apply"))).toBe(true);
  });

  it("splits tables into rows, so a citation points at one row", () => {
    const table = "| Plan | Price |\n| --- | --- |\n| Basic | $10 |\n| Team | $45 |";
    const segs = citableSegments(table, "table");
    expect(segs.join("")).toBe(table);
    expect(segs).toContain("| Team | $45 |");
  });

  it("never produces an empty segment", () => {
    for (const t of ["Hi.  \n\n  There.", "a. b. c.", "\nLeading newline. Then text."]) {
      const segs = citableSegments(t, "text");
      expect(segs.every((s) => s.trim().length > 0)).toBe(true);
    }
  });
});

describe("citation numbering", () => {
  const chunk = (id: string) => ({ id, content: id }) as unknown as RetrievedChunk;

  it("numbers passages by first appearance and merges quotes from the same passage", () => {
    const collector = new CitationCollector([chunk("a"), chunk("b"), chunk("c")]);
    expect(collector.add([{ chunkIndex: 2, quote: "q1" }])).toBe("[[cite:1]]");
    expect(collector.add([{ chunkIndex: 0, quote: "q2" }, { chunkIndex: 2, quote: "q3" }])).toBe("[[cite:2]][[cite:1]]");
    expect(collector.add([{ chunkIndex: 2, quote: "q1" }])).toBe("[[cite:1]]");
    const list = collector.list();
    expect(list.map((c) => [c.number, c.chunk.id, c.quotes])).toEqual([
      [1, "c", ["q1", "q3"]],
      [2, "a", ["q2"]],
    ]);
  });

  it("ignores citations to passages that were never supplied", () => {
    const collector = new CitationCollector([chunk("a")]);
    expect(collector.add([{ chunkIndex: 5, quote: "x" }])).toBe("");
    expect(collector.list()).toEqual([]);
  });
});

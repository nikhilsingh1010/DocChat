import { describe, expect, it } from "vitest";
import {
  findBoilerplate,
  groupIntoLines,
  joinLines,
  linesToBlocks,
  type TextItem,
} from "../src/ingestion/parsers/pdfLayout.js";

/** Build text items for one line: [x, text] pairs at baseline y. Width ~ 5pt per char. */
function line(y: number, parts: [number, string][], fontSize = 10): TextItem[] {
  return parts.map(([x, text]) => ({ x, y, text, width: text.length * 5, fontSize }));
}

describe("PDF layout reconstruction", () => {
  it("ignores pdfjs whitespace spacer items that span column gaps", () => {
    // Real pdfjs output: a " " item whose width covers the whole gap to the next column.
    const items: TextItem[] = [
      { x: 72, y: 700, text: "Plan", width: 20, fontSize: 10 },
      { x: 92, y: 700, text: " ", width: 158, fontSize: 10 },
      { x: 250, y: 700, text: "Monthly price", width: 59.5, fontSize: 10 },
    ];
    expect(groupIntoLines(items)[0].cells.map((c) => c.text)).toEqual(["Plan", "Monthly price"]);
  });

  it("groups items on the same baseline into one line, in x order", () => {
    const lines = groupIntoLines([...line(700, [[100, "world"]]), ...line(700.5, [[50, "hello"]])]);
    expect(lines).toHaveLength(1);
    // "hello" ends at x=75 and "world" starts at 100: a gap of 25 > 1.6 * fontSize, so two cells.
    expect(lines[0].cells.map((c) => c.text)).toEqual(["hello", "world"]);
  });

  it("joins items separated by a normal word space into one cell", () => {
    const lines = groupIntoLines(line(700, [[50, "Notice"], [83, "period"]]));
    expect(lines[0].cells.map((c) => c.text)).toEqual(["Notice period"]);
  });

  it("detects a table from aligned short cells and keeps every column", () => {
    const items = [
      ...line(700, [[50, "Plan"], [200, "Price"], [300, "Seats"]]),
      ...line(686, [[50, "Basic"], [200, "$10"], [300, "1"]]),
      ...line(672, [[50, "Team"], [200, "$45"], [300, "5"]]),
    ];
    const blocks = linesToBlocks(groupIntoLines(items), 3, 10);
    expect(blocks).toEqual([
      {
        kind: "table",
        page: 3,
        rows: [
          ["Plan", "Price", "Seats"],
          ["Basic", "$10", "1"],
          ["Team", "$45", "5"],
        ],
      },
    ]);
  });

  it("puts a missing cell in the right column", () => {
    const items = [
      ...line(700, [[50, "Item"], [200, "Q1"], [300, "Q2"]]),
      ...line(686, [[50, "Revenue"], [300, "120"]]),
    ];
    const [table] = linesToBlocks(groupIntoLines(items), 1, 10);
    expect(table.kind === "table" && table.rows[1]).toEqual(["Revenue", "", "120"]);
  });

  it("reads two-column prose left column first instead of as a table", () => {
    const left = "This is a long sentence in the left column of the page";
    const right = "And this long sentence belongs to the right column text";
    const items = [
      ...line(700, [[50, left], [330, right]]),
      ...line(688, [[50, left + " again"], [330, right + " again"]]),
    ];
    // Narrow glyphs so the two columns don't overlap in x.
    for (const it of items) it.width = it.text.length * 4;
    const blocks = linesToBlocks(groupIntoLines(items), 1, 10);
    expect(blocks.map((b) => b.kind)).toEqual(["paragraph", "paragraph"]);
    expect(blocks[0].kind === "paragraph" && blocks[0].text.startsWith(left)).toBe(true);
    expect(blocks[1].kind === "paragraph" && blocks[1].text.startsWith(right)).toBe(true);
  });

  it("does not mistake a bulleted list for a table", () => {
    const items = [...line(700, [[50, "•"], [70, "First point"]]), ...line(686, [[50, "•"], [70, "Second point"]])];
    const blocks = linesToBlocks(groupIntoLines(items), 1, 10);
    expect(blocks.every((b) => b.kind === "paragraph")).toBe(true);
  });

  it("marks large short lines as headings", () => {
    const items = [...line(720, [[50, "Termination"]], 16), ...line(700, [[50, "Either party may end this agreement."]])];
    const blocks = linesToBlocks(groupIntoLines(items), 1, 10);
    expect(blocks[0]).toMatchObject({ kind: "heading", text: "Termination" });
    expect(blocks[1]).toMatchObject({ kind: "paragraph" });
  });

  it("finds running headers and page numbers repeated across pages", () => {
    const topics = ["Payment terms", "Termination rights", "Liability caps", "Governing law"];
    const pages = [1, 2, 3, 4].map((n) =>
      groupIntoLines([
        ...line(800, [[50, "ACME Corp Confidential"]]),
        ...line(700, [[50, `Unique body about ${topics[n - 1]}`]]),
        ...line(40, [[300, `Page ${n} of 4`]]),
      ]),
    );
    const boiler = findBoilerplate(pages);
    expect(boiler.has("acme corp confidential")).toBe(true);
    expect(boiler.has("page # of #")).toBe(true);
    expect([...boiler].some((k) => k.startsWith("unique body"))).toBe(false);
  });

  it("repairs words hyphenated across line breaks", () => {
    expect(joinLines(["The agree-", "ment starts today."])).toBe("The agreement starts today.");
    expect(joinLines(["A well-", "Known name"])).toBe("A well- Known name");
  });
});

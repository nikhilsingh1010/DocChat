import mammoth from "mammoth";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import type { FileKind } from "../../documents/fileTypes.js";
import { parseCsv } from "./csv.js";
import { parseMarkdown } from "./markdown.js";
import { parsePdf } from "./pdf.js";
import { UnreadableDocumentError, type ParsedDocument } from "./types.js";

export async function parseDocument(
  kind: FileKind,
  data: Buffer,
  onProgress?: (fraction: number) => void | Promise<void>,
): Promise<ParsedDocument> {
  let parsed: ParsedDocument;
  switch (kind) {
    case "pdf":
      parsed = await parsePdf(data, onProgress);
      break;
    case "docx":
      parsed = { blocks: parseMarkdown(await docxToMarkdown(data)), pageCount: null, warnings: [] };
      break;
    case "csv":
      parsed = { blocks: parseCsv(decodeText(data)), pageCount: null, warnings: [] };
      break;
    case "markdown":
    case "text":
      parsed = { blocks: parseMarkdown(decodeText(data)), pageCount: null, warnings: [] };
      break;
  }
  if (parsed.blocks.length === 0) throw new UnreadableDocumentError("No text could be found in this file.");
  return parsed;
}

function decodeText(data: Buffer): string {
  // UTF-8 with replacement for invalid bytes; strip a BOM if present.
  return new TextDecoder("utf-8").decode(data).replace(/^﻿/, "");
}

/** DOCX -> HTML (mammoth keeps headings and tables) -> markdown (turndown + GFM tables). */
async function docxToMarkdown(data: Buffer): Promise<string> {
  let html: string;
  try {
    ({ value: html } = await mammoth.convertToHtml({ buffer: data }));
  } catch {
    throw new UnreadableDocumentError("This Word document could not be read. It may be damaged or in an older .doc format.");
  }
  const turndown = new TurndownService({ headingStyle: "atx", bulletListMarker: "-" });
  turndown.use(gfm);
  turndown.remove("img");
  return turndown.turndown(html);
}

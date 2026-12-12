import { createRequire } from "node:module";
import path from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

// pdfjs requires a forward-slash path with a trailing slash, also on Windows.
const STANDARD_FONTS =
  path
    .join(path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "standard_fonts")
    .replace(/\\/g, "/") + "/";
import { config } from "../../config.js";
import {
  boilerplateKey,
  dominantFontSize,
  findBoilerplate,
  groupIntoLines,
  lineText,
  linesToBlocks,
  type Line,
  type TextItem,
} from "./pdfLayout.js";
import { UnreadableDocumentError, type Block, type ParsedDocument } from "./types.js";

export async function parsePdf(
  data: Buffer,
  onProgress?: (fraction: number) => void | Promise<void>,
): Promise<ParsedDocument> {
  const task = getDocument({
    data: new Uint8Array(data),
    // Metrics for the 14 standard PDF fonts, so glyph widths (and so column gaps) are right
    // for PDFs that reference those fonts without embedding them.
    standardFontDataUrl: STANDARD_FONTS,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  let pdf;
  try {
    pdf = await task.promise;
  } catch (err) {
    await task.destroy();
    const name = (err as { name?: string })?.name;
    if (name === "PasswordException") throw new UnreadableDocumentError("This PDF is password-protected. Remove the password and upload it again.");
    throw new UnreadableDocumentError("This PDF could not be read. It may be damaged.");
  }

  try {
    if (pdf.numPages > config.MAX_PDF_PAGES) {
      throw new UnreadableDocumentError(`This PDF has ${pdf.numPages} pages; the limit is ${config.MAX_PDF_PAGES}.`);
    }
    const pages: Line[][] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const items: TextItem[] = [];
      for (const raw of content.items) {
        if (!("str" in raw)) continue;
        const [a, b, , , e, f] = raw.transform as number[];
        items.push({
          text: raw.str,
          x: e,
          y: f,
          width: raw.width,
          fontSize: Math.hypot(a, b) || raw.height || 10,
        });
      }
      pages.push(groupIntoLines(items));
      page.cleanup();
      if (n % 5 === 0 || n === pdf.numPages) await onProgress?.(n / pdf.numPages);
    }

    const boilerplate = findBoilerplate(pages);
    const bodySize = dominantFontSize(pages);
    const blocks: Block[] = [];
    const emptyPages: number[] = [];
    pages.forEach((lines, idx) => {
      const kept = lines.filter((l) => !boilerplate.has(boilerplateKey(lineText(l))));
      const chars = kept.reduce((s, l) => s + lineText(l).length, 0);
      if (chars < 20) emptyPages.push(idx + 1);
      blocks.push(...linesToBlocks(kept, idx + 1, bodySize));
    });

    const warnings: string[] = [];
    if (emptyPages.length === pages.length) {
      throw new UnreadableDocumentError(
        "No text could be extracted from this PDF. It looks like a scanned image; text recognition (OCR) isn't supported yet.",
      );
    }
    if (emptyPages.length > 0) {
      warnings.push(
        `${emptyPages.length} page${emptyPages.length > 1 ? "s have" : " has"} no extractable text and can't be searched (scanned images?): ${formatPageList(emptyPages)}.`,
      );
    }
    return { blocks, pageCount: pdf.numPages, warnings };
  } finally {
    await task.destroy();
  }
}

function formatPageList(pages: number[]): string {
  const shown = pages.slice(0, 15).join(", ");
  return pages.length > 15 ? `${shown} and ${pages.length - 15} more` : shown;
}

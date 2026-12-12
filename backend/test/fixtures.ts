import { PDFDocument, StandardFonts } from "pdf-lib";

export interface PdfText {
  x: number;
  y: number;
  text: string;
  size?: number;
}

/** Build a real PDF with text drawn at exact positions, so tests exercise pdfjs end to end. */
export async function makePdf(pages: PdfText[][]): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const items of pages) {
    const page = pdf.addPage([612, 792]);
    for (const item of items) page.drawText(item.text, { x: item.x, y: item.y, size: item.size ?? 10, font });
  }
  return Buffer.from(await pdf.save());
}

/** A table drawn as positioned text: one row every 16pt, columns at the given x offsets. */
export function tableAt(top: number, columns: number[], rows: string[][]): PdfText[] {
  return rows.flatMap((row, r) => row.map((text, c) => ({ x: columns[c], y: top - r * 16, text })));
}

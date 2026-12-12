export type Block =
  | { kind: "heading"; text: string; page: number | null; level: number }
  | { kind: "paragraph"; text: string; page: number | null }
  | { kind: "table"; rows: string[][]; page: number | null };

export interface ParsedDocument {
  blocks: Block[];
  pageCount: number | null;
  /** Problems the user should know about, e.g. pages with no extractable text. */
  warnings: string[];
}

export class UnreadableDocumentError extends Error {}

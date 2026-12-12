import path from "node:path";

export type FileKind = "pdf" | "docx" | "text" | "markdown" | "csv";

const EXTENSIONS: Record<string, { kind: FileKind; mime: string }> = {
  ".pdf": { kind: "pdf", mime: "application/pdf" },
  ".docx": { kind: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  ".txt": { kind: "text", mime: "text/plain" },
  ".md": { kind: "markdown", mime: "text/markdown" },
  ".markdown": { kind: "markdown", mime: "text/markdown" },
  ".csv": { kind: "csv", mime: "text/csv" },
};

export const SUPPORTED_EXTENSIONS = Object.keys(EXTENSIONS);

/**
 * Decide the file type from its extension, then confirm it from the bytes.
 * The browser-supplied MIME type is ignored: it is easy to spoof and often wrong.
 */
export function detectFileKind(filename: string, data: Buffer): { kind: FileKind; mime: string } | { error: string } {
  const ext = path.extname(filename).toLowerCase();
  const entry = EXTENSIONS[ext];
  if (!entry) {
    return { error: `Unsupported file type "${ext || "none"}". Supported: PDF, DOCX, TXT, MD, CSV.` };
  }
  if (entry.kind === "pdf" && !data.subarray(0, 1024).toString("latin1").includes("%PDF-")) {
    return { error: "This file has a .pdf extension but is not a valid PDF." };
  }
  if (entry.kind === "docx" && !(data[0] === 0x50 && data[1] === 0x4b)) {
    return { error: "This file has a .docx extension but is not a valid Word document." };
  }
  if (entry.kind !== "pdf" && entry.kind !== "docx" && looksBinary(data)) {
    return { error: "This file looks like binary data, not text." };
  }
  return entry;
}

function looksBinary(data: Buffer): boolean {
  const sample = data.subarray(0, 8000);
  let nul = 0;
  for (const byte of sample) if (byte === 0) nul++;
  return nul > 0;
}

/** Title shown in the UI and used to match new versions: filename without extension. */
export function titleFromFilename(filename: string): string {
  const base = path.basename(filename);
  const ext = path.extname(base);
  const stem = (ext ? base.slice(0, -ext.length) : base).trim();
  // "Report v2", "Report_v1.3", "Report (1)" and "Report - final" are versions of "Report", so they
  // collide with it and the user is asked whether this is a new version.
  const stripped = stem.replace(VERSION_SUFFIX, "").trim();
  return (stripped || stem).slice(0, 200) || "Untitled";
}

const VERSION_SUFFIX = /(?:\s*\(\d+\)|[\s_-]+(?:v(?:er(?:sion)?)?[\s_.]?\d+(?:\.\d+)*|final|latest|copy))+$/i;

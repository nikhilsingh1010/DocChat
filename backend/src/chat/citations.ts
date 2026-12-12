import type { CitationRef } from "../rag/answer.js";
import type { RetrievedChunk } from "../rag/retrieve.js";

/** Inline marker stored in answer text and rendered as a clickable citation chip by the UI. */
export const citeMarker = (n: number) => `[[cite:${n}]]`;
export const CITE_MARKER_RE = /\[\[cite:(\d+)\]\]/g;

export interface NumberedCitation {
  number: number;
  chunk: RetrievedChunk;
  quotes: string[];
}

/**
 * Numbers cited passages in order of first appearance and collects the exact quotes the
 * model relied on from each. Several quotes from one passage share one number.
 */
export class CitationCollector {
  private byChunk = new Map<number, NumberedCitation>();

  constructor(private chunks: RetrievedChunk[]) {}

  /** Registers refs and returns the marker text to insert after the cited span. */
  add(refs: CitationRef[]): string {
    const numbers: number[] = [];
    for (const ref of refs) {
      const chunk = this.chunks[ref.chunkIndex];
      if (!chunk) continue;
      let entry = this.byChunk.get(ref.chunkIndex);
      if (!entry) {
        entry = { number: this.byChunk.size + 1, chunk, quotes: [] };
        this.byChunk.set(ref.chunkIndex, entry);
      }
      const quote = ref.quote.trim();
      if (quote && !entry.quotes.includes(quote)) entry.quotes.push(quote);
      if (!numbers.includes(entry.number)) numbers.push(entry.number);
    }
    return numbers.map(citeMarker).join("");
  }

  list(): NumberedCitation[] {
    return [...this.byChunk.values()].sort((a, b) => a.number - b.number);
  }
}

/** Plain text of an answer for use as conversation history (markers removed). */
export const stripMarkers = (text: string) => text.replace(CITE_MARKER_RE, "");

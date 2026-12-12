"use client";

import { Fragment, type ReactNode } from "react";
import type { Citation } from "@/lib/api";

/**
 * Renders an answer: paragraphs, bullet/numbered lists, simple tables, **bold**, and
 * [[cite:n]] markers as clickable citation chips. Builds React nodes directly (no HTML
 * injection), since answers can echo text from untrusted documents.
 */
export function AnswerText({
  text,
  citations,
  onCite,
}: {
  text: string;
  citations: Citation[];
  onCite: (c: Citation) => void;
}) {
  const byNumber = new Map(citations.map((c) => [c.number, c]));
  const blocks = toBlocks(text);
  return (
    <div className="space-y-3 text-[15px] leading-7 text-slate-800">
      {blocks.map((b, i) => {
        if (b.type === "list") {
          const List = b.ordered ? "ol" : "ul";
          return (
            <List key={i} className={b.ordered ? "list-decimal space-y-1 pl-6" : "list-disc space-y-1 pl-6"}>
              {b.items.map((item, j) => (
                <li key={j}>{inline(item, byNumber, onCite)}</li>
              ))}
            </List>
          );
        }
        if (b.type === "table") {
          return (
            <div key={i} className="overflow-x-auto">
              <table className="min-w-full border-collapse text-sm">
                <tbody>
                  {b.rows.map((row, r) => (
                    <tr key={r} className={r === 0 ? "bg-slate-50 font-medium" : ""}>
                      {row.map((cell, c) => (
                        <td key={c} className="border border-slate-200 px-2 py-1 align-top">
                          {inline(cell, byNumber, onCite)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (b.type === "heading") return <p key={i} className="font-semibold text-slate-900">{inline(b.text, byNumber, onCite)}</p>;
        return <p key={i}>{inline(b.text, byNumber, onCite)}</p>;
      })}
    </div>
  );
}

type Block =
  | { type: "paragraph"; text: string }
  | { type: "heading"; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "table"; rows: string[][] };

function toBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.split("\n");
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "paragraph", text: para.join(" ") });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const bullet = /^([-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (!line) {
      flush();
    } else if (/^#{1,6}\s+/.test(line)) {
      flush();
      blocks.push({ type: "heading", text: line.replace(/^#{1,6}\s+/, "") });
    } else if (line.startsWith("|") && line.endsWith("|")) {
      flush();
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const row = lines[i].trim();
        if (!/^\|?[\s:|-]+\|?$/.test(row)) rows.push(row.slice(1, -1).split("|").map((c) => c.trim()));
        i++;
      }
      i--;
      blocks.push({ type: "table", rows });
    } else if (bullet) {
      flush();
      const ordered = /\d/.test(bullet[1]);
      const last = blocks[blocks.length - 1];
      if (last?.type === "list" && last.ordered === ordered) last.items.push(bullet[2]);
      else blocks.push({ type: "list", ordered, items: [bullet[2]] });
    } else {
      // A continuation line of a list item belongs to that item.
      const last = blocks[blocks.length - 1];
      if (!para.length && last?.type === "list" && lines[i].startsWith("  ")) last.items[last.items.length - 1] += " " + line;
      else para.push(line);
    }
  }
  flush();
  return blocks;
}

function inline(text: string, byNumber: Map<number, Citation>, onCite: (c: Citation) => void): ReactNode[] {
  const parts = text.split(/(\[\[cite:\d+\]\]|\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    const cite = /^\[\[cite:(\d+)\]\]$/.exec(part);
    if (cite) {
      const n = Number(cite[1]);
      const c = byNumber.get(n);
      return (
        <button
          key={i}
          type="button"
          disabled={!c}
          onClick={() => c && onCite(c)}
          title={c ? `${c.document_title}${c.page_start ? `, page ${c.page_start}` : ""}` : "Source"}
          className="mx-0.5 inline-flex h-5 min-w-5 -translate-y-0.5 items-center justify-center rounded bg-indigo-100 px-1 align-middle text-[11px] font-semibold text-indigo-700 hover:bg-indigo-600 hover:text-white disabled:opacity-50"
        >
          {n}
        </button>
      );
    }
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

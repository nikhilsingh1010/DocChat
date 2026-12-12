"use client";

import type { ReactNode } from "react";
import { api, pageLabel, type Citation } from "@/lib/api";
import { Icons } from "./ui";

/** Shows the passage behind a citation, with the exact quoted text highlighted. */
export function SourcePanel({ citation, onClose }: { citation: Citation; onClose: () => void }) {
  const pages = pageLabel(citation.page_start, citation.page_end);
  const deleted = citation.is_current_version === null;
  const outdated = citation.is_current_version === false;
  return (
    <aside className="flex h-full w-full flex-col border-l border-slate-200 bg-white">
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Source [{citation.number}]</p>
          <h2 className="mt-1 truncate font-semibold text-slate-900" title={citation.document_title}>
            {citation.document_title}
          </h2>
          <p className="mt-0.5 text-sm text-slate-500">
            Version {citation.version_number}
            {pages && ` · ${pages}`}
          </p>
        </div>
        <button onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Close source">
          <Icons.X />
        </button>
      </div>

      <div className="scroll-thin flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {outdated && (
          <div className="flex gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
            <Icons.Warning className="mt-0.5 h-4 w-4 shrink-0" />
            This answer came from version {citation.version_number}. The document has been updated since; ask again to get an
            answer from the current version.
          </div>
        )}
        {deleted && (
          <div className="rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-600">This document has been deleted.</div>
        )}
        <div>
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">Passage</p>
          <div className="whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-[13px] leading-6 text-slate-700">
            {highlight(citation.chunk_text, citation.quotes)}
          </div>
          <p className="mt-2 text-xs text-slate-500">Highlighted: the exact text the answer relied on.</p>
        </div>
      </div>

      {!deleted && !outdated && (
        <div className="border-t border-slate-200 px-5 py-3">
          <a
            href={api.fileUrl(citation.document_id, citation.page_start)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-indigo-600 hover:underline"
          >
            Open original{citation.page_start ? ` at page ${citation.page_start}` : ""}
            <Icons.External className="h-3.5 w-3.5" />
          </a>
        </div>
      )}
    </aside>
  );
}

/** Wraps every occurrence of the quotes inside text in <mark>. */
function highlight(text: string, quotes: string[]): ReactNode[] {
  const ranges: [number, number][] = [];
  for (const q of quotes) {
    const needle = q.trim();
    if (needle.length < 3) continue;
    const at = text.indexOf(needle);
    if (at >= 0) ranges.push([at, at + needle.length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  const out: ReactNode[] = [];
  let pos = 0;
  merged.forEach(([s, e], i) => {
    if (s > pos) out.push(text.slice(pos, s));
    out.push(
      <mark key={i} className="rounded bg-yellow-200 px-0.5 text-slate-900">
        {text.slice(s, e)}
      </mark>,
    );
    pos = e;
  });
  if (pos < text.length) out.push(text.slice(pos));
  return out;
}

"use client";

import { useEffect, useRef, useState } from "react";
import { api, ApiError, formatBytes, type DocumentDetail } from "@/lib/api";
import { Button, Icons, Modal, Spinner, StatusBadge, useToast } from "./ui";

interface Props {
  documentId: string;
  /** Changes whenever the document list refreshes, so the panel re-reads progress. */
  refreshKey: string;
  onClose: () => void;
  onAsk: (question: string, documentId: string) => void;
  onChatWith: (documentId: string) => void;
  onUploadVersion: (file: File, documentId: string) => Promise<void>;
  onDeleted: (documentId: string) => void;
}

/** Everything about one document: what's in it (AI briefing), its versions, and actions. */
export function DocumentPanel({ documentId, refreshKey, onClose, onAsk, onChatWith, onUploadVersion, onDeleted }: Props) {
  const toast = useToast();
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getDocument(documentId)
      .then((r) => !cancelled && (setDoc(r.document), setError(null)))
      .catch((e) => !cancelled && setError(e instanceof ApiError ? e.message : "Couldn't load this document."));
    return () => {
      cancelled = true;
    };
  }, [documentId, refreshKey]);

  async function remove() {
    setDeleting(true);
    try {
      const { redactedMessages } = await api.deleteDocument(documentId);
      toast(
        redactedMessages > 0
          ? `Deleted. ${redactedMessages} earlier answer${redactedMessages > 1 ? "s" : ""} based on it ${redactedMessages > 1 ? "were" : "was"} removed too.`
          : "Document deleted.",
        "success",
      );
      onDeleted(documentId);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't delete the document.", "error");
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  const s = doc?.summary;
  return (
    <aside className="flex h-full w-full flex-col border-l border-slate-200 bg-white">
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Document</p>
          <h2 className="mt-1 break-words font-semibold text-slate-900">{doc?.title ?? "…"}</h2>
          {doc && (
            <p className="mt-0.5 text-sm text-slate-500">
              v{doc.version_number} · {doc.filename} · {formatBytes(doc.size_bytes)}
              {doc.page_count ? ` · ${doc.page_count} pages` : ""}
            </p>
          )}
        </div>
        <button onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Close document">
          <Icons.X />
        </button>
      </div>

      <div className="scroll-thin flex-1 space-y-6 overflow-y-auto px-5 py-4">
        {error && <p className="text-sm text-red-600">{error}</p>}
        {!doc && !error && <Spinner className="h-5 w-5 text-slate-400" />}

        {doc && doc.status !== "ready" && (
          <div className="rounded-lg border border-slate-200 p-4">
            <div className="flex items-center gap-2">
              <StatusBadge status={doc.status} progress={doc.progress} />
              <span className="text-sm text-slate-600">{doc.status_detail}</span>
            </div>
            {(doc.status === "processing" || doc.status === "queued") && (
              <div className="mt-3 h-1.5 overflow-hidden rounded bg-slate-100">
                <div className="h-full bg-indigo-500 transition-all" style={{ width: `${doc.progress}%` }} />
              </div>
            )}
            {doc.status === "failed" && (
              <Button
                className="mt-3"
                onClick={() => api.retryDocument(documentId).then(() => toast("Retrying…"), (e) => toast(e.message, "error"))}
              >
                Try again
              </Button>
            )}
            {doc.versions.length > 1 && doc.status !== "failed" && (
              <p className="mt-3 text-xs text-slate-500">
                The previous version no longer answers questions. Answers will use this version once it is ready.
              </p>
            )}
          </div>
        )}

        {doc && doc.warnings.length > 0 && (
          <div className="space-y-1 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {doc.warnings.map((w, i) => (
              <p key={i} className="flex gap-2">
                <Icons.Warning className="mt-0.5 h-4 w-4 shrink-0" />
                {w}
              </p>
            ))}
          </div>
        )}

        {doc?.status === "ready" && (
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => onChatWith(documentId)}>
              <Icons.Chat /> Ask about this document
            </Button>
          </div>
        )}

        {doc?.status === "ready" && !s && (
          <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-500">
            No AI briefing for this version (the AI was unavailable when it was indexed). Searching it is unaffected.
          </p>
        )}

        {s && (
          <section className="space-y-4">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900">What&apos;s in it</h3>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">{s.document_type}</span>
              </div>
              <p className="mt-2 text-sm leading-6 text-slate-700">{s.summary}</p>
              <p className="mt-2 text-xs text-slate-500">
                AI-written overview to help you get oriented. Check important details with a cited question.
                {s.coverage.truncated &&
                  ` Based on the first ${s.coverage.lastPageRead ? `${s.coverage.lastPageRead} pages` : "part"} of the document; questions still search all of it.`}
              </p>
            </div>
            {s.key_points.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Key points</h3>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700">
                  {s.key_points.map((k, i) => (
                    <li key={i}>{k}</li>
                  ))}
                </ul>
              </div>
            )}
            {s.watch_outs.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Worth double-checking</h3>
                <ul className="mt-2 space-y-1 text-sm text-amber-900">
                  {s.watch_outs.map((w, i) => (
                    <li key={i} className="flex gap-2">
                      <Icons.Warning className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                      {w}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {s.suggested_questions.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Questions you could ask</h3>
                <div className="mt-2 flex flex-col gap-1.5">
                  {s.suggested_questions.map((q, i) => (
                    <button
                      key={i}
                      onClick={() => onAsk(q, documentId)}
                      className="rounded-md border border-slate-200 px-3 py-2 text-left text-sm text-slate-700 hover:border-indigo-300 hover:bg-indigo-50"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {s.topics.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {s.topics.map((t, i) => (
                  <span key={i} className="rounded-full bg-slate-100 px-2.5 py-1 text-xs text-slate-600">
                    {t}
                  </span>
                ))}
              </div>
            )}
          </section>
        )}

        {doc && (
          <section>
            <h3 className="text-sm font-semibold text-slate-900">Versions</h3>
            <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200">
              {doc.versions.map((v) => (
                <li key={v.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0 truncate">
                    <span className="font-medium">v{v.version_number}</span>{" "}
                    <span className="text-slate-500">{v.filename}</span>
                  </span>
                  <span className="shrink-0 text-xs text-slate-500">
                    {v.status === "superseded" ? "Replaced" : v.status === "ready" ? "Current" : v.status}
                    {" · "}
                    {new Date(v.created_at).toLocaleDateString()}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-slate-500">Only the current version is used for answers. Replaced versions are not kept.</p>
          </section>
        )}
      </div>

      {doc && (
        <div className="flex items-center justify-between gap-2 border-t border-slate-200 px-5 py-3">
          <input
            ref={fileInput}
            type="file"
            className="hidden"
            accept=".pdf,.docx,.txt,.md,.markdown,.csv"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) await onUploadVersion(f, documentId);
            }}
          />
          <Button onClick={() => fileInput.current?.click()}>
            <Icons.Upload /> Upload new version
          </Button>
          <Button variant="ghost" className="text-red-600 hover:bg-red-50" onClick={() => setConfirmDelete(true)}>
            <Icons.Trash /> Delete
          </Button>
        </div>
      )}

      <Modal open={confirmDelete} onClose={() => !deleting && setConfirmDelete(false)} title={`Delete "${doc?.title}"?`}>
        <p>This permanently deletes:</p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>the file and all of its versions</li>
          <li>its extracted text and search index</li>
          <li>earlier answers that quoted it (they are replaced with a notice)</li>
        </ul>
        <p className="mt-3">This can&apos;t be undone.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => setConfirmDelete(false)} disabled={deleting}>
            Cancel
          </Button>
          <Button variant="danger" onClick={remove} disabled={deleting}>
            {deleting ? <Spinner /> : <Icons.Trash />} Delete permanently
          </Button>
        </div>
      </Modal>
    </aside>
  );
}

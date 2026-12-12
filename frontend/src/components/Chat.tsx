"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { pageLabel, type Citation, type DocumentItem, type Message } from "@/lib/api";
import { AnswerText } from "./AnswerText";
import { Button, cx, Icons } from "./ui";

export interface StreamingAnswer {
  status: string;
  text: string;
  citations: Citation[];
}

interface Props {
  messages: Message[];
  streaming: StreamingAnswer | null;
  documents: DocumentItem[];
  scope: string[];
  llmConfigured: boolean;
  onScopeChange: (ids: string[]) => void;
  onAsk: (question: string) => void;
  onStop: () => void;
  onCite: (c: Citation) => void;
  onUploadClick: () => void;
}

export function Chat(p: Props) {
  const bottom = useRef<HTMLDivElement>(null);
  const ready = p.documents.filter((d) => d.status === "ready");
  const processing = p.documents.filter((d) => d.status === "queued" || d.status === "processing");

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [p.messages.length, p.streaming?.text.length]);

  const empty = p.messages.length === 0 && !p.streaming;
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <div className="scroll-thin flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-6 py-8">
          {empty ? (
            <EmptyState documents={p.documents} readyCount={ready.length} processing={processing.length} onUploadClick={p.onUploadClick} />
          ) : (
            <div className="space-y-8">
              {p.messages.map((m) => (
                <MessageView key={m.id} message={m} onCite={p.onCite} documents={p.documents} />
              ))}
              {p.streaming && <StreamingView answer={p.streaming} onCite={p.onCite} />}
            </div>
          )}
          <div ref={bottom} />
        </div>
      </div>
      <Composer {...p} ready={ready} />
    </div>
  );
}

function EmptyState({
  documents,
  readyCount,
  processing,
  onUploadClick,
}: {
  documents: DocumentItem[];
  readyCount: number;
  processing: number;
  onUploadClick: () => void;
}) {
  if (documents.length === 0) {
    return (
      <div className="mt-16 text-center">
        <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-indigo-50 text-indigo-600">
          <Icons.Upload className="h-6 w-6" />
        </div>
        <h1 className="mt-4 text-xl font-semibold">Upload a document to get started</h1>
        <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
          PDF, Word, Markdown, text or CSV, up to 50 MB. Long PDFs with tables are fine. Each document gets a short briefing
          so you know what&apos;s in it.
        </p>
        <Button variant="primary" className="mt-6" onClick={onUploadClick}>
          <Icons.Upload /> Upload documents
        </Button>
      </div>
    );
  }
  return (
    <div className="mt-16 text-center">
      <h1 className="text-xl font-semibold">Ask a question about your documents</h1>
      <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
        Answers come only from your documents, and every claim links to the passage it came from. If the answer isn&apos;t in
        them, you&apos;ll be told.
      </p>
      <p className="mt-4 text-xs text-slate-500">
        {readyCount} document{readyCount === 1 ? "" : "s"} ready
        {processing > 0 && ` · ${processing} still processing`}
      </p>
    </div>
  );
}

function MessageView({ message, onCite, documents }: { message: Message; onCite: (c: Citation) => void; documents: DocumentItem[] }) {
  if (message.role === "user") {
    const scoped = (message.scope_document_ids ?? [])
      .map((id) => documents.find((d) => d.id === id)?.title)
      .filter(Boolean);
    return (
      <div className="flex flex-col items-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2.5 text-[15px] text-white">
          {message.content}
        </div>
        {scoped.length > 0 && <p className="mt-1 text-xs text-slate-500">In: {scoped.join(", ")}</p>}
      </div>
    );
  }
  if (message.status === "redacted") {
    return <p className="text-sm italic text-slate-500">{message.content}</p>;
  }
  if (message.status === "error") {
    return (
      <div className="flex gap-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
        <Icons.Warning className="mt-0.5 h-4 w-4 shrink-0" />
        <span>No answer: {message.content}</span>
      </div>
    );
  }
  if (message.status === "not_found") {
    return (
      <div className="flex gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3">
        <Icons.Search className="mt-0.5 h-5 w-5 shrink-0 text-slate-400" />
        <div>
          <p className="text-sm font-medium text-slate-900">Not found in your documents</p>
          <p className="mt-1 text-sm text-slate-600">{message.content}</p>
        </div>
      </div>
    );
  }
  return (
    <div>
      {message.status === "ungrounded" && (
        <div className="mb-3 flex gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <Icons.Warning className="mt-0.5 h-4 w-4 shrink-0" />
          This reply isn&apos;t linked to any passage in your documents. Don&apos;t rely on it without checking.
        </div>
      )}
      <AnswerText text={message.content} citations={message.citations} onCite={onCite} />
      {message.citations.length > 0 && <SourceList citations={message.citations} onCite={onCite} />}
    </div>
  );
}

function SourceList({ citations, onCite }: { citations: Citation[]; onCite: (c: Citation) => void }) {
  return (
    <div className="mt-4 flex flex-wrap gap-2">
      {citations.map((c) => (
        <button
          key={c.number}
          onClick={() => onCite(c)}
          className={cx(
            "flex max-w-full items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-xs hover:border-indigo-300 hover:bg-indigo-50",
            c.is_current_version === false ? "border-amber-200 bg-amber-50/50" : "border-slate-200 bg-white",
          )}
        >
          <span className="grid h-4 min-w-4 place-items-center rounded bg-indigo-100 px-1 text-[10px] font-semibold text-indigo-700">
            {c.number}
          </span>
          <span className="truncate font-medium text-slate-700">{c.document_title}</span>
          <span className="shrink-0 text-slate-500">
            {pageLabel(c.page_start, c.page_end) ?? `v${c.version_number}`}
            {c.is_current_version === false && " · older version"}
          </span>
        </button>
      ))}
    </div>
  );
}

function StreamingView({ answer, onCite }: { answer: StreamingAnswer; onCite: (c: Citation) => void }) {
  return (
    <div>
      {answer.text ? (
        <AnswerText text={answer.text} citations={answer.citations} onCite={onCite} />
      ) : (
        <p className="flex items-center gap-2 text-sm text-slate-500">
          <span className="flex gap-1">
            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-slate-400" />
            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-slate-400 [animation-delay:0.2s]" />
            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-slate-400 [animation-delay:0.4s]" />
          </span>
          {answer.status}…
        </p>
      )}
    </div>
  );
}

function Composer(p: Props & { ready: DocumentItem[] }) {
  const [text, setText] = useState("");
  const [picker, setPicker] = useState(false);
  const busy = Boolean(p.streaming);
  const canSend = text.trim().length > 0 && !busy && p.ready.length > 0 && p.llmConfigured;

  function send() {
    if (!canSend) return;
    p.onAsk(text.trim());
    setText("");
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }
  const scoped = p.scope.map((id) => p.documents.find((d) => d.id === id)).filter((d): d is DocumentItem => Boolean(d));

  return (
    <div className="border-t border-slate-200 bg-white">
      <div className="mx-auto w-full max-w-3xl px-6 py-4">
        {!p.llmConfigured && (
          <p className="mb-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
            Answers are disabled: the server has no ANTHROPIC_API_KEY. Uploading still works.
          </p>
        )}
        <div className="relative mb-2 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-slate-500">Searching:</span>
          {scoped.length === 0 ? (
            <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700">All documents</span>
          ) : (
            scoped.map((d) => (
              <span key={d.id} className="flex items-center gap-1 rounded-full bg-indigo-50 py-0.5 pl-2 pr-1 font-medium text-indigo-700">
                <span className="max-w-48 truncate">{d.title}</span>
                <button
                  onClick={() => p.onScopeChange(p.scope.filter((x) => x !== d.id))}
                  className="rounded-full p-0.5 hover:bg-indigo-100"
                  aria-label={`Stop limiting to ${d.title}`}
                >
                  <Icons.X className="h-3 w-3" />
                </button>
              </span>
            ))
          )}
          {p.ready.length > 1 && (
            <button onClick={() => setPicker((v) => !v)} className="rounded px-1.5 py-0.5 font-medium text-indigo-600 hover:bg-indigo-50">
              {scoped.length ? "Change" : "Choose documents"}
            </button>
          )}
          {picker && (
            <div className="absolute bottom-7 left-0 z-10 max-h-64 w-80 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-lg">
              <button
                onClick={() => {
                  p.onScopeChange([]);
                  setPicker(false);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-slate-50"
              >
                <Icons.Layers /> All documents
              </button>
              {p.ready.map((d) => {
                const on = p.scope.includes(d.id);
                return (
                  <label key={d.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => p.onScopeChange(on ? p.scope.filter((x) => x !== d.id) : [...p.scope, d.id])}
                    />
                    <span className="truncate">{d.title}</span>
                  </label>
                );
              })}
            </div>
          )}
        </div>
        <div className="flex items-end gap-2 rounded-xl border border-slate-300 bg-white p-2 shadow-sm focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-100">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            rows={1}
            maxLength={4000}
            placeholder={p.ready.length ? "Ask a question about your documents…" : "Upload a document first, then ask about it"}
            disabled={!p.ready.length}
            className="max-h-40 min-h-[40px] flex-1 resize-none bg-transparent px-2 py-2 text-[15px] outline-none placeholder:text-slate-400"
          />
          {busy ? (
            <Button onClick={p.onStop} title="Stop">
              <Icons.Stop /> Stop
            </Button>
          ) : (
            <Button variant="primary" onClick={send} disabled={!canSend} aria-label="Send">
              <Icons.Send />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

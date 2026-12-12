"use client";

import { useRef, useState } from "react";
import type { Conversation, DocumentItem } from "@/lib/api";
import { Button, cx, Icons, Spinner, StatusBadge } from "./ui";

export const ACCEPT = ".pdf,.docx,.txt,.md,.markdown,.csv";

interface Props {
  email: string;
  documents: DocumentItem[];
  conversations: Conversation[];
  activeConversationId: string | null;
  selectedDocumentId: string | null;
  uploading: boolean;
  onUpload: (files: File[]) => void;
  onSelectDocument: (id: string) => void;
  onSelectConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  onNewChat: () => void;
  onLogout: () => void;
  onDeleteAccount: () => void;
}

export function Sidebar(p: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [menu, setMenu] = useState(false);

  return (
    <nav
      className={cx("flex h-full flex-col border-r border-slate-200 bg-white", dragging && "ring-2 ring-inset ring-indigo-400")}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files.length) p.onUpload([...e.dataTransfer.files]);
      }}
    >
      <div className="flex items-center justify-between px-4 py-4">
        <span className="flex items-center gap-2 font-semibold">
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-indigo-600 text-xs font-bold text-white">D</span>
          DocChat
        </span>
        <Button variant="ghost" className="px-2 py-1.5" onClick={p.onNewChat} title="New chat">
          <Icons.Plus /> New chat
        </Button>
      </div>

      <div className="scroll-thin flex-1 overflow-y-auto px-2">
        <div className="flex items-center justify-between px-2 pb-1 pt-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Documents</h2>
          <button
            onClick={() => input.current?.click()}
            disabled={p.uploading}
            className="flex items-center gap-1 rounded px-1.5 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50 disabled:opacity-50"
          >
            {p.uploading ? <Spinner className="h-3.5 w-3.5" /> : <Icons.Upload className="h-3.5 w-3.5" />} Upload
          </button>
          <input
            ref={input}
            type="file"
            multiple
            accept={ACCEPT}
            className="hidden"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              if (files.length) p.onUpload(files);
            }}
          />
        </div>
        {p.documents.length === 0 ? (
          <button
            onClick={() => input.current?.click()}
            className="mx-2 mt-1 w-[calc(100%-1rem)] rounded-lg border border-dashed border-slate-300 px-3 py-5 text-center text-xs text-slate-500 hover:border-indigo-400 hover:text-indigo-600"
          >
            Drop files here or click to upload
            <br />
            PDF, Word, Markdown, text, CSV
          </button>
        ) : (
          <ul className="space-y-0.5">
            {p.documents.map((d) => (
              <li key={d.id}>
                <button
                  onClick={() => p.onSelectDocument(d.id)}
                  className={cx(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm",
                    p.selectedDocumentId === d.id ? "bg-indigo-50 text-indigo-900" : "text-slate-700 hover:bg-slate-100",
                  )}
                >
                  <Icons.File className="h-4 w-4 shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1 truncate" title={d.title}>
                    {d.title}
                  </span>
                  {(d.version_number ?? 1) > 1 && <span className="text-[11px] text-slate-400">v{d.version_number}</span>}
                  <StatusBadge status={d.status} progress={d.progress} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <h2 className="px-2 pb-1 pt-6 text-xs font-semibold uppercase tracking-wide text-slate-500">Chats</h2>
        {p.conversations.length === 0 ? (
          <p className="px-2 text-xs text-slate-400">No chats yet.</p>
        ) : (
          <ul className="space-y-0.5 pb-4">
            {p.conversations.map((c) => (
              <li key={c.id} className="group relative">
                <button
                  onClick={() => p.onSelectConversation(c.id)}
                  className={cx(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 pr-8 text-left text-sm",
                    p.activeConversationId === c.id ? "bg-slate-100 font-medium text-slate-900" : "text-slate-600 hover:bg-slate-100",
                  )}
                >
                  <span className="truncate">{c.title}</span>
                </button>
                <button
                  onClick={() => p.onDeleteConversation(c.id)}
                  className="absolute right-1 top-1 hidden rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-red-600 group-hover:block"
                  aria-label={`Delete chat ${c.title}`}
                >
                  <Icons.Trash className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="relative border-t border-slate-200 px-3 py-3">
        <button onClick={() => setMenu((m) => !m)} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-slate-100">
          <span className="grid h-7 w-7 place-items-center rounded-full bg-slate-200 text-xs font-semibold uppercase text-slate-600">
            {p.email[0]}
          </span>
          <span className="truncate text-slate-700">{p.email}</span>
        </button>
        {menu && (
          <div className="absolute bottom-14 left-3 right-3 rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
            <button onClick={p.onLogout} className="flex w-full items-center gap-2 px-3 py-2 text-sm text-slate-700 hover:bg-slate-50">
              <Icons.Logout /> Sign out
            </button>
            <button
              onClick={() => {
                setMenu(false);
                p.onDeleteAccount();
              }}
              className="flex w-full items-center gap-2 px-3 py-2 text-sm text-red-600 hover:bg-red-50"
            >
              <Icons.Trash /> Delete account and all data
            </button>
          </div>
        )}
      </div>
    </nav>
  );
}

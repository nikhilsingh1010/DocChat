"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Chat, type StreamingAnswer } from "@/components/Chat";
import { DocumentPanel } from "@/components/DocumentPanel";
import { ACCEPT, Sidebar } from "@/components/Sidebar";
import { SourcePanel } from "@/components/SourcePanel";
import { Button, Modal, Spinner, ToastProvider, useToast } from "@/components/ui";
import { api, ApiError, askQuestion, type Citation, type Conversation, type DocumentItem, type Message } from "@/lib/api";

export default function WorkspacePage() {
  return (
    <ToastProvider>
      <Workspace />
    </ToastProvider>
  );
}

type Panel = { kind: "document"; id: string } | { kind: "source"; citation: Citation } | null;
type Conflict = { file: File; documentId: string; title: string; resolve: (choice: "new_version" | "new_document" | null) => void };

function Workspace() {
  const router = useRouter();
  const toast = useToast();
  const [user, setUser] = useState<{ email: string } | null>(null);
  const [llmConfigured, setLlmConfigured] = useState(true);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [streaming, setStreaming] = useState<StreamingAnswer | null>(null);
  const [scope, setScope] = useState<string[]>([]);
  const [panel, setPanel] = useState<Panel>(null);
  const [uploading, setUploading] = useState(false);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [deleteAccount, setDeleteAccount] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const uploadInput = useRef<HTMLInputElement>(null);

  // ---- Session ----
  useEffect(() => {
    api
      .me()
      .then((r) => setUser(r.user))
      .catch(() => router.replace("/login"));
    api.health().then((h) => setLlmConfigured(h.llmConfigured), () => {});
  }, [router]);

  // ---- Documents: poll quickly while anything is processing ----
  const refreshDocuments = useCallback(async () => {
    try {
      const { documents } = await api.listDocuments();
      setDocuments(documents);
      return documents;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) router.replace("/login");
      return null;
    }
  }, [router]);

  const busyDocs = documents.some((d) => d.status === "queued" || d.status === "processing");
  useEffect(() => {
    if (!user) return;
    void refreshDocuments();
    api.listConversations().then((r) => setConversations(r.conversations), () => {});
  }, [user, refreshDocuments]);
  useEffect(() => {
    if (!busyDocs) return;
    const t = setInterval(refreshDocuments, 1500);
    return () => clearInterval(t);
  }, [busyDocs, refreshDocuments]);

  // Drop scope entries for documents that no longer exist.
  useEffect(() => {
    setScope((s) => s.filter((id) => documents.some((d) => d.id === id)));
  }, [documents]);

  // ---- Uploads ----
  const uploadOne = useCallback(
    async (file: File, opts: { mode?: "auto" | "new_version" | "new_document"; documentId?: string } = {}) => {
      try {
        const r = await api.upload(file, opts);
        toast(r.versionNumber > 1 ? `Uploaded "${file.name}" as version ${r.versionNumber}.` : `Uploaded "${file.name}".`, "success");
        return r;
      } catch (e) {
        if (e instanceof ApiError && e.code === "title_exists" && e.details?.documentId) {
          const choice = await new Promise<"new_version" | "new_document" | null>((resolve) =>
            setConflict({ file, documentId: String(e.details!.documentId), title: String(e.details!.title ?? file.name), resolve }),
          );
          setConflict(null);
          if (choice === "new_version") return uploadOne(file, { mode: "new_version", documentId: String(e.details!.documentId) });
          if (choice === "new_document") return uploadOne(file, { mode: "new_document" });
          return null;
        }
        toast(`${file.name}: ${e instanceof ApiError ? e.message : "upload failed"}`, "error");
        return null;
      }
    },
    [toast],
  );

  const uploadFiles = useCallback(
    async (files: File[]) => {
      setUploading(true);
      for (const f of files) await uploadOne(f);
      setUploading(false);
      await refreshDocuments();
    },
    [uploadOne, refreshDocuments],
  );

  // ---- Conversations ----
  async function openConversation(id: string) {
    abortRef.current?.abort();
    setStreaming(null);
    setActiveId(id);
    setPanel(null);
    try {
      const r = await api.getConversation(id);
      setMessages(r.messages);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't open that chat.", "error");
    }
  }

  function newChat() {
    abortRef.current?.abort();
    setStreaming(null);
    setActiveId(null);
    setMessages([]);
    setPanel(null);
  }

  async function removeConversation(id: string) {
    try {
      await api.deleteConversation(id);
      setConversations((c) => c.filter((x) => x.id !== id));
      if (activeId === id) newChat();
    } catch {
      toast("Couldn't delete that chat.", "error");
    }
  }

  // ---- Asking ----
  async function ask(question: string, scopeOverride?: string[]) {
    const docIds = scopeOverride ?? scope;
    let conversationId = activeId;
    if (!conversationId) {
      try {
        const { conversation } = await api.createConversation();
        conversationId = conversation.id;
        setActiveId(conversation.id);
        setConversations((c) => [conversation, ...c]);
      } catch (e) {
        toast(e instanceof ApiError ? e.message : "Couldn't start a chat.", "error");
        return;
      }
    }
    const userMessage: Message = {
      id: `local-${Date.now()}`,
      role: "user",
      content: question,
      status: "grounded",
      scope_document_ids: docIds.length ? docIds : null,
      created_at: new Date().toISOString(),
      citations: [],
    };
    setMessages((m) => [...m, userMessage]);
    const live: StreamingAnswer = { status: "Searching your documents", text: "", citations: [] };
    setStreaming({ ...live });

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      for await (const ev of askQuestion(conversationId, question, docIds, controller.signal)) {
        if (ev.event === "status") live.status = ev.data.text;
        else if (ev.event === "delta") live.text += ev.data.text;
        else if (ev.event === "citation") live.citations = [...live.citations, ev.data];
        else if (ev.event === "done") {
          setMessages((m) => [...m, ev.data.message]);
          setStreaming(null);
          refreshConversations();
          return;
        } else if (ev.event === "error") {
          throw new ApiError(500, ev.data.message);
        }
        setStreaming({ ...live });
      }
      setStreaming(null);
    } catch (e) {
      setStreaming(null);
      if (controller.signal.aborted) return;
      setMessages((m) => [
        ...m,
        {
          id: `err-${Date.now()}`,
          role: "assistant",
          content: e instanceof ApiError ? e.message : "The connection was lost before the answer finished.",
          status: "error",
          scope_document_ids: null,
          created_at: new Date().toISOString(),
          citations: [],
        },
      ]);
    }
  }

  function refreshConversations() {
    api.listConversations().then((r) => setConversations(r.conversations), () => {});
  }

  function stop() {
    abortRef.current?.abort();
    setStreaming(null);
  }

  if (!user) {
    return (
      <div className="grid h-full place-items-center">
        <Spinner className="h-6 w-6 text-slate-400" />
      </div>
    );
  }

  const panelOpen = panel !== null;
  return (
    <div className="flex h-full">
      <div className="w-72 shrink-0">
        <Sidebar
          email={user.email}
          documents={documents}
          conversations={conversations}
          activeConversationId={activeId}
          selectedDocumentId={panel?.kind === "document" ? panel.id : null}
          uploading={uploading}
          onUpload={uploadFiles}
          onSelectDocument={(id) => setPanel({ kind: "document", id })}
          onSelectConversation={openConversation}
          onDeleteConversation={removeConversation}
          onNewChat={newChat}
          onLogout={async () => {
            await api.logout().catch(() => {});
            router.replace("/login");
          }}
          onDeleteAccount={() => setDeleteAccount(true)}
        />
      </div>

      <main className="flex min-w-0 flex-1">
        <Chat
          messages={messages}
          streaming={streaming}
          documents={documents}
          scope={scope}
          llmConfigured={llmConfigured}
          onScopeChange={setScope}
          onAsk={(q) => ask(q)}
          onStop={stop}
          onCite={(c) => setPanel({ kind: "source", citation: c })}
          onUploadClick={() => uploadInput.current?.click()}
        />
        <input
          ref={uploadInput}
          type="file"
          multiple
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            if (files.length) void uploadFiles(files);
          }}
        />
        {panelOpen && (
          <div className="w-[420px] shrink-0">
            {panel.kind === "document" ? (
              <DocumentPanel
                key={panel.id}
                documentId={panel.id}
                refreshKey={JSON.stringify(documents.find((d) => d.id === panel.id) ?? null)}
                onClose={() => setPanel(null)}
                onAsk={(q, id) => {
                  setScope([id]);
                  void ask(q, [id]);
                }}
                onChatWith={(id) => {
                  setScope([id]);
                  toast("Questions will now search only this document.");
                }}
                onUploadVersion={async (file, id) => {
                  setUploading(true);
                  await uploadOne(file, { mode: "new_version", documentId: id });
                  setUploading(false);
                  await refreshDocuments();
                }}
                onDeleted={async (id) => {
                  setPanel(null);
                  await refreshDocuments();
                  setScope((s) => s.filter((x) => x !== id));
                  if (activeId) {
                    const r = await api.getConversation(activeId).catch(() => null);
                    if (r) setMessages(r.messages);
                  }
                }}
              />
            ) : (
              <SourcePanel citation={panel.citation} onClose={() => setPanel(null)} />
            )}
          </div>
        )}
      </main>

      <Modal open={conflict !== null} onClose={() => conflict?.resolve(null)} title="This document already exists">
        <p>
          You already have <strong>&ldquo;{conflict?.title}&rdquo;</strong>. Is <strong>{conflict?.file.name}</strong> a newer
          version of it?
        </p>
        <p className="mt-2">A new version replaces the old one: only the new version will be used for answers.</p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button onClick={() => conflict?.resolve(null)}>Cancel</Button>
          <Button onClick={() => conflict?.resolve("new_document")}>Keep both</Button>
          <Button variant="primary" onClick={() => conflict?.resolve("new_version")}>
            Replace with new version
          </Button>
        </div>
      </Modal>

      <DeleteAccountDialog open={deleteAccount} onClose={() => setDeleteAccount(false)} onDeleted={() => router.replace("/")} />
    </div>
  );
}

function DeleteAccountDialog({ open, onClose, onDeleted }: { open: boolean; onClose: () => void; onDeleted: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={() => !busy && onClose()} title="Delete your account?">
      <p>This permanently deletes your account, every document and version, all chats, and the search index. It can&apos;t be undone.</p>
      <form
        className="mt-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await api.deleteAccount(password);
            onDeleted();
          } catch (err) {
            setError(err instanceof ApiError ? err.message : "Couldn't delete the account.");
            setBusy(false);
          }
        }}
      >
        <label className="block text-sm font-medium text-slate-700">
          Confirm with your password
          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-red-500"
          />
        </label>
        {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" disabled={busy || !password}>
            {busy ? <Spinner /> : null} Delete everything
          </Button>
        </div>
      </form>
    </Modal>
  );
}

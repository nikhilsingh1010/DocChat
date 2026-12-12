// Typed client for the Express API. All requests are same-origin (/api is proxied by Next),
// so the httpOnly session cookie is sent automatically.

export type VersionStatus = "queued" | "processing" | "ready" | "failed" | "superseded";

export interface DocumentSummary {
  summary: string;
  document_type: string;
  key_points: string[];
  topics: string[];
  suggested_questions: string[];
  watch_outs: string[];
  coverage: { truncated: boolean; charsRead: number; totalChars: number; lastPageRead: number | null };
}

export interface DocumentItem {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  version_id: string | null;
  version_number: number | null;
  filename: string | null;
  mime_type: string | null;
  size_bytes: string | number | null;
  status: VersionStatus | null;
  progress: number;
  status_detail: string | null;
  page_count: number | null;
  chunk_count: number | null;
  warnings: string[];
  has_summary: boolean;
}

export interface DocumentDetail extends DocumentItem {
  summary: DocumentSummary | null;
  versions: { id: string; version_number: number; filename: string; size_bytes: string; status: VersionStatus; created_at: string }[];
}

export interface Citation {
  number: number;
  document_id: string;
  document_title: string;
  version_number: number;
  page_start: number | null;
  page_end: number | null;
  quotes: string[];
  chunk_text: string;
  is_current_version: boolean | null;
}

export type MessageStatus = "grounded" | "not_found" | "ungrounded" | "redacted" | "error";

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus;
  scope_document_ids: string[] | null;
  created_at: string;
  citations: Citation[];
}

export interface Conversation {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  const res = await fetch(`/api${path}`, { ...init, headers, credentials: "same-origin" });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = data?.error ?? {};
    throw new ApiError(res.status, err.message ?? `Request failed (${res.status})`, err.code, err.details);
  }
  return data as T;
}

const json = (body: unknown) => JSON.stringify(body);

export const api = {
  me: () => request<{ user: { id: string; email: string } }>("/auth/me"),
  signup: (email: string, password: string) =>
    request<{ user: { id: string; email: string } }>("/auth/signup", { method: "POST", body: json({ email, password }) }),
  login: (email: string, password: string) =>
    request<{ user: { id: string; email: string } }>("/auth/login", { method: "POST", body: json({ email, password }) }),
  logout: () => request<void>("/auth/logout", { method: "POST" }),
  deleteAccount: (password: string) => request<void>("/auth/account", { method: "DELETE", body: json({ password }) }),
  health: () => request<{ ok: boolean; llmConfigured: boolean }>("/health"),

  listDocuments: () => request<{ documents: DocumentItem[] }>("/documents"),
  getDocument: (id: string) => request<{ document: DocumentDetail }>(`/documents/${id}`),
  upload: (file: File, opts: { mode?: "auto" | "new_version" | "new_document"; documentId?: string } = {}) => {
    const form = new FormData();
    form.append("mode", opts.mode ?? "auto");
    if (opts.documentId) form.append("documentId", opts.documentId);
    form.append("file", file);
    return request<{ documentId: string; versionId: string; versionNumber: number }>("/documents", {
      method: "POST",
      body: form,
    });
  },
  deleteDocument: (id: string) => request<{ redactedMessages: number }>(`/documents/${id}`, { method: "DELETE" }),
  retryDocument: (id: string) => request<{ ok: boolean }>(`/documents/${id}/retry`, { method: "POST" }),
  fileUrl: (id: string, page?: number | null) => `/api/documents/${id}/file${page ? `#page=${page}` : ""}`,

  listConversations: () => request<{ conversations: Conversation[] }>("/conversations"),
  createConversation: () => request<{ conversation: Conversation }>("/conversations", { method: "POST" }),
  getConversation: (id: string) =>
    request<{ conversation: Conversation; messages: Message[] }>(`/conversations/${id}`),
  deleteConversation: (id: string) => request<void>(`/conversations/${id}`, { method: "DELETE" }),
};

export type StreamEvent =
  | { event: "status"; data: { text: string } }
  | { event: "delta"; data: { text: string } }
  | { event: "citation"; data: Citation }
  | { event: "done"; data: { message: Message } }
  | { event: "error"; data: { message: string } };

/** POSTs a question and yields server-sent events as they arrive. */
export async function* askQuestion(
  conversationId: string,
  content: string,
  documentIds: string[],
  signal: AbortSignal,
): AsyncGenerator<StreamEvent> {
  const res = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: json({ content, documentIds: documentIds.length ? documentIds : undefined }),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data?.error?.message ?? "The question couldn't be sent.", data?.error?.code);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of frame.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7);
        else if (line.startsWith("data: ")) data.push(line.slice(6));
      }
      if (data.length) yield { event, data: JSON.parse(data.join("\n")) } as StreamEvent;
    }
  }
}

export function formatBytes(n: number | string | null): string {
  const v = Number(n ?? 0);
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(0)} KB`;
  return `${(v / 1024 / 1024).toFixed(1)} MB`;
}

export function pageLabel(start: number | null, end: number | null): string | null {
  if (start === null) return null;
  return end && end !== start ? `pp. ${start}–${end}` : `p. ${start}`;
}

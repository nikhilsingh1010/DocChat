import { Router, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool, withTransaction } from "../db/pool.js";
import { REDACTED_ANSWER } from "../documents/service.js";
import { HttpError, notFound, parse, userIdOf, uuidParam } from "../lib/http.js";
import { describeLlmError, llm } from "../llm/client.js";
import { buildMessages, NOT_FOUND_PREFIX, standaloneQuery, streamAnswer } from "../rag/answer.js";
import { retrieve } from "../rag/retrieve.js";
import { CitationCollector, stripMarkers } from "./citations.js";

export const chatRouter = Router();

const NO_MATCHES =
  "I couldn't find anything in your documents that answers this. Try rephrasing, or check that the right document is uploaded and finished processing.";

const chatLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  keyGenerator: (req) => req.userId ?? "anon",
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { message: "You're sending questions too quickly. Wait a moment and try again." } },
});

async function ownedConversation(userId: string, id: string) {
  const { rows } = await pool.query("SELECT id, title FROM conversations WHERE id = $1 AND user_id = $2", [id, userId]);
  if (!rows[0]) throw notFound("Conversation not found.");
  return rows[0] as { id: string; title: string };
}

chatRouter.get("/", async (req, res) => {
  const { rows } = await pool.query(
    "SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 200",
    [userIdOf(req)],
  );
  res.json({ conversations: rows });
});

chatRouter.post("/", async (req, res) => {
  const { rows } = await pool.query(
    "INSERT INTO conversations(user_id) VALUES ($1) RETURNING id, title, created_at, updated_at",
    [userIdOf(req)],
  );
  res.status(201).json({ conversation: rows[0] });
});

chatRouter.get("/:id", async (req, res) => {
  const userId = userIdOf(req);
  const conversation = await ownedConversation(userId, parse(uuidParam, req.params.id));
  const { rows: messages } = await pool.query(
    `SELECT id, role, content, status, scope_document_ids, created_at
       FROM messages WHERE conversation_id = $1 AND user_id = $2 ORDER BY created_at`,
    [conversation.id, userId],
  );
  const { rows: citations } = await pool.query(
    `SELECT c.message_id, c.number, c.document_id, c.document_title, c.version_number, c.page_start, c.page_end,
            c.quotes, c.chunk_text, (d.current_version_id = c.version_id) AS is_current_version
       FROM citations c
       JOIN messages m ON m.id = c.message_id
       LEFT JOIN documents d ON d.id = c.document_id
      WHERE m.conversation_id = $1 AND c.user_id = $2
      ORDER BY c.number`,
    [conversation.id, userId],
  );
  res.json({
    conversation,
    messages: messages.map((m) => ({
      ...m,
      citations: citations.filter((c) => c.message_id === m.id).map(({ message_id: _, ...c }) => c),
    })),
  });
});

chatRouter.delete("/:id", async (req, res) => {
  const { rowCount } = await pool.query("DELETE FROM conversations WHERE id = $1 AND user_id = $2", [
    parse(uuidParam, req.params.id),
    userIdOf(req),
  ]);
  if (!rowCount) throw notFound("Conversation not found.");
  res.status(204).end();
});

/**
 * Ask a question. Responds with a server-sent event stream:
 *   status  -> progress text ("Searching your documents")
 *   delta   -> answer text, including [[cite:n]] markers
 *   citation-> details for citation n, sent when it first appears
 *   done    -> the saved message (final status, citations)
 *   error   -> a user-readable error
 */
chatRouter.post("/:id/messages", chatLimiter, async (req, res) => {
  const userId = userIdOf(req);
  const conversation = await ownedConversation(userId, parse(uuidParam, req.params.id));
  const body = parse(
    z.object({
      content: z.string().trim().min(1, "Ask a question").max(4000),
      documentIds: z.array(uuidParam).max(100).optional(),
    }),
    req.body,
  );
  llm(); // fail fast with a clear 503 if the AI service isn't configured

  // Scope to documents the user owns; ignore anything else silently would hide bugs, so reject.
  let scope: string[] | null = null;
  if (body.documentIds && body.documentIds.length > 0) {
    const { rows } = await pool.query<{ id: string }>(
      "SELECT id FROM documents WHERE user_id = $1 AND id = ANY($2::uuid[])",
      [userId, body.documentIds],
    );
    if (rows.length !== new Set(body.documentIds).size) throw notFound("One of the selected documents no longer exists.");
    scope = rows.map((r) => r.id);
  }

  const { rows: historyRows } = await pool.query<{ role: "user" | "assistant"; content: string; status: string }>(
    `SELECT role, content, status FROM messages
      WHERE conversation_id = $1 AND user_id = $2 AND status <> 'error'
      ORDER BY created_at DESC LIMIT 10`,
    [conversation.id, userId],
  );
  const history = historyRows
    .reverse()
    .filter((m) => m.status !== "redacted")
    .map((m) => ({ role: m.role, content: stripMarkers(m.content) }));
  // The API requires alternating turns starting with the user; drop a dangling leading assistant turn.
  while (history[0]?.role === "assistant") history.shift();

  await pool.query(
    "INSERT INTO messages(conversation_id, user_id, role, content, status, scope_document_ids) VALUES ($1,$2,'user',$3,'grounded',$4)",
    [conversation.id, userId, body.content, scope],
  );
  if (conversation.title === "New chat") {
    const title = body.content.length > 60 ? `${body.content.slice(0, 57).trimEnd()}…` : body.content;
    await pool.query("UPDATE conversations SET title = $1 WHERE id = $2", [title, conversation.id]);
  }

  const sse = openStream(res);
  const abort = new AbortController();
  res.on("close", () => abort.abort());

  try {
    sse("status", { text: history.length ? "Understanding your question" : "Searching your documents" });
    const searchQuery = await standaloneQuery(history, body.content);
    if (history.length) sse("status", { text: "Searching your documents" });
    const chunks = await retrieve(userId, searchQuery, scope);

    if (chunks.length === 0) {
      const message = await saveAssistant(conversation.id, userId, NO_MATCHES, "not_found", scope, []);
      sse("delta", { text: NO_MATCHES });
      sse("done", { message });
      return res.end();
    }

    sse("status", { text: `Reading ${chunks.length} relevant passage${chunks.length > 1 ? "s" : ""}` });
    const collector = new CitationCollector(chunks);
    const sentNumbers = new Set<number>();
    let answer = "";
    // Hold back the first few characters until we know whether the reply starts with NOT_FOUND.
    let pending = "";
    let decided = false;
    let notFound = false;
    // After the NOT_FOUND: prefix, the space before the explanation may arrive in a later chunk.
    let skipLeadingSpace = false;

    const emitText = (text: string) => {
      if (skipLeadingSpace) {
        text = text.trimStart();
        if (!text) return;
        skipLeadingSpace = false;
      }
      answer += text;
      sse("delta", { text });
    };

    const gen = streamAnswer(buildMessages(history, body.content, chunks), chunks.length, abort.signal);
    let result = await gen.next();
    while (!result.done) {
      const event = result.value;
      if (event.type === "text") {
        if (!decided) {
          pending += event.text;
          const trimmed = pending.trimStart();
          if (trimmed.length >= NOT_FOUND_PREFIX.length || !NOT_FOUND_PREFIX.startsWith(trimmed)) {
            decided = true;
            notFound = trimmed.startsWith(NOT_FOUND_PREFIX);
            skipLeadingSpace = notFound;
            emitText(notFound ? trimmed.slice(NOT_FOUND_PREFIX.length) : pending);
          }
        } else emitText(event.text);
      } else {
        const marker = collector.add(event.refs);
        for (const c of collector.list()) {
          if (!sentNumbers.has(c.number)) {
            sentNumbers.add(c.number);
            sse("citation", citationPayload(c));
          }
        }
        if (marker) emitText(marker);
      }
      result = await gen.next();
    }
    if (!decided && pending) emitText(pending);

    if (result.value.stopReason === "refusal") {
      throw new HttpError(422, "The AI declined to answer this question.");
    }
    const citations = collector.list();
    const status = notFound ? "not_found" : citations.length > 0 ? "grounded" : "ungrounded";
    const message = await saveAssistant(conversation.id, userId, answer.trim(), status, scope, citations);
    sse("done", { message });
    res.end();
  } catch (err) {
    if (abort.signal.aborted) return; // client went away; nothing to tell them
    console.error("[chat] answer failed:", err);
    sse("error", { message: describeLlmError(err) });
    res.end();
  }
});

function openStream(res: Response) {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  return (event: string, data: unknown) => {
    if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
}

function citationPayload(c: ReturnType<CitationCollector["list"]>[number]) {
  return {
    number: c.number,
    document_id: c.chunk.documentId,
    document_title: c.chunk.documentTitle,
    version_number: c.chunk.versionNumber,
    page_start: c.chunk.pageStart,
    page_end: c.chunk.pageEnd,
    quotes: c.quotes,
    chunk_text: c.chunk.content,
    is_current_version: true,
  };
}

async function saveAssistant(
  conversationId: string,
  userId: string,
  content: string,
  status: string,
  scope: string[] | null,
  citations: ReturnType<CitationCollector["list"]>,
) {
  return withTransaction(async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO messages(conversation_id, user_id, role, content, status, scope_document_ids)
       VALUES ($1,$2,'assistant',$3,$4,$5) RETURNING id, role, content, status, scope_document_ids, created_at`,
      [conversationId, userId, content || "(no answer)", status, scope],
    );
    const message = rows[0];
    for (const c of citations) {
      // If a cited document was deleted while we were answering, nothing is inserted:
      // the delete wins and the answer is redacted.
      const { rowCount } = await tx.query(
        `INSERT INTO citations(message_id, user_id, document_id, version_id, number, document_title, version_number,
                               page_start, page_end, quotes, chunk_text)
         SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11
          WHERE EXISTS (SELECT 1 FROM documents WHERE id = $3 AND user_id = $2)`,
        [
          message.id,
          userId,
          c.chunk.documentId,
          c.chunk.versionId,
          c.number,
          c.chunk.documentTitle,
          c.chunk.versionNumber,
          c.chunk.pageStart,
          c.chunk.pageEnd,
          JSON.stringify(c.quotes),
          c.chunk.content,
        ],
      );
      if (!rowCount) {
        await tx.query("DELETE FROM citations WHERE message_id = $1", [message.id]);
        await tx.query("UPDATE messages SET content = $2, status = 'redacted' WHERE id = $1", [message.id, REDACTED_ANSWER]);
        message.status = "redacted";
        message.content = REDACTED_ANSWER;
        break;
      }
    }
    await tx.query("UPDATE conversations SET updated_at = now() WHERE id = $1", [conversationId]);
    return {
      ...message,
      citations: message.status === "redacted" ? [] : citations.map(citationPayload),
    };
  });
}

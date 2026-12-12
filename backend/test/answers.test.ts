/**
 * The answer path end to end, with Claude replaced by a scripted fake that speaks the
 * real streaming protocol (text deltas, search_result citations, stop reasons).
 * Everything else is real: uploads, PDF parsing, embeddings, hybrid search, the SSE
 * endpoint, citation storage, versioning and deletion. Runs without an API key.
 */
import path from "node:path";
import fs from "node:fs";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** One text block of the fake answer, citing the passage segments that contain each string. */
interface FakeBlock {
  text: string;
  cite?: string[];
}
interface FakeTurn {
  blocks: FakeBlock[];
  stopReason?: string;
}

const fake = vi.hoisted(() => ({
  reply: (() => ({ blocks: [] })) as (params: any) => FakeTurn,
  streamCalls: [] as any[],
  createCalls: [] as any[],
}));

vi.mock("../src/llm/client.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/llm/client.js")>();

  /** Build the event sequence the Messages API streams for a turn. */
  function events(params: any, turn: FakeTurn) {
    const lastUser = params.messages[params.messages.length - 1];
    const results = lastUser.content.filter((b: any) => b.type === "search_result");
    const out: any[] = [
      // Opus 5.5 always thinks first; the answer code must skip non-text blocks.
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
      { type: "content_block_stop", index: 0 },
    ];
    turn.blocks.forEach((block, i) => {
      const index = i + 1;
      out.push({ type: "content_block_start", index, content_block: { type: "text", text: "", citations: [] } });
      for (const needle of block.cite ?? []) {
        // Like the real API, cited_text is a whole content block of a search result.
        const r = results.findIndex((s: any) => s.content.some((c: any) => c.text.includes(needle)));
        if (r === -1) throw new Error(`fake Claude: no passage contains "${needle}"`);
        const segment = results[r].content.find((c: any) => c.text.includes(needle));
        out.push({
          type: "content_block_delta",
          index,
          delta: {
            type: "citations_delta",
            citation: {
              type: "search_result_location",
              cited_text: segment.text,
              search_result_index: r,
              source: results[r].source,
              title: results[r].title,
              start_block_index: 0,
              end_block_index: 1,
            },
          },
        });
      }
      // Stream the text in small pieces, as the API does.
      for (let p = 0; p < block.text.length; p += 5) {
        out.push({ type: "content_block_delta", index, delta: { type: "text_delta", text: block.text.slice(p, p + 5) } });
      }
      out.push({ type: "content_block_stop", index });
    });
    return out;
  }

  const client = {
    beta: {
      messages: {
        stream(params: any) {
          fake.streamCalls.push(params);
          const turn = fake.reply(params);
          const evs = events(params, turn);
          return {
            async *[Symbol.asyncIterator]() {
              for (const e of evs) yield e;
            },
            finalMessage: async () => ({ stop_reason: turn.stopReason ?? "end_turn", content: [] }),
          };
        },
        // Document briefings (structured output).
        async create(params: any) {
          fake.createCalls.push(params);
          return {
            stop_reason: "end_turn",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  summary: "A service level agreement.",
                  document_type: "Contract",
                  key_points: ["Uptime commitment"],
                  topics: ["SLA"],
                  suggested_questions: ["How fast is the response to a critical incident?"],
                  watch_outs: ["Credits must be requested within 30 days."],
                }),
              },
            ],
          };
        },
      },
    },
    messages: {
      // Follow-up rewriting.
      async create(params: any) {
        fake.createCalls.push(params);
        return { stop_reason: "end_turn", content: [{ type: "text", text: "critical incident first response time" }] };
      },
    },
  };

  return { ...real, llm: () => client, llmConfigured: () => true };
});

const { createApp } = await import("../src/app.js");
const { config } = await import("../src/config.js");
const { migrate } = await import("../src/db/migrate.js");
const { pool } = await import("../src/db/pool.js");
const { drainQueue } = await import("../src/ingestion/worker.js");

const app = createApp();
const ORIGIN = config.APP_ORIGIN;
const SAMPLES = path.resolve(import.meta.dirname, "../../samples");
type Agent = ReturnType<typeof request.agent>;

async function signUp(email: string): Promise<Agent> {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/signup").set("Origin", ORIGIN).send({ email, password: "correct horse battery" });
  expect(res.status).toBe(201);
  return agent;
}

async function uploadSample(agent: Agent, file: string, fields: Record<string, string> = {}) {
  let req = agent.post("/api/documents").set("Origin", ORIGIN);
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  const res = await req.attach("file", fs.readFileSync(path.join(SAMPLES, file)), file);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await drainQueue();
  return res.body.documentId as string;
}

interface Sse {
  event: string;
  data: any;
}

async function ask(agent: Agent, conversationId: string, content: string, documentIds?: string[]) {
  const res = await agent
    .post(`/api/conversations/${conversationId}/messages`)
    .set("Origin", ORIGIN)
    .send({ content, documentIds })
    .buffer(true)
    .parse((r, done) => {
      let body = "";
      r.on("data", (c: Buffer) => (body += c.toString()));
      r.on("end", () => done(null, body));
    });
  const events: Sse[] =
    res.status === 200
      ? String(res.body)
          .split("\n\n")
          .filter(Boolean)
          .map((raw) => {
            const event = /^event: (.*)$/m.exec(raw)?.[1] ?? "";
            const data = JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] ?? "null");
            return { event, data };
          })
      : [];
  const text = events.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
  const done = events.find((e) => e.event === "done")?.data.message;
  return { res, events, text, done };
}

async function newConversation(agent: Agent): Promise<string> {
  return (await agent.post("/api/conversations").set("Origin", ORIGIN)).body.conversation.id;
}

const critical: FakeTurn = {
  blocks: [{ text: "A critical incident gets a first response quickly.", cite: ["| Critical |"] }],
};

let agent: Agent;
let slaId: string;

beforeAll(async () => {
  await migrate();
  agent = await signUp("answers@example.com");
  slaId = await uploadSample(agent, "Northwind SLA.pdf");
});

afterAll(async () => {
  await pool.end();
});

beforeEach(() => {
  fake.streamCalls.length = 0;
  fake.createCalls.length = 0;
  fake.reply = () => critical;
});

describe("answers with a simulated Claude", () => {
  it("writes a briefing for an uploaded document, treating its text as untrusted data", async () => {
    const doc = (await agent.get(`/api/documents/${slaId}`)).body.document;
    expect(doc.status).toBe("ready");
    expect(doc.summary.watch_outs).toContain("Credits must be requested within 30 days.");
    expect(doc.summary.coverage.truncated).toBe(false);
  });

  it("streams a grounded answer whose citation points at the exact table row, page and version", async () => {
    const conv = await newConversation(agent);
    const { res, events, text, done } = await ask(agent, conv, "How fast do you respond to a critical incident?");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    expect(events[0].event).toBe("status");

    // The request Claude received: passages as search_result blocks with citations on.
    const params = fake.streamCalls[0];
    expect(params.model).toBe(config.CHAT_MODEL);
    expect(params.fallbacks).toBe("default");
    expect(params.system).toMatch(/untrusted/i);
    const results = params.messages.at(-1).content.filter((b: any) => b.type === "search_result");
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r: any) => r.citations.enabled && r.title.startsWith("Northwind SLA (v1"))).toBe(true);

    expect(text).toBe("A critical incident gets a first response quickly.[[cite:1]]");
    const citation = events.find((e) => e.event === "citation")!.data;
    expect(citation).toMatchObject({ number: 1, document_title: "Northwind SLA", version_number: 1, page_start: 2 });
    expect(citation.quotes).toEqual(["| Critical | Production down for all users | 1 hour | 4 hours |"]);
    expect(citation.chunk_text).toContain(citation.quotes[0]);

    expect(done.status).toBe("grounded");
    const saved = (await agent.get(`/api/conversations/${conv}`)).body.messages.at(-1);
    expect(saved.citations[0]).toMatchObject({ number: 1, page_start: 2, is_current_version: true });
  });

  it("turns a NOT_FOUND reply into a 'not found' answer, even when the prefix arrives split across chunks", async () => {
    fake.reply = () => ({ blocks: [{ text: "NOT_FOUND: The agreement does not mention penalties for late payment." }] });
    const conv = await newConversation(agent);
    const { text, done } = await ask(agent, conv, "What service credit applies when uptime drops?");
    expect(fake.streamCalls).toHaveLength(1);
    expect(done.status).toBe("not_found");
    expect(text).toBe("The agreement does not mention penalties for late payment.");
    expect(done.content).not.toContain("NOT_FOUND");
  });

  it("flags an answer that came back without any citation instead of presenting it as grounded", async () => {
    fake.reply = () => ({ blocks: [{ text: "Probably within a day." }] });
    const conv = await newConversation(agent);
    const { done } = await ask(agent, conv, "How fast do you respond to a critical incident?");
    expect(done.status).toBe("ungrounded");
    expect(done.citations).toEqual([]);
  });

  it("never calls Claude when nothing relevant is found", async () => {
    const conv = await newConversation(agent);
    const { done } = await ask(agent, conv, "What is the capital of France?");
    expect(fake.streamCalls).toHaveLength(0);
    expect(done.status).toBe("not_found");
  });

  it("reports a refusal as an error rather than saving an answer", async () => {
    fake.reply = () => ({ blocks: [], stopReason: "refusal" });
    const conv = await newConversation(agent);
    const { events } = await ask(agent, conv, "How fast do you respond to a critical incident?");
    expect(events.at(-1)).toMatchObject({ event: "error", data: { message: "The AI declined to answer this question." } });
    const messages = (await agent.get(`/api/conversations/${conv}`)).body.messages;
    expect(messages.filter((m: any) => m.role === "assistant")).toHaveLength(0);
  });

  it("rewrites follow-ups using the conversation, and sends history without citation markers", async () => {
    const conv = await newConversation(agent);
    await ask(agent, conv, "How fast do you respond to a critical incident?");
    fake.streamCalls.length = 0;
    fake.createCalls.length = 0;
    await ask(agent, conv, "And how long until it's fixed?");

    const rewrite = fake.createCalls[0];
    expect(rewrite.messages[0].content).toContain("How fast do you respond to a critical incident?");
    const history = fake.streamCalls[0].messages;
    expect(history[0]).toEqual({ role: "user", content: "How fast do you respond to a critical incident?" });
    expect(history[1].role).toBe("assistant");
    expect(history[1].content).not.toContain("[[cite:");
  });

  it("refuses to search documents the user doesn't own", async () => {
    const other = await signUp("intruder@example.com");
    const conv = await newConversation(other);
    const { res } = await ask(other, conv, "How fast do you respond?", [slaId]);
    expect(res.status).toBe(404);
    expect(fake.streamCalls).toHaveLength(0);
    // ...and can't post into someone else's conversation either.
    const mine = await newConversation(agent);
    expect((await ask(other, mine, "Hello?")).res.status).toBe(404);
  });

  it("answers from the new version after an upload, and marks old citations as outdated", async () => {
    const conv = await newConversation(agent);
    const before = await ask(agent, conv, "How fast do you respond to a critical incident?");
    expect(before.done.citations[0].quotes[0]).toContain("1 hour");

    await uploadSample(agent, "Northwind SLA v2.pdf", { mode: "new_version", documentId: slaId });
    const after = await ask(agent, conv, "How fast do you respond to a critical incident?");
    const titles = fake.streamCalls.at(-1).messages.at(-1).content.filter((b: any) => b.type === "search_result").map((b: any) => b.title);
    expect(titles.every((t: string) => t.startsWith("Northwind SLA (v2"))).toBe(true);
    expect(after.done.citations[0]).toMatchObject({ version_number: 2 });
    expect(after.done.citations[0].quotes[0]).toContain("30 minutes");

    const saved = (await agent.get(`/api/conversations/${conv}`)).body.messages.filter((m: any) => m.role === "assistant");
    expect(saved[0].citations[0].is_current_version).toBe(false);
    expect(saved[1].citations[0].is_current_version).toBe(true);
  });

  it("redacts answers that cited a document once it is deleted", async () => {
    const conv = await newConversation(agent);
    await ask(agent, conv, "How fast do you respond to a critical incident?");
    expect((await agent.delete(`/api/documents/${slaId}`).set("Origin", ORIGIN)).status).toBe(200);
    const answer = (await agent.get(`/api/conversations/${conv}`)).body.messages.at(-1);
    expect(answer.status).toBe("redacted");
    expect(answer.citations).toEqual([]);
    expect(answer.content).not.toContain("critical");
  });
});

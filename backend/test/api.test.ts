import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { migrate } from "../src/db/migrate.js";
import { pool } from "../src/db/pool.js";
import { drainQueue } from "../src/ingestion/worker.js";
import { parsePdf } from "../src/ingestion/parsers/pdf.js";
import { retrieve } from "../src/rag/retrieve.js";
import { makePdf, tableAt } from "./fixtures.js";

const app = createApp();
const ORIGIN = config.APP_ORIGIN;

type Agent = ReturnType<typeof request.agent>;

async function signUp(email: string): Promise<{ agent: Agent; userId: string }> {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/signup").set("Origin", ORIGIN).send({ email, password: "correct horse battery" });
  expect(res.status).toBe(201);
  return { agent, userId: res.body.user.id };
}

async function upload(agent: Agent, filename: string, content: Buffer | string, fields: Record<string, string> = {}) {
  let req = agent.post("/api/documents").set("Origin", ORIGIN);
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  return req.attach("file", Buffer.isBuffer(content) ? content : Buffer.from(content), filename);
}

const leaseV1 = `# Office Lease

## Rent
The monthly rent is 4,000 dollars, payable on the first day of each month.

## Termination
Either party may terminate this lease with 60 days written notice.`;

const leaseV2 = `# Office Lease

## Rent
The monthly rent is 5,500 dollars, payable on the first day of each month.

## Termination
Either party may terminate this lease with 90 days written notice.`;

beforeAll(async () => {
  await migrate();
});

afterAll(async () => {
  await pool.end();
});

describe("auth", () => {
  it("signs up, reads the session, logs out", async () => {
    const { agent } = await signUp("auth@example.com");
    expect((await agent.get("/api/auth/me")).body.user.email).toBe("auth@example.com");
    expect((await agent.post("/api/auth/logout").set("Origin", ORIGIN)).status).toBe(204);
    expect((await agent.get("/api/auth/me")).status).toBe(401);
  });

  it("rejects a wrong password without revealing whether the email exists", async () => {
    await signUp("known@example.com");
    const wrong = await request(app).post("/api/auth/login").set("Origin", ORIGIN).send({ email: "known@example.com", password: "nope-nope" });
    const unknown = await request(app).post("/api/auth/login").set("Origin", ORIGIN).send({ email: "nobody@example.com", password: "nope-nope" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });

  it("blocks state-changing requests from another origin", async () => {
    const res = await request(app).post("/api/auth/signup").set("Origin", "https://evil.example").send({ email: "x@example.com", password: "12345678" });
    expect(res.status).toBe(403);
  });

  it("requires a session for document and chat routes", async () => {
    expect((await request(app).get("/api/documents")).status).toBe(401);
    expect((await request(app).get("/api/conversations")).status).toBe(401);
  });
});

describe("privacy: one user can never reach another user's data", () => {
  let alice: { agent: Agent; userId: string };
  let bob: { agent: Agent; userId: string };
  let docId: string;
  let conversationId: string;

  beforeAll(async () => {
    alice = await signUp("alice@example.com");
    bob = await signUp("bob@example.com");
    const res = await upload(alice.agent, "Alice Secrets.md", "# Secrets\n\nThe vault combination is 7-3-9-1.");
    docId = res.body.documentId;
    await drainQueue();
    conversationId = (await alice.agent.post("/api/conversations").set("Origin", ORIGIN)).body.conversation.id;
  });

  it("hides the document from Bob's list, detail, file and delete endpoints", async () => {
    expect((await bob.agent.get("/api/documents")).body.documents).toEqual([]);
    expect((await bob.agent.get(`/api/documents/${docId}`)).status).toBe(404);
    expect((await bob.agent.get(`/api/documents/${docId}/file`)).status).toBe(404);
    expect((await bob.agent.delete(`/api/documents/${docId}`).set("Origin", ORIGIN)).status).toBe(404);
    expect((await bob.agent.post(`/api/documents/${docId}/retry`).set("Origin", ORIGIN)).status).toBe(404);
    // Still there for Alice.
    expect((await alice.agent.get(`/api/documents/${docId}`)).status).toBe(200);
  });

  it("never returns Alice's passages in Bob's search, even for an exact match", async () => {
    expect(await retrieve(bob.userId, "vault combination 7-3-9-1", null)).toEqual([]);
    expect(await retrieve(bob.userId, "vault combination", [docId])).toEqual([]);
    const own = await retrieve(alice.userId, "what is the vault combination", null);
    expect(own[0]?.content).toContain("7-3-9-1");
  });

  it("refuses to upload into, or chat over, another user's document", async () => {
    const res = await upload(bob.agent, "x.md", "# x\n\nhello", { mode: "new_version", documentId: docId });
    expect(res.status).toBe(404);
    expect((await bob.agent.get(`/api/conversations/${conversationId}`)).status).toBe(404);
    expect((await bob.agent.delete(`/api/conversations/${conversationId}`).set("Origin", ORIGIN)).status).toBe(404);
  });
});

describe("versions: answers only ever come from the newest upload", () => {
  let user: { agent: Agent; userId: string };
  let docId: string;

  beforeAll(async () => {
    user = await signUp("versions@example.com");
    docId = (await upload(user.agent, "Office Lease.md", leaseV1)).body.documentId;
    await drainQueue();
  });

  it("asks before treating a same-named upload as a new version", async () => {
    const res = await upload(user.agent, "Office Lease.md", leaseV2);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("title_exists");
    expect(res.body.error.details.documentId).toBe(docId);
  });

  it("refuses a byte-identical re-upload", async () => {
    const res = await upload(user.agent, "Office Lease.md", leaseV1, { mode: "new_version" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("duplicate_version");
  });

  it("stops serving v1 the moment v2 is uploaded, before v2 is processed", async () => {
    expect((await retrieve(user.userId, "monthly rent", null))[0].content).toContain("4,000");
    const res = await upload(user.agent, "Office Lease.md", leaseV2, { mode: "new_version" });
    expect(res.status).toBe(201);
    expect(res.body.versionNumber).toBe(2);
    // v2 is queued, v1 is already gone from search.
    expect(await retrieve(user.userId, "monthly rent", null)).toEqual([]);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM chunks WHERE document_id = $1", [docId]);
    expect(rows[0].n).toBe(0);
  });

  it("serves v2 once processed, and purges v1's file", async () => {
    await drainQueue();
    const hits = await retrieve(user.userId, "monthly rent", null);
    expect(hits[0].content).toContain("5,500");
    expect(hits.every((h) => h.versionNumber === 2)).toBe(true);
    expect(hits.some((h) => h.content.includes("4,000"))).toBe(false);

    const detail = (await user.agent.get(`/api/documents/${docId}`)).body.document;
    expect(detail.versions.map((v: { version_number: number; status: string }) => [v.version_number, v.status])).toEqual([
      [2, "ready"],
      [1, "superseded"],
    ]);
    const { rows } = await pool.query("SELECT storage_path FROM document_versions WHERE document_id = $1 AND version_number = 1", [docId]);
    expect(rows[0].storage_path).toBeNull();
  });

  it("keeps both when the user chooses 'keep both'", async () => {
    const res = await upload(user.agent, "Office Lease.md", leaseV1 + "\n\nAddendum.", { mode: "new_document" });
    expect(res.status).toBe(201);
    expect(res.body.documentId).not.toBe(docId);
    const docs = (await user.agent.get("/api/documents")).body.documents;
    expect(docs.map((d: { title: string }) => d.title).sort()).toEqual(["Office Lease", "Office Lease (2)"]);
  });
});

describe("deletion: gone means gone", () => {
  it("removes chunks, files, citation quotes, and redacts answers built on the document", async () => {
    const user = await signUp("delete@example.com");
    const docId = (await upload(user.agent, "Payroll.md", "# Payroll\n\nThe CEO salary is 900,000 dollars.")).body.documentId;
    await drainQueue();

    const { rows: files } = await pool.query("SELECT storage_path, id AS version_id FROM document_versions WHERE document_id = $1", [docId]);
    const filePath = path.resolve(config.UPLOAD_DIR, files[0].storage_path);
    expect(fs.existsSync(filePath)).toBe(true);

    // Simulate an earlier answer that quoted the document.
    const conv = (await user.agent.post("/api/conversations").set("Origin", ORIGIN)).body.conversation.id;
    const { rows: msg } = await pool.query(
      "INSERT INTO messages(conversation_id, user_id, role, content) VALUES ($1,$2,'assistant','The CEO earns 900,000 dollars [[cite:1]]') RETURNING id",
      [conv, user.userId],
    );
    await pool.query(
      `INSERT INTO citations(message_id, user_id, document_id, version_id, number, document_title, version_number, quotes, chunk_text)
       VALUES ($1,$2,$3,$4,1,'Payroll',1,'["The CEO salary is 900,000 dollars."]','The CEO salary is 900,000 dollars.')`,
      [msg[0].id, user.userId, docId, files[0].version_id],
    );

    const res = await user.agent.delete(`/api/documents/${docId}`).set("Origin", ORIGIN);
    expect(res.status).toBe(200);
    expect(res.body.redactedMessages).toBe(1);

    expect(fs.existsSync(filePath)).toBe(false);
    for (const table of ["chunks", "citations", "document_versions"]) {
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE document_id = $1`, [docId]);
      expect(rows[0].n, table).toBe(0);
    }
    const { rows: after } = await pool.query("SELECT content, status FROM messages WHERE id = $1", [msg[0].id]);
    expect(after[0].status).toBe("redacted");
    expect(after[0].content).not.toContain("900,000");
    expect(await retrieve(user.userId, "CEO salary", null)).toEqual([]);
  });

  it("deleting the account removes every row and file", async () => {
    const user = await signUp("leaving@example.com");
    await upload(user.agent, "Notes.md", "# Notes\n\nPrivate notes.");
    await drainQueue();
    const res = await user.agent.delete("/api/auth/account").set("Origin", ORIGIN).send({ password: "correct horse battery" });
    expect(res.status).toBe(204);
    for (const table of ["users", "documents", "chunks", "document_versions", "sessions"]) {
      const col = table === "users" ? "id" : "user_id";
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${col} = $1`, [user.userId]);
      expect(rows[0].n, table).toBe(0);
    }
    expect(fs.existsSync(path.resolve(config.UPLOAD_DIR, user.userId))).toBe(false);
  });
});

describe("uploads and PDF parsing", () => {
  it("rejects files that aren't what they claim to be", async () => {
    const user = await signUp("types@example.com");
    expect((await upload(user.agent, "fake.pdf", "just text")).status).toBe(415);
    expect((await upload(user.agent, "virus.exe", "MZ...")).status).toBe(415);
    expect((await upload(user.agent, "empty.txt", "")).status).toBe(400);
  });

  it("extracts tables from a real PDF with page numbers, and drops running footers", async () => {
    const footer = (n: number) => ({ x: 280, y: 30, text: `Page ${n} of 3` });
    const pdf = await makePdf([
      [{ x: 72, y: 720, text: "Pricing Schedule", size: 18 }, { x: 72, y: 690, text: "This schedule lists the plans." }, footer(1)],
      [
        ...tableAt(700, [72, 250, 400], [
          ["Plan", "Monthly price", "Seats"],
          ["Starter", "$19", "3"],
          ["Business", "$99", "25"],
          ["Enterprise", "Custom", "Unlimited"],
        ]),
        footer(2),
      ],
      [{ x: 72, y: 700, text: "Prices exclude VAT." }, footer(3)],
    ]);
    const parsed = await parsePdf(pdf);
    expect(parsed.pageCount).toBe(3);
    const table = parsed.blocks.find((b) => b.kind === "table");
    expect(table).toMatchObject({
      page: 2,
      rows: [
        ["Plan", "Monthly price", "Seats"],
        ["Starter", "$19", "3"],
        ["Business", "$99", "25"],
        ["Enterprise", "Custom", "Unlimited"],
      ],
    });
    expect(parsed.blocks.some((b) => b.kind === "heading" && b.text === "Pricing Schedule")).toBe(true);
    const allText = JSON.stringify(parsed.blocks);
    expect(allText).not.toContain("of 3");
  });

  it("indexes a PDF and finds a table row by meaning and by exact figure", async () => {
    const user = await signUp("pdf@example.com");
    const pdf = await makePdf([
      [
        { x: 72, y: 740, text: "Service Levels", size: 18 },
        ...tableAt(700, [72, 260, 420], [
          ["Severity", "Response time", "Credit"],
          ["Critical", "1 hour", "10%"],
          ["High", "4 hours", "5%"],
          ["Low", "2 business days", "0%"],
        ]),
      ],
    ]);
    const res = await upload(user.agent, "SLA.pdf", pdf);
    expect(res.status).toBe(201);
    await drainQueue();
    const doc = (await user.agent.get(`/api/documents/${res.body.documentId}`)).body.document;
    expect(doc.status).toBe("ready");
    const hits = await retrieve(user.userId, "how fast do you respond to a critical outage?", null);
    expect(hits[0]).toMatchObject({ kind: "table", pageStart: 1 });
    expect(hits[0].content).toContain("| Critical | 1 hour | 10% |");
  });

  it("fails a scanned (text-free) PDF with a clear message instead of indexing nothing", async () => {
    const user = await signUp("scan@example.com");
    const res = await upload(user.agent, "scan.pdf", await makePdf([[], []]));
    await drainQueue();
    const doc = (await user.agent.get(`/api/documents/${res.body.documentId}`)).body.document;
    expect(doc.status).toBe("failed");
    expect(doc.status_detail).toMatch(/scanned/i);
  });
});

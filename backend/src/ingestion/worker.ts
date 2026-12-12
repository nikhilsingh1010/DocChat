import { config } from "../config.js";
import { pool, toVector, withTransaction } from "../db/pool.js";
import { detectFileKind } from "../documents/fileTypes.js";
import { readFile } from "../documents/storage.js";
import { llmConfigured } from "../llm/client.js";
import { embedPassages } from "../rag/embeddings.js";
import { chunkBlocks, type Chunk } from "./chunker.js";
import { parseDocument } from "./parsers/index.js";
import { UnreadableDocumentError } from "./parsers/types.js";
import { summarizeDocument, type DocumentSummary } from "./summarize.js";

/**
 * Background ingestion. Jobs are rows in document_versions (status 'queued'), claimed with
 * FOR UPDATE SKIP LOCKED, so the queue survives restarts and several workers could share it.
 * A job stuck in 'processing' (crashed worker) is reclaimed after STALE_MINUTES.
 */
const POLL_MS = 2000;
const STALE_MINUTES = 10;
const MAX_ATTEMPTS = 3;

interface Job {
  id: string;
  document_id: string;
  user_id: string;
  filename: string;
  storage_path: string;
  attempts: number;
  title: string;
}

/** Thrown when the version stopped being current mid-processing (new upload or delete). */
class Superseded extends Error {}

let running = false;
let wake: (() => void) | null = null;

export function wakeWorker() {
  wake?.();
}

export function startWorker() {
  if (running) return;
  running = true;
  for (let i = 0; i < config.WORKER_CONCURRENCY; i++) void loop();
}

export function stopWorker() {
  running = false;
  wake?.();
}

/** Process every queued job now, in this call. Used by tests and scripts. */
export async function drainQueue(): Promise<number> {
  let n = 0;
  for (let job = await claimJob(); job; job = await claimJob()) {
    await processJob(job);
    n++;
  }
  return n;
}

async function loop() {
  while (running) {
    let job: Job | null = null;
    try {
      job = await claimJob();
      if (job) await processJob(job);
    } catch (err) {
      console.error("[worker] loop error", err);
    }
    if (!job) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, POLL_MS);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }
}

async function claimJob(): Promise<Job | null> {
  // A job that crashed its worker on the final attempt would otherwise stay "processing" forever.
  await pool.query(
    `UPDATE document_versions
        SET status = 'failed', locked_at = NULL,
            status_detail = 'Processing failed repeatedly. Try uploading the file again.'
      WHERE status = 'processing' AND attempts >= ${MAX_ATTEMPTS}
        AND locked_at < now() - interval '${STALE_MINUTES} minutes'`,
  );
  const { rows } = await pool.query<Job>(
    `UPDATE document_versions v
        SET status = 'processing', locked_at = now(), attempts = v.attempts + 1, progress = 0, status_detail = 'Starting'
       FROM documents d
      WHERE v.id = (
              SELECT id FROM document_versions
               WHERE (status = 'queued' OR (status = 'processing' AND locked_at < now() - interval '${STALE_MINUTES} minutes'))
                 AND attempts < ${MAX_ATTEMPTS}
               ORDER BY created_at
               FOR UPDATE SKIP LOCKED
               LIMIT 1)
        AND d.id = v.document_id
    RETURNING v.id, v.document_id, v.user_id, v.filename, v.storage_path, v.attempts, d.title`,
  );
  return rows[0] ?? null;
}

/** Records progress, and doubles as a heartbeat. Throws Superseded if the job is no longer wanted. */
async function report(job: Job, progress: number, detail: string) {
  const { rowCount } = await pool.query(
    `UPDATE document_versions v SET progress = $2, status_detail = $3, locked_at = now()
       FROM documents d
      WHERE v.id = $1 AND v.status = 'processing' AND d.id = v.document_id AND d.current_version_id = v.id`,
    [job.id, Math.round(progress), detail],
  );
  if (!rowCount) throw new Superseded();
}

export async function processJob(job: Job): Promise<void> {
  const started = Date.now();
  try {
    if (!job.storage_path) throw new Superseded();
    const data = await readFile(job.storage_path);
    const type = detectFileKind(job.filename, data);
    if ("error" in type) throw new UnreadableDocumentError(type.error);

    await report(job, 2, "Reading document");
    const parsed = await parseDocument(type.kind, data, (f) => report(job, 2 + f * 38, "Reading document"));

    const chunks = chunkBlocks(parsed.blocks);
    if (chunks.length === 0) throw new UnreadableDocumentError("No text could be found in this file.");

    await report(job, 40, `Indexing ${chunks.length} passages`);
    const embeddings = await embedPassages(
      chunks.map((c) => embeddingText(job.title, c)),
      (done) => report(job, 40 + (done / chunks.length) * 45, `Indexing passages (${done}/${chunks.length})`),
    );

    let summary: DocumentSummary | null = null;
    const warnings = [...parsed.warnings];
    if (llmConfigured()) {
      await report(job, 88, "Writing summary");
      try {
        summary = await summarizeDocument(job.title, parsed.blocks);
      } catch (err) {
        console.warn(`[worker] summary failed for ${job.id}:`, (err as Error).message);
        warnings.push("The automatic summary couldn't be generated. Questions still work.");
      }
    }

    await withTransaction(async (tx) => {
      // Only publish if this is still the document's current version (not replaced or deleted).
      const { rows } = await tx.query(
        "SELECT 1 FROM documents WHERE id = $1 AND current_version_id = $2 FOR UPDATE",
        [job.document_id, job.id],
      );
      if (!rows[0]) throw new Superseded();
      for (let i = 0; i < chunks.length; i += 200) {
        await insertChunks(tx, job, chunks.slice(i, i + 200), embeddings.slice(i, i + 200));
      }
      await tx.query(
        `UPDATE document_versions
            SET status = 'ready', progress = 100, status_detail = NULL, locked_at = NULL, processed_at = now(),
                page_count = $2, chunk_count = $3, warnings = $4, summary = $5
          WHERE id = $1`,
        [job.id, parsed.pageCount, chunks.length, JSON.stringify(warnings), summary ? JSON.stringify(summary) : null],
      );
      await tx.query("UPDATE documents SET updated_at = now() WHERE id = $1", [job.document_id]);
    });
    console.log(`[worker] ${job.id} ready: ${chunks.length} chunks in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } catch (err) {
    if (err instanceof Superseded) {
      console.log(`[worker] ${job.id} superseded or deleted; discarded`);
      return;
    }
    const permanent = err instanceof UnreadableDocumentError || job.attempts >= MAX_ATTEMPTS;
    const message =
      err instanceof UnreadableDocumentError ? err.message : "Processing failed unexpectedly. You can retry, or upload the file again.";
    if (!(err instanceof UnreadableDocumentError)) console.error(`[worker] ${job.id} failed (attempt ${job.attempts})`, err);
    await pool.query(
      `UPDATE document_versions SET status = $2, status_detail = $3, locked_at = NULL
        WHERE id = $1 AND status = 'processing'`,
      [job.id, permanent ? "failed" : "queued", permanent ? message : "Retrying after an error"],
    );
  }
}

/** Title and section are embedded with the passage so "notice period in the lease" finds the lease's table. */
export function embeddingText(title: string, chunk: Chunk): string {
  return [title, chunk.section, chunk.content].filter(Boolean).join("\n");
}

async function insertChunks(tx: { query: typeof pool.query }, job: Job, chunks: Chunk[], embeddings: number[][]) {
  const values: unknown[] = [];
  const rows = chunks.map((c, i) => {
    const base = values.length;
    values.push(
      job.user_id,
      job.document_id,
      job.id,
      c.index,
      c.pageStart,
      c.pageEnd,
      c.section,
      c.kind,
      c.content,
      toVector(embeddings[i]),
    );
    return `(${Array.from({ length: 10 }, (_, k) => `$${base + k + 1}`).join(",")})`;
  });
  await tx.query(
    `INSERT INTO chunks (user_id, document_id, version_id, chunk_index, page_start, page_end, section, kind, content, embedding)
     VALUES ${rows.join(",")}`,
    values,
  );
}

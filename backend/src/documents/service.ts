import { createHash, randomUUID } from "node:crypto";
import { pool, withTransaction } from "../db/pool.js";
import { HttpError, notFound } from "../lib/http.js";
import { detectFileKind, titleFromFilename } from "./fileTypes.js";
import { removeFile, saveFile, storagePathFor } from "./storage.js";

export type UploadMode = "auto" | "new_version" | "new_document";

export interface UploadInput {
  userId: string;
  filename: string;
  data: Buffer;
  mode: UploadMode;
  /** Upload as a new version of this specific document. */
  documentId?: string;
}

export const REDACTED_ANSWER =
  "This answer was removed because a document it was based on has been deleted.";

/**
 * Store an upload as a new document or a new version of an existing one.
 *
 * Versioning rule: the moment a new version is uploaded it becomes the document's
 * current version, and the previous version's chunks and file are purged in the same
 * transaction. Retrieval only reads chunks of the current version, so a superseded
 * version can never produce an answer, not even while the new one is still processing.
 */
export async function createUpload(input: UploadInput) {
  const { userId, filename, data } = input;
  if (data.length === 0) throw new HttpError(400, "The file is empty.", "empty_file");
  const type = detectFileKind(filename, data);
  if ("error" in type) throw new HttpError(415, type.error, "unsupported_type");

  const sha256 = createHash("sha256").update(data).digest("hex");
  const title = titleFromFilename(filename);
  const versionId = randomUUID();
  const storagePath = storagePathFor(userId, versionId);
  await saveFile(storagePath, data);

  let purgedPaths: string[] = [];
  try {
    const result = await withTransaction(async (tx) => {
      // Which document does this upload belong to?
      let documentId: string | null = null;
      if (input.documentId) {
        const { rows } = await tx.query<{ id: string }>(
          "SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE",
          [input.documentId, userId],
        );
        if (!rows[0]) throw notFound("Document not found.");
        documentId = rows[0].id;
      } else if (input.mode !== "new_document") {
        const { rows } = await tx.query<{ id: string }>(
          "SELECT id FROM documents WHERE user_id = $1 AND lower(title) = lower($2) FOR UPDATE",
          [userId, title],
        );
        if (rows[0]) {
          if (input.mode === "auto") {
            throw new HttpError(
              409,
              `You already have a document called "${title}". Upload this as a new version, or keep both?`,
              "title_exists",
              { documentId: rows[0].id, title },
            );
          }
          documentId = rows[0].id;
        }
      }

      if (documentId) {
        // Refuse a byte-identical re-upload of the current version: it would change nothing.
        const { rows: cur } = await tx.query<{ sha256: string; version_number: number }>(
          `SELECT v.sha256, v.version_number FROM documents d
             JOIN document_versions v ON v.id = d.current_version_id
            WHERE d.id = $1`,
          [documentId],
        );
        if (cur[0]?.sha256 === sha256) {
          throw new HttpError(
            409,
            `This exact file is already the current version (v${cur[0].version_number}).`,
            "duplicate_version",
            { documentId },
          );
        }
      } else {
        const uniqueTitle = await nextFreeTitle(tx, userId, title);
        const { rows } = await tx.query<{ id: string }>(
          "INSERT INTO documents(user_id, title) VALUES ($1, $2) RETURNING id",
          [userId, uniqueTitle],
        );
        documentId = rows[0].id;
      }

      const { rows: vn } = await tx.query<{ next: number }>(
        "SELECT coalesce(max(version_number), 0) + 1 AS next FROM document_versions WHERE document_id = $1",
        [documentId],
      );
      const versionNumber = vn[0].next;

      // Supersede every earlier version: purge its searchable content and its file.
      const { rows: old } = await tx.query<{ id: string; storage_path: string | null }>(
        "SELECT id, storage_path FROM document_versions WHERE document_id = $1 AND status <> 'superseded'",
        [documentId],
      );
      if (old.length > 0) {
        const oldIds = old.map((r) => r.id);
        await tx.query(
          `UPDATE document_versions SET status = 'superseded', storage_path = NULL, summary = NULL, locked_at = NULL
            WHERE id = ANY($1::uuid[])`,
          [oldIds],
        );
        await tx.query("DELETE FROM chunks WHERE version_id = ANY($1::uuid[])", [oldIds]);
        // Files are removed after commit, so a rollback never leaves rows pointing at missing files.
        purgedPaths = old.map((r) => r.storage_path).filter((p): p is string => !!p);
      }

      await tx.query(
        `INSERT INTO document_versions
           (id, document_id, user_id, version_number, filename, mime_type, size_bytes, sha256, storage_path)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [versionId, documentId, userId, versionNumber, filename.slice(0, 255), type.mime, data.length, sha256, storagePath],
      );
      await tx.query("UPDATE documents SET current_version_id = $1, updated_at = now() WHERE id = $2", [
        versionId,
        documentId,
      ]);
      return { documentId, versionId, versionNumber };
    });
    await Promise.all(purgedPaths.map((p) => removeFile(p)));
    return result;
  } catch (err) {
    await removeFile(storagePath);
    throw err;
  }
}

async function nextFreeTitle(tx: { query: typeof pool.query }, userId: string, title: string): Promise<string> {
  const { rows } = await tx.query<{ title: string }>(
    "SELECT title FROM documents WHERE user_id = $1 AND lower(title) LIKE lower($2) || '%'",
    [userId, title],
  );
  const taken = new Set(rows.map((r) => r.title.toLowerCase()));
  if (!taken.has(title.toLowerCase())) return title;
  for (let n = 2; ; n++) {
    const candidate = `${title} (${n})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

const DOCUMENT_COLUMNS = `
  d.id, d.title, d.created_at, d.updated_at,
  v.id AS version_id, v.version_number, v.filename, v.mime_type, v.size_bytes,
  v.status, v.progress, v.status_detail, v.page_count, v.chunk_count, v.warnings,
  v.created_at AS version_created_at, v.processed_at,
  (v.summary IS NOT NULL) AS has_summary`;

export async function listDocuments(userId: string) {
  const { rows } = await pool.query(
    `SELECT ${DOCUMENT_COLUMNS}
       FROM documents d LEFT JOIN document_versions v ON v.id = d.current_version_id
      WHERE d.user_id = $1
      ORDER BY d.updated_at DESC`,
    [userId],
  );
  return rows;
}

export async function getDocument(userId: string, documentId: string) {
  const { rows } = await pool.query(
    `SELECT ${DOCUMENT_COLUMNS}, v.summary
       FROM documents d LEFT JOIN document_versions v ON v.id = d.current_version_id
      WHERE d.id = $1 AND d.user_id = $2`,
    [documentId, userId],
  );
  if (!rows[0]) throw notFound("Document not found.");
  const { rows: versions } = await pool.query(
    `SELECT id, version_number, filename, size_bytes, status, created_at
       FROM document_versions WHERE document_id = $1 AND user_id = $2
      ORDER BY version_number DESC`,
    [documentId, userId],
  );
  return { ...rows[0], versions };
}

export async function getCurrentFile(userId: string, documentId: string) {
  const { rows } = await pool.query<{ storage_path: string | null; filename: string; mime_type: string }>(
    `SELECT v.storage_path, v.filename, v.mime_type
       FROM documents d JOIN document_versions v ON v.id = d.current_version_id
      WHERE d.id = $1 AND d.user_id = $2`,
    [documentId, userId],
  );
  if (!rows[0]?.storage_path) throw notFound("File not found.");
  return rows[0] as { storage_path: string; filename: string; mime_type: string };
}

/**
 * Hard delete. Removes the document, every version, every chunk and embedding, the stored
 * files, and anything copied out of it: citation quotes are deleted and answers that cited
 * it are replaced with a notice, because the answer text itself is derived from the document.
 */
export async function deleteDocument(userId: string, documentId: string): Promise<{ redactedMessages: number }> {
  const { paths, redacted } = await withTransaction(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      "SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE",
      [documentId, userId],
    );
    if (!rows[0]) throw notFound("Document not found.");
    const { rows: files } = await tx.query<{ storage_path: string }>(
      "SELECT storage_path FROM document_versions WHERE document_id = $1 AND storage_path IS NOT NULL",
      [documentId],
    );
    const { rows: msgs } = await tx.query<{ message_id: string }>(
      "SELECT DISTINCT message_id FROM citations WHERE document_id = $1 AND user_id = $2",
      [documentId, userId],
    );
    const messageIds = msgs.map((m) => m.message_id);
    if (messageIds.length > 0) {
      await tx.query(
        "UPDATE messages SET content = $1, status = 'redacted' WHERE id = ANY($2::uuid[]) AND user_id = $3",
        [REDACTED_ANSWER, messageIds, userId],
      );
      // Quotes from *other* documents in a redacted answer go too; the answer no longer exists.
      await tx.query("DELETE FROM citations WHERE message_id = ANY($1::uuid[])", [messageIds]);
    }
    await tx.query("DELETE FROM documents WHERE id = $1 AND user_id = $2", [documentId, userId]);
    return { paths: files.map((f) => f.storage_path), redacted: messageIds.length };
  });
  await Promise.all(paths.map((p) => removeFile(p)));
  return { redactedMessages: redacted };
}

export async function retryProcessing(userId: string, documentId: string): Promise<void> {
  const { rows } = await pool.query("SELECT 1 FROM documents WHERE id = $1 AND user_id = $2", [documentId, userId]);
  if (!rows[0]) throw notFound("Document not found.");
  const { rowCount } = await pool.query(
    `UPDATE document_versions v SET status = 'queued', progress = 0, status_detail = NULL, attempts = 0, locked_at = NULL
       FROM documents d
      WHERE d.id = $1 AND d.user_id = $2 AND v.id = d.current_version_id AND v.status = 'failed'`,
    [documentId, userId],
  );
  if (!rowCount) throw new HttpError(409, "Only a failed document can be retried.", "not_failed");
}

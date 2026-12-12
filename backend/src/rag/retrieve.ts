import { config } from "../config.js";
import { pool, toVector } from "../db/pool.js";
import { embedQuery } from "./embeddings.js";

export interface RetrievedChunk {
  id: string;
  documentId: string;
  versionId: string;
  documentTitle: string;
  versionNumber: number;
  pageStart: number | null;
  pageEnd: number | null;
  section: string | null;
  kind: "text" | "table";
  content: string;
  score: number;
  similarity: number | null;
}

/**
 * Hybrid retrieval over the user's own, current-version chunks.
 *
 * - Vector search finds passages that mean the same thing in different words.
 * - Keyword search finds exact terms that embeddings blur: clause numbers, product codes,
 *   names, figures in tables.
 * Both lists are merged with reciprocal rank fusion (no score calibration needed).
 *
 * Isolation: every query is constrained by user_id AND by joining through
 * documents.current_version_id, so other users' data and superseded versions are
 * unreachable by construction, not by a filter someone could forget.
 */
export async function retrieve(
  userId: string,
  query: string,
  documentIds: string[] | null,
): Promise<RetrievedChunk[]> {
  const n = config.RETRIEVAL_CANDIDATES;
  const scope = documentIds && documentIds.length > 0 ? documentIds : null;
  const queryVector = toVector(await embedQuery(query));

  const [vector, keyword] = await Promise.all([
    pool.query<{ id: string; similarity: number }>(
      `SELECT c.id, 1 - (c.embedding <=> $2::vector) AS similarity
         FROM chunks c
         JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id
        WHERE c.user_id = $1 AND d.user_id = $1
          AND ($3::uuid[] IS NULL OR d.id = ANY($3::uuid[]))
        ORDER BY c.embedding <=> $2::vector
        LIMIT $4`,
      [userId, queryVector, scope, n],
    ),
    pool.query<{ id: string }>(
      // OR together the query's stemmed terms; rank by how many and how close together they match.
      `WITH q AS (
         SELECT to_tsquery('simple', string_agg(quote_literal(lexeme), ' | ')) AS tsq
           FROM unnest(tsvector_to_array(to_tsvector('english', $2))) AS lexeme
       )
       SELECT c.id
         FROM chunks c
         JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id, q
        WHERE c.user_id = $1 AND d.user_id = $1
          AND ($3::uuid[] IS NULL OR d.id = ANY($3::uuid[]))
          AND q.tsq IS NOT NULL AND c.tsv @@ q.tsq
        ORDER BY ts_rank_cd(c.tsv, q.tsq) DESC
        LIMIT $4`,
      [userId, query, scope, n],
    ),
  ]);

  // Reciprocal rank fusion. Vector hits below the similarity floor are dropped as noise,
  // so an off-topic question can come back with nothing rather than with junk.
  const K = 60;
  const scores = new Map<string, { score: number; similarity: number | null }>();
  vector.rows.forEach((r, rank) => {
    if (r.similarity < config.MIN_VECTOR_SIMILARITY) return;
    scores.set(r.id, { score: 1 / (K + rank + 1), similarity: r.similarity });
  });
  keyword.rows.forEach((r, rank) => {
    const prev = scores.get(r.id);
    const add = 1 / (K + rank + 1);
    scores.set(r.id, { score: (prev?.score ?? 0) + add, similarity: prev?.similarity ?? null });
  });
  // A keyword-only hit on a single common word is weak evidence; require that keyword-only
  // results also be at least loosely related by meaning.
  const simById = new Map(vector.rows.map((r) => [r.id, r.similarity]));
  for (const [id, s] of scores) {
    if (s.similarity === null) {
      const sim = simById.get(id);
      if (sim !== undefined && sim < config.MIN_VECTOR_SIMILARITY - 0.1) scores.delete(id);
    }
  }

  const top = [...scores.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, config.RETRIEVAL_TOP_K);
  if (top.length === 0) return [];

  const { rows } = await pool.query(
    `SELECT c.id, c.document_id, c.version_id, c.page_start, c.page_end, c.section, c.kind, c.content,
            d.title, v.version_number
       FROM chunks c
       JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id
       JOIN document_versions v ON v.id = c.version_id
      WHERE c.user_id = $1 AND c.id = ANY($2::uuid[])`,
    [userId, top.map(([id]) => id)],
  );
  const byId = new Map(rows.map((r) => [r.id as string, r]));
  return top
    .filter(([id]) => byId.has(id))
    .map(([id, s]) => {
      const r = byId.get(id)!;
      return {
        id,
        documentId: r.document_id,
        versionId: r.version_id,
        documentTitle: r.title,
        versionNumber: r.version_number,
        pageStart: r.page_start,
        pageEnd: r.page_end,
        section: r.section,
        kind: r.kind,
        content: r.content,
        score: s.score,
        similarity: s.similarity ?? simById.get(id) ?? null,
      };
    });
}

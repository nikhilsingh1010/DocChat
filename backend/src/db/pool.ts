import pg from "pg";
import { config } from "../config.js";

export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });

export type Queryable = Pick<pg.Pool | pg.PoolClient, "query">;

/** Run fn inside a transaction; rolls back on any thrown error. */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** pgvector literal for a JS number array. */
export function toVector(values: ArrayLike<number>): string {
  return `[${Array.from(values).join(",")}]`;
}

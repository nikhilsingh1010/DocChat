import fs from "node:fs/promises";
import pg from "pg";

/** Recreate the test database from scratch before the run. */
export default async function setup() {
  const url = new URL(process.env.TEST_DATABASE_URL ?? "postgres://docchat:docchat@localhost:5544/docchat_test");
  const dbName = url.pathname.slice(1);
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await client.query(`CREATE DATABASE ${dbName}`);
  await client.end();
  await fs.rm("./data/test-uploads", { recursive: true, force: true });
}

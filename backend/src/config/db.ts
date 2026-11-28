import fs from "fs";
import path from "path";
import { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";
import { env } from "./env";
import { logger } from "./logger";

let activePool: Pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

activePool.on("error", (err) => {
  logger.error({ err }, "Unexpected PostgreSQL idle client error");
});

export function setPool(customPool: Pool): void {
  activePool = customPool;
}

export function getPool(): Pool {
  return activePool;
}

export async function query<T extends QueryResultRow = any>(
  text: string,
  params?: any[]
): Promise<QueryResult<T>> {
  return activePool.query<T>(text, params);
}

export async function withTransaction<T>(
  callback: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await activePool.connect();
  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function ensureDatabaseSchema(): Promise<boolean> {
  try {
    const schemaPath = path.resolve(
      __dirname,
      "../../../infra/postgres/init.sql"
    );
    if (fs.existsSync(schemaPath)) {
      const sql = fs.readFileSync(schemaPath, "utf-8");
      await activePool.query(sql);
      logger.info("PostgreSQL + pgvector schema verified.");
    }
    return true;
  } catch (err) {
    logger.warn({ err }, "Could not auto-apply init.sql schema on startup.");
    return false;
  }
}

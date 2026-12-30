import pg from "pg";

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  transaction<R>(fn: (tx: Db) => Promise<R>): Promise<R>;
  close(): Promise<void>;
}

export function pgDb(connectionString: string): Db {
  const pool = new pg.Pool({ connectionString });
  return {
    query: async <T>(sql: string, params: unknown[] = []) => {
      const result = await pool.query(sql, params);
      return { rows: result.rows as T[] };
    },
    async transaction(fn) {
      const client = await pool.connect();
      const tx: Db = {
        query: async <T>(sql: string, params: unknown[] = []) => {
          const result = await client.query(sql, params);
          return { rows: result.rows as T[] };
        },
        transaction: (inner) => inner(tx),
        close: async () => {},
      };
      try {
        await client.query("BEGIN");
        const result = await fn(tx);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/** PGlite (embedded Postgres): tests, and local development without a server. */
export async function pgliteDb(dataDir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const lite = await PGlite.create(dataDir);
  type Queryable = Pick<typeof lite, "query">;
  const wrap = (q: Queryable): Db => ({
    query: async <T>(sql: string, params: unknown[] = []) => {
      const result = await q.query<T>(sql, params);
      return { rows: result.rows };
    },
    transaction: (fn) => lite.transaction((tx) => fn(wrap(tx))) as Promise<never>,
    close: () => lite.close(),
  });
  return wrap(lite);
}

export function openDb(env: NodeJS.ProcessEnv = process.env): Promise<Db> {
  if (env.DATABASE_URL) return Promise.resolve(pgDb(env.DATABASE_URL));
  return pgliteDb(env.PGLITE_DIR);
}

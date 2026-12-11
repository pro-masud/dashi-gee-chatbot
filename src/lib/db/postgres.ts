import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';

const globalForPg = globalThis as unknown as {
  __deshiGeePgPool?: Pool | null;
  __deshiGeePgPoolUrl?: string;
  __deshiGeePgSchemaPromise?: Promise<void> | null;
  __deshiGeePgSchemaReadyUrl?: string;
};

export function getDatabaseUrl(): string {
  const raw = String(
    process.env.DATABASE_URL ||
      process.env.POSTGRES_URL ||
      process.env.NEON_DATABASE_URL ||
      process.env.SUPABASE_DB_URL ||
      ''
  ).trim();
  // Strip accidental surrounding quotes from copied snippets
  return raw.replace(/^['"]+|['"]+$/g, '').trim();
}

export function isDatabaseConfigured(): boolean {
  const url = getDatabaseUrl();
  return /^postgres(?:ql)?:\/\//i.test(url);
}

export function shouldEnablePgSsl(
  connectionString: string
): boolean | { rejectUnauthorized: boolean } {
  const lower = connectionString.toLowerCase();
  if (lower.includes('sslmode=disable') || lower.includes('ssl=false')) {
    return false;
  }
  // Explicit certificate verification requested: honour it instead of silently skipping the check.
  if (lower.includes('sslmode=verify-full') || lower.includes('sslmode=verify-ca')) {
    return { rejectUnauthorized: true };
  }
  if (lower.includes('sslmode=require') || lower.includes('ssl=true')) {
    return { rejectUnauthorized: false };
  }
  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      return false;
    }
    // Neon, Supabase, Render, Railway, Cloud SQL public endpoints require TLS.
    return { rejectUnauthorized: false };
  } catch {
    return { rejectUnauthorized: false };
  }
}

/**
 * Strips `sslmode` from the URL passed to `pg.Pool` after `shouldEnablePgSsl()` has already
 * resolved the explicit `ssl` Pool option. Prevents pg-connection-string >= 2.7 / pg >= 8.23
 * from emitting a runtime SECURITY WARNING for Neon/Supabase `?sslmode=require` URLs.
 */
export function normalizePgConnectionString(connectionString: string): string {
  try {
    const parsed = new URL(connectionString);
    const sslMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
    if (sslMode === 'prefer' || sslMode === 'require' || sslMode === 'verify-ca') {
      parsed.searchParams.delete('sslmode');
      return parsed.toString();
    }
    return connectionString;
  } catch {
    return connectionString;
  }
}

export class DatabaseNotConfiguredError extends Error {
  readonly code = 'database_not_configured';
  constructor(message = 'PostgreSQL DATABASE_URL is not configured in environment variables.') {
    super(message);
    this.name = 'DatabaseNotConfiguredError';
  }
}

export function getPgPool(): Pool {
  const url = getDatabaseUrl();
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError();
  }
  if (globalForPg.__deshiGeePgPool && globalForPg.__deshiGeePgPoolUrl === url) {
    return globalForPg.__deshiGeePgPool;
  }
  if (globalForPg.__deshiGeePgPool) {
    void globalForPg.__deshiGeePgPool.end().catch(() => {});
  }
  const sslConfig = shouldEnablePgSsl(url);
  const pool = new Pool({
    connectionString: normalizePgConnectionString(url),
    ssl: sslConfig,
    max: Number(process.env.PG_POOL_MAX || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 8_000,
  });
  pool.on('error', (err) => {
    console.error('[postgres] idle client error:', err instanceof Error ? err.message : String(err));
  });
  globalForPg.__deshiGeePgPool = pool;
  globalForPg.__deshiGeePgPoolUrl = url;
  globalForPg.__deshiGeePgSchemaReadyUrl = undefined;
  globalForPg.__deshiGeePgSchemaPromise = null;
  return pool;
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS admin_users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by_email TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_login_at TIMESTAMPTZ
  )`,
  `CREATE INDEX IF NOT EXISTS idx_admin_users_email ON admin_users (LOWER(email))`,
  `ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ`,
  `CREATE TABLE IF NOT EXISTS orders (
    order_number TEXT PRIMARY KEY,
    phone TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    total_bdt NUMERIC NOT NULL DEFAULT 0,
    tracking_token_hash TEXT,
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_phone ON orders (phone)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_status ON orders (status)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_tracking_hash ON orders (tracking_token_hash)`,
  `CREATE TABLE IF NOT EXISTS app_documents (
    collection TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (collection, doc_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_app_documents_col_updated ON app_documents (collection, updated_at DESC)`,
];

export const SCHEMA_READY_CHECK_SQL = `SELECT
  to_regclass('public.admin_users') IS NOT NULL
  AND to_regclass('public.orders') IS NOT NULL
  AND to_regclass('public.app_documents') IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'admin_users'
      AND column_name = 'password_changed_at'
  ) AS ready`;

export function buildBatchSchemaSql(): string {
  return SCHEMA_STATEMENTS.join(';\n');
}

/**
 * Lazily ensures PostgreSQL tables & indexes exist on first database use.
 * Uses a single lightweight read-only check first (1 RTT, zero DDL locks) so serverless
 * cold starts skip 10 sequential CREATE/ALTER round-trips whenever the schema already exists.
 */
export async function ensurePgSchema(): Promise<void> {
  const url = getDatabaseUrl();
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError();
  }
  if (globalForPg.__deshiGeePgSchemaReadyUrl === url) {
    return;
  }
  if (globalForPg.__deshiGeePgSchemaPromise) {
    return globalForPg.__deshiGeePgSchemaPromise;
  }

  const run = (async () => {
    const pool = getPgPool();
    const client = await pool.connect();
    try {
      try {
        const check = await client.query<{ ready?: boolean }>(SCHEMA_READY_CHECK_SQL);
        if (check.rows?.[0]?.ready === true) {
          globalForPg.__deshiGeePgSchemaReadyUrl = url;
          return;
        }
      } catch {
        // Fall through to full idempotent DDL creation
      }

      try {
        await client.query(buildBatchSchemaSql());
      } catch {
        for (const sql of SCHEMA_STATEMENTS) {
          await client.query(sql);
        }
      }
      globalForPg.__deshiGeePgSchemaReadyUrl = url;
    } finally {
      client.release();
    }
  })();

  globalForPg.__deshiGeePgSchemaPromise = run;
  try {
    await run;
  } finally {
    if (globalForPg.__deshiGeePgSchemaPromise === run) {
      globalForPg.__deshiGeePgSchemaPromise = null;
    }
  }
}

export async function pgQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  await ensurePgSchema();
  const pool = getPgPool();
  return pool.query<T>(text, params);
}

export async function withPgTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  await ensurePgSchema();
  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback error after connection failure
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function checkPostgresHealth(): Promise<{
  ok: boolean;
  configured: boolean;
  latencyMs: number;
  detail: string;
}> {
  const started = Date.now();
  if (!isDatabaseConfigured()) {
    return {
      ok: false,
      configured: false,
      latencyMs: Date.now() - started,
      detail: 'DATABASE_URL is not configured. Add your Neon or Supabase PostgreSQL URL in Settings -> Secrets.',
    };
  }
  try {
    await ensurePgSchema();
    const pool = getPgPool();
    await pool.query('SELECT 1 AS ok');
    return {
      ok: true,
      configured: true,
      latencyMs: Date.now() - started,
      detail: 'PostgreSQL connected and schema ready.',
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      latencyMs: Date.now() - started,
      detail: err instanceof Error ? err.message.slice(0, 180) : 'PostgreSQL connection failed.',
    };
  }
}

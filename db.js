// Database layer.
// Production: Postgres via DATABASE_URL (Supabase pooled connection string).
// Local dev only: if DATABASE_URL is absent, falls back to a local SQLite file
// so the app can be tested without a database server. Production always uses Postgres.
const path = require('path');

const SCHEMA = 'qrord'; // own schema in Postgres so it never collides with other apps
let pool = null;
let sqlite = null;
let mode = 'postgres';

if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    // TLS with certificate verification ON by default for hosted DB (Neon/Supabase
    // pooled endpoints present publicly-trusted certs). DB_SSL_STRICT=0 is an
    // emergency escape hatch only. NOTE: no `options` startup parameter — PgBouncer
    // transaction pooling rejects unknown startup parameters and breaks every query.
    ssl: process.env.DATABASE_URL.includes('localhost') ? false
      : { rejectUnauthorized: process.env.DB_SSL_STRICT !== '0' },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });
} else if (process.env.NODE_ENV === 'production' || process.env.VERCEL) {
  // Fail safely: never silently fall back to a local file DB in production.
  throw new Error('DATABASE_URL env var is missing. Refusing to start in production.');
} else {
  mode = 'sqlite';
  const { DatabaseSync } = require('node:sqlite');
  sqlite = new DatabaseSync(process.env.SQLITE_PATH || path.join(__dirname, 'local-dev.db'));
  sqlite.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
}

function toSqlite(sql) {
  return sql
    .replaceAll(SCHEMA + '.', '')
    .replace(/\$(\d+)/g, '?')
    .replace(/SERIAL PRIMARY KEY/g, 'INTEGER PRIMARY KEY AUTOINCREMENT')
    .replace(/TIMESTAMPTZ/g, 'TEXT')
    .replace(/BOOLEAN/g, 'INTEGER')
    .replace(/DEFAULT NOW\(\)/g, "DEFAULT (datetime('now'))")
    .replace(/NOW\(\)/g, "datetime('now')")
    .replace(/::int/g, '')
    .replace(/::text/g, '');
}

async function query(sql, params = []) {
  if (mode === 'postgres') {
    const r = await pool.query(sql, params);
    return r.rows;
  }
  const stmt = sqlite.prepare(toSqlite(sql));
  // Expand $n placeholders (same $n may appear twice) into positional params.
  const order = [...sql.matchAll(/\$(\d+)/g)].map((m) => params[Number(m[1]) - 1]);
  const clean = (order.length ? order : params).map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p));
  if (/^\s*(SELECT|WITH)/i.test(sql) || /RETURNING/i.test(sql)) {
    return stmt.all(...clean);
  }
  stmt.run(...clean);
  return [];
}

// Run fn(q) inside a transaction. q(sql, params) -> rows.
async function tx(fn) {
  if (mode === 'postgres') {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const q = async (sql, params = []) => (await client.query(sql, params)).rows;
      const out = await fn(q);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  // SQLite is a single connection: serialize transactions so concurrent
  // requests queue instead of failing with "cannot start a transaction".
  const run = async () => {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const out = await fn(query);
      sqlite.exec('COMMIT');
      return out;
    } catch (e) {
      try { sqlite.exec('ROLLBACK'); } catch {}
      throw e;
    }
  };
  const result = sqliteTxChain.then(run, run);
  sqliteTxChain = result.catch(() => {});
  return result;
}
let sqliteTxChain = Promise.resolve();

const DDL = [
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.restaurants (
     id SERIAL PRIMARY KEY,
     slug TEXT UNIQUE NOT NULL,
     name TEXT NOT NULL,
     owner_name TEXT NOT NULL DEFAULT '',
     mobile TEXT UNIQUE NOT NULL,
     password_hash TEXT NOT NULL,
     monthly_price INTEGER NOT NULL DEFAULT 499,
     status TEXT NOT NULL DEFAULT 'inactive',
     paid_until TEXT,
     is_demo INTEGER NOT NULL DEFAULT 0,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.super_admins (
     id SERIAL PRIMARY KEY,
     username TEXT UNIQUE NOT NULL,
     password_hash TEXT NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.kitchen_users (
     id SERIAL PRIMARY KEY,
     restaurant_id INTEGER NOT NULL REFERENCES ${SCHEMA}.restaurants(id) ON DELETE CASCADE,
     username TEXT UNIQUE NOT NULL,
     password_hash TEXT NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.menu_items (
     id SERIAL PRIMARY KEY,
     restaurant_id INTEGER NOT NULL REFERENCES ${SCHEMA}.restaurants(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     price INTEGER NOT NULL,
     photo_url TEXT NOT NULL DEFAULT '',
     stock INTEGER NOT NULL DEFAULT 0,
     category TEXT NOT NULL DEFAULT 'Main Course',
     veg INTEGER NOT NULL DEFAULT 1,
     is_active INTEGER NOT NULL DEFAULT 1,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.dining_tables (
     id SERIAL PRIMARY KEY,
     restaurant_id INTEGER NOT NULL REFERENCES ${SCHEMA}.restaurants(id) ON DELETE CASCADE,
     label TEXT NOT NULL,
     code TEXT UNIQUE NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.orders (
     id SERIAL PRIMARY KEY,
     restaurant_id INTEGER NOT NULL REFERENCES ${SCHEMA}.restaurants(id) ON DELETE CASCADE,
     table_id INTEGER,
     table_label TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'Placed',
     note TEXT NOT NULL DEFAULT '',
     total INTEGER NOT NULL DEFAULT 0,
     device_id TEXT NOT NULL DEFAULT '',
     reject_reason TEXT NOT NULL DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.order_items (
     id SERIAL PRIMARY KEY,
     order_id INTEGER NOT NULL REFERENCES ${SCHEMA}.orders(id) ON DELETE CASCADE,
     item_id INTEGER,
     name TEXT NOT NULL,
     price INTEGER NOT NULL,
     qty INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.payments (
     id SERIAL PRIMARY KEY,
     restaurant_id INTEGER NOT NULL REFERENCES ${SCHEMA}.restaurants(id) ON DELETE CASCADE,
     amount INTEGER NOT NULL,
     months INTEGER NOT NULL DEFAULT 1,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.settings (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.login_attempts (
     key TEXT PRIMARY KEY,
     count INTEGER NOT NULL DEFAULT 0,
     locked_until TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.security_events (
     id SERIAL PRIMARY KEY,
     event TEXT NOT NULL,
     actor_role TEXT NOT NULL DEFAULT '',
     actor_id TEXT NOT NULL DEFAULT '',
     restaurant_id INTEGER,
     detail TEXT NOT NULL DEFAULT '',
     ip TEXT NOT NULL DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.rate_limits (
     key TEXT PRIMARY KEY,
     window_start TEXT NOT NULL,
     count INTEGER NOT NULL DEFAULT 0
   )`,
];

// Additive migrations (idempotent; each is tried and ignored if already applied).
const MIGRATIONS = [
  `ALTER TABLE ${SCHEMA}.restaurants ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE ${SCHEMA}.restaurants ADD COLUMN mfa_secret TEXT`,
  `ALTER TABLE ${SCHEMA}.restaurants ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE ${SCHEMA}.restaurants ADD COLUMN mfa_recovery TEXT`,
  `ALTER TABLE ${SCHEMA}.super_admins ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE ${SCHEMA}.super_admins ADD COLUMN mfa_secret TEXT`,
  `ALTER TABLE ${SCHEMA}.super_admins ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE ${SCHEMA}.super_admins ADD COLUMN mfa_recovery TEXT`,
  `ALTER TABLE ${SCHEMA}.kitchen_users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE ${SCHEMA}.kitchen_users ADD COLUMN mfa_secret TEXT`,
  `ALTER TABLE ${SCHEMA}.kitchen_users ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE ${SCHEMA}.kitchen_users ADD COLUMN mfa_recovery TEXT`,
  `ALTER TABLE ${SCHEMA}.orders ADD COLUMN idempotency_key TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS orders_idempotency_idx ON ${SCHEMA}.orders (restaurant_id, idempotency_key) WHERE idempotency_key IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS security_events_created_idx ON ${SCHEMA}.security_events (id DESC)`,
  // Super Admin singleton: at most one row can ever exist (atomic first setup).
  `ALTER TABLE ${SCHEMA}.super_admins ADD COLUMN singleton INTEGER NOT NULL DEFAULT 1`,
  `CREATE UNIQUE INDEX IF NOT EXISTS super_admins_singleton_idx ON ${SCHEMA}.super_admins (singleton)`,
  `ALTER TABLE ${SCHEMA}.kitchen_users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`,
  // Published static menu snapshot (versioned JSON served via CDN cache).
  `ALTER TABLE ${SCHEMA}.restaurants ADD COLUMN menu_version INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE ${SCHEMA}.restaurants ADD COLUMN menu_snapshot TEXT`,
  `ALTER TABLE ${SCHEMA}.restaurants ADD COLUMN menu_published_at TEXT`,
  // Menu price integrity (audit 2026-12-22): whole rupees 1..100000, matching
  // app-side strictPrice(). NOT VALID first so the constraint enforces all
  // new/updated rows even if a legacy row somehow sits outside the range;
  // VALIDATE then checks existing rows (every app write path already kept
  // prices in range, so this is expected to pass; if it ever failed, the
  // migration catch keeps the app booting and new writes stay enforced).
  // SQLite cannot add table constraints after creation — that statement
  // fails there and is ignored; app-side validation covers local dev.
  `ALTER TABLE ${SCHEMA}.menu_items ADD CONSTRAINT menu_items_price_range CHECK (price >= 1 AND price <= 100000) NOT VALID`,
  `ALTER TABLE ${SCHEMA}.menu_items VALIDATE CONSTRAINT menu_items_price_range`,
  // Exactly ONE superadmin ever (owner rule): singleton column is pinned to
  // 1 and uniquely indexed, so a second row cannot be inserted by any path.
  `ALTER TABLE ${SCHEMA}.super_admins ADD CONSTRAINT super_admins_singleton_one CHECK (singleton = 1) NOT VALID`,
  `ALTER TABLE ${SCHEMA}.super_admins VALIDATE CONSTRAINT super_admins_singleton_one`,
];

// Bump when DDL/MIGRATIONS change so existing databases re-run the full init once.
const SCHEMA_VERSION = '5';

async function initDb() {
  // Fast path (every serverless cold start): one indexed lookup instead of ~33
  // sequential DDL/migration round trips to the pooled Postgres.
  try {
    const rows = await query(`SELECT value FROM ${SCHEMA}.settings WHERE key='schema_version'`);
    if (rows[0] && rows[0].value === SCHEMA_VERSION) return;
  } catch { /* settings table does not exist yet -> full init below */ }
  if (mode === 'postgres') {
    await pool.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
  }
  for (const sql of DDL) await query(sql);
  for (const sql of MIGRATIONS) {
    try { await query(sql); } catch { /* column/index already exists */ }
  }
  await query(
    `INSERT INTO ${SCHEMA}.settings (key,value) VALUES ('schema_version',$1)
     ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`, [SCHEMA_VERSION]);
}

module.exports = { query, tx, initDb, mode, SCHEMA };

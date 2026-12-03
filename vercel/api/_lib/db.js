const { neon } = require("@neondatabase/serverless");

let client;
let schemaPromise;

function getSql() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) throw new Error("DATABASE_URL is not configured");
  if (!client) client = neon(url);
  return client;
}

function ensureSchema() {
  if (!schemaPromise) {
    const sql = getSql();
    schemaPromise = (async () => {
      await sql.query(`CREATE TABLE IF NOT EXISTS eyay_kv (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        expires_at TIMESTAMPTZ
      )`);
      await sql.query(`CREATE INDEX IF NOT EXISTS eyay_kv_expires_at_idx ON eyay_kv (expires_at)`);
      await sql.query(`CREATE TABLE IF NOT EXISTS eyay_purchases (
        sale_id TEXT PRIMARY KEY,
        order_number TEXT,
        product_id TEXT NOT NULL,
        email TEXT NOT NULL,
        full_name TEXT,
        price_cents INTEGER,
        currency TEXT,
        license_id TEXT,
        license_key TEXT,
        email_status TEXT NOT NULL DEFAULT 'pending',
        email_id TEXT,
        error TEXT,
        raw_payload JSONB NOT NULL,
        purchased_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);
      await sql.query(`CREATE INDEX IF NOT EXISTS eyay_purchases_email_idx ON eyay_purchases (email)`);
    })().catch((error) => {
      schemaPromise = null;
      throw error;
    });
  }
  return schemaPromise;
}

async function query(text, params = []) {
  await ensureSchema();
  return getSql().query(text, params);
}

module.exports = { getSql, ensureSchema, query };

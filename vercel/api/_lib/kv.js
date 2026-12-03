const { query } = require("./db");

function liveWhere(alias = "") {
  const prefix = alias ? `${alias}.` : "";
  return `(${prefix}expires_at IS NULL OR ${prefix}expires_at > NOW())`;
}

async function read(key) {
  const rows = await query(
    `SELECT value FROM eyay_kv WHERE key = $1 AND ${liveWhere()} LIMIT 1`,
    [String(key)]
  );
  return rows[0]?.value ?? null;
}

async function write(key, value, options = {}) {
  const expiresAt = options.ex
    ? new Date(Date.now() + Number(options.ex) * 1000).toISOString()
    : null;
  await query(
    `INSERT INTO eyay_kv (key, value, expires_at) VALUES ($1, $2::jsonb, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at`,
    [String(key), JSON.stringify(value), expiresAt]
  );
  return "OK";
}

const kv = {
  get: read,
  set: write,
  async del(...keys) {
    const flat = keys.flat().map(String);
    if (!flat.length) return 0;
    const rows = await query(`DELETE FROM eyay_kv WHERE key = ANY($1::text[]) RETURNING key`, [flat]);
    return rows.length;
  },
  async hgetall(key) {
    const value = await read(key);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  },
  async hset(key, fields) {
    const current = (await kv.hgetall(key)) || {};
    await write(key, { ...current, ...fields });
    return Object.keys(fields || {}).length;
  },
  async hincrby(key, field, increment) {
    return kv.hincrbyfloat(key, field, Number(increment));
  },
  async hincrbyfloat(key, field, increment) {
    const current = (await kv.hgetall(key)) || {};
    const next = Number(current[field] || 0) + Number(increment);
    current[field] = next;
    await write(key, current);
    return next;
  },
  async lpush(key, ...items) {
    const current = await read(key);
    const list = Array.isArray(current) ? current : [];
    list.unshift(...items);
    await write(key, list);
    return list.length;
  },
  async lrange(key, start, stop) {
    const current = await read(key);
    const list = Array.isArray(current) ? current : [];
    const end = Number(stop) < 0 ? list.length + Number(stop) + 1 : Number(stop) + 1;
    return list.slice(Number(start), end);
  },
  async ltrim(key, start, stop) {
    const list = await kv.lrange(key, start, stop);
    await write(key, list);
    return "OK";
  },
  async zadd(key, entry) {
    const current = (await read(key)) || {};
    const entries = Array.isArray(entry) ? entry : [entry];
    for (const item of entries) current[String(item.member)] = Number(item.score);
    await write(key, current);
    return entries.length;
  },
  async zrange(key, min, max, options = {}) {
    const current = (await read(key)) || {};
    const entries = Object.entries(current).sort((a, b) => Number(a[1]) - Number(b[1]));
    if (options.byScore) {
      return entries.filter(([, score]) => Number(score) >= Number(min) && Number(score) <= Number(max)).map(([member]) => member);
    }
    const stop = Number(max) < 0 ? entries.length + Number(max) + 1 : Number(max) + 1;
    return entries.slice(Number(min), stop).map(([member]) => member);
  },
  async zremrangebyscore(key, min, max) {
    const current = (await read(key)) || {};
    let removed = 0;
    for (const [member, score] of Object.entries(current)) {
      if (Number(score) >= Number(min) && Number(score) <= Number(max)) {
        delete current[member];
        removed += 1;
      }
    }
    await write(key, current);
    return removed;
  },
  async scan(cursor, options = {}) {
    const pattern = String(options.match || "*").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "%");
    const rows = await query(
      `SELECT key FROM eyay_kv WHERE key LIKE $1 AND ${liveWhere()} ORDER BY key LIMIT $2`,
      [pattern, Number(options.count || 100)]
    );
    return [0, rows.map((row) => row.key)];
  },
};

module.exports = { kv };

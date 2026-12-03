const { kv } = require("../_lib/kv");

// Retention windows
const HOURLY_RETENTION_MS = 7  * 24 * 3600 * 1000; //  7 days
const DAILY_RETENTION_MS  = 90 * 24 * 3600 * 1000; // 90 days

function checkAuth(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.warn("[cleanup-usage] CRON_SECRET is not set — requests will always be rejected");
    return false;
  }
  return req.headers.authorization === `Bearer ${secret}`;
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).end();
  if (!checkAuth(req)) return res.status(401).json({ error: "Non autorisé" });

  const now          = Date.now();
  const hourlyCutoff = now - HOURLY_RETENTION_MS;
  const dailyCutoff  = now - DAILY_RETENTION_MS;

  try {
    // ── Hourly buckets (older than 7 days) ───────────────────────────────────
    // Scores in usage:h:idx are epoch-ms timestamps (start of each UTC hour bucket).
    const oldHourly = await kv.zrange("usage:h:idx", 0, hourlyCutoff, { byScore: true });
    let deletedHourly = 0;
    if (oldHourly && oldHourly.length > 0) {
      await Promise.all(oldHourly.map((m) => kv.del(`usage:h:${m}`)));
      await kv.zremrangebyscore("usage:h:idx", 0, hourlyCutoff);
      deletedHourly = oldHourly.length;
    }

    // ── Daily buckets (older than 90 days) ───────────────────────────────────
    const oldDaily = await kv.zrange("usage:d:idx", 0, dailyCutoff, { byScore: true });
    let deletedDaily = 0;
    if (oldDaily && oldDaily.length > 0) {
      await Promise.all(oldDaily.map((m) => kv.del(`usage:d:${m}`)));
      await kv.zremrangebyscore("usage:d:idx", 0, dailyCutoff);
      deletedDaily = oldDaily.length;
    }

    console.log(`[cleanup-usage] hourly=${deletedHourly} daily=${deletedDaily}`);
    return res.status(200).json({
      ok: true,
      deletedHourlyBuckets: deletedHourly,
      deletedDailyBuckets: deletedDaily,
    });
  } catch (err) {
    console.error("[cleanup-usage] error:", err);
    return res.status(500).json({ error: "Erreur serveur" });
  }
};

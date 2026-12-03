const { kv } = require("../../_lib/kv");
const { parseTimeRange } = require("../../_lib/usage-buckets");

function setCORSHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

function checkAdminAuth(req) {
  const secret = process.env.ADMIN_SECRET;
  if (!secret) return false;
  return req.headers.authorization === `Bearer ${secret}`;
}

async function handleSummary(req, res, fromMs, toMs, useHourly) {
  const idxKey = useHourly ? "usage:h:idx" : "usage:d:idx";
  const prefix = useHourly ? "usage:h:" : "usage:d:";

  const members = await kv.zrange(idxKey, fromMs, toMs, { byScore: true });

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;
  let totalRequests = 0;
  let unknownCostRequests = 0;
  let hasCost = false;

  if (members && members.length > 0) {
    const bucketData = await Promise.all(
      members.map((m) => kv.hgetall(`${prefix}${m}`))
    );
    for (const b of bucketData) {
      if (!b) continue;
      totalRequests += Number(b.requestCount || 0);
      totalInputTokens += Number(b.inputTokensSum || 0);
      totalOutputTokens += Number(b.outputTokensSum || 0);
      unknownCostRequests += Number(b.unknownCostCount || 0);
      if (b.costUsdSum != null) {
        totalCostUsd += Number(b.costUsdSum);
        hasCost = true;
      }
    }
  }

  return res.status(200).json({
    fromMs,
    toMs,
    totalRequests,
    inputTokensSum: totalInputTokens,
    outputTokensSum: totalOutputTokens,
    costUsdSum: hasCost ? totalCostUsd : null,
    unknownCostRequests,
  });
}

async function handleByUser(req, res, fromMs, toMs, useHourly) {
  const limit = Math.min(Math.max(parseInt(req.query.limit || "50", 10), 1), 200);
  const sort = req.query.sort || "costDesc";

  const idxKey = useHourly ? "usage:h:idx" : "usage:d:idx";
  const prefix = useHourly ? "usage:h:" : "usage:d:";

  const members = await kv.zrange(idxKey, fromMs, toMs, { byScore: true });

  // Group by keyId
  const grouped = {};
  for (const m of members || []) {
    const sepIdx = m.indexOf("|");
    if (sepIdx === -1) continue;
    const keyId = m.substring(0, sepIdx);
    if (!grouped[keyId]) grouped[keyId] = [];
    grouped[keyId].push(m);
  }

  // Aggregate per user
  const userTotals = await Promise.all(
    Object.entries(grouped).map(async ([keyId, memberList]) => {
      const bucketData = await Promise.all(
        memberList.map((m) => kv.hgetall(`${prefix}${m}`))
      );

      let requestCount = 0;
      let inputTokensSum = 0;
      let outputTokensSum = 0;
      let costUsdSum = 0;
      let unknownCostCount = 0;
      let hasCost = false;
      let lastRequestAt = null;

      for (const b of bucketData) {
        if (!b) continue;
        requestCount += Number(b.requestCount || 0);
        inputTokensSum += Number(b.inputTokensSum || 0);
        outputTokensSum += Number(b.outputTokensSum || 0);
        unknownCostCount += Number(b.unknownCostCount || 0);
        if (b.costUsdSum != null) {
          costUsdSum += Number(b.costUsdSum);
          hasCost = true;
        }
        if (b.updatedAt != null) {
          const ts = Number(b.updatedAt);
          if (lastRequestAt === null || ts > lastRequestAt) lastRequestAt = ts;
        }
      }

      // Fetch key name (falls back to persisted name if key was deleted)
      const keyData = await kv.get(`key:${keyId}`);
      let name = keyId;
      if (keyData) {
        name = keyData.name;
      } else {
        const savedName = await kv.get(`keyname:${keyId}`);
        if (savedName) name = savedName;
      }

      return {
        keyId,
        name,
        requestCount,
        inputTokensSum,
        outputTokensSum,
        costUsdSum: hasCost ? costUsdSum : null,
        unknownCostCount,
        lastRequestAt,
      };
    })
  );

  // Sort
  userTotals.sort((a, b) => {
    if (sort === "costDesc") {
      return (b.costUsdSum || 0) - (a.costUsdSum || 0);
    }
    if (sort === "requestsDesc") {
      return b.requestCount - a.requestCount;
    }
    return 0;
  });

  return res.status(200).json({
    fromMs,
    toMs,
    users: userTotals.slice(0, limit),
  });
}

module.exports = async function handler(req, res) {
  setCORSHeaders(res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Méthode non autorisée" });

  if (!checkAdminAuth(req)) {
    return res.status(401).json({ error: "Non autorisé" });
  }

  let fromMs, toMs, useHourly;
  try {
    ({ fromMs, toMs, useHourly } = parseTimeRange(req.query));
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const { view } = req.query;

  try {
    if (view === "summary") {
      return await handleSummary(req, res, fromMs, toMs, useHourly);
    }
    if (view === "by-user") {
      return await handleByUser(req, res, fromMs, toMs, useHourly);
    }
    return res.status(404).json({ error: "Vue non trouvée" });
  } catch (err) {
    console.error(`Usage ${view} error:`, err);
    return res.status(500).json({ error: "Erreur serveur" });
  }
};

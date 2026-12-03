const { kv } = require("../_lib/kv");

function setCORSHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, PATCH, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

function checkAdminAuth(req) {
  const secret = process.env.ADMIN_SECRET;
  if (!secret) return false;
  return req.headers.authorization === `Bearer ${secret}`;
}

module.exports = async function handler(req, res) {
  setCORSHeaders(res);
  if (req.method === "OPTIONS") return res.status(200).end();

  if (!checkAdminAuth(req)) {
    return res.status(401).json({ error: "Non autorisé" });
  }

  // ── GET: list all referrals with wallet balances ─────────────────────────
  if (req.method === "GET") {
    try {
      let cursor = 0;
      const referralKeys = [];
      do {
        const [nextCursor, keys] = await kv.scan(cursor, { match: "referral:*", count: 100 });
        for (const key of keys) {
          if (/^referral:\d+$/.test(key)) referralKeys.push(key);
        }
        cursor = Number(nextCursor);
      } while (cursor !== 0);

      const referrals = (
        await Promise.all(referralKeys.map((key) => kv.get(key)))
      ).filter(Boolean);

      const enriched = await Promise.all(
        referrals.map(async (r) => {
          const wallet = await kv.hgetall(`wallet:${r.chatId}`);
          const withdrawals = await kv.lrange(`wallet:withdrawals:${r.chatId}`, 0, 49);
          return {
            ...r,
            wallet: {
              balance:        parseFloat(wallet?.balance        || 0),
              totalEarned:    parseFloat(wallet?.totalEarned    || 0),
              totalWithdrawn: parseFloat(wallet?.totalWithdrawn || 0),
              updatedAt:      wallet?.updatedAt || null,
            },
            withdrawals: (withdrawals || []).map((w) =>
              typeof w === "string" ? JSON.parse(w) : w
            ),
          };
        })
      );

      return res.status(200).json(enriched);
    } catch (err) {
      console.error("Admin referrals GET error:", err);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }

  // ── PATCH: adjust wallet balance for a user ──────────────────────────────
  if (req.method === "PATCH") {
    try {
      const { chatId, amount } = req.body || {};
      if (!chatId) {
        return res.status(400).json({ error: "Champ requis : chatId" });
      }
      const delta = parseFloat(amount);
      if (isNaN(delta) || delta === 0) {
        return res.status(400).json({ error: "Champ requis : amount (nombre non nul)" });
      }

      const now = Date.now();
      await kv.hincrbyfloat(`wallet:${chatId}`, "balance", delta);
      if (delta > 0) {
        await kv.hincrbyfloat(`wallet:${chatId}`, "totalEarned", delta);
      } else {
        await kv.hincrbyfloat(`wallet:${chatId}`, "totalWithdrawn", Math.abs(delta));
      }
      await kv.hset(`wallet:${chatId}`, { updatedAt: now });

      const updated = await kv.hgetall(`wallet:${chatId}`);
      return res.status(200).json({
        ok: true,
        chatId: String(chatId),
        delta,
        newBalance: parseFloat(updated?.balance || 0),
      });
    } catch (err) {
      console.error("Admin referrals PATCH error:", err);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }

  return res.status(405).json({ error: "Méthode non autorisée" });
};

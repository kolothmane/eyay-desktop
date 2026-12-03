const { kv } = require("../_lib/kv");

function setCORSHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, DELETE, OPTIONS");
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

  if (req.method === "GET") {
    try {
      const items = await kv.lrange("notifications", 0, 99);
      return res.status(200).json({ notifications: items || [] });
    } catch (err) {
      console.error("Notifications get error:", err);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }

  if (req.method === "DELETE") {
    try {
      await kv.del("notifications");
      return res.status(200).json({ ok: true });
    } catch (err) {
      console.error("Notifications delete error:", err);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }

  return res.status(405).json({ error: "Méthode non autorisée" });
};

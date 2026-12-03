const { kv } = require("../_lib/kv");
const { v4: uuidv4 } = require("uuid");

function setCORSHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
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
      const ids = (await kv.get("promo:ids")) || [];
      const promos = (await Promise.all(ids.map((id) => kv.get(`promo:${id}`)))).filter(Boolean);
      return res.status(200).json(promos);
    } catch (err) {
      console.error("List promos error:", err);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }

  if (req.method === "POST") {
    const { code, sessions, discount } = req.body || {};
    if (!code || sessions == null || discount == null) {
      return res.status(400).json({ error: "Champs requis manquants : code, sessions, discount" });
    }

    const s = Number(sessions);
    const d = Number(discount);

    if (!Number.isInteger(s) || s < 1) {
      return res.status(400).json({ error: "sessions doit être un entier positif" });
    }
    if (isNaN(d) || d < 0 || d > 100) {
      return res.status(400).json({ error: "discount doit être entre 0 et 100" });
    }

    const codeNorm = String(code).trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9\-]{1,}[A-Z0-9]$/.test(codeNorm)) {
      return res.status(400).json({
        error: "Code invalide : lettres majuscules, chiffres et tirets uniquement (min 3 caractères)"
      });
    }

    const existingIds = (await kv.get("promo:ids")) || [];
    const existingData = (await Promise.all(existingIds.map((id) => kv.get(`promo:${id}`)))).filter(Boolean);
    if (existingData.some((p) => p.code === codeNorm)) {
      return res.status(400).json({ error: "Ce code promo existe déjà" });
    }

    const id = uuidv4();
    const promoData = {
      id,
      code: codeNorm,
      sessions: s,
      discount: d,
      used: false,
      usedAt: null,
      usedBy: null,
      createdAt: Date.now(),
    };

    try {
      await kv.set(`promo:${id}`, promoData);
      existingIds.push(id);
      await kv.set("promo:ids", existingIds);
      return res.status(201).json(promoData);
    } catch (err) {
      console.error("Create promo error:", err);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }

  if (req.method === "DELETE") {
    const { id } = req.body || {};
    if (!id) return res.status(400).json({ error: "id requis" });

    try {
      await kv.del(`promo:${id}`);
      const ids = (await kv.get("promo:ids")) || [];
      await kv.set("promo:ids", ids.filter((i) => i !== id));
      return res.status(200).json({ ok: true });
    } catch (err) {
      console.error("Delete promo error:", err);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }

  return res.status(405).json({ error: "Méthode non autorisée" });
};

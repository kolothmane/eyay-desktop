const { kv } = require("../../_lib/kv");

function setCORSHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "PATCH, DELETE, OPTIONS");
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

  const { id } = req.query;

  if (req.method === "DELETE") {
    try {
      const keyData = await kv.get(`key:${id}`);
      if (!keyData) return res.status(404).json({ error: "Clé introuvable" });

      // Persist the key name so usage history can still display it after deletion
      await kv.set(`keyname:${id}`, keyData.name);

      await kv.del(`key:${id}`);
      const keyIds = (await kv.get("keys:ids")) || [];
      await kv.set("keys:ids", keyIds.filter((k) => k !== id));

      return res.status(200).json({ success: true });
    } catch (err) {
      console.error("Delete key error:", err);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }

  if (req.method === "PATCH") {
    try {
      const keyData = await kv.get(`key:${id}`);
      if (!keyData) return res.status(404).json({ error: "Clé introuvable" });

      const { geminiApiKey, provider, apiBaseUrl, model, customPrompt, tag, resetDevice, extendSeconds, scheduleSlots, scheduleDate, scheduleStart, scheduleEnd } = req.body || {};

      if (geminiApiKey !== undefined) keyData.geminiApiKey = String(geminiApiKey).trim();
      if (provider !== undefined) keyData.provider = String(provider).trim().toLowerCase();
      if (apiBaseUrl !== undefined) keyData.apiBaseUrl = String(apiBaseUrl).trim();
      if (model !== undefined) keyData.model = String(model).trim();
      if (customPrompt !== undefined) keyData.customPrompt = String(customPrompt).trim();
      if (tag !== undefined) keyData.tag = String(tag).trim();
      if (resetDevice === true) {
        keyData.deviceId = null;
        keyData.boundAt = null;
      }
      if (extendSeconds !== undefined) {
        const secs = Number(extendSeconds);
        if (!isNaN(secs) && secs !== 0) keyData.expiresAt = keyData.expiresAt + secs * 1000;
      }
      if ("scheduleSlots" in (req.body || {})) {
        keyData.scheduleSlots = Array.isArray(scheduleSlots) && scheduleSlots.length > 0 ? scheduleSlots : null;
      }
      if ("scheduleDate" in (req.body || {})) keyData.scheduleDate = scheduleDate || null;
      if ("scheduleStart" in (req.body || {})) keyData.scheduleStart = scheduleStart || null;
      if ("scheduleEnd" in (req.body || {})) keyData.scheduleEnd = scheduleEnd || null;

      await kv.set(`key:${id}`, keyData);
      return res.status(200).json({ success: true });
    } catch (err) {
      console.error("Update key error:", err);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }

  return res.status(405).json({ error: "Méthode non autorisée" });
};

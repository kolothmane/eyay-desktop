const { kv } = require("../_lib/kv");
const { WRITING_STYLES } = require("../_lib/prompt-styles");

function setCORSHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

function checkAdminAuth(req) {
  const secret = process.env.ADMIN_SECRET;
  if (!secret) return false;
  return req.headers.authorization === `Bearer ${secret}`;
}

/**
 * Picks a writing style not yet used by other keys in the same tag.
 * Falls back to a random style if all are taken.
 *
 * @param {string[]} usedDirectives - customPrompt values already assigned to sibling keys
 * @returns {string} - the selected style string from WRITING_STYLES
 */
function pickStyle(usedDirectives) {
  const available = WRITING_STYLES.filter(
    (style) => !usedDirectives.some((used) => used.includes(style))
  );
  const pool = available.length > 0 ? available : WRITING_STYLES;
  return pool[Math.floor(Math.random() * pool.length)];
}

/**
 * Builds the short directive injected into the systemInstruction by background.js.
 * background.js appends customPrompt verbatim at the end of the system prompt, so
 * this string must be self-contained and directly usable as a style instruction.
 */
function buildDirective(style) {
  return `Adopte un style d'écriture ${style}.`;
}

module.exports = async function handler(req, res) {
  setCORSHeaders(res);
  if (req.method === "OPTIONS") return res.status(200).end();

  if (!checkAdminAuth(req)) {
    return res.status(401).json({ error: "Non autorisé" });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Méthode non autorisée" });
  }

  const { keyId, tag } = req.body || {};

  // ── Bulk tag mode ─────────────────────────────────────────────────────────
  if (tag) {
    const tagName = String(tag).trim();
    if (!tagName) return res.status(400).json({ error: "tag requis" });

    try {
      const keyIds = (await kv.get("keys:ids")) || [];
      const allKeys = (
        await Promise.all(keyIds.map((id) => kv.get(`key:${id}`)))
      ).filter(Boolean);

      const tagKeys = allKeys.filter((k) => k.tag === tagName);
      if (tagKeys.length === 0) {
        return res.status(404).json({ error: `Aucune clé trouvée pour le tag "${tagName}"` });
      }

      const results = [];
      const assignedDirectives = []; // styles already assigned in this batch

      for (const keyData of tagKeys) {
        const style = pickStyle(assignedDirectives);
        const directive = buildDirective(style);
        assignedDirectives.push(directive);

        keyData.customPrompt = directive;
        await kv.set(`key:${keyData.id}`, keyData);
        results.push({ id: keyData.id, name: keyData.name, prompt: directive });
      }

      return res.status(200).json({
        updated: results.length,
        total: tagKeys.length,
        results,
      });
    } catch (err) {
      console.error("Generate prompt (tag) error:", err);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }

  // ── Single key mode ───────────────────────────────────────────────────────
  if (!keyId) return res.status(400).json({ error: "keyId ou tag requis" });

  try {
    const keyData = await kv.get(`key:${keyId}`);
    if (!keyData) return res.status(404).json({ error: "Clé introuvable" });

    const keyTag = keyData.tag || null;
    let usedDirectives = [];

    // Collect directives already assigned to sibling keys in the same tag
    if (keyTag) {
      const keyIds = (await kv.get("keys:ids")) || [];
      const allKeys = (
        await Promise.all(keyIds.map((id) => kv.get(`key:${id}`)))
      ).filter(Boolean);
      usedDirectives = allKeys
        .filter((k) => k.id !== keyId && k.tag === keyTag && k.customPrompt)
        .map((k) => k.customPrompt);
    }

    const style = pickStyle(usedDirectives);
    const directive = buildDirective(style);

    keyData.customPrompt = directive;
    await kv.set(`key:${keyId}`, keyData);

    return res.status(200).json({ prompt: directive });
  } catch (err) {
    console.error("Generate prompt (single) error:", err);
    return res.status(500).json({ error: "Erreur serveur" });
  }
};

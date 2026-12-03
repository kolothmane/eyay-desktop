const { kv } = require("../_lib/kv");
const { v4: uuidv4 } = require("uuid");
const { WRITING_STYLES } = require("../_lib/prompt-styles");

function setCORSHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

function checkAdminAuth(req) {
  const secret = process.env.ADMIN_SECRET;
  if (!secret) return false;
  return req.headers.authorization === `Bearer ${secret}`;
}

function generateUserKey() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const seg = () =>
    Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  return `${seg()}-${seg()}-${seg()}-${seg()}`;
}

function pickStyle(usedDirectives) {
  const available = WRITING_STYLES.filter(
    (style) => !usedDirectives.some((used) => used.includes(style))
  );
  const pool = available.length > 0 ? available : WRITING_STYLES;
  return pool[Math.floor(Math.random() * pool.length)];
}

function buildDirective(style) {
  return `Adopte un style d'écriture ${style}.`;
}

module.exports = async function handler(req, res) {
  setCORSHeaders(res);
  if (req.method === "OPTIONS") return res.status(200).end();

  if (!checkAdminAuth(req)) {
    return res.status(401).json({ error: "Non autorisé" });
  }

  if (req.method === "GET") {
    try {
      const keyIds = (await kv.get("keys:ids")) || [];
      const [keyDataList, lastReqList] = await Promise.all([
        Promise.all(keyIds.map((id) => kv.get(`key:${id}`))),
        Promise.all(keyIds.map((id) => kv.get(`lastReq:${id}`))),
      ]);
      const lastReqMap = new Map(keyIds.map((id, i) => [id, lastReqList[i]]));
      const keys = keyDataList
        .filter(Boolean)
        .map((data) => ({
          id: data.id,
          name: data.name,
          key: data.key,
          geminiApiKey: data.geminiApiKey
            ? (data.geminiApiKey.toUpperCase() === "ADMIN" ? "ADMIN" : data.geminiApiKey.substring(0, 8) + "…")
            : "",
          geminiApiKeyFull: data.geminiApiKey || "",
          customPrompt: data.customPrompt || "",
          tag: data.tag || "",
          validitySeconds: data.validitySeconds,
          createdAt: data.createdAt,
          expiresAt: data.expiresAt,
          isBound: !!data.deviceId,
          boundAt: data.boundAt || null,
          requestCount: data.requestCount || 0,
          lastRequestAt: lastReqMap.get(data.id) != null ? Number(lastReqMap.get(data.id)) : null,
          scheduleSlots: data.scheduleSlots || null,
          scheduleDate: data.scheduleDate || null,
          scheduleStart: data.scheduleStart || null,
          scheduleEnd: data.scheduleEnd || null
        }));
      return res.status(200).json(keys);
    } catch (err) {
      console.error("List keys error:", err);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }

  if (req.method === "POST") {
    const { name, validitySeconds, customPrompt, customKey, tag, scheduleSlots, scheduleDate, scheduleStart, scheduleEnd } = req.body || {};

    if (!name || !validitySeconds) {
      return res.status(400).json({
        error: "Champs requis manquants : name, validitySeconds"
      });
    }

    const existingIds = (await kv.get("keys:ids")) || [];
    const existingData = await Promise.all(existingIds.map((id) => kv.get(`key:${id}`)));
    const trimmedName = String(name).trim().toLowerCase();
    if (existingData.some((d) => d && d.name.trim().toLowerCase() === trimmedName)) {
      return res.status(400).json({ error: "Une clé avec ce nom existe déjà" });
    }

    let key;
    if (customKey) {
      const trimmedKey = String(customKey).trim().toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9\-]{1,}[A-Z0-9]$/.test(trimmedKey)) {
        return res.status(400).json({
          error: "Clé personnalisée invalide : lettres majuscules, chiffres et tirets uniquement (min 3 caractères)"
        });
      }
      if (existingData.some((d) => d && d.key === trimmedKey)) {
        return res.status(400).json({ error: "Cette clé personnalisée est déjà utilisée" });
      }
      key = trimmedKey;
    } else {
      key = generateUserKey();
    }

    const id = uuidv4();
    const now = Date.now();
    const expiresAt = now + Number(validitySeconds) * 1000;

    const keyData = {
      id,
      name: String(name).trim(),
      key,
      geminiApiKey: "ADMIN",
      provider: "openai",
      apiBaseUrl: "",
      model: "gpt-6-sol",
      customPrompt: String(customPrompt || "").trim(),
      tag: String(tag || "").trim(),
      validitySeconds: Number(validitySeconds),
      createdAt: now,
      expiresAt,
      deviceId: null,
      boundAt: null,
      scheduleSlots: Array.isArray(scheduleSlots) && scheduleSlots.length > 0 ? scheduleSlots : null,
      scheduleDate: scheduleDate || null,
      scheduleStart: scheduleStart || null,
      scheduleEnd: scheduleEnd || null
    };

    // Auto-generate a custom prompt when the key belongs to a tag that already has keys
    if (keyData.tag && !keyData.customPrompt) {
      const siblingKeys = existingData.filter((d) => d && d.tag === keyData.tag);
      if (siblingKeys.length > 0) {
        const usedDirectives = siblingKeys.filter((d) => d.customPrompt).map((d) => d.customPrompt);
        const style = pickStyle(usedDirectives);
        keyData.customPrompt = buildDirective(style);
      }
    }

    try {
      await kv.set(`key:${id}`, keyData);
      const keyIds = (await kv.get("keys:ids")) || [];
      keyIds.push(id);
      await kv.set("keys:ids", keyIds);

      return res.status(201).json({
        id: keyData.id,
        name: keyData.name,
        key: keyData.key,
        expiresAt: keyData.expiresAt,
        createdAt: keyData.createdAt
      });
    } catch (err) {
      console.error("Create key error:", err);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }

  return res.status(405).json({ error: "Méthode non autorisée" });
};

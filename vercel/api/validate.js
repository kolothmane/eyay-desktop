const { kv } = require("./_lib/kv");
const { getHourBucket, getDayBucket, hourBucketToMs, dayBucketToMs } = require("./_lib/usage-buckets");
const { providerConfig, requestProvider } = require("./_lib/providers");

function resolveServerApiKey(keyData) {
  const configured = String(keyData.geminiApiKey || "").trim();
  if (configured.toUpperCase() !== "ADMIN") return configured;
  const provider = String(keyData.provider || "gemini").toLowerCase();
  const variables = {
    deepseek: "DEEPSEEK_API_KEY",
    openai: "OPENAI_API_KEY",
    gemini: "ADMIN_GEMINI_KEY",
    mistral: "MISTRAL_API_KEY",
  };
  return process.env[variables[provider] || "ADMIN_GEMINI_KEY"] || "";
}

async function sendTelegramAlert(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const rawIds = process.env.TELEGRAM_ADMIN_CHAT_ID || "";
  if (!token || !rawIds) return;
  const chatIds = rawIds.split(",").map((s) => s.trim()).filter(Boolean);
  await Promise.all(
    chatIds.map(async (chatId) => {
      try {
        const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text, parse_mode: "Markdown" }),
        });
        if (!res.ok) {
          console.error(`Telegram alert error: chatId=${chatId} status=${res.status}`);
        }
      } catch (e) {
        console.error(`Telegram alert error: chatId=${chatId}`, e);
      }
    })
  );
}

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

// Maximum number of chat messages retained in the KV list
const MAX_CHAT_MESSAGES = 200;

// Approximate cost per million tokens by model prefix
const MODEL_PRICING = {
  "gemini-2.5-pro":        { inputPerM: 1.25,  outputPerM: 10.00 },
  "gemini-2.0-flash-lite": { inputPerM: 0.075, outputPerM: 0.30  },
  "gemini-2.0-flash":      { inputPerM: 0.10,  outputPerM: 0.40  },
  "gemini-1.5-pro":        { inputPerM: 1.25,  outputPerM: 5.00  },
  "gemini-1.5-flash-8b":   { inputPerM: 0.0375,outputPerM: 0.15  },
  "gemini-1.5-flash":      { inputPerM: 0.075, outputPerM: 0.30  },
};

function getCostUsd(modelName, inputTokens, outputTokens) {
  if (!modelName || inputTokens == null || outputTokens == null) return null;
  const base = modelName.replace(/-\d{3,}$/, "").replace(/:.*$/, "");
  const pricing = Object.entries(MODEL_PRICING).find(([k]) => base.startsWith(k));
  if (!pricing) return null;
  const { inputPerM, outputPerM } = pricing[1];
  return (inputTokens * inputPerM + outputTokens * outputPerM) / 1_000_000;
}

/**
 * Upserts hourly and daily usage aggregates for a given key.
 * @param {string} keyId
 * @param {{ inputTokens?: number, outputTokens?: number, costUsd?: number }} usage
 */
async function recordUsage(keyId, usage) {
  const now = Date.now();
  const hourBucket = getHourBucket(now);
  const dayBucket = getDayBucket(now);
  const hourKey = `usage:h:${keyId}|${hourBucket}`;
  const dayKey = `usage:d:${keyId}|${dayBucket}`;
  const hourScore = hourBucketToMs(hourBucket);
  const dayScore = dayBucketToMs(dayBucket);
  const hourMember = `${keyId}|${hourBucket}`;
  const dayMember = `${keyId}|${dayBucket}`;

  const hasTokens =
    usage.inputTokens != null &&
    usage.outputTokens != null;
  const hasCost = usage.costUsd != null;

  const updates = [
    kv.hincrby(hourKey, "requestCount", 1),
    kv.hset(hourKey, { updatedAt: now }),
    kv.zadd("usage:h:idx", { score: hourScore, member: hourMember }),
    kv.hincrby(dayKey, "requestCount", 1),
    kv.hset(dayKey, { updatedAt: now }),
    kv.zadd("usage:d:idx", { score: dayScore, member: dayMember }),
    kv.set(`lastReq:${keyId}`, now),
  ];

  if (hasTokens) {
    updates.push(
      kv.hincrbyfloat(hourKey, "inputTokensSum", usage.inputTokens),
      kv.hincrbyfloat(hourKey, "outputTokensSum", usage.outputTokens),
      kv.hincrbyfloat(dayKey, "inputTokensSum", usage.inputTokens),
      kv.hincrbyfloat(dayKey, "outputTokensSum", usage.outputTokens)
    );
  }
  if (hasCost) {
    updates.push(
      kv.hincrbyfloat(hourKey, "costUsdSum", usage.costUsd),
      kv.hincrbyfloat(dayKey, "costUsdSum", usage.costUsd)
    );
  }
  if (!hasCost) {
    updates.push(
      kv.hincrby(hourKey, "unknownCostCount", 1),
      kv.hincrby(dayKey, "unknownCostCount", 1)
    );
  }

  await Promise.all(updates);
}

module.exports = async function handler(req, res) {
  setCORSHeaders(res);
  if (req.method === "OPTIONS") return res.status(200).end();

  // Chat polling (GET)
  if (req.method === "GET" && req.query.action === "chat-poll") {
    const since = Math.max(0, parseInt(req.query.since, 10) || 0);
    try {
      const raw = await kv.lrange("chat:messages", 0, MAX_CHAT_MESSAGES - 1);
      const msgs = raw
        .map((m) => (typeof m === "string" ? JSON.parse(m) : m))
        .filter((m) => m && typeof m.ts === "number" && m.ts > since)
        .reverse(); // oldest first
      return res.status(200).json({ ok: true, messages: msgs });
    } catch (e) {
      console.error("Chat poll error:", e);
      return res.status(500).json({ ok: false, error: "Erreur serveur" });
    }
  }

  // Chat clear (DELETE, admin only)
  if (req.method === "DELETE") {
    if (!checkAdminAuth(req)) return res.status(401).json({ error: "Non autorisé" });
    try {
      await kv.del("chat:messages");
      return res.status(200).json({ ok: true });
    } catch (e) {
      console.error("Chat clear error:", e);
      return res.status(500).json({ ok: false, error: "Erreur serveur" });
    }
  }

  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const body = req.body || {};

  // Chat send (POST with action=chat-send)
  if (body.action === "chat-send") {
    const rawText = body.text;
    if (!rawText || !String(rawText).trim()) {
      return res.status(400).json({ ok: false, error: "Message vide" });
    }
    try {
      const msg = {
        id: require("crypto").randomUUID(),
        author: String(body.author || "Anonyme").slice(0, 30),
        text: String(rawText).trim().slice(0, 5000),
        ts: Date.now(),
      };
      await kv.lpush("chat:messages", JSON.stringify(msg));
      await kv.ltrim("chat:messages", 0, MAX_CHAT_MESSAGES - 1);
      return res.status(200).json({ ok: true, message: msg });
    } catch (e) {
      console.error("Chat send error:", e);
      return res.status(500).json({ ok: false, error: "Erreur serveur" });
    }
  }

  const {
    key,
    deviceId: camelDeviceId,
    device_id: snakeDeviceId,
    action,
    prompt,
    model,
    contents,
    generationConfig,
    systemInstruction,
    safetySettings,
    inputTokens,
    outputTokens,
    costUsd,
  } = body;
  const deviceId = camelDeviceId || snakeDeviceId;

  if (!key || !deviceId) {
    return res.status(400).json({ valid: false, error: "Paramètres manquants : key et deviceId sont requis" });
  }

  try {
    const keyIds = (await kv.get("keys:ids")) || [];
    let keyData = null;

    const keyDataList = await Promise.all(
      keyIds.map((id) => kv.get(`key:${id}`))
    );
    for (const data of keyDataList) {
      if (data && data.key === key) {
        keyData = data;
        break;
      }
    }

    if (!keyData) {
      return res.status(200).json({ valid: false, error: "Clé invalide" });
    }

    const now = Date.now();
    if (now > keyData.expiresAt) {
      return res.status(200).json({ valid: false, error: "Clé expirée" });
    }

    // Check scheduling window (Paris timezone)
    const hasSlots = Array.isArray(keyData.scheduleSlots) && keyData.scheduleSlots.length > 0;
    const hasLegacySchedule = keyData.scheduleStart && keyData.scheduleEnd;

    if (hasSlots || hasLegacySchedule) {
      const parisParts = new Intl.DateTimeFormat("fr-FR", {
        timeZone: "Europe/Paris",
        day: "2-digit", month: "2-digit", year: "numeric",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23"
      }).formatToParts(now);
      const get = (type) => parisParts.find(p => p.type === type)?.value ?? "";

      const toMinutes = (t) => {
        const parts = String(t || "").split(":");
        const h = parseInt(parts[0], 10);
        const m = parseInt(parts[1] || "0", 10);
        if (isNaN(h) || isNaN(m)) return null;
        return h * 60 + m;
      };

      const parseDMY = (s) => {
        const parts = String(s || "").split("/");
        const d = parseInt(parts[0], 10), mo = parseInt(parts[1], 10), y = parseInt(parts[2], 10);
        if (isNaN(d) || isNaN(mo) || isNaN(y)) return null;
        return { d, mo, y };
      };

      const parisMinutes = toMinutes(`${get("hour")}:${get("minute")}`);
      const parisDate = parseDMY(`${get("day")}/${get("month")}/${get("year")}`);

      if (hasSlots) {
        // Check if current Paris date+time matches ANY slot
        // A 5-minute grace period is applied before the scheduled start time.
        const matchesAny = keyData.scheduleSlots.some((slot) => {
          const startMin = toMinutes(slot.start);
          const endMin   = toMinutes(slot.end);
          if (startMin === null || endMin === null || parisMinutes === null) return false;
          if (parisMinutes < startMin - 5 || parisMinutes > endMin) return false;
          // If slot has a date, verify it matches today
          if (slot.date) {
            const slotDate = parseDMY(slot.date);
            if (!slotDate || !parisDate) return false;
            if (parisDate.y !== slotDate.y || parisDate.mo !== slotDate.mo || parisDate.d !== slotDate.d) return false;
          }
          return true;
        });
        if (!matchesAny) {
          return res.status(200).json({ valid: false, error: "Clé non valide pour ce créneau" });
        }
      } else {
        // Legacy single-slot logic
        // Convert time strings to integer minutes for reliable comparison (avoids
        // lexicographic issues when admin enters e.g. "9:30" without zero-padding)
        const startMinutes = toMinutes(keyData.scheduleStart);
        const endMinutes   = toMinutes(keyData.scheduleEnd);
        // Skip the check if stored values are unparseable (treat as no restriction)
        if (startMinutes !== null && endMinutes !== null && parisMinutes !== null) {
          if (parisMinutes < startMinutes || parisMinutes > endMinutes) {
            return res.status(200).json({ valid: false, error: "Clé non valide pour ce créneau" });
          }
        }

        // Optionally restrict to a specific calendar date (DD/MM/YYYY)
        if (keyData.scheduleDate) {
          // Normalize both sides: parse integers so "2/3/2026" == "02/03/2026"
          const paris = parisDate;
          const sched = parseDMY(keyData.scheduleDate);
          // If either date is unparseable, reject to be safe
          if (!paris || !sched || paris.y !== sched.y || paris.mo !== sched.mo || paris.d !== sched.d) {
            return res.status(200).json({ valid: false, error: "Clé non valide pour ce créneau" });
          }
        }
      }
    }

    if (keyData.deviceId && keyData.deviceId !== deviceId) {
      // Notify admin (debounced per key, max once every 5 minutes)
      const dupFlagKey = `dup:notified:${keyData.id}`;
      (async () => {
        try {
          const alreadyNotified = await kv.get(dupFlagKey);
          if (!alreadyNotified) {
            const alertTs = Date.now();
            await Promise.all([
              kv.set(dupFlagKey, 1, { ex: 300 }),
              kv.lpush("notifications", {
                type: "duplicate_key",
                ts: alertTs,
                keyId: keyData.id,
                keyName: keyData.name,
              }),
              kv.ltrim("notifications", 0, 99),
              sendTelegramAlert(
                `⚠️ *Partage de clé détecté*\n` +
                `Nom: *${keyData.name}*\n` +
                `Clé: \`${keyData.key.split("-")[0]}-****\`\n` +
                `Appareil lié: \`${keyData.deviceId}\`\n` +
                `Nouvel appareil: \`${deviceId}\`\n` +
                `Date: ${new Date(alertTs).toLocaleString("fr-FR", { timeZone: "Europe/Paris" })}`
              ),
            ]);
          }
        } catch (e) {
          console.error("Duplicate key notification error:", e);
        }
      })();
      return res.status(200).json({ valid: false, error: "Clé déjà liée à un autre appareil" });
    }

    if (!keyData.deviceId) {
      keyData.deviceId = deviceId;
      keyData.boundAt = now;
    }

    keyData.requestCount = (keyData.requestCount || 0) + 1;
    await kv.set(`key:${keyData.id}`, keyData);

    // Check rate limit and notify admin if threshold exceeded (fire-and-forget)
    (async () => {
      try {
        const threshold = Number(process.env.RATE_LIMIT_THRESHOLD || 60);
        const ts = Date.now();
        const hb = getHourBucket(ts);
        const hourKey = `usage:h:${keyData.id}|${hb}`;
        const flagKey = `ratelimit:notified:${keyData.id}|${hb}`;
        const [hourData, alreadyNotified] = await Promise.all([
          kv.hgetall(hourKey),
          kv.get(flagKey),
        ]);
        // +1 to account for the current request not yet written by recordUsage
        const hourCount = Number((hourData || {}).requestCount || 0) + 1;
        if (!alreadyNotified && hourCount >= threshold) {
          await Promise.all([
            kv.set(flagKey, 1, { ex: 3600 }),
            kv.lpush("notifications", {
              type: "rate_limit",
              ts,
              keyId: keyData.id,
              keyName: keyData.name,
              requestCount: hourCount,
              threshold,
            }),
            kv.ltrim("notifications", 0, 99),
          ]);
        }
      } catch (e) {
        console.error("Rate limit notification error:", e);
      }
    })();

    // EyAy desktop mode: validate the licence and proxy a plain-text prompt.
    if (action === "generate") {
      if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
        return res.status(400).json({ valid: false, error: "prompt required" });
      }

      let aiRes;
      try {
        const config = providerConfig({
          provider: "openai",
          model: "gpt-6-sol",
          geminiApiKey: process.env.OPENAI_API_KEY || "",
        });
        aiRes = await requestProvider(config, {
          contents: [{ role: "user", parts: [{ text: prompt.trim() }] }],
          systemInstruction: {
            parts: [{
              text: keyData.customPrompt ||
                "Réponds clairement, en texte brut, dans la même langue que la demande. N'utilise ni markdown, ni sources, ni liens.",
            }],
          },
          generationConfig: { temperature: 0.4 },
        });
      } catch (error) {
        console.error("Desktop provider error:", error);
        return res.status(502).json({ valid: false, error: "Service IA indisponible" });
      }

      const aiData = await aiRes.json().catch(() => ({}));
      if (!aiRes.ok) {
        return res.status(200).json({
          valid: false,
          error: aiData?.error?.message || `Erreur IA ${aiRes.status}`,
        });
      }

      const text = aiData?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
      const usage = aiData?.usageMetadata || {};
      const inTokens = usage.promptTokenCount != null ? Number(usage.promptTokenCount) : null;
      const outTokens = usage.candidatesTokenCount != null ? Number(usage.candidatesTokenCount) : null;
      recordUsage(keyData.id, {
        inputTokens: inTokens,
        outputTokens: outTokens,
        costUsd: getCostUsd("gpt-6-sol", inTokens, outTokens),
      }).catch((error) => console.error("Usage recording error:", error));

      return res.status(200).json({ valid: true, response: text });
    }

    // Extension proxy mode: if model + contents are provided, call the configured provider.
    if (model && contents) {
      const resolvedGeminiKey = resolveServerApiKey(keyData);
      const geminiModel = String(model).trim();
      const geminiBody = { contents };
      if (generationConfig) geminiBody.generationConfig = generationConfig;
      if (safetySettings) geminiBody.safetySettings = safetySettings;
      if (systemInstruction || keyData.customPrompt) {
        geminiBody.systemInstruction = systemInstruction || { parts: [{ text: keyData.customPrompt }] };
      }

      let geminiRes;
      try {
        geminiRes = await requestProvider(providerConfig({ ...keyData, geminiApiKey: resolvedGeminiKey, model: geminiModel }), geminiBody);
      } catch (fetchErr) {
        console.error("Gemini fetch error:", fetchErr);
        return res.status(502).json({ valid: false, error: "Erreur de connexion à l'API Gemini" });
      }

      const geminiData = await geminiRes.json();

      // Extract token usage from Gemini response
      const usage = geminiData.usageMetadata || {};
      const inTokens = usage.promptTokenCount != null ? Number(usage.promptTokenCount) : null;
      const outTokens = usage.candidatesTokenCount != null ? Number(usage.candidatesTokenCount) : null;
      const computedCost = getCostUsd(geminiModel, inTokens, outTokens);

      recordUsage(keyData.id, { inputTokens: inTokens, outputTokens: outTokens, costUsd: computedCost }).catch((err) =>
        console.error("Usage recording error:", err)
      );

      res.setHeader("Content-Type", "application/json");
      return res.status(geminiRes.status).send(JSON.stringify(geminiData));
    }

    // Legacy mode: return geminiApiKey for the client to call Gemini directly
    // Record usage with any token data passed in the request (costUsd must be pre-calculated by caller)
    recordUsage(keyData.id, { inputTokens, outputTokens, costUsd }).catch((err) =>
      console.error("Usage recording error:", err)
    );

    const resolvedKeyLegacy = resolveServerApiKey(keyData);

    return res.status(200).json({
      valid: true,
      provider: keyData.provider || "gemini",
      model: keyData.model || "gemini-2.5-flash",
      customPrompt: keyData.customPrompt || "",
      expiresAt: keyData.expiresAt,
      name: keyData.name
    });
  } catch (err) {
    console.error("Validate error:", err);
    return res.status(500).json({ valid: false, error: "Erreur serveur" });
  }
};

const { kv } = require("../_lib/kv");

const OXAPAY_PAYOUT_BASE = "https://api.oxapay.com/api";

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

async function oxaPayoutPost(endpoint, body) {
  const res = await fetch(`${OXAPAY_PAYOUT_BASE}/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

module.exports = async function handler(req, res) {
  setCORSHeaders(res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Méthode non autorisée" });

  if (!checkAdminAuth(req)) {
    return res.status(401).json({ error: "Non autorisé" });
  }

  const { chatId, currency, network, address } = req.body || {};
  if (!chatId || !currency || !network || !address) {
    return res.status(400).json({ error: "Champs requis : chatId, currency, network, address" });
  }

  const payoutKey = process.env.OXAPAY_PAYOUT_KEY;
  if (!payoutKey) {
    return res.status(500).json({ error: "OXAPAY_PAYOUT_KEY non configuré" });
  }

  // Get wallet balance (in USDT)
  const wallet = await kv.hgetall(`wallet:${chatId}`);
  const amountUsdt = parseFloat(wallet?.balance || 0);
  if (amountUsdt <= 0) {
    return res.status(400).json({ error: "Solde insuffisant" });
  }

  // Calculate amount in target crypto from USDT balance
  let amountCrypto;
  if (String(currency).toUpperCase() === "USDT") {
    amountCrypto = amountUsdt;
  } else {
    try {
      const rateData = await oxaPayoutPost("exchangeRate", {
        key: payoutKey,
        fromCurrency: "USDT",
        toCurrency: String(currency).toUpperCase(),
      });
      if (!rateData || rateData.result !== 100 || !rateData.price) {
        return res.status(502).json({ error: `Taux de change indisponible (code OxaPay : ${rateData?.result ?? "N/A"})` });
      }
      amountCrypto = amountUsdt / parseFloat(rateData.price);
    } catch (e) {
      console.error("Exchange rate error:", e);
      return res.status(502).json({ error: "Impossible d'obtenir le taux de change" });
    }
  }

  // Execute payout
  let payoutRes;
  try {
    payoutRes = await oxaPayoutPost("send", {
      key: payoutKey,
      address,
      currency: String(currency).toUpperCase(),
      network: String(network).toUpperCase(),
      amount: amountCrypto,
      description: "Cashback parrainage",
    });
  } catch (e) {
    console.error("Payout error:", e);
    return res.status(502).json({ error: "Erreur lors du payout OxaPay" });
  }

  if (!payoutRes || payoutRes.result !== 100) {
    return res.status(502).json({ error: `Payout échoué (code OxaPay : ${payoutRes?.result ?? "N/A"})` });
  }

  // Update wallet
  const now = Date.now();
  await kv.hincrbyfloat(`wallet:${chatId}`, "balance", -amountUsdt);
  await kv.hincrbyfloat(`wallet:${chatId}`, "totalWithdrawn", amountUsdt);
  await kv.hset(`wallet:${chatId}`, { updatedAt: now });

  const withdrawRecord = JSON.stringify({
    date: now,
    amountUsdt: amountUsdt.toFixed(2),
    amountCrypto: amountCrypto.toFixed(6),
    currency: String(currency).toUpperCase(),
    network: String(network).toUpperCase(),
    address,
  });
  await kv.lpush(`wallet:withdrawals:${chatId}`, withdrawRecord);
  await kv.ltrim(`wallet:withdrawals:${chatId}`, 0, 49);

  return res.status(200).json({
    ok: true,
    amountUsdt: amountUsdt.toFixed(2),
    amountCrypto: amountCrypto.toFixed(6),
    currency: String(currency).toUpperCase(),
    network: String(network).toUpperCase(),
    address,
  });
};

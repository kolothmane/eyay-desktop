const { createHmac, timingSafeEqual } = require("crypto");
const { fulfillPurchase } = require("../_lib/fulfillment");

const GUMROAD_PRODUCT_ID = process.env.GUMROAD_PRODUCT_ID || "hfzpjk";
const GUMROAD_PRODUCT_PERMALINK = process.env.GUMROAD_PRODUCT_PERMALINK || "eyay";
const PADDLE_PRODUCT_ID = process.env.PADDLE_PRODUCT_ID || "pro_01m36mmrnbr30nmaabwspdfzak";
const PADDLE_PRICE_ID = process.env.PADDLE_PRICE_ID || "pri_01m36mpcc2wt752c73nmgw905k";

function safeEqual(actual, expected) {
  const a = Buffer.from(String(actual || ""));
  const b = Buffer.from(String(expected || ""));
  return a.length === b.length && timingSafeEqual(a, b);
}

function truthy(value) {
  return ["1", "true", "yes"].includes(String(value || "").toLowerCase());
}

async function rawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  if (typeof req.body === "string") return req.body;
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (chunks.length) return Buffer.concat(chunks).toString("utf8");
  return req.body && typeof req.body === "object" ? JSON.stringify(req.body) : "";
}

function verifyPaddleSignature(body, header, secret) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(
    String(header).split(";").map((part) => part.split("=", 2)).filter((part) => part.length === 2)
  );
  if (!parts.ts || !parts.h1) return false;
  const expected = createHmac("sha256", secret).update(`${parts.ts}:${body}`).digest("hex");
  return safeEqual(parts.h1, expected);
}

async function paddleCustomer(customerId) {
  if (!process.env.PADDLE_API_KEY) throw new Error("PADDLE_API_KEY is not configured");
  const base = process.env.PADDLE_ENVIRONMENT === "sandbox" ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  const response = await fetch(`${base}/customers/${encodeURIComponent(customerId)}`, {
    headers: { Authorization: `Bearer ${process.env.PADDLE_API_KEY}`, Accept: "application/json" },
  });
  if (!response.ok) throw new Error(`Paddle customer lookup failed (${response.status})`);
  return (await response.json()).data;
}

async function handlePaddle(req, res) {
  const body = await rawBody(req);
  if (!verifyPaddleSignature(body, req.headers["paddle-signature"], process.env.PADDLE_WEBHOOK_SECRET)) {
    return res.status(401).json({ error: "Webhook non autorisé" });
  }
  const event = JSON.parse(body);
  if (event.event_type !== "transaction.completed") return res.status(200).json({ ok: true, ignored: event.event_type });

  const transaction = event.data || {};
  const items = transaction.items || [];
  const matchingItem = items.find((item) => item.price?.id === PADDLE_PRICE_ID || item.price?.product_id === PADDLE_PRODUCT_ID);
  if (!matchingItem) return res.status(400).json({ error: "Produit inattendu" });
  const consent = transaction.custom_data?.withdrawal_consent;
  if (consent !== true && consent !== "true") return res.status(400).json({ error: "Consentement numérique manquant" });

  const customer = await paddleCustomer(transaction.customer_id);
  const email = String(customer?.email || "").trim().toLowerCase();
  if (!transaction.id || !email) return res.status(400).json({ error: "Transaction ou email manquant" });
  const total = Number(transaction.details?.totals?.total);

  const result = await fulfillPurchase({
    provider: "paddle",
    saleId: transaction.id,
    orderNumber: transaction.invoice_number || transaction.id,
    productId: matchingItem.price?.product_id || PADDLE_PRODUCT_ID,
    email,
    fullName: customer?.name || "",
    priceCents: Number.isFinite(total) ? total : null,
    currency: transaction.currency_code || "EUR",
    rawPayload: event,
    purchasedAt: transaction.billed_at || transaction.created_at || new Date().toISOString(),
  });
  return res.status(200).json({ ok: true, ...result });
}

async function handleGumroad(req, res) {
  const expectedSecret = process.env.GUMROAD_WEBHOOK_SECRET;
  const receivedSecret = req.query?.token || req.headers["x-gumroad-secret"];
  if (!expectedSecret || !safeEqual(receivedSecret, expectedSecret)) {
    return res.status(401).json({ error: "Webhook non autorisé" });
  }

  let payload = req.body;
  if (!payload || typeof payload !== "object" || Buffer.isBuffer(payload)) {
    payload = Object.fromEntries(new URLSearchParams(await rawBody(req)));
  }
  const saleId = String(payload.sale_id || payload.order_number || "").trim();
  const email = String(payload.email || payload.purchase_email || "").trim().toLowerCase();
  const productId = String(payload.product_id || "").trim();
  const permalink = String(payload.product_permalink || "").trim();
  if (!saleId || !email) return res.status(400).json({ error: "Vente ou email manquant" });
  if (truthy(payload.refunded) || truthy(payload.chargebacked)) return res.status(200).json({ ok: true, ignored: "refunded" });
  if (productId !== GUMROAD_PRODUCT_ID && permalink !== GUMROAD_PRODUCT_PERMALINK) {
    return res.status(400).json({ error: "Produit inattendu" });
  }

  const result = await fulfillPurchase({
    provider: "gumroad",
    saleId,
    orderNumber: String(payload.order_number || "") || null,
    productId: productId || permalink,
    email,
    fullName: String(payload.full_name || payload.buyer_name || "") || null,
    priceCents: Number.isFinite(Number(payload.price)) ? Number(payload.price) : null,
    currency: String(payload.currency || "") || null,
    rawPayload: payload,
    purchasedAt: payload.sale_timestamp ? new Date(payload.sale_timestamp).toISOString() : null,
  });
  return res.status(200).json({ ok: true, ...result });
}

async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Méthode non autorisée" });
  try {
    const provider = String(req.query?.provider || "").toLowerCase();
    if (provider === "paddle") return await handlePaddle(req, res);
    if (provider === "gumroad") return await handleGumroad(req, res);
    return res.status(404).json({ error: "Fournisseur inconnu" });
  } catch (error) {
    console.error("Payment webhook error:", error);
    return res.status(500).json({ error: "Traitement de la vente impossible" });
  }
}

module.exports = handler;
module.exports.config = { api: { bodyParser: false } };

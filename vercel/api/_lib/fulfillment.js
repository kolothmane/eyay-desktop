const { randomBytes, randomUUID } = require("crypto");
const { Resend } = require("resend");
const { kv } = require("./kv");
const { query } = require("./db");

const LICENSE_VALIDITY_SECONDS = Number(process.env.LICENSE_VALIDITY_SECONDS || 60 * 60 * 24 * 365 * 100);

function generateLicenseKey() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(16);
  const chars = Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
  return `EYAY-${chars.match(/.{1,4}/g).join("-")}`;
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function emailHtml({ name, licenseKey }) {
  const greeting = name ? `Bonjour ${escapeHtml(name)},` : "Bonjour,";
  return `<!doctype html><html lang="fr"><body style="margin:0;background:#fdfbf7;color:#2d2d2d;font-family:Arial,sans-serif">
    <div style="max-width:620px;margin:0 auto;padding:40px 20px">
      <div style="border:3px solid #2d2d2d;border-radius:20px;background:#fff;padding:32px;box-shadow:8px 8px 0 #2d2d2d">
        <p style="margin:0 0 24px;color:#f34f5f;font-size:28px;font-weight:800">EyAy.</p>
        <h1 style="margin:0 0 18px;font-size:28px">Votre clé d’activation</h1>
        <p style="line-height:1.6">${greeting}</p>
        <p style="line-height:1.6">Merci pour votre achat. Voici votre clé personnelle EyAy :</p>
        <div style="margin:24px 0;padding:18px;border:3px solid #2d2d2d;border-radius:12px;background:#fff1a8;font-family:monospace;font-size:20px;font-weight:700;text-align:center;letter-spacing:1px">${escapeHtml(licenseKey)}</div>
        <p style="line-height:1.6">Copiez cette clé dans l’écran d’activation de l’extension. Elle est prévue pour un seul appareil.</p>
        <p style="margin:26px 0 0;color:#6d6a63;font-size:13px">Conservez cet email : il contient votre preuve d’activation.</p>
      </div>
    </div></body></html>`;
}

async function upsertPurchase(purchase) {
  await query(
    `INSERT INTO eyay_purchases
      (sale_id, order_number, product_id, email, full_name, price_cents, currency, raw_payload, purchased_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
     ON CONFLICT (sale_id) DO UPDATE SET updated_at = NOW()`,
    [
      purchase.saleId,
      purchase.orderNumber || null,
      purchase.productId,
      purchase.email,
      purchase.fullName || null,
      purchase.priceCents ?? null,
      purchase.currency || null,
      JSON.stringify(purchase.rawPayload),
      purchase.purchasedAt || null,
    ]
  );
}

async function createLicenseForPurchase(purchase) {
  if (purchase.license_key && purchase.license_id) return { id: purchase.license_id, key: purchase.license_key };

  const id = randomUUID();
  const key = generateLicenseKey();
  const now = Date.now();
  const keyData = {
    id,
    name: purchase.email,
    key,
    geminiApiKey: "ADMIN",
    provider: "deepseek",
    apiBaseUrl: "",
    model: "deepseek-chat",
    customPrompt: "",
    tag: purchase.provider || "sale",
    validitySeconds: LICENSE_VALIDITY_SECONDS,
    createdAt: now,
    expiresAt: now + LICENSE_VALIDITY_SECONDS * 1000,
    deviceId: null,
    boundAt: null,
    purchaseId: purchase.sale_id,
    customerEmail: purchase.email,
  };

  await kv.set(`key:${id}`, keyData);
  const ids = (await kv.get("keys:ids")) || [];
  if (!ids.includes(id)) await kv.set("keys:ids", [...ids, id]);
  await query(
    `UPDATE eyay_purchases SET license_id = $2, license_key = $3, updated_at = NOW() WHERE sale_id = $1`,
    [purchase.sale_id, id, key]
  );
  return { id, key };
}

async function sendLicenseEmail(purchase, licenseKey) {
  if (!process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is not configured");
  const resend = new Resend(process.env.RESEND_API_KEY);
  const domain = process.env.RESEND_EMAIL_DOMAIN || "eyay.xyz";
  const { data, error } = await resend.emails.send(
    {
      from: `EyAy <licences@${domain}>`,
      to: [purchase.email],
      subject: "Votre clé d’activation EyAy",
      html: emailHtml({ name: purchase.full_name, licenseKey }),
    },
    { headers: { "Idempotency-Key": `eyay-license-${purchase.sale_id}` } }
  );
  if (error) throw new Error(error.message || "Resend rejected the email");
  return data?.id || null;
}

async function fulfillPurchase(normalized) {
  await upsertPurchase(normalized);
  const claimed = await query(
    `UPDATE eyay_purchases
     SET email_status = 'processing', updated_at = NOW()
     WHERE sale_id = $1
       AND (email_status IN ('pending', 'failed')
         OR (email_status = 'processing' AND updated_at < NOW() - INTERVAL '5 minutes'))
     RETURNING *`,
    [normalized.saleId]
  );
  if (!claimed.length) return { duplicate: true };

  const purchase = { ...claimed[0], provider: normalized.provider };
  try {
    const license = await createLicenseForPurchase(purchase);
    const emailId = await sendLicenseEmail(purchase, license.key);
    await query(
      `UPDATE eyay_purchases SET email_status = 'sent', email_id = $2, error = NULL, updated_at = NOW() WHERE sale_id = $1`,
      [normalized.saleId, emailId]
    );
    return { duplicate: false };
  } catch (error) {
    await query(
      `UPDATE eyay_purchases SET email_status = 'failed', error = $2, updated_at = NOW() WHERE sale_id = $1`,
      [normalized.saleId, String(error.message || error).slice(0, 500)]
    ).catch(() => {});
    throw error;
  }
}

module.exports = { fulfillPurchase, generateLicenseKey, emailHtml };

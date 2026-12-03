const { kv } = require("../_lib/kv");
const { v4: uuidv4 } = require("uuid");
const { randomBytes } = require("crypto");

const TELEGRAM_API      = "https://api.telegram.org/bot";
const OXAPAY_BASE       = "https://api.oxapay.com/merchants";
const OXAPAY_PAYOUT_BASE = "https://api.oxapay.com/api";

// Support contact (Snapchat)
const SUPPORT_URL = "https://www.snapchat.com/add/systemexplorer?share_id=WhLuEfrATy6h1bJifpOXnQ&locale=fr_MA";

// Tutorial video URL
const TUTORIAL_URL = "https://www.youtube.com/watch?v=Ugt9jE4AN_Y";

// Extension download URL
const EXTENSION_DOWNLOAD_URL = process.env.EXTENSION_DOWNLOAD_URL || "https://chromewebstore.google.com/detail/hlnapjcdokmgpoaaegkbiihlgeomlnla?utm_source=item-share-cb";
// Price per session (USDT) — used in referral discount calculation
const PRICE_PER_SESSION = 10;

// Session packages — `sessions` is the total number of séances (including free one)
const PACKAGES = {
  "1":   { label: "1 séance",             sessions: 1, price: PRICE_PER_SESSION },
  "2":   { label: "2 séances",            sessions: 2, price: PRICE_PER_SESSION * 2 },
  "3":   { label: "3 séances",            sessions: 3, price: PRICE_PER_SESSION * 3 },
  "4+1": { label: "4 séances + 1 offert", sessions: 5, price: PRICE_PER_SESSION * 4 },
};

// ── Supported crypto withdrawal options (currency + OxaPay network identifier) ─
const WITHDRAW_OPTIONS = [
  { currency: "USDT", network: "TRC20", label: "USDT — TRC20 (Tron)"       },
  { currency: "USDT", network: "ERC20", label: "USDT — ERC20 (Ethereum)"   },
  { currency: "USDT", network: "BEP20", label: "USDT — BEP20 (BSC)"       },
  { currency: "TRX",  network: "TRC20", label: "TRX — Tron"                },
  { currency: "BTC",  network: "BTC",   label: "BTC — Bitcoin"             },
  { currency: "ETH",  network: "ERC20", label: "ETH — Ethereum"            },
  { currency: "LTC",  network: "LTC",   label: "LTC — Litecoin"            },
  { currency: "BNB",  network: "BEP20", label: "BNB — BNB Smart Chain"     },
];

/** Decimals precision to use when sending amount to OxaPay per currency. */
function withdrawDecimals(currency) {
  if (currency === "BTC" || currency === "ETH" || currency === "LTC") return 6;
  return 2;
}

// OxaPay referral cashback withdrawal fee (deducted from payout amount)
const OXAPAY_WITHDRAW_FEE_USDT = 0.25;

// State TTL: 2 hours (covers payment link lifetime + buffer)
const STATE_TTL_SEC      = 7200;
const MS_PER_DAY         = 86400 * 1000;
const GRACE_PERIOD_DAYS  = 2;
const ADMIN_GEMINI_KEY   = "ADMIN";
const SESSION_DURATION_MIN = 90; // 1h30 per session

// ── Telegram helpers ──────────────────────────────────────────────────────

async function tgPost(token, method, body) {
  const res = await fetch(`${TELEGRAM_API}${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

async function sendMessage(token, chatId, text, replyMarkup) {
  return tgPost(token, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "Markdown",
    ...(replyMarkup && { reply_markup: replyMarkup }),
  });
}

async function editMessage(token, chatId, messageId, text, replyMarkup) {
  return tgPost(token, "editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: "Markdown",
    ...(replyMarkup && { reply_markup: replyMarkup }),
  });
}

async function answerCbq(token, cbqId, text) {
  return tgPost(token, "answerCallbackQuery", {
    callback_query_id: cbqId,
    ...(text && { text }),
  });
}

// ── OxaPay helpers ────────────────────────────────────────────────────────

async function oxaPost(endpoint, body) {
  const res = await fetch(`${OXAPAY_BASE}/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

async function oxaPayoutPost(endpoint, body) {
  const res = await fetch(`${OXAPAY_PAYOUT_BASE}/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

// ── Key / date helpers ────────────────────────────────────────────────────

function generateKey() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const seg = () =>
    Array.from({ length: 4 }, () =>
      chars[Math.floor(Math.random() * chars.length)]
    ).join("");
  return `${seg()}-${seg()}-${seg()}-${seg()}`;
}

function formatParisDate(ms) {
  return new Date(ms).toLocaleString("fr-FR", { timeZone: "Europe/Paris" });
}

/**
 * Parses "DD/MM/YYYY" (also accepts "-" or "." as separators) and returns
 * the timestamp for midnight Paris time, or null if the input is invalid.
 */
function parseDateParis(str) {
  const m = String(str || "").trim().match(
    /^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})$/
  );
  if (!m) return null;
  const d  = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const y  = parseInt(m[3], 10);
  if (d < 1 || d > 31 || mo < 1 || mo > 12 || y < 2020) return null;

  // Determine the Paris UTC offset on that date using noon UTC (avoids DST
  // edge cases that occur at midnight).
  const utcNoon = Date.UTC(y, mo - 1, d, 12, 0, 0);
  const parisNoon = parseInt(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Europe/Paris",
      hour: "numeric",
      hourCycle: "h23",
    }).format(new Date(utcNoon)),
    10
  );
  const offsetH = parisNoon - 12; // 1 (winter UTC+1) or 2 (summer UTC+2)
  return Date.UTC(y, mo - 1, d) - offsetH * 3600 * 1000;
}

/**
 * Parses "HH:MM" and returns the zero-padded string, or null if invalid.
 */
function parseTimeHHMM(str) {
  const m = String(str || "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/**
 * Parses "JJ/MM/AAAA HH:MM" and returns { ts, dateStr, startTime }, or null if invalid.
 */
function parseDateTimeParis(str) {
  const parts = String(str || "").trim().split(/\s+/);
  if (parts.length !== 2) return null;
  const ts = parseDateParis(parts[0]);
  if (ts === null) return null;
  const startTime = parseTimeHHMM(parts[1]);
  if (!startTime) return null;
  const dateStr = new Date(ts).toLocaleDateString("fr-FR", {
    timeZone: "Europe/Paris",
    day: "2-digit", month: "2-digit", year: "numeric",
  });
  return { ts, dateStr, startTime };
}

/**
 * Adds `minutes` to an "HH:MM" string and returns the resulting "HH:MM" string.
 * Returns null if the resulting time would cross into the next day (past 23:59).
 */
function addMinutes(hhmm, minutes) {
  const parts = String(hhmm || "").split(":");
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1] || "0", 10);
  if (isNaN(h) || isNaN(m)) return null;
  const total = h * 60 + m + minutes;
  if (total > 24 * 60 - 1) return null; // would cross midnight
  const newH = Math.floor(total / 60);
  const newM = total % 60;
  return `${String(newH).padStart(2, "0")}:${String(newM).padStart(2, "0")}`;
}

/**
 * Formats a duration in minutes as a human-readable string (e.g. 90 → "1h30").
 */
function formatDuration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}min`;
  if (m === 0) return `${h}h`;
  return `${h}h${String(m).padStart(2, "0")}`;
}

// ── KV state helpers ──────────────────────────────────────────────────────

function stateKey(chatId) { return `paybot:state:${chatId}`; }
function userKeyRef(chatId) { return `paybot:user:${chatId}`; }

async function getState(chatId) {
  return (await kv.get(stateKey(chatId))) || null;
}

async function setState(chatId, data) {
  await kv.set(stateKey(chatId), data, { ex: STATE_TTL_SEC });
}

async function clearState(chatId) {
  await kv.del(stateKey(chatId));
}

// ── Referral helpers ──────────────────────────────────────────────────────

/**
 * Returns the existing referral code for a client, or generates and stores
 * a new unique one (uses crypto.randomBytes for unpredictability).
 */
async function generateReferralCode(chatId) {
  const existing = await kv.get(`referral:${chatId}`);
  if (existing?.code) return existing.code;

  const CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; // 32 chars (2^5) — no modulo bias
  const MAX_ATTEMPTS = 10;
  let code;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const buf = randomBytes(8);
    const rand = Array.from(buf).map((b) => CHARS[b & 31]).join("");
    code = `REF-${rand}`;
    const taken = await kv.get(`referral:code:${code}`);
    if (!taken) break;
    code = null;
  }
  if (!code) throw new Error("Impossible de générer un code de parrainage unique après plusieurs tentatives.");

  const referralData = {
    chatId: String(chatId),
    code,
    createdAt: Date.now(),
    referralCount: 0,
    referrals: [],
  };

  await Promise.all([
    kv.set(`referral:${chatId}`, referralData),
    kv.set(`referral:code:${code}`, String(chatId)),
  ]);

  return code;
}

/**
 * Awards cashback to the referrer when a referred client completes their
 * first payment. Uses an atomic SETNX write to avoid double-crediting.
 */
async function awardReferralCashback(filleulChatId, referralCode, token) {
  const ownerChatId = await kv.get(`referral:code:${referralCode}`);
  if (!ownerChatId) return;

  // Atomic write: only the first call succeeds (race condition protection)
  const claimed = await kv.set(
    `referral:used:${filleulChatId}`,
    String(ownerChatId),
    { nx: true }
  );
  if (claimed === null) return;

  const CASHBACK_USDT = Number(process.env.REFERRAL_CASHBACK_USDT || process.env.REFERRAL_CASHBACK_EUR || 5);
  const now = Date.now();

  await Promise.all([
    kv.hincrbyfloat(`wallet:${ownerChatId}`, "balance", CASHBACK_USDT),
    kv.hincrbyfloat(`wallet:${ownerChatId}`, "totalEarned", CASHBACK_USDT),
    kv.hset(`wallet:${ownerChatId}`, { updatedAt: now }),
  ]);

  // Update referrer profile
  const referralData = await kv.get(`referral:${ownerChatId}`);
  if (referralData) {
    referralData.referralCount = (referralData.referralCount || 0) + 1;
    referralData.referrals = referralData.referrals || [];
    referralData.referrals.push({ filleulChatId: String(filleulChatId), awardedAt: now, amount: CASHBACK_USDT });
    await kv.set(`referral:${ownerChatId}`, referralData);
  }

  const wallet = await kv.hgetall(`wallet:${ownerChatId}`);
  const newBalance = parseFloat(wallet?.balance || 0).toFixed(2);

  await sendMessage(
    token,
    ownerChatId,
    `💰 *+${CASHBACK_USDT} USDT de cashback !*\n\n` +
    `Votre filleul vient de payer sa 1ère séance grâce à votre code de parrainage.\n\n` +
    `💳 Votre solde wallet : *${newBalance} USDT*\n\n` +
    `Tapez /wallet pour consulter et retirer votre solde.`
  );
}

/** Shows (or edits) the wallet screen with balance and referral stats. */
async function showWallet(token, chatId, msgId) {
  const [wallet, referralData] = await Promise.all([
    kv.hgetall(`wallet:${chatId}`),
    kv.get(`referral:${chatId}`),
  ]);

  const balance        = parseFloat(wallet?.balance        || 0).toFixed(2);
  const totalEarned    = parseFloat(wallet?.totalEarned    || 0).toFixed(2);
  const totalWithdrawn = parseFloat(wallet?.totalWithdrawn || 0).toFixed(2);
  const code           = referralData?.code || null;
  const referralCount  = referralData?.referralCount || 0;

  const codeLine = code
    ? `🔗 Votre code de parrainage : \`${code}\``
    : `🔗 Votre code de parrainage : _(effectuez un paiement pour l'obtenir)_`;

  const text =
    `💳 *Votre wallet cashback*\n\n` +
    `💵 Solde disponible : *${balance} USDT*\n` +
    `📊 Total gagné : *${totalEarned} USDT*\n` +
    `📤 Total retiré : *${totalWithdrawn} USDT*\n\n` +
    `${codeLine}\n` +
    `👥 Filleuls parrainés : ${referralCount}`;

  const kb = {
    inline_keyboard: [
      [{ text: "💸 Retirer mon cashback",    callback_data: "wallet_withdraw" }],
      [{ text: "📋 Historique des retraits", callback_data: "wallet_history"  }],
      [{ text: "🔙 Retour au menu",          callback_data: "main_menu"       }],
    ],
  };

  if (msgId) {
    await editMessage(token, chatId, msgId, text, kb);
  } else {
    await sendMessage(token, chatId, text, kb);
  }
}

// ── UI keyboards ──────────────────────────────────────────────────────────

/**
 * Builds the keyboard for a key-delivery message.
 * Includes a "Télécharger l'extension" button when EXTENSION_DOWNLOAD_URL is set.
 */
function buildDeliveryKB() {
  const rows = [[{ text: "🔄 Réserver une autre séance", callback_data: "back_menu" }]];
  const url = EXTENSION_DOWNLOAD_URL;
  if (url) rows.push([{ text: "📥 Télécharger l'extension", url }]);
  return { inline_keyboard: rows };
}

// ── Package helper ────────────────────────────────────────────────────────

/**
 * Returns the package descriptor for the given state.
 * For promo flows, uses state.promoData; otherwise uses PACKAGES.
 */
function getPkg(state) {
  if (state && state.pkg === "promo") return state.promoData;
  return state ? PACKAGES[state.pkg] : null;
}

/**
 * Builds the welcome-screen keyboard. If the user already has a stored key
 * that still exists in KV, the "Afficher ma clé" and "Prompt Personnalisé"
 * buttons are added dynamically.
 */
async function buildWelcomeKB(chatId) {
  const rows = [
    [{ text: "🎓 Réserver une séance",       callback_data: "back_menu"  }],
    [{ text: "🎁 J'ai un code promo",         callback_data: "promo_code" }],
    [{ text: "💡 Comment payer en crypto ?",  callback_data: "how_to_pay" }],
  ];

  const userRef = await kv.get(userKeyRef(chatId));
  if (userRef) {
    const keyData = await kv.get(`key:${userRef.keyId}`);
    if (keyData) {
      rows.push([{ text: "🔑 Afficher ma clé",        callback_data: "show_key"      }]);
      rows.push([{ text: "🎛️ Prompt Personnalisé",    callback_data: "custom_prompt" }]);
    }
  }

  const referralData = await kv.get(`referral:${chatId}`);
  if (referralData?.code) {
    rows.push([{ text: "💳 Mon wallet cashback", callback_data: "wallet_menu" }]);
  }

  const downloadUrl = EXTENSION_DOWNLOAD_URL;
  if (downloadUrl) {
    rows.push([{ text: "📥 Télécharger l'extension", url: downloadUrl }]);
  }
  rows.push([{ text: "❓ Comment utiliser l'extension", callback_data: "how_to_use" }]);
  rows.push([{ text: "🔄 Actualiser", callback_data: "refresh_menu" }]);
  rows.push([{ text: "🆘 Problème de paiement ? Contactez-moi", url: SUPPORT_URL }]);
  return { inline_keyboard: rows };
}

/** Shows (or edits) the welcome / start menu. */
async function showWelcome(token, chatId, msgId) {
  const kb = await buildWelcomeKB(chatId);
  const text =
    `👋 *Bienvenue !*\n\n` +
    `Je suis votre assistant de réservation de séances.\n\n` +
    `💡 *Comment ça marche ?*\n` +
    `1️⃣ Choisissez votre formule (1 à 4 séances + 1 offert)\n` +
    `2️⃣ Pour chaque séance, entrez la *date et l'heure de début* en une seule fois (la séance dure ${formatDuration(SESSION_DURATION_MIN)})\n` +
    `3️⃣ Payez en ligne via OxaPay (crypto)\n` +
    `4️⃣ Recevez votre clé d'accès instantanément\n\n` +
    `_Chaque séance dure au maximum ${formatDuration(SESSION_DURATION_MIN)}. Prix : 10 USDT / séance._\n\n` +
    `_La clé est active 5 min avant l'heure de début et jusqu'à la fin de la séance._\n\n` +
    `Tapez /reserver pour commencer.`;
  if (msgId) {
    await editMessage(token, chatId, msgId, text, kb);
  } else {
    await sendMessage(token, chatId, text, kb);
  }
}


const PACKAGE_KB = {
  inline_keyboard: [
    [
      { text: "1 séance — 10 USDT",             callback_data: "pkg_1"   },
      { text: "2 séances — 20 USDT",            callback_data: "pkg_2"   },
    ],
    [
      { text: "3 séances — 30 USDT",            callback_data: "pkg_3"   },
      { text: "4 séances + 1 offert — 40 USDT", callback_data: "pkg_4+1" },
    ],
    [{ text: "🎁 J'ai un code promo",         callback_data: "promo_code" }],
    [{ text: "❌ Annuler", callback_data: "main_menu" }],
  ],
};

const BACK_KB = {
  inline_keyboard: [
    [{ text: "🔙 Retour au menu", callback_data: "back_menu" }],
    [{ text: "🆘 Problème de paiement ? Contactez-moi", url: SUPPORT_URL }],
  ],
};

const PAYMENT_KB = {
  inline_keyboard: [
    [{ text: "✅ J'ai payé — Vérifier le paiement", callback_data: "verify_payment" }],
    [{ text: "🔄 Nouveau lien de paiement",         callback_data: "renew_link"     }],
    [{ text: "💡 Comment payer en crypto ?",         callback_data: "how_to_pay"    }],
    [{ text: "🆘 Problème de paiement ? Contactez-moi", url: SUPPORT_URL           }],
    [{ text: "🔙 Retour au menu",                   callback_data: "back_menu"      }],
  ],
};

// ── Flow helpers ──────────────────────────────────────────────────────────

async function showPackageMenu(token, chatId, msgId) {
  const text =
    "🎓 *Réservation de séances*\n\n" +
    `Chaque séance dure au maximum *${formatDuration(SESSION_DURATION_MIN)}*.\n` +
    "Prix : *10 USDT / séance*\n\n" +
    "Choisissez votre formule :";
  if (msgId) {
    await editMessage(token, chatId, msgId, text, PACKAGE_KB);
  } else {
    await sendMessage(token, chatId, text, PACKAGE_KB);
  }
}

/** Builds the payment confirmation message text. */
function buildPaymentText(pkg, dates, payLink) {
  const dateLines = dates
    .map((d, i) => `  • Séance ${i + 1} : *${d.str}* de *${d.start}* à *${d.end}*`)
    .join("\n");
  return (
    `💳 *Récapitulatif de votre commande*\n\n` +
    `📦 Formule : *${pkg.label}*\n` +
    `📅 Dates :\n${dateLines}\n` +
    `💰 Montant : *${pkg.price} USDT*\n\n` +
    `🔗 [Cliquez ici pour payer](${payLink})\n\n` +
    `_Le lien expire dans 30 minutes._\n` +
    `Une fois le paiement effectué, cliquez sur *J'ai payé* ci-dessous.`
  );
}

/**
 * Creates an OxaPay invoice for the given package and dates, updates the
 * conversation state and sends the payment message to the user.
 * @param {object|null} promoInfo  Optional promo info to preserve in state
 */
async function createAndSendInvoice(token, chatId, msgId, pkg, pkgKey, dates, promoInfo) {
  const merchantKey = process.env.OXAPAY_MERCHANT_KEY;
  if (!merchantKey) {
    await sendMessage(token, chatId, "❌ Erreur de configuration. Contactez le support.");
    return;
  }

  const datesSummary = dates.map((d) => d.str).join(", ");

  let invoice;
  try {
    invoice = await oxaPost("request", {
      merchant: merchantKey,
      amount: pkg.price,
      currency: "USDT",
      lifeTime: 30,
      description: `${pkg.label} — séances du ${datesSummary}`,
    });
  } catch (e) {
    console.error("OxaPay invoice error:", e);
    await sendMessage(token, chatId,
      "❌ Erreur lors de la création du lien de paiement. Réessayez plus tard.",
      BACK_KB
    );
    return;
  }

  if (!invoice || invoice.result !== 100 || !invoice.trackId) {
    await sendMessage(
      token, chatId,
      `❌ Impossible de créer le lien de paiement _(code OxaPay : ${invoice?.result ?? "N/A"})_.`,
      BACK_KB
    );
    return;
  }

  const newState = {
    step: "awaiting_payment",
    pkg: pkgKey,
    dates,          // [{ str: "DD/MM/YYYY", ts: number }, ...]
    trackId: invoice.trackId,
    amount: pkg.price,
  };

  if (pkgKey === "promo" && promoInfo) {
    newState.promo = promoInfo.promo;
    newState.promoData = promoInfo.promoData;
    newState.fromName = promoInfo.fromName;
    if (promoInfo.referralCode) {
      newState.referralCode = promoInfo.referralCode;
      newState.referralOwnerChatId = promoInfo.referralOwnerChatId;
    }
  }

  await setState(chatId, newState);

  const text = buildPaymentText(pkg, dates, invoice.payLink);
  if (msgId) {
    await editMessage(token, chatId, msgId, text, PAYMENT_KB);
  } else {
    await sendMessage(token, chatId, text, PAYMENT_KB);
  }
}

// ── Calendar / time-picker helpers ───────────────────────────────────────

const MONTH_NAMES_FR = [
  "Janvier","Février","Mars","Avril","Mai","Juin",
  "Juillet","Août","Septembre","Octobre","Novembre","Décembre",
];

/**
 * Builds an inline-keyboard calendar for the given year/month.
 * Past days (before today in Paris time) are shown as non-interactive dots.
 * The "previous month" arrow is hidden when already at the current month.
 */
function buildCalendarKB(year, month) {
  const rows = [];

  // Current date in Paris time using Intl.DateTimeFormat (avoids locale-string parsing ambiguity)
  const parisParts = Object.fromEntries(
    new Intl.DateTimeFormat("fr-FR", {
      timeZone: "Europe/Paris",
      year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(new Date()).map((p) => [p.type, p.value])
  );
  const todayY = parseInt(parisParts.year,  10);
  const todayM = parseInt(parisParts.month, 10);
  const todayD = parseInt(parisParts.day,   10);
  const isCurrentMonth = year === todayY && month === todayM;

  // Navigation row
  const prevY = month === 1 ? year - 1 : year;
  const prevM = month === 1 ? 12 : month - 1;
  const nextY = month === 12 ? year + 1 : year;
  const nextM = month === 12 ? 1 : month + 1;
  rows.push([
    isCurrentMonth
      ? { text: " ", callback_data: "cal_noop" }
      : { text: "◀", callback_data: `cal_nav_${prevY}_${String(prevM).padStart(2, "0")}` },
    { text: `${MONTH_NAMES_FR[month - 1]} ${year}`, callback_data: "cal_noop" },
    { text: "▶", callback_data: `cal_nav_${nextY}_${String(nextM).padStart(2, "0")}` },
  ]);

  // Day-of-week headers
  rows.push(["Lu","Ma","Me","Je","Ve","Sa","Di"].map((d) => ({
    text: d, callback_data: "cal_noop",
  })));

  // First weekday of the month (0 = Monday)
  const firstDow = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month, 0).getDate();

  let week = [];
  for (let i = 0; i < firstDow; i++) {
    week.push({ text: " ", callback_data: "cal_noop" });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const isPast =
      year < todayY ||
      (year === todayY && month < todayM) ||
      (year === todayY && month === todayM && d < todayD);
    const dd = String(d).padStart(2, "0");
    const mm = String(month).padStart(2, "0");
    week.push({
      text: isPast ? "·" : String(d),
      callback_data: isPast ? "cal_noop" : `cal_day_${year}_${mm}_${dd}`,
    });
    if (week.length === 7) {
      rows.push(week);
      week = [];
    }
  }
  if (week.length > 0) {
    while (week.length < 7) week.push({ text: " ", callback_data: "cal_noop" });
    rows.push(week);
  }

  rows.push([{ text: "🔙 Retour au menu", callback_data: "back_menu" }]);
  return { inline_keyboard: rows };
}

/**
 * Builds an inline keyboard for time-slot selection (08:00 – 22:00, every 30 min).
 * 22:30 is intentionally excluded: with SESSION_DURATION_MIN=90 it would cross midnight.
 */
function buildTimeKB() {
  const rows = [];
  const times = [];
  for (let h = 8; h <= 22; h++) {
    times.push(`${String(h).padStart(2, "0")}:00`);
    if (h < 22) times.push(`${String(h).padStart(2, "0")}:30`);
  }
  for (let i = 0; i < times.length; i += 4) {
    rows.push(
      times.slice(i, i + 4).map((t) => {
        const [hh, mm] = t.split(":");
        return { text: t, callback_data: `cal_time_${hh}_${mm}` };
      })
    );
  }
  rows.push([{ text: "🔙 Retour au calendrier", callback_data: "cal_back" }]);
  return { inline_keyboard: rows };
}

/** Sends (or edits) a calendar for date selection. */
async function showCalendar(token, chatId, msgId, year, month, sessionNum, totalSessions, recap) {
  const kb = buildCalendarKB(year, month);
  const recapLine = recap ? `${recap}\n\n` : "";
  const text =
    `${recapLine}📅 *Séance ${sessionNum} sur ${totalSessions}*\n\n` +
    `Choisissez une date :`;
  if (msgId) {
    await editMessage(token, chatId, msgId, text, kb);
  } else {
    await sendMessage(token, chatId, text, kb);
  }
}

/** Sends (or edits) a time-slot picker for the selected date. */
async function showTimePicker(token, chatId, msgId, dateStr, sessionNum, totalSessions) {
  const kb = buildTimeKB();
  const text =
    `📅 *Séance ${sessionNum} sur ${totalSessions}*\n\n` +
    `Date choisie : *${dateStr}*\n\n` +
    `Choisissez une heure de début _(la séance dure ${formatDuration(SESSION_DURATION_MIN)})_ :`;
  if (msgId) {
    await editMessage(token, chatId, msgId, text, kb);
  } else {
    await sendMessage(token, chatId, text, kb);
  }
}

// ── Step handlers ─────────────────────────────────────────────────────────

async function handlePackagePick(token, chatId, cbqId, pkgKey, msgId) {
  const pkg = PACKAGES[pkgKey];
  if (!pkg) {
    await answerCbq(token, cbqId, "Formule inconnue.");
    return;
  }
  await answerCbq(token, cbqId);
  const now = new Date();
  const calYear = now.getFullYear();
  const calMonth = now.getMonth() + 1;
  await setState(chatId, { step: "pick_date", pkg: pkgKey, dates: [], calYear, calMonth });
  await showCalendar(token, chatId, msgId, calYear, calMonth, 1, pkg.sessions);
}

/**
 * Called whenever the user types a message while in the `pick_datetime` step.
 * Accepts "JJ/MM/AAAA HH:MM" and collects one slot per session.
 */
async function handleDateTimeInput(token, chatId, text) {
  const state = await getState(chatId);
  if (!state || state.step !== "pick_datetime") return;

  const parsed = parseDateTimeParis(text.trim());
  if (!parsed) {
    await sendMessage(
      token, chatId,
      "❌ Format invalide. Veuillez entrer la date et l'heure au format *JJ/MM/AAAA HH:MM*\n_(ex : 15/03/2026 13:30)_",
      BACK_KB
    );
    return;
  }

  const { ts, dateStr, startTime } = parsed;

  if (ts < Date.now() - MS_PER_DAY) {
    await sendMessage(
      token, chatId,
      "❌ La date doit être aujourd'hui ou dans le futur.",
      BACK_KB
    );
    return;
  }

  const endTime = addMinutes(startTime, SESSION_DURATION_MIN);
  if (!endTime) {
    const latestTotalMin = 24 * 60 - SESSION_DURATION_MIN - 1;
    const latestStart = `${String(Math.floor(latestTotalMin / 60)).padStart(2, "0")}:${String(latestTotalMin % 60).padStart(2, "0")}`;
    await sendMessage(
      token, chatId,
      `❌ La séance de ${formatDuration(SESSION_DURATION_MIN)} dépasserait minuit. L'heure de début ne peut pas être après *${latestStart}*.\nVeuillez entrer une date et heure différentes.`,
      BACK_KB
    );
    return;
  }

  const pkg = getPkg(state);
  const slot = { str: dateStr, ts, start: startTime, end: endTime };
  const updatedDates = [...state.dates, slot];
  const sessionNumber = updatedDates.length;

  if (updatedDates.length < pkg.sessions) {
    // Still more sessions to collect
    const nextSession = updatedDates.length + 1;
    await setState(chatId, { ...state, step: "pick_datetime", dates: updatedDates });
    await sendMessage(
      token, chatId,
      `✅ Séance ${sessionNumber} : *${dateStr}* de *${startTime}* à *${endTime}*\n\n` +
      `📅 *Séance ${nextSession} sur ${pkg.sessions}* — Entrez la date et l'heure de début :\n` +
      `_(format : JJ/MM/AAAA HH:MM, ex : 22/03/2026 13:30) — la séance dure ${formatDuration(SESSION_DURATION_MIN)}_`,
      BACK_KB
    );
    return;
  }

  // All slots collected
  if (state.pkg === "promo" && state.promoData?.isFree) {
    // 100% discount — generate key directly without payment
    await handleFreeBooking(token, chatId, pkg, state, updatedDates);
  } else {
    const promoInfo = state.pkg === "promo"
      ? {
          promo: state.promo,
          promoData: state.promoData,
          fromName: state.fromName,
          referralCode: state.referralCode,
          referralOwnerChatId: state.referralOwnerChatId,
        }
      : null;
    await createAndSendInvoice(token, chatId, null, pkg, state.pkg, updatedDates, promoInfo);
  }
}

/**
 * Generates a key for free (100% promo code) after all date/time slots are collected.
 */
async function handleFreeBooking(token, chatId, pkg, state, updatedDates) {
  // Re-check that the promo is still unused (prevent race condition on double-tap)
  const promoRecord = await kv.get(`promo:${state.promo.id}`);
  if (!promoRecord || promoRecord.used) {
    await clearState(chatId);
    await sendMessage(token, chatId,
      "❌ Ce code promo a déjà été utilisé.",
      { inline_keyboard: [[{ text: "🔙 Retour au menu", callback_data: "main_menu" }]] }
    );
    return;
  }

  // Mark promo as used
  promoRecord.used = true;
  promoRecord.usedAt = Date.now();
  promoRecord.usedBy = chatId;
  await kv.set(`promo:${promoRecord.id}`, promoRecord);

  await setState(chatId, { ...state, step: "complete" });

  const sortedDates = [...updatedDates].sort((a, b) => a.ts - b.ts);
  const firstTs = sortedDates[0].ts;
  const lastTs  = sortedDates[sortedDates.length - 1].ts;
  const expiresAt       = lastTs + GRACE_PERIOD_DAYS * MS_PER_DAY;
  const validitySeconds = Math.round((expiresAt - firstTs) / 1000);

  const scheduleSlots = sortedDates.map((d) => ({
    date: d.str,
    start: d.start,
    end: d.end,
  }));

  const baseName = state.promo?.code
    ? String(state.promo.code).trim().slice(0, 24)
    : String(state.fromName || `Client${chatId}`).trim().slice(0, 24);
  const keyIds   = (await kv.get("keys:ids")) || [];
  const existing = (await Promise.all(keyIds.map((id) => kv.get(`key:${id}`)))).filter(Boolean);

  let name = baseName;
  if (existing.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
    name = `${baseName}_${String(chatId).slice(-4)}`;
  }
  if (existing.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
    name = `${baseName}_${String(chatId).slice(-4)}_${Date.now().toString(36)}`;
  }

  const id  = uuidv4();
  const key = generateKey();
  const now = Date.now();

  const keyData = {
    id,
    name,
    key,
    geminiApiKey: ADMIN_GEMINI_KEY,
    customPrompt: "",
    validitySeconds,
    createdAt: now,
    expiresAt,
    deviceId: null,
    boundAt: null,
    scheduleSlots,
    scheduleDate: null,
    scheduleStart: null,
    scheduleEnd: null,
    requestCount: 0,
  };

  await kv.set(`key:${id}`, keyData);
  keyIds.push(id);
  await kv.set("keys:ids", keyIds);
  await kv.set(userKeyRef(chatId), { keyId: id });

  // Save referral info before clearing state
  const pendingReferralCode = state.referralCode || null;
  const pendingReferralOwner = state.referralOwnerChatId || null;

  await clearState(chatId);

  // Generate referral code for this new client
  const myReferralCode = await generateReferralCode(chatId);

  // Award cashback to the referrer if a referral code was used
  if (pendingReferralCode) {
    await awardReferralCashback(chatId, pendingReferralCode, token);
  }

  const dateLines = sortedDates
    .map((d, i) => `  • Séance ${i + 1} : *${d.str}* de *${d.start}* à *${d.end}*`)
    .join("\n");

  await sendMessage(token, chatId,
    `🎁 *Code promo appliqué avec succès !*\n\n` +
    `🔑 *Votre clé d'accès :*\n\`${key}\`\n\n` +
    `📦 Formule : *${pkg.label}*\n` +
    `📅 Séances :\n${dateLines}\n` +
    `⏳ Valide jusqu'au : *${formatParisDate(expiresAt)}*\n\n` +
    `⚠️ *IMPORTANT — Sauvegardez cette clé maintenant !*\n` +
    `Cette clé ne sera *plus jamais affichée*. Si vous la perdez, vous ne pourrez *pas utiliser l'application*.\n\n` +
    `_Copiez-la et conservez-la en lieu sûr (notes, e-mail, etc.) avant de fermer ce message._`,
    buildDeliveryKB()
  );

  const CASHBACK_USDT = Number(process.env.REFERRAL_CASHBACK_USDT || process.env.REFERRAL_CASHBACK_EUR || 5);
  await sendMessage(token, chatId,
    `🎉 Vous avez été récompensé d'un *code de parrainage* !\n\n` +
    `Partagez ce code avec vos amis :\n\`${myReferralCode}\`\n\n` +
    `💵 Pour chaque ami qui paie sa 1ère séance avec votre code, vous recevrez *${CASHBACK_USDT} USDT* crédités instantanément sur votre wallet — que vous pouvez retirer à tout moment vers votre wallet crypto via /wallet.`
  );
}

async function handleVerifyPayment(token, chatId, cbqId, msgId, fromName) {
  const state = await getState(chatId);
  if (!state || state.step !== "awaiting_payment") {
    await answerCbq(token, cbqId, "Aucune commande en attente.");
    return;
  }

  await answerCbq(token, cbqId, "Vérification en cours…");

  const merchantKey = process.env.OXAPAY_MERCHANT_KEY;
  let result;
  try {
    result = await oxaPost("inquiry", { merchant: merchantKey, trackId: state.trackId });
  } catch (e) {
    console.error("OxaPay inquiry error:", e);
    await sendMessage(token, chatId,
      "❌ Erreur lors de la vérification. Réessayez dans un instant.",
      {
        inline_keyboard: [
          [{ text: "✅ Réessayer",                       callback_data: "verify_payment" }],
          [{ text: "🆘 Problème de paiement ? Contactez-moi", url: SUPPORT_URL          }],
        ],
      }
    );
    return;
  }

  if (!result || result.result !== 100) {
    await sendMessage(
      token, chatId,
      `❌ Impossible de vérifier le paiement _(code : ${result?.result ?? "N/A"})_.\n` +
      `Si vous avez bien payé, contactez le support.`,
      {
        inline_keyboard: [
          [{ text: "✅ Réessayer",                            callback_data: "verify_payment" }],
          [{ text: "🆘 Problème de paiement ? Contactez-moi", url: SUPPORT_URL               }],
          [{ text: "🔙 Retour au menu",                       callback_data: "back_menu"      }],
        ],
      }
    );
    return;
  }

  // Treat both "Paid" and "Confirming" (payment received on blockchain, pending
  // confirmations) as a successfully completed payment, so users are not blocked
  // when the crypto transaction is seen in their OxaPay wallet but confirmations
  // are still in progress.
  // Use case-insensitive comparison to handle API variations (e.g. "paid" vs "Paid").
  const statusLower = (result.status || "").toLowerCase();
  const isPaid = statusLower === "paid" || statusLower === "confirming";

  if (!isPaid) {
    const statusMsg = {
      waiting: "⏳ Paiement non encore reçu. Vérifiez dans quelques instants.",
      expired: "❌ Le lien de paiement a expiré.",
    }[statusLower] || `❌ Statut inconnu : ${result.status}.`;

    await editMessage(
      token, chatId, msgId,
      `${statusMsg}\n\n` +
      `_Formule : ${getPkg(state)?.label} — ${state.amount} USDT_`,
      {
        inline_keyboard: [
          statusLower === "expired"
            ? [{ text: "🔄 Recommencer",        callback_data: "back_menu"      }]
            : [{ text: "✅ Vérifier à nouveau",  callback_data: "verify_payment" }],
          [{ text: "🆘 Problème de paiement ? Contactez-moi", url: SUPPORT_URL  }],
          [{ text: "🔙 Retour au menu",          callback_data: "back_menu"      }],
        ],
      }
    );
    return;
  }

  // ── Payment confirmed: generate key ──────────────────────────────────────

  // Mark as processing immediately to reduce double-generation from rapid taps
  await setState(chatId, { ...state, step: "complete" });

  // If a promo code was applied, mark it as used
  if (state.promo) {
    const promoRecord = await kv.get(`promo:${state.promo.id}`);
    if (promoRecord && !promoRecord.used) {
      promoRecord.used = true;
      promoRecord.usedAt = Date.now();
      promoRecord.usedBy = chatId;
      await kv.set(`promo:${promoRecord.id}`, promoRecord);
    }
  }

  const pkg = getPkg(state);

  // Sort dates chronologically
  const sortedDates = [...state.dates].sort((a, b) => a.ts - b.ts);
  const firstTs = sortedDates[0].ts;
  const lastTs  = sortedDates[sortedDates.length - 1].ts;

  // Key expires at end of the last session day (midnight + grace period)
  const expiresAt       = lastTs + GRACE_PERIOD_DAYS * MS_PER_DAY;
  const validitySeconds = Math.round((expiresAt - firstTs) / 1000);

  // One schedule slot per session: valid for the booked time window only
  // (validate.js applies a 5-minute grace period before the start time)
  const scheduleSlots = sortedDates.map((d) => ({
    date: d.str,
    start: d.start,
    end: d.end,
  }));

  // Build a unique key name: use promo code if applied, otherwise the user's Telegram first name
  const baseName = state.promo?.code
    ? String(state.promo.code).trim().slice(0, 24)
    : String(fromName || `Client${chatId}`).trim().slice(0, 24);
  const keyIds   = (await kv.get("keys:ids")) || [];
  const existing = (await Promise.all(keyIds.map((id) => kv.get(`key:${id}`)))).filter(Boolean);

  let name = baseName;
  if (existing.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
    name = `${baseName}_${String(chatId).slice(-4)}`;
  }
  if (existing.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
    name = `${baseName}_${String(chatId).slice(-4)}_${Date.now().toString(36)}`;
  }

  const id  = uuidv4();
  const key = generateKey();
  const now = Date.now();

  const keyData = {
    id,
    name,
    key,
    geminiApiKey: ADMIN_GEMINI_KEY,
    customPrompt: "",
    validitySeconds,
    createdAt: now,
    expiresAt,
    deviceId: null,
    boundAt: null,
    scheduleSlots,
    scheduleDate: null,
    scheduleStart: null,
    scheduleEnd: null,
    requestCount: 0,
  };

  await kv.set(`key:${id}`, keyData);
  keyIds.push(id);
  await kv.set("keys:ids", keyIds);
  // Remember this user so they can later view their key and set a custom prompt
  await kv.set(userKeyRef(chatId), { keyId: id });

  // Save referral info before clearing state
  const pendingReferralCode = state.referralCode || null;

  await clearState(chatId);

  // Generate referral code for this new client
  const myReferralCode = await generateReferralCode(chatId);

  // Award cashback to the referrer if a referral code was used
  if (pendingReferralCode) {
    await awardReferralCashback(chatId, pendingReferralCode, token);
  }

  const dateLines = sortedDates
    .map((d, i) => `  • Séance ${i + 1} : *${d.str}* de *${d.start}* à *${d.end}*`)
    .join("\n");

  await editMessage(
    token, chatId, msgId,
    `✅ *Paiement confirmé ! Merci ${fromName || ""}* 🎉\n\n` +
    `🔑 *Votre clé d'accès :*\n\`${key}\`\n\n` +
    `📦 Formule : *${pkg.label}*\n` +
    `📅 Séances :\n${dateLines}\n` +
    `⏳ Valide jusqu'au : *${formatParisDate(expiresAt)}*\n\n` +
    `⚠️ *IMPORTANT — Sauvegardez cette clé maintenant !*\n` +
    `Cette clé ne sera *plus jamais affichée*. Si vous la perdez, vous ne pourrez *pas utiliser l'application* et votre paiement sera perdu.\n\n` +
    `_Copiez-la et conservez-la en lieu sûr (notes, e-mail, etc.) avant de fermer ce message._`,
    buildDeliveryKB()
  );

  const CASHBACK_USDT = Number(process.env.REFERRAL_CASHBACK_USDT || process.env.REFERRAL_CASHBACK_EUR || 5);
  await sendMessage(token, chatId,
    `🎉 Vous avez été récompensé d'un *code de parrainage* !\n\n` +
    `Partagez ce code avec vos amis :\n\`${myReferralCode}\`\n\n` +
    `💵 Pour chaque ami qui paie sa 1ère séance avec votre code, vous recevrez *${CASHBACK_USDT} USDT* crédités instantanément sur votre wallet — que vous pouvez retirer à tout moment vers votre wallet crypto via /wallet.`
  );
}

/**
 * Regenerates a fresh OxaPay invoice using the already-collected dates,
 * without asking the user to re-enter anything.
 */
async function handleRenewLink(token, chatId, cbqId, msgId) {
  const state = await getState(chatId);
  await answerCbq(token, cbqId, "Génération d'un nouveau lien…");

  if (!state || state.step !== "awaiting_payment" || !state.dates?.length) {
    await clearState(chatId);
    await showPackageMenu(token, chatId, msgId);
    return;
  }

  const pkg = getPkg(state);
  const promoInfo = state.pkg === "promo"
    ? { promo: state.promo, promoData: state.promoData, fromName: state.fromName }
    : null;
  await createAndSendInvoice(token, chatId, msgId, pkg, state.pkg, state.dates, promoInfo);
}

// ── Main webhook handler ──────────────────────────────────────────────────

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();

  const token = process.env.OXAPAY_BOT_TOKEN;
  if (!token) return res.status(500).json({ error: "OXAPAY_BOT_TOKEN non configuré" });

  const update = req.body;
  if (!update) return res.status(200).end();

  // ── Callback queries (inline button presses) ────────────────────────────
  if (update.callback_query) {
    const cbq      = update.callback_query;
    const chatId   = cbq.message.chat.id;
    const msgId    = cbq.message.message_id;
    const data     = cbq.data;
    const fromName = cbq.from?.first_name || cbq.from?.username || `Client${chatId}`;

    try {
      if (data === "cancel" || data === "back_menu") {
        await answerCbq(token, cbq.id);
        await clearState(chatId);
        await showPackageMenu(token, chatId, msgId);
      } else if (data === "main_menu") {
        await answerCbq(token, cbq.id);
        await clearState(chatId);
        await showWelcome(token, chatId, msgId);
      } else if (data === "refresh_menu") {
        await answerCbq(token, cbq.id, "🔄 Menu actualisé !");
        await clearState(chatId);
        await showWelcome(token, chatId, msgId);
      } else if (data === "promo_code") {
        await answerCbq(token, cbq.id);
        await clearState(chatId);
        await setState(chatId, { step: "enter_promo", fromName });
        await editMessage(
          token, chatId, msgId,
          `🎁 *Code promo*\n\n` +
          `Entrez votre code promo ci-dessous :\n` +
          `_(les codes sont sensibles à la casse — tapez-le en MAJUSCULES)_`,
          {
            inline_keyboard: [
              [{ text: "🔙 Retour au menu", callback_data: "main_menu" }],
            ],
          }
        );
      } else if (data === "show_key") {
        await answerCbq(token, cbq.id);
        const userRef = await kv.get(userKeyRef(chatId));
        if (!userRef) {
          await sendMessage(token, chatId, "❌ Aucune clé associée à votre compte.", {
            inline_keyboard: [[{ text: "🔙 Retour au menu", callback_data: "main_menu" }]],
          });
        } else {
          const keyData = await kv.get(`key:${userRef.keyId}`);
          if (!keyData) {
            await sendMessage(token, chatId, "❌ Votre clé n'est plus disponible.", {
              inline_keyboard: [[{ text: "🔙 Retour au menu", callback_data: "main_menu" }]],
            });
          } else {
            const now = Date.now();
            const status = now > keyData.expiresAt ? "❌ Expirée" : "✅ Active";
            await sendMessage(
              token, chatId,
              `🔑 *Votre clé d'accès :*\n\`${keyData.key}\`\n\n` +
              `Statut : ${status}\n` +
              `Expire le : ${formatParisDate(keyData.expiresAt)}\n` +
              `Prompt : ${keyData.customPrompt ? `_${keyData.customPrompt}_` : "_(par défaut)_"}`,
              {
                inline_keyboard: [
                  [{ text: "🎛️ Modifier le prompt",  callback_data: "custom_prompt" }],
                  [{ text: "🔙 Retour au menu",       callback_data: "main_menu"     }],
                ],
              }
            );
          }
        }
      } else if (data === "custom_prompt") {
        await answerCbq(token, cbq.id);
        const userRef = await kv.get(userKeyRef(chatId));
        if (!userRef) {
          await sendMessage(token, chatId, "❌ Vous n'avez pas encore de clé.", {
            inline_keyboard: [[{ text: "🔙 Retour au menu", callback_data: "main_menu" }]],
          });
        } else {
          const keyData = await kv.get(`key:${userRef.keyId}`);
          if (!keyData) {
            await sendMessage(token, chatId, "❌ Votre clé n'est plus disponible.", {
              inline_keyboard: [[{ text: "🔙 Retour au menu", callback_data: "main_menu" }]],
            });
          } else {
            await setState(chatId, { step: "set_prompt" });
            const currentPromptLine = keyData.customPrompt
              ? `Prompt actuel : _${keyData.customPrompt}_\n\n`
              : "";
            await editMessage(
              token, chatId, msgId,
              `🎛️ *Prompt Personnalisé*\n\n` +
              `Un prompt personnalisé permet de configurer le comportement de l'IA pour vos séances.\n\n` +
              `Exemples :\n` +
              `• _"Réponds toujours en anglais et de façon concise (max 3 phrases)"_\n` +
              `• _"Tu es un expert en mathématiques. Explique chaque étape."_\n` +
              `• _"Réponds uniquement avec du code, sans explication."_\n` +
              `• _"Adopte un ton formel et donne des réponses détaillées."_\n\n` +
              currentPromptLine +
              `✍️ *Tapez votre prompt personnalisé* ci-dessous.\n` +
              `Si vous ne souhaitez pas en définir un, appuyez sur Annuler — le prompt par défaut s'appliquera automatiquement.`,
              {
                inline_keyboard: [
                  [{ text: "🔙 Annuler", callback_data: "cancel_prompt" }],
                ],
              }
            );
          }
        }
      } else if (data === "cancel_prompt") {
        await answerCbq(token, cbq.id);
        await clearState(chatId);
        await showWelcome(token, chatId, msgId);
      } else if (data.startsWith("pkg_")) {
        const pkgKey = data.slice(4); // "1", "2", "3", "4+1"
        await handlePackagePick(token, chatId, cbq.id, pkgKey, msgId);
      } else if (data === "verify_payment") {
        await handleVerifyPayment(token, chatId, cbq.id, msgId, fromName);
      } else if (data === "renew_link") {
        await handleRenewLink(token, chatId, cbq.id, msgId);
      } else if (data === "how_to_pay") {
        await answerCbq(token, cbq.id);
        await sendMessage(
          token, chatId,
          `💡 *Comment payer en crypto via OxaPay ?*\n\n` +
          `1️⃣ Cliquez sur le lien de paiement fourni par le bot.\n\n` +
          `2️⃣ Sur la page OxaPay, choisissez la crypto de votre choix ` +
          `_(Bitcoin, USDT, Ethereum, etc.)_.\n\n` +
          `3️⃣ Scannez le QR code ou copiez l'adresse de dépôt avec votre application de ` +
          `crypto _(Binance, Trust Wallet, Coinbase, etc.)_.\n\n` +
          `4️⃣ Envoyez le montant exact affiché. ` +
          `_Attendez quelques secondes à quelques minutes selon la blockchain choisie._\n\n` +
          `5️⃣ Une fois le paiement envoyé, revenez ici et cliquez sur ` +
          `*✅ J'ai payé — Vérifier le paiement*.\n\n` +
          `⚠️ *Important :* Le lien expire après *30 minutes*. Si nécessaire, ` +
          `cliquez sur *🔄 Nouveau lien de paiement* pour en générer un nouveau.\n\n` +
          `_En cas de problème, utilisez le bouton de contact ci-dessous._`,
          {
            inline_keyboard: [
              [{ text: "🆘 Problème de paiement ? Contactez-moi", url: SUPPORT_URL }],
            ],
          }
        );
      } else if (data === "how_to_use") {
        await answerCbq(token, cbq.id);
        await sendMessage(
          token, chatId,
          `❓ *Comment utiliser l'extension ?*\n\n` +
          `Choisissez une option ci-dessous :`,
          {
            inline_keyboard: [
              [{ text: "📋 Raccourcis clavier", callback_data: "shortcuts" }],
              [{ text: "▶️ Vidéo tutoriel",     url: TUTORIAL_URL }],
              [{ text: "🔙 Retour au menu",     callback_data: "main_menu" }],
            ],
          }
        );
      } else if (data === "shortcuts") {
        await answerCbq(token, cbq.id);
        await sendMessage(
          token, chatId,
          `📋 *Raccourcis clavier de l'extension*\n\n` +
          `⌨️ *Alt + P* — Poser une question\n` +
          `Ouvre un champ de saisie pour taper votre question et recevoir une réponse instantanément.\n\n` +
          `⌨️ *Alt + I* — Analyser une sélection\n` +
          `Sélectionnez du texte sur la page puis appuyez sur *Alt + I* : le texte est envoyé directement à l'IA et la réponse s'affiche dans la popup.\n\n` +
          `⌨️ *Alt + O* — Analyse discrète\n` +
          `Sélectionnez du texte puis appuyez sur *Alt + O* : la réponse est envoyée directement dans votre presse-papiers, sans ouvrir de popup.\n\n` +
          `⌨️ *Alt + V* — Coller\n` +
          `Remplace le raccourci classique *Ctrl + V* pour coller du contenu dans le champ actif.\n\n` +
          `⌨️ *Alt + T* — Mode transparent\n` +
          `Bascule la popup en mode transparent : seul le texte généré reste visible sur le fond de la page. Appuyez à nouveau pour revenir au mode normal.\n\n` +
          `⌨️ *Ctrl* — Fermer la popup _(Panic key)_\n` +
          `Ferme immédiatement la popup où qu'elle se trouve.`,
          {
            inline_keyboard: [
              [{ text: "▶️ Vidéo tutoriel",  url: TUTORIAL_URL }],
              [{ text: "🔙 Retour au menu",  callback_data: "main_menu" }],
            ],
          }
        );
      } else if (data === "wallet_menu") {
        await answerCbq(token, cbq.id);
        await clearState(chatId);
        await showWallet(token, chatId, msgId);
      } else if (data === "wallet_withdraw") {
        await answerCbq(token, cbq.id);
        const walletData = await kv.hgetall(`wallet:${chatId}`);
        const balance = parseFloat(walletData?.balance || 0);
        if (balance <= OXAPAY_WITHDRAW_FEE_USDT) {
          await sendMessage(token, chatId,
            `❌ Solde insuffisant. Votre solde doit être supérieur à *${OXAPAY_WITHDRAW_FEE_USDT.toFixed(2)} USDT* (frais de retrait OxaPay).`,
            { inline_keyboard: [[{ text: "🔙 Retour au menu", callback_data: "main_menu" }]] }
          );
        } else {
          await setState(chatId, { step: "withdraw_pick" });
          const optRows = WITHDRAW_OPTIONS.map((opt, i) => [{ text: opt.label, callback_data: `wpick_${i}` }]);
          optRows.push([{ text: "❌ Annuler", callback_data: "wallet_menu" }]);
          await sendMessage(token, chatId,
            `💸 *Retrait de cashback*\n\n` +
            `💵 Solde disponible : *${balance.toFixed(2)} USDT*\n\n` +
            `Choisissez la devise et le réseau vers lesquels retirer :`,
            { inline_keyboard: optRows }
          );
        }
      } else if (data === "wallet_history") {
        await answerCbq(token, cbq.id);
        const withdrawals = await kv.lrange(`wallet:withdrawals:${chatId}`, 0, 49);
        if (!withdrawals || withdrawals.length === 0) {
          await sendMessage(token, chatId,
            "📋 *Historique des retraits*\n\nAucun retrait effectué pour l'instant.",
            { inline_keyboard: [[{ text: "🔙 Retour au wallet", callback_data: "wallet_menu" }]] }
          );
        } else {
          const lines = withdrawals.map((w) => {
            const wData = typeof w === "string" ? JSON.parse(w) : w;
            const date = new Date(wData.date).toLocaleString("fr-FR", { timeZone: "Europe/Paris" });
            return `• ${date} — *${wData.amountUsdt ?? wData.amountEur} USDT* → ${wData.amountCrypto} ${wData.currency} (${wData.network})`;
          }).join("\n");
          await sendMessage(token, chatId,
            `📋 *Historique des retraits*\n\n${lines}`,
            { inline_keyboard: [[{ text: "🔙 Retour au wallet", callback_data: "wallet_menu" }]] }
          );
        }
      } else if (data.startsWith("wpick_")) {
        await answerCbq(token, cbq.id);
        const idx = parseInt(data.slice(6), 10);
        const opt = (!isNaN(idx) && idx >= 0 && idx < WITHDRAW_OPTIONS.length) ? WITHDRAW_OPTIONS[idx] : null;
        if (!opt) {
          await sendMessage(token, chatId, "❌ Option invalide. Recommencez avec /wallet.",
            { inline_keyboard: [[{ text: "🔙 Retour au wallet", callback_data: "wallet_menu" }]] });
        } else {
          const wState = await getState(chatId);
          await setState(chatId, { ...(wState || {}), step: "withdraw_address", withdrawCurrency: opt.currency, withdrawNetwork: opt.network });
          await sendMessage(token, chatId,
            `💱 *${opt.label}*\n\n` +
            `Entrez maintenant l'adresse de votre wallet *${opt.currency}* (réseau ${opt.network}) :`,
            { inline_keyboard: [[{ text: "❌ Annuler", callback_data: "wallet_menu" }]] }
          );
        }
      } else if (data === "withdraw_confirm_yes") {
        await answerCbq(token, cbq.id, "Traitement en cours…");
        const wState = await getState(chatId);
        if (!wState || wState.step !== "withdraw_confirm") {
          await sendMessage(token, chatId, "❌ Session expirée. Recommencez avec /wallet.",
            { inline_keyboard: [[{ text: "🔙 Retour au menu", callback_data: "main_menu" }]] });
        } else {
          const { withdrawCurrency, withdrawNetwork, withdrawAddress, withdrawAmountUsdt } = wState;
          const payoutKey = process.env.OXAPAY_PAYOUT_KEY;
          if (!payoutKey) {
            await clearState(chatId);
            await sendMessage(token, chatId,
              "❌ Erreur de configuration : clé Payout non configurée. Contactez le support.",
              { inline_keyboard: [[{ text: "🔙 Retour au menu", callback_data: "main_menu" }]] }
            );
          } else {
            try {
              // Net amount after OxaPay withdrawal fee
              const withdrawAmountNet = parseFloat(wState.withdrawAmountNet) || parseFloat((withdrawAmountUsdt - OXAPAY_WITHDRAW_FEE_USDT).toFixed(2));
              // Calculate amount in target crypto from net USDT amount
              const dec = withdrawDecimals(withdrawCurrency);
              let amountCrypto;
              if (withdrawCurrency === "USDT") {
                // Direct USDT withdrawal — no conversion needed
                amountCrypto = parseFloat(withdrawAmountNet.toFixed(dec));
              } else {
                // Recalculate rate at confirmation time (fresher than preview)
                let computed = parseFloat(wState.withdrawAmountCrypto) || 0;
                try {
                  const rateData = await oxaPayoutPost("exchangeRate", {
                    key: payoutKey,
                    fromCurrency: "USDT",
                    toCurrency: withdrawCurrency,
                  });
                  if (rateData?.result === 100 && rateData.price) {
                    computed = withdrawAmountNet / parseFloat(rateData.price);
                  }
                } catch (e) {
                  console.error("Rate refresh error:", e);
                }
                amountCrypto = parseFloat(computed.toFixed(dec));
              }

              if (!amountCrypto || amountCrypto <= 0) {
                await clearState(chatId);
                await sendMessage(token, chatId,
                  "❌ Impossible de calculer le montant à envoyer. Réessayez plus tard avec /wallet.",
                  { inline_keyboard: [[{ text: "💳 Mon wallet", callback_data: "wallet_menu" }]] }
                );
                return res.status(200).end();
              }

              const payoutRes = await oxaPayoutPost("send", {
                key: payoutKey,
                address: withdrawAddress,
                currency: withdrawCurrency,
                network: withdrawNetwork,
                amount: amountCrypto,
                description: "Cashback parrainage",
              });

              if (payoutRes?.result === 100) {
                // Deduct full balance from wallet (fee included)
                await kv.hincrbyfloat(`wallet:${chatId}`, "balance", -withdrawAmountUsdt);
                await kv.hincrbyfloat(`wallet:${chatId}`, "totalWithdrawn", withdrawAmountUsdt);
                await kv.hset(`wallet:${chatId}`, { updatedAt: Date.now() });

                const withdrawRecord = JSON.stringify({
                  date: Date.now(),
                  amountUsdt: withdrawAmountNet.toFixed(2),
                  feeUsdt: OXAPAY_WITHDRAW_FEE_USDT.toFixed(2),
                  amountCrypto: amountCrypto.toFixed(dec),
                  currency: withdrawCurrency,
                  network: withdrawNetwork,
                  address: withdrawAddress,
                });
                await kv.lpush(`wallet:withdrawals:${chatId}`, withdrawRecord);
                await kv.ltrim(`wallet:withdrawals:${chatId}`, 0, 49);

                await clearState(chatId);
                await sendMessage(token, chatId,
                  `✅ *Retrait effectué !*\n\n` +
                  `💸 Frais OxaPay : *${OXAPAY_WITHDRAW_FEE_USDT.toFixed(2)} USDT*\n` +
                  `✅ *${withdrawAmountNet.toFixed(2)} USDT* → *${amountCrypto.toFixed(dec)} ${withdrawCurrency}* envoyés sur :\n` +
                  `\`${withdrawAddress}\`\n\n` +
                  `Réseau : ${withdrawNetwork}\n\n` +
                  `💳 Nouveau solde wallet : *${Math.max(0, (parseFloat((await kv.hgetall(`wallet:${chatId}`))?.balance || 0))).toFixed(2)} USDT*`,
                  { inline_keyboard: [[{ text: "💳 Mon wallet", callback_data: "wallet_menu" }]] }
                );
              } else {
                await clearState(chatId);
                await sendMessage(token, chatId,
                  `❌ Payout échoué _(code OxaPay : ${payoutRes?.result ?? "N/A"})_.\n` +
                  `Vérifiez l'adresse et le réseau, puis réessayez avec /wallet.`,
                  { inline_keyboard: [[{ text: "💳 Mon wallet", callback_data: "wallet_menu" }]] }
                );
              }
            } catch (e) {
              console.error("Payout error:", e);
              await clearState(chatId);
              await sendMessage(token, chatId,
                "❌ Erreur lors du payout. Réessayez plus tard.",
                { inline_keyboard: [[{ text: "💳 Mon wallet", callback_data: "wallet_menu" }]] }
              );
            }
          }
        }
      } else if (data === "withdraw_confirm_no") {
        await answerCbq(token, cbq.id);
        await clearState(chatId);
        await showWallet(token, chatId, msgId);

      // ── Calendar / time-picker callbacks ──────────────────────────────────
      } else if (data === "cal_noop") {
        await answerCbq(token, cbq.id);

      } else if (data.startsWith("cal_nav_")) {
        // Navigate calendar: cal_nav_YYYY_MM
        await answerCbq(token, cbq.id);
        const parts = data.split("_"); // ["cal","nav","YYYY","MM"]
        const navYear  = parseInt(parts[2], 10);
        const navMonth = parseInt(parts[3], 10);
        if (isNaN(navYear) || isNaN(navMonth)) return res.status(200).end();
        const state = await getState(chatId);
        if (!state || (state.step !== "pick_date" && state.step !== "pick_datetime")) {
          await sendMessage(token, chatId, "❌ Session expirée. Recommencez.", BACK_KB);
          return res.status(200).end();
        }
        const pkg = getPkg(state);
        const sessionNum = (state.dates?.length || 0) + 1;
        await setState(chatId, { ...state, step: "pick_date", calYear: navYear, calMonth: navMonth });
        await showCalendar(token, chatId, msgId, navYear, navMonth, sessionNum, pkg.sessions);

      } else if (data.startsWith("cal_day_")) {
        // Day selected: cal_day_YYYY_MM_DD
        await answerCbq(token, cbq.id);
        const parts = data.split("_"); // ["cal","day","YYYY","MM","DD"]
        const selYear  = parseInt(parts[2], 10);
        const selMonth = parseInt(parts[3], 10);
        const selDay   = parseInt(parts[4], 10);
        if (isNaN(selYear) || isNaN(selMonth) || isNaN(selDay)) return res.status(200).end();
        const state = await getState(chatId);
        if (!state || state.step !== "pick_date") {
          await sendMessage(token, chatId, "❌ Session expirée. Recommencez.", BACK_KB);
          return res.status(200).end();
        }
        const dd  = String(selDay).padStart(2, "0");
        const mm  = String(selMonth).padStart(2, "0");
        const dateStr = `${dd}/${mm}/${selYear}`;
        const ts = parseDateParis(dateStr);
        if (!ts) { await answerCbq(token, cbq.id, "Date invalide."); return res.status(200).end(); }
        const pkg = getPkg(state);
        const sessionNum = (state.dates?.length || 0) + 1;
        await setState(chatId, {
          ...state,
          step: "pick_time",
          pendingDate: { ts, dateStr },
        });
        await showTimePicker(token, chatId, msgId, dateStr, sessionNum, pkg.sessions);

      } else if (data.startsWith("cal_time_")) {
        // Time selected: cal_time_HH_MM
        await answerCbq(token, cbq.id);
        const parts = data.split("_"); // ["cal","time","HH","MM"]
        const startTime = `${parts[2]}:${parts[3]}`;
        const state = await getState(chatId);
        if (!state || state.step !== "pick_time" || !state.pendingDate) {
          await sendMessage(token, chatId, "❌ Session expirée. Recommencez.", BACK_KB);
          return res.status(200).end();
        }
        const endTime = addMinutes(startTime, SESSION_DURATION_MIN);
        if (!endTime) {
          await answerCbq(token, cbq.id, `Cette heure ferait dépasser minuit. Choisissez une heure plus tôt.`);
          return res.status(200).end();
        }
        const { ts, dateStr } = state.pendingDate;
        const slot = { str: dateStr, ts, start: startTime, end: endTime };
        const updatedDates = [...(state.dates || []), slot];
        const pkg = getPkg(state);
        const sessionNumber = updatedDates.length;

        if (updatedDates.length < pkg.sessions) {
          const nextSession = updatedDates.length + 1;
          const nowNav = new Date();
          const calYear  = nowNav.getFullYear();
          const calMonth = nowNav.getMonth() + 1;
          const recap = updatedDates
            .map((d, i) => `  ✅ Séance ${i + 1} : *${d.str}* ${d.start}–${d.end}`)
            .join("\n");
          await setState(chatId, {
            ...state,
            step: "pick_date",
            dates: updatedDates,
            pendingDate: null,
            calYear,
            calMonth,
          });
          await showCalendar(token, chatId, msgId, calYear, calMonth, nextSession, pkg.sessions, recap);
        } else {
          // All slots collected
          if (state.pkg === "promo" && state.promoData?.isFree) {
            await setState(chatId, { ...state, dates: updatedDates, pendingDate: null });
            await handleFreeBooking(token, chatId, pkg, { ...state, dates: updatedDates }, updatedDates);
          } else {
            const promoInfo = state.pkg === "promo"
              ? {
                  promo: state.promo,
                  promoData: state.promoData,
                  fromName: state.fromName,
                  referralCode: state.referralCode,
                  referralOwnerChatId: state.referralOwnerChatId,
                }
              : null;
            await editMessage(token, chatId, msgId,
              `✅ Séance ${sessionNumber} : *${dateStr}* de *${startTime}* à *${endTime}*\n\nPréparation du paiement…`,
              null
            );
            await createAndSendInvoice(token, chatId, null, pkg, state.pkg, updatedDates, promoInfo);
          }
        }

      } else if (data === "cal_back") {
        // Back from time picker to calendar
        await answerCbq(token, cbq.id);
        const state = await getState(chatId);
        if (!state || state.step !== "pick_time") {
          await sendMessage(token, chatId, "❌ Session expirée. Recommencez.", BACK_KB);
          return res.status(200).end();
        }
        const pkg = getPkg(state);
        const sessionNum = (state.dates?.length || 0) + 1;
        const calYear  = state.calYear  || new Date().getFullYear();
        const calMonth = state.calMonth || (new Date().getMonth() + 1);
        const recap = (state.dates?.length || 0) > 0
          ? state.dates.map((d, i) => `  ✅ Séance ${i + 1} : *${d.str}* ${d.start}–${d.end}`).join("\n")
          : null;
        await setState(chatId, { ...state, step: "pick_date", pendingDate: null });
        await showCalendar(token, chatId, msgId, calYear, calMonth, sessionNum, pkg.sessions, recap);

      } else {
        await answerCbq(token, cbq.id, "Action inconnue.");
      }
    } catch (err) {
      console.error("Payment bot callback error:", err);
      await answerCbq(token, cbq.id, "❌ Erreur interne.");
    }

    return res.status(200).end();
  }

  // ── Regular messages ────────────────────────────────────────────────────
  const message = update.message || update.edited_message;
  if (!message || !message.text) return res.status(200).end();

  const chatId   = message.chat.id;
  const text     = message.text.trim();
  const fromName = message.from?.first_name || message.from?.username || `Client${chatId}`;
  const command  = text.split(/\s+/)[0].replace(/@\S+$/, "").toLowerCase();

  try {
    if (command === "/start" || command === "/help") {
      await clearState(chatId);
      await showWelcome(token, chatId, null);
      return res.status(200).end();
    }

    if (command === "/exit") {
      await clearState(chatId);
      await showWelcome(token, chatId, null);
      return res.status(200).end();
    }

    if (command === "/reserver" || command === "/menu") {
      await clearState(chatId);
      await showPackageMenu(token, chatId, null);
      return res.status(200).end();
    }

    if (command === "/wallet" || command === "/parrainage") {
      await clearState(chatId);
      await showWallet(token, chatId, null);
      return res.status(200).end();
    }

    // If the user is in a date/time collection step, treat the message accordingly
    const state = await getState(chatId);
    if (state?.step === "enter_promo") {
      // Validate the entered promo code
      const codeInput = text.trim().toUpperCase();

      // ── Referral code branch ─────────────────────────────────────────────
      if (codeInput.startsWith("REF-")) {
        const ownerChatId = await kv.get(`referral:code:${codeInput}`);
        if (!ownerChatId) {
          await sendMessage(token, chatId,
            `❌ Code de parrainage invalide.`,
            { inline_keyboard: [[{ text: "🔙 Retour au menu", callback_data: "main_menu" }]] }
          );
          return res.status(200).end();
        }
        if (String(ownerChatId) === String(chatId)) {
          await sendMessage(token, chatId,
            "❌ Vous ne pouvez pas utiliser votre propre code de parrainage.",
            { inline_keyboard: [[{ text: "🔙 Retour au menu", callback_data: "main_menu" }]] }
          );
          return res.status(200).end();
        }
        const [alreadyUsed, existingKey] = await Promise.all([
          kv.get(`referral:used:${chatId}`),
          kv.get(userKeyRef(chatId)),
        ]);
        if (alreadyUsed || existingKey) {
          await sendMessage(token, chatId,
            "❌ Le code de parrainage est réservé aux nouveaux clients (1ère séance uniquement).",
            { inline_keyboard: [[{ text: "🔙 Retour au menu", callback_data: "main_menu" }]] }
          );
          return res.status(200).end();
        }

        const discountPct   = Number(process.env.REFERRAL_DISCOUNT_PCT || 10);
        const priceOriginal = PRICE_PER_SESSION; // 1 séance — 10 USDT
        const priceDiscounted = Math.round(priceOriginal * (1 - discountPct / 100) * 100) / 100;
        const promoData = {
          label: `1 séance (parrainage ${codeInput}, -${discountPct}%)`,
          sessions: 1,
          price: priceDiscounted,
          isFree: false,
        };

        const fromNameState = state.fromName || fromName;
        const nowRef = new Date();
        await setState(chatId, {
          step: "pick_date",
          pkg: "promo",
          dates: [],
          promoData,
          promo: null,
          referralCode: codeInput,
          referralOwnerChatId: String(ownerChatId),
          fromName: fromNameState,
          calYear: nowRef.getFullYear(),
          calMonth: nowRef.getMonth() + 1,
        });

        await sendMessage(token, chatId,
          `✅ *Code de parrainage validé !* \`${codeInput}\`\n\n` +
          `🎁 Réduction parrainage : *${discountPct}%* — Prix : *${priceDiscounted} USDT* _(au lieu de ${priceOriginal} USDT)_\n` +
          `📦 Séances incluses : *1*`
        );
        await showCalendar(token, chatId, null, nowRef.getFullYear(), nowRef.getMonth() + 1, 1, 1);
        return res.status(200).end();
      }

      // ── Admin promo code branch ──────────────────────────────────────────
      const promoIds = (await kv.get("promo:ids")) || [];
      const promoList = (await Promise.all(promoIds.map((id) => kv.get(`promo:${id}`)))).filter(Boolean);
      const promo = promoList.find((p) => p.code === codeInput);

      if (!promo) {
        await sendMessage(token, chatId,
          `❌ Code promo \`${codeInput}\` invalide ou inexistant.`,
          {
            inline_keyboard: [
              [{ text: "🔙 Retour au menu", callback_data: "main_menu" }],
            ],
          }
        );
        return res.status(200).end();
      }

      if (promo.used) {
        await sendMessage(token, chatId,
          "❌ Ce code promo a déjà été utilisé.",
          {
            inline_keyboard: [
              [{ text: "🔙 Retour au menu", callback_data: "main_menu" }],
            ],
          }
        );
        return res.status(200).end();
      }

      const isFree = promo.discount === 100;
      const priceOriginal = promo.sessions * 10;
      const priceDiscounted = Math.round(priceOriginal * (1 - promo.discount / 100) * 100) / 100;
      const promoData = {
        label: `${promo.sessions} séance${promo.sessions > 1 ? "s" : ""} (code: ${promo.code}, -${promo.discount}%)`,
        sessions: promo.sessions,
        price: priceDiscounted,
        isFree,
      };

      const fromNameState = state.fromName || fromName;
      const nowPromo = new Date();
      await setState(chatId, {
        step: "pick_date",
        pkg: "promo",
        dates: [],
        promoData,
        promo: { id: promo.id, code: promo.code, sessions: promo.sessions, discount: promo.discount },
        fromName: fromNameState,
        calYear: nowPromo.getFullYear(),
        calMonth: nowPromo.getMonth() + 1,
      });

      const discountLine = isFree
        ? `🎁 Réduction : *100% — GRATUIT*`
        : `🎁 Réduction : *${promo.discount}%* — Prix : *${priceDiscounted} USDT* _(au lieu de ${priceOriginal} USDT)_`;

      await sendMessage(token, chatId,
        `✅ *Code promo validé !* \`${promo.code}\`\n\n` +
        `${discountLine}\n` +
        `📦 Séances incluses : *${promo.sessions}*`
      );
      await showCalendar(token, chatId, null, nowPromo.getFullYear(), nowPromo.getMonth() + 1, 1, promo.sessions);
      return res.status(200).end();
    }
    if (state?.step === "set_prompt") {
      // Save the typed text as the custom prompt for the user's key
      const userRef = await kv.get(userKeyRef(chatId));
      if (!userRef) {
        await clearState(chatId);
        await sendMessage(token, chatId, "❌ Aucune clé associée. Prompt non enregistré.");
        await showWelcome(token, chatId, null);
      } else {
        const keyData = await kv.get(`key:${userRef.keyId}`);
        if (!keyData) {
          await clearState(chatId);
          await sendMessage(token, chatId, "❌ Votre clé n'est plus disponible.");
          await showWelcome(token, chatId, null);
        } else {
          keyData.customPrompt = text;
          await kv.set(`key:${keyData.id}`, keyData);
          await clearState(chatId);
          await sendMessage(
            token, chatId,
            `✅ *Prompt personnalisé enregistré !*\n\n_${text}_\n\n` +
            `Ce prompt sera appliqué lors de vos prochaines séances.\n` +
            `Si vous changez d'avis, vous pouvez le modifier à tout moment depuis le menu principal.`,
            {
              inline_keyboard: [
                [{ text: "🔑 Afficher ma clé",  callback_data: "show_key"  }],
                [{ text: "🔙 Retour au menu",   callback_data: "main_menu" }],
              ],
            }
          );
        }
      }
      return res.status(200).end();
    }
    if (state?.step === "pick_datetime") {
      await handleDateTimeInput(token, chatId, text);
      return res.status(200).end();
    }

    // ── Withdrawal flow text steps ────────────────────────────────────────
    if (state?.step === "withdraw_address") {
      const address = text.trim();
      if (!address || address.length < 10) {
        await sendMessage(token, chatId, "❌ Adresse invalide. Vérifiez et réessayez.",
          { inline_keyboard: [[{ text: "❌ Annuler", callback_data: "wallet_menu" }]] });
        return res.status(200).end();
      }

      // Get current balance (in USDT)
      const wallet = await kv.hgetall(`wallet:${chatId}`);
      const amountUsdt = parseFloat(wallet?.balance || 0);
      if (amountUsdt <= OXAPAY_WITHDRAW_FEE_USDT) {
        await clearState(chatId);
        await sendMessage(token, chatId, `❌ Solde insuffisant (frais de retrait : ${OXAPAY_WITHDRAW_FEE_USDT.toFixed(2)} USDT).`,
          { inline_keyboard: [[{ text: "🔙 Retour au menu", callback_data: "main_menu" }]] });
        return res.status(200).end();
      }

      const amountNet = parseFloat((amountUsdt - OXAPAY_WITHDRAW_FEE_USDT).toFixed(2));

      // Estimate amount in target crypto
      const dec = withdrawDecimals(state.withdrawCurrency);
      const payoutKey = process.env.OXAPAY_PAYOUT_KEY;
      let amountCryptoStr;
      if (state.withdrawCurrency === "USDT") {
        amountCryptoStr = amountNet.toFixed(dec);
      } else {
        amountCryptoStr = "N/A";
        try {
          const rateData = await oxaPayoutPost("exchangeRate", {
            key: payoutKey,
            fromCurrency: "USDT",
            toCurrency: state.withdrawCurrency,
          });
          if (rateData?.result === 100 && rateData.price) {
            const amountCrypto = amountNet / parseFloat(rateData.price);
            amountCryptoStr = amountCrypto.toFixed(dec);
          }
        } catch (e) {
          console.error("Exchange rate error:", e);
        }
      }

      await setState(chatId, {
        ...state,
        step: "withdraw_confirm",
        withdrawAddress: address,
        withdrawAmountUsdt: amountUsdt,
        withdrawAmountNet: amountNet,
        withdrawAmountCrypto: amountCryptoStr,
      });

      await sendMessage(token, chatId,
        `📋 *Récapitulatif du retrait*\n\n` +
        `💵 Solde : *${amountUsdt.toFixed(2)} USDT*\n` +
        `💸 Frais de retrait OxaPay : *-${OXAPAY_WITHDRAW_FEE_USDT.toFixed(2)} USDT*\n` +
        `✅ Montant net : *${amountNet.toFixed(2)} USDT*\n` +
        `💱 Devise : *${state.withdrawCurrency}*\n` +
        `🌐 Réseau : *${state.withdrawNetwork}*\n` +
        `📬 Adresse : \`${address}\`\n` +
        `≈ Montant estimé : *${amountCryptoStr} ${state.withdrawCurrency}*\n\n` +
        `⚠️ Vérifiez bien l'adresse avant de confirmer.`,
        {
          inline_keyboard: [
            [
              { text: "✅ Confirmer",  callback_data: "withdraw_confirm_yes" },
              { text: "❌ Annuler",    callback_data: "withdraw_confirm_no"  },
            ],
          ],
        }
      );
      return res.status(200).end();
    }

    // Unknown input
    await sendMessage(
      token, chatId,
      "❓ Commande non reconnue.\n\n" +
      "Tapez /reserver pour réserver une séance ou /start pour l'accueil."
    );
  } catch (err) {
    console.error("Payment bot error:", err);
    await sendMessage(token, chatId, "❌ Erreur interne. Veuillez réessayer.");
  }

  return res.status(200).end();
};

/**
 * Not Another Ai — Creem.io Webhook Verifier & Entitlement Sync Handler
 * Zero-dependency Web Crypto (Cloudflare Workers compatible).
 *
 * Route:
 *   POST /api/webhooks/creem
 *
 * Security:
 *   - Verifies `creem-signature` header (HMAC-SHA256 hex of raw request body using CREEM_WEBHOOK_SECRET).
 *   - Constant-time signature comparison.
 *   - Idempotent D1 logging in `paddle_webhook_events` / `billing_entitlements` (reuses shared D1 billing schema).
 *   - Automatic entitlement deactivation on `refund.created` / `dispute.created` / `subscription.expired` / `subscription.canceled`.
 */

const PRODUCT_MAP = {
  prod_5n79pTPxDBitcE27syrGo6: { app: "wayfare", plan: "trip_60d", kind: "pass" },
  prod_6IrqR8ZT5kQW45YbFmHe1A: { app: "wayfare", plan: "monthly_pro", kind: "subscription" },
  prod_68Wmazx21jekADYfWgCF0z: { app: "wayfare", plan: "annual_pro", kind: "subscription" },
  prod_6yWYkt2KGkwA82EQ9fBXCx: { app: "secondlook", plan: "credits_5pack", kind: "credits", credits: 5 }
};

function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyCreemSignature(rawBody, signatureHeader, secret) {
  if (!rawBody || !signatureHeader || !secret) return false;
  const sigHex = String(signatureHeader).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sigHex)) return false;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(rawBody));
  const computedHex = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return timingSafeEqualHex(computedHex, sigHex);
}

export function classifyCreemEvent(event) {
  const eventType = String(event?.eventType || event?.type || "").toLowerCase();
  const obj = event?.object || event?.data || {};
  const productId = obj?.product?.id || obj?.product_id || "";
  const mapped = PRODUCT_MAP[productId] || { app: "unknown", plan: productId || "unknown", kind: "unknown" };
  const email = (obj?.customer?.email || obj?.customer_email || "").trim().toLowerCase();
  const orderId = obj?.order?.id || obj?.id || "";

  let action = "ignored";
  if (eventType === "checkout.completed" || eventType === "subscription.active" || eventType === "subscription.paid") {
    action = "grant_or_activate";
  } else if (eventType === "refund.created" || eventType === "dispute.created") {
    action = "revoke_refund_or_dispute";
  } else if (eventType === "subscription.canceled" || eventType === "subscription.expired" || eventType === "subscription.paused") {
    action = "deactivate_subscription";
  }

  return {
    eventId: String(event?.id || `${eventType}:${orderId}:${Date.now()}`),
    eventType,
    action,
    productId,
    app: mapped.app,
    plan: mapped.plan,
    credits: mapped.credits || 0,
    email,
    orderId
  };
}

export async function handleCreemWebhookRequest(request, env) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });
  }

  const secret = env.CREEM_WEBHOOK_SECRET;
  if (!secret) {
    return new Response(JSON.stringify({ error: "CREEM_WEBHOOK_SECRET not configured" }), {
      status: 503,
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });
  }

  const rawBody = await request.text();
  if (rawBody.length > 512 * 1024) {
    return new Response(JSON.stringify({ error: "Payload too large" }), {
      status: 413,
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });
  }

  const sig = request.headers.get("creem-signature") || "";
  const valid = await verifyCreemSignature(rawBody, sig, secret);
  if (!valid) {
    return new Response(JSON.stringify({ error: "Invalid signature" }), {
      status: 401,
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });
  }

  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });
  }

  const info = classifyCreemEvent(parsed);
  const db = env.BILLING_DB || env.COMMENTS_DB;

  if (db) {
    try {
      await db.prepare(
        `CREATE TABLE IF NOT EXISTS creem_webhook_events (
          event_id TEXT PRIMARY KEY,
          event_type TEXT NOT NULL,
          action TEXT NOT NULL,
          product_id TEXT,
          app TEXT,
          plan TEXT,
          email TEXT,
          order_id TEXT,
          received_at TEXT NOT NULL
        )`
      ).run();

      const existing = await db.prepare("SELECT event_id FROM creem_webhook_events WHERE event_id = ?").bind(info.eventId).first();
      if (existing) {
        return new Response(JSON.stringify({ ok: true, duplicate: true, eventId: info.eventId }), {
          status: 200,
          headers: { "Content-Type": "application/json; charset=utf-8" }
        });
      }

      await db.prepare(
        `INSERT INTO creem_webhook_events (event_id, event_type, action, product_id, app, plan, email, order_id, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        info.eventId,
        info.eventType,
        info.action,
        info.productId,
        info.app,
        info.plan,
        info.email,
        info.orderId,
        new Date().toISOString()
      ).run();

      if (info.email && info.app !== "unknown" && info.action !== "ignored") {
        await db.prepare(
          `CREATE TABLE IF NOT EXISTS creem_entitlements (
            email TEXT NOT NULL,
            app TEXT NOT NULL,
            plan TEXT NOT NULL,
            status TEXT NOT NULL,
            credits_granted INTEGER NOT NULL DEFAULT 0,
            last_order_id TEXT,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (email, app)
          )`
        ).run();

        const status =
          info.action === "grant_or_activate"
            ? "active"
            : info.action === "revoke_refund_or_dispute"
            ? "revoked_refund"
            : "canceled";

        const creditsToAdd = info.action === "grant_or_activate" ? info.credits : 0;

        await db.prepare(
          `INSERT INTO creem_entitlements (email, app, plan, status, credits_granted, last_order_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(email, app) DO UPDATE SET
             plan = excluded.plan,
             status = excluded.status,
             credits_granted = CASE
               WHEN excluded.status = 'revoked_refund' THEN 0
               ELSE creem_entitlements.credits_granted + excluded.credits_granted
             END,
             last_order_id = excluded.last_order_id,
             updated_at = excluded.updated_at`
        ).bind(
          info.email,
          info.app,
          info.plan,
          status,
          creditsToAdd,
          info.orderId,
          new Date().toISOString()
        ).run();
      }
    } catch (err) {
      console.error("[creem-webhook] D1 log error:", err?.message || err);
    }
  }

  return new Response(JSON.stringify({ ok: true, ...info }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
}

export async function handleEntitlementsLookup(request, env) {
  if (request.method !== "GET") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405 });
  }
  const auth = request.headers.get("authorization") || "";
  const expected = env.CREEM_WEBHOOK_SECRET ? `Bearer ${env.CREEM_WEBHOOK_SECRET}` : "";
  if (!expected || !timingSafeEqualHex(
    Array.from(new TextEncoder().encode(auth)).map((b) => b.toString(16).padStart(2, "0")).join(""),
    Array.from(new TextEncoder().encode(expected)).map((b) => b.toString(16).padStart(2, "0")).join("")
  )) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
  }

  const url = new URL(request.url);
  const email = (url.searchParams.get("email") || "").trim().toLowerCase();
  const app = (url.searchParams.get("app") || "").trim().toLowerCase();
  if (!email) {
    return new Response(JSON.stringify({ error: "email required" }), { status: 400 });
  }

  const db = env.BILLING_DB || env.COMMENTS_DB;
  if (!db) {
    return new Response(JSON.stringify({ error: "Database unavailable" }), { status: 503 });
  }

  const rows = app
    ? await db.prepare("SELECT * FROM creem_entitlements WHERE email = ? AND app = ?").bind(email, app).all()
    : await db.prepare("SELECT * FROM creem_entitlements WHERE email = ?").bind(email).all();

  return new Response(JSON.stringify({ ok: true, entitlements: rows?.results || [] }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
}

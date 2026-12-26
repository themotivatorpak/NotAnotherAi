/**
 * Shared Paddle Billing Webhook Verifier, Refund Clawback & Entitlement Handler
 *
 * Runtime-agnostic Web Crypto implementation: works identically in Cloudflare Workers
 * and Node.js 20/22+ (Firebase Cloud Functions v2).
 *
 * Required Secret:
 *   env.PADDLE_WEBHOOK_SECRET (from Paddle Dashboard -> Developer Tools -> Notifications)
 * Optional D1 Binding (Cloudflare Worker):
 *   env.BILLING_DB (falls back to env.COMMENTS_DB so studio can share one free D1 DB)
 */

const MAX_WEBHOOK_BYTES = 262144; // 256 KB ceiling against unbounded payload buffering
const DEFAULT_MAX_AGE_SEC = 300;  // 5-minute replay-attack window

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function hexToBytes(hex) {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Timing-safe HMAC-SHA256 verification of Paddle Billing `Paddle-Signature` header.
 * Header format: `ts=1671552777;h1=eb4d0dc8853...` (supports multiple `h1=` during rotation).
 */
export async function verifyPaddleSignature(
  rawBodyText,
  signatureHeader,
  webhookSecret,
  maxAgeSeconds = DEFAULT_MAX_AGE_SEC,
  nowUnixSec = Math.floor(Date.now() / 1000)
) {
  if (!webhookSecret || !signatureHeader || typeof rawBodyText !== "string") {
    return { valid: false, reason: "missing_secret_or_signature" };
  }

  let ts = null;
  const signatures = [];
  for (const part of signatureHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === "ts") ts = val;
    else if (key === "h1" && val) signatures.push(val);
  }

  if (!ts || !/^\d+$/.test(ts) || signatures.length === 0) {
    return { valid: false, reason: "malformed_signature_header" };
  }

  const tsNum = Number(ts);
  if (maxAgeSeconds > 0 && Math.abs(nowUnixSec - tsNum) > maxAgeSeconds) {
    return { valid: false, reason: "timestamp_outside_replay_window" };
  }

  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(webhookSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const signedPayload = enc.encode(`${ts}:${rawBodyText}`);
  for (const h1Hex of signatures) {
    const sigBytes = hexToBytes(h1Hex);
    if (!sigBytes) continue;
    // Web Crypto subtle.verify performs constant-time HMAC comparison
    const matched = await crypto.subtle.verify("HMAC", cryptoKey, sigBytes, signedPayload);
    if (matched) {
      return { valid: true, timestamp: tsNum };
    }
  }

  return { valid: false, reason: "hmac_mismatch" };
}

/**
 * Normalizes a verified Paddle Billing v2 event into a clean studio action:
 *   - 'grant'          : transaction.completed, subscription.activated, subscription.resumed, subscription.updated (active/trialing)
 *   - 'revoke_refund'  : approved refund or chargeback adjustment -> immediate quota/tier clawback + abuse counter
 *   - 'cancel_or_hold' : subscription.canceled, subscription.past_due, subscription.paused
 *   - 'ignore'         : informational events
 */
export function classifyPaddleLifecycleEvent(payload) {
  const eventId = String(payload?.event_id || "");
  const eventType = String(payload?.event_type || "");
  const occurredAt = String(payload?.occurred_at || new Date().toISOString());
  const data = payload?.data || {};
  const custom = data?.custom_data || {};

  const app = String(custom.app || "studio").toLowerCase().slice(0, 40);
  const plan = String(custom.plan || custom.sku || "pro").toLowerCase().slice(0, 60);
  const uid = String(custom.uid || "").trim().slice(0, 128);
  const policyVersion = String(custom.policyVersion || "").slice(0, 40) || null;
  const tosAcceptedAt = String(custom.tosAcceptedAt || "").slice(0, 40) || null;
  const immediateDeliveryConsentAt = String(custom.immediateDeliveryConsentAt || "").slice(0, 40) || null;

  const customerEmail = String(
    data?.customer?.email || custom.email || ""
  ).trim().toLowerCase().slice(0, 160);

  const customerId = data?.customer_id ? String(data.customer_id) : null;
  const subscriptionId = data?.subscription_id
    ? String(data.subscription_id)
    : eventType.startsWith("subscription.") && data?.id
      ? String(data.id)
      : null;
  const transactionId = data?.transaction_id
    ? String(data.transaction_id)
    : eventType.startsWith("transaction.") && data?.id
      ? String(data.id)
      : null;

  const periodEndsAt =
    data?.current_billing_period?.ends_at ||
    data?.scheduled_change?.effective_at ||
    null;

  // 1. Refund / Chargeback Clawback (Paddle Adjustments API)
  if (eventType === "adjustment.updated" || eventType === "adjustment.created") {
    const action = String(data?.action || "").toLowerCase();
    const status = String(data?.status || "").toLowerCase();
    const isChargeback = action === "chargeback";
    const isApprovedRefund = action === "refund" && (status === "approved" || eventType === "adjustment.updated");
    if (isChargeback || isApprovedRefund) {
      return {
        directive: "revoke_refund",
        isChargeback,
        eventId,
        eventType,
        occurredAt,
        app,
        plan: "free",
        uid,
        customerEmail,
        customerId,
        subscriptionId,
        transactionId
      };
    }
    return { directive: "ignore", eventId, eventType, occurredAt, app };
  }

  // 2. Grant / Renew Entitlements
  if (
    eventType === "transaction.completed" ||
    eventType === "subscription.activated" ||
    eventType === "subscription.resumed" ||
    (eventType === "subscription.updated" && ["active", "trialing"].includes(String(data?.status || "").toLowerCase()))
  ) {
    return {
      directive: "grant",
      eventId,
      eventType,
      occurredAt,
      app,
      plan,
      uid,
      customerEmail,
      customerId,
      subscriptionId,
      transactionId,
      policyVersion,
      tosAcceptedAt,
      immediateDeliveryConsentAt,
      periodEndsAt
    };
  }

  // 3. Cancellations / Past-Due Holds
  if (
    eventType === "subscription.canceled" ||
    eventType === "subscription.past_due" ||
    eventType === "subscription.paused" ||
    (eventType === "subscription.updated" && ["canceled", "past_due", "paused"].includes(String(data?.status || "").toLowerCase()))
  ) {
    const nextStatus = eventType.includes("past_due") ? "past_due" : "canceled";
    return {
      directive: "cancel_or_hold",
      nextStatus,
      eventId,
      eventType,
      occurredAt,
      app,
      plan: "free",
      uid,
      customerEmail,
      customerId,
      subscriptionId,
      transactionId,
      periodEndsAt
    };
  }

  return { directive: "ignore", eventId, eventType, occurredAt, app };
}

/**
 * Cloudflare Worker Route Handler for `POST /api/webhooks/paddle`
 */
export async function handlePaddleWebhookRequest(request, env) {
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const secret = env.PADDLE_WEBHOOK_SECRET;
  if (!secret) {
    return json({ error: "Paddle webhook secret not configured yet" }, 503);
  }

  const contentLen = Number(request.headers.get("Content-Length") || "0");
  if (contentLen > MAX_WEBHOOK_BYTES) {
    return json({ error: "Payload too large" }, 413);
  }

  const rawBody = await request.text();
  if (rawBody.length > MAX_WEBHOOK_BYTES) {
    return json({ error: "Payload too large" }, 413);
  }

  const sigHeader = request.headers.get("Paddle-Signature") || "";
  const verified = await verifyPaddleSignature(rawBody, sigHeader, secret);
  if (!verified.valid) {
    console.warn(JSON.stringify({
      event: "paddle_webhook_rejected",
      reason: verified.reason
    }));
    return json({ error: "Invalid Paddle signature", reason: verified.reason }, 401);
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = classifyPaddleLifecycleEvent(payload);
  const db = env.BILLING_DB || env.COMMENTS_DB || null;

  console.log(JSON.stringify({
    event: "paddle_webhook_verified",
    event_id: parsed.eventId,
    event_type: parsed.eventType,
    directive: parsed.directive,
    app: parsed.app
  }));

  if (!db) {
    // Verified cleanly; D1 persistence optional until schema is applied
    return json({ ok: true, persisted: false, directive: parsed.directive, event_type: parsed.eventType });
  }

  // Idempotency check: skip duplicate webhook deliveries safely
  if (parsed.eventId) {
    const existing = await db.prepare(
      `SELECT event_id FROM paddle_webhook_events WHERE event_id = ?1`
    ).bind(parsed.eventId).first();

    if (existing) {
      return json({ ok: true, duplicate: true, event_id: parsed.eventId });
    }

    await db.prepare(
      `INSERT INTO paddle_webhook_events
        (event_id, event_type, occurred_at, app, customer_email, transaction_id, subscription_id)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
    ).bind(
      parsed.eventId,
      parsed.eventType,
      parsed.occurredAt,
      parsed.app || null,
      parsed.customerEmail || null,
      parsed.transactionId || null,
      parsed.subscriptionId || null
    ).run();
  }

  if (parsed.directive === "grant") {
    await db.prepare(
      `INSERT INTO paddle_entitlements
        (app, user_uid, customer_email, paddle_customer_id, paddle_subscription_id, paddle_transaction_id,
         plan, status, policy_version, tos_accepted_at, immediate_delivery_consent_at, period_ends_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'active', ?8, ?9, ?10, ?11, datetime('now'))
       ON CONFLICT(app, customer_email, user_uid) DO UPDATE SET
         paddle_customer_id = COALESCE(excluded.paddle_customer_id, paddle_entitlements.paddle_customer_id),
         paddle_subscription_id = COALESCE(excluded.paddle_subscription_id, paddle_entitlements.paddle_subscription_id),
         paddle_transaction_id = COALESCE(excluded.paddle_transaction_id, paddle_entitlements.paddle_transaction_id),
         plan = CASE WHEN paddle_entitlements.refund_abuse_blocked = 1 THEN 'free' ELSE excluded.plan END,
         status = CASE WHEN paddle_entitlements.refund_abuse_blocked = 1 THEN 'revoked_refund' ELSE 'active' END,
         policy_version = COALESCE(excluded.policy_version, paddle_entitlements.policy_version),
         tos_accepted_at = COALESCE(excluded.tos_accepted_at, paddle_entitlements.tos_accepted_at),
         immediate_delivery_consent_at = COALESCE(excluded.immediate_delivery_consent_at, paddle_entitlements.immediate_delivery_consent_at),
         period_ends_at = COALESCE(excluded.period_ends_at, paddle_entitlements.period_ends_at),
         updated_at = datetime('now')`
    ).bind(
      parsed.app,
      parsed.uid || "",
      parsed.customerEmail || "",
      parsed.customerId,
      parsed.subscriptionId,
      parsed.transactionId,
      parsed.plan,
      parsed.policyVersion,
      parsed.tosAcceptedAt,
      parsed.immediateDeliveryConsentAt,
      parsed.periodEndsAt
    ).run();
  } else if (parsed.directive === "revoke_refund") {
    // Immediate clawback on approved refund or chargeback + repeat-abuse block (chargeback or >= 2 refunds)
    await db.prepare(
      `UPDATE paddle_entitlements
       SET plan = 'free',
           status = 'revoked_refund',
           refund_count = refund_count + 1,
           refund_abuse_blocked = CASE WHEN ?1 = 1 OR (refund_count + 1) >= 2 THEN 1 ELSE refund_abuse_blocked END,
           updated_at = datetime('now')
       WHERE (paddle_transaction_id = ?2 AND ?2 IS NOT NULL)
          OR (paddle_subscription_id = ?3 AND ?3 IS NOT NULL)
          OR (paddle_customer_id = ?4 AND ?4 IS NOT NULL)`
    ).bind(
      parsed.isChargeback ? 1 : 0,
      parsed.transactionId,
      parsed.subscriptionId,
      parsed.customerId
    ).run();
  } else if (parsed.directive === "cancel_or_hold") {
    await db.prepare(
      `UPDATE paddle_entitlements
       SET status = ?1,
           period_ends_at = COALESCE(?2, period_ends_at),
           updated_at = datetime('now')
       WHERE (paddle_subscription_id = ?3 AND ?3 IS NOT NULL)
          OR (paddle_customer_id = ?4 AND ?4 IS NOT NULL)`
    ).bind(
      parsed.nextStatus,
      parsed.periodEndsAt,
      parsed.subscriptionId,
      parsed.customerId
    ).run();
  }

  return json({ ok: true, persisted: true, directive: parsed.directive, event_type: parsed.eventType });
}

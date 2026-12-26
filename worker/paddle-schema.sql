-- Cloudflare D1 (SQLite) Schema for Not Another AI Studio — Paddle Web Billing & Entitlements
-- Can run on existing D1 database (nai-blog-comments) at $0 cost or a dedicated BILLING_DB:
--   npx wrangler d1 execute nai-blog-comments --file=./worker/paddle-schema.sql

CREATE TABLE IF NOT EXISTS paddle_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  occurred_at TEXT NULL,
  app TEXT NULL,
  customer_email TEXT NULL,
  transaction_id TEXT NULL,
  subscription_id TEXT NULL,
  processed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS paddle_entitlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app TEXT NOT NULL,                        -- 'wayfare' | 'wayspeak' | 'fx_analyzer' | etc.
  user_uid TEXT NOT NULL DEFAULT '',        -- Firebase / App UID if signed in before checkout
  customer_email TEXT NOT NULL DEFAULT '',  -- Lowercased buyer email from Paddle
  paddle_customer_id TEXT NULL,
  paddle_subscription_id TEXT NULL,
  paddle_transaction_id TEXT NULL,
  plan TEXT NOT NULL DEFAULT 'free',        -- 'monthly_pro' | 'annual_pro' | 'trip_60d' | 'trip_7d' | 'global_14d' | etc.
  status TEXT NOT NULL DEFAULT 'active',    -- 'active' | 'canceled' | 'past_due' | 'revoked_refund'
  policy_version TEXT NULL,                 -- e.g. 'v1.5-2026-12-26' from pre-checkout clickwrap
  tos_accepted_at TEXT NULL,                -- ISO timestamp of unchecked-by-default TOS/Privacy/Refund clickwrap
  immediate_delivery_consent_at TEXT NULL,  -- ISO timestamp waiving 14-day withdrawal upon credit/pass consumption
  period_ends_at TEXT NULL,
  refund_count INTEGER NOT NULL DEFAULT 0,
  refund_abuse_blocked INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(app, customer_email, user_uid)
);

CREATE INDEX IF NOT EXISTS idx_paddle_ent_lookup
  ON paddle_entitlements (app, customer_email, user_uid, status);

CREATE INDEX IF NOT EXISTS idx_paddle_ent_sub
  ON paddle_entitlements (paddle_subscription_id);

CREATE INDEX IF NOT EXISTS idx_paddle_ent_txn
  ON paddle_entitlements (paddle_transaction_id);

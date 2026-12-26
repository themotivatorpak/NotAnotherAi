/**
 * Not Another AI Studio — Shared Paddle Billing & Pre-Checkout Clickwrap Gate
 *
 * Reusable across notanotherai.studio, Wayfare, WaySpeak, and future web apps.
 * Enforces:
 *   1. Unchecked-by-default Terms / Privacy / Refund Policy clickwrap agreement.
 *   2. Unchecked-by-default Immediate Digital Performance consent (waiving 14-day
 *      statutory change-of-mind withdrawal once digital credits/passes are used).
 *   3. Third-party trademarks & Paddle Merchant-of-Record disclosure.
 *   4. Injects policyVersion + ISO consent timestamps directly into Paddle customData
 *      so every Paddle transaction & webhook carries permanent audit proof.
 */
(function (global) {
  "use strict";

  const DEFAULT_CONFIG = {
    environment: "production", // "sandbox" | "production"
    clientToken: "", // Paste Paddle client-side token (live_... or test_...) once approved
    policyVersion: "v1.5-2026-12-26",
    urls: {
      tos: "https://notanotherai.studio/tos",
      privacy: "https://notanotherai.studio/privacy",
      refunds: "https://notanotherai.studio/tos#refunds"
    },
    prices: {
      wayfare_trip_60d: {
        app: "wayfare",
        appName: "Wayfare",
        plan: "trip_60d",
        label: "Wayfare — 60-Day Trip Pass",
        priceDisplay: "$9.99 one-time (60 days, non-renewing)",
        summary: "2 multi-city trips (up to 15 days, 3 cities), 100% ad-free, Offline Cache & Airplane Mode, AI planners/scanners, Group Expense Splitting & PDF exports.",
        immediateDigital: true,
        priceId: "", // Paste Paddle pri_... ID here
        fallbackUrl: "https://wayfare.notanotherai.studio"
      },
      wayfare_monthly_pro: {
        app: "wayfare",
        appName: "Wayfare",
        plan: "monthly_pro",
        label: "Wayfare — Monthly Pro",
        priceDisplay: "$3.99 first month intro, then $4.99/month",
        summary: "Auto-renewing monthly Pro access (1 multi-city trip/month up to 28 days & 3 cities, full offline & AI travel suite, cancel anytime).",
        immediateDigital: true,
        priceId: "",
        fallbackUrl: "https://wayfare.notanotherai.studio"
      },
      wayfare_annual_pro: {
        app: "wayfare",
        appName: "Wayfare",
        plan: "annual_pro",
        label: "Wayfare — Annual Pro",
        priceDisplay: "$39.99 first year intro, then $49.99/year",
        summary: "Best-value annual Pro subscription across international & multi-stop trips, full offline cache, AI scanners, and group expense splitting.",
        immediateDigital: true,
        priceId: "",
        fallbackUrl: "https://wayfare.notanotherai.studio"
      },
      wayspeak_trip_7d: {
        enabled: false, // Developer-only flag: set true when WaySpeak live billing launches
        app: "wayspeak",
        appName: "WaySpeak",
        plan: "trip_7d",
        label: "WaySpeak — 7-Day Trip Pass",
        priceDisplay: "$7.49 launch ($9.99 standard) · one-time",
        summary: "100 Live Voice Translation Minutes + 200 AI Menu & Sign Scans valid for 7 days, plus Offline Phrasebook & Face-to-Face 180° mode.",
        immediateDigital: true,
        priceId: "",
        fallbackUrl: "https://wayspeak.ai.studio"
      },
      wayspeak_global_14d: {
        enabled: false, // Developer-only flag: set true when WaySpeak live billing launches
        app: "wayspeak",
        appName: "WaySpeak",
        plan: "global_14d",
        label: "WaySpeak — 14-Day Global Pass",
        priceDisplay: "$11.99 launch ($14.99 standard) · one-time",
        summary: "220 Live Voice Translation Minutes + 350 AI Menu & Sign Scans valid for 14 days (daily velocity guardrails protect account quota).",
        immediateDigital: true,
        priceId: "",
        fallbackUrl: "https://wayspeak.ai.studio"
      },
      wayspeak_monthly_pro: {
        enabled: false, // Developer-only flag: set true when WaySpeak live billing launches
        app: "wayspeak",
        appName: "WaySpeak",
        plan: "monthly_pro",
        label: "WaySpeak — Monthly Pro",
        priceDisplay: "$14.99/mo launch ($19.99/mo standard)",
        summary: "Auto-renewing 300 Live Voice Minutes + 500 AI Menu & Sign Scans per month across 20 supported languages. Cancel anytime.",
        immediateDigital: true,
        priceId: "",
        fallbackUrl: "https://wayspeak.ai.studio"
      },
      fx_goat_monthly: {
        enabled: false, // Developer-only flag: set true when FX Analyzer exits beta
        app: "fx_analyzer",
        appName: "FX & Metals Chart Analyzer",
        plan: "goat",
        label: "FX & Metals Analyzer — Velocity Pro (GOAT Mode)",
        priceDisplay: "$19.00/month (Post-Beta)",
        summary: "Educational & analytical chart confluence overlays, TradingView webhook receiver, and isolated alerts. No financial advice or broker execution.",
        immediateDigital: true,
        priceId: "",
        fallbackUrl: "mailto:support@notanotherai.studio?subject=%5BFX%20Analyzer%5D%20Beta%20%26%20Launch%20Waitlist"
      },
      fx_bundle_monthly: {
        enabled: false, // Developer-only flag: set true when FX Analyzer exits beta
        app: "fx_analyzer",
        appName: "FX & Metals Chart Analyzer",
        plan: "bundle",
        label: "FX & Metals Analyzer — All-Access Bundle",
        priceDisplay: "$29.00/month (Post-Beta)",
        summary: "Unlocks Classic, Velocity Pro, Trade Desk (simulated paper blotter & replay), OrderFlow Lens, and TrendScreener modes.",
        immediateDigital: true,
        priceId: "",
        fallbackUrl: "mailto:support@notanotherai.studio?subject=%5BFX%20Analyzer%5D%20All-Access%20Waitlist"
      }
    }
  };

  function getConfig() {
    const custom = global.NAI_PADDLE_CONFIG || {};
    return {
      ...DEFAULT_CONFIG,
      ...custom,
      urls: { ...DEFAULT_CONFIG.urls, ...(custom.urls || {}) },
      prices: { ...DEFAULT_CONFIG.prices, ...(custom.prices || {}) }
    };
  }

  let paddleLoadPromise = null;
  let paddleInitializedToken = null;

  function ensurePaddleLoaded() {
    const cfg = getConfig();
    if (!cfg.clientToken) return Promise.resolve(false);
    if (global.Paddle && paddleInitializedToken === cfg.clientToken) {
      return Promise.resolve(true);
    }
    if (!paddleLoadPromise) {
      paddleLoadPromise = new Promise((resolve) => {
        if (global.Paddle) {
          resolve(true);
          return;
        }
        const script = document.createElement("script");
        script.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
        script.async = true;
        script.onload = () => resolve(Boolean(global.Paddle));
        script.onerror = () => resolve(false);
        document.head.appendChild(script);
      });
    }
    return paddleLoadPromise.then((loaded) => {
      if (!loaded || !global.Paddle) return false;
      if (paddleInitializedToken !== cfg.clientToken) {
        if (cfg.environment === "sandbox") {
          global.Paddle.Environment.set("sandbox");
        }
        global.Paddle.Initialize({
          token: cfg.clientToken
        });
        paddleInitializedToken = cfg.clientToken;
      }
      return true;
    });
  }

  function injectModalStyles() {
    if (document.getElementById("nai-clickwrap-styles")) return;
    const style = document.createElement("style");
    style.id = "nai-clickwrap-styles";
    style.textContent = `
      .nai-cw-backdrop {
        position: fixed; inset: 0; z-index: 9999;
        background: rgba(17, 19, 21, 0.66);
        backdrop-filter: blur(4px);
        display: none; align-items: center; justify-content: center;
        padding: 18px;
      }
      .nai-cw-backdrop.open { display: flex; }
      .nai-cw-modal {
        width: 100%; max-width: 540px;
        background: #F7F6F2; color: #111315;
        border: 1px solid rgba(17, 19, 21, 0.18);
        border-radius: 12px;
        box-shadow: 0 24px 60px rgba(0, 0, 0, 0.28);
        padding: 24px;
        font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
        line-height: 1.55;
      }
      .nai-cw-top {
        display: flex; justify-content: space-between; align-items: flex-start; gap: 12px;
        margin-bottom: 12px;
      }
      .nai-cw-kicker {
        font-family: 'JetBrains Mono', monospace;
        font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase;
        color: #D94E28; font-weight: 600;
      }
      .nai-cw-close {
        background: transparent; border: none; font-size: 24px; line-height: 1;
        cursor: pointer; color: #4A4E54; padding: 2px 6px;
      }
      .nai-cw-title { font-size: 20px; font-weight: 700; letter-spacing: -0.02em; margin: 2px 0 4px; }
      .nai-cw-price { font-size: 14px; font-weight: 600; color: #D94E28; margin-bottom: 10px; }
      .nai-cw-summary {
        font-size: 13.5px; color: #363A40; background: #FFFFFF;
        border: 1px solid rgba(17, 19, 21, 0.12); border-radius: 8px;
        padding: 11px 13px; margin-bottom: 14px;
      }
      .nai-cw-field { margin-bottom: 12px; }
      .nai-cw-field label {
        display: block; font-size: 12px; font-weight: 600; color: #262A30; margin-bottom: 4px;
      }
      .nai-cw-field input[type="email"] {
        width: 100%; padding: 9px 11px; border-radius: 6px;
        border: 1px solid rgba(17, 19, 21, 0.24); background: #FFFFFF;
        font-size: 13.5px; color: #111315; font-family: inherit;
      }
      .nai-cw-check {
        display: flex; align-items: flex-start; gap: 10px;
        background: #FFFFFF; border: 1px solid rgba(17, 19, 21, 0.14);
        border-radius: 8px; padding: 10px 12px; margin-bottom: 10px;
        font-size: 13px; color: #1D2024; cursor: pointer;
      }
      .nai-cw-check input[type="checkbox"] {
        margin-top: 3px; width: 16px; height: 16px; accent-color: #D94E28; flex-shrink: 0; cursor: pointer;
      }
      .nai-cw-check a { color: #D94E28; font-weight: 600; text-decoration: underline; }
      .nai-cw-legal-note {
        font-size: 11.5px; color: #4A4E54; margin: 10px 0 14px;
      }
      .nai-cw-status {
        display: none; font-size: 13px; padding: 11px 13px; border-radius: 8px;
        background: #FFFFFF; border-left: 3px solid #D94E28;
        border-top: 1px solid rgba(17,19,21,0.12);
        border-right: 1px solid rgba(17,19,21,0.12);
        border-bottom: 1px solid rgba(17,19,21,0.12);
        margin-bottom: 12px; color: #111315;
      }
      .nai-cw-status.visible { display: block; }
      .nai-cw-actions { display: flex; flex-wrap: wrap; gap: 10px; justify-content: flex-end; }
      .nai-cw-btn {
        padding: 10px 16px; border-radius: 6px; font-size: 13.5px; font-weight: 600;
        cursor: pointer; border: 1px solid #111315; font-family: inherit; text-decoration: none;
        display: inline-flex; align-items: center; justify-content: center;
      }
      .nai-cw-btn-cancel { background: transparent; color: #111315; border-color: rgba(17,19,21,0.28); }
      .nai-cw-btn-primary { background: #D94E28; border-color: #D94E28; color: #FFFFFF; }
      .nai-cw-btn-primary:disabled {
        background: #C8C4BC; border-color: #C8C4BC; color: #6E7278; cursor: not-allowed;
      }
    `;
    document.head.appendChild(style);
  }

  let activeSkuKey = null;
  let activeUserCtx = {};

  function ensureModalElement() {
    injectModalStyles();
    let backdrop = document.getElementById("naiClickwrapBackdrop");
    if (backdrop) return backdrop;

    const cfg = getConfig();
    backdrop = document.createElement("div");
    backdrop.id = "naiClickwrapBackdrop";
    backdrop.className = "nai-cw-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-labelledby", "naiCwTitle");

    backdrop.innerHTML = `
      <div class="nai-cw-modal">
        <div class="nai-cw-top">
          <div>
            <div class="nai-cw-kicker">SECURE WEB CHECKOUT · PADDLE MERCHANT OF RECORD</div>
            <h3 class="nai-cw-title" id="naiCwTitle">Plan Checkout</h3>
            <div class="nai-cw-price" id="naiCwPrice"></div>
          </div>
          <button type="button" class="nai-cw-close" id="naiCwCloseBtn" aria-label="Close checkout dialog">&times;</button>
        </div>
        <div class="nai-cw-summary" id="naiCwSummary"></div>
        <div class="nai-cw-field">
          <label for="naiCwEmail">Account Email (used to link your entitlement receipt)</label>
          <input type="email" id="naiCwEmail" placeholder="you@example.com" autocomplete="email" />
        </div>
        <label class="nai-cw-check" for="naiCwTosBox">
          <input type="checkbox" id="naiCwTosBox" />
          <span>I have read and agree to the <a href="${cfg.urls.tos}" target="_blank" rel="noopener noreferrer">Terms of Service</a>, <a href="${cfg.urls.privacy}" target="_blank" rel="noopener noreferrer">Privacy Policy</a>, and <a href="${cfg.urls.refunds}" target="_blank" rel="noopener noreferrer">Refund Policy</a>.</span>
        </label>
        <label class="nai-cw-check" id="naiCwImmWrap" for="naiCwImmBox">
          <input type="checkbox" id="naiCwImmBox" />
          <span>I expressly request immediate digital performance/credit delivery and acknowledge that once I begin using or consuming digital credits, scans, voice minutes, or pass features, my 14-day statutory withdrawal right is lost (per <em>EU Directive 2011/83/EU Art. 16(m)</em>, <em>UK Consumer Contracts Regs 2013 Reg. 37</em>, and the <a href="https://www.paddle.com/legal/checkout-buyer-terms" target="_blank" rel="noopener noreferrer">Paddle Checkout Buyer Terms</a>; unused purchases remain eligible within 14 days).</span>
        </label>
        <div class="nai-cw-legal-note">
          <strong>Merchant of Record &amp; Trademarks Notice:</strong> Web orders are processed by our online reseller and Merchant of Record, <strong>Paddle.com</strong>, which handles tax/VAT invoicing and billing inquiries. All third-party trademarks (including Paddle and Google Play) belong to their respective owners and do not imply affiliation or endorsement.
        </div>
        <div class="nai-cw-status" id="naiCwStatus"></div>
        <div class="nai-cw-actions">
          <button type="button" class="nai-cw-btn nai-cw-btn-cancel" id="naiCwCancelBtn">Cancel</button>
          <button type="button" class="nai-cw-btn nai-cw-btn-primary" id="naiCwProceedBtn" disabled title="Check the required agreement boxes above to proceed">Continue to Paddle Checkout →</button>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);

    const tosBox = backdrop.querySelector("#naiCwTosBox");
    const immBox = backdrop.querySelector("#naiCwImmBox");
    const proceedBtn = backdrop.querySelector("#naiCwProceedBtn");

    function syncButtonState() {
      const cfgNow = getConfig();
      const item = cfgNow.prices[activeSkuKey];
      const needImm = !item || item.immediateDigital !== false;
      const ok = tosBox.checked && (!needImm || immBox.checked);
      proceedBtn.disabled = !ok;
    }

    tosBox.addEventListener("change", syncButtonState);
    immBox.addEventListener("change", syncButtonState);
    backdrop.querySelector("#naiCwCloseBtn").addEventListener("click", closeCheckoutGate);
    backdrop.querySelector("#naiCwCancelBtn").addEventListener("click", closeCheckoutGate);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeCheckoutGate();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && backdrop.classList.contains("open")) closeCheckoutGate();
    });

    proceedBtn.addEventListener("click", async () => {
      const cfgNow = getConfig();
      const item = cfgNow.prices[activeSkuKey];
      if (!item) return;

      const acceptedAt = new Date().toISOString();
      const emailVal = (backdrop.querySelector("#naiCwEmail").value || "").trim();
      const consentRecord = {
        sku: activeSkuKey,
        app: item.app,
        plan: item.plan,
        policyVersion: cfgNow.policyVersion,
        tosPrivacyRefundAccepted: "true",
        tosAcceptedAt: acceptedAt,
        immediateDeliveryConsent: item.immediateDigital !== false ? "true" : "false",
        immediateDeliveryConsentAt: item.immediateDigital !== false ? acceptedAt : ""
      };

      try {
        localStorage.setItem("nai_last_clickwrap_consent", JSON.stringify(consentRecord));
      } catch (_) { /* ignore storage quota errors */ }

      if (typeof activeUserCtx.onConsentRecorded === "function") {
        try { activeUserCtx.onConsentRecorded(consentRecord); } catch (_) {}
      }

      const statusEl = backdrop.querySelector("#naiCwStatus");
      if (cfgNow.clientToken && item.priceId) {
        proceedBtn.disabled = true;
        proceedBtn.textContent = "Opening Paddle Checkout…";
        const ready = await ensurePaddleLoaded();
        proceedBtn.textContent = "Continue to Paddle Checkout →";
        proceedBtn.disabled = false;

        if (ready && global.Paddle) {
          closeCheckoutGate();
          global.Paddle.Checkout.open({
            items: [{ priceId: item.priceId, quantity: 1 }],
            customer: emailVal ? { email: emailVal } : undefined,
            customData: {
              ...consentRecord,
              uid: String(activeUserCtx.uid || "")
            }
          });
          return;
        }
      }

      // Graceful pre-live / domain-verification fallback when live priceId is not yet attached
      statusEl.innerHTML =
        `<strong>Agreement Logged (${cfgNow.policyVersion} · ${acceptedAt.slice(0, 19).replace("T", " ")} UTC):</strong> ` +
        `Direct Paddle web checkout for <strong>${item.label}</strong> is completing live catalog activation. ` +
        `You can start immediately in the app or email billing support:<br>` +
        `<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">` +
        `<a href="${item.fallbackUrl}" target="_blank" rel="noopener noreferrer" style="color:#D94E28;font-weight:700;text-decoration:underline;">Open ${item.appName} →</a>` +
        `<span>·</span>` +
        `<a href="mailto:support@notanotherai.studio?subject=${encodeURIComponent("[" + item.appName + "] Web Plan Upgrade: " + item.label)}" style="color:#111315;font-weight:600;text-decoration:underline;">support@notanotherai.studio</a>` +
        `</div>`;
      statusEl.classList.add("visible");
    });

    return backdrop;
  }

  function openCheckoutGate(skuKey, userContext) {
    const cfg = getConfig();
    const item = cfg.prices[skuKey];
    if (!item || item.enabled === false) {
      console.warn("[NAIBilling] SKU unavailable or not yet enabled:", skuKey);
      return;
    }
    activeSkuKey = skuKey;
    activeUserCtx = userContext || {};

    const backdrop = ensureModalElement();
    backdrop.querySelector("#naiCwTitle").textContent = item.label;
    backdrop.querySelector("#naiCwPrice").textContent = item.priceDisplay;
    backdrop.querySelector("#naiCwSummary").textContent = item.summary;

    const emailInput = backdrop.querySelector("#naiCwEmail");
    emailInput.value = activeUserCtx.email || "";

    // Standing Standard: checkboxes MUST always reset to unchecked by default
    const tosBox = backdrop.querySelector("#naiCwTosBox");
    const immBox = backdrop.querySelector("#naiCwImmBox");
    const immWrap = backdrop.querySelector("#naiCwImmWrap");
    tosBox.checked = false;
    immBox.checked = false;
    immWrap.style.display = item.immediateDigital !== false ? "flex" : "none";

    const statusEl = backdrop.querySelector("#naiCwStatus");
    statusEl.classList.remove("visible");
    statusEl.innerHTML = "";

    const proceedBtn = backdrop.querySelector("#naiCwProceedBtn");
    proceedBtn.disabled = true;
    proceedBtn.textContent = "Continue to Paddle Checkout →";

    backdrop.classList.add("open");
  }

  function closeCheckoutGate() {
    const backdrop = document.getElementById("naiClickwrapBackdrop");
    if (backdrop) backdrop.classList.remove("open");
  }

  global.NAIBilling = {
    openCheckoutGate,
    closeCheckoutGate,
    getConfig,
    ensurePaddleLoaded
  };
})(window);

/**
 * Not Another Ai — Shared Web Billing & Pre-Checkout Clickwrap Gate
 *
 * Self-serve consumer software products only: Wayfare & SecondLook AI.
 * Enforces:
 *   1. Unchecked-by-default 1-liner Terms & Privacy Policy clickwrap agreement.
 *   2. Unchecked-by-default 1-liner Refund Policy & Immediate Digital Access consent
 *      (acknowledging the 14-day withdrawal right ends once credits or pass features are used).
 *   3. Injects policyVersion + ISO consent timestamps into checkout metadata
 *      so every transaction & webhook carries permanent audit proof.
 */
(function (global) {
  "use strict";

  const DEFAULT_CONFIG = {
    environment: "production", // "sandbox" | "production"
    clientToken: "", // Optional checkout token / link config once live SKUs are created
    policyVersion: "v1.7-2027-01-01",
    urls: {
      tos: "https://notanotherai.studio/tos",
      privacy: "https://notanotherai.studio/privacy",
      refunds: "https://notanotherai.studio/refunds"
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
        checkoutUrl: "https://www.creem.io/product/prod_5n79pTPxDBitcE27syrGo6",
        priceId: "",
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
        checkoutUrl: "https://www.creem.io/product/prod_6IrqR8ZT5kQW45YbFmHe1A",
        priceId: "",
        fallbackUrl: "https://wayfare.notanotherai.studio"
      },
      wayfare_annual_pro: {
        app: "wayfare",
        appName: "Wayfare",
        plan: "annual_pro",
        label: "Wayfare — Annual Pro",
        priceDisplay: "$39.99 first year intro, then $49.99/year",
        summary: "Best-value annual Pro subscription across international & multi-stop trips, full offline cache, AI scanners, and group expense splitting. Cancel anytime.",
        immediateDigital: true,
        checkoutUrl: "https://www.creem.io/product/prod_68Wmazx21jekADYfWgCF0z",
        priceId: "",
        fallbackUrl: "https://wayfare.notanotherai.studio"
      },
      secondlook_5pack: {
        app: "secondlook",
        appName: "SecondLook AI",
        plan: "credits_5pack",
        label: "SecondLook AI — 5-Report Credit Pack",
        priceDisplay: "$3.99 one-time (5 non-expiring reports)",
        summary: "5 complete structured multi-angle decision briefings. Non-expiring, stackable credits with no recurring subscription.",
        immediateDigital: true,
        checkoutUrl: "https://www.creem.io/product/prod_6yWYkt2KGkwA82EQ9fBXCx",
        priceId: "",
        fallbackUrl: "https://play.google.com/store/apps/details?id=com.secondlook.ai.staging"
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
        width: 100%; max-width: 520px;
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
            <div class="nai-cw-kicker">SELF-SERVE WEB CHECKOUT · MERCHANT OF RECORD</div>
            <h3 class="nai-cw-title" id="naiCwTitle">Plan Checkout</h3>
            <div class="nai-cw-price" id="naiCwPrice"></div>
          </div>
          <button type="button" class="nai-cw-close" id="naiCwCloseBtn" aria-label="Close checkout dialog">&times;</button>
        </div>
        <div class="nai-cw-summary" id="naiCwSummary"></div>
        <div class="nai-cw-field">
          <label for="naiCwEmail">App Account Email (to link your purchase automatically)</label>
          <input type="email" id="naiCwEmail" placeholder="you@example.com" autocomplete="email" />
        </div>
        <label class="nai-cw-check" for="naiCwTosBox">
          <input type="checkbox" id="naiCwTosBox" />
          <span>I have read and agree to the <a href="${cfg.urls.tos}" target="_blank" rel="noopener noreferrer">Terms of Service</a> and <a href="${cfg.urls.privacy}" target="_blank" rel="noopener noreferrer">Privacy Policy</a>.</span>
        </label>
        <label class="nai-cw-check" id="naiCwImmWrap" for="naiCwImmBox">
          <input type="checkbox" id="naiCwImmBox" />
          <span>I agree to the <a href="${cfg.urls.refunds}" target="_blank" rel="noopener noreferrer">Refund Policy</a> and request immediate digital access (acknowledging the 14-day withdrawal right ends once credits or pass features are used).</span>
        </label>
        <div class="nai-cw-legal-note">
          Web orders are processed by <strong>Creem.io</strong> as Merchant of Record. Unused purchases remain eligible for a 14-day refund; full statutory disclosures are in our linked Refund Policy.
        </div>
        <div class="nai-cw-status" id="naiCwStatus"></div>
        <div class="nai-cw-actions">
          <button type="button" class="nai-cw-btn nai-cw-btn-cancel" id="naiCwCancelBtn">Cancel</button>
          <button type="button" class="nai-cw-btn nai-cw-btn-primary" id="naiCwProceedBtn" disabled title="Check both required agreement boxes above to proceed">Continue to Secure Checkout →</button>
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
      proceedBtn.disabled = !(tosBox.checked && (!needImm || immBox.checked));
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

      if (item.checkoutUrl) {
        const u = new URL(item.checkoutUrl, window.location.origin);
        if (emailVal) u.searchParams.set("email", emailVal);
        u.searchParams.set("policy_version", cfgNow.policyVersion);
        u.searchParams.set("consent_at", acceptedAt);
        closeCheckoutGate();
        window.location.href = u.toString();
        return;
      }

      const statusEl = backdrop.querySelector("#naiCwStatus");
      if (cfgNow.clientToken && item.priceId) {
        proceedBtn.disabled = true;
        proceedBtn.textContent = "Opening Secure Checkout…";
        const ready = await ensurePaddleLoaded();
        proceedBtn.textContent = "Continue to Secure Checkout →";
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

      statusEl.innerHTML =
        `<strong>Agreement Logged (${cfgNow.policyVersion} · ${acceptedAt.slice(0, 19).replace("T", " ")} UTC):</strong> ` +
        `Web checkout for <strong>${item.label}</strong> is finalizing live catalog activation. ` +
        `Start free in the app right away or contact product help:<br>` +
        `<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">` +
        `<a href="${item.fallbackUrl}" target="_blank" rel="noopener noreferrer" style="color:#D94E28;font-weight:700;text-decoration:underline;">Open ${item.appName} →</a>` +
        `<span>·</span>` +
        `<a href="mailto:support@notanotherai.studio?subject=${encodeURIComponent("[" + item.appName + "] Web Plan Help: " + item.label)}" style="color:#111315;font-weight:600;text-decoration:underline;">support@notanotherai.studio</a>` +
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

    const tosBox = backdrop.querySelector("#naiCwTosBox");
    const immBox = backdrop.querySelector("#naiCwImmBox");
    const immWrap = backdrop.querySelector("#naiCwImmWrap");
    tosBox.checked = false;
    if (immBox) immBox.checked = false;
    if (immWrap) immWrap.style.display = item.immediateDigital !== false ? "flex" : "none";

    const statusEl = backdrop.querySelector("#naiCwStatus");
    statusEl.classList.remove("visible");
    statusEl.innerHTML = "";

    const proceedBtn = backdrop.querySelector("#naiCwProceedBtn");
    proceedBtn.disabled = true;
    proceedBtn.textContent = "Continue to Secure Checkout →";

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

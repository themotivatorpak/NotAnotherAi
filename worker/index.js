/**
 * Not Another AI Studio — Cloudflare Worker Entry Point
 * Routes:
 *   GET  /api/news?...            -> Live cached RSS proxy (Industry Radar, $0 cost)
 *   *    /api/comments...         -> Native D1 comments API + 1-Click Signed Moderation Bot
 *   POST /api/webhooks/creem      -> Verified Creem.io webhook & entitlement sync receiver
 *   POST /api/webhooks/paddle     -> Legacy Paddle webhook receiver
 *   *    /*                       -> Static assets from ./public (env.ASSETS)
 * Scheduled Cron:
 *   0 4 * * * (9:00 AM PKT)       -> Quiet D1 pending-comment digest (silent when 0 pending)
 */
import { handleNewsRequest } from "./news-api.js";
import { handleCommentsRequest, runPendingCommentsDigest } from "./comments-api.js";
import { handleCreemWebhookRequest, handleEntitlementsLookup } from "./creem-webhooks.js";
import { handlePaddleWebhookRequest } from "./paddle-webhooks.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/b2b" || url.pathname === "/b2b.html" || url.pathname === "/b2b/" || url.pathname.startsWith("/assets/b2b/")) {
      return new Response(
        "410 Gone — This page has been permanently removed. Not Another AI (notanotherai.studio) offers self-serve consumer software apps only (Wayfare and SecondLook AI).",
        {
          status: 410,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "X-Robots-Tag": "noindex, nofollow"
          }
        }
      );
    }

    // Permanent 301 canonicalization: strip .html extensions and trailing slashes so Google Search Console
    // never sees 307 temporary loops or duplicate /page vs /page.html URLs.
    if (
      url.pathname === "/notanother_ai_website.html" ||
      url.pathname === "/index.html" ||
      url.pathname === "/index"
    ) {
      return Response.redirect(`${url.origin}/${url.search}`, 301);
    }

    if (url.pathname.endsWith(".html")) {
      const cleanPath = url.pathname.slice(0, -5) || "/";
      return Response.redirect(`${url.origin}${cleanPath}${url.search}`, 301);
    }

    if (url.pathname.length > 1 && url.pathname.endsWith("/") && !url.pathname.startsWith("/api/")) {
      const cleanPath = url.pathname.replace(/\/+$/, "");
      return Response.redirect(`${url.origin}${cleanPath}${url.search}`, 301);
    }

    if (url.pathname === "/api/webhooks/creem") {
      return handleCreemWebhookRequest(request, env);
    }

    if (url.pathname === "/api/entitlements") {
      return handleEntitlementsLookup(request, env);
    }

    if (url.pathname === "/api/webhooks/paddle") {
      return handlePaddleWebhookRequest(request, env);
    }

    if (url.pathname === "/api/news") {
      return handleNewsRequest(request, env, ctx);
    }

    if (url.pathname.startsWith("/api/comments")) {
      if (!env.COMMENTS_DB) {
        return new Response(
          JSON.stringify({
            error: "Comments database not bound yet",
            hint: "Bind D1 database as COMMENTS_DB in Cloudflare Worker settings."
          }),
          { status: 503, headers: { "Content-Type": "application/json; charset=utf-8" } }
        );
      }
      return handleCommentsRequest(request, env, ctx);
    }

    return env.ASSETS.fetch(request);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runPendingCommentsDigest(env, controller?.cron || "0 4 * * *"));
  }
};

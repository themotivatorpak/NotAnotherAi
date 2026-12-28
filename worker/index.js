/**
 * Not Another AI Studio — Cloudflare Worker Entry Point
 * Routes:
 *   GET  /api/news?...            -> Live cached RSS proxy (Industry Radar, $0 cost)
 *   *    /api/comments...         -> Native D1 comments API + 1-Click Signed Moderation Bot
 *   POST /api/webhooks/paddle     -> Verified Paddle Billing webhook & refund-clawback receiver
 *   *    /*                       -> Static assets from ./public (env.ASSETS)
 * Scheduled Cron:
 *   0 4 * * * (9:00 AM PKT)       -> Quiet D1 pending-comment digest (silent when 0 pending)
 */
import { handleNewsRequest } from "./news-api.js";
import { handleCommentsRequest, runPendingCommentsDigest } from "./comments-api.js";
import { handlePaddleWebhookRequest } from "./paddle-webhooks.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/notanother_ai_website.html") {
      return Response.redirect(new URL("/", url.origin).toString() + url.hash, 302);
    }

    if (url.pathname === "/b2b" || url.pathname === "/b2b.html" || url.pathname.startsWith("/assets/b2b/")) {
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

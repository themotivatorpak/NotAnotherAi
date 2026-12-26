/**
 * Not Another AI Studio — Cloudflare Worker Entry Point
 * Routes:
 *   GET  /api/news?...       -> Live cached RSS proxy (Industry Radar, $0 cost)
 *   *    /api/comments...    -> Native D1 comments API (once env.COMMENTS_DB is bound)
 *   *    /*                  -> Static assets from ./public (env.ASSETS)
 */
import { handleNewsRequest } from "./news-api.js";
import { handleCommentsRequest } from "./comments-api.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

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
  }
};

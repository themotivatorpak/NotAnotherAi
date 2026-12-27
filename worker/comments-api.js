/**
 * Cloudflare Worker API & Alert Bot — Native Blog Comments, 1-Click Signed Moderation & Daily Digest
 *
 * Bindings & Secrets:
 *   env.COMMENTS_DB                  -> Cloudflare D1 database (`nai-blog-comments`)
 *   env.MODERATION_TOKEN             -> Secret token for `/api/comments/admin/*` and HMAC-signed 1-click moderation cards
 *   env.COMMENT_DISCORD_WEBHOOK_URL  -> Optional Discord channel webhook URL for instant alerts & 9:00 AM PKT pending digest
 *   env.COMMENT_NTFY_URL             -> Optional ntfy topic URL (e.g. `https://ntfy.sh/<private-topic>`) for mobile push alerts
 *   env.PUBLIC_SITE_ORIGIN           -> Optional public site origin override (defaults to `https://notanotherai.studio`)
 *
 * Routes:
 *   GET    /api/comments?slug=<post-slug>          -> Public approved threaded comments
 *   POST   /api/comments                           -> Submit comment (`pending`) + spam guard + background alert (`ctx.waitUntil`)
 *   GET    /api/comments/moderate?id=&exp=&sig=    -> Crawler-safe 1-click moderation card (HMAC-verified, read-only GET)
 *   POST   /api/comments/moderate                  -> Execute Approve / Approve + Official Reply / Delete (HMAC-verified POST)
 *   GET    /api/comments/admin/pending             -> Owner JSON queue (`Authorization: Bearer <MODERATION_TOKEN>`)
 *   POST   /api/comments/admin/approve/:id         -> Approve comment via API
 *   POST   /api/comments/admin/reply               -> Post official Human Editor or AI Persona reply via API
 *   DELETE /api/comments/admin/:id                 -> Delete comment via API (cascades replies)
 */

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};

const HTML_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow"
};

const MODERATION_LINK_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const DEFAULT_SITE_ORIGIN = "https://notanotherai.studio";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function htmlResponse(markup, status = 200) {
  return new Response(markup, { status, headers: HTML_HEADERS });
}

function cleanText(val, maxLen) {
  return String(val || "").trim().replace(/\r\n/g, "\n").slice(0, maxLen);
}

function sanitizeSlug(val) {
  return String(val || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 120);
}

function escapeHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function resolveSiteOrigin(request, env) {
  const configured = cleanText(env?.PUBLIC_SITE_ORIGIN, 200).replace(/\/+$/, "");
  if (configured.startsWith("https://") || configured.startsWith("http://")) {
    return configured;
  }
  if (request) {
    try {
      return new URL(request.url).origin;
    } catch {
      // Fall back to canonical studio domain
    }
  }
  return DEFAULT_SITE_ORIGIN;
}

/**
 * Constant-time byte buffer equality check (uses Workers `crypto.subtle.timingSafeEqual`
 * with a constant-time byte XOR fallback for local Node.js test runs).
 */
function timingSafeEqualBuffers(bufA, bufB) {
  if (typeof crypto?.subtle?.timingSafeEqual === "function") {
    if (bufA.byteLength !== bufB.byteLength) return false;
    return crypto.subtle.timingSafeEqual(bufA, bufB);
  }
  const a = new Uint8Array(bufA);
  const b = new Uint8Array(bufB);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function constantTimeStringEqual(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string" || !expected) {
    return false;
  }
  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(provided)),
    crypto.subtle.digest("SHA-256", enc.encode(expected))
  ]);
  return timingSafeEqualBuffers(hashA, hashB);
}

async function isAdmin(request, env) {
  const expected = env?.MODERATION_TOKEN;
  if (!expected) return false;
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  const provided = auth.slice("Bearer ".length);
  return constantTimeStringEqual(provided, String(expected));
}

function bytesToHex(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

async function computeModerationHmacHex(secret, commentId, expUnix) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const message = `nai-comment-mod:v1:${commentId}:${expUnix}`;
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return bytesToHex(sig);
}

export async function buildSignedModerationUrl(siteOrigin, secret, commentId, nowMs = Date.now()) {
  if (!secret || !Number.isInteger(commentId) || commentId <= 0) return null;
  const exp = Math.floor(nowMs / 1000) + MODERATION_LINK_TTL_SECONDS;
  const sig = await computeModerationHmacHex(secret, commentId, exp);
  const url = new URL("/api/comments/moderate", siteOrigin);
  url.searchParams.set("id", String(commentId));
  url.searchParams.set("exp", String(exp));
  url.searchParams.set("sig", sig);
  return url.toString();
}

async function verifySignedModerationParams(secret, idRaw, expRaw, sigRaw, nowMs = Date.now()) {
  if (!secret) return { ok: false, reason: "MODERATION_TOKEN secret is not configured on this Worker." };
  const id = Number(idRaw);
  const exp = Number(expRaw);
  const sig = String(sigRaw || "").trim().toLowerCase();
  if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(exp) || !/^[0-9a-f]{64}$/.test(sig)) {
    return { ok: false, reason: "Invalid moderation link parameters." };
  }
  const nowUnix = Math.floor(nowMs / 1000);
  if (exp < nowUnix) {
    return { ok: false, reason: "This 7-day moderation link has expired." };
  }
  const expectedSig = await computeModerationHmacHex(secret, id, exp);
  const valid = await constantTimeStringEqual(sig, expectedSig);
  if (!valid) {
    return { ok: false, reason: "Invalid moderation signature." };
  }
  return { ok: true, id, exp, sig };
}

/**
 * Deterministic Bot Spam Filter ($0 cost, zero LLM tokens):
 * Drops obvious automated link-stuffing, BBCode, and raw HTML anchor spam.
 */
export function detectDeterministicSpam(authorName, body) {
  const combined = `${authorName}\n${body}`;
  const urlMatches = combined.match(/https?:\/\/[^\s)]+|www\.[^\s)]+/gi) || [];
  if (urlMatches.length >= 3) {
    return "too_many_links";
  }
  if (/\[url\s*=|<a\s+href\s*=|<script\b|javascript:/i.test(combined)) {
    return "markup_injection";
  }
  return null;
}

async function sendAlertChannels(env, { discordPayload, ntfyTitle, ntfyMessage, ntfyClickUrl, ntfyPriority = "default" }) {
  const tasks = [];
  const discordUrl = cleanText(env?.COMMENT_DISCORD_WEBHOOK_URL, 500);
  const ntfyUrl = cleanText(env?.COMMENT_NTFY_URL, 500);

  if (discordUrl) {
    tasks.push(
      fetch(discordUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(discordPayload)
      }).then((res) => {
        if (!res.ok) {
          console.error(JSON.stringify({ event: "comment_bot_discord_failed", status: res.status }));
        }
      }).catch((err) => {
        console.error(JSON.stringify({ event: "comment_bot_discord_error", error: String(err?.message || err) }));
      })
    );
  }

  if (ntfyUrl) {
    const headers = {
      "Content-Type": "text/plain; charset=utf-8",
      "Title": ntfyTitle,
      "Priority": ntfyPriority,
      "Tags": "speech_balloon"
    };
    if (ntfyClickUrl) {
      headers["Click"] = ntfyClickUrl;
    }
    tasks.push(
      fetch(ntfyUrl, {
        method: "POST",
        headers,
        body: ntfyMessage
      }).then((res) => {
        if (!res.ok) {
          console.error(JSON.stringify({ event: "comment_bot_ntfy_failed", status: res.status }));
        }
      }).catch((err) => {
        console.error(JSON.stringify({ event: "comment_bot_ntfy_error", error: String(err?.message || err) }));
      })
    );
  }

  if (tasks.length === 0) {
    console.log(JSON.stringify({
      event: "comment_bot_alert_skipped",
      reason: "Neither COMMENT_DISCORD_WEBHOOK_URL nor COMMENT_NTFY_URL is configured yet."
    }));
    return false;
  }

  await Promise.all(tasks);
  return true;
}

async function notifyNewPendingComment(env, siteOrigin, comment) {
  const postUrl = `${siteOrigin}/blog/${comment.slug}.html`;
  const modUrl = await buildSignedModerationUrl(siteOrigin, env?.MODERATION_TOKEN, comment.id);
  const preview = comment.body.length > 350 ? `${comment.body.slice(0, 347)}...` : comment.body;
  const replyNote = comment.parentId ? ` (Reply to #${comment.parentId})` : "";

  const actionLine = modUrl
    ? `[Open 1-Click Moderation Card](${modUrl})`
    : "_Set `MODERATION_TOKEN` Worker secret to enable 1-click Approve / Reply / Delete links._";

  const discordPayload = {
    username: "NAI Blog Comment Bot",
    embeds: [
      {
        title: `New Pending Comment #${comment.id}${replyNote}`,
        url: modUrl || postUrl,
        color: 0xd94e28,
        fields: [
          { name: "Article", value: `[${comment.slug}](${postUrl})`, inline: true },
          { name: "Author", value: comment.authorName, inline: true },
          { name: "Comment", value: preview },
          { name: "Moderate", value: actionLine }
        ],
        footer: { text: "Not Another AI Studio • D1 Comment Alert Bot ($0 Rule Bot)" },
        timestamp: new Date().toISOString()
      }
    ]
  };

  const ntfyMessage = [
    `Post: ${comment.slug}${replyNote}`,
    `From: ${comment.authorName}`,
    "",
    preview,
    "",
    modUrl ? `Moderate: ${modUrl}` : `Post URL: ${postUrl}`
  ].join("\n");

  const sent = await sendAlertChannels(env, {
    discordPayload,
    ntfyTitle: `NAI Blog: Pending Comment #${comment.id}`,
    ntfyMessage,
    ntfyClickUrl: modUrl || postUrl
  });

  console.log(JSON.stringify({
    event: "comment_pending_alert_processed",
    commentId: comment.id,
    slug: comment.slug,
    notified: sent
  }));
}

/**
 * Scheduled Safety-Net Digest (`0 4 * * *` = 9:00 AM PKT daily):
 * Stays 100% silent when 0 comments are waiting; sends one tidy digest only when pending items exist.
 */
export async function runPendingCommentsDigest(env, cronExpr = "manual") {
  if (!env?.COMMENTS_DB) {
    console.error(JSON.stringify({ event: "comments_cron_digest_error", reason: "COMMENTS_DB not bound" }));
    return { ok: false, pendingCount: 0, notified: false };
  }

  const countRow = await env.COMMENTS_DB.prepare(
    `SELECT COUNT(*) AS cnt FROM comments WHERE status = 'pending'`
  ).first();
  const pendingCount = Number(countRow?.cnt || 0);

  if (pendingCount === 0) {
    console.log(JSON.stringify({
      event: "comments_cron_digest",
      cron: cronExpr,
      pendingCount: 0,
      notified: false
    }));
    return { ok: true, pendingCount: 0, notified: false };
  }

  const { results } = await env.COMMENTS_DB.prepare(
    `SELECT id, slug, author_name, body, created_at
     FROM comments
     WHERE status = 'pending'
     ORDER BY created_at ASC
     LIMIT 5`
  ).all();

  const items = results || [];
  const siteOrigin = resolveSiteOrigin(null, env);
  const lines = [];

  for (const row of items) {
    const snippet = String(row.body || "").replace(/\s+/g, " ").slice(0, 90);
    const modUrl = await buildSignedModerationUrl(siteOrigin, env?.MODERATION_TOKEN, Number(row.id));
    lines.push(
      modUrl
        ? `• **#${row.id}** (${row.slug}) by **${row.author_name}**: "${snippet}" — [Moderate](${modUrl})`
        : `• **#${row.id}** (${row.slug}) by **${row.author_name}**: "${snippet}"`
    );
  }

  if (pendingCount > items.length) {
    lines.push(`_…plus ${pendingCount - items.length} more pending comment(s) in D1._`);
  }

  const firstModUrl = items[0]
    ? await buildSignedModerationUrl(siteOrigin, env?.MODERATION_TOKEN, Number(items[0].id))
    : `${siteOrigin}/blog`;

  const discordPayload = {
    username: "NAI Blog Comment Bot",
    embeds: [
      {
        title: `${pendingCount} Blog Comment(s) Awaiting Review`,
        url: firstModUrl || `${siteOrigin}/blog`,
        color: 0xd94e28,
        description: lines.join("\n\n"),
        footer: { text: "Not Another AI Studio • Daily 9:00 AM PKT Quiet Digest" },
        timestamp: new Date().toISOString()
      }
    ]
  };

  const plainLines = items.map((row) => {
    const snippet = String(row.body || "").replace(/\s+/g, " ").slice(0, 80);
    return `#${row.id} [${row.slug}] ${row.author_name}: ${snippet}`;
  });

  const notified = await sendAlertChannels(env, {
    discordPayload,
    ntfyTitle: `NAI Blog: ${pendingCount} Pending Comment(s)`,
    ntfyMessage: plainLines.join("\n"),
    ntfyClickUrl: firstModUrl || `${siteOrigin}/blog`
  });

  console.log(JSON.stringify({
    event: "comments_cron_digest",
    cron: cronExpr,
    pendingCount,
    notified
  }));

  return { ok: true, pendingCount, notified };
}

function renderModerationPage({ title, banner, comment, exp, sig, siteOrigin }) {
  const postUrl = comment ? `${siteOrigin}/blog/${escapeHtml(comment.slug)}.html` : `${siteOrigin}/blog`;
  const statusLabel = comment ? escapeHtml(String(comment.status).toUpperCase()) : "";

  const formBlock = comment
    ? `
      <div class="meta">
        <span><strong>ID:</strong> #${comment.id}</span>
        <span><strong>Status:</strong> <span class="pill pill-${escapeHtml(comment.status)}">${statusLabel}</span></span>
        <span><strong>Created:</strong> ${escapeHtml(comment.created_at || "just now")}</span>
      </div>
      <div class="meta">
        <span><strong>Article:</strong> <a href="${postUrl}" target="_blank" rel="noopener">${escapeHtml(comment.slug)}</a></span>
        <span><strong>Author:</strong> ${escapeHtml(comment.author_name)}${comment.author_email_private ? ` (${escapeHtml(comment.author_email_private)})` : ""}</span>
      </div>
      <pre class="body-box">${escapeHtml(comment.body)}</pre>

      <form method="POST" action="/api/comments/moderate" class="actions-form">
        <input type="hidden" name="id" value="${comment.id}" />
        <input type="hidden" name="exp" value="${exp}" />
        <input type="hidden" name="sig" value="${escapeHtml(sig)}" />

        <div class="btn-row">
          <button type="submit" name="decision" value="approve" class="btn btn-approve">Approve Comment</button>
          <button type="submit" name="decision" value="delete" class="btn btn-delete">Delete / Spam</button>
        </div>

        <div class="reply-box">
          <label for="reply_body"><strong>Optional: Approve &amp; Post Official Reply</strong></label>
          <div class="reply-controls">
            <select name="reply_badge" id="reply_badge">
              <option value="human_editor">Human Editor Badge</option>
              <option value="ai_persona">Official Studio / AI Persona Badge</option>
            </select>
            <input type="text" name="reply_author" value="KJ — Not Another AI Studio" maxlength="60" aria-label="Reply author name" />
          </div>
          <textarea name="reply_body" id="reply_body" rows="3" maxlength="2000" placeholder="Write an official reply (approves visitor comment + posts this reply below it)..."></textarea>
          <button type="submit" name="decision" value="approve_reply" class="btn btn-reply">Approve + Publish Reply</button>
        </div>
      </form>`
    : `<p><a href="${siteOrigin}/blog">Return to Not Another AI Blog →</a></p>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escapeHtml(title)} — Not Another AI Studio</title>
  <style>
    :root { color-scheme: dark; }
    body { font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #111315; color: #f3f4f6; margin: 0; padding: 24px 16px; }
    .card { max-width: 640px; margin: 0 auto; background: #1a1d21; border: 1px solid #2c3138; border-radius: 14px; padding: 22px; box-shadow: 0 12px 32px rgba(0,0,0,0.35); }
    h1 { font-size: 1.15rem; margin: 0 0 12px; color: #ffffff; }
    .banner { padding: 10px 12px; border-radius: 8px; background: #232830; border-left: 4px solid #d94e28; margin-bottom: 16px; font-size: 0.92rem; }
    .meta { display: flex; flex-wrap: wrap; gap: 12px 18px; font-size: 0.86rem; color: #9ca3af; margin-bottom: 8px; }
    .meta a { color: #f59e0b; text-decoration: none; }
    .pill { padding: 2px 8px; border-radius: 999px; font-size: 0.75rem; font-weight: 600; background: #374151; color: #e5e7eb; }
    .pill-approved { background: #065f46; color: #d1fae5; }
    .pill-pending { background: #78350f; color: #fef3c7; }
    .body-box { white-space: pre-wrap; word-break: break-word; background: #111315; border: 1px solid #2c3138; border-radius: 10px; padding: 14px; font-family: inherit; font-size: 0.95rem; line-height: 1.5; margin: 14px 0 18px; }
    .btn-row { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 18px; }
    .btn { cursor: pointer; border: none; border-radius: 8px; padding: 10px 16px; font-weight: 600; font-size: 0.9rem; }
    .btn-approve { background: #10b981; color: #052e16; }
    .btn-delete { background: #ef4444; color: #ffffff; }
    .btn-reply { background: #d94e28; color: #ffffff; margin-top: 8px; }
    .reply-box { border-top: 1px solid #2c3138; padding-top: 14px; display: flex; flex-direction: column; gap: 8px; }
    .reply-controls { display: flex; gap: 8px; flex-wrap: wrap; }
    select, input[type="text"], textarea { background: #111315; color: #f3f4f6; border: 1px solid #374151; border-radius: 8px; padding: 8px 10px; font-family: inherit; font-size: 0.9rem; }
    select, input[type="text"] { flex: 1 1 200px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Not Another AI • Blog Comment Moderation</h1>
    ${banner ? `<div class="banner">${escapeHtml(banner)}</div>` : ""}
    ${formBlock}
  </div>
</body>
</html>`;
}

export async function handleCommentsRequest(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const siteOrigin = resolveSiteOrigin(request, env);

  // 1. Public: list approved comments for a post
  if (request.method === "GET" && path === "/api/comments") {
    const slug = sanitizeSlug(url.searchParams.get("slug"));
    if (!slug) return json({ error: "Missing slug" }, 400);

    const { results } = await env.COMMENTS_DB.prepare(
      `SELECT id, slug, parent_id, author_name, author_badge, body, created_at
       FROM comments
       WHERE slug = ?1 AND status = 'approved'
       ORDER BY created_at ASC`
    ).bind(slug).all();

    return json({ slug, comments: results || [] });
  }

  // 2. Public: submit comment or reply (held as 'pending' + background alert)
  if (request.method === "POST" && path === "/api/comments") {
    let payload;
    try {
      payload = await request.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }

    // Honeypot anti-spam trap (hidden field must stay empty)
    if (payload.website && String(payload.website).trim() !== "") {
      return json({ ok: true, status: "pending" }, 201);
    }

    const slug = sanitizeSlug(payload.slug);
    const authorName = cleanText(payload.author_name, 60);
    const authorEmail = cleanText(payload.author_email, 120) || null;
    const body = cleanText(payload.body, 2000);
    const parentId = payload.parent_id ? Number(payload.parent_id) : null;

    if (!slug || !authorName || body.length < 2) {
      return json({ error: "Please provide your name and a short comment." }, 400);
    }

    if (parentId !== null && (!Number.isInteger(parentId) || parentId <= 0)) {
      return json({ error: "Invalid parent_id" }, 400);
    }

    // Deterministic Bot Spam Shield ($0 rule check before touching D1 or waking owner)
    const spamReason = detectDeterministicSpam(authorName, body);
    if (spamReason) {
      console.log(JSON.stringify({ event: "comment_spam_dropped", slug, reason: spamReason }));
      return json({
        ok: true,
        status: "pending",
        message: "Thanks! Your comment is awaiting quick review before appearing publicly."
      }, 201);
    }

    const { meta } = await env.COMMENTS_DB.prepare(
      `INSERT INTO comments (slug, parent_id, author_name, author_email_private, author_badge, body, status)
       VALUES (?1, ?2, ?3, ?4, 'visitor', ?5, 'pending')`
    ).bind(slug, parentId, authorName, authorEmail, body).run();

    const insertedId = Number(meta?.last_row_id || 0);
    const alertPromise = notifyNewPendingComment(env, siteOrigin, {
      id: insertedId,
      slug,
      parentId,
      authorName,
      body
    });

    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(alertPromise);
    } else {
      await alertPromise;
    }

    return json({
      ok: true,
      id: insertedId,
      status: "pending",
      message: "Thanks! Your comment is awaiting quick review before appearing publicly."
    }, 201);
  }

  // 3. Crawler-safe 1-Click Signed Moderation Card (GET previews safely; POST mutates D1)
  if (path === "/api/comments/moderate") {
    if (request.method === "GET") {
      const check = await verifySignedModerationParams(
        env?.MODERATION_TOKEN,
        url.searchParams.get("id"),
        url.searchParams.get("exp"),
        url.searchParams.get("sig")
      );
      if (!check.ok) {
        return htmlResponse(
          renderModerationPage({ title: "Invalid Link", banner: check.reason, comment: null, siteOrigin }),
          403
        );
      }

      const comment = await env.COMMENTS_DB.prepare(
        `SELECT id, slug, parent_id, author_name, author_email_private, author_badge, body, status, created_at
         FROM comments WHERE id = ?1`
      ).bind(check.id).first();

      if (!comment) {
        return htmlResponse(
          renderModerationPage({
            title: "Comment Not Found",
            banner: `Comment #${check.id} was already deleted or does not exist.`,
            comment: null,
            siteOrigin
          }),
          404
        );
      }

      return htmlResponse(
        renderModerationPage({
          title: `Moderate Comment #${comment.id}`,
          banner: "Review this visitor comment below. GET preview is read-only; tap an action to apply.",
          comment,
          exp: check.exp,
          sig: check.sig,
          siteOrigin
        })
      );
    }

    if (request.method === "POST") {
      const formData = await request.formData();
      const check = await verifySignedModerationParams(
        env?.MODERATION_TOKEN,
        formData.get("id"),
        formData.get("exp"),
        formData.get("sig")
      );
      if (!check.ok) {
        return htmlResponse(
          renderModerationPage({ title: "Invalid Link", banner: check.reason, comment: null, siteOrigin }),
          403
        );
      }

      const existing = await env.COMMENTS_DB.prepare(
        `SELECT id, slug, parent_id, author_name, author_email_private, author_badge, body, status, created_at
         FROM comments WHERE id = ?1`
      ).bind(check.id).first();

      if (!existing) {
        return htmlResponse(
          renderModerationPage({
            title: "Already Deleted",
            banner: `Comment #${check.id} is no longer in D1.`,
            comment: null,
            siteOrigin
          }),
          404
        );
      }

      const decision = String(formData.get("decision") || "");

      if (decision === "delete") {
        await env.COMMENTS_DB.prepare(`DELETE FROM comments WHERE id = ?1`).bind(check.id).run();
        console.log(JSON.stringify({ event: "comment_moderated", id: check.id, action: "deleted" }));
        return htmlResponse(
          renderModerationPage({
            title: `Deleted #${check.id}`,
            banner: `Comment #${check.id} from "${existing.author_name}" has been permanently deleted.`,
            comment: null,
            siteOrigin
          })
        );
      }

      if (decision === "approve" || decision === "approve_reply") {
        await env.COMMENTS_DB.prepare(
          `UPDATE comments SET status = 'approved' WHERE id = ?1`
        ).bind(check.id).run();

        let banner = `Comment #${check.id} is now APPROVED and live on ${existing.slug}.`;

        if (decision === "approve_reply") {
          const replyBody = cleanText(formData.get("reply_body"), 2000);
          const replyAuthor = cleanText(formData.get("reply_author") || "Not Another AI Studio", 60);
          const replyBadge = formData.get("reply_badge") === "human_editor" ? "human_editor" : "ai_persona";

          if (replyBody.length >= 2) {
            await env.COMMENTS_DB.prepare(
              `INSERT INTO comments (slug, parent_id, author_name, author_badge, body, status)
               VALUES (?1, ?2, ?3, ?4, ?5, 'approved')`
            ).bind(existing.slug, check.id, replyAuthor, replyBadge, replyBody).run();
            banner = `Comment #${check.id} APPROVED and your official reply (${replyBadge}) is live!`;
          }
        }

        const updated = await env.COMMENTS_DB.prepare(
          `SELECT id, slug, parent_id, author_name, author_email_private, author_badge, body, status, created_at
           FROM comments WHERE id = ?1`
        ).bind(check.id).first();

        console.log(JSON.stringify({ event: "comment_moderated", id: check.id, action: decision }));
        return htmlResponse(
          renderModerationPage({
            title: `Approved #${check.id}`,
            banner,
            comment: updated,
            exp: check.exp,
            sig: check.sig,
            siteOrigin
          })
        );
      }

      return htmlResponse(
        renderModerationPage({
          title: "Unknown Action",
          banner: "Please choose Approve, Approve + Publish Reply, or Delete.",
          comment: existing,
          exp: check.exp,
          sig: check.sig,
          siteOrigin
        }),
        400
      );
    }
  }

  // 4. Admin JSON routes (Bearer token required, constant-time Web Crypto check)
  if (path.startsWith("/api/comments/admin/")) {
    if (!(await isAdmin(request, env))) return json({ error: "Unauthorized" }, 401);

    if (request.method === "GET" && path === "/api/comments/admin/pending") {
      const { results } = await env.COMMENTS_DB.prepare(
        `SELECT id, slug, parent_id, author_name, author_email_private, body, created_at
         FROM comments
         WHERE status = 'pending'
         ORDER BY created_at ASC`
      ).all();
      return json({ pending: results || [] });
    }

    if (request.method === "POST" && path.startsWith("/api/comments/admin/approve/")) {
      const id = Number(path.split("/").pop());
      if (!Number.isInteger(id) || id <= 0) return json({ error: "Invalid ID" }, 400);
      await env.COMMENTS_DB.prepare(
        `UPDATE comments SET status = 'approved' WHERE id = ?1`
      ).bind(id).run();
      return json({ ok: true, id, status: "approved" });
    }

    if (request.method === "POST" && path === "/api/comments/admin/reply") {
      const payload = await request.json();
      const slug = sanitizeSlug(payload.slug);
      const parentId = Number(payload.parent_id);
      const authorName = cleanText(payload.author_name || "Not Another AI Studio", 60);
      const badge = payload.author_badge === "human_editor" ? "human_editor" : "ai_persona";
      const body = cleanText(payload.body, 2000);
      if (!slug || !Number.isInteger(parentId) || !body) {
        return json({ error: "Missing slug, parent_id, or body" }, 400);
      }
      const { meta } = await env.COMMENTS_DB.prepare(
        `INSERT INTO comments (slug, parent_id, author_name, author_badge, body, status)
         VALUES (?1, ?2, ?3, ?4, ?5, 'approved')`
      ).bind(slug, parentId, authorName, badge, body).run();
      return json({ ok: true, id: meta?.last_row_id, status: "approved" }, 201);
    }

    if (request.method === "DELETE") {
      const id = Number(path.split("/").pop());
      if (!Number.isInteger(id) || id <= 0) return json({ error: "Invalid ID" }, 400);
      await env.COMMENTS_DB.prepare(`DELETE FROM comments WHERE id = ?1`).bind(id).run();
      return json({ ok: true, deleted: id });
    }
  }

  return json({ error: "Not found" }, 404);
}

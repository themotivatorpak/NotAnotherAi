/**
 * Cloudflare Worker API Handler — Native Blog Comments & Threaded Replies
 * Expects D1 binding: env.COMMENTS_DB
 * Optional secret: env.MODERATION_TOKEN (for owner approve/reply/delete endpoints)
 *
 * Routes:
 *   GET    /api/comments?slug=<post-slug>        -> Approved threaded comments
 *   POST   /api/comments                         -> Submit new comment (starts 'pending')
 *   GET    /api/comments/admin/pending           -> Owner queue (Bearer MODERATION_TOKEN)
 *   POST   /api/comments/admin/approve/:id       -> Approve comment
 *   POST   /api/comments/admin/reply             -> Post official Human Editor or AI Persona reply
 *   DELETE /api/comments/admin/:id               -> Delete comment (cascades replies)
 */

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function isAdmin(request, env) {
  const expected = env.MODERATION_TOKEN;
  if (!expected) return false;
  const auth = request.headers.get("Authorization") || "";
  return auth === `Bearer ${expected}`;
}

function cleanText(val, maxLen) {
  return String(val || "").trim().replace(/\r\n/g, "\n").slice(0, maxLen);
}

function sanitizeSlug(val) {
  return String(val || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 120);
}

export async function handleCommentsRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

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

  // 2. Public: submit comment or reply (held as 'pending' for moderation)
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

    const { meta } = await env.COMMENTS_DB.prepare(
      `INSERT INTO comments (slug, parent_id, author_name, author_email_private, author_badge, body, status)
       VALUES (?1, ?2, ?3, ?4, 'visitor', ?5, 'pending')`
    ).bind(slug, parentId, authorName, authorEmail, body).run();

    return json({
      ok: true,
      id: meta?.last_row_id,
      status: "pending",
      message: "Thanks! Your comment is awaiting quick review before appearing publicly."
    }, 201);
  }

  // 3. Admin routes (Bearer token required)
  if (path.startsWith("/api/comments/admin/")) {
    if (!isAdmin(request, env)) return json({ error: "Unauthorized" }, 401);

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

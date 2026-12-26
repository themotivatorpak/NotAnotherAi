-- Cloudflare D1 (SQLite) Schema for Not Another AI Studio Blog Comments
-- Run once: wrangler d1 execute nai-blog-comments --file=./worker/comments-schema.sql

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL,
  parent_id INTEGER NULL,
  author_name TEXT NOT NULL,
  author_email_private TEXT NULL,
  author_badge TEXT NOT NULL DEFAULT 'visitor', -- 'visitor' | 'human_editor' | 'ai_persona'
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected'
  ip_hash TEXT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (parent_id) REFERENCES comments(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_comments_slug_status
  ON comments (slug, status, created_at);

CREATE INDEX IF NOT EXISTS idx_comments_parent
  ON comments (parent_id);

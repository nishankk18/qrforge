-- QRForge initial schema (Cloudflare D1 / SQLite).
-- All timestamps are integer milliseconds since the Unix epoch.
-- IDs are opaque strings (nanoid-style, 21 chars) unless noted.

PRAGMA foreign_keys = ON;

-- ───────────────────────── Users & auth ─────────────────────────

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT,
  avatar_url    TEXT,
  google_sub    TEXT UNIQUE,
  is_admin      INTEGER NOT NULL DEFAULT 0,
  marketing_opt_in INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER
);

-- Session id column holds SHA-256(hex) of the random session token; the raw token only lives in the cookie.
CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  user_agent  TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- One-time magic-link tokens. id = SHA-256(hex) of the raw token.
CREATE TABLE auth_tokens (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL COLLATE NOCASE,
  redirect    TEXT,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_auth_tokens_email ON auth_tokens(email);

-- ───────────────────────── Organisations ─────────────────────────

CREATE TABLE orgs (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  -- App-level no-card trial: Advanced limits until trial_ends_at.
  trial_ends_at      INTEGER,
  trial_reminder_sent INTEGER NOT NULL DEFAULT 0,   -- 0 none, 1 "2 days left" sent, 2 "trial ended" sent
  -- Admin override: 'starter' | 'advanced' | 'professional' | NULL
  plan_override      TEXT,
  polar_customer_id  TEXT,
  -- Brand kit: default design JSON applied to new codes (nullable)
  brand_design       TEXT,
  onboarding         TEXT NOT NULL DEFAULT '{}',     -- JSON flags e.g. {"downloaded":true,"testedScan":true}
  created_at         INTEGER NOT NULL
);

CREATE TABLE memberships (
  org_id      TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('owner','admin','editor','viewer')),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX idx_memberships_user ON memberships(user_id);

-- id = SHA-256(hex) of the raw invite token emailed to the invitee.
CREATE TABLE invites (
  id           TEXT PRIMARY KEY,
  public_id    TEXT NOT NULL UNIQUE,              -- non-secret id used in the UI to revoke
  org_id       TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  email        TEXT NOT NULL COLLATE NOCASE,
  role         TEXT NOT NULL CHECK (role IN ('admin','editor','viewer')),
  invited_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at   INTEGER NOT NULL,
  accepted_at  INTEGER,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_invites_org ON invites(org_id);

-- Polar subscriptions (one row per Polar subscription id).
CREATE TABLE subscriptions (
  id                   TEXT PRIMARY KEY,           -- Polar subscription id
  org_id               TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  plan                 TEXT NOT NULL CHECK (plan IN ('starter','advanced','professional')),
  interval             TEXT NOT NULL CHECK (interval IN ('month','year')),
  status               TEXT NOT NULL,              -- Polar status: incomplete|trialing|active|past_due|canceled|unpaid|revoked
  current_period_end   INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  polar_customer_id    TEXT,
  polar_product_id     TEXT,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);
CREATE INDEX idx_subscriptions_org ON subscriptions(org_id);

-- Idempotency for Polar webhooks (webhook-id header).
CREATE TABLE webhook_events (
  id          TEXT PRIMARY KEY,
  type        TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

-- ───────────────────────── QR codes ─────────────────────────

CREATE TABLE folders (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_folders_org ON folders(org_id);

CREATE TABLE design_templates (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  design      TEXT NOT NULL,                        -- Design JSON
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_templates_org ON design_templates(org_id);

CREATE TABLE domains (
  id                     TEXT PRIMARY KEY,
  org_id                 TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  hostname               TEXT NOT NULL UNIQUE COLLATE NOCASE,
  cf_custom_hostname_id  TEXT,
  status                 TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','failed')),
  verification           TEXT,                      -- JSON: DNS records the customer must add
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL
);
CREATE INDEX idx_domains_org ON domains(org_id);

CREATE TABLE qr_codes (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  folder_id    TEXT REFERENCES folders(id) ON DELETE SET NULL,
  name         TEXT NOT NULL,
  type         TEXT NOT NULL,                       -- QrType id, see packages/shared qr-types
  mode         TEXT NOT NULL CHECK (mode IN ('static','dynamic')),
  slug         TEXT UNIQUE,                         -- dynamic codes only (case-sensitive short id)
  domain_id    TEXT REFERENCES domains(id) ON DELETE SET NULL,
  content      TEXT NOT NULL,                       -- JSON, validated by the type's content schema
  design       TEXT NOT NULL,                       -- Design JSON
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','blocked')),
  rules        TEXT NOT NULL DEFAULT '{}',          -- JSON Rules (expiry, scan limit, password hash, schedule, geo/device/lang/AB)
  utm          TEXT,                                -- JSON {source,medium,campaign,term,content} or NULL
  pixels       TEXT,                                -- JSON {metaPixelId, googleTagId} or NULL
  tags         TEXT NOT NULL DEFAULT '[]',          -- JSON string[]
  scan_count   INTEGER NOT NULL DEFAULT 0,
  last_scan_at INTEGER,
  blocked_reason TEXT,
  created_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER                              -- trash; purged 30 days later by cron
);
CREATE INDEX idx_codes_org ON qr_codes(org_id, deleted_at, updated_at);
CREATE INDEX idx_codes_folder ON qr_codes(folder_id);

-- Raw scan events. No IP addresses are stored.
-- visitor = HMAC-SHA256(SESSION_SECRET, day || ip || user-agent || code_id), truncated; rotates daily.
CREATE TABLE scans (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  code_id     TEXT NOT NULL,
  org_id      TEXT NOT NULL,
  ts          INTEGER NOT NULL,
  country     TEXT,
  region      TEXT,
  city        TEXT,
  device      TEXT,          -- mobile|tablet|desktop|other
  os          TEXT,          -- iOS|Android|Windows|macOS|Linux|Other
  browser     TEXT,          -- Safari|Chrome|Samsung Internet|Firefox|Edge|Other
  lang        TEXT,          -- primary Accept-Language tag, e.g. "en"
  visitor     TEXT,
  is_unique   INTEGER NOT NULL DEFAULT 1,
  variant     TEXT           -- which destination was served (rule id / 'default')
);
CREATE INDEX idx_scans_code_ts ON scans(code_id, ts);
CREATE INDEX idx_scans_org_ts ON scans(org_id, ts);
CREATE INDEX idx_scans_visitor ON scans(code_id, visitor);

-- Monthly scan counter for plan scan limits (Starter: 10k/month).
CREATE TABLE usage_monthly (
  org_id  TEXT NOT NULL,
  month   TEXT NOT NULL,     -- 'YYYY-MM' (UTC)
  scans   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, month)
);

-- Responses from "feedback" type landing pages.
CREATE TABLE feedback (
  id          TEXT PRIMARY KEY,
  code_id     TEXT NOT NULL REFERENCES qr_codes(id) ON DELETE CASCADE,
  org_id      TEXT NOT NULL,
  rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment     TEXT,
  email       TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_feedback_code ON feedback(code_id, created_at);

-- ───────────────────────── Support & safety ─────────────────────────

CREATE TABLE tickets (
  id          TEXT PRIMARY KEY,
  org_id      TEXT,
  user_id     TEXT,
  name        TEXT NOT NULL,
  email       TEXT NOT NULL,
  topic       TEXT NOT NULL,
  code_link   TEXT,
  message     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','closed')),
  priority    TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','high')),
  attachment_key TEXT,                              -- R2 key of optional screenshot
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX idx_tickets_status ON tickets(status, created_at);

CREATE TABLE ticket_messages (
  id          TEXT PRIMARY KEY,
  ticket_id   TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author      TEXT NOT NULL CHECK (author IN ('customer','staff')),
  body        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE TABLE article_votes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  slug        TEXT NOT NULL,
  helpful     INTEGER NOT NULL CHECK (helpful IN (0,1)),
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_votes_slug ON article_votes(slug);

-- Admin-managed abuse list (exact hostnames or registrable domains).
CREATE TABLE blocked_domains (
  hostname    TEXT PRIMARY KEY COLLATE NOCASE,
  reason      TEXT,
  created_at  INTEGER NOT NULL
);

-- Free-tier cost and abuse hardening.
-- All timestamps are integer milliseconds since the Unix epoch.
--
-- Run this early: rebuilding `scans` rewrites every existing row (about 5 D1 row writes per stored scan).

-- ───────────────────────── scans: fewer writes per recorded scan ─────────────────────────
-- Before: `id INTEGER PRIMARY KEY AUTOINCREMENT` (+1 sqlite_sequence write per insert) and four indexes, so one scan
-- cost 6 row writes in this table alone. After: plain rowid primary key (still increasing, because new rows always
-- get max(id)+1 and retention deletes the oldest rows) and three indexes = 4 writes. Retention walks the rowid
-- order (ts grows with id), so idx_scans_ts is no longer needed.
CREATE TABLE scans_new (
  id          INTEGER PRIMARY KEY,
  code_id     TEXT NOT NULL,
  org_id      TEXT NOT NULL,
  ts          INTEGER NOT NULL,
  country     TEXT,
  region      TEXT,
  city        TEXT,
  device      TEXT,
  os          TEXT,
  browser     TEXT,
  lang        TEXT,
  visitor     TEXT,
  is_unique   INTEGER NOT NULL DEFAULT 1,
  variant     TEXT
);
INSERT INTO scans_new (id, code_id, org_id, ts, country, region, city, device, os, browser, lang, visitor, is_unique, variant)
  SELECT id, code_id, org_id, ts, country, region, city, device, os, browser, lang, visitor, is_unique, variant
    FROM scans ORDER BY id;
DROP TABLE scans;
ALTER TABLE scans_new RENAME TO scans;
CREATE INDEX idx_scans_code_ts ON scans(code_id, ts);
CREATE INDEX idx_scans_org_ts ON scans(org_id, ts);
-- is_unique ("first scan of this code by this visitor today") stays a single index seek.
CREATE INDEX idx_scans_visitor ON scans(code_id, visitor);

-- ───────────────────────── daily analytics rollups ─────────────────────────
-- One row per code and UTC day, written once by the daily cron for every finished day. The dashboard reads these
-- rows for past days and the raw `scans` table only for the rows the cron has not rolled up yet (cron_state
-- 'scan_rollup' = {"id": last rolled-up scan id, "ts": start of the first day that is not rolled up}).
CREATE TABLE scan_daily (
  id          INTEGER PRIMARY KEY,
  code_id     TEXT NOT NULL,
  org_id      TEXT NOT NULL,
  day         INTEGER NOT NULL,                -- UTC epoch day (ts / 86400000)
  total       INTEGER NOT NULL DEFAULT 0,
  uniq        INTEGER NOT NULL DEFAULT 0,
  hours       TEXT NOT NULL DEFAULT '{}',      -- {"<utc hour 0-23>": scans}
  geo         TEXT NOT NULL DEFAULT '{}',      -- {"<country>\x1f<city>": scans}
  tech        TEXT NOT NULL DEFAULT '{}'       -- {"<device>\x1f<os>\x1f<browser>\x1f<lang>": scans}
);
CREATE UNIQUE INDEX idx_scan_daily_code ON scan_daily(code_id, day);
CREATE INDEX idx_scan_daily_org ON scan_daily(org_id, day);

-- ───────────────────────── daily counters (email budget, per-IP / per-org daily caps) ─────────────────────────
-- Workers Rate Limiting bindings only count per 10 s / 60 s window and per Cloudflare location, so daily caps and the
-- global email budget live here. One row per (UTC day, key); old days are deleted by the cron.
CREATE TABLE rate_daily (
  day   TEXT NOT NULL,                          -- 'YYYY-MM-DD' (UTC)
  key   TEXT NOT NULL,                          -- e.g. 'email:total', 'magic:ip:1.2.3.4', 'invite:org:<id>'
  n     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, key)
) WITHOUT ROWID;

-- ───────────────────────── support ─────────────────────────
-- Emails are stored lower-case (CreateTicketInputSchema), so plain BINARY indexes serve every lookup.
CREATE INDEX idx_tickets_email ON tickets(email, created_at);
CREATE INDEX idx_tickets_user ON tickets(user_id);

-- Help-article votes as counters: one row write per vote instead of three (row + AUTOINCREMENT + index).
CREATE TABLE article_vote_totals (
  slug  TEXT PRIMARY KEY,
  up    INTEGER NOT NULL DEFAULT 0,
  down  INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
INSERT INTO article_vote_totals (slug, up, down)
  SELECT slug, SUM(helpful), SUM(1 - helpful) FROM article_votes GROUP BY slug;
DROP TABLE article_votes;

-- ───────────────────────── custom domains: proof of ownership ─────────────────────────
-- Each claim gets a random token that must be published as TXT `_qrforge-verify.<hostname>` before the domain can
-- become active. verified_at is set once the TXT record was seen (domains that were already active count as verified).
ALTER TABLE domains ADD COLUMN verify_token TEXT;
ALTER TABLE domains ADD COLUMN verified_at INTEGER;
UPDATE domains SET verified_at = updated_at WHERE status = 'active';

-- ───────────────────────── memberships joined automatically at sign-in ─────────────────────────
-- invited_by = the inviter's user id; join_notice = 1 until the user has seen the "you were added to …" notice.
ALTER TABLE memberships ADD COLUMN invited_by TEXT;
ALTER TABLE memberships ADD COLUMN join_notice INTEGER NOT NULL DEFAULT 0;

-- ───────────────────────── usage counters ─────────────────────────
-- Covering index for the per-mode live code counts (GET /me, plan-limit checks): one index entry per code, no
-- table lookups. Not touched by scan recording (scan_count / last_scan_at are not indexed).
CREATE INDEX idx_codes_org_mode ON qr_codes(org_id, deleted_at, mode);

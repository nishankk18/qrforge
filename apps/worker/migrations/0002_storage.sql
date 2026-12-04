-- Storage quota, cron bookkeeping and a time index on scans.
-- All timestamps are integer milliseconds since the Unix epoch.

-- Bytes of uploaded files (R2 keys under o/<orgId>/) stored for each workspace. Increased by POST /api/uploads,
-- decreased whenever a file is deleted (code/template/brand-kit clean-up and the nightly orphan sweep).
-- Plan limit: limits.storageBytes (Starter 100 MB, Advanced 1 GB, Professional 5 GB). Existing workspaces start at 0.
ALTER TABLE orgs ADD COLUMN storage_bytes INTEGER NOT NULL DEFAULT 0;

-- Small key/value store for resumable cron work (e.g. the R2 orphan sweep remembers the last key it looked at).
CREATE TABLE cron_state (
  key         TEXT PRIMARY KEY,
  value       TEXT,
  updated_at  INTEGER NOT NULL
);

-- Retention (delete raw scans older than 13 months) can now find old rows directly instead of walking rowids.
CREATE INDEX idx_scans_ts ON scans(ts);

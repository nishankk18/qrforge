-- Plan expiry and data retention (product rules of 2026-09-27).
-- All timestamps are integer milliseconds since the Unix epoch.
--
-- When a workspace's effective plan is 'none' (trial over without paying, or the subscription ended), everything
-- stops: dynamic codes show an "expired" page, its files are not served and the dashboard is locked. Its data is kept
-- for DATA_RETENTION_AFTER_EXPIRY_DAYS (365) after expired_at, then the daily cron deletes it. Renewing before that
-- restores everything with the same short links.

-- When the workspace was first seen without an active plan (recorded by the daily cron; cleared by the cron, the Polar
-- webhook or an admin change as soon as access returns). NULL = active, or expired but not recorded yet.
ALTER TABLE orgs ADD COLUMN expired_at INTEGER;

-- Expiry emails already sent for the current expiry (reset to 0 when access returns):
-- 0 none · 1 "plan ended" · 2 "deleted in 30 days" · 3 "deleted in 7 days" (the wipe waits for 3).
ALTER TABLE orgs ADD COLUMN expiry_notice INTEGER NOT NULL DEFAULT 0;

-- Every expiry query of the cron is a range read on this index: newly expired workspaces
-- (expired_at IS NULL AND trial_ends_at <= now), recorded ones (expired_at IS NOT NULL), notices due
-- (expired_at <= now - N days) and the retention wipe (expired_at <= now - 365 days).
CREATE INDEX idx_orgs_expiry ON orgs(expired_at, trial_ends_at);

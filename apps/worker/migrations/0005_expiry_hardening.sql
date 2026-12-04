-- Expiry & data-retention hardening (review of 2026-09-28).
-- All timestamps are integer milliseconds since the Unix epoch.

-- ───────────────────────── renewals in progress (WIPE-01) ─────────────────────────
-- Last time an owner or admin opened a Polar checkout (POST /api/billing/checkout) or the customer portal
-- (POST /api/billing/portal). The retention wipe leaves a workspace alone for 24 hours after it, so a payment that is
-- still going through (its webhook not in yet) never loses the workspace.
ALTER TABLE orgs ADD COLUMN checkout_started_at INTEGER;

-- ───────────────────────── expiry emails: claim ≠ delivery (WIPE-02) ─────────────────────────
-- expiry_notice now holds the last expiry email that was really DELIVERED. While a run sends one, it is claimed here
-- (the claim time); a claim older than an hour belongs to a run that died and is released by the next run.
ALTER TABLE orgs ADD COLUMN expiry_notice_claimed_at INTEGER;
-- When the final warning ("deleted in 7 days") was delivered for the current expiry. The wipe needs it, at least a
-- day old.
ALTER TABLE orgs ADD COLUMN final_notice_sent_at INTEGER;
-- The 0004 code recorded the final stage BEFORE sending, so a stored 3 does not prove delivery: send it again.
UPDATE orgs SET expiry_notice = 2 WHERE expiry_notice >= 3;

-- ───────────────────────── the date the owners were given (WIPE-04) ─────────────────────────
-- The last UTC day (00:00 UTC, ms) on which the data is kept, as stated in the latest deletion email (never lowered).
-- The wipe waits until max(this, the UTC day on which the 365 days run out) is over.
ALTER TABLE orgs ADD COLUMN data_kept_until INTEGER;

-- ───────────────────────── real end date or estimate (TRUTH-08) ─────────────────────────
-- 1 when expired_at is the real end of the plan (a trial end, a subscription period end, an admin change), 0 when it
-- is an estimate (backdated at most 30 days, or "when the cron noticed"). NULL while nothing is recorded.
ALTER TABLE orgs ADD COLUMN expired_at_exact INTEGER;
UPDATE orgs SET expired_at_exact =
  CASE WHEN expired_at = trial_ends_at
         OR EXISTS (SELECT 1 FROM subscriptions s WHERE s.org_id = orgs.id AND s.current_period_end = orgs.expired_at)
       THEN 1 ELSE 0 END
  WHERE expired_at IS NOT NULL;

-- ───────────────────────── retired short links (LOCK-2) ─────────────────────────
-- Slugs of dynamic codes that were deleted for good (retention wipe, trash purge, permanent delete, account
-- deletion). They stay taken forever, so nobody can re-register a deleted business's printed short link.
CREATE TABLE retired_slugs (
  slug        TEXT PRIMARY KEY,
  retired_at  INTEGER NOT NULL
) WITHOUT ROWID;

/**
 * Global upgrade-dialog state. Opened automatically for every 402 `plan_limit` ApiError (see handleApiErrorGlobally;
 * a 402 `plan_expired` shows the "Your plan has ended" lock screen instead), or manually:
 *   openUpgradeDialog({ reason: 'feature', limit: 'smartRedirects' })
 */
import type { FeatureKey, LimitKey } from '@qrforge/shared';
import { useSyncExternalStore } from 'react';

export interface UpgradeRequest {
  /** plan_limit = a limit/feature blocked an action; plan_expired = plan ended; feature = user clicked an upsell. */
  reason: 'plan_limit' | 'plan_expired' | 'feature';
  /** Limit or feature that triggered it. */
  limit?: LimitKey | FeatureKey;
  /** Server message (shown as-is). */
  message?: string;
}

let current: UpgradeRequest | null = null;
const subscribers = new Set<() => void>();

function emit() {
  for (const s of subscribers) s();
}

export function openUpgradeDialog(request: UpgradeRequest): void {
  current = request;
  emit();
}

export function closeUpgradeDialog(): void {
  if (current === null) return;
  current = null;
  emit();
}

/** Current request outside React (null = closed). */
export function getUpgradeRequest(): UpgradeRequest | null {
  return current;
}

function subscribe(cb: () => void) {
  subscribers.add(cb);
  return () => subscribers.delete(cb);
}

/** Current request (null = closed). */
export function useUpgradeRequest(): UpgradeRequest | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}

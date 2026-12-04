/**
 * Phone-frame preview of what people see after scanning.
 *
 * - Saved dynamic code (`shortUrl` given): iframes `${shortUrl}?preview=1`. The worker renders the real page
 *   without recording a scan or asking for the password, and allows APP_URL as frame ancestor.
 * - Otherwise: a lightweight React approximation per hosted type (LandingMock), or — for redirect types and
 *   static codes — a card that says what scanning does ("Opens example.com").
 */
import {
  QR_TYPES,
  dynamicTargetUrl,
  hostnameOf,
  isHostedType,
  isSafeHttpUrl,
  safeParseContent,
  type QrMode,
  type QrTypeId,
} from '@qrforge/shared';
import { useMemo, useState, type ReactNode } from 'react';
import { usePlan } from '../../shell';
import { Button, Icon, cn, type IconName } from '../../ui';
import { LandingMock, hasLandingMock } from './LandingMock';

export interface LandingPreviewProps {
  type: QrTypeId;
  content: Record<string, unknown>;
  shortUrl?: string | null;
  className?: string;
  /** Static codes have no landing page; defaults to 'dynamic'. */
  mode?: QrMode;
}

interface Outcome {
  icon: IconName;
  title: string;
  detail?: string;
}

const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** What scanning does for types without a hosted page (and static codes). Exported for tests/other views. */
export function scanOutcome(type: QrTypeId, mode: QrMode, content: Record<string, unknown>): Outcome {
  const parsed = safeParseContent(type, content);
  const c = (parsed.success ? parsed.data : content) as Record<string, unknown>;
  switch (type) {
    case 'url': {
      const url = s(c.url);
      return { icon: 'link', title: url ? `Opens ${hostnameOf(url) ?? url}` : 'Opens your website', detail: url || undefined };
    }
    case 'email':
      return { icon: 'mail', title: s(c.to) ? `Opens a new email to ${s(c.to)}` : 'Opens a new email', detail: s(c.subject) || undefined };
    case 'sms':
      return { icon: 'message', title: s(c.number) ? `Opens a text message to ${s(c.number)}` : 'Opens a text message', detail: s(c.message) || undefined };
    case 'phone':
      return { icon: 'phone', title: s(c.number) ? `Calls ${s(c.number)}` : 'Calls your number' };
    case 'whatsapp':
      return { icon: 'message-circle', title: s(c.number) ? `Opens a WhatsApp chat with ${s(c.number)}` : 'Opens a WhatsApp chat', detail: s(c.message) || undefined };
    case 'location': {
      const where = s(c.query) || (typeof c.lat === 'number' && typeof c.lng === 'number' ? `${c.lat}, ${c.lng}` : '');
      return {
        icon: 'map-pin',
        title: mode === 'dynamic' ? 'Opens Google Maps' : 'Opens the maps app',
        detail: where || undefined,
      };
    }
    case 'wifi':
      return { icon: 'wifi', title: s(c.ssid) ? `Joins the WiFi network ${s(c.ssid)}` : 'Joins your WiFi network', detail: 'No typing needed' };
    case 'vcard':
      return {
        icon: 'contact',
        title: 'Shows a contact card to save',
        detail: [s(c.firstName), s(c.lastName)].filter(Boolean).join(' ') || undefined,
      };
    case 'event':
      return { icon: 'calendar', title: 'Adds the event to the calendar', detail: s(c.title) || undefined };
    case 'text':
      return { icon: 'type', title: 'Shows this text', detail: s(c.text) ? s(c.text).slice(0, 160) : undefined };
    default:
      return { icon: QR_TYPES[type].icon as IconName, title: `Opens your ${QR_TYPES[type].label.toLowerCase()} page` };
  }
}

function PhoneFrame({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="relative mx-auto w-full max-w-[300px] rounded-[40px] border-[10px] border-ink bg-ink shadow-pop"
    >
      <div aria-hidden="true" className="absolute left-1/2 top-1.5 z-10 h-4 w-20 -translate-x-1/2 rounded-full bg-ink" />
      <div className="relative aspect-[9/19] overflow-hidden rounded-[30px] bg-paper-2">{children}</div>
    </div>
  );
}

function OutcomeCard({ outcome, note }: { outcome: Outcome; note?: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <span className="inline-flex h-14 w-14 items-center justify-center rounded-[16px] bg-accent-soft text-accent-ink">
        <Icon name={outcome.icon} size={26} />
      </span>
      <p className="m-0 break-words font-display text-[18px] font-bold leading-snug text-ink">{outcome.title}</p>
      {outcome.detail && <p className="m-0 line-clamp-4 break-all text-[13px] text-muted">{outcome.detail}</p>}
      {note && <p className="m-0 mt-2 text-[12px] text-muted">{note}</p>}
    </div>
  );
}

export function LandingPreview({ type, content, shortUrl, className, mode = 'dynamic' }: LandingPreviewProps) {
  const plan = usePlan();
  const [reloadKey, setReloadKey] = useState(0);
  const hosted = mode === 'dynamic' && isHostedType(type);
  const showBranding = !(plan?.features.removeBranding ?? false);

  const frameSrc = useMemo(() => {
    if (!shortUrl || !isSafeHttpUrl(shortUrl)) return null;
    const u = new URL(shortUrl);
    u.searchParams.set('preview', '1');
    return u.toString();
  }, [shortUrl]);

  // Never give a framed page our own origin: drop allow-same-origin if the short host equals the app host.
  const sandbox = useMemo(() => {
    const base = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';
    if (!frameSrc || typeof window === 'undefined') return base;
    return new URL(frameSrc).origin === window.location.origin ? base : `${base} allow-same-origin`;
  }, [frameSrc]);

  const label = 'Preview of what people see after scanning';

  return (
    <div className={cn('flex flex-col items-center gap-3', className)}>
      <PhoneFrame label={label}>
        {frameSrc && mode === 'dynamic' ? (
          <iframe
            key={reloadKey}
            src={frameSrc}
            title="Landing page preview"
            sandbox={sandbox}
            referrerPolicy="no-referrer"
            loading="lazy"
            className="h-full w-full border-0 bg-surface"
          />
        ) : hosted && hasLandingMock(type) ? (
          <div className="h-full overflow-y-auto scrollbar-thin" tabIndex={0} aria-label="Scrollable page preview">
            <LandingMock type={type} content={content} showBranding={showBranding} />
          </div>
        ) : (
          <OutcomeCard
            outcome={scanOutcome(type, mode, content)}
            note={
              mode === 'static'
                ? 'Static code: the phone handles it directly, no page in between.'
                : dynamicNote(type, content)
            }
          />
        )}
      </PhoneFrame>
      {frameSrc && mode === 'dynamic' && (
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" leftIcon="refresh" onClick={() => setReloadKey((k) => k + 1)}>
            Reload preview
          </Button>
          <a
            href={frameSrc}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-sm font-medium"
          >
            Open in new tab
            <Icon name="external" size={14} />
          </a>
        </div>
      )}
      {!frameSrc && hosted && (
        <p className="m-0 max-w-[300px] text-center text-[13px] text-muted">
          A close preview. The real page is ready once you save.
        </p>
      )}
    </div>
  );
}

/** Extra line for dynamic redirect codes: the exact target when the content is complete. */
function dynamicNote(type: QrTypeId, content: Record<string, unknown>): string | undefined {
  const parsed = safeParseContent(type, content);
  if (!parsed.success) return 'Fill in the form to see where it goes.';
  const target = dynamicTargetUrl(type, parsed.data);
  return target ? 'Dynamic code: you can change where it goes at any time.' : undefined;
}

/**
 * Lightweight React approximations of the hosted landing pages (worker-rendered HTML in production), used by
 * LandingPreview before a code is saved. They mirror the layout of the real pages (hero in the theme colour,
 * mobile-first cards, footer) and render every user string as plain React text (auto-escaped).
 * Nothing here is interactive: buttons are drawn as spans so keyboard users don't tab into a picture.
 */
import { contrastRatio } from '@qrforge/qr';
import {
  BRAND,
  COLORS,
  SOCIAL_NETWORK_LABELS,
  couponEnded,
  isHexColor,
  parseVideoEmbed,
  type QrTypeId,
  type SocialNetwork,
} from '@qrforge/shared';
import type { CSSProperties, ReactNode } from 'react';
import { fileUrl } from '../../api/client';
import { Icon, cn, type IconName } from '../../ui';

type Loose = Record<string, unknown>;

const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const list = <T = Loose,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** White or ink text, whichever reads better on the theme colour. */
export function onColor(bg: string): string {
  try {
    return contrastRatio('#FFFFFF', bg) >= 3 ? '#FFFFFF' : COLORS.ink;
  } catch {
    return '#FFFFFF';
  }
}

export function themeOf(content: Loose): string {
  const t = s(content.theme);
  return isHexColor(t) ? t : COLORS.accent;
}

interface MockProps {
  content: Loose;
  theme: string;
}

function Hero({
  theme,
  eyebrow,
  title,
  subtitle,
  image,
  round,
}: {
  theme: string;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  image?: string;
  round?: boolean;
}) {
  const fg = onColor(theme);
  return (
    <div className="flex flex-col justify-end gap-1.5 px-5 pb-5 pt-8" style={{ background: theme, color: fg }}>
      {image && (
        <img
          src={image}
          alt=""
          className={cn('mb-2 h-16 w-16 border-2 border-white/80 bg-white object-cover', round ? 'rounded-full' : 'rounded-[12px]')}
        />
      )}
      {eyebrow && <span className="text-[11px] font-semibold uppercase tracking-[0.08em] opacity-90">{eyebrow}</span>}
      <h3 className="m-0 break-words font-display text-[26px] font-bold leading-[1.08]">{title}</h3>
      {subtitle && <p className="m-0 whitespace-pre-line break-words text-[13px] leading-snug opacity-90">{subtitle}</p>}
    </div>
  );
}

function FakeButton({
  theme,
  children,
  variant = 'solid',
  icon,
}: {
  theme: string;
  children: ReactNode;
  variant?: 'solid' | 'outline';
  icon?: IconName;
}) {
  const style: CSSProperties =
    variant === 'solid'
      ? { background: theme, color: onColor(theme) }
      : { border: `1.5px solid ${COLORS.ink}`, color: COLORS.ink };
  return (
    <span
      className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[12px] px-4 text-center text-[14px] font-semibold"
      style={style}
    >
      {icon && <Icon name={icon} size={16} />}
      <span className="truncate">{children}</span>
    </span>
  );
}

function Body({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex flex-col gap-3 px-5 py-4', className)}>{children}</div>;
}

function Muted({ children }: { children: ReactNode }) {
  return <p className="m-0 whitespace-pre-line break-words text-[13px] leading-snug text-muted">{children}</p>;
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="m-0 rounded-[10px] border border-dashed border-line-2 px-3 py-4 text-center text-[13px] text-muted">{children}</p>;
}

// ───────────────────────── per type ─────────────────────────

function MenuMock({ content, theme }: MockProps) {
  const sections = list<{ name?: string; items?: Loose[] }>(content.sections);
  const currency = s(content.currency);
  const price = (p: string) => (p && currency && !p.startsWith(currency) ? `${currency}${/^[A-Za-z]/.test(currency) ? ' ' : ''}${p}` : p);
  return (
    <>
      <Hero
        theme={theme}
        eyebrow={s(content.businessName) || 'Business name'}
        title={s(content.title) || 'Menu'}
        subtitle={s(content.hours)}
        image={s(content.logoKey) ? fileUrl(s(content.logoKey)) : undefined}
      />
      {sections.length > 1 && (
        <div className="flex gap-2 overflow-hidden border-b border-line px-4 py-3">
          {sections.map((sec, i) => (
            <span
              key={i}
              className={cn(
                'shrink-0 rounded-full px-3 py-1.5 text-[12px]',
                i === 0 ? 'bg-ink font-semibold text-white' : 'border border-line bg-surface',
              )}
            >
              {s(sec.name) || `Section ${i + 1}`}
            </span>
          ))}
        </div>
      )}
      <Body className="gap-0 py-2">
        {sections.map((sec, i) => (
          <div key={i} className="py-2">
            <h4 className="m-0 pb-1 pt-2 font-display text-[16px] font-bold">{s(sec.name) || `Section ${i + 1}`}</h4>
            {list(sec.items).map((it, j) => (
              <div key={j} className="flex gap-3 border-b border-[#EFECE4] py-2.5">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="break-words text-[14px] font-semibold">{s(it.name) || 'Dish'}</span>
                  {s(it.description) && <span className="break-words text-[12px] leading-snug text-muted">{s(it.description)}</span>}
                  {list<string>(it.tags).length > 0 && (
                    <span className="flex flex-wrap gap-1 pt-0.5">
                      {list<string>(it.tags).map((t, k) => (
                        <span key={k} className="rounded-full bg-sand px-2 py-0.5 text-[10px] text-body">
                          {String(t)}
                        </span>
                      ))}
                    </span>
                  )}
                </div>
                {s(it.price) && <span className="shrink-0 text-[14px] font-semibold">{price(s(it.price))}</span>}
              </div>
            ))}
          </div>
        ))}
        {sections.length === 0 && <Empty>Your dishes appear here.</Empty>}
      </Body>
      {(s(content.phone) || s(content.mapsUrl)) && (
        <div className="flex gap-2 px-5 pb-4">
          {s(content.phone) && <FakeButton theme={theme}>Call to book</FakeButton>}
          {s(content.mapsUrl) && (
            <FakeButton theme={theme} variant="outline">
              Directions
            </FakeButton>
          )}
        </div>
      )}
    </>
  );
}

function VCardMock({ content, theme }: MockProps) {
  const name = [s(content.firstName), s(content.lastName)].filter(Boolean).join(' ') || 'Your name';
  const role = [s(content.title), s(content.org)].filter(Boolean).join(' · ');
  const phones = list(content.phones).filter((p) => s(p.number));
  const emails = list(content.emails).filter((e) => s(e.email));
  const addr = (content.address ?? {}) as Loose;
  const address = [s(addr.street), [s(addr.postcode), s(addr.city)].filter(Boolean).join(' '), s(addr.region), s(addr.country)]
    .filter(Boolean)
    .join(', ');
  const rows: { icon: IconName; label: string; value: string }[] = [
    ...phones.map((p) => ({ icon: 'phone' as IconName, label: s(p.label) || 'Phone', value: s(p.number) })),
    ...emails.map((e) => ({ icon: 'mail' as IconName, label: s(e.label) || 'Email', value: s(e.email) })),
    ...(s(content.website) ? [{ icon: 'globe' as IconName, label: 'Website', value: s(content.website) }] : []),
    ...(address ? [{ icon: 'map-pin' as IconName, label: 'Address', value: address }] : []),
  ];
  const initials = name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <>
      <div className="flex flex-col items-center gap-2 px-5 pb-5 pt-8 text-center" style={{ background: theme, color: onColor(theme) }}>
        {s(content.photoKey) ? (
          <img src={fileUrl(s(content.photoKey))} alt="" className="h-20 w-20 rounded-full border-2 border-white/80 object-cover" />
        ) : (
          <span className="inline-flex h-20 w-20 items-center justify-center rounded-full bg-white/20 font-display text-2xl font-bold">
            {initials || '?'}
          </span>
        )}
        <h3 className="m-0 break-words font-display text-[24px] font-bold leading-tight">{name}</h3>
        {role && <p className="m-0 text-[13px] opacity-90">{role}</p>}
      </div>
      <Body>
        <FakeButton theme={theme} icon="download">
          Save contact
        </FakeButton>
        <div className="flex flex-col divide-y divide-line rounded-[12px] border border-line bg-surface">
          {rows.map((r, i) => (
            <div key={i} className="flex items-start gap-3 px-3 py-2.5">
              <Icon name={r.icon} size={16} className="mt-0.5 text-muted" />
              <span className="flex min-w-0 flex-col">
                <span className="text-[11px] text-muted">{r.label}</span>
                <span className="break-words text-[13px]">{r.value}</span>
              </span>
            </div>
          ))}
          {rows.length === 0 && <p className="m-0 px-3 py-3 text-[13px] text-muted">Phone numbers and emails appear here.</p>}
        </div>
        {s(content.note) && <Muted>{s(content.note)}</Muted>}
      </Body>
    </>
  );
}

function LinksMock({ content, theme }: MockProps) {
  const links = list(content.links);
  return (
    <>
      <Hero
        theme={theme}
        title={s(content.title) || 'Your title'}
        subtitle={s(content.bio)}
        image={s(content.avatarKey) ? fileUrl(s(content.avatarKey)) : undefined}
        round
      />
      <Body>
        {links.map((l, i) => (
          <FakeButton key={i} theme={theme} variant={i === 0 ? 'solid' : 'outline'}>
            {s(l.label) || `Link ${i + 1}`}
          </FakeButton>
        ))}
        {links.length === 0 && <Empty>Your links appear here.</Empty>}
      </Body>
    </>
  );
}

function SocialMock({ content, theme }: MockProps) {
  const profiles = list(content.profiles);
  return (
    <>
      <Hero
        theme={theme}
        title={s(content.title) || 'Your title'}
        subtitle={s(content.bio)}
        image={s(content.avatarKey) ? fileUrl(s(content.avatarKey)) : undefined}
        round
      />
      <Body>
        {profiles.map((p, i) => {
          const network = (s(p.network) || 'other') as SocialNetwork;
          return (
            <span key={i} className="flex min-h-[44px] items-center gap-3 rounded-[12px] border border-line bg-surface px-3">
              <span
                className="inline-flex h-8 w-8 items-center justify-center rounded-full"
                style={{ background: theme, color: onColor(theme) }}
              >
                <Icon name={network === 'website' ? 'globe' : 'share'} size={16} />
              </span>
              <span className="flex-1 text-[14px] font-semibold">{SOCIAL_NETWORK_LABELS[network] ?? 'Profile'}</span>
              <Icon name="chevron-right" size={16} className="text-muted" />
            </span>
          );
        })}
        {profiles.length === 0 && <Empty>Your profiles appear here.</Empty>}
      </Body>
    </>
  );
}

function PdfMock({ content, theme }: MockProps) {
  return (
    <>
      <Hero theme={theme} eyebrow="PDF" title={s(content.title) || s(content.fileName) || 'Your document'} />
      <Body>
        {s(content.description) && <Muted>{s(content.description)}</Muted>}
        <span className="flex items-center gap-3 rounded-[12px] border border-line bg-surface px-3 py-3">
          <Icon name="file-text" size={22} className="text-muted" />
          <span className="min-w-0 flex-1 truncate text-[13px]">{s(content.fileName) || 'No file yet'}</span>
        </span>
        <FakeButton theme={theme} icon="external">
          {s(content.buttonLabel) || 'Open PDF'}
        </FakeButton>
      </Body>
    </>
  );
}

function ImagesMock({ content, theme }: MockProps) {
  const keys = list<string>(content.imageKeys).filter((k) => typeof k === 'string' && k);
  return (
    <>
      <Hero theme={theme} title={s(content.title) || 'Gallery'} subtitle={s(content.description)} />
      <Body>
        {keys.length ? (
          <div className="grid grid-cols-2 gap-2">
            {keys.slice(0, 6).map((k, i) => (
              <img
                key={`${k}-${i}`}
                src={fileUrl(k)}
                alt=""
                className={cn('w-full rounded-[10px] bg-paper-2 object-cover', i === 0 ? 'col-span-2 aspect-[4/3]' : 'aspect-square')}
              />
            ))}
          </div>
        ) : (
          <Empty>Your photos appear here.</Empty>
        )}
        {keys.length > 6 && <Muted>+ {keys.length - 6} more</Muted>}
      </Body>
    </>
  );
}

function VideoMock({ content, theme }: MockProps) {
  const embed = parseVideoEmbed(s(content.videoUrl));
  const source = embed ? (embed.provider === 'youtube' ? 'YouTube' : 'Vimeo') : s(content.fileKey) ? 'Your video' : '';
  return (
    <>
      <Hero theme={theme} title={s(content.title) || 'Video'} />
      <Body>
        <span className="relative flex aspect-video w-full items-center justify-center rounded-[12px] bg-ink text-white">
          <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-white/15">
            <Icon name="play" size={22} />
          </span>
          {source && <span className="absolute bottom-2 left-3 text-[11px] opacity-80">{source}</span>}
        </span>
        {s(content.description) && <Muted>{s(content.description)}</Muted>}
      </Body>
    </>
  );
}

function Mp3Mock({ content, theme }: MockProps) {
  return (
    <>
      <div className="flex flex-col items-center gap-3 px-5 pb-5 pt-8 text-center" style={{ background: theme, color: onColor(theme) }}>
        {s(content.coverKey) ? (
          <img src={fileUrl(s(content.coverKey))} alt="" className="aspect-square w-40 rounded-[14px] object-cover shadow-lg" />
        ) : (
          <span className="inline-flex aspect-square w-40 items-center justify-center rounded-[14px] bg-white/15">
            <Icon name="music" size={40} />
          </span>
        )}
        <h3 className="m-0 break-words font-display text-[22px] font-bold leading-tight">{s(content.title) || 'Title'}</h3>
        {s(content.artist) && <p className="m-0 text-[13px] opacity-90">{s(content.artist)}</p>}
      </div>
      <Body>
        <span className="flex items-center gap-3 rounded-[12px] border border-line bg-surface px-3 py-3">
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-full" style={{ background: theme, color: onColor(theme) }}>
            <Icon name="play" size={16} />
          </span>
          <span className="h-1.5 flex-1 rounded-full bg-line">
            <span className="block h-full w-1/3 rounded-full" style={{ background: theme }} />
          </span>
          <span className="tabular text-[11px] text-muted">0:00</span>
        </span>
      </Body>
    </>
  );
}

/** Today's 'YYYY-MM-DD' in the browser's zone (the preview stands in for a visitor who is where the viewer is). */
export function localTodayKey(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function CouponMock({ content, theme }: MockProps) {
  const expires = s(content.expiresOn);
  let expiresText = '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(expires)) {
    const d = new Date(`${expires}T12:00:00`);
    expiresText = d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  }
  // Same rule as the live page (worker scan/landing.ts): the offer ends after its last day where the visitor is;
  // an ended coupon hides its code and button.
  const ended = !!expiresText && couponEnded(expires, localTodayKey());
  return (
    <>
      <Hero theme={theme} eyebrow={s(content.businessName) || 'Business name'} title={s(content.headline) || 'Your offer'} />
      <Body>
        {s(content.description) && <Muted>{s(content.description)}</Muted>}
        {s(content.code) && !ended && (
          <span className="flex flex-col items-center gap-1 rounded-[12px] border-2 border-dashed px-3 py-3" style={{ borderColor: theme }}>
            <span className="text-[11px] text-muted">Your code</span>
            <span className="font-mono text-[20px] font-medium tracking-wider">{s(content.code).toUpperCase()}</span>
          </span>
        )}
        {expiresText &&
          (ended ? (
            <p className="m-0 text-center text-[12px] font-medium text-danger">This offer ended on {expiresText}.</p>
          ) : (
            <p className="m-0 text-center text-[12px] text-muted">Valid until {expiresText}</p>
          ))}
        {s(content.buttonUrl) && !ended && <FakeButton theme={theme}>{s(content.buttonLabel) || 'Use offer'}</FakeButton>}
        {s(content.terms) && <p className="m-0 whitespace-pre-line text-[11px] leading-snug text-muted">{s(content.terms)}</p>}
      </Body>
    </>
  );
}

function formatEventDate(start: string, end: string): string {
  if (!start) return 'Date and time';
  const allDay = /^\d{4}-\d{2}-\d{2}$/.test(start);
  const parse = (v: string) => new Date(allDay ? `${v}T12:00:00` : v);
  const a = parse(start);
  if (Number.isNaN(a.getTime())) return start;
  const dateOpts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' };
  const timeOpts: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
  let text = allDay ? a.toLocaleDateString(undefined, dateOpts) : `${a.toLocaleDateString(undefined, dateOpts)}, ${a.toLocaleTimeString(undefined, timeOpts)}`;
  if (end) {
    const b = parse(end);
    if (!Number.isNaN(b.getTime())) {
      const sameDay = a.toDateString() === b.toDateString();
      text += allDay
        ? sameDay
          ? ''
          : ` – ${b.toLocaleDateString(undefined, dateOpts)}`
        : ` – ${sameDay ? b.toLocaleTimeString(undefined, timeOpts) : `${b.toLocaleDateString(undefined, dateOpts)}, ${b.toLocaleTimeString(undefined, timeOpts)}`}`;
    }
  }
  return text;
}

function EventMock({ content, theme }: MockProps) {
  return (
    <>
      <Hero theme={theme} eyebrow="Event" title={s(content.title) || 'Event name'} />
      <Body>
        <span className="flex items-start gap-3">
          <Icon name="calendar" size={18} className="mt-0.5 text-muted" />
          <span className="text-[13px]">{formatEventDate(s(content.start), s(content.end))}</span>
        </span>
        {s(content.location) && (
          <span className="flex items-start gap-3">
            <Icon name="map-pin" size={18} className="mt-0.5 text-muted" />
            <span className="break-words text-[13px]">{s(content.location)}</span>
          </span>
        )}
        {s(content.description) && <Muted>{s(content.description)}</Muted>}
        <FakeButton theme={theme} icon="calendar">
          Add to calendar
        </FakeButton>
        {s(content.url) && (
          <FakeButton theme={theme} variant="outline">
            More info
          </FakeButton>
        )}
      </Body>
    </>
  );
}

function FeedbackMock({ content, theme }: MockProps) {
  return (
    <>
      <Hero theme={theme} eyebrow={s(content.businessName) || 'Business name'} title={s(content.question) || 'Your question'} />
      <Body>
        <span className="flex justify-center gap-2 py-1" aria-hidden="true">
          {[1, 2, 3, 4, 5].map((n) => (
            <Icon key={n} name="star" size={30} style={{ color: n <= 4 ? theme : COLORS.line2 }} />
          ))}
        </span>
        <span className="block min-h-[64px] rounded-[10px] border border-line-2 bg-surface px-3 py-2 text-[13px] text-muted">
          Tell us more (optional)
        </span>
        {!!content.askEmail && (
          <span className="block rounded-[10px] border border-line-2 bg-surface px-3 py-2.5 text-[13px] text-muted">
            Your email (optional)
          </span>
        )}
        <FakeButton theme={theme}>Send feedback</FakeButton>
      </Body>
    </>
  );
}

function TextMock({ content, theme }: MockProps) {
  return (
    <>
      <div className="h-2" style={{ background: theme }} />
      <Body className="py-6">
        <p className="m-0 whitespace-pre-wrap break-words text-[15px] leading-relaxed">{s(content.text) || 'Your text appears here.'}</p>
      </Body>
    </>
  );
}

function AppStoreMock({ content, theme }: MockProps) {
  return (
    <>
      <div className="flex flex-col items-center gap-3 px-5 pb-5 pt-10 text-center" style={{ background: theme, color: onColor(theme) }}>
        {s(content.iconKey) ? (
          <img src={fileUrl(s(content.iconKey))} alt="" className="h-20 w-20 rounded-[20px] bg-white object-cover shadow-md" />
        ) : (
          <span className="inline-flex h-20 w-20 items-center justify-center rounded-[20px] bg-white/20">
            <Icon name="smartphone" size={32} />
          </span>
        )}
        <h3 className="m-0 break-words font-display text-[22px] font-bold leading-tight">{s(content.appName) || 'App name'}</h3>
        {s(content.description) && <p className="m-0 text-[13px] opacity-90">{s(content.description)}</p>}
      </div>
      <Body>
        {s(content.iosUrl) && (
          <FakeButton theme={COLORS.ink} icon="smartphone">
            Download on the App Store
          </FakeButton>
        )}
        {s(content.androidUrl) && (
          <FakeButton theme={COLORS.ink} icon="smartphone">
            Get it on Google Play
          </FakeButton>
        )}
        {s(content.fallbackUrl) && (
          <FakeButton theme={theme} variant="outline">
            Visit website
          </FakeButton>
        )}
        {!s(content.iosUrl) && !s(content.androidUrl) && !s(content.fallbackUrl) && <Empty>Store buttons appear here.</Empty>}
        <p className="m-0 text-center text-[11px] text-muted">Phones go straight to their store.</p>
      </Body>
    </>
  );
}

const MOCKS: Partial<Record<QrTypeId, (p: MockProps) => ReactNode>> = {
  menu: MenuMock,
  vcard: VCardMock,
  links: LinksMock,
  social: SocialMock,
  pdf: PdfMock,
  images: ImagesMock,
  video: VideoMock,
  mp3: Mp3Mock,
  coupon: CouponMock,
  event: EventMock,
  feedback: FeedbackMock,
  text: TextMock,
  appstore: AppStoreMock,
};

export function hasLandingMock(type: QrTypeId): boolean {
  return !!MOCKS[type];
}

/** The approximated page for a hosted type (null for types without a page). */
export function LandingMock({
  type,
  content,
  showBranding = true,
}: {
  type: QrTypeId;
  content: Loose;
  showBranding?: boolean;
}) {
  const Mock = MOCKS[type];
  if (!Mock) return null;
  const theme = themeOf(content);
  return (
    <div className="flex min-h-full flex-col bg-paper-2 text-ink">
      <div className="flex-1">
        <Mock content={content} theme={theme} />
      </div>
      {showBranding && <p className="m-0 pb-4 pt-2 text-center text-[11px] text-muted">{BRAND.madeWith}</p>}
    </div>
  );
}

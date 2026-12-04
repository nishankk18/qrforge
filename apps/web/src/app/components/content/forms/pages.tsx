/**
 * Content forms for hosted page types: links, social, appstore, coupon, feedback, event.
 */
import { SOCIAL_NETWORKS, SOCIAL_NETWORK_LABELS, type SocialNetwork } from '@qrforge/shared';
import { useMemo, useState } from 'react';
import { Button, Field, Input, Select, Switch } from '../../../ui';
import { FileUpload } from '../FileUpload';
import { arr, FormSection, Row, RowToolbar, str, TextAreaField, TextField, type FormCtx } from '../fields';
import { localTimeZone, moveItem, removeItem } from '../model';
import { autoPrefixUrl } from './basic';

/** Link-list buttons may also be mailto:/tel: links, so only bare domains get https://. */
function prefixLink(value: string): string {
  const v = value.trim();
  if (!v || /^(mailto|tel):/i.test(v) || /^[a-z][a-z0-9+.-]*:/i.test(v)) return v;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return `mailto:${v}`;
  return autoPrefixUrl(v);
}

function AvatarUpload({ ctx, label = 'Profile picture (optional)' }: { ctx: FormCtx; label?: string }) {
  return (
    <FileUpload
      purpose="avatar"
      kind="image"
      label={label}
      fileKey={str(ctx.value, 'avatarKey') || null}
      fileName="Profile picture"
      buttonLabel="Upload a picture"
      disabled={ctx.disabled}
      error={ctx.errors.avatarKey}
      onUploaded={(res) => ctx.set('avatarKey', res.key)}
      onRemove={() => ctx.set('avatarKey', undefined)}
    />
  );
}

export function LinksForm({ ctx }: { ctx: FormCtx }) {
  const links = arr(ctx.value, 'links');
  return (
    <>
      <FormSection title="Page">
        <TextField ctx={ctx} path="title" label="Title" required maxLength={120} placeholder="Cafe Aurora" />
        <TextAreaField ctx={ctx} path="bio" label="Short intro" maxLength={300} counter rows={2} />
        <AvatarUpload ctx={ctx} />
      </FormSection>
      <FormSection
        title="Links"
        description="Each link becomes a button. Web addresses, email and phone links work."
        aside={<span className="text-[13px] text-muted">{links.length} of 50</span>}
      >
        {ctx.errors.links && <p className="text-[13px] text-danger">{ctx.errors.links}</p>}
        {links.map((_, i) => (
          <div key={i} className="flex flex-col gap-3 rounded-card border border-line bg-paper-2 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-ink">Link {i + 1}</span>
              <RowToolbar
                group="links"
                index={i}
                count={links.length}
                itemLabel={`link ${i + 1}`}
                minRows={1}
                disabled={ctx.disabled}
                onMove={(from, to) => ctx.set('links', moveItem(links, from, to))}
                onRemove={(idx) => ctx.set('links', removeItem(links, idx))}
              />
            </div>
            <Row>
              <TextField ctx={ctx} path={`links.${i}.label`} label="Button text" required maxLength={80} placeholder="Book a table" />
              <TextField
                ctx={ctx}
                path={`links.${i}.url`}
                label="Link"
                required
                inputMode="url"
                placeholder="https://example.com/book"
                maxLength={2048}
                onBlurValue={prefixLink}
              />
            </Row>
          </div>
        ))}
        {links.length < 50 && (
          <Button
            variant="secondary"
            size="sm"
            leftIcon="plus"
            className="self-start"
            disabled={ctx.disabled}
            onClick={() => ctx.set('links', [...links, { label: '', url: '' }])}
          >
            Add link
          </Button>
        )}
      </FormSection>
    </>
  );
}

const NETWORK_PLACEHOLDERS: Partial<Record<SocialNetwork, string>> = {
  instagram: 'https://instagram.com/yourname',
  facebook: 'https://facebook.com/yourpage',
  tiktok: 'https://tiktok.com/@yourname',
  x: 'https://x.com/yourname',
  linkedin: 'https://linkedin.com/in/yourname',
  youtube: 'https://youtube.com/@yourchannel',
  pinterest: 'https://pinterest.com/yourname',
  snapchat: 'https://snapchat.com/add/yourname',
  threads: 'https://threads.net/@yourname',
  whatsapp: 'https://wa.me/447700900123',
  telegram: 'https://t.me/yourname',
  github: 'https://github.com/yourname',
  discord: 'https://discord.gg/invite',
  twitch: 'https://twitch.tv/yourname',
  spotify: 'https://open.spotify.com/artist/…',
  website: 'https://example.com',
};

export function SocialForm({ ctx }: { ctx: FormCtx }) {
  const profiles = arr<{ network?: string; url?: string }>(ctx.value, 'profiles');
  const used = new Set(profiles.map((p) => p.network));
  const nextNetwork = SOCIAL_NETWORKS.find((n) => !used.has(n) && n !== 'other') ?? 'other';
  return (
    <>
      <FormSection title="Page">
        <TextField ctx={ctx} path="title" label="Title" required maxLength={120} placeholder="Cafe Aurora" />
        <TextAreaField ctx={ctx} path="bio" label="Short intro" maxLength={300} counter rows={2} />
        <AvatarUpload ctx={ctx} />
      </FormSection>
      <FormSection title="Profiles" aside={<span className="text-[13px] text-muted">{profiles.length} of 20</span>}>
        {ctx.errors.profiles && <p className="text-[13px] text-danger">{ctx.errors.profiles}</p>}
        {profiles.map((p, i) => {
          const network = (p.network ?? 'other') as SocialNetwork;
          return (
            <div key={i} className="flex flex-col gap-2 sm:flex-row sm:items-start">
              <Field label={`Network ${i + 1}`} labelHidden className="sm:w-44 sm:shrink-0">
                <Select
                  value={network}
                  disabled={ctx.disabled}
                  onChange={(e) => ctx.set(`profiles.${i}.network`, e.target.value)}
                  options={SOCIAL_NETWORKS.map((n) => ({ value: n, label: SOCIAL_NETWORK_LABELS[n] }))}
                />
              </Field>
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <Field
                  label={`${SOCIAL_NETWORK_LABELS[network]} link`}
                  labelHidden
                  error={ctx.errors[`profiles.${i}.url`]}
                  className="min-w-0 flex-1"
                >
                  <Input
                    inputMode="url"
                    maxLength={2048}
                    placeholder={NETWORK_PLACEHOLDERS[network] ?? 'https://'}
                    value={str(ctx.value, `profiles.${i}.url`)}
                    disabled={ctx.disabled}
                    data-path={`profiles.${i}.url`}
                    onChange={(e) => ctx.set(`profiles.${i}.url`, e.target.value)}
                    onBlur={(e) => {
                      const next = autoPrefixUrl(e.target.value);
                      if (next !== e.target.value) ctx.set(`profiles.${i}.url`, next);
                    }}
                  />
                </Field>
                <RowToolbar
                  group="profiles"
                  index={i}
                  count={profiles.length}
                  itemLabel={`${SOCIAL_NETWORK_LABELS[network]} profile`}
                  minRows={1}
                  disabled={ctx.disabled}
                  onMove={(from, to) => ctx.set('profiles', moveItem(profiles, from, to))}
                  onRemove={(idx) => ctx.set('profiles', removeItem(profiles, idx))}
                />
              </div>
            </div>
          );
        })}
        {profiles.length < 20 && (
          <Button
            variant="secondary"
            size="sm"
            leftIcon="plus"
            className="self-start"
            disabled={ctx.disabled}
            onClick={() => ctx.set('profiles', [...profiles, { network: nextNetwork, url: '' }])}
          >
            Add profile
          </Button>
        )}
      </FormSection>
    </>
  );
}

export function AppStoreForm({ ctx }: { ctx: FormCtx }) {
  return (
    <>
      <TextField ctx={ctx} path="appName" label="App name" required maxLength={120} placeholder="Aurora Rewards" />
      <TextAreaField ctx={ctx} path="description" label="Short description" maxLength={300} counter rows={2} />
      <FileUpload
        purpose="image"
        kind="image"
        label="App icon (optional)"
        fileKey={str(ctx.value, 'iconKey') || null}
        fileName="App icon"
        buttonLabel="Upload the icon"
        disabled={ctx.disabled}
        error={ctx.errors.iconKey}
        onUploaded={(res) => ctx.set('iconKey', res.key)}
        onRemove={() => ctx.set('iconKey', undefined)}
      />
      <FormSection
        title="Store links"
        description="iPhone users go to the App Store and Android users to Google Play. Everyone else sees a page with both buttons, or the fallback link."
      >
        <TextField
          ctx={ctx}
          path="iosUrl"
          label="App Store link"
          inputMode="url"
          placeholder="https://apps.apple.com/app/id123456789"
          maxLength={2048}
          onBlurValue={autoPrefixUrl}
        />
        <TextField
          ctx={ctx}
          path="androidUrl"
          label="Google Play link"
          inputMode="url"
          placeholder="https://play.google.com/store/apps/details?id=…"
          maxLength={2048}
          onBlurValue={autoPrefixUrl}
        />
        <TextField
          ctx={ctx}
          path="fallbackUrl"
          label="Fallback link (computers and other devices)"
          inputMode="url"
          placeholder="https://example.com/app"
          maxLength={2048}
          onBlurValue={autoPrefixUrl}
        />
      </FormSection>
    </>
  );
}

export function CouponForm({ ctx }: { ctx: FormCtx }) {
  return (
    <>
      <TextField ctx={ctx} path="businessName" label="Business name" required maxLength={120} />
      <TextField
        ctx={ctx}
        path="headline"
        label="Offer"
        required
        maxLength={120}
        counter
        placeholder="20 % off your next coffee"
      />
      <TextAreaField ctx={ctx} path="description" label="Details" maxLength={500} counter rows={3} />
      <Row>
        <TextField
          ctx={ctx}
          path="code"
          label="Coupon code"
          maxLength={40}
          placeholder="SPRING20"
          className="[&_input]:font-mono [&_input]:uppercase"
          hint="Leave empty if people just show the page."
        />
        <TextField ctx={ctx} path="expiresOn" label="Valid until" type="date" />
      </Row>
      <TextAreaField ctx={ctx} path="terms" label="Terms" maxLength={1000} rows={2} placeholder="One per customer." />
      <Row>
        <TextField ctx={ctx} path="buttonLabel" label="Button text" maxLength={40} placeholder="Shop now" />
        <TextField
          ctx={ctx}
          path="buttonUrl"
          label="Button link"
          inputMode="url"
          maxLength={2048}
          placeholder="https://example.com/shop"
          onBlurValue={autoPrefixUrl}
        />
      </Row>
    </>
  );
}

export function FeedbackForm({ ctx }: { ctx: FormCtx }) {
  return (
    <>
      <TextField ctx={ctx} path="businessName" label="Business name" required maxLength={120} />
      <TextField
        ctx={ctx}
        path="question"
        label="Question"
        required
        maxLength={200}
        counter
        hint="People answer with 1 to 5 stars and an optional comment."
      />
      <TextField ctx={ctx} path="thankYou" label="Thank-you message" maxLength={200} />
      <Switch
        checked={!!ctx.value.askEmail}
        onCheckedChange={(v) => ctx.set('askEmail', v)}
        label="Ask for an email address"
        description="Optional for the person giving feedback, so you can reply."
        disabled={ctx.disabled}
      />
      <p className="text-[13px] text-muted">You can read all answers on the code's Feedback tab.</p>
    </>
  );
}

/** Time zones for the event picker (full IANA list when the browser provides it). */
function useTimeZones(current: string | undefined): string[] {
  return useMemo(() => {
    let zones: string[] = [];
    try {
      const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
      zones = intl.supportedValuesOf?.('timeZone') ?? [];
    } catch {
      zones = [];
    }
    const local = localTimeZone();
    const extra = [current, local, 'UTC'].filter((z): z is string => !!z && !zones.includes(z));
    return [...extra, ...zones];
  }, [current]);
}

export function EventForm({ ctx }: { ctx: FormCtx }) {
  const start = str(ctx.value, 'start');
  const end = str(ctx.value, 'end');
  const [allDay, setAllDay] = useState(() => /^\d{4}-\d{2}-\d{2}$/.test(start));
  const tz = str(ctx.value, 'tz') || undefined;
  const zones = useTimeZones(tz);

  const toggleAllDay = (next: boolean) => {
    setAllDay(next);
    // Keep the chosen days when switching; add a default time when going back to timed events.
    const conv = (v: string, time: string) => (next ? v.slice(0, 10) : v ? `${v.slice(0, 10)}T${time}` : '');
    ctx.replace((cur) => ({ ...cur, start: conv(start, '18:00'), end: conv(end, '20:00') }));
  };

  return (
    <>
      <TextField ctx={ctx} path="title" label="Event name" required maxLength={120} placeholder="Summer fest" />
      <Switch checked={allDay} onCheckedChange={toggleAllDay} label="All-day event" disabled={ctx.disabled} />
      <Row>
        <TextField ctx={ctx} path="start" label="Starts" required type={allDay ? 'date' : 'datetime-local'} />
        <TextField
          ctx={ctx}
          path="end"
          label="Ends"
          type={allDay ? 'date' : 'datetime-local'}
          min={start || undefined}
        />
      </Row>
      {!allDay && (
        <Field label="Time zone" error={ctx.errors.tz} hint="Calendars convert the time for people in other zones.">
          <Select
            value={tz ?? ''}
            disabled={ctx.disabled}
            onChange={(e) => ctx.set('tz', e.target.value || undefined)}
            placeholder="Local time of whoever scans"
            options={zones.map((z) => ({ value: z, label: z.replace(/_/g, ' ') }))}
          />
        </Field>
      )}
      <TextField ctx={ctx} path="location" label="Location" maxLength={200} placeholder="Market Square" />
      <TextAreaField ctx={ctx} path="description" label="Description" maxLength={1000} counter rows={3} />
      <TextField
        ctx={ctx}
        path="url"
        label="Event website"
        inputMode="url"
        maxLength={2048}
        placeholder="https://example.com/fest"
        onBlurValue={autoPrefixUrl}
      />
    </>
  );
}

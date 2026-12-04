/**
 * Content forms for the simple types: url, email, sms, phone, text, whatsapp, location, wifi.
 */
import { WIFI_ENCRYPTIONS, digitsOnly, normalizeUrl } from '@qrforge/shared';
import { useEffect, useState } from 'react';
import { Button, Field, Icon, Input, Select, Switch, Tabs } from '../../../ui';
import { Row, TextAreaField, TextField, str, type FormCtx } from '../fields';

/** Adds https:// when the user typed a bare domain (never touches mailto:, tel: …). */
export function autoPrefixUrl(value: string): string {
  const v = value.trim();
  if (!v) return v;
  return normalizeUrl(v);
}

export function UrlForm({ ctx }: { ctx: FormCtx }) {
  return (
    <TextField
      ctx={ctx}
      path="url"
      label="Website address"
      required
      type="url"
      inputMode="url"
      autoComplete="url"
      placeholder="https://example.com/menu"
      hint="We add https:// for you if you leave it out."
      onBlurValue={autoPrefixUrl}
      maxLength={2048}
    />
  );
}

export function EmailForm({ ctx }: { ctx: FormCtx }) {
  return (
    <>
      <TextField
        ctx={ctx}
        path="to"
        label="Send to"
        required
        type="email"
        inputMode="email"
        autoComplete="email"
        placeholder="hello@example.com"
        maxLength={254}
      />
      <TextField ctx={ctx} path="subject" label="Subject" maxLength={200} placeholder="Table booking" />
      <TextAreaField
        ctx={ctx}
        path="body"
        label="Message"
        maxLength={1000}
        counter
        rows={4}
        hint="People can still change the email before they send it."
      />
    </>
  );
}

const PHONE_HINT = 'Include the country code, for example +44 20 7946 0000.';

export function PhoneForm({ ctx }: { ctx: FormCtx }) {
  return (
    <TextField
      ctx={ctx}
      path="number"
      label="Phone number"
      required
      type="tel"
      inputMode="tel"
      autoComplete="tel"
      placeholder="+1 555 010 0200"
      hint={PHONE_HINT}
      maxLength={32}
    />
  );
}

export function SmsForm({ ctx }: { ctx: FormCtx }) {
  return (
    <>
      <TextField
        ctx={ctx}
        path="number"
        label="Phone number"
        required
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        placeholder="+1 555 010 0200"
        hint={PHONE_HINT}
        maxLength={32}
      />
      <TextAreaField
        ctx={ctx}
        path="message"
        label="Message"
        maxLength={500}
        counter
        rows={3}
        placeholder="JOIN"
        hint="People can edit the message before they send it."
      />
    </>
  );
}

export function WhatsAppForm({ ctx }: { ctx: FormCtx }) {
  const number = str(ctx.value, 'number');
  const digits = digitsOnly(number);
  return (
    <>
      <TextField
        ctx={ctx}
        path="number"
        label="WhatsApp number"
        required
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        placeholder="+44 7700 900123"
        maxLength={32}
        hint={
          digits.length >= 7 ? (
            <>
              Opens a chat with <span className="font-mono text-ink">wa.me/{digits}</span>. We remove spaces and
              symbols for you.
            </>
          ) : (
            'Use the full number with the country code, without a leading 0. We remove spaces and symbols for you.'
          )
        }
      />
      <TextAreaField
        ctx={ctx}
        path="message"
        label="First message"
        maxLength={500}
        counter
        rows={3}
        placeholder="Hi, I have a question."
        hint="Pre-filled in the chat. People can change it before they send it."
      />
    </>
  );
}

export function TextForm({ ctx }: { ctx: FormCtx }) {
  const len = str(ctx.value, 'text').length;
  return (
    <TextAreaField
      ctx={ctx}
      path="text"
      label="Text"
      required
      maxLength={2000}
      counter
      rows={7}
      hint={
        ctx.mode === 'static' && len > 300
          ? 'Long text makes a static code dense and harder to scan. Keep it short, or use a dynamic code.'
          : ctx.mode === 'static'
            ? 'The text is stored inside the code itself, so keep it short.'
            : 'Shown on a simple page when someone scans the code.'
      }
    />
  );
}

export function WifiForm({ ctx }: { ctx: FormCtx }) {
  const [showPassword, setShowPassword] = useState(false);
  const encryption = str(ctx.value, 'encryption') || 'WPA';
  const labels: Record<(typeof WIFI_ENCRYPTIONS)[number], string> = {
    WPA: 'WPA / WPA2 / WPA3 (most networks)',
    WEP: 'WEP (older networks)',
    nopass: 'No password',
  };
  return (
    <>
      <TextField
        ctx={ctx}
        path="ssid"
        label="Network name (SSID)"
        required
        maxLength={32}
        autoComplete="off"
        spellCheck={false}
        hint="Exactly as it appears in the WiFi list, including capitals."
      />
      <Field label="Security" error={ctx.errors.encryption}>
        <Select
          value={encryption}
          disabled={ctx.disabled}
          onChange={(e) => {
            const next = e.target.value;
            ctx.replace((cur) => ({ ...cur, encryption: next, ...(next === 'nopass' ? { password: '' } : {}) }));
          }}
          options={WIFI_ENCRYPTIONS.map((v) => ({ value: v, label: labels[v] }))}
        />
      </Field>
      {encryption !== 'nopass' && (
        <Field label="Password" required error={ctx.errors.password}>
          <Input
            type={showPassword ? 'text' : 'password'}
            value={str(ctx.value, 'password')}
            onChange={(e) => ctx.set('password', e.target.value)}
            autoComplete="off"
            spellCheck={false}
            maxLength={63}
            disabled={ctx.disabled}
            data-path="password"
            rightSlot={
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                aria-pressed={showPassword}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className={
                  showPassword
                    ? 'inline-flex h-9 w-9 items-center justify-center rounded-control bg-accent-soft text-accent-ink'
                    : 'inline-flex h-9 w-9 items-center justify-center rounded-control text-muted hover:bg-sand hover:text-ink'
                }
              >
                <Icon name="eye" size={18} />
              </button>
            }
          />
        </Field>
      )}
      <Switch
        checked={!!ctx.value.hidden}
        onCheckedChange={(v) => ctx.set('hidden', v)}
        label="Hidden network"
        description="Turn on if your network does not show up in the WiFi list."
        disabled={ctx.disabled}
      />
      <p className="flex items-start gap-2 rounded-card bg-paper-2 px-3.5 py-3 text-[13px] leading-snug text-body">
        <Icon name="info" size={16} className="mt-px shrink-0" />
        WiFi codes are always static: scanning one never goes through our servers, so it keeps working even if
        your plan ends. The network name and password are saved with the code in your workspace, so you can
        download it again.
      </p>
    </>
  );
}

type LocationTab = 'address' | 'coordinates';

export function LocationForm({ ctx }: { ctx: FormCtx }) {
  const hasCoords = ctx.value.lat !== undefined && ctx.value.lat !== '' && ctx.value.lng !== undefined;
  const [tab, setTab] = useState<LocationTab>(hasCoords && !str(ctx.value, 'query') ? 'coordinates' : 'address');
  // Local text state so partial numbers like "-" or "51." survive typing.
  const [lat, setLat] = useState(str(ctx.value, 'lat'));
  const [lng, setLng] = useState(str(ctx.value, 'lng'));
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);

  useEffect(() => {
    setLat(str(ctx.value, 'lat'));
    setLng(str(ctx.value, 'lng'));
    // Only resync when the parent replaces the value from outside (e.g. type switch).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.type]);

  const commit = (nextLat: string, nextLng: string) => {
    const la = Number(nextLat.replace(',', '.'));
    const ln = Number(nextLng.replace(',', '.'));
    ctx.replace((cur) => {
      const next = { ...cur };
      if (nextLat.trim() !== '' && Number.isFinite(la)) next.lat = la;
      else delete next.lat;
      if (nextLng.trim() !== '' && Number.isFinite(ln)) next.lng = ln;
      else delete next.lng;
      return next;
    });
  };

  const locateMe = () => {
    if (!('geolocation' in navigator)) {
      setGeoError('Your browser cannot share its location.');
      return;
    }
    setLocating(true);
    setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const la = pos.coords.latitude.toFixed(6);
        const ln = pos.coords.longitude.toFixed(6);
        setLat(la);
        setLng(ln);
        commit(la, ln);
        setLocating(false);
      },
      () => {
        setGeoError('We could not get your location. Check the browser permission and try again.');
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  };

  // In the coordinates tab the address field is only a label, so its "required" error is shown separately.
  const { query: queryError, ...otherErrors } = ctx.errors;
  const labelCtx: FormCtx = { ...ctx, errors: otherErrors };

  const addressPanel = (
    <TextField
      ctx={ctx}
      path="query"
      label="Address or place name"
      required={!hasCoords}
      maxLength={200}
      placeholder="Market Square, Springfield"
      hint="Opens in the maps app, just like searching for it."
    />
  );

  const coordsPanel = (
    <div className="flex flex-col gap-4">
      <Row>
        <Field label="Latitude" error={ctx.errors.lat} hint="Between -90 and 90">
          <Input
            inputMode="decimal"
            value={lat}
            placeholder="51.5007"
            disabled={ctx.disabled}
            data-path="lat"
            onChange={(e) => {
              setLat(e.target.value);
              commit(e.target.value, lng);
            }}
          />
        </Field>
        <Field label="Longitude" error={ctx.errors.lng} hint="Between -180 and 180">
          <Input
            inputMode="decimal"
            value={lng}
            placeholder="-0.1246"
            disabled={ctx.disabled}
            data-path="lng"
            onChange={(e) => {
              setLng(e.target.value);
              commit(lat, e.target.value);
            }}
          />
        </Field>
      </Row>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" size="sm" leftIcon="map-pin" loading={locating} onClick={locateMe}>
          Use my current location
        </Button>
        {geoError && <span className="text-[13px] text-danger">{geoError}</span>}
      </div>
      <TextField
        ctx={labelCtx}
        path="query"
        label="Label (optional)"
        maxLength={200}
        placeholder="Our shop"
        hint="Shown as the place name in some maps apps."
      />
      {queryError && (
        <p role="alert" className="m-0 flex items-start gap-1.5 text-[13px] text-danger">
          <Icon name="alert" size={16} className="mt-px" />
          {queryError}
        </p>
      )}
    </div>
  );

  return (
    <Tabs<LocationTab>
      label="How to find the place"
      variant="pills"
      value={tab}
      onChange={(next) => {
        setTab(next);
        // Coordinates win over the address in maps links, so drop them when switching back to an address.
        if (next === 'address' && hasCoords) {
          setLat('');
          setLng('');
          commit('', '');
        }
      }}
      items={[
        { id: 'address', label: 'Address or place', panel: addressPanel },
        { id: 'coordinates', label: 'Coordinates', panel: coordsPanel },
      ]}
    />
  );
}

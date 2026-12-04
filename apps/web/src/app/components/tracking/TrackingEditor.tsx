/**
 * Tracking tab for dynamic codes (plan feature `utmPixels`): UTM builder with a live preview of the final link
 * (Website URL codes only) and Meta Pixel / Google tag ids (fired on landing pages and on a short interstitial
 * before plain redirects). Controlled by `TrackingFormState`; the page saves via toTrackingInput → PATCH.
 */
import { useId, type ReactNode } from 'react';
import { UpgradeCard } from '../../shell';
import { Banner, Button, CopyButton, Field, Input } from '../../ui';
import {
  UTM_FIELDS,
  buildUtmPreviewUrl,
  tidyUtmValue,
  utmKeysInUrl,
  type TrackingFormState,
  type UtmKey,
} from './tracking';

export interface TrackingEditorProps {
  value: TrackingFormState;
  onChange: (next: TrackingFormState) => void;
  errors?: Record<string, string>;
  /** Plan feature `utmPixels`. */
  allowed: boolean;
  /** UTM tags only apply to Website URL codes. */
  utmApplies: boolean;
  /** Current destination (draft content.url) for the live preview. */
  destinationUrl?: string | null;
  disabled?: boolean;
}

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4">
      <div>
        <h3 id={id} className="font-display text-lg font-bold text-ink">
          {title}
        </h3>
        <p className="mt-0.5 text-sm text-body">{description}</p>
      </div>
      {children}
    </section>
  );
}

export function TrackingEditor({
  value,
  onChange,
  errors = {},
  allowed,
  utmApplies,
  destinationUrl,
  disabled,
}: TrackingEditorProps) {
  const baseId = `trk${useId().replace(/:/g, '')}`;
  if (!allowed) {
    return (
      <UpgradeCard
        feature="utmPixels"
        description="Add UTM tags to your links and fire your Meta Pixel or Google tag when people scan."
      />
    );
  }

  const setUtm = (key: UtmKey, v: string) => onChange({ ...value, utm: { ...value.utm, [key]: v } });
  const preview = buildUtmPreviewUrl(destinationUrl, value.utm);
  const kept = utmKeysInUrl(destinationUrl).filter((k) => value.utm[k].trim());
  const anyUtm = Object.values(value.utm).some((v) => v.trim());

  return (
    <div className="flex flex-col gap-8">
      {errors._ && <Banner tone="danger">{errors._}</Banner>}
      <Section
        id={`${baseId}-utm`}
        title="UTM tags"
        description="See in Google Analytics which printed piece brought each visit. Tags are added to your link when people scan."
      >
        {!utmApplies ? (
          <Banner tone="info">
            UTM tags work with Website URL codes. This code opens its own page instead.
          </Banner>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {UTM_FIELDS.map((f) => (
                <Field
                  key={f.key}
                  label={
                    <>
                      {f.label} <span className="font-mono text-xs font-medium text-muted">{f.param}</span>
                    </>
                  }
                  hint={f.hint}
                  error={errors[`utm.${f.key}`]}
                >
                  <Input
                    value={value.utm[f.key]}
                    maxLength={100}
                    placeholder={f.placeholder}
                    disabled={disabled}
                    list={f.suggestions.length ? `${baseId}-${f.key}-list` : undefined}
                    autoComplete="off"
                    onChange={(e) => setUtm(f.key, e.target.value)}
                    onBlur={(e) => {
                      const tidy = tidyUtmValue(e.target.value);
                      if (tidy !== e.target.value) setUtm(f.key, tidy);
                    }}
                  />
                </Field>
              ))}
              {UTM_FIELDS.filter((f) => f.suggestions.length).map((f) => (
                <datalist key={f.key} id={`${baseId}-${f.key}-list`}>
                  {f.suggestions.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              ))}
            </div>
            <div className="flex flex-col gap-2 rounded-card border border-line bg-paper-2 p-4">
              <p className="text-sm font-semibold text-ink">People will land on</p>
              {preview ? (
                <>
                  <p className="break-all font-mono text-[13px] leading-relaxed text-body" aria-live="polite">
                    {preview}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <CopyButton value={preview} label="Copy link" copiedLabel="Link copied" />
                    {anyUtm && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={disabled}
                        onClick={() =>
                          onChange({
                            ...value,
                            utm: { source: '', medium: '', campaign: '', term: '', content: '' },
                          })
                        }
                      >
                        Clear tags
                      </Button>
                    )}
                  </div>
                  {kept.length > 0 && (
                    <p className="text-[13px] text-warn-ink">
                      Your link already has {kept.map((k) => `utm_${k}`).join(', ')}, so that value is kept.
                    </p>
                  )}
                </>
              ) : (
                <p className="text-[13px] text-muted">
                  Add a valid web address on the Content tab to see the preview.
                </p>
              )}
            </div>
          </>
        )}
      </Section>

      <Section
        id={`${baseId}-pixels`}
        title="Tracking pixels"
        description="Count scans as visits in your ad tools. We load the pixel when the page opens, then continue as usual."
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            label="Meta Pixel ID"
            hint="Digits only, from Meta Events Manager."
            error={errors['pixels.metaPixelId']}
          >
            <Input
              value={value.metaPixelId}
              inputMode="numeric"
              maxLength={20}
              placeholder="123456789012345"
              disabled={disabled}
              autoComplete="off"
              onChange={(e) => onChange({ ...value, metaPixelId: e.target.value.replace(/\s+/g, '') })}
            />
          </Field>
          <Field
            label="Google tag ID"
            hint="Starts with G-, AW-, GT- or DC-."
            error={errors['pixels.googleTagId']}
          >
            <Input
              value={value.googleTagId}
              maxLength={24}
              placeholder="G-ABC123XYZ"
              disabled={disabled}
              autoComplete="off"
              onChange={(e) =>
                onChange({ ...value, googleTagId: e.target.value.replace(/\s+/g, '').toUpperCase() })
              }
            />
          </Field>
        </div>
        <p className="text-[13px] text-muted">
          Pixels may set cookies on the scanner&apos;s phone. Make sure your privacy notice covers them.
        </p>
      </Section>
    </div>
  );
}

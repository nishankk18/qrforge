/**
 * Rules editor for dynamic codes (SPEC §6), controlled by `RulesFormState` (see rulesForm.ts).
 *
 * - Access rules (plan feature `passwordExpiry`): expiry date/time, scan limit, password set/change/remove.
 * - Smart redirects (plan feature `smartRedirects`, Website URL codes only): schedule windows with time zone,
 *   country rules, device targets, language rules, A/B split with weights that add up to 100.
 * Locked groups show an inline UpgradeCard. Saving is done by the page (toRulesInput → PATCH /codes/:id).
 */
import { MAX_URL_LENGTH, PASSWORD_MAX, PASSWORD_MIN } from '@qrforge/shared';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { UpgradeCard } from '../../shell';
import { Banner, Button, Field, IconButton, Input, Select, Switch, cn } from '../../ui';
import { MultiSelect } from './MultiSelect';
import { WEEK_DAYS, countryOptions, languageOptions, timeZoneOptions } from './regions';
import {
  browserTimeZone,
  defaultVariants,
  emptyGeoRule,
  emptyLangRule,
  emptyWindow,
  evenWeights,
  newRowKey,
  parseWholeNumber,
  type AbVariantForm,
  type RulesFormState,
} from './rulesForm';

export interface RulesEditorProps {
  value: RulesFormState;
  onChange: (next: RulesFormState) => void;
  /** Error keys as produced by toRulesInput (e.g. `geo.0.url`). */
  errors?: Record<string, string>;
  features: { passwordExpiry: boolean; smartRedirects: boolean };
  /** Smart redirects only apply to Website URL codes. */
  smartRedirectsApply: boolean;
  disabled?: boolean;
}

const MAX_ROWS = 20;
const MAX_VARIANTS = 5;

function Section({
  title,
  description,
  children,
  id,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  id: string;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4">
      <div>
        <h3 id={id} className="font-display text-lg font-bold text-ink">
          {title}
        </h3>
        {description && <p className="mt-0.5 text-sm text-body">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** A rule block: switch or title row + body, separated by a hairline. */
function RuleBlock({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex flex-col gap-3 border-t border-line pt-4', className)}>{children}</div>;
}

function UrlInput({
  label,
  value,
  onChange,
  error,
  disabled,
  hint,
  labelHidden,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  disabled?: boolean;
  hint?: string;
  labelHidden?: boolean;
}) {
  return (
    <Field label={label} error={error} hint={hint} labelHidden={labelHidden} className="min-w-0 flex-1">
      <Input
        type="url"
        inputMode="url"
        value={value}
        maxLength={MAX_URL_LENGTH}
        placeholder="https://example.com/page"
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

export function RulesEditor({
  value,
  onChange,
  errors = {},
  features,
  smartRedirectsApply,
  disabled,
}: RulesEditorProps) {
  const set = (patch: Partial<RulesFormState>) => onChange({ ...value, ...patch });

  return (
    <div className="flex flex-col gap-8">
      {errors._ && <Banner tone="danger">{errors._}</Banner>}
      <Section
        id="rules-access"
        title="Access"
        description="Limit when and how often the code works, or ask for a password."
      >
        {features.passwordExpiry ? (
          <AccessRules value={value} set={set} errors={errors} disabled={disabled} />
        ) : (
          <UpgradeCard
            feature="passwordExpiry"
            compact
            description="Set an end date, a scan limit or a password for this code."
          />
        )}
      </Section>

      <Section
        id="rules-smart"
        title="Smart redirects"
        description="Send people to different pages depending on when, where or how they scan. The first matching rule wins, in this order: schedule, country, device, language, A/B test."
      >
        {!smartRedirectsApply ? (
          <Banner tone="info">
            Smart redirects work with Website URL codes. This code always opens its own page, so these rules
            don&apos;t apply.
          </Banner>
        ) : features.smartRedirects ? (
          <SmartRules value={value} set={set} errors={errors} disabled={disabled} />
        ) : (
          <UpgradeCard
            feature="smartRedirects"
            compact
            description="Redirect by country, device, language or time of day, and split traffic for A/B tests."
          />
        )}
      </Section>
    </div>
  );
}

type SectionProps = {
  value: RulesFormState;
  set: (patch: Partial<RulesFormState>) => void;
  errors: Record<string, string>;
  disabled?: boolean;
};

// ───────────────────────── access ─────────────────────────

function AccessRules({ value, set, errors, disabled }: SectionProps) {
  const tz = useMemo(() => browserTimeZone(), []);
  const [showPassword, setShowPassword] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <RuleBlock className="border-t-0 pt-0">
        <Switch
          label="Stop working on a date"
          description="After this moment people see an “expired” page."
          checked={value.expiryEnabled}
          disabled={disabled}
          onCheckedChange={(on) => set({ expiryEnabled: on })}
        />
        {value.expiryEnabled && (
          <Field
            label="End date and time"
            hint={`Your time zone: ${tz.replace(/_/g, ' ')}`}
            error={errors.expiresAt}
          >
            <Input
              type="datetime-local"
              value={value.expiresLocal}
              disabled={disabled}
              onChange={(e) => set({ expiresLocal: e.target.value })}
              className="sm:max-w-xs"
            />
          </Field>
        )}
      </RuleBlock>

      <RuleBlock>
        <Switch
          label="Stop after a number of scans"
          description="Useful for limited offers. When the limit is reached people see an “expired” page."
          checked={value.scanLimitEnabled}
          disabled={disabled}
          onCheckedChange={(on) => set({ scanLimitEnabled: on })}
        />
        {value.scanLimitEnabled && (
          <Field label="Number of scans" error={errors.scanLimit}>
            <Input
              type="text"
              inputMode="numeric"
              value={value.scanLimit}
              placeholder="e.g. 500"
              disabled={disabled}
              onChange={(e) => set({ scanLimit: e.target.value })}
              className="sm:max-w-[12rem]"
            />
          </Field>
        )}
      </RuleBlock>

      <RuleBlock>
        {value.hasPassword ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-medium text-ink">Password</p>
                <p className="text-[13px] text-muted">
                  {value.passwordAction === 'remove'
                    ? 'The password will be removed when you save.'
                    : 'People must enter a password to open this code.'}
                </p>
              </div>
              {value.passwordAction === 'keep' && (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={disabled}
                    onClick={() => set({ passwordAction: 'set', password: '' })}
                  >
                    Change password
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => set({ passwordAction: 'remove', password: '' })}
                  >
                    Remove password
                  </Button>
                </>
              )}
              {value.passwordAction !== 'keep' && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => set({ passwordAction: 'keep', password: '' })}
                >
                  Keep current password
                </Button>
              )}
            </div>
          </div>
        ) : (
          <Switch
            label="Ask for a password"
            description="Only people who know the password can open the code."
            checked={value.passwordAction === 'set'}
            disabled={disabled}
            onCheckedChange={(on) => set({ passwordAction: on ? 'set' : 'keep', password: '' })}
          />
        )}
        {value.passwordAction === 'set' && (
          <Field
            label={value.hasPassword ? 'New password' : 'Password'}
            hint={`At least ${PASSWORD_MIN} characters. We store it securely and can't show it again.`}
            error={errors.password}
          >
            <Input
              type={showPassword ? 'text' : 'password'}
              value={value.password}
              autoComplete="new-password"
              maxLength={PASSWORD_MAX}
              disabled={disabled}
              onChange={(e) => set({ password: e.target.value })}
              wrapperClassName="sm:max-w-sm"
              rightSlot={
                <IconButton
                  label={showPassword ? 'Hide password' : 'Show password'}
                  icon="eye"
                  size="sm"
                  onClick={() => setShowPassword((s) => !s)}
                />
              }
            />
          </Field>
        )}
      </RuleBlock>
    </div>
  );
}

// ───────────────────────── smart redirects ─────────────────────────

function SmartRules({ value, set, errors, disabled }: SectionProps) {
  const zones = useMemo(() => timeZoneOptions(value.scheduleTz), [value.scheduleTz]);
  const countries = useMemo(() => countryOptions(), []);
  const languages = useMemo(() => languageOptions(), []);

  const updateRow = <K extends 'windows' | 'geo' | 'lang' | 'variants'>(
    key: K,
    index: number,
    patch: Partial<RulesFormState[K][number]>,
  ) => {
    const rows = [...value[key]] as RulesFormState[K][number][];
    rows[index] = { ...rows[index], ...patch };
    set({ [key]: rows } as Partial<RulesFormState>);
  };
  const removeRow = (key: 'windows' | 'geo' | 'lang' | 'variants', index: number) =>
    set({ [key]: (value[key] as unknown[]).filter((_, i) => i !== index) } as Partial<RulesFormState>);

  const weightTotal = value.variants.reduce((sum, v) => {
    const n = parseWholeNumber(v.weight);
    return sum + (Number.isNaN(n) ? 0 : n);
  }, 0);

  return (
    <div className="flex flex-col gap-4">
      {/* schedule */}
      <RuleBlock className="border-t-0 pt-0">
        <Switch
          label="Time schedule"
          description="Send scans to a different page at certain times, e.g. a lunch menu from 11:00 to 15:00."
          checked={value.scheduleEnabled}
          disabled={disabled}
          onCheckedChange={(on) =>
            set({
              scheduleEnabled: on,
              windows: on && value.windows.length === 0 ? [emptyWindow()] : value.windows,
            })
          }
        />
        {value.scheduleEnabled && (
          <div className="flex flex-col gap-4">
            <Field label="Time zone" error={errors['schedule.tz']} className="sm:max-w-sm">
              <Select
                value={value.scheduleTz}
                disabled={disabled}
                onChange={(e) => set({ scheduleTz: e.target.value })}
              >
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z.replace(/_/g, ' ')}
                  </option>
                ))}
              </Select>
            </Field>
            {errors.schedule && <p className="text-[13px] text-danger">{errors.schedule}</p>}
            {value.windows.map((w, i) => (
              <fieldset
                key={w.key}
                className="flex flex-col gap-3 rounded-card border border-line bg-paper-2 p-4"
              >
                <legend className="sr-only">Time window {i + 1}</legend>
                <div className="flex items-center justify-between gap-2">
                  <p aria-hidden="true" className="text-sm font-semibold text-ink">
                    Time window {i + 1}
                  </p>
                  <IconButton
                    label={`Remove time window ${i + 1}`}
                    icon="trash"
                    size="sm"
                    variant="danger"
                    disabled={disabled}
                    onClick={() => removeRow('windows', i)}
                  />
                </div>
                <DayPicker
                  value={w.days}
                  disabled={disabled}
                  error={errors[`schedule.windows.${i}.days`]}
                  onChange={(days) => updateRow('windows', i, { days })}
                />
                <div className="grid grid-cols-2 gap-3 sm:max-w-sm">
                  <Field label="From" error={errors[`schedule.windows.${i}.start`]}>
                    <Input
                      type="time"
                      value={w.start}
                      disabled={disabled}
                      onChange={(e) => updateRow('windows', i, { start: e.target.value })}
                    />
                  </Field>
                  <Field label="Until" error={errors[`schedule.windows.${i}.end`]}>
                    <Input
                      type="time"
                      value={w.end}
                      disabled={disabled}
                      onChange={(e) => updateRow('windows', i, { end: e.target.value })}
                    />
                  </Field>
                </div>
                <UrlInput
                  label="Send scans to"
                  value={w.url}
                  disabled={disabled}
                  error={errors[`schedule.windows.${i}.url`]}
                  onChange={(url) => updateRow('windows', i, { url })}
                  hint={w.end < w.start ? 'This window runs past midnight.' : undefined}
                />
              </fieldset>
            ))}
            {value.windows.length < MAX_ROWS && (
              <Button
                variant="secondary"
                size="sm"
                leftIcon="plus"
                disabled={disabled}
                onClick={() => set({ windows: [...value.windows, emptyWindow()] })}
                className="self-start"
              >
                Add time window
              </Button>
            )}
          </div>
        )}
      </RuleBlock>

      {/* geo */}
      <RuleBlock>
        <RuleTitle title="By country" description="Send people in certain countries to a different page." />
        {value.geo.map((g, i) => (
          <div key={g.key} className="flex flex-col gap-3 rounded-card border border-line bg-paper-2 p-4">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <MultiSelect
                  label="Countries"
                  itemNoun="country"
                  options={countries}
                  value={g.countries}
                  disabled={disabled}
                  placeholder="Search countries"
                  error={errors[`geo.${i}.countries`]}
                  onChange={(c) => updateRow('geo', i, { countries: c })}
                />
              </div>
              <IconButton
                label={`Remove country rule ${i + 1}`}
                icon="trash"
                size="sm"
                variant="danger"
                disabled={disabled}
                onClick={() => removeRow('geo', i)}
                className="mt-7"
              />
            </div>
            <UrlInput
              label="Send them to"
              value={g.url}
              disabled={disabled}
              error={errors[`geo.${i}.url`]}
              onChange={(url) => updateRow('geo', i, { url })}
            />
          </div>
        ))}
        {value.geo.length < MAX_ROWS && (
          <Button
            variant="secondary"
            size="sm"
            leftIcon="plus"
            disabled={disabled}
            onClick={() => set({ geo: [...value.geo, emptyGeoRule()] })}
            className="self-start"
          >
            Add country rule
          </Button>
        )}
      </RuleBlock>

      {/* device */}
      <RuleBlock>
        <RuleTitle
          title="By device"
          description="Leave a field empty to use your main link for that device."
        />
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <UrlInput
            label="iPhone and iPad"
            value={value.device.ios}
            disabled={disabled}
            error={errors['device.ios']}
            onChange={(ios) => set({ device: { ...value.device, ios } })}
          />
          <UrlInput
            label="Android"
            value={value.device.android}
            disabled={disabled}
            error={errors['device.android']}
            onChange={(android) => set({ device: { ...value.device, android } })}
          />
          <UrlInput
            label="Computer"
            value={value.device.desktop}
            disabled={disabled}
            error={errors['device.desktop']}
            onChange={(desktop) => set({ device: { ...value.device, desktop } })}
          />
        </div>
      </RuleBlock>

      {/* language */}
      <RuleBlock>
        <RuleTitle title="By language" description="Uses the language set on the scanner's phone." />
        {value.lang.map((l, i) => (
          <div key={l.key} className="flex flex-col gap-3 rounded-card border border-line bg-paper-2 p-4">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <MultiSelect
                  label="Languages"
                  itemNoun="language"
                  options={languages}
                  value={l.langs}
                  disabled={disabled}
                  placeholder="Search languages"
                  error={errors[`lang.${i}.langs`]}
                  onChange={(langs) => updateRow('lang', i, { langs })}
                />
              </div>
              <IconButton
                label={`Remove language rule ${i + 1}`}
                icon="trash"
                size="sm"
                variant="danger"
                disabled={disabled}
                onClick={() => removeRow('lang', i)}
                className="mt-7"
              />
            </div>
            <UrlInput
              label="Send them to"
              value={l.url}
              disabled={disabled}
              error={errors[`lang.${i}.url`]}
              onChange={(url) => updateRow('lang', i, { url })}
            />
          </div>
        ))}
        {value.lang.length < MAX_ROWS && (
          <Button
            variant="secondary"
            size="sm"
            leftIcon="plus"
            disabled={disabled}
            onClick={() => set({ lang: [...value.lang, emptyLangRule()] })}
            className="self-start"
          >
            Add language rule
          </Button>
        )}
      </RuleBlock>

      {/* A/B */}
      <RuleBlock>
        <Switch
          label="A/B test"
          description="Split scans between pages to see which one works best."
          checked={value.abEnabled}
          disabled={disabled}
          onCheckedChange={(on) =>
            set({
              abEnabled: on,
              variants: on && value.variants.length < 2 ? defaultVariants() : value.variants,
            })
          }
        />
        {value.abEnabled && (
          <div className="flex flex-col gap-3">
            {value.variants.map((v, i) => (
              <VariantRow
                key={v.key}
                index={i}
                variant={v}
                disabled={disabled}
                canRemove={value.variants.length > 2}
                errors={errors}
                onChange={(patch) => updateRow('variants', i, patch)}
                onRemove={() => removeRow('variants', i)}
              />
            ))}
            <div className="flex flex-wrap items-center gap-3">
              <p
                className={cn(
                  'tabular text-sm font-semibold',
                  weightTotal === 100 ? 'text-accent-ink' : 'text-danger',
                )}
                aria-live="polite"
              >
                Total: {weightTotal} %{weightTotal === 100 ? '' : ' (needs to be 100 %)'}
              </p>
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() =>
                  set({
                    variants: value.variants.map((v, i, all) => ({
                      ...v,
                      weight: String(evenWeights(all.length)[i]),
                    })),
                  })
                }
              >
                Split evenly
              </Button>
              {value.variants.length < MAX_VARIANTS && (
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon="plus"
                  disabled={disabled}
                  onClick={() => {
                    const n = value.variants.length + 1;
                    const weights = evenWeights(n);
                    set({
                      variants: [
                        ...value.variants.map((v, i) => ({ ...v, weight: String(weights[i]) })),
                        { key: newRowKey('v'), url: '', weight: String(weights[n - 1]) },
                      ],
                    });
                  }}
                >
                  Add variant
                </Button>
              )}
            </div>
            {errors.ab && <p className="text-[13px] text-danger">{errors.ab}</p>}
          </div>
        )}
      </RuleBlock>
    </div>
  );
}

function RuleTitle({ title, description }: { title: string; description: string }) {
  return (
    <div>
      <p className="text-[15px] font-medium text-ink">{title}</p>
      <p className="text-[13px] leading-snug text-muted">{description}</p>
    </div>
  );
}

function VariantRow({
  index,
  variant,
  disabled,
  canRemove,
  errors,
  onChange,
  onRemove,
}: {
  index: number;
  variant: AbVariantForm;
  disabled?: boolean;
  canRemove: boolean;
  errors: Record<string, string>;
  onChange: (patch: Partial<AbVariantForm>) => void;
  onRemove: () => void;
}) {
  const letter = String.fromCharCode(65 + index);
  return (
    <div className="flex flex-col gap-3 rounded-card border border-line bg-paper-2 p-4 sm:flex-row sm:items-start">
      <UrlInput
        label={`Page ${letter}`}
        value={variant.url}
        disabled={disabled}
        error={errors[`ab.variants.${index}.url`]}
        onChange={(url) => onChange({ url })}
      />
      <div className="flex items-start gap-2">
        <Field label="Share" error={errors[`ab.variants.${index}.weight`]} className="w-28">
          <Input
            inputMode="numeric"
            value={variant.weight}
            disabled={disabled}
            onChange={(e) => onChange({ weight: e.target.value })}
            rightSlot={<span className="pr-3 text-sm text-muted">%</span>}
          />
        </Field>
        {canRemove && (
          <IconButton
            label={`Remove page ${letter}`}
            icon="trash"
            size="sm"
            variant="danger"
            disabled={disabled}
            onClick={onRemove}
            className="mt-7"
          />
        )}
      </div>
    </div>
  );
}

/** Mon–Sun toggle buttons (values 0 = Sunday … 6 = Saturday). */
function DayPicker({
  value,
  onChange,
  disabled,
  error,
}: {
  value: number[];
  onChange: (days: number[]) => void;
  disabled?: boolean;
  error?: string;
}) {
  const labelId = `days${useId().replace(/:/g, '')}`;
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold text-ink" id={labelId}>
        Days
      </span>
      <div role="group" aria-labelledby={labelId} className="flex flex-wrap gap-1.5">
        {WEEK_DAYS.map((d) => {
          const on = value.includes(d.value);
          return (
            <button
              key={d.value}
              type="button"
              aria-pressed={on}
              aria-label={d.long}
              disabled={disabled}
              onClick={() =>
                onChange(on ? value.filter((v) => v !== d.value) : [...value, d.value].sort((a, b) => a - b))
              }
              className={cn(
                'inline-flex h-11 min-w-12 items-center justify-center rounded-control border px-2 text-sm font-medium transition-colors sm:h-9',
                on ? 'border-ink bg-ink text-white' : 'border-line-2 bg-surface text-ink hover:border-ink/50',
              )}
            >
              {d.short}
            </button>
          );
        })}
      </div>
      {error && <p className="text-[13px] text-danger">{error}</p>}
    </div>
  );
}

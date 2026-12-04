/**
 * Full design panel (Designer mockup): colours & gradient, shapes, logo, frame, advanced (error correction, quiet
 * zone), brand kit, templates, and a live scannability check.
 *
 *   <Designer design={design} onChange={setDesign} payload={code.qrPayload} />
 *
 * `onChange` always receives a complete, valid Design. Adding a logo raises error correction to H (the API does the
 * same); removing it restores the level the user had before.
 */
import {
  DOT_STYLES,
  DOT_STYLE_LABELS,
  ECC_LEVELS,
  EYE_DOT_STYLES,
  EYE_FRAME_STYLES,
  EYE_STYLE_LABELS,
  FRAME_STYLES,
  FRAME_STYLE_LABELS,
  FRAME_TEXT_MAX,
  LOGO_MAX_SIZE,
  LOGO_MIN_SIZE,
  MARGIN_MAX,
  MARGIN_MIN,
  type Design,
  type Ecc,
} from '@qrforge/shared';
import { contrastRatio } from '@qrforge/qr';
import { useId, useRef, useState, type ReactNode } from 'react';
import {
  Button,
  ColorInput,
  Field,
  Icon,
  Input,
  RadioCards,
  Select,
  Switch,
  cn,
} from '../../ui';
import { FileUpload } from '../content/FileUpload';
import { Counter } from '../content/fields';
import { BrandKitSection, TemplatesSection } from './BrandAndTemplates';
import { ScannabilityPanel } from './ScannabilityPanel';
import { DotPreview, EyeDotPreview, EyeFramePreview, FramePreview, VisualRadioGroup } from './shapes';

export interface DesignerProps {
  design: Design;
  onChange: (design: Design) => void;
  /** The exact string encoded in the QR (static payload or short URL) — used for the live preview & scannability check. */
  payload: string;
  disabled?: boolean;
  className?: string;
  /** Hide the brand kit & templates sections (e.g. in compact editors). */
  hideLibrary?: boolean;
}

/** Colour presets from the Designer mockup. */
export const COLOR_PRESETS: { hex: string; label: string }[] = [
  { hex: '#17171B', label: 'Ink' },
  { hex: '#1F6F50', label: 'Forest' },
  { hex: '#2B4C9B', label: 'Navy' },
  { hex: '#8A3B12', label: 'Rust' },
  { hex: '#6B2F7A', label: 'Plum' },
  { hex: '#3D4A3F', label: 'Olive' },
];

export const FRAME_TEXT_PRESETS = ['SCAN ME', 'SCAN FOR MENU', 'SCAN TO CONNECT', 'SCAN FOR WIFI', 'SCAN TO SAVE'];

const ECC_HELP: Record<Ecc, string> = {
  L: 'Smallest code. Fine for clean prints indoors.',
  M: 'A good default for most prints.',
  Q: 'Sturdier. Good for outdoor or rough surfaces.',
  H: 'Sturdiest. Needed when you add a logo.',
};

// ───────────────────────── layout helpers ─────────────────────────

function DesignSection({
  title,
  summary,
  defaultOpen = true,
  children,
}: {
  title: string;
  summary?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const autoId = useId();
  const panelId = `ds${autoId.replace(/:/g, '')}`;
  return (
    <section className="border-b border-line pb-5 last:border-b-0">
      <h3 className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((o) => !o)}
          className="flex min-h-11 w-full items-center gap-3 rounded-control text-left"
        >
          <span className="flex-1 font-display text-[17px] font-bold text-ink">{title}</span>
          {!open && summary && <span className="truncate text-[13px] font-normal text-muted">{summary}</span>}
          <Icon name={open ? 'chevron-up' : 'chevron-down'} size={18} className="text-muted" />
        </button>
      </h3>
      <div id={panelId} hidden={!open} className="flex flex-col gap-5 pt-3">
        {children}
      </div>
    </section>
  );
}

function RangeField({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  format,
  hint,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  format: (v: number) => string;
  hint?: string;
  disabled?: boolean;
}) {
  const autoId = useId();
  const id = `rg${autoId.replace(/:/g, '')}`;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-sm font-semibold text-ink">
          {label}
        </label>
        <output htmlFor={id} className="tabular text-sm text-body">
          {format(value)}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={format(value)}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-11 w-full cursor-pointer accent-[var(--color-accent)] disabled:cursor-not-allowed"
      />
      {hint && (
        <p id={`${id}-hint`} className="m-0 text-[13px] text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

function Swatches({
  value,
  onPick,
  disabled,
  label,
}: {
  value: string;
  onPick: (hex: string) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <div className="flex flex-wrap gap-2.5" role="group" aria-label={label}>
      {COLOR_PRESETS.map((c) => {
        const selected = value.toUpperCase() === c.hex;
        return (
          <button
            key={c.hex}
            type="button"
            aria-label={c.label}
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => onPick(c.hex)}
            className={cn(
              'h-11 w-11 rounded-[12px] border-[3px] shadow-[0_0_0_1px_var(--color-line-2)] disabled:opacity-50',
              selected ? 'border-amber' : 'border-surface',
            )}
            style={{ background: c.hex }}
          />
        );
      })}
    </div>
  );
}

// ───────────────────────── main ─────────────────────────

export function Designer({ design, onChange, payload, disabled, className, hideLibrary }: DesignerProps) {
  const patch = (p: Partial<Design>) => onChange({ ...design, ...p });
  // ECC before a logo was added, restored when the logo is removed again.
  const eccBeforeLogo = useRef<Ecc | null>(null);
  const hasLogo = !!design.logo && !!(design.logo.key || design.logo.url);
  const frame = design.frame;

  const setLogo = (key: string) => {
    if (!hasLogo) eccBeforeLogo.current = design.ecc;
    patch({
      logo: { key, size: design.logo?.size ?? 0.2, excavate: design.logo?.excavate ?? true },
      ecc: 'H',
    });
  };
  const removeLogo = () => {
    patch({ logo: null, ecc: eccBeforeLogo.current ?? design.ecc });
    eccBeforeLogo.current = null;
  };

  // Caption and badge text sit on the frame colour (card text sits on white and the renderer keeps it readable).
  const frameContrast =
    frame.style === 'caption' || frame.style === 'badge' ? contrastRatio(frame.color, frame.textColor) : 21;

  return (
    <div className={cn('flex flex-col gap-5', className)}>
      <ScannabilityPanel payload={payload} design={design} />

      <DesignSection title="Colours" summary={design.gradient ? 'Gradient' : design.fg}>
        {!design.gradient && (
          <div className="flex flex-col gap-2.5">
            <span className="text-sm font-semibold text-ink">Code colour</span>
            <Swatches value={design.fg} onPick={(hex) => patch({ fg: hex })} disabled={disabled} label="Code colour presets" />
            <Field label="Custom code colour" labelHidden>
              <ColorInput value={design.fg} onChange={(hex) => patch({ fg: hex })} swatchLabel="Pick a code colour" disabled={disabled} />
            </Field>
          </div>
        )}

        <Switch
          checked={!!design.gradient}
          disabled={disabled}
          onCheckedChange={(on) =>
            patch({
              gradient: on ? { type: 'linear', from: design.fg, to: design.fg === '#1F6F50' ? '#17171B' : '#1F6F50', rotation: 45 } : null,
            })
          }
          label="Gradient"
          description="Blend two colours across the code. Keep both dark for easy scanning."
        />
        {design.gradient && (
          <div className="flex flex-col gap-4 rounded-card border border-line bg-paper-2 p-3.5">
            <Field label="Gradient type">
              <Select
                value={design.gradient.type}
                disabled={disabled}
                onChange={(e) =>
                  patch({ gradient: { ...design.gradient!, type: e.target.value === 'radial' ? 'radial' : 'linear' } })
                }
                options={[
                  { value: 'linear', label: 'Linear (side to side)' },
                  { value: 'radial', label: 'Radial (from the centre)' },
                ]}
              />
            </Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="From">
                <ColorInput
                  value={design.gradient.from}
                  disabled={disabled}
                  swatchLabel="Pick the start colour"
                  onChange={(hex) => patch({ fg: hex, gradient: { ...design.gradient!, from: hex } })}
                />
              </Field>
              <Field label="To">
                <ColorInput
                  value={design.gradient.to}
                  disabled={disabled}
                  swatchLabel="Pick the end colour"
                  onChange={(hex) => patch({ gradient: { ...design.gradient!, to: hex } })}
                />
              </Field>
            </div>
            {design.gradient.type === 'linear' && (
              <RangeField
                label="Angle"
                value={design.gradient.rotation}
                min={0}
                max={360}
                step={5}
                disabled={disabled}
                format={(v) => `${v}°`}
                onChange={(v) => patch({ gradient: { ...design.gradient!, rotation: v } })}
              />
            )}
          </div>
        )}

        <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
          <Field label="Background">
            <ColorInput
              value={design.bg}
              disabled={disabled || !!design.transparentBg}
              swatchLabel="Pick a background colour"
              onChange={(hex) => patch({ bg: hex })}
            />
          </Field>
          <Switch
            checked={!!design.transparentBg}
            disabled={disabled}
            onCheckedChange={(on) => patch({ transparentBg: on })}
            label="Transparent"
            description="For PNG, SVG and PDF. Print on a light surface."
          />
        </div>

        <Switch
          checked={!!design.eyeColor}
          disabled={disabled}
          onCheckedChange={(on) => patch({ eyeColor: on ? (design.fg === '#1F6F50' ? '#17171B' : '#1F6F50') : null })}
          label="Different colour for the corner squares"
        />
        {design.eyeColor && (
          <Field label="Corner colour">
            <ColorInput
              value={design.eyeColor}
              disabled={disabled}
              swatchLabel="Pick a corner colour"
              onChange={(hex) => patch({ eyeColor: hex })}
            />
          </Field>
        )}
      </DesignSection>

      <DesignSection title="Shapes" summary={DOT_STYLE_LABELS[design.dotStyle]}>
        <VisualRadioGroup
          legend="Dots"
          value={design.dotStyle}
          disabled={disabled}
          onChange={(v) => patch({ dotStyle: v })}
          options={DOT_STYLES.map((v) => ({ value: v, label: DOT_STYLE_LABELS[v], preview: <DotPreview style={v} /> }))}
        />
        <VisualRadioGroup
          legend="Corner frames"
          columns={3}
          value={design.eyeFrameStyle}
          disabled={disabled}
          onChange={(v) => patch({ eyeFrameStyle: v })}
          options={EYE_FRAME_STYLES.map((v) => ({ value: v, label: EYE_STYLE_LABELS[v], preview: <EyeFramePreview style={v} /> }))}
        />
        <VisualRadioGroup
          legend="Corner dots"
          columns={3}
          value={design.eyeDotStyle}
          disabled={disabled}
          onChange={(v) => patch({ eyeDotStyle: v })}
          options={EYE_DOT_STYLES.map((v) => ({ value: v, label: EYE_STYLE_LABELS[v], preview: <EyeDotPreview style={v} /> }))}
        />
      </DesignSection>

      <DesignSection title="Logo" summary={hasLogo ? 'Logo added' : 'No logo'}>
        <FileUpload
          purpose="logo"
          kind="image"
          label="Logo image"
          fileKey={design.logo?.key ?? design.logo?.url ?? null}
          fileName="Your logo"
          buttonLabel="Upload a logo"
          hint="Square logos on a plain background work best."
          disabled={disabled}
          onUploaded={(res) => setLogo(res.key)}
          onRemove={removeLogo}
        />
        {hasLogo && design.logo && (
          <>
            <RangeField
              label="Logo size"
              value={Math.round(design.logo.size * 100)}
              min={Math.round(LOGO_MIN_SIZE * 100)}
              max={Math.round(LOGO_MAX_SIZE * 100)}
              disabled={disabled}
              format={(v) => `${v} %`}
              hint="Share of the code's width. Above 25 % can be hard to scan."
              onChange={(v) => patch({ logo: { ...design.logo!, size: v / 100 } })}
            />
            <Switch
              checked={design.logo.excavate}
              disabled={disabled}
              onCheckedChange={(on) => patch({ logo: { ...design.logo!, excavate: on } })}
              label="Clear the dots behind the logo"
              description="Makes the logo easier to see. Turn off for logos with a transparent background."
            />
            <p className="m-0 flex items-start gap-2 text-[13px] text-muted">
              <Icon name="info" size={16} className="mt-px shrink-0" />
              Error correction is set to High while a logo is on the code, so it still scans.
            </p>
          </>
        )}
      </DesignSection>

      <DesignSection title="Frame" summary={FRAME_STYLE_LABELS[frame.style]}>
        <VisualRadioGroup
          legend="Frame style"
          columns={4}
          value={frame.style}
          disabled={disabled}
          onChange={(v) => patch({ frame: { ...frame, style: v } })}
          options={FRAME_STYLES.map((v) => ({ value: v, label: FRAME_STYLE_LABELS[v], preview: <FramePreview style={v} /> }))}
        />
        {frame.style !== 'none' && (
          <>
            <Field
              label="Frame text"
              labelAside={<Counter length={frame.text.length} max={FRAME_TEXT_MAX} />}
              hint="A short call to action tells people what they get."
            >
              <Input
                value={frame.text}
                maxLength={FRAME_TEXT_MAX}
                disabled={disabled}
                onChange={(e) => patch({ frame: { ...frame, text: e.target.value.slice(0, FRAME_TEXT_MAX) } })}
              />
            </Field>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Frame text ideas">
              {FRAME_TEXT_PRESETS.map((t) => (
                <button
                  key={t}
                  type="button"
                  disabled={disabled}
                  aria-pressed={frame.text === t}
                  onClick={() => patch({ frame: { ...frame, text: t } })}
                  className={cn(
                    'inline-flex min-h-9 items-center rounded-full border px-3 text-[13px]',
                    frame.text === t ? 'border-ink bg-ink text-white' : 'border-line-2 bg-surface text-ink hover:border-ink/40',
                  )}
                >
                  {t}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Frame colour">
                <ColorInput
                  value={frame.color}
                  disabled={disabled}
                  swatchLabel="Pick the frame colour"
                  onChange={(hex) => patch({ frame: { ...frame, color: hex } })}
                />
              </Field>
              <Field label="Text colour">
                <ColorInput
                  value={frame.textColor}
                  disabled={disabled}
                  swatchLabel="Pick the text colour"
                  onChange={(hex) => patch({ frame: { ...frame, textColor: hex } })}
                />
              </Field>
            </div>
            {frameContrast < 3 && (
              <p className="m-0 flex items-start gap-2 text-[13px] text-warn-ink">
                <Icon name="alert" size={16} className="mt-px shrink-0" />
                The text is hard to read on this frame colour. Pick colours with more contrast.
              </p>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="self-start"
              disabled={disabled}
              onClick={() => patch({ frame: { ...frame, color: design.gradient?.from ?? design.fg, textColor: '#FFFFFF' } })}
            >
              Match the code colour
            </Button>
          </>
        )}
      </DesignSection>

      <DesignSection title="Advanced" defaultOpen={false} summary={`Error correction ${design.ecc} · margin ${design.margin}`}>
        <RadioCards<Ecc>
          label="Error correction"
          value={design.ecc}
          onChange={(v) => patch({ ecc: v })}
          columns={2}
          options={ECC_LEVELS.map((v) => ({
            value: v,
            label: v === 'M' ? `Medium (${v}) · default` : `${{ L: 'Low', M: 'Medium', Q: 'Quartile', H: 'High' }[v]} (${v})`,
            description: ECC_HELP[v],
            disabled: disabled || (hasLogo && v !== 'H'),
          }))}
        />
        <p className="-mt-2 mb-0 text-[13px] text-muted">
          Higher levels let the code survive scratches or a logo, but add more dots.
          {hasLogo ? ' With a logo only High is available.' : ''}
        </p>
        <RangeField
          label="Quiet zone (margin)"
          value={design.margin}
          min={MARGIN_MIN}
          max={MARGIN_MAX}
          disabled={disabled}
          format={(v) => `${v} module${v === 1 ? '' : 's'}`}
          hint="Empty space around the code. Scanners need at least 2; 4 is the standard."
          onChange={(v) => patch({ margin: v })}
        />
      </DesignSection>

      {!hideLibrary && (
        <>
          <DesignSection title="Brand kit" defaultOpen={false}>
            <BrandKitSection design={design} onApply={onChange} />
          </DesignSection>
          <DesignSection title="Templates" defaultOpen={false}>
            <TemplatesSection design={design} onApply={onChange} />
          </DesignSection>
        </>
      )}
    </div>
  );
}

/**
 * Downloads: PNG (512–4096 px), SVG, PDF (A4 / Letter / custom mm with print-size guidance) and EPS.
 * Marks the onboarding "downloaded" step after the first successful download.
 *
 *   <DownloadDialog open={open} onClose={close} payload={code.qrPayload} design={code.design} name={code.name} />
 *   <DownloadPanel payload=… design=… name=… />   // same controls inline (wizard step 4)
 */
import { getMatrix } from '@qrforge/qr';
import type { Design } from '@qrforge/shared';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { errorMessage } from '../../api/client';
import { useMarkOnboarding } from '../../shell';
import { Button, Dialog, Field, Icon, Input, RadioCards, Select, TabPanel, Tabs, cn, useToast } from '../../ui';
import { safeRenderSvg, svgDimensions } from '../../lib/render';
import {
  CUSTOM_PAGE_MAX_MM,
  CUSTOM_PAGE_MIN_MM,
  DEFAULT_PNG_SIZE,
  PAPER_SIZES,
  PNG_SIZES,
  SCAN_DISTANCES,
  downloadEps,
  downloadFileName,
  downloadPdf,
  downloadPng,
  downloadSvg,
  formatPrintSize,
  maxQrWidthMm,
  pageSizeMm,
  placeOnPage,
  recommendedPrintSizeMm,
  type DownloadFormat,
  type Orientation,
  type PaperId,
} from '../../lib/download';

export interface DownloadDialogProps {
  open: boolean;
  onClose: () => void;
  payload: string;
  design: Design;
  /** Base file name without extension. */
  name: string;
}

export function DownloadDialog({ open, onClose, payload, design, name }: DownloadDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Download your QR code"
      description="Pick a format. Vector files (SVG, PDF, EPS) stay sharp at any size."
      size="lg"
    >
      {open && <DownloadPanel payload={payload} design={design} name={name} />}
    </Dialog>
  );
}

const FORMAT_INFO: Record<DownloadFormat, { label: string; description: string }> = {
  png: { label: 'PNG', description: 'For screens, documents and social posts.' },
  svg: { label: 'SVG', description: 'Vector. For designers and websites.' },
  pdf: { label: 'PDF', description: 'Vector, ready to print on a page.' },
  eps: { label: 'EPS', description: 'Vector. For print shops and older design tools.' },
};

export interface DownloadPanelProps {
  payload: string;
  design: Design;
  name: string;
  className?: string;
  /** Called after each successful download. */
  onDownloaded?: (format: DownloadFormat) => void;
}

/** The download controls (used inside DownloadDialog and inline in the wizard). */
export function DownloadPanel({ payload, design, name, className, onDownloaded }: DownloadPanelProps) {
  const [format, setFormat] = useState<DownloadFormat>('png');
  const [pngSize, setPngSize] = useState<number>(DEFAULT_PNG_SIZE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const markOnboarding = useMarkOnboarding();
  const toast = useToast();
  const autoId = useId();
  const tabsId = `dl${autoId.replace(/:/g, '')}`;

  // PDF settings
  const [paper, setPaper] = useState<PaperId>('a4');
  const [orientation, setOrientation] = useState<Orientation>('portrait');
  const [customW, setCustomW] = useState('100');
  const [customH, setCustomH] = useState('100');
  const [distanceId, setDistanceId] = useState(SCAN_DISTANCES[1].id);
  const [sizeText, setSizeText] = useState<string | null>(null);

  const modules = useMemo(() => {
    try {
      return getMatrix(payload, design.ecc).length;
    } catch {
      return undefined;
    }
  }, [payload, design.ecc]);
  const aspect = useMemo(() => {
    const r = safeRenderSvg(payload, design, { size: 256 });
    if (!r.ok) return 1;
    const d = svgDimensions(r.svg);
    return d.height / d.width;
  }, [payload, design]);

  const distance = SCAN_DISTANCES.find((d) => d.id === distanceId) ?? SCAN_DISTANCES[1];
  const recommended = recommendedPrintSizeMm(distance.meters, modules);
  const custom = { widthMm: Number(customW), heightMm: Number(customH) };
  const page = pageSizeMm(paper, orientation, custom);
  const maxWidth = maxQrWidthMm(page, aspect);
  const typed = sizeText === null ? Number.NaN : Number(sizeText.replace(',', '.'));
  const requested = typed > 0 ? typed : Math.min(recommended, maxWidth);
  const placement = placeOnPage(page, requested, aspect);
  const tooSmall = placement.width + 0.01 < recommended;
  const customInvalid =
    paper === 'custom' &&
    [custom.widthMm, custom.heightMm].some((v) => !Number.isFinite(v) || v < CUSTOM_PAGE_MIN_MM || v > CUSTOM_PAGE_MAX_MM);

  const fileName =
    format === 'png'
      ? downloadFileName(name, 'png', pngSize)
      : format === 'pdf'
        ? downloadFileName(name, 'pdf', paper === 'custom' ? 'print' : paper)
        : downloadFileName(name, format);

  const run = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      if (format === 'png') await downloadPng(payload, design, name, pngSize);
      else if (format === 'svg') await downloadSvg(payload, design, name);
      else if (format === 'eps') downloadEps(payload, design, name);
      else
        await downloadPdf(payload, design, name, {
          paper,
          orientation,
          custom,
          qrWidthMm: placement.width,
        });
      setDone(`Downloaded ${fileName}`);
      markOnboarding({ downloaded: true });
      onDownloaded?.(format);
    } catch (err) {
      const msg = errorMessage(err, 'The download failed. Please try again.');
      setError(msg);
      toast.error('Download failed', msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={cn('flex flex-col gap-5', className)}>
      <Tabs<DownloadFormat>
        id={tabsId}
        label="File format"
        variant="pills"
        value={format}
        onChange={(f) => {
          setFormat(f);
          setDone(null);
          setError(null);
        }}
        items={(Object.keys(FORMAT_INFO) as DownloadFormat[]).map((f) => ({ id: f, label: FORMAT_INFO[f].label }))}
      />
      <TabPanel tabsId={tabsId} id={format} className="-mt-2 flex flex-col gap-5">
      <p className="m-0 text-sm text-body">{FORMAT_INFO[format].description}</p>

      {format === 'png' && (
        <>
          <RadioCards<string>
            label="Size"
            columns={4}
            compact
            value={String(pngSize)}
            onChange={(v) => setPngSize(Number(v))}
            options={PNG_SIZES.map((s) => ({
              value: String(s),
              label: `${s} px`,
              badge: s === DEFAULT_PNG_SIZE ? <span className="text-[11px] font-semibold text-accent-ink">Default</span> : undefined,
            }))}
          />
          <Note>
            {pngSize >= 2048
              ? 'Large sizes are good for print. For professional printing a vector file (PDF, SVG, EPS) is even better.'
              : 'Great for screens, emails and documents.'}
            {design.transparentBg ? ' The background stays transparent.' : ''}
          </Note>
        </>
      )}

      {format === 'svg' && (
        <Note>Opens in Illustrator, Figma, Inkscape and every browser. Your logo is embedded in the file.</Note>
      )}

      {format === 'eps' && (
        <Note tone={design.logo || design.gradient ? 'warning' : 'info'}>
          {[
            'EPS uses square dots and plain colours for the best compatibility.',
            design.logo ? 'Your logo is not included, so add it in your layout tool.' : '',
            design.gradient ? 'The gradient is replaced by its first colour.' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        </Note>
      )}

      {format === 'pdf' && (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Paper">
              <Select
                value={paper}
                onChange={(e) => {
                  setPaper(e.target.value as PaperId);
                  setSizeText(null);
                }}
                options={[
                  { value: 'a4', label: PAPER_SIZES.a4.label },
                  { value: 'letter', label: PAPER_SIZES.letter.label },
                  { value: 'custom', label: 'Custom size' },
                ]}
              />
            </Field>
            {paper !== 'custom' ? (
              <Field label="Orientation">
                <Select
                  value={orientation}
                  onChange={(e) => setOrientation(e.target.value === 'landscape' ? 'landscape' : 'portrait')}
                  options={[
                    { value: 'portrait', label: 'Portrait' },
                    { value: 'landscape', label: 'Landscape' },
                  ]}
                />
              </Field>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Width (mm)" error={customInvalid ? `${CUSTOM_PAGE_MIN_MM}–${CUSTOM_PAGE_MAX_MM} mm` : undefined}>
                  <Input inputMode="decimal" value={customW} onChange={(e) => setCustomW(e.target.value)} />
                </Field>
                <Field label="Height (mm)">
                  <Input inputMode="decimal" value={customH} onChange={(e) => setCustomH(e.target.value)} />
                </Field>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-3 rounded-card border border-line bg-paper-2 p-4">
            <p className="m-0 flex items-center gap-2 text-sm font-semibold text-ink">
              <Icon name="info" size={18} />
              How big should it be?
            </p>
            <Field label="Where will people scan it?" hint={distance.example}>
              <Select
                value={distanceId}
                onChange={(e) => {
                  setDistanceId(e.target.value);
                  setSizeText(null);
                }}
                options={SCAN_DISTANCES.map((d) => ({
                  value: d.id,
                  label: `${d.label} (about ${d.meters < 1 ? `${Math.round(d.meters * 100)} cm` : `${d.meters} m`})`,
                }))}
              />
            </Field>
            <p className="m-0 text-sm text-body">
              Print it at least <strong className="text-ink">{formatPrintSize(recommended)}</strong> wide. Rule of
              thumb: size = scanning distance ÷ 10{modules && modules > 33 ? ', a bit more for detailed codes' : ''}.
            </p>
          </div>

          <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-[1fr_auto]">
            <Field
              label="Code width on the page (mm)"
              hint={`Up to ${Math.floor(maxWidth)} mm fits on this page with a 1 cm margin.`}
              error={placement.shrunk ? `Too big for this page, so we will use ${Math.floor(placement.width)} mm.` : undefined}
            >
              <Input
                inputMode="decimal"
                value={sizeText ?? String(Math.round(Math.min(recommended, maxWidth)))}
                onChange={(e) => setSizeText(e.target.value)}
                rightSlot={<span className="pr-3 text-sm text-muted">mm</span>}
              />
            </Field>
            <PagePreview page={page} placement={placement} />
          </div>
          {tooSmall && !placement.shrunk && (
            <Note tone="warning">
              This is smaller than we recommend for this distance. It may be hard to scan.
            </Note>
          )}
          {tooSmall && placement.shrunk && (
            <Note tone="warning">The page is too small for the recommended size. Choose a larger paper.</Note>
          )}
        </div>
      )}

      </TabPanel>

      <div className="flex flex-col gap-2 border-t border-line pt-4 sm:flex-row sm:items-center">
        <Button
          size="lg"
          leftIcon="download"
          loading={busy}
          disabled={customInvalid && format === 'pdf'}
          onClick={run}
          className="sm:min-w-56"
        >
          Download {FORMAT_INFO[format].label}
        </Button>
        <span className="min-w-0 truncate font-mono text-[13px] text-muted">{fileName}</span>
      </div>
      <div aria-live="polite" className="min-h-5">
        {done && (
          <p className="m-0 flex items-center gap-2 text-sm text-accent-ink">
            <Icon name="check-circle" size={18} />
            {done}
          </p>
        )}
        {error && (
          <p role="alert" className="m-0 flex items-center gap-2 text-sm text-danger">
            <Icon name="alert" size={18} />
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warning' }) {
  return (
    <p
      className={cn(
        'm-0 flex items-start gap-2 rounded-card px-3.5 py-3 text-[13px] leading-snug',
        tone === 'warning' ? 'bg-warn-soft text-warn-ink' : 'bg-paper-2 text-body',
      )}
    >
      <Icon name={tone === 'warning' ? 'alert' : 'info'} size={16} className="mt-px shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** Small to-scale sketch of the page with the code's position. */
function PagePreview({
  page,
  placement,
}: {
  page: { widthMm: number; heightMm: number };
  placement: { x: number; y: number; width: number; height: number };
}) {
  const box = 96;
  const scale = box / Math.max(page.widthMm, page.heightMm);
  const w = page.widthMm * scale;
  const h = page.heightMm * scale;
  return (
    <svg
      width={box}
      height={box}
      viewBox={`0 0 ${box} ${box}`}
      role="img"
      aria-label={`Page preview: ${Math.round(page.widthMm)} by ${Math.round(page.heightMm)} mm, code ${Math.round(placement.width)} mm wide in the centre`}
      className="shrink-0"
    >
      <rect
        x={(box - w) / 2}
        y={(box - h) / 2}
        width={w}
        height={h}
        fill="#FFFFFF"
        stroke="var(--color-line-2)"
      />
      <rect
        x={(box - w) / 2 + placement.x * scale}
        y={(box - h) / 2 + placement.y * scale}
        width={placement.width * scale}
        height={placement.height * scale}
        fill="var(--color-ink)"
        rx="1"
      />
    </svg>
  );
}

/**
 * Scannability panel: contrast ratio, rule-based warnings and a real decode test (render → canvas → jsQR),
 * debounced so dragging a slider doesn't run dozens of tests. Results are announced politely to screen readers.
 */
import type { Design } from '@qrforge/shared';
import { useEffect, useMemo, useState } from 'react';
import { Badge, Icon, Spinner, cn, useDebouncedValue, type IconName } from '../../ui';
import {
  designIssues,
  runScanTest,
  scanVerdict,
  worstContrast,
  type ScanTestResult,
  type ScanTestStatus,
  type VerdictTone,
} from '../../lib/scannability';

const TONES: Record<VerdictTone, { box: string; icon: IconName }> = {
  success: { box: 'border-accent/30 bg-accent-soft text-accent-ink', icon: 'check-circle' },
  warning: { box: 'border-amber/60 bg-warn-soft text-warn-ink', icon: 'alert' },
  danger: { box: 'border-danger/30 bg-danger-soft text-danger', icon: 'x-circle' },
  info: { box: 'border-line bg-paper-2 text-ink', icon: 'info' },
};

export interface ScannabilityPanelProps {
  payload: string;
  design: Design;
  className?: string;
}

export function ScannabilityPanel({ payload, design, className }: ScannabilityPanelProps) {
  const input = useMemo(() => ({ payload, design }), [payload, design]);
  const debounced = useDebouncedValue(input, 450);
  const [result, setResult] = useState<ScanTestResult | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setRunning(true);
    void runScanTest(debounced.payload, debounced.design).then((r) => {
      if (cancelled) return;
      setResult(r);
      setRunning(false);
    });
    return () => {
      cancelled = true;
    };
  }, [debounced]);

  const stale = running || debounced !== input;
  const status: ScanTestStatus = stale && !result ? 'checking' : (result?.status ?? 'checking');
  const contrast = useMemo(() => worstContrast(design), [design]);
  const issues = useMemo(() => designIssues(design), [design]);
  const verdict = scanVerdict({
    status,
    contrast,
    warnings: issues.warnings,
    notes: issues.notes,
    smallOk: result?.smallOk,
    logoFailed: result?.logoFailed,
    message: result?.message,
  });
  const tone = TONES[verdict.tone];

  return (
    <section
      aria-label="Scannability"
      className={cn('flex flex-col gap-2 rounded-[12px] border px-4 py-3.5 text-sm', tone.box, className)}
    >
      <div className="flex items-start gap-3">
        <Icon name={tone.icon} size={20} className="mt-px shrink-0" />
        <p className="m-0 min-w-0 flex-1 font-medium leading-snug" aria-live="polite">
          {verdict.title}
        </p>
        {stale ? (
          <Spinner size={16} label="Checking" />
        ) : status === 'pass' ? (
          <Badge tone="success" icon="check">
            Scans
          </Badge>
        ) : status === 'fail' ? (
          <Badge tone="danger" icon="x">
            No scan
          </Badge>
        ) : null}
      </div>
      {verdict.details.length > 0 && (
        <ul className="m-0 flex list-disc flex-col gap-1 pl-12 text-[13px] leading-snug opacity-95">
          {verdict.details.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      )}
      <p className="m-0 pl-8 text-[12px] opacity-80">
        We test a real scan of this design in your browser. Always try it with your phone before printing.
      </p>
    </section>
  );
}

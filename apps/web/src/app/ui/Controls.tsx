/** Pagination, CopyButton and Tooltip. */
import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { formatNumber } from '@qrforge/shared';
import { Button, IconButton, type ButtonSize, type ButtonVariant } from './Button';
import { cn } from './cn';
import { Icon } from './Icon';

// ───────────────────────── Pagination ─────────────────────────

export interface PaginationProps {
  /** 1-based */
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  /** e.g. "codes" → "1–25 of 120 codes" */
  noun?: string;
  className?: string;
}

export function Pagination({ page, pageSize, total, onPageChange, noun, className }: PaginationProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav
      aria-label="Pagination"
      className={cn('flex flex-wrap items-center justify-between gap-3 text-sm text-body', className)}
    >
      <p className="tabular" aria-live="polite">
        {total === 0
          ? `No ${noun ?? 'results'}`
          : `${formatNumber(from)}–${formatNumber(to)} of ${formatNumber(total)}${noun ? ` ${noun}` : ''}`}
      </p>
      {pages > 1 && (
        <div className="flex items-center gap-1">
          <IconButton
            label="Previous page"
            icon="chevron-left"
            variant="secondary"
            size="sm"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          />
          <span className="tabular px-2">
            Page {page} of {pages}
          </span>
          <IconButton
            label="Next page"
            icon="chevron-right"
            variant="secondary"
            size="sm"
            disabled={page >= pages}
            onClick={() => onPageChange(page + 1)}
          />
        </div>
      )}
    </nav>
  );
}

// ───────────────────────── CopyButton ─────────────────────────

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // fallback for insecure contexts / older browsers
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      // copying is not supported here: report failure
    }
    ta.remove();
    return ok;
  }
}

export interface CopyButtonProps {
  value: string;
  label?: string;
  copiedLabel?: string;
  /** Icon-only button (label becomes the aria-label). */
  iconOnly?: boolean;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  onCopied?: () => void;
}

export function CopyButton({
  value,
  label = 'Copy',
  copiedLabel = 'Copied',
  iconOnly,
  variant = 'secondary',
  size = 'sm',
  className,
  onCopied,
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const copy = async () => {
    if (await writeClipboard(value)) {
      setCopied(true);
      onCopied?.();
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    }
  };
  if (iconOnly) {
    return (
      <>
        <IconButton
          label={copied ? copiedLabel : label}
          icon={copied ? 'check' : 'copy'}
          size="sm"
          onClick={copy}
          className={className}
        />
        <span className="sr-only" aria-live="polite">
          {copied ? copiedLabel : ''}
        </span>
      </>
    );
  }
  return (
    <Button
      variant={variant}
      size={size}
      onClick={copy}
      leftIcon={copied ? 'check' : 'copy'}
      className={className}
    >
      <span aria-live="polite">{copied ? copiedLabel : label}</span>
    </Button>
  );
}

// ───────────────────────── Tooltip ─────────────────────────

export interface TooltipProps {
  content: ReactNode;
  /** A single focusable element (button, link, …). */
  children: ReactElement<{ 'aria-describedby'?: string }>;
  side?: 'top' | 'bottom';
  className?: string;
}

/** Hover/focus tooltip that also describes the trigger via aria-describedby. */
export function Tooltip({ content, children, side = 'top', className }: TooltipProps) {
  const autoId = useId();
  const id = `tip${autoId.replace(/:/g, '')}`;
  const [open, setOpen] = useState(false);
  const trigger = isValidElement(children)
    ? cloneElement(children, {
        'aria-describedby': [children.props['aria-describedby'], id].filter(Boolean).join(' '),
      })
    : children;
  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
    >
      {trigger}
      <span
        role="tooltip"
        id={id}
        className={cn(
          'pointer-events-none absolute left-1/2 z-50 w-max max-w-64 -translate-x-1/2 rounded-[8px] bg-ink px-2.5 py-1.5 text-[13px] leading-snug text-white shadow-pop transition-opacity',
          side === 'top' ? 'bottom-full mb-2' : 'top-full mt-2',
          open ? 'opacity-100' : 'invisible opacity-0',
          className,
        )}
      >
        {content}
      </span>
    </span>
  );
}

/** Small (i) icon with a tooltip — for inline help next to labels. */
export function InfoTip({ content, label = 'More info' }: { content: ReactNode; label?: string }) {
  return (
    <Tooltip content={content}>
      <button
        type="button"
        aria-label={label}
        className="inline-flex h-6 w-6 items-center justify-center rounded-full text-muted hover:text-ink"
      >
        <Icon name="info" size={16} />
      </button>
    </Tooltip>
  );
}

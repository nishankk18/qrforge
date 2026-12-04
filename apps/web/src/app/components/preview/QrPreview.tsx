/**
 * Live SVG preview of a QR code (memoised `renderSvg` from @qrforge/qr). Also used for thumbnails in lists.
 *
 * The SVG is injected with dangerouslySetInnerHTML. That is safe here because the markup is produced by our own
 * renderer: every colour is a validated hex value (DesignSchema), the frame text and the logo href are
 * XML-escaped by the renderer, and the payload only affects module geometry — no user string reaches the markup
 * unescaped. Inline SVG (rather than an <img src="data:">) is needed so the logo `<image href>` can load from the
 * file host. Element ids are prefixed per instance so gradients of several previews on one page never collide.
 */
import type { Design } from '@qrforge/shared';
import { memo, useId, useMemo } from 'react';
import { Icon, cn } from '../../ui';
import { PREVIEW_RENDER_SIZE, logoSource, safeRenderSvg, uniquifySvgIds } from '../../lib/render';

export interface QrPreviewProps {
  payload: string;
  design: Design;
  /** Rendered size in CSS px. */
  size?: number;
  className?: string;
  /** Accessible label; defaults to "QR code preview". */
  label?: string;
}

function QrPreviewImpl({ payload, design, size = 240, className, label = 'QR code preview' }: QrPreviewProps) {
  const reactId = useId();
  const prefix = `qp${reactId.replace(/[^A-Za-z0-9]/g, '')}`;
  const logoHref = logoSource(design) ?? undefined;
  // Thumbnails don't need a 512 px render; keep the path data small for long lists.
  const renderSize = size <= 96 ? 256 : PREVIEW_RENDER_SIZE;

  const result = useMemo(
    () => safeRenderSvg(payload, design, { size: renderSize, logoHref }),
    [payload, design, renderSize, logoHref],
  );
  const markup = useMemo(
    () =>
      result.ok
        ? uniquifySvgIds(result.svg, prefix).replace(
            /^<svg\b/,
            // Scale with the container; hide the inner SVG from assistive tech (the wrapper carries the label).
            '<svg aria-hidden="true" focusable="false" style="display:block;width:100%;height:auto"',
          )
        : '',
    [result, prefix],
  );

  if (!result.ok) {
    return (
      <div
        role="img"
        aria-label={label ? `${label}: ${result.error}` : result.error}
        className={cn(
          'flex aspect-square flex-col items-center justify-center gap-2 rounded-card border border-dashed border-line-2 bg-paper-2 p-3 text-center text-muted',
          className,
        )}
        style={{ width: size, maxWidth: '100%' }}
      >
        <Icon name="qr" size={size <= 96 ? 20 : 32} />
        {size > 96 && <p className="text-[13px] leading-snug">{result.error}</p>}
      </div>
    );
  }

  return (
    <div
      // An empty label means "decorative" (e.g. a thumbnail inside an already-labelled button).
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
      className={cn('shrink-0', className)}
      style={{ width: size, maxWidth: '100%' }}
      // Trusted markup from our own renderer — see the file comment.
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

/** Memoised: re-renders only when payload, design object or size change. */
export const QrPreview = memo(QrPreviewImpl);

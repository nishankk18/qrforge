/** Result of a bulk run: summary, rows that failed, the created codes and "Download all as ZIP". */
import { QR_TYPES, dayKey, formatNumber, type Code } from '@qrforge/shared';
import { useRef, useState } from 'react';
import { saveBlob } from '../../api/client';
import { DownloadDialog } from '../../components/download/DownloadDialog';
import { ZIP_PNG_SIZES, buildCodesZip, type ZipImageFormat } from '../../lib/zip';
import { paths } from '../../router';
import { useMarkOnboarding } from '../../shell';
import {
  Banner,
  Button,
  Card,
  CardHeader,
  CopyButton,
  Field,
  LinkButton,
  Pagination,
  ProgressBar,
  Select,
  useToast,
} from '../../ui';
import type { BulkSubmitResult } from './submit';

const PAGE_SIZE = 25;

export function BulkResults({ result, onRestart }: { result: BulkSubmitResult; onRestart: () => void }) {
  const { created, failed, stopped } = result;
  const toast = useToast();
  const markOnboarding = useMarkOnboarding();
  const [format, setFormat] = useState<ZipImageFormat>('png');
  const [size, setSize] = useState<number>(1024);
  const [zipProgress, setZipProgress] = useState<{ done: number; total: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [page, setPage] = useState(1);
  const [downloading, setDownloading] = useState<Code | null>(null);

  const downloadZip = async () => {
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setZipProgress({ done: 0, total: created.length });
    try {
      const blob = await buildCodesZip(created, {
        format,
        size,
        signal: ctrl.signal,
        onProgress: (done, total) => setZipProgress({ done, total }),
      });
      saveBlob(blob, `qr-codes-${dayKey()}.zip`);
      markOnboarding({ downloaded: true });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        toast.error('Could not build the ZIP file', err instanceof Error ? err.message : undefined);
      }
    } finally {
      setZipProgress(null);
      abortRef.current = null;
    }
  };

  const pageCodes = created.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <div className="flex flex-col gap-6">
      {created.length > 0 ? (
        <Banner
          tone={failed.length ? 'warning' : 'success'}
          title={`Created ${formatNumber(created.length)} ${created.length === 1 ? 'code' : 'codes'}`}
        >
          {failed.length
            ? `${formatNumber(failed.length)} ${failed.length === 1 ? 'row was' : 'rows were'} not created. See the list below.`
            : 'Every row in your file is now a QR code.'}
        </Banner>
      ) : (
        <Banner tone="danger" title="No codes were created">
          {stopped ?? 'Check the rows below and try again.'}
        </Banner>
      )}
      {stopped && created.length > 0 && (
        <Banner tone="warning" title="The upload stopped early">
          {stopped}
        </Banner>
      )}

      {created.length > 0 && (
        <Card as="section" aria-labelledby="bulk-zip-title">
          <CardHeader
            title={<span id="bulk-zip-title">Download all as ZIP</span>}
            description="One image per code, named after the code, plus codes.csv with every short link."
          />
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Format" className="w-full sm:w-40">
              <Select
                value={format}
                onChange={(e) => setFormat(e.target.value as ZipImageFormat)}
                disabled={!!zipProgress}
              >
                <option value="png">PNG</option>
                <option value="svg">SVG (for print)</option>
              </Select>
            </Field>
            {format === 'png' && (
              <Field label="Size" className="w-full sm:w-40">
                <Select
                  value={String(size)}
                  onChange={(e) => setSize(Number(e.target.value))}
                  disabled={!!zipProgress}
                >
                  {ZIP_PNG_SIZES.map((s) => (
                    <option key={s} value={s}>
                      {s} × {s} px
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {zipProgress ? (
              <Button variant="secondary" onClick={() => abortRef.current?.abort()}>
                Cancel
              </Button>
            ) : (
              <Button leftIcon="download" onClick={() => void downloadZip()}>
                Download ZIP
              </Button>
            )}
          </div>
          {zipProgress && (
            <div className="mt-4 flex flex-col gap-2" aria-live="polite">
              <ProgressBar
                value={zipProgress.total ? zipProgress.done / zipProgress.total : 0}
                label="Building ZIP"
              />
              <p className="text-[13px] text-muted">
                Drawing {formatNumber(zipProgress.done)} of {formatNumber(zipProgress.total)} codes…
              </p>
            </div>
          )}
        </Card>
      )}

      {failed.length > 0 && (
        <Card as="section" padding="none" aria-labelledby="bulk-failed-title">
          <div className="px-5 pb-2 pt-5 sm:px-6">
            <h2 id="bulk-failed-title" className="font-display text-lg font-bold text-ink">
              Rows not created
            </h2>
          </div>
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-paper-2 text-muted">
                <tr>
                  <th scope="col" className="w-16 px-5 py-2 font-semibold sm:px-6">
                    Row
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Name
                  </th>
                  <th scope="col" className="px-5 py-2 font-semibold sm:px-6">
                    Why
                  </th>
                </tr>
              </thead>
              <tbody>
                {failed.map((f) => (
                  <tr key={`${f.line}:${f.message}`} className="border-t border-line align-top">
                    <td className="tabular px-5 py-2 text-muted sm:px-6">{f.line}</td>
                    <th scope="row" className="px-3 py-2 font-medium text-ink">
                      {f.name || '—'}
                    </th>
                    <td className="px-5 py-2 text-danger sm:px-6">{f.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {created.length > 0 && (
        <Card as="section" padding="none" aria-labelledby="bulk-created-title">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-2 pt-5 sm:px-6">
            <h2 id="bulk-created-title" className="font-display text-lg font-bold text-ink">
              New codes
            </h2>
            <LinkButton to={paths.codes} variant="secondary" size="sm" rightIcon="arrow-right">
              Go to your codes
            </LinkButton>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-left text-sm">
              <thead className="text-muted">
                <tr className="border-b border-line">
                  <th scope="col" className="px-5 py-2 font-semibold sm:px-6">
                    Name
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Type
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Short link
                  </th>
                  <th scope="col" className="px-5 py-2 text-right font-semibold sm:px-6">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {pageCodes.map((c) => (
                  <tr key={c.id} className="border-b border-line last:border-0">
                    <th scope="row" className="px-5 py-2 font-medium sm:px-6">
                      <LinkButton
                        to={paths.code(c.id)}
                        variant="ghost"
                        size="sm"
                        className="-ml-3 text-accent"
                      >
                        {c.name}
                      </LinkButton>
                    </th>
                    <td className="px-3 py-2 text-body">
                      {QR_TYPES[c.type]?.label ?? c.type}{' '}
                      <span className="text-[13px] text-muted">· {c.mode}</span>
                    </td>
                    <td className="px-3 py-2">
                      {c.shortUrl ? (
                        <span className="flex items-center gap-1">
                          <span className="truncate font-mono text-[13px] text-body">{c.shortUrl}</span>
                          <CopyButton value={c.shortUrl} iconOnly label={`Copy short link for ${c.name}`} />
                        </span>
                      ) : (
                        <span className="text-[13px] text-muted">Static, no short link</span>
                      )}
                    </td>
                    <td className="px-5 py-2 text-right sm:px-6">
                      <Button
                        variant="secondary"
                        size="sm"
                        leftIcon="download"
                        onClick={() => setDownloading(c)}
                      >
                        Download
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {created.length > PAGE_SIZE && (
            <Pagination
              className="px-5 py-4 sm:px-6"
              page={page}
              pageSize={PAGE_SIZE}
              total={created.length}
              onPageChange={setPage}
              noun="codes"
            />
          )}
        </Card>
      )}

      <div>
        <Button variant="secondary" leftIcon="upload" onClick={onRestart}>
          Upload another file
        </Button>
      </div>

      {downloading && (
        <DownloadDialog
          open
          onClose={() => setDownloading(null)}
          payload={downloading.qrPayload}
          design={downloading.design}
          name={downloading.name}
        />
      )}
    </div>
  );
}

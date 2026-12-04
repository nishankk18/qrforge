/**
 * Bulk create (SPEC §12): CSV template → upload (papaparse) → column mapping → design → validated preview →
 * chunked POST /codes/bulk (≤ plan bulkRows per request) with progress → results + "Download all as ZIP".
 *
 * Needs the `bulk` feature (Advanced+; Starter sees an upgrade card) and the editor role.
 * Rows are validated in the browser with the same shared zod schemas the API uses, so the preview is exact;
 * the server still validates everything again.
 */
import {
  DEFAULT_DESIGN,
  canUse,
  formatLimit,
  formatNumber,
  type BulkCreateResponse,
  type Design,
  type Folder,
  type ListResponse,
  type QrMode,
} from '@qrforge/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage, isApiError, queryKeys } from '../../api/client';
import {
  autoMapColumns,
  buildBulkRows,
  columnsForTypes,
  isBulkType,
  type BulkTypeId,
  type ColumnMapping,
} from '../../lib/csv';
import { UpgradeCard, openUpgradeDialog, useHasRole, useMarkOnboarding, useMeData } from '../../shell';
import {
  Banner,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Icon,
  PageHeader,
  ProgressBar,
  useToast,
} from '../../ui';
import { BulkResults } from './BulkResults';
import { DesignPicker, type DesignChoice } from './DesignPicker';
import { MappingCard } from './MappingCard';
import { PreviewTable } from './PreviewTable';
import { TemplateCard } from './TemplateCard';
import { UploadCard, type LoadedFile } from './UploadCard';
import { submitBulk, type BulkSubmitResult } from './submit';

export default function BulkPage() {
  const me = useMeData();
  const canEdit = useHasRole('editor');
  const bulkAllowed = canUse(me.plan, 'bulk') && me.plan.limits.bulkRows > 0;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Bulk create" description="Create many QR codes at once from a spreadsheet." />
      {!bulkAllowed ? (
        <>
          <UpgradeCard
            feature="bulk"
            description="Create up to 100 codes per upload on Advanced, or 500 on Professional."
          />
          <HowItWorks />
        </>
      ) : !canEdit ? (
        <EmptyState
          icon="lock"
          title="Only editors can create codes"
          description="Ask a workspace admin to make you an editor."
        />
      ) : (
        <BulkWizard />
      )}
    </div>
  );
}

function HowItWorks() {
  const steps = [
    'Download a CSV template for the kinds of codes you need.',
    'Fill in one row per code in Excel, Numbers or Google Sheets.',
    'Upload the file, check the preview and create every code in one go.',
    'Download all the images as one ZIP file.',
  ];
  return (
    <Card>
      <CardHeader title="How bulk create works" as="h2" />
      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        {steps.map((s, i) => (
          <li key={s} className="flex items-start gap-3 text-[15px] text-body">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-sand font-semibold text-ink">
              {i + 1}
            </span>
            <span className="pt-0.5">{s}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function BulkWizard() {
  const me = useMeData();
  const qc = useQueryClient();
  const toast = useToast();
  const markOnboarding = useMarkOnboarding();
  const { limits } = me.plan;

  const [file, setFile] = useState<LoadedFile | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [defaultType, setDefaultType] = useState<BulkTypeId>('url');
  const [defaultMode, setDefaultMode] = useState<QrMode | 'auto'>('auto');
  const [designChoice, setDesignChoice] = useState<DesignChoice>(me.org.brandDesign ? 'brand' : 'default');
  const [design, setDesign] = useState<Design>(me.org.brandDesign ?? DEFAULT_DESIGN);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<BulkSubmitResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const timeZone = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return undefined;
    }
  }, []);

  // Validation reruns on every mapping change; defer it so selects stay responsive on big files.
  const deferredMapping = useDeferredValue(mapping);
  const rows = useMemo(
    () =>
      file
        ? buildBulkRows(file.parsed.rows, deferredMapping, {
            type: defaultType,
            mode: defaultMode,
            design,
            timeZone,
          })
        : [],
    [file, deferredMapping, defaultType, defaultMode, design, timeZone],
  );

  const types = useMemo(() => {
    const set = new Set<BulkTypeId>([defaultType]);
    for (const r of rows) if (r.type && isBulkType(r.type)) set.add(r.type);
    return [...set];
  }, [rows, defaultType]);
  const columns = useMemo(() => columnsForTypes(types), [types]);

  const ready = rows.filter((r) => r.input);
  const needDynamic = ready.filter((r) => r.mode === 'dynamic').length;
  const needStatic = ready.length - needDynamic;
  const roomDynamic =
    limits.dynamicCodes === null ? Infinity : Math.max(0, limits.dynamicCodes - me.usage.dynamicCodes);
  const roomStatic =
    limits.staticCodes === null ? Infinity : Math.max(0, limits.staticCodes - me.usage.staticCodes);
  const overDynamic = needDynamic > roomDynamic;
  const overStatic = needStatic > roomStatic;
  const running = progress !== null;
  const requests = Math.ceil(ready.length / Math.max(1, limits.bulkRows));

  // Warn before leaving mid-upload.
  useEffect(() => {
    if (!running) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [running]);

  const reset = () => {
    setFile(null);
    setMapping({});
    setResult(null);
    setProgress(null);
  };

  const submit = async () => {
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setProgress({ done: 0, total: ready.length });
    const res = await submitBulk(
      rows,
      {
        listFolders: () => api.get<ListResponse<Folder>>('/folders').then((r) => r.items),
        createFolder: (name) => api.post<Folder>('/folders', { name }),
        bulkCreate: (body) => api.post<BulkCreateResponse>('/codes/bulk', { rows: body }),
      },
      {
        chunkSize: limits.bulkRows,
        signal: ctrl.signal,
        onProgress: (done, total) => setProgress({ done, total }),
        describeError: (err) => ({
          message:
            isApiError(err) && err.isPlanError
              ? 'Not created: your plan limit was reached. Upgrade to create the rest.'
              : `Not created: ${errorMessage(err)}`,
          stop: true,
        }),
      },
    );
    abortRef.current = null;
    setProgress(null);
    setResult(res);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    void qc.invalidateQueries({ queryKey: queryKeys.codes() });
    void qc.invalidateQueries({ queryKey: queryKeys.folders });
    void qc.invalidateQueries({ queryKey: queryKeys.me });
    if (res.created.length) {
      markOnboarding({ createdCode: true });
      toast.success(
        `Created ${formatNumber(res.created.length)} ${res.created.length === 1 ? 'code' : 'codes'}`,
      );
    }
  };

  if (result) return <BulkResults result={result} onRestart={reset} />;

  return (
    <>
      <TemplateCard />
      <UploadCard
        file={file}
        disabled={running}
        onLoaded={(f) => {
          setFile(f);
          setMapping(autoMapColumns(f.parsed.headers));
        }}
        onClear={reset}
      />

      {file && (
        <>
          <MappingCard
            headers={file.parsed.headers}
            columns={columns}
            types={types}
            mapping={mapping}
            onMappingChange={setMapping}
            defaultType={defaultType}
            onDefaultTypeChange={setDefaultType}
            defaultMode={defaultMode}
            onDefaultModeChange={setDefaultMode}
            disabled={running}
          />
          <DesignPicker
            value={designChoice}
            disabled={running}
            onChange={(choice, d) => {
              setDesignChoice(choice);
              setDesign(d);
            }}
          />

          <Card as="section" aria-labelledby="bulk-review-title">
            <CardHeader
              title={<span id="bulk-review-title">5. Check and create</span>}
              description={
                <>
                  {formatNumber(ready.length)} of {formatNumber(rows.length)} rows are ready.
                  {requests > 1 &&
                    ` They are sent in ${requests} batches of up to ${formatNumber(limits.bulkRows)} (your plan's limit per upload).`}
                </>
              }
            />

            {(overDynamic || overStatic) && (
              <Banner
                tone="warning"
                className="mb-4"
                title="This file needs more room than your plan has"
                action={
                  <Button
                    variant="amber"
                    size="sm"
                    onClick={() =>
                      openUpgradeDialog({
                        reason: 'plan_limit',
                        limit: overDynamic ? 'dynamicCodes' : 'staticCodes',
                      })
                    }
                  >
                    Upgrade
                  </Button>
                }
              >
                {overDynamic &&
                  `It has ${formatNumber(needDynamic)} dynamic codes and your plan has room for ${formatNumber(roomDynamic)} more (limit ${formatLimit(limits.dynamicCodes)}). `}
                {overStatic &&
                  `It has ${formatNumber(needStatic)} static codes and your plan has room for ${formatNumber(roomStatic)} more (limit ${formatLimit(limits.staticCodes)}). `}
                Remove some rows or upgrade.
              </Banner>
            )}

            <PreviewTable rows={rows} />

            <div className="mt-5 flex flex-col gap-3 border-t border-line pt-5">
              {running ? (
                <div className="flex flex-col gap-2" aria-live="polite">
                  <ProgressBar
                    value={progress.total ? progress.done / progress.total : 0}
                    label="Creating codes"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-sm text-body">
                      Creating codes… {formatNumber(progress.done)} of {formatNumber(progress.total)}. Keep
                      this page open.
                    </p>
                    <Button variant="secondary" size="sm" onClick={() => abortRef.current?.abort()}>
                      Stop after this batch
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    size="lg"
                    leftIcon="layers"
                    disabled={ready.length === 0 || overDynamic || overStatic}
                    onClick={() => void submit()}
                  >
                    {ready.length === 0
                      ? 'No rows ready yet'
                      : `Create ${formatNumber(ready.length)} ${ready.length === 1 ? 'code' : 'codes'}`}
                  </Button>
                  {rows.length > ready.length && ready.length > 0 && (
                    <p className="flex items-center gap-1.5 text-[13px] text-muted">
                      <Icon name="info" size={16} />
                      Rows that need fixing are skipped.
                    </p>
                  )}
                </div>
              )}
            </div>
          </Card>
        </>
      )}
    </>
  );
}

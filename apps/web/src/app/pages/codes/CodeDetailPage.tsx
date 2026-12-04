/**
 * Code detail (/codes/:id): header (inline rename, status toggle, short link, open, download, duplicate, delete),
 * preview column (QR + phone-frame landing preview + quick stats) and edit tabs:
 * Content · Design · Rules · Tracking · Feedback (feedback codes). Static codes: content is read-only (it lives in the
 * printed pattern) with "Duplicate as new code"; Rules/Tracking are hidden.
 *
 * Each tab keeps its own draft (null = untouched, so background refetches show fresh data) and saves on its own.
 * Unsaved drafts survive tab switches and are guarded against leaving the page.
 */
import { QR_TYPES, canUse, type Design } from '@qrforge/shared';
import type { Code } from '@qrforge/shared/api';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { errorMessage, isApiError } from '../../api/client';
import { displayShortUrl } from '../../components/codes/codeList';
import { TypeTag } from '../../components/codes/CodeItems';
import { MoveToFolderDialog } from '../../components/codes/FolderDialogs';
import { isPlanError, useCode, useCodeActions, useFolders } from '../../components/codes/hooks';
import { InlineRename } from '../../components/codes/InlineRename';
import { ShortLinkFields, useWorkspaceDomains } from '../../components/codes/ShortLinkFields';
import {
  customSlugError,
  shortBaseFor,
  shortLinkOfCode,
  shortLinkPatch,
  shortLinkPreview,
  type ShortLinkChoice,
  type ShortLinkErrors,
} from '../../components/codes/shortLink';
import { useUnsavedChangesGuard } from '../../components/codes/useUnsavedChangesGuard';
import { isLegacyStatic } from '../../lib/codeModes';
import { fieldsUnder, sameValue } from '../../components/codes/values';
import { ContentForm, validateContent } from '../../components/content/ContentForm';
import { Designer } from '../../components/designer/Designer';
import { DownloadDialog } from '../../components/download/DownloadDialog';
import { LandingPreview } from '../../components/preview/LandingPreview';
import { QrPreview } from '../../components/preview/QrPreview';
import { RulesEditor } from '../../components/rules/RulesEditor';
import {
  browserTimeZone,
  comparableRulesForm,
  describeRules,
  rulesToForm,
  toRulesInput,
  type RulesFormState,
} from '../../components/rules/rulesForm';
import { TrackingEditor } from '../../components/tracking/TrackingEditor';
import { toTrackingInput, trackingToForm, type TrackingFormState } from '../../components/tracking/tracking';
import { paths } from '../../router';
import { ErrorState, useHasRole, useMarkOnboarding, useMeData } from '../../shell';
import {
  AnchorButton,
  Badge,
  Banner,
  Button,
  Card,
  CopyButton,
  EmptyState,
  Icon,
  LinkButton,
  Menu,
  Skeleton,
  SkeletonText,
  StatusBadge,
  Switch,
  Tabs,
  useConfirm,
  useToast,
  type MenuItem,
  type TabItem,
} from '../../ui';
import { NewFromStaticDialog } from './detail/DetailDialogs';
import { FeedbackPanel } from './detail/FeedbackPanel';
import { StatsCard } from './detail/StatsCard';

type TabId = 'content' | 'design' | 'rules' | 'tracking' | 'feedback';

export default function CodeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const query = useCode(id);

  if (query.isPending) return <DetailSkeleton />;
  if (query.isError) {
    if (isApiError(query.error) && (query.error.status === 404 || query.error.status === 403)) {
      return (
        <EmptyState
          icon="search"
          title="Code not found"
          description="It may have been deleted for good, or it belongs to another workspace."
          action={<LinkButton to={paths.codes}>Back to QR codes</LinkButton>}
        />
      );
    }
    return (
      <ErrorState error={query.error} onRetry={() => void query.refetch()} title="Could not load this code" />
    );
  }
  return <CodeDetail key={query.data.id} code={query.data} />;
}

function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading code">
      <Skeleton height={16} width={120} />
      <Skeleton height={36} width="50%" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        <Skeleton height={320} rounded="lg" />
        <div className="flex flex-col gap-4 rounded-panel border border-line bg-surface p-6">
          <Skeleton height={40} width="70%" />
          <SkeletonText lines={6} />
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── save bar ─────────────────────────

function SaveBar({
  dirty,
  saving,
  onSave,
  onDiscard,
  label = 'Save changes',
  note,
}: {
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onDiscard: () => void;
  label?: string;
  note?: ReactNode;
}) {
  return (
    <div className="sticky bottom-0 z-10 -mx-5 mt-6 flex flex-wrap items-center gap-3 border-t border-line bg-surface/95 px-5 py-3 backdrop-blur sm:-mx-6 sm:px-6">
      <p className="min-w-0 flex-1 text-sm text-muted" aria-live="polite">
        {dirty ? (
          <span className="inline-flex items-center gap-2 font-medium text-warn-ink">
            <span className="h-2 w-2 rounded-full bg-amber" aria-hidden="true" />
            Unsaved changes
          </span>
        ) : (
          (note ?? 'All changes saved')
        )}
      </p>
      {dirty && (
        <Button variant="ghost" size="sm" onClick={onDiscard} disabled={saving}>
          Discard
        </Button>
      )}
      <Button size="sm" onClick={onSave} loading={saving} disabled={!dirty}>
        {label}
      </Button>
    </div>
  );
}

function TabLabel({ children, dirty, count }: { children: ReactNode; dirty?: boolean; count?: number }) {
  return (
    <span className="inline-flex items-center gap-2">
      {children}
      {dirty ? (
        <span className="h-2 w-2 rounded-full bg-amber" role="img" aria-label="unsaved changes" />
      ) : count ? (
        <span className="rounded-full bg-sand px-2 py-0.5 text-xs font-semibold text-body">{count}</span>
      ) : null}
    </span>
  );
}

// ───────────────────────── detail ─────────────────────────

function CodeDetail({ code }: { code: Code }) {
  const me = useMeData();
  const plan = me.plan;
  const canEditRole = useHasRole('editor');
  const trashed = code.deletedAt !== null;
  const canEdit = canEditRole && !trashed;
  const actions = useCodeActions();
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const markOnboarding = useMarkOnboarding();
  const folders = useFolders();
  const [searchParams, setSearchParams] = useSearchParams();
  const tz = useMemo(() => browserTimeZone(), []);

  const isDynamic = code.mode === 'dynamic';
  const isUrlType = code.type === 'url';
  const features = {
    passwordExpiry: canUse(plan, 'passwordExpiry'),
    smartRedirects: canUse(plan, 'smartRedirects'),
    utmPixels: canUse(plan, 'utmPixels'),
  };

  // ── tabs
  const tabs: TabId[] = ['content', 'design'];
  if (isDynamic) tabs.push('rules', 'tracking');
  if (isDynamic && code.type === 'feedback') tabs.push('feedback');
  const requested = searchParams.get('tab') as TabId | null;
  const tab: TabId = requested && tabs.includes(requested) ? requested : 'content';
  const setTab = (t: TabId) => {
    const next = new URLSearchParams(searchParams);
    if (t === 'content') next.delete('tab');
    else next.set('tab', t);
    setSearchParams(next, { replace: true });
  };

  // ── saved values
  const savedContent = code.content as unknown as Record<string, unknown>;
  const savedRules = useMemo(() => rulesToForm(code.rules, tz), [code.rules, tz]);
  const savedTracking = useMemo(() => trackingToForm(code.utm, code.pixels), [code.utm, code.pixels]);

  // ── drafts (null = untouched)
  const [contentDraft, setContentDraft] = useState<Record<string, unknown> | null>(null);
  const [designDraft, setDesignDraft] = useState<Design | null>(null);
  const [rulesDraft, setRulesDraft] = useState<RulesFormState | null>(null);
  const [trackingDraft, setTrackingDraft] = useState<TrackingFormState | null>(null);
  const [contentErrors, setContentErrors] = useState<Record<string, string>>({});
  const [rulesErrors, setRulesErrors] = useState<Record<string, string>>({});
  const [trackingErrors, setTrackingErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<TabId | 'shortLink' | null>(null);

  // ── short link (dynamic, Professional: own domain / custom ending)
  const shortLinkPerms = { canDomain: canUse(plan, 'customDomain'), canSlug: canUse(plan, 'customSlug') };
  const showShortLink = isDynamic && (shortLinkPerms.canDomain || shortLinkPerms.canSlug);
  const domainsQuery = useWorkspaceDomains(isDynamic && shortLinkPerms.canDomain);
  const domains = domainsQuery.data?.items ?? [];
  const savedShortLink = useMemo(
    () => shortLinkOfCode({ domainId: code.domainId, slug: code.slug }),
    [code.domainId, code.slug],
  );
  const [shortLinkDraft, setShortLinkDraft] = useState<ShortLinkChoice | null>(null);
  const [shortLinkErrors, setShortLinkErrors] = useState<ShortLinkErrors>({});
  const shortLink = shortLinkDraft ?? savedShortLink;

  const content = contentDraft ?? savedContent;
  const design = designDraft ?? code.design;
  const rulesForm = rulesDraft ?? savedRules;
  const trackingForm = trackingDraft ?? savedTracking;

  const dirty = {
    content: contentDraft !== null && !sameValue(contentDraft, savedContent),
    design: designDraft !== null && !sameValue(designDraft, code.design),
    rules:
      rulesDraft !== null && !sameValue(comparableRulesForm(rulesDraft), comparableRulesForm(savedRules)),
    tracking: trackingDraft !== null && !sameValue(trackingDraft, savedTracking),
    shortLink:
      shortLinkDraft !== null &&
      (shortLinkDraft.domainId !== savedShortLink.domainId ||
        shortLinkDraft.slug.trim() !== savedShortLink.slug),
  };
  const anyDirty = dirty.content || dirty.design || dirty.rules || dirty.tracking || dirty.shortLink;
  // While the short link is being changed, the preview shows the pattern it will have.
  const qrPreviewPayload = dirty.shortLink
    ? shortLinkPreview(shortBaseFor(shortLink.domainId, domains), shortLink.slug)
    : code.qrPayload;
  const { confirmLeave } = useUnsavedChangesGuard(anyDirty);

  // ── dialogs
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [newFromStaticOpen, setNewFromStaticOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);

  const ref = { id: code.id, name: code.name, mode: code.mode };
  // A static code of a link type (made before those became dynamic-only): it keeps working as printed, but a new
  // version of it has to be a dynamic code.
  const legacyStatic = isLegacyStatic(code);
  const folderName = code.folderId
    ? folders.data?.items.find((f) => f.id === code.folderId)?.name
    : undefined;

  /**
   * Shared error handling for saves: plan errors → upgrade dialog (global); server field errors are shown inline
   * (`pickFields` maps request-body paths to the editor's keys); everything else → a toast.
   */
  const handleSaveError = (
    err: unknown,
    pickFields: (fields: Record<string, string>) => Record<string, string>,
    setErrors: (e: Record<string, string>) => void,
  ) => {
    if (isPlanError(err)) return;
    if (isApiError(err) && err.fields) {
      const f = pickFields(err.fields);
      if (Object.keys(f).length) setErrors(f);
    }
    toast.error('Could not save your changes', errorMessage(err));
  };
  const under = (prefix: string) => (fields: Record<string, string>) => fieldsUnder(fields, prefix);

  const saveContent = async () => {
    const v = validateContent(code.type, content);
    if (!v.ok) {
      setContentErrors(v.errors);
      toast.error('Please check the highlighted fields');
      return;
    }
    setSaving('content');
    try {
      await actions.update(code.id, { content: v.content });
      setContentDraft(null);
      setContentErrors({});
      toast.success('Content saved', isDynamic ? 'Your printed code now opens the new content.' : undefined);
    } catch (err) {
      handleSaveError(err, under('content'), setContentErrors);
    } finally {
      setSaving(null);
    }
  };

  const saveDesign = async () => {
    setSaving('design');
    try {
      await actions.update(code.id, { design });
      setDesignDraft(null);
      markOnboarding({ customizedDesign: true });
      toast.success('Design saved', 'Download the code again to get the new look.');
    } catch (err) {
      handleSaveError(err, under('design'), () => undefined);
    } finally {
      setSaving(null);
    }
  };

  const saveRules = async () => {
    const r = toRulesInput(rulesForm, {
      permissions: {
        passwordExpiry: features.passwordExpiry,
        smartRedirects: features.smartRedirects && isUrlType,
      },
      tz,
      initialExpiresAt: code.rules?.expiresAt ?? null,
    });
    if (!r.ok) {
      setRulesErrors(r.errors);
      toast.error('Please check the highlighted fields');
      return;
    }
    setSaving('rules');
    try {
      await actions.update(code.id, { rules: r.rules });
      setRulesDraft(null);
      setRulesErrors({});
      toast.success('Rules saved');
    } catch (err) {
      handleSaveError(err, under('rules'), setRulesErrors);
    } finally {
      setSaving(null);
    }
  };

  const saveTracking = async () => {
    const r = toTrackingInput(trackingForm, { utmAllowed: isUrlType });
    if (!r.ok) {
      setTrackingErrors(r.errors);
      toast.error('Please check the highlighted fields');
      return;
    }
    setSaving('tracking');
    try {
      await actions.update(code.id, isUrlType ? { utm: r.utm, pixels: r.pixels } : { pixels: r.pixels });
      setTrackingDraft(null);
      setTrackingErrors({});
      toast.success('Tracking saved');
    } catch (err) {
      // server paths (`utm.source`, `pixels.metaPixelId`) already match the editor's keys
      handleSaveError(
        err,
        (fields) =>
          Object.fromEntries(
            Object.entries(fields).filter(([k]) => k.startsWith('utm.') || k.startsWith('pixels.')),
          ),
        setTrackingErrors,
      );
    } finally {
      setSaving(null);
    }
  };

  const saveShortLink = async () => {
    const slugProblem = shortLinkPerms.canSlug ? customSlugError(shortLink.slug, true) : null;
    if (slugProblem) {
      setShortLinkErrors({ slug: slugProblem });
      toast.error('Please check the highlighted fields');
      return;
    }
    const patch = shortLinkPatch(shortLink, code, shortLinkPerms);
    if (Object.keys(patch).length === 0) {
      setShortLinkDraft(null);
      setShortLinkErrors({});
      return;
    }
    const ok = await confirm({
      title: 'Change the short link?',
      message:
        'The short link is part of the QR pattern. Copies you already printed or shared still point to the old link, which may stop working. Download and print the code again after this change.',
      confirmLabel: 'Change short link',
      tone: 'danger',
    });
    if (!ok) return;
    setSaving('shortLink');
    try {
      await actions.update(code.id, patch);
      setShortLinkDraft(null);
      setShortLinkErrors({});
      toast.success('Short link changed', 'Download the code again before you print it.');
    } catch (err) {
      handleSaveError(
        err,
        (fields) =>
          Object.fromEntries(Object.entries(fields).filter(([k]) => k === 'slug' || k === 'domainId')),
        setShortLinkErrors,
      );
    } finally {
      setSaving(null);
    }
  };

  const rename = async (name: string) => {
    try {
      await actions.update(code.id, { name });
      toast.success('Name saved');
    } catch (err) {
      if (!isPlanError(err)) toast.error('Could not rename the code', errorMessage(err));
      throw err;
    }
  };

  const toggleStatus = async (active: boolean) => {
    setStatusBusy(true);
    try {
      await actions.setStatus([ref], active ? 'active' : 'paused');
    } finally {
      setStatusBusy(false);
    }
  };

  const duplicate = async () => {
    if (!(await confirmLeave())) return;
    await actions.duplicate(ref, { open: true });
  };

  const trash = async () => {
    if (!(await confirmLeave())) return;
    const done = await actions.trash([ref]);
    if (done.length) navigate(paths.codes);
  };

  // ── tab panels
  const typeLabel = QR_TYPES[code.type].label;
  const rulesSavable = features.passwordExpiry || (features.smartRedirects && isUrlType);

  const shortLinkSection = showShortLink ? (
    <section
      aria-labelledby="short-link-title"
      className="flex flex-col gap-4 rounded-card border border-line bg-paper-2 p-4 sm:p-5"
    >
      <div className="flex flex-col gap-1">
        <h3 id="short-link-title" className="m-0 font-display text-base font-bold text-ink">
          Short link
        </h3>
        <p className="m-0 text-sm text-body">
          The domain and ending are part of the printed pattern. Only change them before you print: copies
          already printed keep the old link.
        </p>
      </div>
      <ShortLinkFields
        value={shortLink}
        onChange={(next) => {
          setShortLinkDraft(next);
          if (shortLinkErrors.slug || shortLinkErrors.domainId) setShortLinkErrors({});
        }}
        perms={shortLinkPerms}
        domains={domains}
        domainsLoading={domainsQuery.isLoading}
        errors={shortLinkErrors}
        disabled={!canEdit || saving === 'shortLink'}
        slugRequired
        savedDomainId={code.domainId}
      />
      {canEdit && dirty.shortLink && (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" onClick={() => void saveShortLink()} loading={saving === 'shortLink'}>
            Save short link
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={saving === 'shortLink'}
            onClick={() => {
              setShortLinkDraft(null);
              setShortLinkErrors({});
            }}
          >
            Discard
          </Button>
          <span className="text-[13px] text-muted">The preview shows the new pattern.</span>
        </div>
      )}
    </section>
  ) : null;

  const contentPanel = isDynamic ? (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-5">
        <p className="text-sm text-body">
          Changes go live as soon as you save. Printed copies of this code keep working.
        </p>
        <ContentForm
          type={code.type}
          mode={code.mode}
          value={content}
          errors={contentErrors}
          disabled={!canEdit || saving === 'content'}
          onChange={(next) => {
            setContentDraft(next);
            if (Object.keys(contentErrors).length) setContentErrors({});
          }}
        />
        {canEdit && (
          <SaveBar
            dirty={dirty.content}
            saving={saving === 'content'}
            onSave={saveContent}
            onDiscard={() => {
              setContentDraft(null);
              setContentErrors({});
            }}
            label="Save content"
          />
        )}
      </div>
      {shortLinkSection}
    </div>
  ) : (
    <div className="flex flex-col gap-5">
      {legacyStatic ? (
        <Banner
          tone="info"
          title="Static codes can't change after printing"
          action={
            canEdit ? (
              <Button
                size="sm"
                variant="secondary"
                leftIcon="copy"
                onClick={() => setNewFromStaticOpen(true)}
              >
                Make a dynamic copy
              </Button>
            ) : undefined
          }
        >
          This code keeps working as printed, and nobody can switch it off: its content is stored in the QR
          pattern itself. New {typeLabel} codes are always dynamic, so to change where it leads, make a
          dynamic copy and print that instead.
        </Banner>
      ) : (
        <Banner
          tone="info"
          title="Static codes can't change after printing"
          action={
            canEdit ? (
              <Button
                size="sm"
                variant="secondary"
                leftIcon="copy"
                onClick={() => setNewFromStaticOpen(true)}
              >
                Duplicate as new code
              </Button>
            ) : undefined
          }
        >
          The content is stored in the QR pattern itself, so it keeps working as printed and nobody can switch
          it off. To use different content, make a new code and print it instead.
        </Banner>
      )}
      <ContentForm
        type={code.type}
        mode={code.mode}
        value={savedContent}
        onChange={() => undefined}
        disabled
      />
    </div>
  );

  // The Designer includes the brand kit ("Apply") and templates ("Save as template", apply saved ones) sections.
  const designPanel = (
    <div className="flex flex-col gap-5">
      <Designer
        design={design}
        onChange={setDesignDraft}
        payload={code.qrPayload}
        disabled={!canEdit || saving === 'design'}
      />
      {canEdit && (
        <SaveBar
          dirty={dirty.design}
          saving={saving === 'design'}
          onSave={saveDesign}
          onDiscard={() => setDesignDraft(null)}
          label="Save design"
          note={isDynamic ? 'All changes saved' : 'Design changes only affect new downloads.'}
        />
      )}
    </div>
  );

  const rulesPanel = (
    <div className="flex flex-col">
      <RulesEditor
        value={rulesForm}
        onChange={(next) => {
          setRulesDraft(next);
          if (Object.keys(rulesErrors).length) setRulesErrors({});
        }}
        errors={rulesErrors}
        features={{ passwordExpiry: features.passwordExpiry, smartRedirects: features.smartRedirects }}
        smartRedirectsApply={isUrlType}
        disabled={!canEdit || saving === 'rules'}
      />
      {canEdit && rulesSavable && (
        <SaveBar
          dirty={dirty.rules}
          saving={saving === 'rules'}
          onSave={saveRules}
          onDiscard={() => {
            setRulesDraft(null);
            setRulesErrors({});
          }}
          label="Save rules"
        />
      )}
    </div>
  );

  const trackingPanel = (
    <div className="flex flex-col">
      <TrackingEditor
        value={trackingForm}
        onChange={(next) => {
          setTrackingDraft(next);
          if (Object.keys(trackingErrors).length) setTrackingErrors({});
        }}
        errors={trackingErrors}
        allowed={features.utmPixels}
        utmApplies={isUrlType}
        destinationUrl={isUrlType ? String((content as { url?: unknown }).url ?? '') : null}
        disabled={!canEdit || saving === 'tracking'}
      />
      {canEdit && features.utmPixels && (
        <SaveBar
          dirty={dirty.tracking}
          saving={saving === 'tracking'}
          onSave={saveTracking}
          onDiscard={() => {
            setTrackingDraft(null);
            setTrackingErrors({});
          }}
          label="Save tracking"
        />
      )}
    </div>
  );

  const tabItems: TabItem<TabId>[] = [
    {
      id: 'content',
      label: <TabLabel dirty={dirty.content || dirty.shortLink}>Content</TabLabel>,
      panel: contentPanel,
    },
    { id: 'design', label: <TabLabel dirty={dirty.design}>Design</TabLabel>, panel: designPanel },
  ];
  if (tabs.includes('rules')) {
    tabItems.push({
      id: 'rules',
      label: (
        <TabLabel dirty={dirty.rules} count={describeRules(code.rules).length}>
          Rules
        </TabLabel>
      ),
      panel: rulesPanel,
    });
  }
  if (tabs.includes('tracking')) {
    tabItems.push({
      id: 'tracking',
      label: <TabLabel dirty={dirty.tracking}>Tracking</TabLabel>,
      panel: trackingPanel,
    });
  }
  if (tabs.includes('feedback')) {
    tabItems.push({ id: 'feedback', label: 'Feedback', panel: <FeedbackPanel codeId={code.id} /> });
  }

  const menuItems: MenuItem[] = [];
  if (canEdit) menuItems.push({ label: 'Move to folder', icon: 'folder', onSelect: () => setMoveOpen(true) });
  if (isDynamic) menuItems.push({ label: 'View analytics', icon: 'chart', to: paths.analytics(code.id) });
  if (canEdit) {
    menuItems.push({
      label: 'Delete',
      icon: 'trash',
      danger: true,
      separatorBefore: true,
      onSelect: () => void trash(),
    });
  }

  return (
    <>
      {/* header */}
      <header className="flex flex-col gap-3">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-sm text-body">
          <LinkButton to={paths.codes} variant="ghost" size="sm" leftIcon="arrow-left" className="-ml-3">
            QR codes
          </LinkButton>
          {folderName && (
            <>
              <Icon name="chevron-right" size={14} className="text-muted" />
              <LinkButton
                to={`/?folder=${encodeURIComponent(code.folderId ?? '')}`}
                variant="ghost"
                size="sm"
              >
                {folderName}
              </LinkButton>
            </>
          )}
        </nav>
        <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1">
            <InlineRename value={code.name} onSave={rename} canEdit={canEdit} />
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm">
              <TypeTag type={code.type} />
              {isDynamic && (
                <Badge tone="info" mono>
                  Dynamic
                </Badge>
              )}
              <StatusBadge status={code.status} mode={code.mode} />
              {code.tags.map((t) => (
                <Badge key={t} tone="neutral" icon="tag">
                  {t}
                </Badge>
              ))}
            </div>
          </div>
          {isDynamic && code.status !== 'blocked' && !trashed && canEditRole && (
            <div className="flex items-center gap-3 rounded-card border border-line bg-surface px-4 py-1">
              <Switch
                label="Active"
                description={
                  code.status === 'active' ? 'Scans open your content' : 'Scans show a paused page'
                }
                checked={code.status === 'active'}
                disabled={statusBusy}
                onCheckedChange={toggleStatus}
              />
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isDynamic && code.shortUrl && (
            <div className="flex min-w-0 max-w-full items-center gap-1 rounded-control border border-line-2 bg-surface py-0.5 pl-3 pr-1">
              <Icon name="link" size={16} className="text-muted" />
              <span className="truncate font-mono text-[13px] text-body" title={code.shortUrl}>
                {displayShortUrl(code.shortUrl)}
              </span>
              <CopyButton
                value={code.shortUrl}
                iconOnly
                label="Copy short link"
                copiedLabel="Short link copied"
              />
            </div>
          )}
          {isDynamic && code.shortUrl && !trashed && (
            <AnchorButton
              href={code.shortUrl}
              target="_blank"
              rel="noopener noreferrer"
              variant="secondary"
              size="sm"
              rightIcon="external"
            >
              Open
            </AnchorButton>
          )}
          <Button
            variant="secondary"
            size="sm"
            leftIcon="download"
            onClick={() => setDownloadOpen(true)}
            disabled={trashed}
          >
            Download
          </Button>
          {canEdit && !legacyStatic && (
            <Button variant="secondary" size="sm" leftIcon="copy" onClick={() => void duplicate()}>
              Duplicate
            </Button>
          )}
          {menuItems.length > 0 && <Menu label="More actions" items={menuItems} />}
        </div>
      </header>

      {/* state banners */}
      {trashed && (
        <Banner
          tone="warning"
          title="This code is in the trash"
          action={
            canEditRole ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  leftIcon="restore"
                  onClick={() => void actions.restore([ref])}
                >
                  Restore
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={async () => {
                    if ((await actions.deleteForever([ref])).length) navigate(paths.trash);
                  }}
                >
                  Delete forever
                </Button>
              </>
            ) : undefined
          }
        >
          {isDynamic
            ? "It doesn't work while it's here. Restore it to use and edit it again."
            : 'Printed copies keep working, because a static code holds its data inside the pattern. Restore it to see it in your list again.'}
        </Banner>
      )}
      {code.status === 'blocked' && (
        <Banner tone="danger" title="This code was blocked by our team">
          {code.blockedReason ? `Reason: ${code.blockedReason}. ` : ''}People who scan it see a notice instead
          of your content. If you think this is a mistake, <Link to={paths.support}>contact support</Link>.
        </Banner>
      )}
      {!canEditRole && (
        <Banner tone="info">
          You have view-only access to this workspace, so you can&apos;t edit codes.
        </Banner>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        {/* preview column */}
        <aside className="flex flex-col gap-4 lg:sticky lg:top-6" aria-label="Preview">
          <Card padding="sm" className="flex flex-col items-center gap-3">
            <div className="flex w-full justify-center rounded-card bg-paper p-4">
              <QrPreview
                payload={qrPreviewPayload}
                design={design}
                size={220}
                label={`QR code for ${code.name}`}
              />
            </div>
            {dirty.shortLink && (
              <p className="w-full text-center text-[13px] text-muted">
                Preview with your unsaved short link. Downloads use the saved one until you save.
              </p>
            )}
            {!isDynamic && (
              <p className="w-full break-all text-center font-mono text-xs text-muted" title={code.qrPayload}>
                {code.qrPayload.length > 120 ? `${code.qrPayload.slice(0, 119)}…` : code.qrPayload}
              </p>
            )}
            <Button fullWidth leftIcon="download" onClick={() => setDownloadOpen(true)} disabled={trashed}>
              Download
            </Button>
          </Card>
          {isDynamic && (
            <Card padding="sm" as="section" aria-labelledby="landing-title" className="flex flex-col gap-3">
              <h2 id="landing-title" className="font-display text-base font-bold text-ink">
                What people see
              </h2>
              <LandingPreview
                key={code.updatedAt}
                type={code.type}
                mode={code.mode}
                content={content}
                shortUrl={dirty.content || trashed ? null : code.shortUrl}
              />
              {dirty.content && (
                <p className="text-[13px] text-muted">
                  Showing your unsaved changes. Save to update the live page.
                </p>
              )}
            </Card>
          )}
          <StatsCard code={code} />
        </aside>

        {/* edit tabs */}
        <Card padding="none" className="min-w-0">
          <div className="px-5 pt-3 sm:px-6">
            <Tabs<TabId>
              id="code-tabs"
              label={`${typeLabel} code settings`}
              value={tab}
              onChange={setTab}
              items={tabItems}
            />
          </div>
          <div className="h-5 sm:h-6" aria-hidden="true" />
        </Card>
      </div>

      <DownloadDialog
        open={downloadOpen}
        onClose={() => setDownloadOpen(false)}
        payload={code.qrPayload}
        design={design}
        name={code.name}
      />
      {!isDynamic && (
        <NewFromStaticDialog
          open={newFromStaticOpen}
          onClose={() => setNewFromStaticOpen(false)}
          code={code}
          design={design}
        />
      )}
      <MoveToFolderDialog
        open={moveOpen}
        onClose={() => setMoveOpen(false)}
        codes={[ref]}
        currentFolderId={code.folderId}
      />
    </>
  );
}

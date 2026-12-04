/**
 * Settings: Profile · Workspace · Brand kit · Templates · Privacy & data (?tab=… keeps the tab in the URL).
 *
 * - Profile: name, email (read-only), product news opt-in → PATCH /me
 * - Workspace: name (admin+) → PATCH /org; file storage used vs. the plan's limit
 * - Brand kit: default design for new codes (admin+) → PATCH /org { brandDesign }
 * - Templates: saved designs (delete: editor+)
 * - Privacy & data: GET /me/export download; how long a workspace's data is kept after its plan ends; DELETE /me with
 *   typed confirmation, explained by GET /me/deletion-preview (workspaces deleted / handed over, subscriptions
 *   cancelled)
 *
 * Plan ended: only Profile and Privacy & data stay usable (the other tabs read or change the workspace, whose
 * endpoints are locked); their tabs are disabled with a lock icon.
 */
import {
  DEFAULT_DESIGN,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  UpdateMeInputSchema,
  UpdateOrgInputSchema,
  formatStorage,
  issuesToFields,
  type DeletionPreview,
  type DeletionPreviewTransferred,
  type Design,
  type DesignTemplate,
  type ListResponse,
  type Me,
  type OrgInfo,
  type User,
} from '@qrforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { SHORT_URL, api, errorMessage, fieldErrors, queryKeys, setActiveOrgId } from '../../api/client';
import { Designer } from '../../components/designer/Designer';
import { QrPreview } from '../../components/preview/QrPreview';
import {
  EXPORT_WORKSPACE_CONTENTS,
  ErrorState,
  FeatureGate,
  formatPlanDate,
  isPlanEnded,
  isSettingsTabOpen,
  keptUntilText,
  planEndDates,
  retentionPeriod,
  retentionStatus,
  useDownloadMyData,
  useHasRole,
  useLogout,
  useMeData,
} from '../../shell';
import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Dialog,
  EmptyState,
  Field,
  Icon,
  IconButton,
  Input,
  LinkButton,
  PageHeader,
  ProgressBar,
  Skeleton,
  SkeletonText,
  Switch,
  TabPanel,
  Tabs,
  useConfirm,
  useToast,
} from '../../ui';

const TABS = ['profile', 'workspace', 'brand', 'templates', 'privacy'] as const;
type TabId = (typeof TABS)[number];
const TAB_LABELS: Record<TabId, string> = {
  profile: 'Profile',
  workspace: 'Workspace',
  brand: 'Brand kit',
  templates: 'Templates',
  privacy: 'Privacy & data',
};
const TABS_ID = 'settings-tabs';
const SAMPLE_PAYLOAD = `${SHORT_URL}/Ab3dE7x`;
const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** Updates the cached /me without a refetch. */
function usePatchMeCache() {
  const qc = useQueryClient();
  return (fn: (me: Me) => Me) => qc.setQueryData<Me>(queryKeys.me, (old) => (old ? fn(old) : old));
}

export default function SettingsPage() {
  const me = useMeData();
  const [params, setParams] = useSearchParams();
  const logout = useLogout();
  const ended = isPlanEnded(me.plan);
  const usable = (t: TabId) => isSettingsTabOpen(t, me.plan);
  const raw = params.get('tab');
  // A locked tab (plan ended) falls back to Profile, like an unknown one.
  const tab: TabId =
    (TABS as readonly string[]).includes(raw ?? '') && usable(raw as TabId) ? (raw as TabId) : 'profile';
  const setTab = (t: TabId) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (t === 'profile') next.delete('tab');
        else next.set('tab', t);
        return next;
      },
      { replace: true },
    );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Settings"
        actions={
          <Button
            variant="secondary"
            leftIcon="logout"
            loading={logout.isPending}
            onClick={() => logout.mutate()}
          >
            Log out
          </Button>
        }
      />
      <Tabs<TabId>
        id={TABS_ID}
        label="Settings sections"
        value={tab}
        onChange={setTab}
        items={TABS.map((t) =>
          usable(t)
            ? { id: t, label: TAB_LABELS[t] }
            : {
                id: t,
                disabled: true,
                label: (
                  <>
                    {TAB_LABELS[t]}
                    <Icon name="lock" size={14} />
                    <span className="sr-only">(locked until the plan is renewed)</span>
                  </>
                ),
              },
        )}
      />
      {ended && (
        <p className="-mt-3 flex items-center gap-2 text-[13px] text-muted">
          <Icon name="lock" size={14} className="shrink-0" />
          Workspace, Brand kit and Templates are locked until the plan is renewed.
        </p>
      )}
      <TabPanel tabsId={TABS_ID} id={tab}>
        {tab === 'profile' && <ProfileTab />}
        {tab === 'workspace' && <WorkspaceTab />}
        {tab === 'brand' && <BrandKitTab />}
        {tab === 'templates' && <TemplatesTab />}
        {tab === 'privacy' && <PrivacyTab />}
      </TabPanel>
    </div>
  );
}

// ───────────────────────── Profile ─────────────────────────

function ProfileTab() {
  const me = useMeData();
  const toast = useToast();
  const patchMe = usePatchMeCache();
  const [name, setName] = useState(me.user.name ?? '');
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (body: { name?: string; marketingOptIn?: boolean }) => api.patch<User>('/me', body),
    onSuccess: (user) => patchMe((m) => ({ ...m, user: { ...m.user, ...user } })),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = UpdateMeInputSchema.safeParse({ name });
    if (!parsed.success) {
      setError(issuesToFields(parsed.error.issues).name ?? 'Check your name.');
      return;
    }
    setError(null);
    save.mutate(
      { name: parsed.data.name },
      {
        onSuccess: () => toast.success('Name saved'),
        onError: (err) => setError(fieldErrors(err).name ?? errorMessage(err)),
      },
    );
  };

  const toggleNews = (checked: boolean) => {
    patchMe((m) => ({ ...m, user: { ...m.user, marketingOptIn: checked } }));
    save.mutate(
      { marketingOptIn: checked },
      {
        onError: (err) => {
          patchMe((m) => ({ ...m, user: { ...m.user, marketingOptIn: !checked } }));
          toast.error('Could not save your email preference', errorMessage(err));
        },
      },
    );
  };

  const dirty = name.trim() !== (me.user.name ?? '');

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <Card as="section" aria-labelledby="profile-title">
        <CardHeader title={<span id="profile-title">Your profile</span>} />
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Field label="Name" error={error}>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
              maxLength={80}
            />
          </Field>
          <Field label="Email" hint="Sign-in links are sent here. To change it, contact support.">
            <Input value={me.user.email} readOnly disabled />
          </Field>
          <div>
            <Button
              type="submit"
              disabled={!dirty}
              loading={save.isPending && save.variables?.name !== undefined}
            >
              Save
            </Button>
          </div>
        </form>
      </Card>
      <Card as="section" aria-labelledby="emails-title">
        <CardHeader title={<span id="emails-title">Emails</span>} />
        <Switch
          checked={me.user.marketingOptIn}
          onCheckedChange={toggleNews}
          label="Product news and tips"
          description="A short email when we ship something useful. No more than once a month."
        />
        <p className="mt-2 text-[13px] text-muted">
          We always send emails about your account, like sign-in links, invites and billing.
        </p>
      </Card>
    </div>
  );
}

// ───────────────────────── Workspace ─────────────────────────

function WorkspaceTab() {
  const me = useMeData();
  const toast = useToast();
  const patchMe = usePatchMeCache();
  const isAdmin = useHasRole('admin');
  const [name, setName] = useState(me.org.name);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setName(me.org.name), [me.org.id, me.org.name]);

  const save = useMutation({
    mutationFn: (body: { name: string }) => api.patch<OrgInfo>('/org', body),
    onSuccess: (org) => {
      patchMe((m) => ({
        ...m,
        org: { ...m.org, ...org },
        orgs: m.orgs.map((o) => (o.id === org.id ? { ...o, name: org.name } : o)),
      }));
      toast.success('Workspace name saved');
    },
    onError: (err) => setError(fieldErrors(err).name ?? errorMessage(err)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = UpdateOrgInputSchema.safeParse({ name });
    if (!parsed.success || !parsed.data.name) {
      setError(
        parsed.success
          ? 'Enter a workspace name'
          : (issuesToFields(parsed.error.issues).name ?? 'Check the name.'),
      );
      return;
    }
    setError(null);
    save.mutate({ name: parsed.data.name });
  };

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <Card as="section" aria-labelledby="workspace-title">
        <CardHeader
          title={<span id="workspace-title">Workspace</span>}
          description="Everyone in this workspace shares its codes, folders and plan."
        />
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Field
            label="Workspace name"
            error={error}
            hint={
              isAdmin
                ? 'Shown in the workspace switcher and in invite emails.'
                : 'Only admins can rename the workspace.'
            }
          >
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              disabled={!isAdmin}
            />
          </Field>
          {isAdmin && (
            <div>
              <Button type="submit" disabled={name.trim() === me.org.name} loading={save.isPending}>
                Save
              </Button>
            </div>
          )}
        </form>
      </Card>
      <StorageCard used={me.usage.storageBytes ?? 0} limit={me.plan.limits.storageBytes} />
      <Card as="section" aria-labelledby="role-title">
        <CardHeader title={<span id="role-title">Your role</span>} />
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone={me.role === 'owner' ? 'ink' : 'neutral'}>{ROLE_LABELS[me.role]}</Badge>
          <p className="text-[15px] text-body">{ROLE_DESCRIPTIONS[me.role]}</p>
        </div>
      </Card>
    </div>
  );
}

/** Uploaded files (logos, PDFs, images, audio, video) vs. the plan's storage limit. */
export function StorageCard({ used, limit }: { used: number; limit: number }) {
  const ratio = limit > 0 ? used / limit : used > 0 ? 1 : 0;
  const tone = ratio >= 1 ? 'danger' : ratio >= 0.8 ? 'amber' : 'accent';
  const text = `${formatStorage(used)} of ${formatStorage(limit)} used`;
  return (
    <Card as="section" aria-labelledby="storage-title">
      <CardHeader
        title={<span id="storage-title">File storage</span>}
        description="Logos, PDFs, images, audio and video uploaded to this workspace."
      />
      <div className="flex flex-col gap-2">
        <p className="text-[15px] font-semibold text-ink">{text}</p>
        <ProgressBar value={ratio} label={`File storage: ${text}`} tone={tone} />
        <p className="text-[13px] text-muted">
          {ratio >= 1
            ? 'Storage is full. Delete codes for good from the Trash, delete templates you no longer need, or upgrade to upload more.'
            : 'Files that no code, template or brand kit uses are removed automatically after a day.'}
        </p>
      </div>
    </Card>
  );
}

// ───────────────────────── Brand kit ─────────────────────────

function BrandKitTab() {
  const me = useMeData();
  const toast = useToast();
  const confirm = useConfirm();
  const patchMe = usePatchMeCache();
  const isAdmin = useHasRole('admin');
  const saved = me.org.brandDesign;
  const [design, setDesign] = useState<Design>(saved ?? DEFAULT_DESIGN);
  useEffect(() => setDesign(me.org.brandDesign ?? DEFAULT_DESIGN), [me.org.id, me.org.brandDesign]);

  const save = useMutation({
    mutationFn: (brandDesign: Design | null) => api.patch<OrgInfo>('/org', { brandDesign }),
    onSuccess: (org, brandDesign) => {
      patchMe((m) => ({ ...m, org: { ...m.org, ...org } }));
      toast.success(brandDesign ? 'Brand kit saved' : 'Brand kit removed');
    },
    onError: (err) => toast.error('Could not save the brand kit', errorMessage(err)),
  });

  const dirty = JSON.stringify(design) !== JSON.stringify(saved ?? DEFAULT_DESIGN);

  return (
    <FeatureGate feature="templates">
      <div className="flex flex-col gap-4">
        <Banner tone="info" title="Your brand kit is the starting design for new codes">
          {isAdmin
            ? 'Set your colours, logo and frame once. Everyone in the workspace starts from it.'
            : 'Only admins can change the brand kit.'}
        </Banner>
        <Card padding="sm" className="sm:p-5">
          <Designer
            design={design}
            onChange={setDesign}
            payload={SAMPLE_PAYLOAD}
            disabled={!isAdmin || save.isPending}
            hideLibrary
          />
        </Card>
        {isAdmin && (
          <div className="flex flex-wrap gap-3">
            <Button
              onClick={() => save.mutate(design)}
              loading={save.isPending && save.variables !== null}
              disabled={!dirty && !!saved}
            >
              {saved ? 'Save brand kit' : 'Set as brand kit'}
            </Button>
            {dirty && (
              <Button variant="secondary" onClick={() => setDesign(saved ?? DEFAULT_DESIGN)}>
                Undo changes
              </Button>
            )}
            {saved && (
              <Button
                variant="ghost"
                className="text-danger hover:bg-danger-soft hover:text-danger"
                onClick={async () => {
                  const ok = await confirm({
                    title: 'Remove the brand kit?',
                    message:
                      'New codes start from the standard black-on-white design. Existing codes do not change.',
                    confirmLabel: 'Remove',
                    tone: 'danger',
                  });
                  if (ok) save.mutate(null);
                }}
              >
                Remove brand kit
              </Button>
            )}
          </div>
        )}
      </div>
    </FeatureGate>
  );
}

// ───────────────────────── Templates ─────────────────────────

function TemplatesTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const canEdit = useHasRole('editor');
  const templates = useQuery({
    queryKey: queryKeys.templates,
    queryFn: ({ signal }) => api.get<ListResponse<DesignTemplate>>('/templates', undefined, { signal }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/templates/${encodeURIComponent(id)}`),
    onSuccess: () => {
      toast.success('Template deleted');
      void qc.invalidateQueries({ queryKey: queryKeys.templates });
    },
    onError: (err) => toast.error('Could not delete the template', errorMessage(err)),
  });

  if (templates.isPending) {
    return (
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4" aria-busy="true">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} height={200} rounded="lg" />
        ))}
      </div>
    );
  }
  if (templates.isError) {
    return (
      <ErrorState
        error={templates.error}
        onRetry={() => void templates.refetch()}
        title="Could not load templates"
      />
    );
  }
  const items = templates.data.items;
  if (items.length === 0) {
    return (
      <Card>
        <EmptyState
          icon="palette"
          title="No templates yet"
          description="In the designer, choose “Save as template” to reuse a look on other codes."
        />
      </Card>
    );
  }
  return (
    <ul className="m-0 grid list-none grid-cols-2 gap-4 p-0 sm:grid-cols-3 lg:grid-cols-4">
      {items.map((t) => (
        <li key={t.id}>
          <Card padding="sm" className="flex h-full flex-col gap-3">
            <div className="flex items-center justify-center rounded-control bg-paper-2 p-3">
              <QrPreview payload={SAMPLE_PAYLOAD} design={t.design} size={120} label={`${t.name} preview`} />
            </div>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-ink">{t.name}</p>
                <p className="text-[13px] text-muted">Saved {DATE.format(t.createdAt)}</p>
              </div>
              {canEdit && (
                <IconButton
                  icon="trash"
                  label={`Delete template ${t.name}`}
                  variant="danger"
                  size="sm"
                  loading={remove.isPending && remove.variables === t.id}
                  onClick={async () => {
                    const ok = await confirm({
                      title: `Delete “${t.name}”?`,
                      message: 'Codes that used it keep their design.',
                      confirmLabel: 'Delete',
                      tone: 'danger',
                    });
                    if (ok) remove.mutate(t.id);
                  }}
                />
              )}
            </div>
          </Card>
        </li>
      ))}
    </ul>
  );
}

// ───────────────────────── Privacy & data ─────────────────────────

function PrivacyTab() {
  const me = useMeData();
  const { download, downloading } = useDownloadMyData();
  const [deleteOpen, setDeleteOpen] = useState(false);

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <Card as="section" aria-labelledby="export-title">
        <CardHeader
          title={<span id="export-title">Download your data</span>}
          description="A JSON file. What's in it depends on your role in each workspace:"
        />
        <ExportContents />
        <Button variant="secondary" leftIcon="download" loading={downloading} onClick={() => void download()}>
          Download my data
        </Button>
      </Card>

      <RetentionCard me={me} />

      <Card as="section" aria-labelledby="delete-title" className="border-danger/40">
        <CardHeader
          title={<span id="delete-title">Delete your account</span>}
          description="This can't be undone."
        />
        <ul className="mb-4 flex list-disc flex-col gap-1 pl-5 text-[15px] text-body">
          <li>You are signed out everywhere and your profile is deleted.</li>
          <li>
            Workspaces where only you are a member are deleted, with all their codes and analytics. Their
            subscriptions are cancelled right away, so you are not charged again.
          </li>
          <li>
            Workspaces you own together with other people are handed to the longest-standing admin (or member).
          </li>
          <li>In other workspaces you belong to, only your membership is removed.</li>
        </ul>
        <Button variant="danger" leftIcon="trash" onClick={() => setDeleteOpen(true)}>
          Delete my account
        </Button>
      </Card>

      <DeleteAccountDialog open={deleteOpen} onClose={() => setDeleteOpen(false)} email={me.user.email} />
    </div>
  );
}

/**
 * What "Download my data" (GET /api/me/export) holds: everyone's own profile, memberships and support messages, plus,
 * for every workspace where they are an owner or admin, that workspace's data. Uploaded files are not included; each
 * code lists the files it uses.
 */
export function ExportContents() {
  return (
    <div className="mb-4 flex flex-col gap-2 text-[15px] text-body">
      <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong className="font-semibold text-ink">Your own data:</strong> your profile, the workspaces you
          belong to with your role in each, and your support messages. Everyone gets this.
        </li>
        <li>
          <strong className="font-semibold text-ink">Workspace data:</strong> for every workspace where
          you&apos;re an owner or admin, its {EXPORT_WORKSPACE_CONTENTS}. Editors and viewers don&apos;t get
          this part.
        </li>
      </ul>
      <p className="text-[13px] text-muted">
        Uploaded files aren&apos;t included, but each code lists the files it uses.
      </p>
    </div>
  );
}

/**
 * How long a workspace's data is kept after its plan ends (DATA_RETENTION_AFTER_EXPIRY_DAYS), and — when this
 * workspace's plan has ended — the last UTC day its data is kept, or that it is due for deletion.
 */
export function RetentionCard({ me, now = Date.now() }: { me: Pick<Me, 'plan' | 'role'>; now?: number }) {
  const period = retentionPeriod();
  const { endedAt } = planEndDates(me.plan);
  const retention = retentionStatus(me.plan, now);
  const canRenew = me.role === 'owner' || me.role === 'admin';
  const ended = endedAt ? `Its plan ended on ${formatPlanDate(endedAt)}. ` : '';
  return (
    <Card as="section" aria-labelledby="retention-title">
      <CardHeader title={<span id="retention-title">How long we keep your data</span>} />
      <p className="text-[15px] text-body">
        When a workspace&apos;s plan ends, its dynamic codes show an “expired” page and its dashboard is
        locked, but its data is kept for {period}. Renew within that time and everything comes back, with the
        same short links. After that, the workspace&apos;s codes, files and analytics are deleted for good.
      </p>
      {isPlanEnded(me.plan) && (
        <Banner
          tone={retention.kind === 'due' ? 'danger' : 'warning'}
          className="mt-4"
          title={
            retention.kind === 'kept'
              ? `This workspace's data is kept until ${keptUntilText(retention.keptUntil)}`
              : retention.kind === 'due'
                ? "This workspace's data is due for deletion"
                : `This workspace's data will be deleted ${period} after its plan ended`
          }
          action={
            canRenew ? (
              <LinkButton to="/billing" size="sm" variant="primary">
                Choose a plan
              </LinkButton>
            ) : undefined
          }
        >
          {ended}
          {retention.kind === 'due'
            ? canRenew
              ? 'It may be removed at any time. Renew now to keep it.'
              : 'It may be removed at any time. Ask a workspace owner or admin to renew now.'
            : canRenew
              ? 'Renew before then to keep everything.'
              : 'Ask a workspace owner or admin to renew.'}
        </Banner>
      )}
    </Card>
  );
}

function DeleteAccountDialog({
  open,
  onClose,
  email,
}: {
  open: boolean;
  onClose: () => void;
  email: string;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [typed, setTyped] = useState('');
  const matches = typed.trim().toLowerCase() === email.toLowerCase();

  // What exactly will happen (fresh each time the dialog opens).
  const preview = useQuery({
    queryKey: ['me', 'deletion-preview'],
    queryFn: ({ signal }) => api.get<DeletionPreview>('/me/deletion-preview', undefined, { signal }),
    enabled: open,
    staleTime: 0,
    gcTime: 0,
  });

  const del = useMutation({
    mutationFn: () => api.del('/me'),
    onSuccess: () => {
      setActiveOrgId(null);
      qc.clear();
      toast.success('Your account has been deleted');
      navigate('/login', { replace: true });
    },
  });

  const close = () => {
    if (del.isPending) return;
    setTyped('');
    del.reset();
    onClose();
  };

  const ready = preview.isSuccess;

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Delete your account?"
      description="Here is exactly what happens. Type your email address to confirm."
      size="md"
      dismissible={!del.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={del.isPending}>
            Keep my account
          </Button>
          <Button
            variant="danger"
            disabled={!matches || !ready}
            loading={del.isPending}
            onClick={() => del.mutate()}
          >
            Delete forever
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {preview.isPending ? (
          <SkeletonText lines={3} />
        ) : preview.isError ? (
          <Banner tone="danger" title="Could not check your workspaces">
            {errorMessage(preview.error)}{' '}
            <button type="button" className="font-semibold underline" onClick={() => void preview.refetch()}>
              Try again
            </button>
          </Banner>
        ) : (
          <DeletionSummary preview={preview.data} />
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (matches && ready) del.mutate();
          }}
        >
          <Field label="Your email" error={del.isError ? errorMessage(del.error) : null}>
            <Input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={email}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
            />
          </Field>
        </form>
      </div>
    </Dialog>
  );
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * What happens to the data of a handed-over workspace whose plan has ended (DeletionPreviewTransferred.planEnded): the
 * last UTC day it is kept, or that it is due for deletion.
 */
export function transferredDataText(
  w: Pick<DeletionPreviewTransferred, 'dataKeptUntil' | 'dataDeletionAt'>,
  now: number = Date.now(),
): string {
  const status = retentionStatus({ plan: 'none', ...w }, now);
  if (status.kind === 'kept') return `Its data is kept until ${keptUntilText(status.keptUntil)}.`;
  if (status.kind === 'due') return 'Its data is due for deletion and may be removed at any time.';
  return `Its data is kept for ${retentionPeriod()} after its plan ended, then deleted.`;
}

/** Plain-language list of what DELETE /me will do, from GET /me/deletion-preview. */
export function DeletionSummary({ preview, now = Date.now() }: { preview: DeletionPreview; now?: number }) {
  const { workspacesDeleted: deleted, workspacesTransferred: transferred, subscriptionsCancelled } = preview;
  // Handed-over workspaces whose plan has ended stay locked for the new owner until someone renews.
  const working = transferred.filter((w) => !w.planEnded);
  const locked = transferred.filter((w) => w.planEnded);
  return (
    <div className="flex flex-col gap-3 text-[15px] text-body">
      <p>Your profile is deleted and you are signed out everywhere.</p>
      {deleted.length > 0 && (
        <div>
          <p className="font-semibold text-ink">
            {deleted.length === 1
              ? 'This workspace is deleted, with all its codes, files and analytics:'
              : 'These workspaces are deleted, with all their codes, files and analytics:'}
          </p>
          <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-5">
            {deleted.map((w) => (
              <li key={w.id}>
                <span className="font-medium text-ink">{w.name}</span> ({plural(w.codes, 'QR code', 'QR codes')})
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[13px] text-muted">
            {deleted.length === 1 ? 'Its' : 'Their'} dynamic codes stop working. Printed copies will show an error.
          </p>
        </div>
      )}
      {subscriptionsCancelled > 0 && (
        <p>
          {deleted.length === 1 && subscriptionsCancelled === 1
            ? 'Its subscription is cancelled right away'
            : `${plural(subscriptionsCancelled, 'subscription is', 'subscriptions are')} cancelled right away`}
          , so you are not charged again.
        </p>
      )}
      {working.length > 0 && (
        <div>
          <p className="font-semibold text-ink">
            {working.length === 1
              ? 'This workspace gets a new owner and keeps working:'
              : 'These workspaces get a new owner and keep working:'}
          </p>
          <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-5">
            {working.map((w) => (
              <li key={w.id}>
                <span className="font-medium text-ink">{w.name}</span> →{' '}
                <span className="break-all">{w.newOwnerEmail}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {locked.length > 0 && (
        <div>
          <p className="font-semibold text-ink">
            {locked.length === 1
              ? 'This workspace gets a new owner, but its plan has ended, so it stays locked until someone renews:'
              : 'These workspaces get a new owner, but their plans have ended, so they stay locked until someone renews:'}
          </p>
          <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-5">
            {locked.map((w) => (
              <li key={w.id}>
                <span className="font-medium text-ink">{w.name}</span> →{' '}
                <span className="break-all">{w.newOwnerEmail}</span>. {transferredDataText(w, now)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {deleted.length === 0 && transferred.length === 0 && (
        <p>
          You don&apos;t own a workspace on your own, so no workspace is deleted or handed over. You are only
          removed from the workspaces you are in.
        </p>
      )}
    </div>
  );
}

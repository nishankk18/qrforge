/**
 * New QR code wizard (full screen, outside the app shell — docs/design/Designer.dc.html):
 * 1 Type → 2 Content → 3 Design → 4 Download. `?type=<QrTypeId>` preselects the type.
 *
 * State lives here and survives moving back and forth between steps (content is kept per type, so switching the
 * type and back doesn't lose work). The code is created (POST /api/codes) when leaving step 3; step 4 shows the
 * download panel inline plus next actions. Leaving with unsaved work asks for confirmation (exit link, any route
 * change incl. browser Back/Forward, and tab close/reload — see useUnsavedChangesGuard).
 */
import {
  DEFAULT_DESIGN,
  QR_TYPES,
  canUse,
  coerceDesign,
  isHostedType,
  isQrTypeId,
  planName,
  type Design,
  type QrMode,
  type QrTypeId,
} from '@qrforge/shared';
import { hasRole, type Code, type CreateCodeInput, type Folder, type ListResponse, type Me } from '@qrforge/shared/api';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ApiError, api, errorMessage, queryKeys } from '../../api/client';
import { displayShortUrl } from '../../components/codes/codeList';
import { ShortLinkFields, useWorkspaceDomains } from '../../components/codes/ShortLinkFields';
import {
  customSlugError,
  defaultDomainId,
  shortBaseFor,
  shortLinkCreateInput,
  shortLinkPreview,
  type ShortLinkErrors,
} from '../../components/codes/shortLink';
import { useUnsavedChangesGuard } from '../../components/codes/useUnsavedChangesGuard';
import { ContentForm, emptyContent, focusFirstInvalid, validateContent } from '../../components/content/ContentForm';
import type { ContentValue, FieldErrors } from '../../components/content/model';
import { Designer } from '../../components/designer/Designer';
import { DownloadPanel } from '../../components/download/DownloadDialog';
import { LandingPreview } from '../../components/preview/LandingPreview';
import { QrPreview } from '../../components/preview/QrPreview';
import { TOO_LONG_MESSAGE, previewPayload, safeRenderSvg } from '../../lib/render';
import { paths } from '../../router';
import { useMarkOnboarding, useMeData, useTrialDaysLeft } from '../../shell';
import {
  Badge,
  Banner,
  BrandMark,
  Button,
  Card,
  CopyButton,
  Field,
  Icon,
  Input,
  Kbd,
  LinkButton,
  Select,
  cn,
  usePageTitle,
  useToast,
} from '../../ui';
import { ModePanel, TypeGrid } from './TypeStep';
import {
  WIZARD_STEPS,
  effectiveMode,
  mapApiFieldErrors,
  pickDefaultMode,
  remainingCodes,
  suggestName,
  type WizardStep,
} from './wizard';

function initialDesign(me: Me): Design {
  return me.org.brandDesign ? coerceDesign(me.org.brandDesign) : coerceDesign(DEFAULT_DESIGN);
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Runs `fn` after React has committed and the browser painted (two frames), e.g. to focus a new field. */
function afterPaint(fn: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(fn));
}

export default function NewCodePage() {
  const me = useMeData();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const markOnboarding = useMarkOnboarding();
  const trialDays = useTrialDaysLeft();

  const presetType = useMemo(() => {
    const t = params.get('type');
    return isQrTypeId(t) ? t : null;
    // Only read on first render: later URL changes must not reset the wizard.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [step, setStep] = useState<WizardStep>(1);
  const [type, setType] = useState<QrTypeId | null>(presetType);
  const [modes, setModes] = useState<Partial<Record<QrTypeId, QrMode>>>({});
  const [contents, setContents] = useState<Partial<Record<QrTypeId, ContentValue>>>(() =>
    presetType ? { [presetType]: emptyContent(presetType) } : {},
  );
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [folderId, setFolderId] = useState('');
  const brandDesign = useMemo(() => initialDesign(me), [me]);
  const [startDesign, setStartDesign] = useState<Design>(brandDesign);
  const [design, setDesign] = useState<Design>(brandDesign);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [showErrors, setShowErrors] = useState(false);
  const [saved, setSaved] = useState<Code | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Short link (dynamic, Professional): null domain = not picked yet → the workspace's connected domain.
  const [shortDomainId, setShortDomainId] = useState<string | null>(null);
  const [shortSlug, setShortSlug] = useState('');
  const [shortLinkErrors, setShortLinkErrors] = useState<ShortLinkErrors>({});

  const headingRef = useRef<HTMLHeadingElement>(null);
  const formRef = useRef<HTMLDivElement>(null);

  // Only vCard, event and text codes offer a choice; every other type always uses its one mode.
  const mode: QrMode = type ? effectiveMode(type, modes[type] ?? pickDefaultMode(type, me)) : 'dynamic';
  const content: ContentValue = useMemo(
    () => (type ? (contents[type] ?? emptyContent(type)) : {}),
    [type, contents],
  );

  const expired = me.plan.plan === 'none';
  const readOnly = !hasRole(me.role, 'editor');
  const quotaLeft = type ? remainingCodes(me, mode) : null;
  const blocked = expired || readOnly || quotaLeft === 0;

  // ───── short link (custom domain / ending) ─────
  const shortLinkPerms = { canDomain: canUse(me.plan, 'customDomain'), canSlug: canUse(me.plan, 'customSlug') };
  const domainsQuery = useWorkspaceDomains(shortLinkPerms.canDomain && mode === 'dynamic');
  const domains = domainsQuery.data?.items ?? [];
  const shortLink = {
    domainId: shortLinkPerms.canDomain ? (shortDomainId ?? defaultDomainId(domains)) : '',
    slug: shortLinkPerms.canSlug ? shortSlug : '',
  };
  const shortBase = shortBaseFor(shortLink.domainId, domains);

  const payloadInfo = useMemo(
    () => (type ? previewPayload(type, mode, content, saved?.qrPayload, shortBase, shortLink.slug) : null),
    [type, mode, content, saved, shortBase, shortLink.slug],
  );
  const suggestedName = type ? suggestName(type, content) : '';
  const finalName = name.trim() || suggestedName;

  usePageTitle(saved ? `${saved.name} · Download` : 'New QR code');

  // ───── live re-validation once errors are visible ─────
  useEffect(() => {
    if (!showErrors || !type) return;
    const r = validateContent(type, content);
    setErrors(r.ok ? {} : r.errors);
  }, [showErrors, type, content]);

  // ───── focus + scroll on step change ─────
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    window.scrollTo({ top: 0 });
    headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  // ───── leave guard ─────
  // Tab close/reload, links, browser Back/Forward and route changes all ask before unsaved work is lost.
  const dirty = !saved && (step > 1 || name.trim() !== '');
  const { confirmLeave } = useUnsavedChangesGuard(dirty, {
    title: 'Leave without saving?',
    message: 'Your new code has not been created yet. What you entered will be lost.',
    confirmLabel: 'Leave',
  });

  const exit = async (to: string) => {
    if (!(await confirmLeave())) return;
    navigate(to);
  };

  // ───── folders ─────
  const canFolders = canUse(me.plan, 'folders');
  const folders = useQuery({
    queryKey: queryKeys.folders,
    queryFn: () => api.get<ListResponse<Folder>>('/folders'),
    enabled: canFolders,
    staleTime: 60_000,
  });

  // ───── saving ─────
  const create = useMutation({
    mutationFn: (input: CreateCodeInput) => api.post<Code>('/codes', input),
    onSuccess: (code) => {
      setSaved(code);
      setSaveError(null);
      setStep(4);
      void qc.invalidateQueries({ queryKey: queryKeys.codes() });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      void qc.invalidateQueries({ queryKey: queryKeys.folders });
      qc.setQueryData(queryKeys.code(code.id), code);
      // Only count real edits: an auto-applied brand kit is not "customised" by the user.
      const customized = JSON.stringify(design) !== JSON.stringify(startDesign);
      markOnboarding({ createdCode: true, ...(customized ? { customizedDesign: true } : {}) });
      toast.success('Your QR code is ready');
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        if (err.isPlanError) {
          // The shell's global handler opens the upgrade dialog; keep a note on the page too.
          setSaveError(err.message);
          return;
        }
        const mapped = mapApiFieldErrors(err.fields);
        // 400 validation, or 409 "this short link is already taken" (fields.slug)
        const hasLinkErrors = !!(mapped.shortLink.slug || mapped.shortLink.domainId);
        if (err.code === 'validation' || err.code === 'unsafe_url' || hasLinkErrors) {
          const hasContentErrors = Object.keys(mapped.content).length > 0;
          if (hasContentErrors || mapped.name || hasLinkErrors || err.code === 'unsafe_url') {
            setErrors(hasContentErrors ? mapped.content : {});
            setShowErrors(false); // server errors stay until the next Next click
            setNameError(mapped.name ?? null);
            setShortLinkErrors(mapped.shortLink);
            setSaveError(err.code === 'unsafe_url' || mapped.other.length ? err.message : null);
            setStep(2);
            afterPaint(() => focusFirstInvalid(formRef.current));
            return;
          }
        }
      }
      setSaveError(errorMessage(err, 'We could not create the code. Please try again.'));
    },
  });

  // ───── navigation ─────
  const goContent = () => {
    if (!type || blocked) return;
    setContents((c) => (c[type] ? c : { ...c, [type]: emptyContent(type) }));
    setStep(2);
  };

  /** Format check of the custom ending (dynamic only); shows the message next to the field. */
  const checkShortLink = (): boolean => {
    const slugProblem = mode === 'dynamic' ? customSlugError(shortLink.slug) : null;
    setShortLinkErrors((prev) => ({ ...prev, slug: slugProblem ?? undefined }));
    return !slugProblem;
  };

  const goDesign = () => {
    if (!type) return;
    const r = validateContent(type, content);
    const nameTooLong = name.trim().length > 120;
    setNameError(nameTooLong ? 'Keep the name under 120 characters' : null);
    const linkOk = checkShortLink();
    if (!r.ok || nameTooLong || !linkOk) {
      setErrors(r.ok ? {} : r.errors);
      setShowErrors(true);
      afterPaint(() => focusFirstInvalid(formRef.current));
      return;
    }
    setErrors({});
    // Static codes carry the content itself: stop here if it cannot fit even at the lowest error correction.
    if (mode === 'static') {
      const p = previewPayload(type, mode, r.content);
      if (!safeRenderSvg(p.payload, { ...design, ecc: 'L', logo: null }, { size: 64 }).ok) {
        setSaveError(TOO_LONG_MESSAGE);
        return;
      }
    }
    setSaveError(null);
    setStep(3);
  };

  const save = () => {
    if (!type || create.isPending) return;
    const r = validateContent(type, content);
    if (!r.ok) {
      setErrors(r.errors);
      setShowErrors(true);
      setStep(2);
      return;
    }
    if (!checkShortLink()) {
      setStep(2);
      afterPaint(() => focusFirstInvalid(formRef.current));
      return;
    }
    if (mode === 'static' && payloadInfo && !safeRenderSvg(payloadInfo.payload, design, { size: 64 }).ok) {
      setSaveError(`${TOO_LONG_MESSAGE} A lower error correction level or removing the logo can also help.`);
      return;
    }
    setSaveError(null);
    create.mutate({
      name: finalName.slice(0, 120),
      type,
      mode,
      content: r.content,
      design,
      folderId: folderId || null,
      // custom domain / ending (Professional); the server re-checks plan, ownership and availability
      ...(mode === 'dynamic' ? shortLinkCreateInput(shortLink, shortLinkPerms) : {}),
    });
  };

  const next = () => {
    if (step === 1) goContent();
    else if (step === 2) goDesign();
    else if (step === 3) save();
  };
  // Always call the latest `next` from the global shortcut (it closes over the current state).
  const nextRef = useRef(next);
  nextRef.current = next;

  const back = () => {
    if (step > 1 && step < 4) setStep((s) => (s - 1) as WizardStep);
  };

  // Ctrl/Cmd + Enter continues from anywhere in steps 1–3.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      // Ignore while a dialog (confirm, save template, upgrade…) is open on top of the wizard.
      if (document.querySelector('[data-qf-dialog]')) return;
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.defaultPrevented) {
        e.preventDefault();
        nextRef.current();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  /**
   * Plain Enter in a text field submits the step (= Next) on steps 1–2. On the design step it would save the code
   * while someone is just typing frame text, so there only the buttons (or Ctrl/Cmd + Enter) continue.
   */
  const onFormKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (step !== 3 || e.key !== 'Enter' || e.ctrlKey || e.metaKey) return;
    const target = e.target as HTMLElement;
    // Only fields that are really inside the wizard form (not portalled dialogs, which have their own forms).
    if (!e.currentTarget.contains(target)) return;
    if (target.tagName === 'INPUT') e.preventDefault();
  };

  const reset = () => {
    setStep(1);
    setType(null);
    setModes({});
    setContents({});
    setName('');
    setNameError(null);
    setFolderId('');
    setDesign(brandDesign);
    setStartDesign(brandDesign);
    setErrors({});
    setShowErrors(false);
    setSaved(null);
    setSaveError(null);
    setShortDomainId(null);
    setShortSlug('');
    setShortLinkErrors({});
  };

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    // React bubbles events through portals: a dialog form rendered inside the wizard (e.g. "Save as template")
    // must not also submit the wizard step.
    if (e.target !== e.currentTarget) return;
    e.preventDefault();
    next();
  };

  const canGoTo = (n: WizardStep): boolean => {
    if (saved) return n === 4;
    if (n === 1) return true;
    if (n === 2) return !!type && !blocked;
    if (n === 3) return !!type && !blocked && step >= 3;
    return false;
  };

  return (
    <div className="flex min-h-dvh flex-col bg-paper">
      <WizardHeader
        step={step}
        canGoTo={canGoTo}
        onStep={(n) => (n === 2 && step === 1 ? goContent() : setStep(n))}
        onExit={() => void exit('/')}
        trialDays={trialDays}
        planLabel={me.plan.source === 'trial' ? null : planName(me.plan.plan)}
      />

      {step === 4 && saved ? (
        <DoneStep
          code={saved}
          headingRef={headingRef}
          onAnother={reset}
          onTested={() => markOnboarding({ testedScan: true })}
        />
      ) : (
        <form onSubmit={onSubmit} onKeyDown={onFormKeyDown} noValidate className="flex flex-1 flex-col">
          <main className="mx-auto flex w-full max-w-[1400px] flex-1 flex-col px-4 pb-8 pt-6 sm:px-8">
            {/* Normally unreachable: the route shows the "Your plan has ended" screen instead (RequireActivePlan). */}
            {expired && (
              <Banner
                tone="danger"
                title="Your plan has ended"
                className="mb-5"
                action={
                  <LinkButton to={paths.billing} variant="amber" size="sm">
                    Choose a plan
                  </LinkButton>
                }
              >
                Choose a plan to create codes again. Until then, your dynamic codes show an “expired” page.
              </Banner>
            )}
            {readOnly && (
              <Banner tone="info" title="View-only access" className="mb-5">
                You can look around, but only editors and admins can create codes in this workspace.
              </Banner>
            )}

            {step === 1 && (
              <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
                <div>
                  <StepHeading headingRef={headingRef} title="What should your code do?" subtitle="Pick a type. You add the details in the next step." />
                  <TypeGrid
                    value={type}
                    onChange={(t) => setType(t)}
                    onPick={(t) => {
                      setType(t);
                      if (!expired && !readOnly && remainingCodes(me, modes[t] ?? pickDefaultMode(t, me)) !== 0) {
                        setContents((c) => (c[t] ? c : { ...c, [t]: emptyContent(t) }));
                        setStep(2);
                      }
                    }}
                  />
                </div>
                <aside className="lg:sticky lg:top-24 lg:self-start">
                  {type ? (
                    <Card className="flex flex-col gap-4">
                      <div className="flex items-center gap-3">
                        <span className="inline-flex h-11 w-11 items-center justify-center rounded-control bg-accent text-white">
                          <Icon name={QR_TYPES[type].icon} size={22} />
                        </span>
                        <div className="min-w-0">
                          <p className="m-0 font-display text-lg font-bold text-ink">{QR_TYPES[type].label}</p>
                          <p className="m-0 text-[13px] text-muted">{QR_TYPES[type].description}</p>
                        </div>
                      </div>
                      <ModePanel
                        type={type}
                        mode={mode}
                        onModeChange={(m) => setModes((prev) => ({ ...prev, [type]: m }))}
                        me={me}
                      />
                    </Card>
                  ) : (
                    <Card className="flex flex-col items-center gap-2 bg-paper-2 py-10 text-center">
                      <Icon name="qr" size={28} className="text-muted" />
                      <p className="m-0 text-sm text-body">Choose a type to see your options.</p>
                    </Card>
                  )}
                </aside>
              </div>
            )}

            {step === 2 && type && (
              <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
                <div ref={formRef} className="flex min-w-0 flex-col gap-6">
                  <StepHeading
                    headingRef={headingRef}
                    title={`${QR_TYPES[type].label} details`}
                    subtitle={
                      mode === 'dynamic'
                        ? 'You can change all of this later, even after printing.'
                        : 'Static codes cannot be changed after printing, so check everything carefully.'
                    }
                    badge={<Badge tone={mode === 'dynamic' ? 'success' : 'neutral'} mono>{mode}</Badge>}
                  />
                  {saveError && (
                    <Banner tone="danger" title="Please check your content">
                      {saveError}
                    </Banner>
                  )}
                  {showErrors && Object.keys(errors).length > 0 && (
                    <Banner tone="danger">
                      {Object.keys(errors).length === 1
                        ? 'One field needs your attention.'
                        : `${Object.keys(errors).length} fields need your attention.`}
                    </Banner>
                  )}
                  <Card className="flex flex-col gap-5">
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,240px)]">
                      <Field
                        label="Name"
                        hint="Only you see this. It helps you find the code later."
                        error={nameError}
                      >
                        <Input
                          value={name}
                          maxLength={120}
                          placeholder={suggestedName}
                          onChange={(e) => {
                            setName(e.target.value);
                            if (nameError) setNameError(null);
                          }}
                        />
                      </Field>
                      {canFolders && (
                        <FolderPicker
                          value={folderId}
                          onChange={setFolderId}
                          folders={folders.data?.items ?? []}
                          loading={folders.isLoading}
                        />
                      )}
                    </div>
                  </Card>
                  <Card>
                    <ContentForm
                      type={type}
                      mode={mode}
                      value={content}
                      onChange={(v) => setContents((c) => ({ ...c, [type]: v }))}
                      errors={errors}
                      disabled={blocked}
                    />
                  </Card>
                  {mode === 'dynamic' && (
                    <Card as="section" aria-labelledby="short-link-title" className="flex flex-col gap-4">
                      <div className="flex flex-col gap-1">
                        <h2 id="short-link-title" className="m-0 font-display text-lg font-bold text-ink">
                          Short link
                        </h2>
                        <p className="m-0 text-sm text-body">
                          This is the link inside your QR code. It is part of the printed pattern, so choose it now.
                        </p>
                      </div>
                      <ShortLinkFields
                        value={shortLink}
                        onChange={(next) => {
                          setShortDomainId(next.domainId);
                          setShortSlug(next.slug);
                          if (shortLinkErrors.slug || shortLinkErrors.domainId) setShortLinkErrors({});
                        }}
                        perms={shortLinkPerms}
                        domains={domains}
                        domainsLoading={domainsQuery.isLoading}
                        errors={shortLinkErrors}
                        disabled={blocked}
                      />
                    </Card>
                  )}
                </div>
                <aside className="lg:sticky lg:top-24 lg:self-start">
                  <p className="mb-3 mt-0 text-center text-sm font-semibold text-ink">
                    {mode === 'dynamic' && isHostedType(type) ? 'Page preview' : 'What happens when people scan'}
                  </p>
                  <LandingPreview type={type} mode={mode} content={content} />
                </aside>
              </div>
            )}

            {step === 3 && type && payloadInfo && (
              <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,560px)_minmax(0,1fr)]">
                <div className="order-2 flex min-w-0 flex-col gap-5 lg:order-1">
                  <StepHeading headingRef={headingRef} title="Design your code" subtitle="Make it yours. We check that it still scans as you go." />
                  {me.org.brandDesign && JSON.stringify(startDesign) === JSON.stringify(brandDesign) && (
                    <Banner
                      tone="success"
                      title="Your brand kit is applied"
                      action={
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            const d = coerceDesign(DEFAULT_DESIGN);
                            setDesign(d);
                            setStartDesign(d);
                          }}
                        >
                          Use the default design
                        </Button>
                      }
                    />
                  )}
                  <Card>
                    <Designer design={design} onChange={setDesign} payload={payloadInfo.payload} disabled={blocked} />
                  </Card>
                </div>
                <div className="order-1 lg:order-2">
                  <div className="flex flex-col items-center gap-5 lg:sticky lg:top-24">
                    <div className="w-full max-w-[380px] rounded-panel border border-line bg-surface p-6 shadow-card">
                      <QrPreview payload={payloadInfo.payload} design={design} size={340} label={`${finalName} QR code preview`} className="mx-auto" />
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2.5">
                      {mode === 'dynamic' ? (
                        shortLink.slug.trim() ? (
                          <span className="max-w-[320px] truncate font-mono text-[13px] text-muted">
                            {displayShortUrl(shortLinkPreview(shortBase, shortLink.slug))}
                          </span>
                        ) : (
                          <span className="text-sm text-muted">
                            Your short link on {displayShortUrl(shortBase)} is created when you save.
                          </span>
                        )
                      ) : payloadInfo.placeholder ? (
                        <span className="text-sm text-muted">Sample content — finish step 2 to see your code.</span>
                      ) : (
                        <span className="max-w-[320px] truncate font-mono text-[13px] text-muted">{payloadInfo.payload}</span>
                      )}
                      <Badge mono tone="neutral">{mode}</Badge>
                    </div>
                    {saveError && (
                      <Banner tone="danger" title="Not saved" className="w-full max-w-[480px]">
                        {saveError}
                      </Banner>
                    )}
                    <div className="hidden flex-wrap justify-center gap-2.5 lg:flex">
                      <Button size="lg" type="submit" loading={create.isPending} disabled={blocked} leftIcon="download">
                        Save and download
                      </Button>
                    </div>
                    <p className="m-0 hidden text-[13px] text-muted lg:block">PNG · SVG · PDF · EPS</p>
                  </div>
                </div>
              </div>
            )}
          </main>

          <WizardFooter
            step={step}
            onBack={back}
            nextLabel={step === 3 ? 'Save and download' : 'Next'}
            nextDisabled={(step === 1 && !type) || blocked}
            loading={create.isPending}
          />
        </form>
      )}
    </div>
  );
}

// ───────────────────────── pieces ─────────────────────────

function StepHeading({
  headingRef,
  title,
  subtitle,
  badge,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  title: string;
  subtitle?: string;
  badge?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 ref={headingRef} tabIndex={-1} className="m-0 font-display text-[26px] font-bold leading-tight text-ink outline-none sm:text-[30px]">
          {title}
        </h1>
        {badge}
      </div>
      {subtitle && <p className="m-0 text-[15px] text-body">{subtitle}</p>}
    </div>
  );
}

function WizardHeader({
  step,
  canGoTo,
  onStep,
  onExit,
  trialDays,
  planLabel,
}: {
  step: WizardStep;
  canGoTo: (n: WizardStep) => boolean;
  onStep: (n: WizardStep) => void;
  onExit: () => void;
  trialDays: number;
  planLabel: string | null;
}) {
  return (
    <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center gap-3 border-b border-line bg-surface px-4 sm:gap-5 sm:px-8">
      <Link
        to="/"
        onClick={(e) => {
          e.preventDefault();
          onExit();
        }}
        className="flex min-h-11 shrink-0 items-center gap-2 text-[15px] text-ink no-underline hover:text-ink"
      >
        <Icon name="arrow-left" size={18} />
        <span className="hidden sm:inline">My codes</span>
        <span className="sr-only sm:hidden">Back to my codes</span>
      </Link>
      <nav aria-label="Steps" className="flex min-w-0 flex-1 justify-center">
        <ol className="m-0 flex list-none items-center gap-1.5 p-0 sm:gap-2">
          {WIZARD_STEPS.map((s) => {
            const current = s.n === step;
            const done = s.n < step;
            const clickable = !current && canGoTo(s.n);
            return (
              <li key={s.n}>
                <button
                  type="button"
                  disabled={!clickable}
                  aria-current={current ? 'step' : undefined}
                  onClick={() => clickable && onStep(s.n)}
                  className={cn(
                    'inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[13px] sm:px-3.5 sm:text-sm',
                    current ? 'bg-ink font-semibold text-white' : 'bg-sand text-body',
                    clickable && 'hover:bg-line-2 hover:text-ink',
                    !clickable && !current && 'cursor-default',
                  )}
                >
                  {done ? <Icon name="check" size={14} /> : <span>{s.n}</span>}
                  <span className={cn(!current && 'hidden md:inline')}>
                    <span className="hidden md:inline">·&nbsp;</span>
                    {s.label}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>
      <span className="hidden shrink-0 text-sm text-muted md:inline">
        {trialDays > 0 ? `Trial · ${trialDays} day${trialDays === 1 ? '' : 's'} left` : planLabel}
      </span>
    </header>
  );
}

function WizardFooter({
  step,
  onBack,
  nextLabel,
  nextDisabled,
  loading,
}: {
  step: WizardStep;
  onBack: () => void;
  nextLabel: string;
  nextDisabled?: boolean;
  loading?: boolean;
}) {
  return (
    <div className="sticky bottom-0 z-20 border-t border-line bg-surface/95 backdrop-blur">
      <div className="mx-auto flex w-full max-w-[1400px] items-center gap-3 px-4 py-3 sm:px-8">
        {step > 1 ? (
          <Button variant="secondary" onClick={onBack} leftIcon="arrow-left" disabled={loading}>
            Back
          </Button>
        ) : (
          <span />
        )}
        <span className="hidden flex-1 text-center text-[13px] text-muted sm:block">
          Press <Kbd>{isMac ? '⌘' : 'Ctrl'}</Kbd> + <Kbd>Enter</Kbd> to continue
        </span>
        <span className="flex-1 sm:hidden" />
        <Button
          type="submit"
          size="md"
          loading={loading}
          disabled={nextDisabled}
          rightIcon={step < 3 ? 'arrow-right' : undefined}
          leftIcon={step === 3 ? 'download' : undefined}
        >
          {nextLabel}
        </Button>
      </div>
    </div>
  );
}

function FolderPicker({
  value,
  onChange,
  folders,
  loading,
}: {
  value: string;
  onChange: (id: string) => void;
  folders: Folder[];
  loading?: boolean;
}) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const createFolder = useMutation({
    mutationFn: (folderName: string) => api.post<Folder>('/folders', { name: folderName }),
    onSuccess: (f) => {
      qc.setQueryData<ListResponse<Folder>>(queryKeys.folders, (old) =>
        old ? { items: [...old.items, f], total: old.total + 1 } : { items: [f], total: 1 },
      );
      void qc.invalidateQueries({ queryKey: queryKeys.folders });
      onChange(f.id);
      setAdding(false);
      setNewName('');
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const submitNew = () => {
    const n = newName.trim();
    if (!n) {
      setError('Enter a folder name');
      return;
    }
    setError(null);
    createFolder.mutate(n.slice(0, 60));
  };

  if (adding) {
    return (
      <Field label="New folder" error={error}>
        <Input
          autoFocus
          value={newName}
          maxLength={60}
          placeholder="Menus"
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
            // Enter creates the folder instead of submitting the wizard step.
            if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
              e.preventDefault();
              e.stopPropagation();
              submitNew();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setAdding(false);
            }
          }}
          rightSlot={
            <Button variant="ghost" size="sm" loading={createFolder.isPending} onClick={submitNew} className="mr-0.5">
              Add
            </Button>
          }
          className="pr-20"
        />
      </Field>
    );
  }

  return (
    <Field
      label="Folder"
      labelAside={
        <button type="button" onClick={() => setAdding(true)} className="text-[13px] font-medium text-accent hover:text-accent-ink">
          New folder
        </button>
      }
    >
      <Select
        value={value}
        disabled={loading}
        onChange={(e) => onChange(e.target.value)}
        options={[{ value: '', label: 'No folder' }, ...folders.map((f) => ({ value: f.id, label: f.name }))]}
      />
    </Field>
  );
}

function DoneStep({
  code,
  headingRef,
  onAnother,
  onTested,
}: {
  code: Code;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onAnother: () => void;
  onTested: () => void;
}) {
  const [tested, setTested] = useState(false);
  return (
    <main className="mx-auto flex w-full max-w-[1200px] flex-1 flex-col gap-8 px-4 pb-10 pt-8 sm:px-8">
      <div className="flex items-start gap-4">
        <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-card bg-accent-soft text-accent-ink">
          <Icon name="check-circle" size={26} />
        </span>
        <div>
          <h1 ref={headingRef} tabIndex={-1} className="m-0 font-display text-[28px] font-bold leading-tight text-ink outline-none sm:text-[32px]">
            Your QR code is ready
          </h1>
          <p className="m-0 mt-1 text-[15px] text-body">
            “{code.name}” is saved. Download it in the format you need.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[380px_minmax(0,1fr)]">
        <div className="flex flex-col items-center gap-4">
          <div className="w-full rounded-panel border border-line bg-surface p-6 shadow-card">
            <QrPreview payload={code.qrPayload} design={code.design} size={320} label={`${code.name} QR code`} className="mx-auto" />
          </div>
          {code.shortUrl ? (
            <div className="flex w-full items-center gap-2 rounded-card border border-line bg-surface px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-sm text-ink">{code.shortUrl}</span>
              <Badge mono tone="success">dynamic</Badge>
              <CopyButton value={code.shortUrl} iconOnly label="Copy short link" />
            </div>
          ) : (
            <Badge mono tone="neutral">static</Badge>
          )}
        </div>

        <Card>
          <h2 className="m-0 mb-4 font-display text-xl font-bold text-ink">Download</h2>
          <DownloadPanel payload={code.qrPayload} design={code.design} name={code.name} />
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card className="flex flex-col gap-3 md:col-span-2">
          <p className="m-0 flex items-center gap-2 font-semibold text-ink">
            <Icon name="smartphone" size={20} />
            Test it before you print
          </p>
          <p className="m-0 text-sm text-body">
            Open your phone camera and point it at the code on your screen. A link should pop up within a second.
            {code.mode === 'dynamic' ? ' Test scans count in your analytics.' : ''}
          </p>
          {tested ? (
            <p className="m-0 flex items-center gap-2 text-sm font-medium text-accent-ink" aria-live="polite">
              <Icon name="check" size={18} />
              Great, it works.
            </p>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              className="self-start"
              leftIcon="check"
              onClick={() => {
                setTested(true);
                onTested();
              }}
            >
              It scanned
            </Button>
          )}
        </Card>
        <Card className="flex flex-col gap-3">
          <p className="m-0 font-semibold text-ink">What next?</p>
          <LinkButton to={paths.code(code.id)} variant="primary" rightIcon="arrow-right" fullWidth>
            View code
          </LinkButton>
          <Button variant="secondary" leftIcon="plus" onClick={onAnother} fullWidth>
            Create another
          </Button>
          <Link to={paths.codes} className="inline-flex min-h-11 items-center justify-center gap-1.5 text-sm font-medium">
            <BrandMark size={16} />
            Back to my codes
          </Link>
        </Card>
      </div>
    </main>
  );
}

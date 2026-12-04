/**
 * Onboarding checklist card on the codes dashboard. Steps come from `onboardingProgress(me)` (flags + real data);
 * the user can hide it at any time (`onboarding.dismissed`). The "Download it" step opens the DownloadDialog for the
 * most recent code — the dialog itself marks `downloaded` once a file is saved.
 */
import type { CodeSummary, Me } from '@qrforge/shared/api';
import { useState } from 'react';
import { DownloadDialog } from '../../components/download/DownloadDialog';
import { paths } from '../../router';
import { useMarkOnboarding } from '../../shell';
import { Banner, Button, Card, Icon, IconButton, LinkButton, ProgressBar, cn } from '../../ui';
import { onboardingProgress, type OnboardingStep } from './onboarding';

export function OnboardingChecklist({ me, latestCode }: { me: Me; latestCode?: CodeSummary | null }) {
  const mark = useMarkOnboarding();
  const [downloadOpen, setDownloadOpen] = useState(false);
  const progress = onboardingProgress(me);
  if (!progress.visible) return null;

  if (progress.allDone) {
    return (
      <Banner
        tone="success"
        title="You're all set"
        action={
          <Button variant="secondary" size="sm" onClick={() => mark({ dismissed: true })}>
            Hide
          </Button>
        }
      >
        Your workspace is ready. Find guides any time in the help center.
      </Banner>
    );
  }

  const nextId = progress.steps.find((s) => !s.done && s.actionable)?.id;

  const action = (step: OnboardingStep) => {
    if (step.done) return null;
    if (!step.actionable) {
      if (step.id === 'invite' || step.id === 'brand') {
        return <span className="text-[13px] text-muted">Ask a workspace admin</span>;
      }
      return null;
    }
    const variant = step.id === nextId ? 'primary' : 'secondary';
    switch (step.id) {
      case 'create':
        return (
          <LinkButton to={paths.newCode()} size="sm" variant={variant}>
            Create code
          </LinkButton>
        );
      case 'download':
        return latestCode ? (
          <Button size="sm" variant={variant} leftIcon="download" onClick={() => setDownloadOpen(true)}>
            Download
          </Button>
        ) : null;
      case 'scan':
        return (
          <span className="flex flex-wrap gap-2">
            {latestCode && (
              <LinkButton to={paths.code(latestCode.id)} size="sm" variant={variant}>
                Show code
              </LinkButton>
            )}
            <Button size="sm" variant="ghost" onClick={() => mark({ testedScan: true })}>
              I scanned it
            </Button>
          </span>
        );
      case 'invite':
        return (
          <LinkButton to={paths.team} size="sm" variant={variant}>
            Invite
          </LinkButton>
        );
      case 'brand':
        return (
          <LinkButton to={paths.settings} size="sm" variant={variant}>
            Set brand kit
          </LinkButton>
        );
    }
  };

  return (
    <Card padding="none" as="section" aria-labelledby="onboarding-title">
      <div className="flex flex-wrap items-start gap-3 px-5 pb-3 pt-5 sm:px-6">
        <div className="min-w-0 flex-1">
          <h2 id="onboarding-title" className="font-display text-lg font-bold text-ink">
            Get started
          </h2>
          <p className="mt-0.5 text-sm text-muted">
            {progress.doneCount} of {progress.total} done
          </p>
        </div>
        <IconButton label="Hide checklist" icon="x" size="sm" onClick={() => mark({ dismissed: true })} />
        <ProgressBar
          value={progress.doneCount / progress.total}
          label="Onboarding progress"
          className="basis-full"
        />
      </div>
      <ol className="flex flex-col">
        {progress.steps.map((step) => (
          <li
            key={step.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-5 py-3 sm:px-6"
          >
            <span
              className={cn(
                'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full',
                step.done ? 'bg-accent text-white' : 'border-2 border-line-2 text-transparent',
              )}
            >
              <Icon name="check" size={16} strokeWidth={2.6} />
            </span>
            <div className="min-w-0 flex-1">
              <p
                className={cn(
                  'text-[15px] font-semibold',
                  step.done ? 'text-muted line-through' : 'text-ink',
                )}
              >
                {step.title}
                <span className="sr-only">{step.done ? ' (done)' : ' (to do)'}</span>
              </p>
              {!step.done && <p className="text-[13px] text-muted">{step.description}</p>}
            </div>
            <div className="ml-11 sm:ml-0">{action(step)}</div>
          </li>
        ))}
      </ol>
      {latestCode && (
        <DownloadDialog
          open={downloadOpen}
          onClose={() => setDownloadOpen(false)}
          payload={latestCode.qrPayload}
          design={latestCode.design}
          name={latestCode.name}
        />
      )}
    </Card>
  );
}

export default OnboardingChecklist;

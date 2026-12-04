/**
 * Onboarding checklist steps, derived from `me.org.onboarding` flags plus real data (usage, brand kit), so a step
 * is ticked even if the flag was never written (e.g. codes created by a teammate or via bulk upload).
 * Pure — unit-tested in apps/web/test/onboarding.test.ts.
 */
import { hasRole, type Me } from '@qrforge/shared/api';

export type OnboardingStepId = 'create' | 'download' | 'scan' | 'invite' | 'brand';

export interface OnboardingStep {
  id: OnboardingStepId;
  title: string;
  description: string;
  done: boolean;
  /** Current user can act on this step (e.g. only admins can invite or set the brand kit). */
  actionable: boolean;
}

export interface OnboardingProgress {
  steps: OnboardingStep[];
  doneCount: number;
  total: number;
  allDone: boolean;
  /** Show the checklist at all (not dismissed, user can create codes). */
  visible: boolean;
}

export function onboardingProgress(me: Pick<Me, 'org' | 'usage' | 'role'>): OnboardingProgress {
  const flags = me.org.onboarding ?? {};
  const totalCodes = me.usage.dynamicCodes + me.usage.staticCodes;
  const isEditor = hasRole(me.role, 'editor');
  const isAdmin = hasRole(me.role, 'admin');
  const steps: OnboardingStep[] = [
    {
      id: 'create',
      title: 'Create your first QR code',
      description: 'Pick a type, add your content and choose a look.',
      done: !!flags.createdCode || totalCodes > 0,
      actionable: isEditor,
    },
    {
      id: 'download',
      title: 'Download it',
      description: 'Get a PNG, SVG, PDF or EPS file ready for print.',
      done: !!flags.downloaded,
      actionable: totalCodes > 0,
    },
    {
      id: 'scan',
      title: 'Test-scan it',
      description: 'Point your phone camera at the code and check where it goes.',
      done: !!flags.testedScan || me.usage.scansThisMonth > 0,
      actionable: totalCodes > 0,
    },
    {
      id: 'invite',
      title: 'Invite a teammate',
      description: 'Work on codes together.',
      done: !!flags.invitedTeam || me.usage.seats > 1,
      actionable: isAdmin,
    },
    {
      id: 'brand',
      title: 'Set your brand kit',
      description: 'Save your colours and logo so new codes start on-brand.',
      done: !!me.org.brandDesign,
      actionable: isAdmin,
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return {
    steps,
    doneCount,
    total: steps.length,
    allDone: doneCount === steps.length,
    visible: !flags.dismissed && isEditor,
  };
}

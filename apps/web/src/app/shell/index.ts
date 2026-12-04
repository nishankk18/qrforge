/** App shell: layout, guards, current-user hooks, plan gating and the global upgrade dialog. */
export {
  AppShell,
  SideNav,
  OrgSwitcher,
  UserMenu,
  NAV_ITEMS,
  RequireActivePlan,
  isNavItemLocked,
  type NavItem,
} from './AppShell';
export { PlanCard, planEndedCardText } from './PlanCard';
export { ShellBanners, planEndedBannerText } from './Banners';
export {
  GlobalHandlers,
  RequireAuth,
  RequireAdmin,
  NotFoundPage,
  ErrorState,
  useAppPath,
  handleApiErrorGlobally,
  isNoWorkspaceError,
} from './guards';
export { NoWorkspaceScreen, NO_WORKSPACE_TITLE, NO_WORKSPACE_SUPPORT_HREF } from './NoWorkspaceScreen';
export { UpgradeDialog } from './UpgradeDialog';
export { openUpgradeDialog, closeUpgradeDialog, useUpgradeRequest, type UpgradeRequest } from './upgrade';
export { FeatureGate, UpgradeCard } from './FeatureGate';
export {
  PlanEndedScreen,
  useDownloadMyData,
  canLeaveWorkspace,
  exportContentsText,
  CONTACT_SUPPORT_HREF,
  EXPORT_WORKSPACE_CONTENTS,
} from './PlanEndedScreen';
export {
  DATA_DUE_TEXT,
  PLAN_ENDED_TITLE,
  ROUTES_OPEN_WHEN_PLAN_ENDED,
  SETTINGS_TABS_OPEN_WHEN_PLAN_ENDED,
  codeCount,
  daysUntil,
  deletionCountdown,
  dynamicCodesOffText,
  formatPlanDate,
  isBillingPath,
  isPathOpenWhenPlanEnded,
  isPlanEnded,
  isRouteLocked,
  isSettingsTabOpen,
  keptUntilText,
  lastDayKept,
  planEndDates,
  retentionPeriod,
  retentionStatus,
  staticCodesKeepWorkingTitle,
  type PlanEndDates,
  type PlanEndFields,
  type RetentionStatus,
} from './planLock';
export { hasOrgParam, orgParamNavigation, orgParamOf, searchWithoutOrgParam, useOrgParam } from './orgParam';
export {
  useMe,
  useMeData,
  usePlan,
  useRole,
  useHasRole,
  useCan,
  useIsAdmin,
  useTrialDaysLeft,
  useSwitchOrg,
  useLogout,
  useMarkOnboarding,
} from './useMe';

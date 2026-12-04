/**
 * Invite acceptance (public route, no app shell): /app/invite?token=…
 * Signed-out visitors go through the login page and come back here (RequireAuth keeps the full path as ?redirect=).
 * Then POST /invites/accept → switch to that workspace → dashboard. Errors are explained in plain words:
 * wrong account (email mismatch), expired/used/cancelled link, already a member, no free seats.
 * Also works for someone who belongs to no workspace any more (GET /me answers 403, `me` is missing): accepting an
 * invite is how they get back in, so RequireAuth lets them through here instead of showing NoWorkspaceScreen.
 */
import { BRAND } from '@qrforge/shared';
import { INVITE_TTL_MS, type AcceptInviteResponse } from '@qrforge/shared/api';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { ApiError, api, errorMessage, isApiError, setActiveOrgId } from '../../api/client';
import { RequireAuth, useMe, useSwitchOrg } from '../../shell';
import {
  BrandMark,
  Button,
  Card,
  Icon,
  LinkButton,
  Spinner,
  usePageTitle,
  useToast,
  type IconName,
} from '../../ui';

const INVITE_DAYS = Math.round(INVITE_TTL_MS / 86_400_000);

function Shell({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-paper px-4 py-10">
      <a href="/" className="flex items-center gap-2.5 text-ink no-underline hover:text-ink">
        <BrandMark size={26} />
        <span className="font-display text-xl font-bold">{BRAND.name}</span>
      </a>
      <Card padding="lg" className="w-full max-w-md">
        {children}
      </Card>
    </main>
  );
}

function Message({
  icon,
  tone = 'neutral',
  title,
  children,
  actions,
}: {
  icon: IconName;
  tone?: 'neutral' | 'danger' | 'success';
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  const toneClass =
    tone === 'danger'
      ? 'bg-danger-soft text-danger'
      : tone === 'success'
        ? 'bg-accent-soft text-accent-ink'
        : 'bg-sand text-ink';
  return (
    <div className="flex flex-col gap-4" role={tone === 'danger' ? 'alert' : undefined}>
      <span className={`inline-flex h-12 w-12 items-center justify-center rounded-card ${toneClass}`}>
        <Icon name={icon} size={24} />
      </span>
      <h1 className="font-display text-2xl font-bold text-ink">{title}</h1>
      {children && <div className="flex flex-col gap-2 text-[15px] text-body">{children}</div>}
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export default function InvitePage() {
  usePageTitle('Join workspace');
  const [params] = useSearchParams();
  const token = params.get('token')?.trim() ?? '';

  if (token.length < 10 || token.length > 200) {
    return (
      <Shell>
        <Message
          icon="alert"
          tone="danger"
          title="This invite link is incomplete"
          actions={<LinkButton to="/">Go to your QR codes</LinkButton>}
        >
          <p>
            Open the link from your invite email again, or ask the person who invited you to send a new one.
          </p>
        </Message>
      </Shell>
    );
  }

  return (
    <RequireAuth allowNoWorkspace>
      <Shell>
        <AcceptInvite token={token} />
      </Shell>
    </RequireAuth>
  );
}

type State = { kind: 'accepting' } | { kind: 'error'; error: ApiError | Error };

function AcceptInvite({ token }: { token: string }) {
  // Missing when the user belongs to no workspace (GET /me 403); only the email shown below needs it.
  const me = useMe().data;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const switchOrg = useSwitchOrg();
  const toast = useToast();
  const [state, setState] = useState<State>({ kind: 'accepting' });
  const [signingOut, setSigningOut] = useState(false);
  const started = useRef(false);

  const accept = async () => {
    setState({ kind: 'accepting' });
    try {
      // silent: a 402 here is about the inviting workspace, not ours — don't open the upgrade dialog
      const res = await api.post<AcceptInviteResponse>('/invites/accept', { token }, { silent: true });
      toast.success('You joined the workspace', 'You can switch workspaces any time from the menu.');
      switchOrg(res.orgId);
    } catch (err) {
      setState({ kind: 'error', error: err instanceof Error ? err : new Error(errorMessage(err)) });
    }
  };

  useEffect(() => {
    // StrictMode runs effects twice in development; the ref keeps this to one request.
    if (started.current) return;
    started.current = true;
    void accept();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const switchAccount = async () => {
    setSigningOut(true);
    try {
      await api.post('/auth/logout', undefined, { silent: true });
    } catch {
      /* signed out locally anyway */
    }
    setActiveOrgId(null);
    qc.clear();
    navigate(`/login?redirect=${encodeURIComponent(`/app/invite?token=${encodeURIComponent(token)}`)}`, {
      replace: true,
    });
  };

  if (state.kind === 'accepting') {
    return (
      <div className="flex flex-col items-center gap-4 py-6 text-center" aria-live="polite">
        <Spinner size={28} label={null} />
        <p className="text-[15px] text-body">Joining the workspace…</p>
      </div>
    );
  }

  const err = state.error;
  const status = isApiError(err) ? err.status : 0;
  const code = isApiError(err) ? err.code : 'unknown';
  const email = me ? <strong className="break-all text-ink">{me.user.email}</strong> : null;
  const goHome = <LinkButton to="/">Go to your QR codes</LinkButton>;

  if (status === 403 || code === 'forbidden') {
    return (
      <Message
        icon="mail"
        tone="danger"
        title="This invite is for a different email"
        actions={
          <>
            <Button onClick={() => void switchAccount()} loading={signingOut}>
              Sign in with another email
            </Button>
            <LinkButton to="/" variant="secondary">
              Stay signed in
            </LinkButton>
          </>
        }
      >
        <p>
          {email ? (
            <>You&apos;re signed in as {email}. </>
          ) : (
            <>You&apos;re signed in with another email address. </>
          )}
          Sign in with the email address the invite was sent to.
        </p>
      </Message>
    );
  }
  if (status === 404 || status === 410 || code === 'not_found' || code === 'validation') {
    return (
      <Message icon="clock" tone="danger" title="This invite has expired" actions={goHome}>
        <p>
          The link may be too old, already used or cancelled. Invites work for {INVITE_DAYS} days. Ask the
          person who invited you to send a new one.
        </p>
      </Message>
    );
  }
  if (status === 409 || code === 'conflict') {
    return (
      <Message icon="check-circle" tone="success" title="You're already in this workspace" actions={goHome}>
        <p>Switch workspaces from the menu in the top left of the dashboard.</p>
      </Message>
    );
  }
  if (status === 402) {
    return (
      <Message icon="users" tone="danger" title="This workspace is full" actions={goHome}>
        <p>
          All team seats are in use. Ask a workspace admin to free a seat or upgrade the plan, then open the
          link again.
        </p>
      </Message>
    );
  }
  return (
    <Message
      icon="alert"
      tone="danger"
      title="We couldn't accept the invite"
      actions={
        <>
          <Button leftIcon="refresh" onClick={() => void accept()}>
            Try again
          </Button>
          {goHome}
        </>
      }
    >
      <p>{errorMessage(err)}</p>
    </Message>
  );
}

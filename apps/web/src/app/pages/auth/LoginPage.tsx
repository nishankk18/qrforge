/**
 * Sign in / sign up (public route, no app shell). Passwordless: we email a magic link; Google is offered when
 * GET /auth/providers says it is configured. States: idle → sending → sent ("check your inbox", resend after 30 s)
 * or error. In development the API returns `devLink`, shown as a button so local sign-in works without email.
 *
 * Query params: `?redirect=` (full site path, preserved through the magic link / Google), `?error=` (see
 * LOGIN_ERRORS), `?signup=1` (trial copy). Signed-in visitors are sent straight on.
 *
 * When the site is built with PUBLIC_TURNSTILE_SITE_KEY, the form and the resend step show Cloudflare's "I am human"
 * check and send its single-use token as `turnstileToken` (the widget is reset after every request).
 */
import { BRAND, TRIAL_DAYS } from '@qrforge/shared';
import {
  MAGIC_LINK_TTL_MS,
  MagicLinkInputSchema,
  type MagicLinkResponse,
  type ProvidersResponse,
} from '@qrforge/shared/api';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { api, apiUrl, errorMessage, fieldErrors, isApiError, queryKeys } from '../../api/client';
import { TURNSTILE_SITE_KEY, TurnstileWidget } from '../../lib/turnstile';
import { useMe } from '../../shell';
import { AnchorButton, Banner, BrandMark, Button, Card, Field, Icon, Input, usePageTitle } from '../../ui';
import { RESEND_COOLDOWN_S, loginErrorMessage, resolvePostLogin, sanitizeRedirect } from './authHelpers';

type Status = 'idle' | 'sending' | 'sent';

function GoogleLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path
        fill="#EA4335"
        d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.7 13.2l7.8 6.1C12.4 13.7 17.7 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4 7.1-10 7.1-17.5z"
      />
      <path
        fill="#FBBC05"
        d="M10.5 28.7c-.5-1.5-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.8l7.8-6.1z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.9 2.3-8.4 2.3-6.3 0-11.6-4.2-13.5-9.9l-7.8 6.1C6.6 42.6 14.6 48 24 48z"
      />
    </svg>
  );
}

export default function LoginPage() {
  const [params] = useSearchParams();
  const signup = params.get('signup') === '1';
  const redirect = sanitizeRedirect(params.get('redirect'));
  const linkError = loginErrorMessage(params.get('error'));
  usePageTitle(signup ? 'Start your free trial' : 'Sign in');

  const me = useMe();
  const providers = useQuery<ProvidersResponse>({
    queryKey: queryKeys.providers,
    queryFn: () => api.get<ProvidersResponse>('/auth/providers', undefined, { silent: true }),
    staleTime: 5 * 60_000,
    retry: false,
  });

  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [devLink, setDevLink] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [resent, setResent] = useState(false);
  const [resending, setResending] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaRound, setCaptchaRound] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const sentHeadingRef = useRef<HTMLHeadingElement>(null);

  // resend countdown
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  useEffect(() => {
    if (status === 'sent') sentHeadingRef.current?.focus();
  }, [status]);

  // Already signed in → go where the user wanted (site pages outside the SPA need a full navigation).
  // Only a successful /me counts: after a 401 the query keeps the old user in `data` (status 'error'), and treating
  // that as signed in would bounce between this page and RequireAuth forever.
  const signedIn = me.isSuccess;
  const target = resolvePostLogin(redirect);
  const siteHref = target.kind === 'site' ? target.href : null;
  useEffect(() => {
    if (signedIn && siteHref) window.location.replace(siteHref);
  }, [signedIn, siteHref]);
  if (signedIn) return target.kind === 'spa' ? <Navigate to={target.to} replace /> : null;

  const send = async (resend = false) => {
    setFormError(null);
    const parsed = MagicLinkInputSchema.safeParse({ email, redirect });
    if (!parsed.success) {
      setEmailError(
        parsed.error.issues.find((i) => i.path[0] === 'email')?.message ?? 'Enter a valid email address',
      );
      inputRef.current?.focus();
      return;
    }
    setEmailError(null);
    if (TURNSTILE_SITE_KEY && !captcha) {
      setFormError('Please complete the "I am human" check, then try again.');
      return;
    }
    if (resend) setResending(true);
    else setStatus('sending');
    try {
      const body = captcha ? { ...parsed.data, turnstileToken: captcha } : parsed.data;
      const res = await api.post<MagicLinkResponse>('/auth/magic-link', body, { silent: true });
      setDevLink(res.devLink ?? null);
      setStatus('sent');
      setResent(resend);
      setCooldown(RESEND_COOLDOWN_S);
    } catch (err) {
      if (!resend) setStatus('idle');
      const f = fieldErrors(err);
      if (f.email && !resend) setEmailError(f.email);
      else setFormError(errorMessage(err, 'We could not send the link. Please try again.'));
      if (isApiError(err) && err.code === 'rate_limited') setCooldown(RESEND_COOLDOWN_S * 2);
    } finally {
      setResending(false);
      // Turnstile tokens work once: get a new one for the next request.
      if (TURNSTILE_SITE_KEY) {
        setCaptcha(null);
        setCaptchaRound((r) => r + 1);
      }
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(false);
  };

  const googleHref = apiUrl('/auth/google/start', { redirect });
  const title = signup ? 'Create your account' : `Sign in to ${BRAND.name}`;
  const subtitle = signup
    ? `Start your ${TRIAL_DAYS}-day free trial. No card needed.`
    : "We'll email you a link to sign in. No password needed.";

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-paper px-4 py-10">
      <a href="/" className="flex items-center gap-2.5 text-ink no-underline hover:text-ink">
        <BrandMark size={26} />
        <span className="font-display text-xl font-bold">{BRAND.name}</span>
      </a>

      <Card padding="lg" className="w-full max-w-md">
        {status === 'sent' ? (
          <div className="flex flex-col gap-4">
            <span className="inline-flex h-12 w-12 items-center justify-center rounded-card bg-accent-soft text-accent-ink">
              <Icon name="mail" size={24} />
            </span>
            <h1
              ref={sentHeadingRef}
              tabIndex={-1}
              className="font-display text-2xl font-bold text-ink outline-none"
            >
              Check your inbox
            </h1>
            <p className="text-[15px] text-body">
              We sent a sign-in link to{' '}
              <strong className="break-all text-ink">{email.trim().toLowerCase()}</strong>. It works once and
              expires in {Math.round(MAGIC_LINK_TTL_MS / 60_000)} minutes.
            </p>
            {resent && (
              <p role="status" className="text-sm text-accent-ink">
                We sent a new link.
              </p>
            )}
            {formError && <Banner tone="danger">{formError}</Banner>}
            {devLink && (
              <div className="flex flex-col gap-2 rounded-card border border-dashed border-line-2 bg-paper-2 p-3">
                <p className="text-[13px] text-muted">Development mode: no email is sent.</p>
                <AnchorButton href={devLink} variant="secondary" size="sm" leftIcon="external">
                  Open sign-in link
                </AnchorButton>
              </div>
            )}
            <p className="text-sm text-muted">Can&apos;t find it? Check your spam folder.</p>
            <TurnstileWidget onToken={setCaptcha} resetKey={captchaRound} action="resend" />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                onClick={() => void send(true)}
                disabled={cooldown > 0}
                loading={resending}
              >
                {cooldown > 0 ? `Resend in ${cooldown} s` : 'Resend link'}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setStatus('idle');
                  setDevLink(null);
                  setFormError(null);
                  setResent(false);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }}
              >
                Use a different email
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            <div>
              <h1 className="font-display text-2xl font-bold text-ink sm:text-[28px]">{title}</h1>
              <p className="mt-1.5 text-[15px] text-body">{subtitle}</p>
            </div>

            {linkError && status === 'idle' && <Banner tone="danger">{linkError}</Banner>}
            {formError && <Banner tone="danger">{formError}</Banner>}

            {providers.data?.google && (
              <>
                <a
                  href={googleHref}
                  className="inline-flex h-11 w-full items-center justify-center gap-2.5 rounded-control border border-line-2 bg-surface px-4 text-[15px] font-semibold text-ink no-underline transition-colors hover:border-ink/50 hover:bg-paper-2 hover:text-ink"
                >
                  <GoogleLogo />
                  Continue with Google
                </a>
                <div className="flex items-center gap-3 text-[13px] text-muted" aria-hidden="true">
                  <span className="h-px flex-1 bg-line" />
                  or
                  <span className="h-px flex-1 bg-line" />
                </div>
              </>
            )}

            <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
              <Field label="Email address" error={emailError} required>
                <Input
                  ref={inputRef}
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="you@company.com"
                  value={email}
                  maxLength={254}
                  autoFocus
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (emailError) setEmailError(null);
                  }}
                />
              </Field>
              <TurnstileWidget onToken={setCaptcha} resetKey={captchaRound} action="sign-in" />
              <Button type="submit" size="lg" fullWidth loading={status === 'sending'}>
                {signup ? 'Start free trial' : 'Email me a sign-in link'}
              </Button>
            </form>

            <p className="text-[13px] leading-snug text-muted">
              By continuing you agree to our <a href="/legal/terms">Terms</a> and{' '}
              <a href="/legal/privacy">Privacy Policy</a>.
            </p>
          </div>
        )}
      </Card>

      <p className="text-sm text-body">
        {signup ? (
          <>
            Already have an account?{' '}
            <Link to={`/login${redirect ? `?redirect=${encodeURIComponent(redirect)}` : ''}`}>Sign in</Link>
          </>
        ) : (
          <>
            New to {BRAND.name}?{' '}
            <Link to={`/login?signup=1${redirect ? `&redirect=${encodeURIComponent(redirect)}` : ''}`}>
              Start a free trial
            </Link>
          </>
        )}
      </p>
    </main>
  );
}

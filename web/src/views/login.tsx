import type { FormEvent } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';

import { fetchDashboardAuthSession, loginDashboard } from '@/api/auth';
import AnimaIcon from '@/components/AnimaIcon';
import { Button } from '@/components/ui/button';

export function LoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const nextPath = useMemo(() => safeNextPath(searchParams.get('next')), [searchParams]);
  const { data: session, isLoading } = useQuery({
    queryKey: ['dashboard-auth-session'],
    queryFn: fetchDashboardAuthSession,
    retry: false,
  });
  const [password, setPassword] = useState('');
  const passwordRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!session) return;
    if (!session.enabled || session.authenticated) navigate(nextPath, { replace: true });
  }, [navigate, nextPath, session]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await loginDashboard(password);
      navigate(nextPath, { replace: true });
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Sign-in failed');
      passwordRef.current?.select();
    } finally {
      setSubmitting(false);
    }
  }

  // Nothing until it is known that a password is needed: most visits go straight on.
  if (isLoading || (session && (!session.enabled || session.authenticated))) {
    return <main className="min-h-dvh bg-surface" />;
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-surface px-6 pb-[12vh] pt-8 text-text">
      <div className="w-full max-w-[300px]">
        <div className="mb-9 flex flex-col items-center gap-3">
          <AnimaIcon className="size-11 text-accent" />
          <h1 className="display text-[30px] font-semibold leading-none">Anima</h1>
        </div>

        <form onSubmit={submit} className="space-y-3">
          <input
            ref={passwordRef}
            aria-label="Password"
            aria-describedby={error ? 'login-error' : undefined}
            aria-invalid={error ? true : undefined}
            autoComplete="current-password"
            autoFocus
            className="h-11 w-full rounded-lg border border-border bg-surface-raised px-3.5 font-sans text-[16px] text-text outline-none transition-colors placeholder:text-text-subtle focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20 aria-invalid:border-health-error/60 md:text-[14px]"
            onChange={(event) => {
              setPassword(event.target.value);
              setError(null);
            }}
            placeholder="Password"
            readOnly={submitting}
            type="password"
            value={password}
          />
          <Button type="submit" disabled={submitting || password.length === 0} className="w-full text-[14px] md:h-11">
            {submitting ? 'Signing in…' : 'Sign in'}
          </Button>
          <p id="login-error" role="alert" className="min-h-5 text-center font-sans text-[13px] leading-5 text-health-error">
            {error}
          </p>
        </form>
      </div>
    </main>
  );
}

function safeNextPath(value: string | null): string {
  if (!value) return '/';
  if (!value.startsWith('/') || value.startsWith('//')) return '/';
  return value;
}

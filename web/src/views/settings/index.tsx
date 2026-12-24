import { useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ChartColumn, ChevronLeft, ChevronRight, Gauge, Server, ShieldOff } from 'lucide-react';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { useIsMobile } from '@/hooks/use-mobile';
import { useProviderCliStatus } from '@/hooks/useProviderCliStatus';
import { useUpdateAvailable } from '@/hooks/useRuntimeUpgrade';
import ServerPage from './ServerPage';
import ProvidersPage from './ProvidersPage';
import TokenUsagePage from './TokenUsagePage';
import OutreachLimitsPage from './OutreachLimitsPage';
import { PageActionSlot } from './page-slot';
import {
  DEFAULT_SETTINGS_PAGE,
  SETTINGS_PAGES,
  buildSettingsPath,
  isSettingsPageId,
  readReturnTo,
  settingsPageLabel,
  type SettingsPageId,
} from './pages';

// Settings: a full-screen surface at `/settings/:page`. The list is on the left
// and the page on the right; on a phone they are two levels.
//
// The agents sidebar is not here on purpose. Everything here belongs to the whole
// computer, and a selected agent next to it would imply the settings are its own.
//
// Back returns to where the user came from. The opener records its pathname in
// navigation state (and a session slot, so a refresh keeps it); with nothing
// recorded, `/` lets the URL reconciler pick an agent.

const PAGE_ICONS: Record<SettingsPageId, React.ElementType> = {
  server: Server,
  providers: Gauge,
  'token-usage': ChartColumn,
  'outreach-limits': ShieldOff,
};

const PAGE_VIEWS: Record<SettingsPageId, React.ComponentType> = {
  server: ServerPage,
  providers: ProvidersPage,
  'token-usage': TokenUsagePage,
  'outreach-limits': OutreachLimitsPage,
};

export default function SettingsLayout() {
  const { page: pageParam } = useParams<{ page?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const returnTo = readReturnTo(location.state);

  // Unknown page → the list (mobile) or the default page (desktop), by way of
  // the bare path so both branches share one rule.
  if (pageParam !== undefined && !isSettingsPageId(pageParam)) {
    return <Navigate to={buildSettingsPath()} replace state={location.state} />;
  }
  const page: SettingsPageId | null = isSettingsPageId(pageParam) ? pageParam : null;

  // Desktop has no list-only level: `/settings` is the first page.
  if (!isMobile && page === null) {
    return <Navigate to={buildSettingsPath(DEFAULT_SETTINGS_PAGE)} replace state={location.state} />;
  }

  const goBack = () => navigate(returnTo);
  const goPage = (next: SettingsPageId) =>
    navigate(buildSettingsPath(next), { state: location.state });

  if (isMobile) {
    return page === null ? (
      <MobileList onBack={goBack} onSelect={goPage} />
    ) : (
      <MobileDetail page={page} onBack={() => navigate(buildSettingsPath(), { state: location.state })} />
    );
  }

  // `page` is non-null here on desktop (the redirect above handles null).
  const current = page ?? DEFAULT_SETTINGS_PAGE;
  return (
    <div className="flex h-dvh w-screen overflow-hidden bg-surface text-text">
      <nav
        aria-label="Settings"
        className="flex w-60 shrink-0 flex-col border-r border-border-soft bg-surface-elevated"
      >
        <div className="flex h-[52px] shrink-0 items-center border-b border-border-soft px-3">
          <button
            type="button"
            onClick={goBack}
            aria-label="Back"
            className="flex h-9 items-center gap-1.5 rounded-md pl-1 pr-3 font-serif text-[18px] font-semibold text-text outline-none transition-colors hover:bg-surface-hover focus-visible:outline focus-visible:outline-accent"
          >
            <ChevronLeft aria-hidden className="size-4 text-text-muted" />
            Settings
          </button>
        </div>
        <ul className="flex-1 space-y-0.5 overflow-y-auto px-2 py-3">
          {SETTINGS_PAGES.map((entry) => {
            const Icon = PAGE_ICONS[entry.id];
            const active = entry.id === current;
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  onClick={() => goPage(entry.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left font-sans text-[14px] outline-none transition-colors focus-visible:outline focus-visible:outline-accent ${
                    active ? 'bg-surface font-medium text-text shadow-lift' : 'text-text-muted hover:bg-surface-hover hover:text-text'
                  }`}
                >
                  <Icon aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  <UpdateMark page={entry.id} />
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[800px] px-10 pb-16 pt-12">
          <PageBody page={current} />
        </div>
      </main>
    </div>
  );
}

/** The page under its title. The title takes focus when the page changes, which also announces it. */
function PageBody({ page }: { page: SettingsPageId }) {
  const View = PAGE_VIEWS[page];
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    titleRef.current?.focus();
  }, [page]);

  return (
    // Keyed so a crash in one page never traps the shell: navigating to another
    // page remounts the boundary, and Back stays reachable either way.
    <ErrorBoundary key={page}>
      <header className="mb-6 flex min-h-9 items-center justify-between gap-4">
        <h1
          ref={titleRef}
          tabIndex={-1}
          className="display text-[28px] font-semibold leading-9 tracking-[-0.01em] text-text outline-none"
        >
          {settingsPageLabel(page)}
        </h1>
        <div ref={setSlot} />
      </header>
      <PageActionSlot value={slot}>
        <View />
      </PageActionSlot>
    </ErrorBoundary>
  );
}

/** Beside a page that has an update to offer. */
function UpdateMark({ page }: { page: SettingsPageId }) {
  const { data: providerCliStatus } = useProviderCliStatus();
  const updateAvailable = useUpdateAvailable();
  const show =
    page === 'providers'
      ? providerCliStatus?.providers.some((row) => row.updateAvailable)
      : page === 'server' && updateAvailable;
  return show ? <span className="shrink-0 font-sans text-[12px] font-medium text-accent">Update</span> : null;
}

function MobileBar({
  title,
  backLabel,
  onBack,
  children,
}: {
  title: string;
  backLabel: string;
  onBack: () => void;
  children?: React.ReactNode;
}) {
  return (
    <header className="sticky top-0 z-10 grid h-[calc(3.5rem+env(safe-area-inset-top))] shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-border-soft bg-surface px-3 pt-[env(safe-area-inset-top)]">
      <div className="flex justify-start">
        <button
          type="button"
          onClick={onBack}
          className="-ml-1 flex min-h-11 items-center gap-0.5 rounded-md pr-2 font-sans text-[15px] text-text-muted outline-none focus-visible:outline focus-visible:outline-accent"
        >
          <ChevronLeft aria-hidden className="size-5" />
          {backLabel}
        </button>
      </div>
      <h1 className="font-serif text-[17px] font-semibold text-text">{title}</h1>
      <div className="flex justify-end">{children}</div>
    </header>
  );
}

function MobileList({
  onBack,
  onSelect,
}: {
  onBack: () => void;
  onSelect: (page: SettingsPageId) => void;
}) {
  return (
    <div className="flex h-dvh flex-col bg-surface text-text">
      <MobileBar title="Settings" backLabel="Back" onBack={onBack} />
      <nav aria-label="Settings" className="flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
        <ul className="divide-y divide-border-soft/60 border-b border-border-soft/60">
          {SETTINGS_PAGES.map((entry) => {
            const Icon = PAGE_ICONS[entry.id];
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  onClick={() => onSelect(entry.id)}
                  className="flex min-h-14 w-full items-center gap-3.5 px-4 text-left font-sans text-[16px] text-text outline-none active:bg-surface-elevated focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent"
                >
                  <Icon aria-hidden className="size-5 shrink-0 text-text-muted" strokeWidth={1.75} />
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  <UpdateMark page={entry.id} />
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-text-subtle" />
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}

function MobileDetail({ page, onBack }: { page: SettingsPageId; onBack: () => void }) {
  const View = PAGE_VIEWS[page];
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <div className="flex h-dvh flex-col bg-surface text-text">
      <MobileBar title={settingsPageLabel(page)} backLabel="Settings" onBack={onBack}>
        <div ref={setSlot} />
      </MobileBar>
      <main className="flex-1 overflow-y-auto px-4 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-4">
        <ErrorBoundary key={page}>
          <PageActionSlot value={slot}>
            <View />
          </PageActionSlot>
        </ErrorBoundary>
      </main>
    </div>
  );
}

import { createBrowserRouter } from 'react-router-dom';
import Layout from './views/layout';
import AgentLayout from './views/agents/layout';
import RouteErrorBoundary from './components/RouteErrorBoundary';

// ---------------------------------------------------------------------------
// Route tree
//
// Views are code-split via the route `lazy` property — react-router handles
// both the dynamic import and the Suspense boundary internally. No manual
// React.lazy() or <Suspense> needed at the route level.
//
// /onboarding is a standalone root-level route for the first agent. Layout
// redirects here while there is none, and it sends anyone who has one back.
// ---------------------------------------------------------------------------

export const router = createBrowserRouter([
  {
    path: 'login',
    lazy: () => import('./views/login').then((m) => ({ Component: m.LoginPage })),
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: 'onboarding',
    lazy: () => import('./views/onboarding').then((m) => ({ Component: m.OnboardingPage })),
    errorElement: <RouteErrorBoundary />,
  },
  // Every part of the app on one page. A production build leaves it out.
  ...(import.meta.env.MODE === 'production'
    ? []
    : [{ path: 'design', lazy: () => import('./views/design').then((m) => ({ Component: m.default })) }]),
  {
    path: '/',
    element: <Layout />,
    // Chunk-load errors from lazy children bubble up to the nearest errorElement.
    // This catches stale-asset failures after a runtime upgrade and reloads.
    errorElement: <RouteErrorBoundary />,
    children: [
      // Agent detail — nested tabs
      {
        path: 'agents/:agentId',
        element: <AgentLayout />,
        children: [
          // No index redirect — AgentReconciler fills the default tab:
          // connected → activity, not-connected → profile.
          {
            path: 'activity',
            lazy: () => import('./views/agents/activity').then((m) => ({ Component: m.default })),
          },
          {
            // Files tab. The splat carries the deep file path
            // (`/agents/:id/files/<path...>`); the bare `files` (empty splat)
            // renders the home root with no file open.
            path: 'files/*',
            lazy: () => import('./views/agents/files').then((m) => ({ Component: m.default })),
          },
          {
            path: 'channels',
            lazy: () => import('./views/agents/channels').then((m) => ({ Component: m.default })),
          },
          {
            path: 'profile',
            lazy: () => import('./views/agents/profile').then((m) => ({ Component: m.default })),
          },
          {
            path: 'reminders',
            lazy: () => import('./views/agents/reminders').then((m) => ({ Component: m.default })),
          },
        ],
      },
      // Kb browser — /kb/:id/optional/path
      {
        path: 'kb/:id/*',
        lazy: () => import('./views/kb').then((m) => ({ Component: m.default })),
      },
      // Settings — /settings/:page. Standalone full-screen surface; Layout
      // renders it without the agents sidebar and skips the agent reconciler.
      // The bare `/settings` is the list level on mobile and redirects to the
      // first page on desktop (the view decides, via useIsMobile).
      {
        path: 'settings/:page?',
        lazy: () => import('./views/settings').then((m) => ({ Component: m.default })),
      },
    ],
  },
]);

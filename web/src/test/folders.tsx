import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

/** A disk for the folder dialog: `/tmp`, with one folder in it. */
export const browseTmp = async (path?: string) => ({
  path: path || '/tmp',
  entries: path ? [] : [{ name: 'picked', path: '/tmp/picked' }],
});

export function WithQueries({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

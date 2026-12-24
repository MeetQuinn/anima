import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';

import { fetchKb } from '@/api/kb';
import { queryKeys } from '@/lib/query-keys';

import { DocBrowser } from './DocBrowser';
import { kbSource } from './doc-source';

export default function Kb() {
  // Route params: id from /kb/:id, splat (*) for the file path.
  const { id: idParam, '*': splatPath } = useParams<{ id: string; '*'?: string }>();
  const id = idParam!;
  const source = useMemo(() => kbSource(id), [id]);
  const { data: kb, error } = useQuery({ queryKey: queryKeys.kb(id), queryFn: () => fetchKb(id) });
  return (
    <DocBrowser
      key={id}
      source={source}
      filePath={splatPath || null}
      title={{ text: kb?.label, error }}
      emptyNote="This knowledge base is empty. Files added to its folder appear here."
    />
  );
}

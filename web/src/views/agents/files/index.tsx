import { useMemo } from 'react';
import { useParams } from 'react-router-dom';

import { DocBrowser } from '../../kb/DocBrowser';
import { agentHomeSource } from '../../kb/doc-source';

const FIRST_OPEN = ['notes'];

/** An agent's home, read like a Knowledge base: its memory first, then its notes. */
export default function AgentFiles() {
  const { agentId, '*': splat } = useParams<{ agentId: string; '*'?: string }>();
  const source = useMemo(() => agentHomeSource(agentId ?? ''), [agentId]);
  if (!agentId) return null;
  return (
    <DocBrowser
      key={agentId}
      source={source}
      filePath={splat || null}
      home="memory"
      firstOpen={FIRST_OPEN}
      emptyNote="No files yet."
    />
  );
}

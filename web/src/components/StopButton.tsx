import { useState } from 'react';

import { refreshDashboardData, stopItem } from '@/api/agents';
import { InlineError } from '@/components/ui/notice';
import { Button } from '@/components/ui/button';
import { errorText } from '@/lib/error-text';

/** Stops what the agent is working on, and says so when it couldn't. */
export function StopButton({ agentId }: { agentId: string }) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string>();

  async function stop() {
    setStopping(true);
    setError(undefined);
    try {
      await stopItem(agentId);
      refreshDashboardData();
    } catch (cause) {
      setError(errorText(cause, 'Couldn’t stop it.'));
    } finally {
      setStopping(false);
    }
  }

  return (
    <>
      {error && <InlineError className="max-w-36 truncate md:max-w-none">{error}</InlineError>}
      <Button
        variant="outline"
        size="xs"
        disabled={stopping}
        onClick={() => void stop()}
        title="Stop current work"
        // As small on a phone, where a thumb needs more to hit.
        className="relative after:absolute after:-inset-2 md:after:hidden"
      >
        {stopping ? 'Stopping…' : 'Stop'}
      </Button>
    </>
  );
}

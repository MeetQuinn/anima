import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchServerInfo, pingHealth } from '@/api/system';
import { shortIso, formatUptime } from '@/lib/format';
import { queryKeys } from '@/lib/query-keys';
import { useNow } from '@/hooks/useNow';
import ApiKeySettings from '@/components/ApiKeySettings';
import PublicUrlSettings from '@/components/PublicUrlSettings';
import RestartButton from '@/components/RestartButton';
import { Rows } from '@/views/agents/profile/Primitives';
import { SettingRow } from './PageParts';
import VersionRow from './VersionRow';

const HEALTH = {
  loading: { label: 'Checking…', dot: 'bg-health-idle' },
  ok: { label: 'Healthy', dot: 'bg-health-ok' },
  error: { label: 'Unreachable', dot: 'bg-health-error' },
};

/** What this computer runs: how it is, which version, where it lives, where it can be reached, and its keys at other companies. */
export default function ServerPage() {
  const queryClient = useQueryClient();
  // Agents' dialogs link here by anchor: bring the section they name into view.
  useEffect(() => {
    const section = window.location.hash.slice(1);
    if (section !== 'public-url' && section !== 'api-keys') return;
    document.getElementById(section)?.scrollIntoView?.({ block: 'start' });
  }, []);
  const { data: healthOk } = useQuery({
    queryKey: queryKeys.health(),
    queryFn: pingHealth,
    staleTime: 5_000,
  });
  const { data: info } = useQuery({
    queryKey: queryKeys.serverInfo(),
    queryFn: fetchServerInfo,
    staleTime: 60_000,
    refetchInterval: 30_000,
  });
  // The version and the update offer have separate caches. Refresh the offer on
  // entry and after an update made from another browser or the CLI.
  useEffect(() => {
    if (info?.version) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.runtimeUpgrade() });
    }
  }, [info?.version, queryClient]);
  const now = useNow();
  const health = HEALTH[healthOk === undefined ? 'loading' : healthOk ? 'ok' : 'error'];
  // Both answers land together, so nothing on the page moves once it shows.
  const ready = healthOk !== undefined && !!info;

  return (
    <div className={`transition-opacity duration-150 ease-out ${ready ? 'opacity-100' : 'opacity-0'}`}>
      <dl>
        <Rows>
          <SettingRow label="Status" action={<RestartButton />}>
            <span aria-hidden className={`mr-2 inline-block size-2 rounded-full align-middle ${health.dot}`} />
            {health.label}
            {info?.startedAt && (
              <span className="ml-2 font-sans text-[13px] text-text-subtle" title={shortIso(info.startedAt)}>
                up {formatUptime(info.startedAt, now)}
              </span>
            )}
          </SettingRow>
          <VersionRow version={info?.version && info.version !== '0.0.0' ? info.version : info?.track} />
          {info && (
            <SettingRow label="Home">
              <span className="break-all">{info.animaHome}</span>
            </SettingRow>
          )}
        </Rows>
      </dl>
      <div className="mt-11">
        <PublicUrlSettings />
      </div>
      <div className="mt-11">
        <ApiKeySettings />
      </div>
    </div>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchProviderAvailability } from '@/api/system';
import {
  effortOptionsForSelectedModel,
  firstReadyProvider,
  preferredEffort,
  providerCatalogForAvailability,
  providerReady,
  unavailableProviderHints,
} from '@/lib/provider-availability';
import { queryKeys } from '@/lib/query-keys';
import { DEFAULT_PROVIDER_KIND, DEFAULT_REASONING_EFFORT, providerCatalog, type ProviderCatalogEntry } from '@shared/provider-catalog';

type Kind = ProviderCatalogEntry['kind'];

/** What a new agent runs on: a provider that is ready on this machine, its model and effort. */
export function useRuntimePick() {
  const [kind, setKind] = useState<Kind>(DEFAULT_PROVIDER_KIND);
  const [pickedModel, setModel] = useState(
    providerCatalog().find((entry) => entry.kind === DEFAULT_PROVIDER_KIND)?.defaultModel ?? '',
  );
  const [pickedEffort, setEffort] = useState(DEFAULT_REASONING_EFFORT);
  const check = useQuery({ queryKey: queryKeys.providerAvailability(), queryFn: fetchProviderAvailability });
  const availability = check.data;

  const providers = useMemo(() => providerCatalogForAvailability(providerCatalog(), availability), [availability]);
  const provider = providers.find((entry) => entry.kind === kind);
  // A live model list can arrive after the pick: keep the pick while it is listed,
  // else the provider's default. The effort follows the same rule for its menu.
  const model =
    provider?.models.length && !provider.models.includes(pickedModel) ? provider.defaultModel : pickedModel;
  const efforts = effortOptionsForSelectedModel(provider, model, availability);
  const effort = preferredEffort(efforts, pickedEffort);

  function pickProvider(next: Kind) {
    const entry = providers.find((option) => option.kind === next);
    const nextModel = entry?.defaultModel ?? '';
    setKind(next);
    setModel(nextModel);
    setEffort(preferredEffort(effortOptionsForSelectedModel(entry, nextModel, availability)));
  }

  function pickModel(next: string) {
    setModel(next);
    setEffort(preferredEffort(effortOptionsForSelectedModel(provider, next, availability)));
  }

  // Once the check answers, start on a provider that is ready.
  useEffect(() => {
    if (!availability || providerReady(provider, availability)) return;
    const next = firstReadyProvider(providers, availability);
    if (!next) return;
    const timer = setTimeout(() => {
      setKind(next.kind);
      setModel(next.defaultModel);
      setEffort(preferredEffort(effortOptionsForSelectedModel(next, next.defaultModel, availability)));
    }, 0);
    return () => clearTimeout(timer);
  }, [availability, provider, providers]);

  const missing = unavailableProviderHints(providers, availability);
  return {
    providers,
    provider,
    model,
    efforts,
    effort,
    pickProvider,
    pickModel,
    pickEffort: setEffort,
    /** Why a provider can't be picked, and what would change that. */
    missing,
    nothingReady: Boolean(availability && missing.length === providers.length),
    ready: providerReady(provider, availability),
    checking: check.isFetching,
    checkError: check.error,
    checkAgain: () => void check.refetch(),
    value: { kind, model, ...(effort ? { reasoningEffort: effort } : {}) },
  };
}

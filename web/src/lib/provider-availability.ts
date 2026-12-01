import type { ProviderCatalogEntry } from '@shared/provider-catalog';
import type { ProviderAvailability } from '@shared/provider-catalog';
import { DEFAULT_REASONING_EFFORT, reasoningEffortsForModel } from '@shared/provider-catalog';

export function providerCatalogForAvailability(
  providers: ProviderCatalogEntry[],
  availability: ProviderAvailability[] | null | undefined,
): ProviderCatalogEntry[] {
  return providers.map((provider) => {
    const status = providerStatus(provider, availability ?? null);
    const modelLabels = status?.modelLabels ? mergedModelLabels(provider.modelLabels, status.modelLabels) : provider.modelLabels;
    if (provider.liveModels) {
      // The live list when the server read one, else the built-in list. Aliases the
      // CLI resolves itself stay offered when the live list leaves one out.
      const live = status?.models;
      if (!live?.length) return provider;
      const models = [...live, ...(provider.aliasModels ?? []).filter((alias) => !live.includes(alias))];
      const defaultModel = models.includes(provider.defaultModel)
        ? provider.defaultModel
        : status?.defaultModel && models.includes(status.defaultModel) ? status.defaultModel : models[0]!;
      return { ...provider, defaultModel, ...(modelLabels ? { modelLabels } : {}), models };
    }
    if (!provider.dynamicModels) return provider;
    return {
      ...provider,
      defaultModel: status?.defaultModel ?? '',
      ...(modelLabels ? { modelLabels } : {}),
      models: status?.models ?? [],
    };
  });
}

/**
 * The CLI's own names fill in ids the built-in catalog has no label for. A built-in
 * name stays, unless the CLI's name is that name with the version the id resolves
 * to ("Fable" → "Fable 5.2", "Fable 5.1 · 1M"): an alias then shows which model it is.
 */
function mergedModelLabels(
  builtIn: Record<string, string> | undefined,
  live: Record<string, string>,
): Record<string, string> {
  const labels = { ...live, ...builtIn };
  for (const [model, label] of Object.entries(builtIn ?? {})) {
    const liveLabel = Object.hasOwn(live, model) ? live[model] : undefined;
    if (liveLabel && versionedLabel(label, liveLabel)) labels[model] = liveLabel;
  }
  return labels;
}

function versionedLabel(name: string, label: string): boolean {
  if (!label.startsWith(`${name} `)) return false;
  return /^\d{1,2}(\.\d{1,2})?( · 1M)?$/.test(label.slice(name.length + 1));
}

/** Effort menu for the selected model: live where the server read one, else the catalog's. */
export function effortOptionsForSelectedModel(
  provider: ProviderCatalogEntry | undefined,
  model: string | undefined,
  availability: ProviderAvailability[] | null | undefined,
): string[] {
  if (!provider) return [];
  const status = providerStatus(provider, availability ?? null);
  return reasoningEffortsForModel(provider.kind, model, status);
}

/**
 * The effort to use from a menu: the current pick while the menu offers it, else
 * Anima's default, else the menu's first level; '' when the model has no menu.
 * Every place that picks an effort (manual or automatic) goes through this.
 */
export function preferredEffort(options: readonly string[], current?: string): string {
  if (current && options.includes(current)) return current;
  if (options.includes(DEFAULT_REASONING_EFFORT)) return DEFAULT_REASONING_EFFORT;
  return options[0] ?? '';
}

export function providerStatus(
  provider: ProviderCatalogEntry,
  availability: ProviderAvailability[] | null,
): ProviderAvailability | undefined {
  return availability?.find((item) => item.kind === provider.kind);
}

export function providerModelAuthorityLabel(
  provider: ProviderCatalogEntry | undefined,
  availability: ProviderAvailability[] | null | undefined,
): string | undefined {
  if (!provider?.dynamicModels && !provider?.liveModels) return undefined;
  const status = providerStatus(provider, availability ?? null);
  if (!status?.checkedAt || !status.defaultModel || !status.models?.length) {
    return provider.liveModels ? 'Built-in model list' : 'Models not checked';
  }
  return undefined;
}

export function providerReady(
  provider: ProviderCatalogEntry | undefined,
  availability: ProviderAvailability[] | null | undefined,
): boolean {
  if (!provider || !availability) return false;
  const status = providerStatus(provider, availability);
  if (status?.present !== true) return false;
  return !provider.dynamicModels || Boolean(status.defaultModel && status.models?.length);
}

export function firstReadyProvider(
  providers: ProviderCatalogEntry[],
  availability: ProviderAvailability[] | null,
): ProviderCatalogEntry | undefined {
  return providers.find((provider) => providerReady(provider, availability));
}

export function providerUnavailableLabel(
  provider: ProviderCatalogEntry,
  availability: ProviderAvailability[] | null | undefined,
): string | undefined {
  if (!availability) return 'checking…';
  const status = providerStatus(provider, availability);
  if (!status?.present) return 'not installed';
  if (provider.dynamicModels && (!status.defaultModel || !status.models?.length)) {
    return 'models unavailable';
  }
  return undefined;
}

export function providerUnavailableHint(
  provider: ProviderCatalogEntry | undefined,
  availability: ProviderAvailability[] | null | undefined,
): string | undefined {
  if (!provider || !availability) return undefined;
  const status = providerStatus(provider, availability);
  if (!status?.present) return provider.installHint;
  if (provider.dynamicModels && (!status.defaultModel || !status.models?.length)) {
    return status.modelCheckError ?? 'Sign in or add credentials for this provider to load its available models.';
  }
  return undefined;
}

export function unavailableProviderHints(
  providers: ProviderCatalogEntry[],
  availability: ProviderAvailability[] | null | undefined,
): Array<{ hint: string; kind: ProviderCatalogEntry['kind']; label: string; status: string }> {
  if (!availability) return [];
  return providers.flatMap((provider) => {
    const label = providerUnavailableLabel(provider, availability);
    const hint = providerUnavailableHint(provider, availability);
    return label && hint ? [{ kind: provider.kind, label: provider.label, status: label, hint }] : [];
  });
}

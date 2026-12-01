import { z } from 'zod';

export interface ProviderCatalogEntry {
  command: string;
  /**
   * Static menu, but any non-empty model id may be stored. The CLI resolves the id
   * when the turn starts, so a model a newer CLI release adds works before this
   * catalog lists it. An unlisted id gets `reasoningEfforts` as its effort menu.
   */
  acceptsUnlistedModels?: boolean;
  /**
   * Aliases the CLI resolves itself, each to the newest model of a family. A
   * `liveModels` menu keeps them when the live list leaves one out: Claude Code
   * lists a Fable only when a server-sent option or the settings name one, and that
   * can be an older Fable than `fable` resolves to.
   */
  aliasModels?: string[];
  defaultModel: string;
  /**
   * The menu exists only live: the provider stays unavailable until the server
   * reads the account's models from the CLI.
   */
  dynamicModels?: boolean;
  installHint: string;
  kind: 'claude-code' | 'codex-cli' | 'kimi-cli' | 'grok-cli' | 'opencode-cli' | 'pi' | 'antigravity-cli';
  label: string;
  /**
   * The server reads the CLI's live model list and per-model effort menus. When
   * the read works the menu follows it; when it fails the static `models` and
   * `modelReasoningEfforts` below are the menu. Unlike `dynamicModels`, the
   * provider never waits on the live read.
   */
  liveModels?: boolean;
  marketingModelAliases?: string[];
  /**
   * Display name for each model id. Every id in `models` needs one (a test fails
   * otherwise). Dynamic providers may list ids here that only their live catalog
   * offers, so a known id still reads cleanly.
   */
  modelLabels?: Record<string, string>;
  modelReasoningEfforts?: Record<string, string[]>;
  models: string[];
  reasoningEfforts: string[];
}

export type ProviderKind = ProviderCatalogEntry['kind'];

export const ProviderAvailability = z.object({
  checkedAt: z.string().optional(),
  defaultModel: z.string().optional(),
  kind: z.enum(['claude-code', 'codex-cli', 'kimi-cli', 'grok-cli', 'opencode-cli', 'pi', 'antigravity-cli']),
  modelCheckError: z.string().optional(),
  /**
   * The CLI's own display names. A built-in label wins over these, but for the same
   * name with a version (see providerCatalogForAvailability).
   */
  modelLabels: z.record(z.string(), z.string()).optional(),
  /**
   * Per-model reasoning effort menus. Missing or empty array means
   * the model does not support effort. When present, UI/config must not show a
   * provider-global effort control for that model.
   */
  modelReasoningEfforts: z.record(z.string(), z.array(z.string())).optional(),
  models: z.array(z.string()).optional(),
  present: z.boolean(),
});
export type ProviderAvailability = z.infer<typeof ProviderAvailability>;

export const DEFAULT_PROVIDER_KIND: ProviderCatalogEntry['kind'] = 'claude-code';
export const DEFAULT_REASONING_EFFORT = 'xhigh';
const CLAUDE_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const CLAUDE_4_6_REASONING_EFFORTS = ['low', 'medium', 'high', 'max'];
const CODEX_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
/**
 * Effort tokens a Grok model may support. This is the write-time vocabulary only:
 * whether a *specific* model actually supports an effort is decided at runtime by
 * the live ACP catalog (`session/set_model` is gated on it), never inferred here
 * from the model name. Includes `xhigh` so UI values from live ACP (e.g. grok-4.6)
 * can be saved; unadvertised efforts are still not applied at session/set_model.
 */
const GROK_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh'];
/** Effort values (`thinking`) a Kimi Code model may list; the live read gives each model's own. */
const KIMI_REASONING_EFFORTS = ['low', 'high', 'max'];
/** OpenCode variant names a model may list; the live read gives each model's own. */
const OPENCODE_REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
/**
 * Antigravity thinking levels (`thought_level` values from `agy acp`). Write-time
 * vocabulary only, like Grok's: the live ACP option decides per model.
 */
const ANTIGRAVITY_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** Write-time effort vocabulary for providers whose per-model menu is live-only. */
const LIVE_REASONING_EFFORT_VOCABULARY: Record<string, string[]> = {
  'antigravity-cli': ANTIGRAVITY_REASONING_EFFORTS,
  'grok-cli': GROK_REASONING_EFFORTS,
};
// pi thinking levels (`--thinking`). Whether a model honors a level is decided by
// pi's model catalog at runtime; unset means pi's own default for that model.
const PI_REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export const PROVIDER_CATALOG: ProviderCatalogEntry[] = [
  {
    kind: 'claude-code',
    label: 'Claude Code',
    command: 'claude',
    installHint: 'Install Claude Code so `claude --version` works.',
    models: [
      'opus',
      'sonnet',
      'haiku',
      'fable',
      'claude-opus-4-8',
      'claude-opus-4-6',
      'claude-sonnet-4-6',
    ],
    modelLabels: {
      opus: 'Opus',
      sonnet: 'Sonnet',
      haiku: 'Haiku',
      fable: 'Fable',
      'claude-opus-4-8': 'Claude Opus 4.8',
      'claude-opus-4-6': 'Claude Opus 4.6',
      'claude-sonnet-4-6': 'Claude Sonnet 4.6',
    },
    defaultModel: 'opus',
    // The `initialize` model list is the live menu; full model ids it does not list
    // still save (`--model` takes them).
    acceptsUnlistedModels: true,
    aliasModels: ['fable'],
    liveModels: true,
    modelReasoningEfforts: {
      opus: CLAUDE_REASONING_EFFORTS,
      sonnet: CLAUDE_REASONING_EFFORTS,
      // Haiku 5.5 takes effort. A CLI whose `haiku` is an older model says so in its
      // live list, which then shows no effort menu.
      haiku: CLAUDE_REASONING_EFFORTS,
      fable: CLAUDE_REASONING_EFFORTS,
      'claude-opus-4-8': CLAUDE_REASONING_EFFORTS,
      'claude-opus-4-6': CLAUDE_4_6_REASONING_EFFORTS,
      'claude-sonnet-4-6': CLAUDE_4_6_REASONING_EFFORTS,
    },
    // An id the live list offers but the list above lacks (`claude-fable-5-1[1m]`).
    reasoningEfforts: CLAUDE_REASONING_EFFORTS,
  },
  {
    kind: 'codex-cli',
    label: 'Codex',
    command: 'codex',
    installHint: 'Install Codex CLI so `codex --version` works.',
    models: [
      'gpt-6.2-astra',
      'gpt-6.2-sol',
      'gpt-6.1-terra',
      'gpt-6.1-sol',
      'gpt-6-astra',
      'gpt-6-sol',
      'gpt-6-luna',
      'gpt-5.6-sol',
      'gpt-5.6-terra',
      'gpt-5.6-luna',
      'gpt-5.5',
    ],
    modelLabels: {
      'gpt-6.2-astra': 'GPT-6.2 Astra',
      'gpt-6.2-sol': 'GPT-6.2 Sol',
      'gpt-6.1-terra': 'GPT-6.1 Terra',
      'gpt-6.1-sol': 'GPT-6.1 Sol',
      'gpt-6-astra': 'GPT-6 Astra',
      'gpt-6-sol': 'GPT-6 Sol',
      'gpt-6-luna': 'GPT-6 Luna',
      'gpt-5.6-sol': 'GPT-5.6 Sol',
      'gpt-5.6-terra': 'GPT-5.6 Terra',
      'gpt-5.6-luna': 'GPT-5.6 Luna',
      'gpt-5.5': 'GPT-5.5',
    },
    defaultModel: 'gpt-6.2-astra',
    acceptsUnlistedModels: true,
    // `codex app-server` `model/list` is the live menu; the list above is the fallback.
    liveModels: true,
    modelReasoningEfforts: {
      'gpt-6.2-astra': CODEX_REASONING_EFFORTS,
      'gpt-6.2-sol': CODEX_REASONING_EFFORTS,
      'gpt-6.1-terra': CODEX_REASONING_EFFORTS,
      'gpt-6.1-sol': CODEX_REASONING_EFFORTS,
      'gpt-6-astra': CODEX_REASONING_EFFORTS,
      'gpt-6-sol': CODEX_REASONING_EFFORTS,
      'gpt-6-luna': ['low', 'medium', 'high', 'xhigh', 'max'],
      'gpt-5.6-sol': CODEX_REASONING_EFFORTS,
      'gpt-5.6-terra': CODEX_REASONING_EFFORTS,
      'gpt-5.6-luna': ['low', 'medium', 'high', 'xhigh', 'max'],
      'gpt-5.5': ['low', 'medium', 'high', 'xhigh'],
    },
    // Effort menu for a model id the catalog doesn't list yet (acceptsUnlistedModels).
    reasoningEfforts: CODEX_REASONING_EFFORTS,
  },
  {
    kind: 'kimi-cli',
    label: 'Kimi Code',
    command: 'kimi',
    installHint: 'Install Kimi Code CLI so `kimi --version` works.',
    models: [
      'kimi-code/k3',
      'kimi-code/kimi-for-coding',
      'kimi-code/kimi-for-coding-highspeed',
    ],
    // Kimi Code CLI's own display names (the `display_name` it records for its managed
    // kimi-code models). `kimi-for-coding*` are rolling aliases; recheck
    // display_name when Kimi Code CLI updates.
    modelLabels: {
      'kimi-code/k3': 'K3',
      'kimi-code/kimi-for-coding': 'K2.7 Coding',
      'kimi-code/kimi-for-coding-highspeed': 'K2.7 Coding Highspeed',
    },
    defaultModel: 'kimi-code/kimi-for-coding',
    acceptsUnlistedModels: true,
    // `kimi provider list --json` is the live menu; the list above is the fallback.
    liveModels: true,
    modelReasoningEfforts: {
      'kimi-code/k3': ['low', 'high', 'max'],
      'kimi-code/kimi-for-coding': [],
      'kimi-code/kimi-for-coding-highspeed': [],
    },
    // Effort menu for a model id the catalog doesn't list (acceptsUnlistedModels).
    reasoningEfforts: KIMI_REASONING_EFFORTS,
  },
  {
    kind: 'grok-cli',
    label: 'Grok Build',
    command: 'grok',
    installHint: 'Install Grok Build so `grok --version` works, then sign in.',
    marketingModelAliases: ['grok-build'],
    models: [],
    defaultModel: '',
    dynamicModels: true,
    // Effort is model-scoped in Grok (supportsReasoningEffort / reasoningEfforts on
    // each ACP catalog entry). Do not expose a provider-wide menu; UI reads live
    // modelReasoningEfforts, and the runtime applies effort via session/set_model.
    reasoningEfforts: [],
  },
  {
    kind: 'opencode-cli',
    label: 'OpenCode',
    command: 'opencode',
    installHint: 'Install OpenCode so `opencode --version` works, then add a provider credential with `opencode auth login`.',
    // DeepSeek retired the V4 Flash id; OpenCode lists V4.1 Flash as `deepseek-flash`.
    models: [
      'deepseek/deepseek-v4-pro',
      'deepseek/deepseek-flash',
    ],
    // Live ids not listed here show their raw id.
    modelLabels: {
      'deepseek/deepseek-v4-pro': 'DeepSeek V4 Pro',
      'deepseek/deepseek-flash': 'DeepSeek V4.1 Flash',
    },
    defaultModel: 'deepseek/deepseek-v4-pro',
    acceptsUnlistedModels: true,
    // `opencode models --verbose` is the live menu; the list above is the fallback.
    liveModels: true,
    modelReasoningEfforts: {
      'deepseek/deepseek-v4-pro': ['high', 'max'],
      'deepseek/deepseek-flash': ['high', 'max'],
    },
    // Effort menu for a model id the catalog doesn't list (acceptsUnlistedModels).
    reasoningEfforts: OPENCODE_REASONING_EFFORTS,
  },
  {
    kind: 'pi',
    label: 'pi',
    command: 'pi',
    installHint:
      'Install pi so `pi --version` works (`npm install -g @earendil-works/pi-coding-agent`), then add a provider credential.',
    // pi addresses models as `provider/id` across every provider it bundles. The
    // menu is live: the server asks pi (`get_available_models`) which models the
    // machine-level credentials can reach, so nothing is offered that cannot run.
    models: [],
    // Ids pi's live catalog is known to offer; anything else shows its raw id.
    // The retired Flash ids keep a label for agents that saved them (OpenCode agents too).
    modelLabels: {
      'deepseek/deepseek-flash': 'DeepSeek V4.1 Flash',
      'deepseek/deepseek-v4-flash': 'DeepSeek V4.1 Flash',
      'deepseek/deepseek-v4-flash-vision-exp': 'DeepSeek V4.1 Flash',
    },
    defaultModel: '',
    dynamicModels: true,
    // pi's thinking levels are provider-wide; models without reasoning ignore them.
    reasoningEfforts: PI_REASONING_EFFORTS,
  },
  {
    kind: 'antigravity-cli',
    label: 'Antigravity',
    command: 'agy',
    installHint:
      'Install Antigravity CLI so `agy --version` works, then run `agy` once and sign in.',
    // `agy acp` reports the models the signed-in account can use (they differ by
    // plan), so the menu is live, like Grok's.
    models: [],
    modelLabels: {
      'gemini-4-argon': 'Gemini 4 Argon',
      'gemini-3.8-flash': 'Gemini 3.8 Flash',
    },
    defaultModel: '',
    dynamicModels: true,
    // Thinking levels are model-scoped in Antigravity (the ACP `thought_level`
    // option); the UI reads live modelReasoningEfforts.
    reasoningEfforts: [],
  },
];

export function providerCatalog(): ProviderCatalogEntry[] {
  return PROVIDER_CATALOG.map((entry) => {
    const copy: ProviderCatalogEntry = {
      ...entry,
      models: [...entry.models],
      reasoningEfforts: [...entry.reasoningEfforts],
    };
    if (entry.marketingModelAliases) {
      copy.marketingModelAliases = [...entry.marketingModelAliases];
    }
    if (entry.aliasModels) {
      copy.aliasModels = [...entry.aliasModels];
    }
    if (entry.modelLabels) {
      copy.modelLabels = { ...entry.modelLabels };
    }
    if (entry.modelReasoningEfforts) {
      copy.modelReasoningEfforts = Object.fromEntries(
        Object.entries(entry.modelReasoningEfforts).map(([model, efforts]) => [
          model,
          [...efforts],
        ]),
      );
    }
    return copy;
  });
}

/** Catalog display name for a model id, or undefined when no provider names it. */
export function catalogModelLabel(model: string): string | undefined {
  for (const entry of PROVIDER_CATALOG) {
    // Own keys only: a model id like `constructor` is not a label.
    const label = entry.modelLabels && Object.hasOwn(entry.modelLabels, model) ? entry.modelLabels[model] : undefined;
    if (label) return label;
  }
  return undefined;
}

export function providerCatalogEntry(kind: string): ProviderCatalogEntry | undefined {
  return PROVIDER_CATALOG.find((entry) => entry.kind === kind);
}

export function providerSupportsFastMode(
  kind: string,
): kind is 'claude-code' | 'codex-cli' {
  return kind === 'claude-code' || kind === 'codex-cli';
}

/** Providers whose effort menu per model comes only from the live catalog. */
export function providerHasLiveReasoningEfforts(kind: string): boolean {
  return Object.hasOwn(LIVE_REASONING_EFFORT_VOCABULARY, kind);
}

export function defaultModelForProvider(kind: string): string | undefined {
  return providerCatalogEntry(kind)?.defaultModel || undefined;
}

export function isSupportedProviderKind(kind: string): boolean {
  return providerCatalogEntry(kind) !== undefined;
}

export function isSupportedProviderModel(kind: string, model: string): boolean {
  const entry = providerCatalogEntry(kind);
  if (!entry) return false;
  if (!entry.dynamicModels && !entry.acceptsUnlistedModels) return entry.models.includes(model);
  const normalized = model.trim();
  return normalized.length > 0 && !entry.marketingModelAliases?.includes(normalized);
}

export type ReasoningEffortAvailability = {
  modelReasoningEfforts?: Record<string, string[]>;
} | null | undefined;

/**
 * Whether `effort` is a valid token to store for this provider.
 *
 * Grok and Antigravity: when live ACP availability is present **and** includes
 * this model, the per-model menu is authoritative (empty menu ⇒ no effort may be
 * stored). When live data is absent (offline / probe failed / model not in
 * snapshot), fall back to the provider write vocabulary so saves are not
 * blocked. The runtime still applies an effort only when the live catalog
 * advertises it for the session's model.
 */
export function isSupportedReasoningEffort(
  kind: string,
  effort: string,
  model?: string,
  availability?: ReasoningEffortAvailability,
): boolean {
  const liveVocabulary = providerHasLiveReasoningEfforts(kind)
    ? LIVE_REASONING_EFFORT_VOCABULARY[kind]
    : undefined;
  if (liveVocabulary) {
    if (
      model
      && availability?.modelReasoningEfforts
      && Object.prototype.hasOwnProperty.call(availability.modelReasoningEfforts, model)
    ) {
      return (availability.modelReasoningEfforts[model] ?? []).includes(effort);
    }
    return liveVocabulary.includes(effort);
  }
  return reasoningEffortsForModel(kind, model, availability).includes(effort);
}

/**
 * Effort menu to show for the selected model. Static providers use their catalog's
 * exact model menu. Grok and Antigravity are live-only: the ACP catalog
 * (`modelReasoningEfforts`) is the single authority, so absent that data the menu
 * is empty rather than guessed. A `liveModels` provider shows the live menu for a
 * model the live read covers, kept to the efforts the static catalog accepts for
 * that model, so the menu never offers an effort a save would reject.
 */
export function reasoningEffortsForModel(
  kind: string,
  model: string | undefined,
  availability?: { modelReasoningEfforts?: Record<string, string[]> } | null,
): string[] {
  if (providerHasLiveReasoningEfforts(kind)) {
    if (model && availability?.modelReasoningEfforts && Object.hasOwn(availability.modelReasoningEfforts, model)) {
      return [...(availability.modelReasoningEfforts[model] ?? [])];
    }
    return [];
  }
  const entry = providerCatalogEntry(kind);
  if (!entry) return [];
  // Own keys only: a live id like `constructor` must not find an inherited member.
  const accepted = model && entry.modelReasoningEfforts && Object.hasOwn(entry.modelReasoningEfforts, model)
    ? [...(entry.modelReasoningEfforts[model] ?? [])]
    : [...entry.reasoningEfforts];
  const live = entry.liveModels && model ? availability?.modelReasoningEfforts : undefined;
  if (live && model && Object.hasOwn(live, model)) {
    return (live[model] ?? []).filter((effort) => accepted.includes(effort));
  }
  return accepted;
}

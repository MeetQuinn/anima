import type { AgentConfig } from '@shared/agent-config';

/**
 * The agent's own app in the Feishu console, on the tenant's side of
 * Feishu/Lark. The visible label always says Feishu, whichever it opens.
 */
export function feishuConsoleUrl(feishu: AgentConfig['feishu'] | undefined): string | undefined {
  const appId = feishu?.appId?.trim();
  if (!appId) return undefined;
  const host = feishu?.ownerTenantBrand === 'lark' ? 'open.larksuite.com' : 'open.feishu.cn';
  return `https://${host}/app/${encodeURIComponent(appId)}`;
}

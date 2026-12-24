import { readdir } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

import { AgentRegistryStore, AgentStore } from '../storage/schema/agent.store.js';
import { isAsideFolder } from './documents.js';
import { expandHome } from './kb.helper.js';

/**
 * The folders under a root that are agents' own: every agent's home, and a
 * folder made up mostly of homes. Known from the agents themselves, so it holds
 * wherever a team keeps them and whatever the folder is called.
 */
export async function agentFolders(root: string): Promise<Set<string>> {
  const ids = await new AgentRegistryStore().listIds();
  const homes = new Set<string>();
  await Promise.all(ids.map(async (id) => {
    const home = await new AgentStore(id).read().then((agent) => agent.homePath, () => undefined);
    const path = home && resolve(expandHome(home));
    if (path && path.startsWith(root + sep)) homes.add(path);
  }));
  const folders = new Set(homes);
  for (const parent of new Set([...homes].map((home) => dirname(home)))) {
    if (parent === root) continue;
    const inside = (await readdir(parent, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory() && !isAsideFolder(entry.name))
      .map((entry) => resolve(parent, entry.name));
    if (inside.filter((path) => homes.has(path)).length > inside.length / 2) folders.add(parent);
  }
  return folders;
}

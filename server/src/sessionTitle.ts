import type { HookProvider } from '../../core/src/provider.js';
import type { AgentStateStore } from './agentStateStore.js';
import type { AgentState } from './types.js';

/**
 * The title of an agent's session, as the CLI shows it — what names its
 * character. Read from the transcript by the provider, so a rename keeps
 * winning over titles generated after it.
 */
function readSessionTitle(
  agentId: number,
  agent: AgentState,
  agents: AgentStateStore,
  provider?: HookProvider | null,
): void {
  if (!agent.jsonlFile) return;
  const title = provider?.sessionTitle?.(agent.jsonlFile);
  if (!title || title === agent.title) return;
  agent.title = title;
  agents.broadcast({ type: 'agentTitleChanged', id: agentId, title });
}

/** Name an agent adopted or restored mid-session, whose title is behind it. */
export function seedSessionTitle(
  agentId: number,
  agents: AgentStateStore,
  provider?: HookProvider | null,
): void {
  const agent = agents.get(agentId);
  if (!agent || agent.title) return;
  readSessionTitle(agentId, agent, agents, provider);
}

/** Fold one freshly-read transcript record into the agent's title. */
export function updateSessionTitle(
  agentId: number,
  agent: AgentState,
  agents: AgentStateStore,
  record: unknown,
  provider?: HookProvider | null,
): void {
  if (!provider?.isTitleRecord?.(record)) return;
  readSessionTitle(agentId, agent, agents, provider);
}

/** The agent runs another session now: the old one's title goes with it. */
export function clearSessionTitle(agentId: number, agents: AgentStateStore): void {
  const agent = agents.get(agentId);
  if (!agent?.title) return;
  agent.title = undefined;
  agents.broadcast({ type: 'agentTitleChanged', id: agentId });
}

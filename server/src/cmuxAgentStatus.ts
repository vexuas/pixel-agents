import { execFile } from 'child_process';

import { isRecord } from '../../core/src/isRecord.js';
import type { AgentRuntime } from './agentRuntime.js';
import type { AgentStateStore } from './agentStateStore.js';
import {
  CMUX_EVENTS_GRACE_MS,
  CMUX_EVENTS_TIMEOUT_S,
  CMUX_LIST_TIMEOUT_MS,
  CMUX_MAX_OUTPUT_BYTES,
  CMUX_MIN_INTERVAL_MS,
  CMUX_RETRY_MAX_MS,
  CMUX_RETRY_MS,
  CMUX_SETTLE_MS,
} from './constants.js';
import { hasInlineTeammates } from './teamUtils.js';
import { cancelPermissionTimer } from './timerManager.js';
import type { AgentState } from './types.js';

/**
 * Corrects each agent's waiting and finished state from cmux's own record of
 * the session (`--cmux`). The office's hooks still drive everything; they miss
 * some news, like a permission being approved, which cmux has.
 *
 * A status is acted on only when the office disagrees with it AND cmux recorded
 * it after the office's state last changed, so a reading taken before a hook
 * landed never undoes what the hook said.
 *
 * The agent list carries reply text: nothing read from cmux is ever logged.
 */

export type CmuxRun = (args: string[], signal: AbortSignal, timeoutMs: number) => Promise<string>;

export interface CmuxAgentStatusOptions {
  /** Path of the cmux CLI (`CMUX_TUI_CLI`). */
  cli: string;
  store: AgentStateStore;
  runtime: Pick<AgentRuntime, 'endAgentTurn' | 'permissionTimers'>;
  /** Runs the CLI; tests stand a fake cmux in here. */
  run?: CmuxRun;
}

/** What the sync reads of an agent list row. */
interface CmuxRow {
  status: string;
  /** When cmux recorded the status, ms since epoch. */
  since: number;
}

/** The office's waiting and turn state of an agent, as one comparable value. */
function officeState(agent: AgentState): string {
  return `${agent.permissionSent}|${agent.turnStatus}|${agent.awaitingAnswer === true}`;
}

/** An agent nothing has been reported on yet. */
const UNREPORTED_STATE = 'false|waiting for input|false';

function runCli(cli: string): CmuxRun {
  return (args, signal, timeoutMs) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        cli,
        args,
        { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: CMUX_MAX_OUTPUT_BYTES },
        (error, stdout) => {
          signal.removeEventListener('abort', kill);
          if (error) reject(new Error('cmux call failed'));
          else resolve(stdout);
        },
      );
      // Not execFile's `signal`, which sends SIGTERM: a waiting CLI ignores it.
      const kill = () => void child.kill('SIGKILL');
      signal.addEventListener('abort', kill);
    });
}

/** The cursor to wait from next. */
function parseCursor(output: string): string {
  const response: unknown = JSON.parse(output);
  if (!isRecord(response) || typeof response.next_after !== 'string') {
    throw new Error('unexpected events response');
  }
  return response.next_after;
}

/** Each Claude session's newest row. */
function parseRows(output: string): Map<string, CmuxRow> {
  const list: unknown = JSON.parse(output);
  if (!Array.isArray(list)) throw new Error('unexpected agent list');
  const rows = new Map<string, CmuxRow>();
  for (const entry of list as unknown[]) {
    if (!isRecord(entry) || !isRecord(entry.extra)) continue;
    const session = entry.extra.agent_session_id;
    const since = Number(entry.updated_at_ms);
    if (typeof session !== 'string' || typeof entry.status !== 'string' || !since) continue;
    if (since <= (rows.get(session)?.since ?? 0)) continue;
    rows.set(session, { status: entry.status, since });
  }
  return rows;
}

export function startCmuxAgentStatus({
  cli,
  store,
  runtime,
  run = runCli(cli),
}: CmuxAgentStatusOptions): { stop(): void } {
  const stopped = new AbortController();
  const { signal } = stopped;

  // When each agent's office state last changed, noticed from what the office
  // is told: every change to it is broadcast.
  const known = new Map<number, string>();
  const changedAt = new Map<number, number>();
  for (const [id, agent] of store) known.set(id, officeState(agent));
  const onBroadcast = (message: Record<string, unknown>) => {
    const id = message.id;
    if (typeof id !== 'number') return;
    const agent = store.get(id);
    if (!agent) return;
    const state = officeState(agent);
    if (state === (known.get(id) ?? UNREPORTED_STATE)) return;
    known.set(id, state);
    changedAt.set(id, Date.now());
  };
  const onRemoved = (id: number) => {
    known.delete(id);
    changedAt.delete(id);
  };
  store.on('broadcast', onBroadcast);
  store.on('agentRemoved', onRemoved);

  /** What would bring the office in line with `status`; nothing when it agrees. */
  function correction(id: number, agent: AgentState, status: string): (() => void) | undefined {
    switch (status) {
      case 'working': {
        const idle = agent.turnStatus !== 'active';
        if (!agent.permissionSent && !idle) return undefined;
        return () => {
          if (agent.permissionSent) {
            agent.permissionSent = false;
            cancelPermissionTimer(id, runtime.permissionTimers);
            store.broadcast({ type: 'agentToolPermissionClear', id });
          }
          if (idle) store.setAgentStatus(id, { active: true });
        };
      }
      case 'blocked':
        // A lead's permission requests are its teammates' (the hooks route
        // them); a session-wide status can't say whose.
        if (agent.permissionSent || agent.awaitingAnswer || hasInlineTeammates(id, store)) {
          return undefined;
        }
        return () => {
          cancelPermissionTimer(id, runtime.permissionTimers);
          agent.permissionSent = true;
          store.broadcast({ type: 'agentToolPermission', id });
        };
      case 'idle':
      case 'done':
        if (agent.turnStatus !== 'active' && !agent.permissionSent && !agent.awaitingAnswer) {
          return undefined;
        }
        return () => runtime.endAgentTurn(id);
      default:
        return undefined;
    }
  }

  /** Apply the rows; returns how long until one too fresh to act on can be. */
  function reconcile(rows: Map<string, CmuxRow>): number {
    let wait = 0;
    for (const [id, agent] of store) {
      // A teammate on its lead's session has no row of its own.
      const lead = agent.leadAgentId === undefined ? undefined : store.get(agent.leadAgentId);
      if (lead?.sessionId === agent.sessionId) continue;
      const row = rows.get(agent.sessionId);
      if (!row || row.since <= (changedAt.get(id) ?? 0)) continue;
      const correct = correction(id, agent, row.status);
      if (!correct) continue;
      const age = Date.now() - row.since;
      if (age < CMUX_SETTLE_MS) {
        wait = Math.max(wait, Math.min(CMUX_SETTLE_MS - age, CMUX_SETTLE_MS));
        continue;
      }
      correct();
      // The office is as of the row now, not as of our catching up with it.
      changedAt.set(id, row.since);
    }
    return wait;
  }

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, ms));
      signal.addEventListener('abort', done);
    });

  /** Wait for cmux to report a change, or for long enough to look anyway.
   *  With no cursor yet, only long enough to be given one. */
  async function waitForChange(cursor: string | undefined): Promise<string> {
    const seconds = cursor === undefined ? 1 : CMUX_EVENTS_TIMEOUT_S;
    const output = await run(
      [
        'agents',
        'events',
        '--kind',
        'agent',
        ...(cursor === undefined ? [] : ['--after', cursor]),
        '--timeout',
        String(seconds),
        '--json',
      ],
      signal,
      seconds * 1000 + CMUX_EVENTS_GRACE_MS,
    );
    return parseCursor(output);
  }

  async function follow(): Promise<void> {
    let cursor: string | undefined;
    let failures = 0;
    while (!signal.aborted) {
      const started = Date.now();
      try {
        cursor = await waitForChange(cursor);
        let wait = 0;
        do {
          const output = await run(['--json', 'agent', 'list'], signal, CMUX_LIST_TIMEOUT_MS);
          if (signal.aborted) return;
          wait = reconcile(parseRows(output));
          if (wait > 0) await sleep(wait);
        } while (wait > 0 && !signal.aborted);
        failures = 0;
        await sleep(CMUX_MIN_INTERVAL_MS - (Date.now() - started));
      } catch {
        if (signal.aborted) return;
        if (failures === 0) {
          console.warn('[Pixel Agents] cmux sync: no usable answer from cmux, retrying.');
        }
        // A restarted cmux refuses the old cursor: start over.
        cursor = undefined;
        await sleep(Math.min(CMUX_RETRY_MS * 2 ** failures, CMUX_RETRY_MAX_MS));
        failures++;
      }
    }
  }

  void follow();

  return {
    stop: () => {
      stopped.abort();
      store.off('broadcast', onBroadcast);
      store.off('agentRemoved', onRemoved);
    },
  };
}

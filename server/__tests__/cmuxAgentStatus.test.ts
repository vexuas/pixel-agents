import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentRuntime } from '../src/agentRuntime.js';
import { createAgentState } from '../src/agentState.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { type CmuxRun, startCmuxAgentStatus } from '../src/cmuxAgentStatus.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import { removeTempDir } from './helpers/removeTempDir.js';

const SESSION = 'cmux-session';
const WAIT = { timeout: 5_000 };

/** cmux as the office sees it: an agent list, and an events call that answers
 *  when something changes. */
function fakeCmux() {
  let rows: unknown[] = [];
  let wake: (() => void) | undefined;
  let changed = false;
  let cursor = 0;
  const cmux = {
    lists: 0,
    cursors: [] as Array<string | undefined>,
    failures: 0,
    /** cmux records a status; unless `fresh`, long enough ago to be acted on.
     *  `recordedAt`: when it did, if not now. */
    report(status: string, sessionId = SESSION, { fresh = false, recordedAt = 0 } = {}) {
      vi.advanceTimersByTime(5_000);
      const since = recordedAt || Date.now();
      rows = [{ status, updated_at_ms: String(since), extra: { agent_session_id: sessionId } }];
      if (!fresh) vi.advanceTimersByTime(5_000);
      cmux.wake();
    },
    /** Like a cursor: a change made between two waits ends the next one. */
    wake() {
      changed = true;
      wake?.();
    },
    run: (async (args, signal) => {
      if (cmux.failures > 0) {
        cmux.failures--;
        throw new Error('cmux is not answering');
      }
      if (args.includes('list')) {
        cmux.lists++;
        return JSON.stringify(rows);
      }
      const after = args.indexOf('--after');
      cmux.cursors.push(after === -1 ? undefined : args[after + 1]);
      if (after !== -1) {
        if (!changed) {
          await new Promise<void>((resolve) => {
            wake = resolve;
            signal.addEventListener('abort', () => resolve());
          });
        }
        changed = false;
      }
      return JSON.stringify({ events: [], next_after: `cursor-${++cursor}` });
    }) satisfies CmuxRun,
  };
  return cmux;
}

describe('cmux status sync', () => {
  let store: AgentStateStore;
  let runtime: AgentRuntime;
  let cmux: ReturnType<typeof fakeCmux>;
  let sync: { stop(): void };
  let sent: Array<Record<string, unknown>>;

  const types = () => sent.map((m) => m.type);
  const agent = () => store.get(1)!;
  const hook = (name: string, extra: Record<string, unknown> = {}) =>
    runtime.handleHookEvent('claude', { session_id: SESSION, hook_event_name: name, ...extra });
  const startTool = () => hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } });
  /** Every read so far has been acted on: the sync is waiting for the next event. */
  const settled = async () => {
    const reads = cmux.lists;
    await vi.waitFor(() => {
      cmux.wake();
      expect(cmux.lists).toBeGreaterThan(reads + 1);
    }, WAIT);
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider);
    store.set(
      1,
      createAgentState({
        id: 1,
        sessionId: SESSION,
        isExternal: true,
        projectDir: '/test',
        jsonlFile: '/test/cmux-session.jsonl',
      }),
    );
    runtime.registerAgent(SESSION, 1);
    sent = [];
    store.on('broadcast', (message) => sent.push(message as Record<string, unknown>));
    cmux = fakeCmux();
    sync = startCmuxAgentStatus({ cli: 'cmux', store, runtime, run: cmux.run });
  });

  afterEach(() => {
    sync.stop();
    runtime.dispose();
    vi.useRealTimers();
  });

  it('clears the waiting bubble once cmux says the permission was answered', async () => {
    startTool();
    hook('PermissionRequest');

    cmux.report('working');

    await vi.waitFor(() => expect(types()).toContain('agentToolPermissionClear'), WAIT);
    expect(agent().permissionSent).toBe(false);
  });

  it('marks an agent active when cmux says it is working', async () => {
    cmux.report('working');

    await vi.waitFor(() => expect(agent().turnStatus).toBe('active'), WAIT);
  });

  it('raises the waiting bubble when cmux says the agent is blocked', async () => {
    startTool();

    cmux.report('blocked');

    await vi.waitFor(() => expect(types()).toContain('agentToolPermission'), WAIT);
    expect(agent().permissionSent).toBe(true);
  });

  it.each(['idle', 'done'])('ends the turn when cmux says %s', async (status) => {
    startTool();

    cmux.report(status);

    await vi.waitFor(() => expect(agent().turnStatus).toBe('done'), WAIT);
  });

  it('says nothing again for a repeated status', async () => {
    startTool();
    cmux.report('blocked');
    await vi.waitFor(() => expect(types()).toContain('agentToolPermission'), WAIT);
    sent = [];

    cmux.report('blocked');
    await settled();

    expect(sent).toEqual([]);
  });

  it('keeps a bubble raised after the status cmux reports', async () => {
    startTool();
    cmux.report('working');
    await settled();
    vi.advanceTimersByTime(1_000);

    hook('PermissionRequest');
    await settled();

    expect(agent().permissionSent).toBe(true);
  });

  it('keeps a turn ended after the status cmux reports', async () => {
    cmux.report('working');
    await vi.waitFor(() => expect(agent().turnStatus).toBe('active'), WAIT);
    vi.advanceTimersByTime(1_000);

    hook('Stop');
    await settled();

    expect(agent().turnStatus).toBe('done');
  });

  it('lets the hook telling the same news go first', async () => {
    startTool();
    sent = [];
    const reads = cmux.lists;
    cmux.report('done', SESSION, { fresh: true });
    await vi.waitFor(() => expect(cmux.lists).toBeGreaterThan(reads), WAIT);

    hook('Stop');
    vi.advanceTimersByTime(5_000);
    await settled();

    expect(sent.filter((m) => m.type === 'agentStatus')).toHaveLength(1);
  });

  it('follows a status cmux recorded while the one before it was settling', async () => {
    cmux.report('working');
    await vi.waitFor(() => expect(agent().turnStatus).toBe('active'), WAIT);

    cmux.report('done', SESSION, { recordedAt: Date.now() - 3_000 });

    await vi.waitFor(() => expect(agent().turnStatus).toBe('done'), WAIT);
  });

  it.each(['ended', 'unknown'])('leaves an agent alone when cmux says %s', async (status) => {
    startTool();
    sent = [];

    cmux.report(status);
    await settled();

    expect(sent).toEqual([]);
  });

  it('leaves an agent cmux does not list alone', async () => {
    startTool();
    sent = [];

    cmux.report('idle', 'another-session');
    await settled();

    expect(sent).toEqual([]);
  });

  it('leaves a teammate sharing the session alone', async () => {
    store.set(
      2,
      createAgentState({
        id: 2,
        sessionId: SESSION,
        isExternal: true,
        projectDir: '/test',
        jsonlFile: '/test/cmux-session.jsonl',
        leadAgentId: 1,
      }),
    );

    cmux.report('blocked');
    await settled();

    expect(store.get(2)!.permissionSent).toBe(false);
    expect(agent().permissionSent).toBe(false);
  });

  it('carries on after cmux stops answering, with a fresh cursor', async () => {
    await vi.waitFor(() => expect(cmux.cursors).toContain('cursor-1'), WAIT);
    cmux.cursors = [];
    cmux.failures = 1;

    cmux.wake();
    await vi.waitFor(() => expect(cmux.cursors).toContain(undefined), WAIT);
    cmux.report('working');

    await vi.waitFor(() => expect(agent().turnStatus).toBe('active'), WAIT);
  });
});

describe.skipIf(process.platform === 'win32')('cmux status sync, the CLI process', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-agents-cmux-'));
  });

  afterEach(() => removeTempDir(dir));

  it('is killed when the sync stops, even one that ignores SIGTERM', async () => {
    const cli = path.join(dir, 'cmux');
    const pidFile = path.join(dir, 'pid');
    fs.writeFileSync(cli, `#!/bin/sh\ntrap '' TERM\necho $$ > "${pidFile}"\nexec sleep 30\n`, {
      mode: 0o755,
    });
    const store = new AgentStateStore();
    const runtime = new AgentRuntime(store, claudeProvider);
    const sync = startCmuxAgentStatus({ cli, store, runtime });
    const pid = await vi.waitFor(() => {
      const written = Number(fs.readFileSync(pidFile, 'utf8'));
      expect(written).toBeGreaterThan(0);
      return written;
    }, WAIT);

    sync.stop();

    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), WAIT);
    runtime.dispose();
  });
});

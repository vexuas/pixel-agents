import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resendAgentActivity } from '../src/agentActivityResend.js';
import { createAgentState } from '../src/agentState.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { DismissalTracker } from '../src/dismissalTracker.js';
import { reassignAgentToFile, setDismissalTracker, startFileWatching } from '../src/fileWatcher.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import { processTranscriptLine, setHookProvider } from '../src/transcriptParser.js';
import { removeTempDir } from './helpers/removeTempDir.js';

const aiTitle = (title: string) => ({ type: 'ai-title', aiTitle: title });
const rename = (title: string) => ({ type: 'custom-title', customTitle: title });
const prompt = (text: string) => ({ type: 'last-prompt', lastPrompt: text });

describe('session titles', () => {
  let dir: string;
  let file: string;
  let agents: AgentStateStore;
  let sent: Array<Record<string, unknown>>;
  const pollingTimers = new Map<number, ReturnType<typeof setInterval>>();

  const titles = () => sent.filter((m) => m.type === 'agentTitleChanged');
  const write = (...records: object[]) =>
    fs.appendFileSync(file, records.map((r) => JSON.stringify(r) + '\n').join(''));
  /** A record arriving while the agent is watched: in the file, then read. */
  const arrive = (record: object) => {
    write(record);
    processTranscriptLine(1, JSON.stringify(record), agents, new Map(), new Map());
  };
  const watch = () =>
    startFileWatching(1, file, agents, new Map(), pollingTimers, new Map(), new Map());

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-agents-title-'));
    file = path.join(dir, 'session.jsonl');
    fs.writeFileSync(file, '');
    setHookProvider(claudeProvider);
    setDismissalTracker(new DismissalTracker());
    agents = new AgentStateStore();
    agents.set(
      1,
      createAgentState({
        id: 1,
        sessionId: 'session',
        isExternal: true,
        projectDir: dir,
        jsonlFile: file,
      }),
    );
    sent = [];
    agents.on('broadcast', (message) => sent.push(message as Record<string, unknown>));
  });

  afterEach(() => {
    for (const timer of pollingTimers.values()) clearInterval(timer);
    pollingTimers.clear();
    removeTempDir(dir);
  });

  it('names an agent whose title arrives late', () => {
    arrive(aiTitle('Refactor the parser'));

    expect(titles()).toEqual([{ type: 'agentTitleChanged', id: 1, title: 'Refactor the parser' }]);
  });

  it('keeps a rename over a newer generated title', () => {
    arrive(aiTitle('Refactor the parser'));
    arrive(rename('Parser work'));
    arrive(aiTitle('Refactor the lexer'));

    expect(titles().map((m) => m.title)).toEqual(['Refactor the parser', 'Parser work']);
  });

  it('names an agent that was already running', () => {
    write(aiTitle('Refactor the parser'));

    watch();

    expect(titles().map((m) => m.title)).toEqual(['Refactor the parser']);
  });

  it('tells a reloaded page the title', () => {
    arrive(aiTitle('Refactor the parser'));
    const replayed: Array<Record<string, unknown>> = [];

    resendAgentActivity((message) => replayed.push(message), agents);

    expect(replayed).toContainEqual({
      type: 'agentTitleChanged',
      id: 1,
      title: 'Refactor the parser',
    });
  });

  it('drops the title on /clear', () => {
    arrive(aiTitle('Refactor the parser'));
    const cleared = path.join(dir, 'cleared.jsonl');
    fs.writeFileSync(cleared, '');

    reassignAgentToFile(
      1,
      cleared,
      agents,
      new Map(),
      pollingTimers,
      new Map(),
      new Map(),
      () => {},
    );

    expect(titles().at(-1)).toEqual({ type: 'agentTitleChanged', id: 1 });
  });

  it('leaves a session with only a prompt unnamed', () => {
    write(prompt('fix the tests'));

    watch();
    arrive(prompt('and the lint'));

    expect(titles()).toEqual([]);
  });
});

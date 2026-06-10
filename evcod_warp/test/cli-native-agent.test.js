import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runNativeAgent } from '../src/cli.js';
import { encodeProjectPath } from '../src/native-agent.js';

test('native CLI startup binds and subscribes before late transcript discovery', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-cli-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-cli-native-project-'));
  const transcriptDir = join(homeDir, '.claude', 'projects', encodeProjectPath(projectPath));
  const transcriptPath = join(transcriptDir, 'cli-session.jsonl');
  const calls = [];
  const logs = [];
  let proc;
  const originalError = console.error;

  class FakeProcess extends EventEmitter {
    killed = false;
    kill() {
      this.killed = true;
    }
  }

  const core = {
    async bindSession(input) {
      calls.push(['bindSession', input]);
      return { id: 'session-1', ...input };
    },
    subscribe() {
      calls.push(['subscribe']);
      return { readyState: 1, addEventListener() {}, close() {} };
    },
    async listMessages() {
      calls.push(['listMessages']);
      return [{ id: 'user-1', role: 'user', turnId: 'turn-1', content: 'from web', source: 'web' }];
    },
    async acquireLock(sessionId, owner, turnId) {
      calls.push(['acquireLock', sessionId, owner, turnId]);
      return { id: sessionId, lockOwner: owner, lockTurnId: turnId };
    },
    async releaseLock(sessionId, owner, status) {
      calls.push(['releaseLock', sessionId, owner, status]);
      return { id: sessionId, status };
    },
    async inputPane(paneId, data) {
      calls.push(['inputPane', paneId, data]);
    },
    async createAgentMessage(conversationId, message) {
      calls.push(['createAgentMessage', conversationId, message]);
      if (message.content === 'late cli answer') setTimeout(() => proc.emit('exit', 0), 10);
      return { id: `message-${calls.length}`, ...message };
    },
    async completeTurn(conversationId, turnId, status) {
      calls.push(['completeTurn', conversationId, turnId, status]);
    },
    close() {},
  };

  console.error = (...args) => {
    logs.push(args.map(String).join(' '));
  };

  try {
    const run = runNativeAgent(core, 'claude', {
      conversationId: 'conversation-1',
      paneId: 'pane-1',
      projectPath,
      homeDir,
      env: {
        EVCOD_NATIVE_INPUT_READY_DELAY_MS: '0',
        EVCOD_NATIVE_DISCOVERY_POLL_MS: '5',
        EVCOD_NATIVE_MIRROR_POLL_MS: '5',
      },
      spawnImpl(command, args, options) {
        calls.push(['spawn', command, args, options.cwd]);
        proc = new FakeProcess();
        setTimeout(async () => {
          await mkdir(transcriptDir, { recursive: true });
          await writeFile(
            transcriptPath,
            [
              JSON.stringify({ type: 'user', uuid: 'user-1', message: { role: 'user', content: 'from web' } }),
              JSON.stringify({ type: 'assistant', uuid: 'assistant-1', message: { content: [{ type: 'text', text: 'late cli answer' }] } }),
              JSON.stringify({ type: 'result', uuid: 'result-1', usage: { input_tokens: 1, output_tokens: 2 } }),
              '',
            ].join('\n'),
            'utf8',
          );
        }, 20);
        return proc;
      },
    });

    await Promise.race([
      run,
      new Promise((_, reject) => setTimeout(() => reject(new Error('runNativeAgent did not finish')), 1000)),
    ]);
  } finally {
    console.error = originalError;
  }

  const bindIndex = calls.findIndex((call) => call[0] === 'bindSession');
  const spawnIndex = calls.findIndex((call) => call[0] === 'spawn');
  const subscribeIndex = calls.findIndex((call) => call[0] === 'subscribe');
  const listIndex = calls.findIndex((call) => call[0] === 'listMessages');
  const inputIndex = calls.findIndex((call) => call[0] === 'inputPane');
  const agentIndex = calls.findIndex((call) => call[0] === 'createAgentMessage' && call[2].content === 'late cli answer');

  assert(bindIndex >= 0);
  assert(spawnIndex > bindIndex);
  assert(subscribeIndex > spawnIndex);
  assert(listIndex > subscribeIndex);
  assert(inputIndex > listIndex);
  assert(agentIndex > inputIndex);
  assert.deepEqual(calls.find((call) => call[0] === 'inputPane'), ['inputPane', 'pane-1', 'from web\r']);
  assert(calls.some((call) => call[0] === 'completeTurn' && call[2] === 'turn-1' && call[3] === 'completed'));
  assert(calls.some((call) => call[0] === 'releaseLock' && call[2] === 'web' && call[3] === 'idle'));
  assert(logs.some((line) => line.includes('transcript: discovering')));
});

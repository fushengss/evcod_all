import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { NativeAgentController, encodeProjectPath, getAgentConfig } from '../src/native-agent.js';

test('encodes project paths using Claude transcript directory rules', () => {
  assert.equal(encodeProjectPath('C:\\sam5440files\\code\\evcod_all\\evcod\\.tmp\\test'), 'C--sam5440files-code-evcod-all-evcod--tmp-test');
});

test('resolves native agent transcript locations and parsers', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = resolve('evcod_warp');
  await mkdir(join(homeDir, '.gemini'), { recursive: true });
  await writeFile(join(homeDir, '.gemini', 'projects.json'), JSON.stringify({ projects: { [projectPath.toLowerCase()]: 'mapped-project' } }), 'utf8');

  const claude = getAgentConfig('claude', projectPath, { homeDir });
  assert.equal(claude.transcriptFormat, 'jsonl');
  assert(claude.searchRoots[0].dir.includes(join('.claude', 'projects')));

  const codex = getAgentConfig('codex', projectPath, { homeDir });
  assert.equal(codex.searchRoots[0].recursive, true);
  assert.deepEqual(codex.extensions, ['.jsonl']);

  const gemini = getAgentConfig('gemini', projectPath, { homeDir });
  assert.equal(gemini.transcriptFormat, 'json');
  assert(gemini.searchRoots.some((root) => root.dir.includes(join('.gemini', 'tmp', 'mapped-project', 'chats'))));

  const qwen = getAgentConfig('qwen', projectPath, { homeDir });
  assert(qwen.searchRoots[0].dir.endsWith(join(encodeProjectPath(projectPath), 'chats')));
});

test('discovers a new transcript, mirrors messages, and completes pending turn', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
  const transcriptDir = join(homeDir, '.claude', 'projects', encodeProjectPath(projectPath));
  const transcriptPath = join(transcriptDir, 'session.jsonl');
  const calls = [];
  let relayHandler;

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
    async listMessages() {
      return [{ id: 'user-1', role: 'user', turnId: 'turn-1', content: 'create hello.txt', source: 'web' }];
    },
    async acquireLock(sessionId, owner, turnId) {
      calls.push(['acquireLock', sessionId, owner, turnId]);
      return { id: sessionId, lockOwner: owner, lockTurnId: turnId };
    },
    async releaseLock(sessionId, owner, status) {
      calls.push(['releaseLock', sessionId, owner, status]);
      return { id: sessionId, status };
    },
    async completeTurn(conversationId, turnId, status) {
      calls.push(['completeTurn', conversationId, turnId, status]);
    },
    async inputPane(paneId, data) {
      calls.push(['inputPane', paneId, data]);
    },
    async createAgentMessage(conversationId, message) {
      calls.push(['createAgentMessage', conversationId, message]);
      return { id: `message-${calls.length}`, ...message };
    },
    subscribe(handler) {
      relayHandler = handler;
      return { readyState: 1, addEventListener() {}, close() {} };
    },
    close() {},
  };

  const controller = new NativeAgentController({
    core,
    conversationId: 'conversation-1',
    paneId: 'pane-1',
    agentType: 'claude',
    projectPath,
    homeDir,
    spawnImpl() {
      const proc = new FakeProcess();
      setTimeout(() => {
        mkdir(transcriptDir, { recursive: true }).then(() => writeFile(transcriptPath, '', 'utf8'));
      }, 10);
      return proc;
    },
  });

  const started = await controller.start();
  assert.equal(started.transcriptPath, transcriptPath);
  assert(existsSync(transcriptPath));

  await controller.catchUpPending();
  assert.deepEqual(calls.find((call) => call[0] === 'inputPane'), ['inputPane', 'pane-1', 'create hello.txt\n']);

  await writeFile(
    transcriptPath,
    [
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tool-1', name: 'Write', input: { file_path: 'hello.txt' } }] } }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'created' }] } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Created hello.txt' }] } }),
      JSON.stringify({ type: 'result', uuid: 'result-1', usage: { input_tokens: 1, output_tokens: 2 } }),
      '',
    ].join('\n'),
    'utf8',
  );
  await controller.syncOnce();

  const agentMessages = calls.filter((call) => call[0] === 'createAgentMessage').map((call) => call[2]);
  assert.deepEqual(agentMessages.map((message) => message.kind), ['tool_call', 'tool_result', 'text', 'usage']);
  assert(agentMessages.every((message) => message.turnId === 'turn-1'));
  assert(calls.some((call) => call[0] === 'completeTurn' && call[2] === 'turn-1' && call[3] === 'completed'));
  assert(calls.some((call) => call[0] === 'releaseLock' && call[3] === 'idle'));

  controller.subscribe();
  relayHandler({
    type: 'event',
    event: 'turn.requested',
    payload: { conversationId: 'conversation-1', turnId: 'turn-2', source: 'web', message: { content: 'second', source: 'web' } },
  });
  await new Promise((resolveWait) => setTimeout(resolveWait, 0));
  assert(calls.some((call) => call[0] === 'inputPane' && call[1] === 'pane-1' && call[2] === 'second\n'));

  await controller.stop();
});

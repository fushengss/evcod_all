import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { existsSync, utimesSync } from 'node:fs';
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

test('passes selected model to native agent command args', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = resolve('evcod_warp');

  const claude = getAgentConfig('claude', projectPath, { homeDir, model: 'claude-sonnet-4-6' });
  assert(claude.args.includes('--model'));
  assert(claude.args.includes('claude-sonnet-4-6'));

  const codex = getAgentConfig('codex', projectPath, { homeDir, model: 'gpt-5-codex' });
  assert.deepEqual(codex.args, ['--model', 'gpt-5-codex']);
});

test('maps native Claude permission mode to startup args and confirmation', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = resolve('evcod_warp');

  const fullAccess = getAgentConfig('claude', projectPath, { homeDir, permissionMode: 'full-access' });
  assert(fullAccess.args.includes('--dangerously-skip-permissions'));
  assert.equal(fullAccess.startupConfirmInput, '2\r');

  const askFirst = getAgentConfig('claude', projectPath, { homeDir, permissionMode: 'ask-first' });
  assert(!askFirst.args.includes('--dangerously-skip-permissions'));
  assert.equal(askFirst.startupConfirmInput, undefined);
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
    env: { EVCOD_CLAUDE_AUTO_ACCEPT_BYPASS_WARNING: '0' },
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
  assert.deepEqual(calls.find((call) => call[0] === 'inputPane'), ['inputPane', 'pane-1', 'create hello.txt\r']);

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
    payload: {
      conversationId: 'conversation-1',
      turnId: 'turn-2',
      source: 'web',
      agentContent: 'hidden second',
      message: { content: 'second', source: 'web', payload: { agentContent: 'hidden second' } },
    },
  });
  await new Promise((resolveWait) => setTimeout(resolveWait, 0));
  assert(calls.some((call) => call[0] === 'inputPane' && call[1] === 'pane-1' && call[2] === 'hidden second\r'));

  await controller.stop();
});

test('non-blocking native startup subscribes before transcript discovery and mirrors later', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
  const transcriptDir = join(homeDir, '.claude', 'projects', encodeProjectPath(projectPath));
  const transcriptPath = join(transcriptDir, 'late-session.jsonl');
  const calls = [];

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
    async createAgentMessage(conversationId, message) {
      calls.push(['createAgentMessage', conversationId, message]);
      return { id: `message-${calls.length}`, ...message };
    },
    async completeTurn(conversationId, turnId, status) {
      calls.push(['completeTurn', conversationId, turnId, status]);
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
    env: { EVCOD_NATIVE_INPUT_READY_DELAY_MS: '0' },
    spawnImpl() {
      return new FakeProcess();
    },
  });

  const startedAt = Date.now();
  const started = await controller.start({ waitForTranscript: false });
  assert.equal(started.transcriptPath, undefined);
  assert(Date.now() - startedAt < 500);
  assert.equal(controller.transcriptPath, undefined);

  await writeFile(
    transcriptPath,
    [JSON.stringify({ type: 'assistant', uuid: 'assistant-late', message: { content: [{ type: 'text', text: 'late transcript answer' }] } }), ''].join('\n'),
    'utf8',
  );
  await controller.syncOnce();
  assert.equal(controller.transcriptPath, transcriptPath);
  await controller.syncOnce();

  assert(calls.some((call) => call[0] === 'createAgentMessage' && call[2].content === 'late transcript answer'));
  await controller.stop();
});

test('native startup failures are mirrored into chat and mark the session errored', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
  const calls = [];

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
    async createAgentMessage(conversationId, message) {
      calls.push(['createAgentMessage', conversationId, message]);
      return { id: `message-${calls.length}`, ...message };
    },
    async updateSession(sessionId, patch) {
      calls.push(['updateSession', sessionId, patch]);
      return { id: sessionId, ...patch };
    },
    close() {},
  };

  const proc = new FakeProcess();
  const controller = new NativeAgentController({
    core,
    conversationId: 'conversation-1',
    paneId: 'pane-1',
    agentType: 'claude',
    projectPath,
    homeDir,
    spawnImpl() {
      return proc;
    },
  });

  await controller.start({ waitForTranscript: false });
  proc.emit('error', new Error('binary not found'));
  await new Promise((resolveWait) => setTimeout(resolveWait, 0));

  assert(calls.some((call) => call[0] === 'createAgentMessage' && call[2].kind === 'error' && call[2].content.includes('binary not found')));
  assert(calls.some((call) => call[0] === 'updateSession' && call[2].status === 'initializing'));
  assert(calls.some((call) => call[0] === 'updateSession' && call[2].status === 'idle'));
  assert.deepEqual(calls.find((call) => call[0] === 'updateSession' && call[2].status === 'error'), ['updateSession', 'session-1', { status: 'error' }]);
  await controller.stop();
});

test('native non-zero early exit is mirrored into chat once', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
  const calls = [];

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
    async createAgentMessage(conversationId, message) {
      calls.push(['createAgentMessage', conversationId, message]);
      return { id: `message-${calls.length}`, ...message };
    },
    async updateSession(sessionId, patch) {
      calls.push(['updateSession', sessionId, patch]);
      return { id: sessionId, ...patch };
    },
    close() {},
  };

  const proc = new FakeProcess();
  const controller = new NativeAgentController({
    core,
    conversationId: 'conversation-1',
    paneId: 'pane-1',
    agentType: 'codex',
    projectPath,
    homeDir,
    spawnImpl() {
      return proc;
    },
  });

  await controller.start({ waitForTranscript: false });
  proc.emit('exit', 1);
  proc.emit('error', new Error('duplicate event'));
  await new Promise((resolveWait) => setTimeout(resolveWait, 0));

  const errors = calls.filter((call) => call[0] === 'createAgentMessage' && call[2].kind === 'error');
  assert.equal(errors.length, 1);
  assert(errors[0][2].content.includes('codex exited during startup'));
  assert(calls.some((call) => call[0] === 'updateSession' && call[2].status === 'initializing'));
  assert(calls.some((call) => call[0] === 'updateSession' && call[2].status === 'idle'));
  assert.deepEqual(calls.find((call) => call[0] === 'updateSession' && call[2].status === 'error'), ['updateSession', 'session-1', { status: 'error' }]);
  await controller.stop();
});

for (const agentType of ['claude', 'codex', 'qwen']) {
  test(`mirrors ${agentType} native TUI user prompts without duplicating web echoes`, async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
    const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
    const transcriptPath = join(projectPath, `${agentType}.jsonl`);
    const calls = [];
    let relayHandler;

    const core = {
      async listMessages() {
        return [{ id: 'user-web', role: 'user', turnId: 'turn-web', content: 'from web', source: 'web' }];
      },
      async sendUserMessage(conversationId, content, source) {
        calls.push(['sendUserMessage', conversationId, content, source]);
        return { messages: [{ id: 'user-terminal', role: 'user', turnId: 'turn-terminal', content, source }] };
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
      agentType,
      projectPath,
      homeDir,
      spawnImpl() {
        throw new Error('spawn should not run in this test');
      },
    });
    controller.agentConfig = getAgentConfig(agentType, projectPath, { homeDir });
    controller.parseTranscriptLine = controller.agentConfig.parseTranscriptLine;
    controller.transcriptPath = transcriptPath;
    controller.session = { id: 'session-1' };
    await writeFile(transcriptPath, '', 'utf8');

    await controller.catchUpPending();
    assert(calls.some((call) => call[0] === 'inputPane' && call[2] === 'from web\r'));

    let transcript = [...transcriptRecords(agentType, 'from web', 'web answer', 'web')].join('\n') + '\n';
    await writeFile(transcriptPath, transcript, 'utf8');
    await controller.syncOnce();

    assert.equal(calls.filter((call) => call[0] === 'sendUserMessage').length, 0);
    assert(calls.some((call) => call[0] === 'createAgentMessage' && call[2].content === 'web answer' && call[2].turnId === 'turn-web'));
    assert(calls.some((call) => call[0] === 'completeTurn' && call[2] === 'turn-web' && call[3] === 'completed'));

    transcript += [...transcriptRecords(agentType, 'from native', 'native answer', 'native')].join('\n') + '\n';
    await writeFile(transcriptPath, transcript, 'utf8');
    await controller.syncOnce();

    assert.deepEqual(calls.find((call) => call[0] === 'sendUserMessage'), ['sendUserMessage', 'conversation-1', 'from native', 'terminal']);
    assert(calls.some((call) => call[0] === 'acquireLock' && call[2] === 'terminal' && call[3] === 'turn-terminal'));
    assert(calls.some((call) => call[0] === 'createAgentMessage' && call[2].content === 'native answer' && call[2].turnId === 'turn-terminal'));
    assert(calls.some((call) => call[0] === 'completeTurn' && call[2] === 'turn-terminal' && call[3] === 'completed'));

    controller.subscribe();
    const inputCount = calls.filter((call) => call[0] === 'inputPane').length;
    relayHandler({
      type: 'event',
      event: 'turn.requested',
      payload: { conversationId: 'conversation-1', turnId: 'turn-loop', source: 'terminal', message: { content: 'do not echo', source: 'terminal' } },
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 0));
    assert.equal(calls.filter((call) => call[0] === 'inputPane').length, inputCount);

    await controller.stop();
  });
}

test('submits multi-line web prompts as a single bracketed paste, not line-by-line', async () => {
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-multiline-'));
  const calls = [];
  const core = {
    async inputPane(paneId, data) {
      calls.push(['inputPane', paneId, data]);
    },
  };
  const controller = new NativeAgentController({
    core,
    conversationId: 'conversation-1',
    paneId: 'pane-1',
    agentType: 'claude',
    projectPath,
    spawnImpl() {
      throw new Error('spawn should not run in this test');
    },
  });
  controller.inputReadyAt = 0;

  const single = await controller.promptFromChat('just one line', 'turn-1', 'web');
  assert.equal(single, true);
  assert.deepEqual(calls.at(-1), ['inputPane', 'pane-1', 'just one line\r']);

  await controller.promptFromChat('line one\nline two\nline three', 'turn-2', 'web');
  // Wrapped in bracketed paste so the TUI keeps the newlines literal, then one CR.
  assert.deepEqual(calls.at(-1), ['inputPane', 'pane-1', '\x1b[200~line one\nline two\nline three\x1b[201~\r']);
});

test('mirrors Codex response_item user and event_msg assistant records into CORE', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
  const transcriptPath = join(projectPath, 'codex-response-item.jsonl');
  const calls = [];

  const core = {
    async sendUserMessage(conversationId, content, source) {
      calls.push(['sendUserMessage', conversationId, content, source]);
      return { messages: [{ id: 'user-terminal', role: 'user', turnId: 'turn-terminal', content, source }] };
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
    async createAgentMessage(conversationId, message) {
      calls.push(['createAgentMessage', conversationId, message]);
      return { id: `message-${calls.length}`, ...message };
    },
  };

  const controller = new NativeAgentController({
    core,
    conversationId: 'conversation-1',
    paneId: 'pane-1',
    agentType: 'codex',
    projectPath,
    homeDir,
    spawnImpl() {
      throw new Error('spawn should not run in this test');
    },
  });
  controller.agentConfig = getAgentConfig('codex', projectPath, { homeDir });
  controller.parseTranscriptLine = controller.agentConfig.parseTranscriptLine;
  controller.transcriptPath = transcriptPath;
  controller.session = { id: 'session-1' };

  await writeFile(
    transcriptPath,
    [
      JSON.stringify({ type: 'response_item', timestamp: 'u1', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'from response item' }] } }),
      JSON.stringify({ type: 'event_msg', timestamp: 'r1', payload: { type: 'agent_reasoning_delta', delta: 'inspect ' } }),
      JSON.stringify({ type: 'event_msg', timestamp: 'r2', payload: { type: 'agent_reasoning_delta', delta: 'state' } }),
      JSON.stringify({ type: 'response_item', timestamp: 'a1', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'answer from event' }] } }),
      JSON.stringify({ type: 'event_msg', timestamp: 'done1', payload: { type: 'task_complete', turn_id: 'codex-turn' } }),
      '',
    ].join('\n'),
    'utf8',
  );

  await controller.syncOnce();

  assert.deepEqual(calls.find((call) => call[0] === 'sendUserMessage'), ['sendUserMessage', 'conversation-1', 'from response item', 'terminal']);
  assert(calls.some((call) => call[0] === 'acquireLock' && call[2] === 'terminal' && call[3] === 'turn-terminal'));
  const agentMessages = calls.filter((call) => call[0] === 'createAgentMessage').map((call) => call[2]);
  assert.deepEqual(agentMessages.map((message) => message.kind), ['reasoning', 'reasoning', 'text', 'usage']);
  assert(agentMessages.every((message) => message.turnId === 'turn-terminal'));
  assert.equal(agentMessages[0].content, 'inspect ');
  assert.equal(agentMessages[1].content, 'state');
  assert.equal(agentMessages[2].content, 'answer from event');
  assert(calls.some((call) => call[0] === 'completeTurn' && call[2] === 'turn-terminal' && call[3] === 'completed'));
  assert(calls.some((call) => call[0] === 'releaseLock' && call[2] === 'terminal' && call[3] === 'idle'));

  await controller.stop();
});

test('mirrors a CLI-side codex model switch back to the core as a terminal config change', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
  const transcriptPath = join(projectPath, 'codex-model.jsonl');
  const calls = [];

  const core = {
    async updateSession(id, patch) {
      calls.push(['updateSession', id, patch]);
      return { id, ...patch };
    },
    async createAgentMessage(conversationId, message) {
      calls.push(['createAgentMessage', conversationId, message]);
      return { id: `message-${calls.length}`, ...message };
    },
    async sendUserMessage(conversationId, content, source) {
      return { messages: [{ id: 'u', role: 'user', turnId: 't', content, source }] };
    },
    async acquireLock(id, owner, turnId) {
      return { id, lockOwner: owner, lockTurnId: turnId };
    },
    async releaseLock(id, owner, status) {
      return { id, status };
    },
    async completeTurn() {},
  };

  const controller = new NativeAgentController({
    core,
    conversationId: 'conversation-1',
    paneId: 'pane-1',
    agentType: 'codex',
    projectPath,
    homeDir,
    model: 'gpt-5',
    spawnImpl() {
      throw new Error('spawn should not run in this test');
    },
  });
  controller.agentConfig = getAgentConfig('codex', projectPath, { homeDir });
  controller.parseTranscriptLine = controller.agentConfig.parseTranscriptLine;
  controller.transcriptPath = transcriptPath;
  controller.session = { id: 'session-1' };

  await writeFile(
    transcriptPath,
    [
      // Same model as launch -> no redundant push.
      JSON.stringify({ type: 'turn_context', timestamp: 'tc1', payload: { turn_id: 't1', cwd: projectPath, model: 'gpt-5' } }),
      // User switched the model in the TUI -> push back to core (source terminal).
      JSON.stringify({ type: 'turn_context', timestamp: 'tc2', payload: { turn_id: 't2', cwd: projectPath, model: 'gpt-5.5' } }),
      '',
    ].join('\n'),
    'utf8',
  );
  await controller.syncOnce();

  const updates = calls.filter((call) => call[0] === 'updateSession');
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0], ['updateSession', 'session-1', { model: 'gpt-5.5', configSource: 'terminal' }]);
  // session_config signals must not leak into the chat as messages.
  assert.equal(calls.filter((call) => call[0] === 'createAgentMessage').length, 0);

  await controller.stop();
});

test('native agent cancel sends Ctrl-C to the native terminal and releases the turn', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
  const transcriptPath = join(projectPath, 'claude-cancel.jsonl');
  const calls = [];
  let relayHandler;
  const core = {
    async listMessages() {
      return [];
    },
    async inputPane(paneId, data) {
      calls.push(['inputPane', paneId, data]);
    },
    async completeTurn(conversationId, turnId, status) {
      calls.push(['completeTurn', conversationId, turnId, status]);
    },
    async releaseLock(sessionId, owner, status) {
      calls.push(['releaseLock', sessionId, owner, status]);
      return { id: sessionId, status };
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
      throw new Error('spawn should not run in this test');
    },
  });
  controller.agentConfig = getAgentConfig('claude', projectPath, { homeDir });
  controller.parseTranscriptLine = controller.agentConfig.parseTranscriptLine;
  controller.transcriptPath = transcriptPath;
  controller.session = { id: 'session-1' };
  controller.activeTurnId = 'turn-1';
  controller.activeOwner = 'web';

  controller.subscribe();
  relayHandler({ type: 'event', event: 'agent.cancel.requested', payload: { conversationId: 'conversation-1', session: { id: 'session-1' } } });
  await new Promise((resolveWait) => setTimeout(resolveWait, 0));

  assert.deepEqual(calls.find((call) => call[0] === 'inputPane'), ['inputPane', 'pane-1', '\x03']);
  assert.deepEqual(calls.find((call) => call[0] === 'completeTurn'), ['completeTurn', 'conversation-1', 'turn-1', 'canceled']);
  assert.deepEqual(calls.find((call) => call[0] === 'releaseLock'), ['releaseLock', 'session-1', 'web', 'idle']);
});

test('web model changes are injected into the native TUI, terminal-origin ones are not', async () => {
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-model-'));
  const calls = [];
  let relayHandler;
  const core = {
    async inputPane(paneId, data) {
      calls.push(['inputPane', paneId, data]);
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
    agentType: 'codex',
    projectPath,
    spawnImpl() {
      throw new Error('spawn should not run in this test');
    },
  });
  controller.session = { id: 'session-1' };
  controller.subscribe();

  relayHandler({
    type: 'event',
    event: 'agent.model.changed',
    payload: { conversationId: 'conversation-1', model: 'gpt-5-codex', source: 'web' },
  });
  // Core also emits the broader config event for the same model change; the
  // native TUI should receive one slash command, not two.
  relayHandler({
    type: 'event',
    event: 'agent.config.changed',
    payload: { conversationId: 'conversation-1', model: 'gpt-5-codex', source: 'web' },
  });
  // A change the CLI already applied (launch/terminal) must not be re-typed.
  relayHandler({
    type: 'event',
    event: 'agent.model.changed',
    payload: { conversationId: 'conversation-1', model: 'gpt-5', source: 'launch' },
  });
  // A change for a different conversation must be ignored.
  relayHandler({
    type: 'event',
    event: 'agent.model.changed',
    payload: { conversationId: 'other', model: 'gpt-4', source: 'web' },
  });
  await new Promise((resolveWait) => setTimeout(resolveWait, 0));

  assert.deepEqual(calls, [['inputPane', 'pane-1', '/model gpt-5-codex\r']]);
});

test('native agent consumes full session config changes without echo loops', async () => {
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-config-'));
  const calls = [];
  let relayHandler;
  const core = {
    async inputPane(paneId, data) {
      calls.push(['inputPane', paneId, data]);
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
    spawnImpl() {
      throw new Error('spawn should not run in this test');
    },
  });
  controller.session = { id: 'session-1' };
  controller.subscribe();

  relayHandler({
    type: 'event',
    event: 'agent.config.changed',
    payload: {
      conversationId: 'conversation-1',
      model: 'claude-sonnet-4-6',
      permissionMode: 'ask-first',
      effort: 'high',
      fastMode: true,
      planMode: true,
      source: 'web',
    },
  });
  relayHandler({
    type: 'event',
    event: 'agent.config.changed',
    payload: { conversationId: 'conversation-1', model: 'claude-opus-4-8', source: 'terminal' },
  });
  await new Promise((resolveWait) => setTimeout(resolveWait, 0));

  assert.equal(controller.model, 'claude-opus-4-8');
  assert.equal(controller.permissionMode, 'ask-first');
  assert.equal(controller.effort, 'high');
  assert.equal(controller.fastMode, true);
  assert.equal(controller.planMode, true);
  assert.deepEqual(calls, [['inputPane', 'pane-1', '/model claude-sonnet-4-6\r']]);
});

test('native permission responses are mapped to provider TUI input', async () => {
  const cases = [
    { agentType: 'claude', allow: '1\r', deny: '2\r' },
    { agentType: 'codex', allow: 'y\r', deny: 'n\r' },
    { agentType: 'gemini', allow: 'y\r', deny: 'n\r' },
    { agentType: 'qwen', allow: 'y\r', deny: 'n\r' },
  ];

  for (const item of cases) {
    const projectPath = await mkdtemp(join(tmpdir(), `evcod-native-${item.agentType}-project-`));
    const calls = [];
    let relayHandler;
    const core = {
      async inputPane(paneId, data) {
        calls.push(['inputPane', paneId, data]);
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
      agentType: item.agentType,
      projectPath,
      permissionMode: 'ask-first',
      env: { EVCOD_CLAUDE_AUTO_ACCEPT_BYPASS_WARNING: '0' },
      spawnImpl() {
        throw new Error('spawn should not run in this test');
      },
    });
    controller.session = { id: 'session-1' };
    controller.subscribe();

    relayHandler({
      type: 'event',
      event: 'permission.responded',
      payload: { conversationId: 'conversation-1', permission: { id: 'perm-allow', response: 'allow' } },
    });
    relayHandler({
      type: 'event',
      event: 'permission.responded',
      payload: { conversationId: 'conversation-1', permission: { id: 'perm-deny', response: 'deny' } },
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 0));

    assert.deepEqual(calls, [
      ['inputPane', 'pane-1', item.allow],
      ['inputPane', 'pane-1', item.deny],
    ]);
  }
});

test('native permission responses honor explicit terminal input mappings', async () => {
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-explicit-project-'));
  const calls = [];
  let relayHandler;
  const core = {
    async inputPane(paneId, data) {
      calls.push(['inputPane', paneId, data]);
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
    permissionMode: 'ask-first',
    env: { EVCOD_CLAUDE_AUTO_ACCEPT_BYPASS_WARNING: '0' },
    spawnImpl() {
      throw new Error('spawn should not run in this test');
    },
  });
  controller.session = { id: 'session-1' };
  controller.subscribe();

  relayHandler({
    type: 'event',
    event: 'permission.responded',
    payload: {
      conversationId: 'conversation-1',
      permission: {
        id: 'perm-custom',
        response: 'allow',
        providerResponseInputs: { allow: '/approve' },
      },
    },
  });
  await new Promise((resolveWait) => setTimeout(resolveWait, 0));

  assert.deepEqual(calls, [['inputPane', 'pane-1', '/approve\r']]);
});

test('queues all pending web prompts that arrive before native agent is ready', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
  const transcriptPath = join(projectPath, 'claude.jsonl');
  const calls = [];

  const core = {
    async listMessages() {
      return [
        { id: 'user-1', role: 'user', turnId: 'turn-1', content: 'first pending', source: 'web' },
        { id: 'user-2', role: 'user', turnId: 'turn-2', content: 'second pending', source: 'web' },
      ];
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
    close() {},
  };

  const controller = new NativeAgentController({
    core,
    conversationId: 'conversation-1',
    paneId: 'pane-1',
    agentType: 'claude',
    projectPath,
    homeDir,
    env: { EVCOD_NATIVE_INPUT_READY_DELAY_MS: '0' },
    spawnImpl() {
      throw new Error('spawn should not run in this test');
    },
  });
  controller.agentConfig = getAgentConfig('claude', projectPath, { homeDir, env: { EVCOD_NATIVE_INPUT_READY_DELAY_MS: '0' } });
  controller.parseTranscriptLine = controller.agentConfig.parseTranscriptLine;
  controller.transcriptPath = transcriptPath;
  controller.session = { id: 'session-1' };
  controller.inputReadyAt = 0;
  await writeFile(transcriptPath, '', 'utf8');

  await controller.catchUpPending();
  assert.deepEqual(calls.filter((call) => call[0] === 'inputPane').map((call) => call[2]), ['first pending\r']);

  await writeFile(
    transcriptPath,
    [
      JSON.stringify({ type: 'user', uuid: 'user-1', message: { role: 'user', content: 'first pending' } }),
      JSON.stringify({ type: 'assistant', uuid: 'assistant-1', message: { content: [{ type: 'text', text: 'first done' }] } }),
      JSON.stringify({ type: 'result', uuid: 'result-1', usage: { input_tokens: 1, output_tokens: 2 } }),
      '',
    ].join('\n'),
    'utf8',
  );
  await controller.syncOnce();
  await new Promise((resolveWait) => setTimeout(resolveWait, 0));

  assert.deepEqual(calls.filter((call) => call[0] === 'inputPane').map((call) => call[2]), ['first pending\r', 'second pending\r']);
  assert(calls.some((call) => call[0] === 'createAgentMessage' && call[2].content === 'first done' && call[2].turnId === 'turn-1'));

  await writeFile(
    transcriptPath,
    [
      JSON.stringify({ type: 'user', uuid: 'user-1', message: { role: 'user', content: 'first pending' } }),
      JSON.stringify({ type: 'assistant', uuid: 'assistant-1', message: { content: [{ type: 'text', text: 'first done' }] } }),
      JSON.stringify({ type: 'result', uuid: 'result-1', usage: { input_tokens: 1, output_tokens: 2 } }),
      JSON.stringify({ type: 'user', uuid: 'user-2', message: { role: 'user', content: 'second pending' } }),
      JSON.stringify({ type: 'assistant', uuid: 'assistant-2', message: { content: [{ type: 'text', text: 'second done' }] } }),
      JSON.stringify({ type: 'result', uuid: 'result-2', usage: { input_tokens: 1, output_tokens: 2 } }),
      '',
    ].join('\n'),
    'utf8',
  );
  await controller.syncOnce();

  assert(calls.some((call) => call[0] === 'createAgentMessage' && call[2].content === 'second done' && call[2].turnId === 'turn-2'));
  assert(calls.some((call) => call[0] === 'completeTurn' && call[2] === 'turn-1' && call[3] === 'completed'));
  assert(calls.some((call) => call[0] === 'completeTurn' && call[2] === 'turn-2' && call[3] === 'completed'));

  await controller.stop();
});

test('implicitly completes native web turns when transcripts omit a finalizer', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
  const transcriptPath = join(projectPath, 'claude-no-finalizer.jsonl');
  const calls = [];

  const core = {
    async listMessages() {
      return [
        { id: 'user-1', role: 'user', turnId: 'turn-1', content: 'first pending', source: 'web' },
        { id: 'user-2', role: 'user', turnId: 'turn-2', content: 'second pending', source: 'web' },
      ];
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
    close() {},
  };

  const env = { EVCOD_NATIVE_INPUT_READY_DELAY_MS: '0', EVCOD_NATIVE_IMPLICIT_TURN_COMPLETE_MS: '0' };
  const controller = new NativeAgentController({
    core,
    conversationId: 'conversation-1',
    paneId: 'pane-1',
    agentType: 'claude',
    projectPath,
    homeDir,
    env,
    spawnImpl() {
      throw new Error('spawn should not run in this test');
    },
  });
  controller.agentConfig = getAgentConfig('claude', projectPath, { homeDir, env });
  controller.parseTranscriptLine = controller.agentConfig.parseTranscriptLine;
  controller.transcriptPath = transcriptPath;
  controller.session = { id: 'session-1' };
  controller.inputReadyAt = 0;
  await writeFile(transcriptPath, '', 'utf8');

  await controller.catchUpPending();
  assert.deepEqual(calls.filter((call) => call[0] === 'inputPane').map((call) => call[2]), ['first pending\r']);

  await writeFile(
    transcriptPath,
    [
      JSON.stringify({ type: 'user', uuid: 'user-1', message: { role: 'user', content: 'first pending' } }),
      JSON.stringify({ type: 'assistant', uuid: 'assistant-1', message: { content: [{ type: 'text', text: 'first done' }] } }),
      '',
    ].join('\n'),
    'utf8',
  );
  await controller.syncOnce();
  await new Promise((resolveWait) => setTimeout(resolveWait, 5));

  assert(calls.some((call) => call[0] === 'completeTurn' && call[2] === 'turn-1' && call[3] === 'completed'));
  assert.deepEqual(calls.filter((call) => call[0] === 'inputPane').map((call) => call[2]), ['first pending\r', 'second pending\r']);

  await controller.stop();
});

test('mirrors repeated transcript messages when records lack stable ids', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
  const transcriptPath = join(projectPath, 'no-stable-ids.jsonl');
  const calls = [];
  let userIndex = 0;

  const core = {
    async sendUserMessage(conversationId, content, source) {
      calls.push(['sendUserMessage', conversationId, content, source]);
      userIndex += 1;
      return { messages: [{ id: `user-${userIndex}`, role: 'user', turnId: `turn-${userIndex}`, content, source }] };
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
    async createAgentMessage(conversationId, message) {
      calls.push(['createAgentMessage', conversationId, message]);
      return { id: `message-${calls.length}`, ...message };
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
      throw new Error('spawn should not run in this test');
    },
  });
  controller.agentConfig = getAgentConfig('claude', projectPath, { homeDir });
  controller.parseTranscriptLine = (line) => {
    if (line.kind === 'user') return [{ role: 'user', kind: 'text', content: line.content, status: 'completed', payload: line }];
    if (line.kind === 'assistant') return [{ role: 'assistant', kind: 'text', content: line.content, status: 'completed', payload: line, finalizesTurn: true }];
    return [];
  };
  controller.transcriptPath = transcriptPath;
  controller.session = { id: 'session-1' };

  await writeFile(
    transcriptPath,
    [
      JSON.stringify({ kind: 'user', content: 'same prompt' }),
      JSON.stringify({ kind: 'assistant', content: 'same answer' }),
      JSON.stringify({ kind: 'user', content: 'same prompt' }),
      JSON.stringify({ kind: 'assistant', content: 'same answer' }),
      '',
    ].join('\n'),
    'utf8',
  );
  await controller.syncOnce();

  const mirroredAnswers = calls.filter((call) => call[0] === 'createAgentMessage' && call[2].content === 'same answer');
  assert.equal(mirroredAnswers.length, 2);
  assert.deepEqual(mirroredAnswers.map((call) => call[2].turnId), ['turn-1', 'turn-2']);
  assert.equal(calls.filter((call) => call[0] === 'sendUserMessage' && call[2] === 'same prompt').length, 2);

  await controller.stop();
});

test('starts a new terminal-origin turn without inheriting the previous active turn', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
  const transcriptPath = join(projectPath, 'codex-terminal-boundary.jsonl');
  const calls = [];

  const core = {
    async sendUserMessage(conversationId, content, source) {
      calls.push(['sendUserMessage', conversationId, content, source]);
      const turnId = content === 'second terminal prompt' ? 'turn-second' : 'turn-first';
      return { messages: [{ id: `user-${turnId}`, role: 'user', turnId, content, source }] };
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
    async createAgentMessage(conversationId, message) {
      calls.push(['createAgentMessage', conversationId, message]);
      return { id: `message-${calls.length}`, ...message };
    },
    close() {},
  };

  const controller = new NativeAgentController({
    core,
    conversationId: 'conversation-1',
    paneId: 'pane-1',
    agentType: 'codex',
    projectPath,
    homeDir,
    env: { EVCOD_NATIVE_IMPLICIT_TURN_COMPLETE_MS: '-1' },
    spawnImpl() {
      throw new Error('spawn should not run in this test');
    },
  });
  controller.agentConfig = getAgentConfig('codex', projectPath, { homeDir });
  controller.parseTranscriptLine = controller.agentConfig.parseTranscriptLine;
  controller.transcriptPath = transcriptPath;
  controller.session = { id: 'session-1' };

  await writeFile(
    transcriptPath,
    [
      JSON.stringify({ type: 'response_item', timestamp: 'u1', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'first terminal prompt' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: 'a1', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'first answer' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: 'u2', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'second terminal prompt' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: 'a2', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'second answer' }] } }),
      JSON.stringify({ type: 'event_msg', timestamp: 'done2', payload: { type: 'task_complete', turn_id: 'codex-done' } }),
      '',
    ].join('\n'),
    'utf8',
  );

  await controller.syncOnce();

  assert(calls.some((call) => call[0] === 'completeTurn' && call[2] === 'turn-first' && call[3] === 'completed'));
  assert(calls.some((call) => call[0] === 'completeTurn' && call[2] === 'turn-second' && call[3] === 'completed'));
  const assistantMessages = calls.filter((call) => call[0] === 'createAgentMessage').map((call) => call[2]);
  assert.equal(assistantMessages.find((message) => message.content === 'first answer')?.turnId, 'turn-first');
  assert.equal(assistantMessages.find((message) => message.content === 'second answer')?.turnId, 'turn-second');

  await controller.stop();
});

test('follows a transcript rotation within a scoped project dir without losing messages', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
  const transcriptDir = join(homeDir, '.claude', 'projects', encodeProjectPath(projectPath));
  await mkdir(transcriptDir, { recursive: true });
  const fileA = join(transcriptDir, 'a.jsonl');
  const fileB = join(transcriptDir, 'b.jsonl');
  const calls = [];
  const core = {
    async createAgentMessage(conversationId, message) {
      calls.push(['createAgentMessage', conversationId, message]);
      return { id: `m${calls.length}`, ...message };
    },
    async completeTurn() {},
    close() {},
  };
  const controller = new NativeAgentController({
    core,
    conversationId: 'c1',
    paneId: 'p1',
    agentType: 'claude',
    projectPath,
    homeDir,
    env: { EVCOD_NATIVE_IMPLICIT_TURN_COMPLETE_MS: '-1' },
    spawnImpl() {
      throw new Error('spawn should not run in this test');
    },
  });
  controller.agentConfig = getAgentConfig('claude', projectPath, { homeDir });
  controller.parseTranscriptLine = controller.agentConfig.parseTranscriptLine;
  controller.transcriptPath = fileA;

  await writeFile(fileA, JSON.stringify({ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'answer A' }] } }) + '\n', 'utf8');
  utimesSync(fileA, new Date(Date.now() - 10000), new Date(Date.now() - 10000));
  await controller.syncOnce();
  assert(calls.some((call) => call[0] === 'createAgentMessage' && call[2].content === 'answer A'));

  // A fresh session file appears (rotation) while file A goes idle.
  await writeFile(fileB, JSON.stringify({ type: 'assistant', uuid: 'b1', message: { content: [{ type: 'text', text: 'answer B' }] } }) + '\n', 'utf8');
  utimesSync(fileB, new Date(Date.now() + 10000), new Date(Date.now() + 10000));
  await controller.syncOnce();

  assert.equal(controller.transcriptPath, fileB);
  assert(calls.some((call) => call[0] === 'createAgentMessage' && call[2].content === 'answer B'));

  await controller.stop();
});

test('does not follow a newer codex rollout belonging to a different project', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'evcod-native-home-'));
  const projectPath = await mkdtemp(join(tmpdir(), 'evcod-native-project-'));
  const sessionsDir = join(homeDir, '.codex', 'sessions');
  await mkdir(sessionsDir, { recursive: true });
  const ours = join(sessionsDir, 'ours.jsonl');
  const foreign = join(sessionsDir, 'foreign.jsonl');
  const calls = [];
  const core = {
    async createAgentMessage(conversationId, message) {
      calls.push(['createAgentMessage', conversationId, message]);
      return { id: `m${calls.length}`, ...message };
    },
    async completeTurn() {},
    close() {},
  };
  const controller = new NativeAgentController({
    core,
    conversationId: 'c1',
    paneId: 'p1',
    agentType: 'codex',
    projectPath,
    homeDir,
    env: { EVCOD_NATIVE_IMPLICIT_TURN_COMPLETE_MS: '-1' },
    spawnImpl() {
      throw new Error('spawn should not run in this test');
    },
  });
  controller.agentConfig = getAgentConfig('codex', projectPath, { homeDir });
  controller.parseTranscriptLine = controller.agentConfig.parseTranscriptLine;
  controller.transcriptPath = ours;

  await writeFile(
    ours,
    [
      JSON.stringify({ type: 'session_meta', payload: { cwd: projectPath } }),
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'answer ours' }] } }),
      '',
    ].join('\n'),
    'utf8',
  );
  utimesSync(ours, new Date(Date.now() - 10000), new Date(Date.now() - 10000));
  await controller.syncOnce();
  assert(calls.some((call) => call[0] === 'createAgentMessage' && call[2].content === 'answer ours'));

  await writeFile(
    foreign,
    [
      JSON.stringify({ type: 'session_meta', payload: { cwd: '/some/other/project' } }),
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'answer foreign' }] } }),
      '',
    ].join('\n'),
    'utf8',
  );
  utimesSync(foreign, new Date(Date.now() + 10000), new Date(Date.now() + 10000));
  await controller.syncOnce();

  assert.equal(controller.transcriptPath, ours);
  assert(!calls.some((call) => call[0] === 'createAgentMessage' && call[2].content === 'answer foreign'));

  await controller.stop();
});

function transcriptRecords(agentType, userContent, assistantContent, suffix) {
  if (agentType === 'claude') {
    return [
      JSON.stringify({ type: 'user', uuid: `user-${suffix}`, message: { role: 'user', content: userContent } }),
      JSON.stringify({ type: 'assistant', uuid: `assistant-${suffix}`, message: { content: [{ type: 'text', text: assistantContent }] } }),
      JSON.stringify({ type: 'result', uuid: `result-${suffix}`, usage: { input_tokens: 1, output_tokens: 2 } }),
    ];
  }
  if (agentType === 'qwen') {
    return [
      JSON.stringify({ type: 'user', uuid: `user-${suffix}`, message: { role: 'user', parts: [{ text: userContent }] } }),
      JSON.stringify({ type: 'assistant', uuid: `assistant-${suffix}`, message: { role: 'model', parts: [{ text: assistantContent }] }, usageMetadata: { totalTokenCount: 3 } }),
    ];
  }
  return [
    JSON.stringify({ type: 'response_item', timestamp: `user-${suffix}`, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: userContent }] } }),
    JSON.stringify({ type: 'response_item', timestamp: `assistant-${suffix}`, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: assistantContent }] } }),
    JSON.stringify({ type: 'event_msg', timestamp: `complete-${suffix}`, payload: { type: 'task_complete', turn_id: `codex-${suffix}` } }),
  ];
}

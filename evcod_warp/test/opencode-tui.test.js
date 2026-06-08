import test from 'node:test';
import assert from 'node:assert/strict';
import { OpencodeTuiController } from '../src/opencode-tui.js';
import { normalizeOpencodeMessage } from '../src/opencode-server.js';

test('normalizes opencode wrapped message variants', () => {
  const user = normalizeOpencodeMessage({
    id: 'u1',
    role: 'user',
    content: [{ type: 'input_text', text: 'typed in opencode tui' }],
    status: 'completed',
  });
  assert.equal(user.role, 'user');
  assert.equal(user.parts[0].kind, 'text');
  assert.equal(user.parts[0].text, 'typed in opencode tui');
  assert.equal(user.completed, true);

  const assistant = normalizeOpencodeMessage({
    data: {
      id: 'a1',
      role: 'assistant',
      parts: [
        { id: 'r1', type: 'thinking', thinking: 'inspect state' },
        { id: 't1', type: 'tool_call', name: 'Read', state: { status: 'completed', input: { file: 'README.md' }, output: 'body' } },
        { id: 'm1', type: 'output_text', text: 'done' },
      ],
      usage: { input: 2, output: 3, total: 5 },
      completed: true,
    },
  });
  assert.deepEqual(assistant.parts.map((part) => part.kind), ['reasoning', 'tool', 'text']);
  assert.equal(assistant.parts[1].toolName, 'Read');
  assert.equal(assistant.tokens.total, 5);
});

test('opencode mirror syncs native TUI user messages into CORE without duplicating web echoes', async () => {
  const calls = [];
  let messages = [
    {
      info: { id: 'user-web', role: 'user', time: { completed: 1 } },
      parts: [{ id: 'part-web', type: 'text', text: 'from web' }],
    },
  ];
  const core = {
    async sendUserMessage(conversationId, content, source) {
      calls.push(['sendUserMessage', conversationId, content, source]);
      return { messages: [{ id: `user-${calls.length}`, role: 'user', turnId: `turn-${calls.length}`, content, source }] };
    },
    async acquireLock(sessionId, owner, turnId) {
      calls.push(['acquireLock', sessionId, owner, turnId]);
      return { id: sessionId, lockOwner: owner, turnId };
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
    async appendDelta(conversationId, messageId, delta, status) {
      calls.push(['appendDelta', conversationId, messageId, delta, status]);
    },
    async updateMessage(conversationId, messageId, status, payload) {
      calls.push(['updateMessage', conversationId, messageId, status, payload]);
    },
    close() {},
  };

  const controller = new OpencodeTuiController({
    core,
    conversationId: 'conversation-1',
    paneId: 'pane-1',
    projectId: 'project-1',
    cwd: process.cwd(),
  });
  controller.server = {
    async listMessages() {
      return messages;
    },
  };
  controller.sessionId = 'opencode-session';
  controller.session = { id: 'session-1' };
  controller.pendingWebEchoes.set('from web', 1);

  await controller.syncOnce();
  assert.equal(calls.filter((call) => call[0] === 'sendUserMessage').length, 0);

  messages = [
    ...messages,
    {
      info: { id: 'user-native', role: 'user', time: { completed: 1 } },
      parts: [{ id: 'part-native', type: 'text', text: 'from native' }],
    },
    {
      info: { id: 'assistant-native', role: 'assistant', time: { completed: 1 }, tokens: { input: 1, output: 2, total: 3 } },
      parts: [{ id: 'part-answer', type: 'text', text: 'native answer', status: 'completed' }],
    },
  ];

  await controller.syncOnce();

  assert.deepEqual(calls.find((call) => call[0] === 'sendUserMessage'), ['sendUserMessage', 'conversation-1', 'from native', 'terminal']);
  const terminalLock = calls.find((call) => call[0] === 'acquireLock' && call[2] === 'terminal');
  assert(terminalLock, 'terminal turn acquired the agent lock');
  const assistant = calls.find((call) => call[0] === 'createAgentMessage' && call[2].content === 'native answer');
  assert.equal(assistant?.[2].turnId, terminalLock[3]);
  assert(calls.some((call) => call[0] === 'completeTurn' && call[2] === terminalLock[3] && call[3] === 'completed'));
  assert(calls.some((call) => call[0] === 'releaseLock' && call[2] === 'terminal' && call[3] === 'idle'));
});

test('opencode mirror accepts wrapped terminal user message records', async () => {
  const calls = [];
  const messages = [
    {
      id: 'wrapped-user',
      role: 'user',
      content: [{ type: 'input_text', text: 'wrapped native prompt' }],
      status: 'completed',
    },
    {
      data: {
        id: 'wrapped-assistant',
        role: 'assistant',
        parts: [{ id: 'answer', type: 'output_text', text: 'wrapped answer', status: 'completed' }],
        completed: true,
        usage: { input: 4, output: 6, total: 10 },
      },
    },
  ];
  const core = {
    async sendUserMessage(conversationId, content, source) {
      calls.push(['sendUserMessage', conversationId, content, source]);
      return { messages: [{ id: 'user-terminal', role: 'user', turnId: 'turn-terminal', content, source }] };
    },
    async acquireLock(sessionId, owner, turnId) {
      calls.push(['acquireLock', sessionId, owner, turnId]);
      return { id: sessionId, lockOwner: owner, turnId };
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
    async appendDelta(conversationId, messageId, delta, status) {
      calls.push(['appendDelta', conversationId, messageId, delta, status]);
    },
    async updateMessage(conversationId, messageId, status, payload) {
      calls.push(['updateMessage', conversationId, messageId, status, payload]);
    },
    close() {},
  };

  const controller = new OpencodeTuiController({
    core,
    conversationId: 'conversation-1',
    paneId: 'pane-1',
    projectId: 'project-1',
    cwd: process.cwd(),
  });
  controller.server = {
    async listMessages() {
      return messages;
    },
  };
  controller.sessionId = 'opencode-session';
  controller.session = { id: 'session-1' };

  await controller.syncOnce();

  assert.deepEqual(calls.find((call) => call[0] === 'sendUserMessage'), ['sendUserMessage', 'conversation-1', 'wrapped native prompt', 'terminal']);
  assert(calls.some((call) => call[0] === 'createAgentMessage' && call[2].content === 'wrapped answer' && call[2].turnId === 'turn-terminal'));
  assert(calls.some((call) => call[0] === 'createAgentMessage' && call[2].kind === 'usage' && call[2].payload.totalTokens === 10));
  assert(calls.some((call) => call[0] === 'completeTurn' && call[2] === 'turn-terminal' && call[3] === 'completed'));
});

test('opencode cancel aborts the server and releases the active turn as canceled', async () => {
  const calls = [];
  let relayHandler;
  const core = {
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
  const controller = new OpencodeTuiController({
    core,
    conversationId: 'conversation-1',
    paneId: 'pane-1',
    projectId: 'project-1',
    cwd: process.cwd(),
  });
  controller.server = {
    async abort(sessionId) {
      calls.push(['abort', sessionId]);
    },
  };
  controller.sessionId = 'opencode-session';
  controller.session = { id: 'session-1' };
  controller.currentTurnId = 'turn-1';
  controller.activeOwner = 'web';

  controller.subscribe();
  relayHandler({ type: 'event', event: 'agent.cancel.requested', payload: { conversationId: 'conversation-1', session: { id: 'session-1' } } });
  await new Promise((resolveWait) => setTimeout(resolveWait, 0));

  assert.deepEqual(calls.find((call) => call[0] === 'abort'), ['abort', 'opencode-session']);
  assert.deepEqual(calls.find((call) => call[0] === 'completeTurn'), ['completeTurn', 'conversation-1', 'turn-1', 'canceled']);
  assert.deepEqual(calls.find((call) => call[0] === 'releaseLock'), ['releaseLock', 'session-1', 'web', 'idle']);
});

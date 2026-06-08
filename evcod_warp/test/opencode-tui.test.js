import test from 'node:test';
import assert from 'node:assert/strict';
import { OpencodeTuiController } from '../src/opencode-tui.js';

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

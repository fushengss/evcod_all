import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeBackend } from '../src/backends/fake.js';
import { SessionController } from '../src/session-controller.js';

test('fake backend emits through controller to CORE bridge facade', async () => {
  const calls = [];
  const core = {
    async createConversation() {
      return { id: 'c1' };
    },
    async bindSession() {
      return { id: 's1', conversationId: 'c1', lockVersion: 0 };
    },
    subscribe() {},
    async sendUserMessage() {
      return { messages: [{ id: 'u1', turnId: 't1', content: 'hello' }] };
    },
    async acquireLock() {
      calls.push(['lock']);
      return { id: 's1', conversationId: 'c1', lockVersion: 1 };
    },
    async createAgentMessage(conversationId, message) {
      calls.push(['message', message.kind]);
      return { id: `m${calls.length}`, conversationId, ...message };
    },
    async appendDelta(_conversationId, messageId, delta, status) {
      calls.push(['delta', messageId, delta, status]);
      return {};
    },
    async completeTurn(_conversationId, turnId, status) {
      calls.push(['complete', turnId, status]);
      return {};
    },
    async releaseLock() {
      calls.push(['release']);
      return { id: 's1', conversationId: 'c1', lockVersion: 2 };
    },
    close() {},
  };
  const controller = new SessionController({ core, backend: new FakeBackend(), agentType: 'fake' });
  await controller.start();
  await controller.promptFromTerminal('hello');
  assert(calls.some((call) => call[0] === 'lock'));
  assert(calls.some((call) => call[0] === 'message' && call[1] === 'text'));
  assert(calls.some((call) => call[0] === 'message' && call[1] === 'usage'));
  assert(calls.some((call) => call[0] === 'complete' && call[2] === 'completed'));
});

test('controller ignores relay echo for terminal-origin turns', async () => {
  let prompts = 0;
  const core = {
    async createConversation() {
      return { id: 'c1' };
    },
    async bindSession() {
      return { id: 's1', conversationId: 'c1', lockVersion: 0 };
    },
    async sendUserMessage() {
      return { messages: [{ id: 'u1', turnId: 't1', content: 'hello', source: 'terminal' }] };
    },
    async acquireLock() {
      return { id: 's1', conversationId: 'c1', lockVersion: 1 };
    },
    async createAgentMessage(conversationId, message) {
      return { id: 'm1', conversationId, ...message };
    },
    async appendDelta() {
      return {};
    },
    async completeTurn() {
      return {};
    },
    async releaseLock() {
      return { id: 's1', conversationId: 'c1', lockVersion: 2 };
    },
    close() {},
  };
  const backend = {
    async initialize(context) {
      this.context = context;
    },
    async newSession() {},
    async prompt() {
      prompts++;
      await this.context.emit({ kind: 'text', content: 'ok', status: 'streaming' });
    },
    async cancelPrompt() {},
    async disconnect() {},
  };
  const controller = new SessionController({ core, backend, agentType: 'fake' });
  await controller.start();
  await Promise.all([
    controller.promptFromTerminal('hello'),
    controller.handleEvent({
      type: 'event',
      event: 'turn.requested',
      payload: { conversationId: 'c1', turnId: 't1', source: 'terminal', message: { content: 'hello', source: 'terminal' } },
    }),
  ]);

  assert.equal(prompts, 1);
});

test('controller injects hidden agentContent for web-origin turns', async () => {
  const prompts = [];
  const core = {
    async createConversation() {
      return { id: 'c1' };
    },
    async bindSession() {
      return { id: 's1', conversationId: 'c1', lockVersion: 0 };
    },
    async acquireLock() {
      return { id: 's1', conversationId: 'c1', lockVersion: 1 };
    },
    async createAgentMessage(conversationId, message) {
      return { id: 'm1', conversationId, ...message };
    },
    async appendDelta() {
      return {};
    },
    async completeTurn() {
      return {};
    },
    async releaseLock() {
      return { id: 's1', conversationId: 'c1', lockVersion: 2 };
    },
    close() {},
  };
  const backend = {
    async initialize(context) {
      this.context = context;
    },
    async newSession() {},
    async prompt(input) {
      prompts.push(input.prompt);
      await this.context.emit({ kind: 'text', content: 'ok', status: 'completed' });
    },
    async cancelPrompt() {},
    async disconnect() {},
  };
  const controller = new SessionController({ core, backend, agentType: 'fake' });
  await controller.start();
  await controller.handleEvent({
    type: 'event',
    event: 'turn.requested',
    payload: {
      conversationId: 'c1',
      turnId: 't2',
      source: 'web',
      agentContent: 'hidden mode prompt',
      message: { content: 'visible prompt', source: 'web', payload: { agentContent: 'hidden mode prompt' } },
    },
  });

  assert.deepEqual(prompts, ['hidden mode prompt']);
});

test('controller reports lifecycle states when CORE supports session updates', async () => {
  const updates = [];
  const core = {
    async createConversation() {
      return { id: 'c1' };
    },
    async bindSession() {
      return { id: 's1', conversationId: 'c1', lockVersion: 0 };
    },
    async updateSession(sessionId, patch) {
      updates.push([sessionId, patch]);
      return { id: sessionId, conversationId: 'c1', lockVersion: 0, ...patch };
    },
    async acquireLock() {
      return { id: 's1', conversationId: 'c1', lockVersion: 1, status: 'running' };
    },
    async createAgentMessage(conversationId, message) {
      return { id: 'm1', conversationId, ...message };
    },
    async appendDelta() {
      return {};
    },
    async completeTurn() {
      return {};
    },
    async releaseLock() {
      return { id: 's1', conversationId: 'c1', lockVersion: 2, status: 'idle' };
    },
    close() {},
  };
  const backend = {
    async initialize(context) {
      this.context = context;
    },
    async newSession() {},
    async prompt() {
      await this.context.emit({ kind: 'text', content: 'ok', status: 'completed' });
    },
    async cancelPrompt() {},
    async disconnect() {},
  };
  const controller = new SessionController({ core, backend, agentType: 'fake' });
  await controller.start();
  await controller.handleEvent({
    type: 'event',
    event: 'turn.requested',
    payload: { conversationId: 'c1', turnId: 't1', source: 'web', message: { content: 'hello', source: 'web' } },
  });
  await controller.stop();

  assert(updates.some((call) => call[1].status === 'initializing'));
  assert(updates.some((call) => call[1].status === 'idle'));
  assert(updates.some((call) => call[1].status === 'pending_turn'));
  assert(updates.some((call) => call[1].status === 'closed'));
});

test('controller forwards permission responses to backend', async () => {
  const responses = [];
  const core = {
    async createConversation() {
      return { id: 'c1' };
    },
    async bindSession() {
      return { id: 's1', conversationId: 'c1', lockVersion: 0 };
    },
    close() {},
  };
  const backend = {
    async initialize(context) {
      this.context = context;
    },
    async newSession() {},
    async prompt() {},
    async cancelPrompt() {},
    async respondToPermission(input) {
      responses.push(input);
    },
    async disconnect() {},
  };
  const controller = new SessionController({ core, backend, agentType: 'fake' });
  await controller.start();
  await controller.handleEvent({
    type: 'event',
    event: 'permission.responded',
    payload: {
      conversationId: 'c1',
      permission: {
        id: 'perm-1',
        response: 'allow',
        toolName: 'shell',
      },
    },
  });

  assert.deepEqual(responses, [
    {
      requestId: 'perm-1',
      response: 'allow',
      allow: true,
      permission: {
        id: 'perm-1',
        response: 'allow',
        toolName: 'shell',
      },
    },
  ]);
});

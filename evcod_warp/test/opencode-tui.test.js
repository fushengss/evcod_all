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

test('opencode tool mirror emits canonical tool payload fields', async () => {
  const calls = [];
  const messages = [
    {
      data: {
        id: 'assistant-tool',
        role: 'assistant',
        parts: [
          {
            id: 'tool-part',
            type: 'tool_call',
            name: 'Read',
            state: { status: 'completed', input: { file: 'README.md' }, output: 'body' },
          },
        ],
        completed: true,
      },
    },
  ];
  const core = {
    async createAgentMessage(conversationId, message) {
      calls.push(['createAgentMessage', conversationId, message]);
      return { id: `message-${calls.length}`, ...message };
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
  controller.currentTurnId = 'turn-tool';

  await controller.syncOnce();

  const toolCall = calls.find((call) => call[0] === 'createAgentMessage' && call[2].kind === 'tool_call')?.[2];
  assert.equal(toolCall.payload.tool_call_id, 'assistant-tool:tool-part');
  assert.equal(toolCall.payload.toolCallId, 'assistant-tool:tool-part');
  assert.equal(toolCall.payload.turn_id, 'turn-tool');
  assert.equal(toolCall.payload.name, 'Read');
  assert.equal(toolCall.payload.toolName, 'Read');
  assert.equal(toolCall.payload.status, 'completed');
  assert.deepEqual(toolCall.payload.input, { file: 'README.md' });
  assert.equal(toolCall.payload.output, 'body');
  assert.equal(toolCall.payload.error, null);
  assert(Object.hasOwn(toolCall.payload, 'raw_provider_payload'));

  const toolResult = calls.find((call) => call[0] === 'createAgentMessage' && call[2].kind === 'tool_result')?.[2];
  assert.equal(toolResult.payload.tool_call_id, 'assistant-tool:tool-part');
  assert.equal(toolResult.payload.status, 'completed');
  assert.equal(toolResult.payload.output, 'body');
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

test('opencode consumes session config changes and uses the new model', async () => {
  const calls = [];
  let relayHandler;
  const core = {
    subscribe(handler) {
      relayHandler = handler;
      return { readyState: 1, addEventListener() {}, close() {} };
    },
    async inputPane(paneId, data) {
      calls.push(['inputPane', paneId, data]);
    },
    async acquireLock(sessionId, owner, turnId, expectedVersion, providerSessionId) {
      calls.push(['acquireLock', sessionId, owner, turnId, expectedVersion, providerSessionId]);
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
    close() {},
  };
  const controller = new OpencodeTuiController({
    core,
    conversationId: 'conversation-1',
    paneId: 'pane-1',
    projectId: 'project-1',
    cwd: process.cwd(),
    model: 'openai/gpt-5.4',
  });
  controller.session = { id: 'session-1' };
  controller.sessionId = 'opencode-session';
  controller.server = {
    async sendMessage(sessionId, prompt, model) {
      calls.push(['sendMessage', sessionId, prompt, model]);
    },
    async listMessages() {
      return [{ info: { id: 'assistant-1', role: 'assistant', time: { completed: 1 } }, parts: [{ id: 'text', type: 'text', text: 'ok' }] }];
    },
  };

  controller.subscribe();
  relayHandler({
    type: 'event',
    event: 'agent.config.changed',
    payload: {
      conversationId: 'conversation-1',
      model: 'anthropic/claude-sonnet-4-6',
      permissionMode: 'ask-first',
      effort: 'high',
      fastMode: true,
      planMode: true,
      source: 'web',
    },
  });
  relayHandler({
    type: 'event',
    event: 'agent.model.changed',
    payload: { conversationId: 'conversation-1', model: 'anthropic/claude-sonnet-4-6', source: 'web' },
  });
  await controller.promptFromChat('hello', 'turn-1', 'web');

  assert.equal(controller.permissionMode, 'ask-first');
  assert.equal(controller.effort, 'high');
  assert.equal(controller.fastMode, true);
  assert.equal(controller.planMode, true);
  assert.deepEqual(calls.find((call) => call[0] === 'inputPane'), ['inputPane', 'pane-1', '/model anthropic/claude-sonnet-4-6\r']);
  assert.equal(calls.filter((call) => call[0] === 'inputPane').length, 1);
  assert.deepEqual(calls.find((call) => call[0] === 'sendMessage'), [
    'sendMessage',
    'opencode-session',
    'hello',
    { providerID: 'anthropic', modelID: 'claude-sonnet-4-6' },
  ]);
});

test('opencode catchUpPending replays every pending web prompt after the last assistant message', async () => {
  const prompts = [];
  const core = {
    async listMessages() {
      return [
        { id: 'old-user', role: 'user', turnId: 'old-turn', content: 'already answered', source: 'web' },
        { id: 'old-assistant', role: 'assistant', turnId: 'old-turn', content: 'done', source: 'agent' },
        { id: 'user-1', role: 'user', turnId: 'turn-1', content: 'first pending', source: 'web' },
        { id: 'user-2', role: 'user', turnId: 'turn-2', content: 'second pending', source: 'web' },
      ];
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
  controller.promptFromChat = async (prompt, turnId, source) => {
    prompts.push([prompt, turnId, source]);
  };

  await controller.catchUpPending();
  await controller.turnQueue;

  assert.deepEqual(prompts, [
    ['first pending', 'turn-1', 'web'],
    ['second pending', 'turn-2', 'web'],
  ]);
});

test('opencode relay web turns run through one serialized queue', async () => {
  const calls = [];
  let relayHandler;
  let concurrent = 0;
  let maxConcurrent = 0;
  const core = {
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
  controller.promptFromChat = async (prompt, turnId, source) => {
    concurrent += 1;
    maxConcurrent = Math.max(maxConcurrent, concurrent);
    calls.push(['start', prompt, turnId, source]);
    await new Promise((resolveWait) => setTimeout(resolveWait, 5));
    calls.push(['end', prompt, turnId, source]);
    concurrent -= 1;
  };

  controller.subscribe();
  relayHandler({
    type: 'event',
    event: 'turn.requested',
    payload: { conversationId: 'conversation-1', turnId: 'turn-1', source: 'web', message: { content: 'first', source: 'web' } },
  });
  relayHandler({
    type: 'event',
    event: 'turn.requested',
    payload: { conversationId: 'conversation-1', turnId: 'turn-2', source: 'web', message: { content: 'second', source: 'web' } },
  });
  await controller.turnQueue;

  assert.equal(maxConcurrent, 1);
  assert.deepEqual(calls, [
    ['start', 'first', 'turn-1', 'web'],
    ['end', 'first', 'turn-1', 'web'],
    ['start', 'second', 'turn-2', 'web'],
    ['end', 'second', 'turn-2', 'web'],
  ]);
});

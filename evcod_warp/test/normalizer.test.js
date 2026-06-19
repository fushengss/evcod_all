import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAcpNotification,
  normalizeClaudeEvent,
  normalizeClaudeTranscriptLine,
  normalizeCodexEvent,
  normalizeCodexTranscriptLine,
  normalizeGeminiTranscriptMessage,
  normalizeQwenTranscriptLine,
} from '../src/normalizer.js';

test('normalizes Claude stream-json assistant blocks', () => {
  const messages = normalizeClaudeEvent({
    type: 'assistant',
    message: { content: [{ type: 'text', text: 'hello' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file: 'a' } }] },
  });
  assert.equal(messages[0].kind, 'text');
  assert.equal(messages[0].content, 'hello');
  assert.equal(messages[1].kind, 'tool_call');
  assert.equal(messages[1].payload.toolCallId, 't1');
  assert.equal(messages[1].payload.toolDetail.type, 'read');
  assert.equal(messages[1].payload.toolDetail.filePath, 'a');
});

test('normalizes tool payloads to a stable cross-provider schema', () => {
  const claude = normalizeClaudeEvent({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'claude-tool', name: 'Read', input: { file: 'a.txt' } }] },
  })[0];
  assertCanonicalToolPayload(claude.payload, {
    toolCallId: 'claude-tool',
    name: 'Read',
    status: 'running',
    input: { file: 'a.txt' },
    output: null,
    error: null,
  });

  const codex = normalizeCodexTranscriptLine({
    type: 'response_item',
    payload: { type: 'function_call', call_id: 'codex-tool', name: 'shell', arguments: '{"cmd":"pwd"}' },
  })[0];
  assertCanonicalToolPayload(codex.payload, {
    toolCallId: 'codex-tool',
    name: 'shell',
    status: 'running',
    input: { cmd: 'pwd' },
    output: null,
    error: null,
  });

  const qwen = normalizeQwenTranscriptLine({
    type: 'assistant',
    message: { role: 'model', parts: [{ functionCall: { id: 'qwen-tool', name: 'read_file', args: { path: 'q.txt' } } }] },
  })[0];
  assertCanonicalToolPayload(qwen.payload, {
    toolCallId: 'qwen-tool',
    name: 'read_file',
    status: 'running',
    input: { path: 'q.txt' },
    output: null,
    error: null,
  });

  const gemini = normalizeGeminiTranscriptMessage({
    type: 'gemini',
    content: [{ functionCall: { id: 'gemini-tool', name: 'web_fetch', args: { url: 'https://example.test' } } }],
  })[0];
  assertCanonicalToolPayload(gemini.payload, {
    toolCallId: 'gemini-tool',
    name: 'web_fetch',
    status: 'running',
    input: { url: 'https://example.test' },
    output: null,
    error: null,
  });

  const acp = normalizeAcpNotification({
    method: 'session/update',
    params: { update: { kind: 'tool_call', toolCallId: 'acp-tool', name: 'grep', input: { pattern: 'needle' } } },
  })[0];
  assertCanonicalToolPayload(acp.payload, {
    toolCallId: 'acp-tool',
    name: 'grep',
    status: 'running',
    input: { pattern: 'needle' },
    output: null,
    error: null,
  });
});

test('normalizes ACP notifications', () => {
  const messages = normalizeAcpNotification({ method: 'session/update', params: { update: { kind: 'thinking', text: 'plan' } } });
  assert.equal(messages[0].kind, 'reasoning');
  assert.equal(messages[0].content, 'plan');
});

test('ignores ACP user echo chunks because CORE already stores user turns', () => {
  const messages = normalizeAcpNotification({
    method: 'session/update',
    params: { update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hello' } } },
  });
  assert.deepEqual(messages, []);
});

test('normalizes ACP assistant chunks as assistant text', () => {
  const messages = normalizeAcpNotification({
    method: 'session/update',
    params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } },
  });
  assert.equal(messages[0].role, 'assistant');
  assert.equal(messages[0].kind, 'text');
  assert.equal(messages[0].content, 'ok');
});

test('normalizes Codex events', () => {
  const messages = normalizeCodexEvent({ type: 'tool_result', output: 'done', status: 'completed' });
  assert.equal(messages[0].kind, 'tool_result');
  assert.equal(messages[0].content, 'done');
  assert.equal(messages[0].payload.toolDetail.type, 'unknown');
  assert.equal(messages[0].payload.toolDetail.output, 'done');
});

test('normalizes Claude transcript assistant, tool result, and usage records', () => {
  const user = normalizeClaudeTranscriptLine({
    type: 'user',
    uuid: 'user-1',
    message: { role: 'user', content: 'typed in claude tui' },
  });
  assert.equal(user[0].role, 'user');
  assert.equal(user[0].kind, 'text');
  assert.equal(user[0].content, 'typed in claude tui');

  const assistant = normalizeClaudeTranscriptLine({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: 'plan' },
        { type: 'tool_use', id: 'tool-1', name: 'Write', input: { file_path: 'hello.txt' } },
        { type: 'text', text: 'done' },
      ],
    },
  });
  assert.deepEqual(assistant.map((message) => message.kind), ['reasoning', 'tool_call', 'text']);
  assert.equal(assistant[0].status, 'completed');
  assert.equal(assistant[1].payload.toolCallId, 'tool-1');
  assert.equal(assistant[1].payload.toolDetail.type, 'write');
  assert.equal(assistant[1].payload.toolDetail.filePath, 'hello.txt');

  const toolResult = normalizeClaudeTranscriptLine({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }] },
  });
  assert.equal(toolResult[0].kind, 'tool_result');
  assert.equal(toolResult[0].payload.toolCallId, 'tool-1');
  assert.equal(toolResult[0].payload.toolDetail.type, 'unknown');

  const usage = normalizeClaudeTranscriptLine({ type: 'result', uuid: 'r1', usage: { input_tokens: 1, output_tokens: 2 } });
  assert.equal(usage[0].kind, 'usage');
  assert.equal(usage[0].finalizesTurn, true);
});

test('normalizes TodoWrite and compaction records into semantic chat items', () => {
  const claudeTodo = normalizeClaudeTranscriptLine({
    type: 'assistant',
    message: {
      content: [
        {
          type: 'tool_use',
          id: 'todo-1',
          name: 'TodoWrite',
          input: {
            todos: [
              { content: 'Inspect sync path', status: 'completed' },
              { content: 'Verify terminal echo', status: 'pending' },
            ],
          },
        },
      ],
    },
  });
  assert.equal(claudeTodo[0].kind, 'todo_list');
  assert.equal(claudeTodo[0].payload.items.length, 2);
  assert.equal(claudeTodo[0].payload.items[0].completed, true);
  assert(claudeTodo[0].content.includes('[ ] Verify terminal echo'));

  const acpTodo = normalizeAcpNotification({
    method: 'session/update',
    params: { update: { kind: 'todo_list', items: ['Bind relay first', { text: 'Mirror transcript', completed: true }] } },
  });
  assert.equal(acpTodo[0].kind, 'todo_list');
  assert.equal(acpTodo[0].payload.items[1].text, 'Mirror transcript');

  const compaction = normalizeAcpNotification({
    method: 'session/update',
    params: { update: { kind: 'compaction', summary: 'Older turns summarized' } },
  });
  assert.equal(compaction[0].kind, 'compaction');
  assert.equal(compaction[0].role, 'system');
  assert.equal(compaction[0].content, 'Older turns summarized');
});

test('normalizes permission request records into visible chat items', () => {
  const messages = normalizeAcpNotification({
    method: 'session/update',
    params: { update: { kind: 'permission_requested', title: 'Approve shell command', command: 'npm test' } },
  });
  assert.equal(messages[0].kind, 'permission');
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[0].status, 'streaming');
  assert(messages[0].content.includes('Approve shell command'));
  assert.equal(messages[0].payload.timelineType, 'permission_request');
});

test('normalizes ask-user and input-form records into interactive chat items', () => {
  const ask = normalizeAcpNotification({
    method: 'session/update',
    params: { update: { kind: 'ask_user', permissionId: 'ask-1', question: 'Which target?', choices: ['respond', 'cancel'] } },
  });
  assert.equal(ask[0].kind, 'ask_user');
  assert.equal(ask[0].role, 'system');
  assert.equal(ask[0].status, 'streaming');
  assert(ask[0].content.includes('Which target?'));
  assert.equal(ask[0].payload.timelineType, 'interactive_request');
  assert.equal(ask[0].payload.interactionType, 'ask_user');

  const form = normalizeAcpNotification({
    method: 'session/update',
    params: {
      update: {
        kind: 'input_form',
        permissionId: 'form-1',
        title: 'Deploy settings',
        fields: [{ name: 'target', label: 'Target', type: 'text' }],
      },
    },
  });
  assert.equal(form[0].kind, 'input_form');
  assert.equal(form[0].payload.interactionType, 'input_form');
  assert.equal(form[0].payload.fields.length, 1);
  assert(form[0].content.includes('Deploy settings'));
});

test('normalizes Codex TodoWrite function calls as todo lists', () => {
  const messages = normalizeCodexTranscriptLine({
    type: 'response_item',
    timestamp: 'todo-1',
    payload: {
      type: 'function_call',
      call_id: 'call-todo',
      name: 'TodoWrite',
      arguments: JSON.stringify({ todos: [{ content: 'Queue pending prompts', status: 'completed' }] }),
    },
  });
  assert.equal(messages[0].kind, 'todo_list');
  assert.equal(messages[0].payload.items[0].text, 'Queue pending prompts');
  assert.equal(messages[0].payload.items[0].completed, true);
});

test('normalizes Codex rollout transcript records', () => {
  // Codex mirrors each user prompt as both an event_msg/user_message and a
  // durable response_item; only the response_item is mirrored to avoid duplicates.
  const user = normalizeCodexTranscriptLine({
    type: 'event_msg',
    timestamp: 'u1',
    payload: { type: 'user_message', message: 'typed in codex tui', images: [], local_images: [], text_elements: [] },
  });
  assert.deepEqual(user, []);

  const responseUser = normalizeCodexTranscriptLine({
    type: 'response_item',
    timestamp: 'u2',
    payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'normal user message' }] },
  });
  assert.equal(responseUser[0].role, 'user');
  assert.equal(responseUser[0].kind, 'text');
  assert.equal(responseUser[0].content, 'normal user message');

  const text = normalizeCodexTranscriptLine({
    type: 'response_item',
    timestamp: 't1',
    payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hello' }] },
  });
  assert.equal(text[0].kind, 'text');
  assert.equal(text[0].content, 'hello');

  const call = normalizeCodexTranscriptLine({
    type: 'response_item',
    payload: { type: 'function_call', call_id: 'call-1', name: 'shell', arguments: '{"cmd":"pwd"}' },
  });
  assert.equal(call[0].kind, 'tool_call');
  assert.deepEqual(call[0].payload.input, { cmd: 'pwd' });
  assert.equal(call[0].payload.toolDetail.type, 'shell');
  assert.equal(call[0].payload.toolDetail.command, 'pwd');

  const result = normalizeCodexTranscriptLine({
    type: 'response_item',
    payload: { type: 'function_call_output', call_id: 'call-1', output: 'ok' },
  });
  assert.equal(result[0].kind, 'tool_result');
  assert.equal(result[0].payload.toolCallId, 'call-1');
  assert.equal(result[0].payload.toolDetail.output, 'ok');

  const complete = normalizeCodexTranscriptLine({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } });
  assert.equal(complete[0].finalizesTurn, true);
});

test('ignores duplicate Codex event_msg messages but keeps reasoning and errors', () => {
  // agent_message duplicates the durable response_item assistant message, so it
  // is ignored to avoid double-mirroring every reply into the web chat.
  const text = normalizeCodexTranscriptLine({
    type: 'event_msg',
    timestamp: 'a1',
    payload: { type: 'agent_message', message: 'assistant event text' },
  });
  assert.deepEqual(text, []);

  const reasoning = normalizeCodexTranscriptLine({
    type: 'event_msg',
    timestamp: 'r1',
    payload: { type: 'agent_reasoning_delta', delta: 'thinking event text' },
  });
  assert.equal(reasoning[0].kind, 'reasoning');
  assert.equal(reasoning[0].content, 'thinking event text');
  assert.equal(reasoning[0].status, 'completed');

  const assistantAlias = normalizeCodexTranscriptLine({
    type: 'event_msg',
    timestamp: 'a2',
    payload: { type: 'assistant_message', message: 'assistant alias text' },
  });
  assert.deepEqual(assistantAlias, []);

  const failed = normalizeCodexTranscriptLine({
    type: 'event_msg',
    timestamp: 'f1',
    payload: { type: 'task_failed', message: 'failed turn' },
  });
  assert.equal(failed[0].kind, 'error');
  assert.equal(failed[0].status, 'failed');
  assert.equal(failed[0].finalizesTurn, true);
});

test('surfaces the Codex active model from turn_context as a session_config signal', () => {
  const cfg = normalizeCodexTranscriptLine({
    type: 'turn_context',
    timestamp: 'tc1',
    payload: { turn_id: 'turn-1', cwd: '/tmp/project', model: 'gpt-5.5', approval_policy: 'never' },
  });
  assert.equal(cfg.length, 1);
  assert.equal(cfg[0].kind, 'session_config');
  assert.deepEqual(cfg[0].payload, { model: 'gpt-5.5', permissionMode: 'ask-first' });

  const none = normalizeCodexTranscriptLine({ type: 'turn_context', payload: { turn_id: 'turn-2' } });
  assert.deepEqual(none, []);
});

test('surfaces Codex approval and effort from turn_context as session config', () => {
  const cfg = normalizeCodexTranscriptLine({
    type: 'turn_context',
    timestamp: 't1',
    payload: { turn_id: 'turn-1', approval_policy: 'never', reasoning_effort: 'medium' },
  });
  assert.equal(cfg[0].kind, 'session_config');
  assert.deepEqual(cfg[0].payload, { permissionMode: 'ask-first', effort: 'medium' });
});

test('ignores synthetic Codex user context records', () => {
  const messages = normalizeCodexTranscriptLine({
    type: 'response_item',
    timestamp: 'ctx1',
    payload: { type: 'message', role: 'user', content: '<environment_context>\n  <cwd>/tmp/project</cwd>\n</environment_context>' },
  });
  assert.deepEqual(messages, []);

  const developer = normalizeCodexTranscriptLine({
    type: 'response_item',
    timestamp: 'dev1',
    payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'internal instruction' }] },
  });
  assert.deepEqual(developer, []);
});

test('normalizes Qwen transcript records', () => {
  const user = normalizeQwenTranscriptLine({
    type: 'user',
    uuid: 'u1',
    message: { role: 'user', parts: [{ text: 'typed in qwen tui' }] },
  });
  assert.equal(user[0].role, 'user');
  assert.equal(user[0].kind, 'text');
  assert.equal(user[0].content, 'typed in qwen tui');

  const messages = normalizeQwenTranscriptLine({
    type: 'assistant',
    uuid: 'a1',
    message: {
      role: 'model',
      parts: [{ text: 'answer' }, { functionCall: { id: 'tool-1', name: 'read_file', args: { path: 'a.txt' } } }],
    },
    usageMetadata: { totalTokenCount: 9 },
  });
  assert.deepEqual(messages.map((message) => message.kind), ['text', 'tool_call', 'usage']);
  assert.equal(messages[1].payload.toolName, 'read_file');
  assert.equal(messages[1].payload.toolDetail.type, 'read');
  assert.equal(messages[1].payload.toolDetail.filePath, 'a.txt');
  assert.equal(messages[2].finalizesTurn, true);

  const result = normalizeQwenTranscriptLine({
    type: 'tool_result',
    message: { role: 'user', parts: [{ functionResponse: { id: 'tool-1', name: 'read_file', response: { output: 'body' } } }] },
  });
  assert.equal(result[0].kind, 'tool_result');
  assert.equal(result[0].content, 'body');
  assert.equal(result[0].payload.toolDetail.content, 'body');
});

test('normalizes Gemini chat-file messages', () => {
  const user = normalizeGeminiTranscriptMessage({ type: 'user', id: 'u1', content: [{ text: 'typed in gemini tui' }] });
  assert.equal(user[0].role, 'user');
  assert.equal(user[0].kind, 'text');
  assert.equal(user[0].content, 'typed in gemini tui');

  const messages = normalizeGeminiTranscriptMessage({
    id: 'm1',
    type: 'gemini',
    thoughts: [{ subject: 'plan', description: 'inspect' }],
    content: 'answer',
    tokens: { input: 2, output: 3, total: 5 },
  });
  assert.deepEqual(messages.map((message) => message.kind), ['reasoning', 'text', 'usage']);
  assert.equal(messages[0].content, 'plan\ninspect');
  assert.equal(messages[2].finalizesTurn, true);

  const toolMessages = normalizeGeminiTranscriptMessage({
    id: 'm2',
    type: 'gemini',
    content: [{ functionCall: { id: 'tool-1', name: 'web_fetch', args: { url: 'https://example.test' } } }],
  });
  assert.equal(toolMessages[0].payload.toolDetail.type, 'fetch');
  assert.equal(toolMessages[0].payload.toolDetail.url, 'https://example.test');
});

function assertCanonicalToolPayload(payload, expected) {
  assert.equal(payload.timelineType, 'tool_call');
  assert.equal(payload.tool_call_id, expected.toolCallId);
  assert.equal(payload.toolCallId, expected.toolCallId);
  assert.equal(payload.name, expected.name);
  assert.equal(payload.toolName, expected.name);
  assert.equal(payload.status, expected.status);
  assert.deepEqual(payload.input, expected.input);
  assert.deepEqual(payload.output, expected.output);
  assert.deepEqual(payload.error, expected.error);
  assert(Object.hasOwn(payload, 'turn_id'));
  assert(Object.hasOwn(payload, 'started_at'));
  assert(Object.hasOwn(payload, 'completed_at'));
  assert(Object.hasOwn(payload, 'raw_provider_payload'));
  assert(Object.hasOwn(payload, 'rawProviderPayload'));
}

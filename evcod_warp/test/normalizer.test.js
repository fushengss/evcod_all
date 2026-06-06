import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAcpNotification, normalizeClaudeEvent, normalizeCodexEvent } from '../src/normalizer.js';

test('normalizes Claude stream-json assistant blocks', () => {
  const messages = normalizeClaudeEvent({
    type: 'assistant',
    message: { content: [{ type: 'text', text: 'hello' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file: 'a' } }] },
  });
  assert.equal(messages[0].kind, 'text');
  assert.equal(messages[0].content, 'hello');
  assert.equal(messages[1].kind, 'tool_call');
  assert.equal(messages[1].payload.toolCallId, 't1');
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
});

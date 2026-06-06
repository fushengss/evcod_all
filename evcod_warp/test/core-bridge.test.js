import test from 'node:test';
import assert from 'node:assert/strict';
import { CoreBridge } from '../src/core-bridge.js';

test('CoreBridge sends auth and lock requests with expected body', async () => {
  const requests = [];
  const bridge = new CoreBridge({
    coreUrl: 'http://core.test/',
    apiKey: 'secret',
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return jsonResponse({ ok: true });
    },
  });

  await bridge.acquireLock('session-1', 'web', 'turn-1', 3);

  assert.equal(requests[0].url, 'http://core.test/api/agent/sessions/session-1/lock');
  assert.equal(requests[0].init.method, 'POST');
  assert.equal(requests[0].init.headers.authorization, 'Bearer secret');
  assert.deepEqual(JSON.parse(requests[0].init.body), { owner: 'web', turnId: 'turn-1', expectedVersion: 3 });
});

test('CoreBridge sends terminal-origin user messages', async () => {
  const requests = [];
  const bridge = new CoreBridge({
    coreUrl: 'http://core.test',
    apiKey: 'secret',
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return jsonResponse({ messages: [] });
    },
  });

  await bridge.sendUserMessage('conversation-1', 'hello', 'terminal');

  assert.equal(requests[0].url, 'http://core.test/api/conversations/conversation-1/messages');
  assert.deepEqual(JSON.parse(requests[0].init.body), { content: 'hello', source: 'terminal' });
});

test('CoreBridge raises response errors', async () => {
  const bridge = new CoreBridge({
    coreUrl: 'http://core.test',
    apiKey: 'secret',
    fetchImpl: async () => ({
      ok: false,
      status: 409,
      statusText: 'Conflict',
      json: async () => ({ message: 'locked' }),
    }),
  });

  await assert.rejects(() => bridge.releaseLock('session-1', 'terminal'), /locked/);
});

function jsonResponse(body) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  };
}

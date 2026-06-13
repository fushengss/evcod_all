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

  await bridge.acquireLock('session-1', 'web', 'turn-1', 3, 'provider-session-1');

  assert.equal(requests[0].url, 'http://core.test/api/agent/sessions/session-1/lock');
  assert.equal(requests[0].init.method, 'POST');
  assert.equal(requests[0].init.headers.authorization, 'Bearer secret');
  assert.deepEqual(JSON.parse(requests[0].init.body), { owner: 'web', turnId: 'turn-1', expectedVersion: 3, providerSessionId: 'provider-session-1' });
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

test('CoreBridge exposes timeline, permission, and queue protocol endpoints', async () => {
  const requests = [];
  const bridge = new CoreBridge({
    coreUrl: 'http://core.test',
    apiKey: 'secret',
    fetchImpl: async (url, init = {}) => {
      requests.push({ url, init });
      return jsonResponse({ ok: true });
    },
  });

  await bridge.listTimeline('conversation-1', { afterSeq: 7, limit: 25 });
  await bridge.createPermission('conversation-1', { id: 'perm-1', action: 'run tests' });
  await bridge.respondPermission('conversation-1', 'perm-1', 'allow', 'web');
  await bridge.enqueueMessage('conversation-1', { content: 'later', scheduledAt: '2099-01-01T00:00:00Z' });
  await bridge.sendQueuedMessage('conversation-1', 'queue-1');
  await bridge.cancelQueuedMessage('conversation-1', 'queue-2');
  await bridge.rejectTurn('conversation-1', 'turn-1', 'bridge-1', 'declined');
  await bridge.retryTurn('conversation-1', 'turn-1', 'web');
  await bridge.updateSession('session-1', { status: 'initializing', statusReason: 'startup', providerSessionId: 'provider-1' });

  assert.equal(requests[0].url, 'http://core.test/api/conversations/conversation-1/timeline?afterSeq=7&limit=25');
  assert.equal(requests[1].url, 'http://core.test/api/conversations/conversation-1/permissions');
  assert.deepEqual(JSON.parse(requests[1].init.body), { id: 'perm-1', action: 'run tests' });
  assert.equal(requests[2].url, 'http://core.test/api/conversations/conversation-1/permissions/perm-1/respond');
  assert.deepEqual(JSON.parse(requests[2].init.body), { response: 'allow', responder: 'web' });
  assert.equal(requests[3].url, 'http://core.test/api/conversations/conversation-1/queue');
  assert.deepEqual(JSON.parse(requests[3].init.body), { content: 'later', source: 'web', scheduledAt: '2099-01-01T00:00:00Z' });
  assert.equal(requests[4].url, 'http://core.test/api/conversations/conversation-1/queue/queue-1/send');
  assert.equal(requests[5].url, 'http://core.test/api/conversations/conversation-1/queue/queue-2/cancel');
  assert.equal(requests[6].url, 'http://core.test/api/conversations/conversation-1/turns/turn-1/reject');
  assert.deepEqual(JSON.parse(requests[6].init.body), { consumerId: 'bridge-1', reason: 'declined' });
  assert.equal(requests[7].url, 'http://core.test/api/conversations/conversation-1/turns/turn-1/retry');
  assert.deepEqual(JSON.parse(requests[7].init.body), { source: 'web' });
  assert.equal(requests[8].url, 'http://core.test/api/agent/sessions/session-1');
  assert.deepEqual(JSON.parse(requests[8].init.body), { status: 'initializing', statusReason: 'startup', providerSessionId: 'provider-1' });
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

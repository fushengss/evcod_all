import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

const base = process.env.EVCOD_CORE_URL ?? 'http://127.0.0.1:10065';
const apiKey =
  process.env.EVCOD_API_KEY ??
  (await readFile(new URL('../.tmp/e2e-key.txt', import.meta.url), 'utf8')).trim();
const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERT FAILED: ${message}`);
  }
}

async function api(path, init = {}) {
  return apiAs(apiKey, path, init);
}

async function apiAs(key, path, init = {}) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { ...headers, authorization: `Bearer ${key}`, ...(init.headers ?? {}) },
  });
  if (!response.ok) {
    throw new Error(`${path} -> ${response.status} ${await response.text()}`);
  }
  if (response.status === 204) {
    return null;
  }
  return response.json();
}

async function statusAs(key, path, init = {}) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { ...headers, authorization: `Bearer ${key}`, ...(init.headers ?? {}) },
  });
  await response.text().catch(() => '');
  return response.status;
}

async function waitForTerminalText(paneId, expected) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const snapshot = await api(`/api/terminal/panes/${paneId}/snapshot`);
    const text = Buffer.from(snapshot.data, snapshot.encoding).toString('utf8');
    if (text.includes(expected)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`terminal did not emit ${expected}`);
}

async function waitForTerminalReady(paneId) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const snapshot = await api(`/api/terminal/panes/${paneId}/snapshot`);
    const text = Buffer.from(snapshot.data, snapshot.encoding).toString('utf8');
    if (text.includes('evcod Go terminal') && /[$%#>] ?/.test(text)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('terminal initial prompt did not render');
}

async function waitForQueuedStatus(conversationId, messageId, status) {
  const deadline = Date.now() + 10_000;
  let items = [];
  while (Date.now() < deadline) {
    items = await api(`/api/conversations/${conversationId}/queue`);
    const item = items.find((entry) => entry.id === messageId);
    if (item?.status === status) return item;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`queued message ${messageId} did not reach ${status}; queue=${JSON.stringify(items)}`);
}

const root = await mkdtemp(join(tmpdir(), 'evcod-core-smoke-'));
let paneId;
let projectId;

try {
  await writeFile(join(root, 'README.md'), '# Core smoke\n', 'utf8');
  await exec('git', ['init'], { cwd: root });
  await exec('git', ['config', 'user.email', 'smoke@example.test'], { cwd: root });
  await exec('git', ['config', 'user.name', 'Smoke Test'], { cwd: root });
  await exec('git', ['add', '-A'], { cwd: root });
  await exec('git', ['commit', '-m', 'initial'], { cwd: root });

  const system = await api('/api/system');
  assert(system.protocolVersion === 1, 'system protocol version is exposed');
  assert(system.capabilities?.terminal === true, 'terminal capability is enabled');
  assert(system.capabilities?.auditLog === true, 'audit log capability is enabled');
  assert(system.capabilities?.tokenScopes === true, 'token scope capability is enabled');
  const runtime = await api('/api/settings/runtime');
  assert(runtime.bind && runtime.dbPath, 'runtime settings expose bind and database path');
  assert(runtime.capabilities?.websocketRpc === true, 'runtime settings expose capabilities');

  const project = await api('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: 'Core Smoke Project', path: root }),
  });
  projectId = project.id;
  assert(project.id && project.path === root, 'project can be created');

  const q = (extra = {}) => `?${new URLSearchParams({ projectId: project.id, ...extra })}`;
  const readOnlyToken = await api('/api/tokens', {
    method: 'POST',
    body: JSON.stringify({ name: 'Smoke read only', scopes: ['read-only'] }),
  });
  assert(readOnlyToken.token && !readOnlyToken.tokenHash && readOnlyToken.scopes.includes('read-only'), 'read-only token is created without exposing token hash');
  await apiAs(readOnlyToken.token, '/api/system');
  const readOnlyWriteStatus = await statusAs(readOnlyToken.token, '/api/files/create', {
    method: 'POST',
    body: JSON.stringify({ projectId: project.id, path: 'read-only-denied.txt', content: 'nope\n' }),
  });
  assert(readOnlyWriteStatus === 403, 'read-only token cannot write files');
  const terminalToken = await api('/api/tokens', {
    method: 'POST',
    body: JSON.stringify({ name: 'Smoke terminal', scopes: ['terminal'] }),
  });
  const scopedPane = await apiAs(terminalToken.token, '/api/terminal/panes', {
    method: 'POST',
    body: JSON.stringify({ projectId: project.id, rows: 12, cols: 80 }),
  });
  assert(scopedPane.id && scopedPane.cwd === root, 'terminal-scoped token can create terminals');
  await apiAs(terminalToken.token, `/api/terminal/panes/${scopedPane.id}`, { method: 'DELETE' });
  const listedTokens = await api('/api/tokens');
  assert(listedTokens.some((item) => item.id === readOnlyToken.id && !item.token && !item.tokenHash), 'token listing redacts token material');
  await api(`/api/tokens/${readOnlyToken.id}/revoke`, { method: 'POST', body: JSON.stringify({}) });
  const revokedStatus = await statusAs(readOnlyToken.token, '/api/system');
  assert(revokedStatus === 401, 'revoked token is rejected');

  await api('/api/files/mkdir', {
    method: 'POST',
    body: JSON.stringify({ projectId: project.id, path: 'src' }),
  });
  await api('/api/files/create', {
    method: 'POST',
    body: JSON.stringify({
      projectId: project.id,
      path: 'src/smoke.txt',
      content: 'created by core smoke\n',
    }),
  });
  const file = await api(`/api/files/read${q({ path: 'src/smoke.txt' })}`);
  assert(file.content.includes('created by core smoke'), 'file create/read works');

  const listing = await api(`/api/files/list${q({ path: 'src' })}`);
  assert(listing.some((entry) => entry.path === 'src/smoke.txt'), 'relative file listing works');

  const status = await api(`/api/git/status${q()}`);
  assert(status.files.some((entry) => entry.path === 'src/smoke.txt'), 'git status sees new file');
  await api('/api/git/stage', {
    method: 'POST',
    body: JSON.stringify({ projectId: project.id, paths: ['src/smoke.txt'] }),
  });
  await api('/api/git/commit', {
    method: 'POST',
    body: JSON.stringify({ projectId: project.id, message: 'core smoke file api commit' }),
  });

  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ projectId: project.id, title: 'Core smoke conversation' }),
  });
  const turn = await api(`/api/conversations/${conversation.id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content: 'verify core smoke' }),
  });
  assert(Array.isArray(turn.messages) && turn.messages.length === 1, 'conversation user turn persists');
  assert(turn.messages[0].role === 'user' && turn.messages[0].source === 'web', 'core does not synthesize an assistant reply');
  const turnId = turn.messages[0].turnId;
  const turns = await api(`/api/conversations/${conversation.id}/turns`);
  assert(turns.some((item) => item.id === turnId && item.status === 'requested'), 'turn state is persisted as requested');
  await api(`/api/conversations/${conversation.id}/turns/${turnId}/complete`, {
    method: 'POST',
    body: JSON.stringify({ status: 'failed' }),
  });
  const retry = await api(`/api/conversations/${conversation.id}/turns/${turnId}/retry`, {
    method: 'POST',
    body: JSON.stringify({ source: 'web' }),
  });
  assert(retry.queuedMessage.status === 'consumed' && retry.queuedMessage.consumedAt, 'failed turn retry consumes a queued message');
  assert(retry.messages[0].content === 'verify core smoke' && retry.messages[0].turnId !== turnId, 'failed turn retry creates a new user turn');
  assert(retry.sourceTurn.payload.retryTurnId === retry.messages[0].turnId, 'failed turn records retry linkage');
  const rejectedTurn = await api(`/api/conversations/${conversation.id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content: 'reject core smoke' }),
  });
  const rejectedTurnId = rejectedTurn.messages[0].turnId;
  const rejected = await api(`/api/conversations/${conversation.id}/turns/${rejectedTurnId}/reject`, {
    method: 'POST',
    body: JSON.stringify({ consumerId: 'core-smoke', reason: 'declined by smoke' }),
  });
  assert(rejected.status === 'rejected' && rejected.consumerId === 'core-smoke', 'turn reject endpoint records rejected consumer');
  const timeline = await api(`/api/conversations/${conversation.id}/timeline`);
  assert(timeline.some((item) => item.kind === 'turn.requested' && item.turnId === turnId), 'timeline records requested turn');
  assert(timeline.some((item) => item.kind === 'turn.failed' && item.turnId === turnId), 'timeline records failed turn');
  assert(timeline.some((item) => item.kind === 'turn.rejected' && item.turnId === rejectedTurnId), 'timeline records rejected turn');
  assert(timeline.some((item) => item.kind === 'turn.retried' && item.turnId === turnId), 'timeline records retried turn');
  assert(timeline.every((item) => item.seq > 0 && item.epoch && item.createdAt), 'timeline exposes seq/epoch timestamps');
  const afterFirst = await api(`/api/conversations/${conversation.id}/timeline?afterSeq=${timeline[0].seq}`);
  assert(afterFirst.length === timeline.length - 1 && afterFirst[0].seq > timeline[0].seq, 'timeline cursor fetch works');

  const permission = await api(`/api/conversations/${conversation.id}/permissions`, {
    method: 'POST',
    body: JSON.stringify({
      id: 'core-smoke-permission',
      turnId,
      toolName: 'shell',
      action: 'echo CORE_SMOKE_PERMISSION_OK',
      choices: ['allow', 'deny'],
      risk: 'low',
    }),
  });
  assert(permission.status === 'pending', 'permission request is persisted as pending');
  const permissionResponse = await api(`/api/conversations/${conversation.id}/permissions/core-smoke-permission/respond`, {
    method: 'POST',
    body: JSON.stringify({ response: 'allow', responder: 'smoke' }),
  });
  assert(permissionResponse.status === 'responded' && permissionResponse.response === 'allow', 'permission response closes the request');

  await api(`/api/conversations/${conversation.id}/agent/messages`, {
    method: 'POST',
    body: JSON.stringify({
      role: 'system',
      kind: 'ask_user',
      content: 'Pick smoke target',
      turnId,
      payload: { permissionId: 'core-smoke-ask', question: 'Which smoke target?' },
    }),
  });
  await api(`/api/conversations/${conversation.id}/agent/messages`, {
    method: 'POST',
    body: JSON.stringify({
      role: 'system',
      kind: 'input_form',
      content: 'Smoke form',
      turnId,
      payload: {
        permissionId: 'core-smoke-form',
        fields: [{ name: 'target', label: 'Target', type: 'text' }],
      },
    }),
  });
  const interactionRequests = await api(`/api/conversations/${conversation.id}/permissions`);
  const askRequest = interactionRequests.find((item) => item.id === 'core-smoke-ask');
  const formRequest = interactionRequests.find((item) => item.id === 'core-smoke-form');
  assert(askRequest?.status === 'pending' && askRequest?.payload?.interactionType === 'ask_user', 'ask-user agent message becomes a pending request');
  assert(formRequest?.status === 'pending' && formRequest?.payload?.interactionType === 'input_form', 'input-form agent message becomes a pending request');

  const queued = await api(`/api/conversations/${conversation.id}/queue`, {
    method: 'POST',
    body: JSON.stringify({ content: 'queued smoke prompt', source: 'web' }),
  });
  assert(queued.status === 'queued', 'queued message is persisted');
  const sentQueued = await api(`/api/conversations/${conversation.id}/queue/${queued.id}/send`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  assert(sentQueued.queuedMessage.status === 'consumed' && sentQueued.messages[0].content === 'queued smoke prompt', 'queued message can be sent now');
  const scheduled = await api(`/api/conversations/${conversation.id}/queue`, {
    method: 'POST',
    body: JSON.stringify({
      content: 'scheduled smoke prompt',
      source: 'web',
      scheduledAt: new Date(Date.now() - 2000).toISOString(),
    }),
  });
  assert(scheduled.status === 'scheduled', 'scheduled message is persisted');
  const consumedScheduled = await waitForQueuedStatus(conversation.id, scheduled.id, 'consumed');
  assert(consumedScheduled.turnId && consumedScheduled.consumedAt, 'due scheduled message is consumed automatically');
  const scheduledMessages = await api(`/api/conversations/${conversation.id}/messages`);
  assert(scheduledMessages.some((item) => item.content === 'scheduled smoke prompt' && item.turnId === consumedScheduled.turnId), 'due scheduled message creates a user turn');

  const pane = await api('/api/terminal/panes', {
    method: 'POST',
    body: JSON.stringify({ projectId: project.id, rows: 24, cols: 100 }),
  });
  paneId = pane.id;
  assert(pane.cwd === root, 'terminal starts in project cwd');
  await waitForTerminalReady(paneId);
  const agentSession = await api('/api/agent/sessions', {
    method: 'POST',
    body: JSON.stringify({ conversationId: conversation.id, paneId, agentType: 'fake' }),
  });
  assert(agentSession.status === 'idle', 'agent session starts idle after bind');
  const initializingSession = await api(`/api/agent/sessions/${agentSession.id}`, {
    method: 'PUT',
    body: JSON.stringify({ status: 'initializing', statusReason: 'smoke startup' }),
  });
  assert(initializingSession.status === 'initializing' && initializingSession.statusReason === 'smoke startup', 'agent lifecycle update records initializing');
  const lockedSession = await api(`/api/agent/sessions/${agentSession.id}/lock`, {
    method: 'POST',
    body: JSON.stringify({ owner: 'web', turnId, providerSessionId: 'smoke-provider-session' }),
  });
  assert(lockedSession.status === 'running' && lockedSession.providerSessionId === 'smoke-provider-session', 'agent lock records running provider session');
  const releasedSession = await api(`/api/agent/sessions/${agentSession.id}/release`, {
    method: 'POST',
    body: JSON.stringify({ owner: 'web', status: 'idle' }),
  });
  assert(releasedSession.status === 'idle' && !releasedSession.lockOwner, 'agent release returns session to idle');
  const closedSession = await api(`/api/agent/sessions/${agentSession.id}`, {
    method: 'PUT',
    body: JSON.stringify({ status: 'closed', statusReason: 'smoke done' }),
  });
  assert(closedSession.status === 'closed' && closedSession.statusReason === 'smoke done', 'agent lifecycle update records closed');
  await api(`/api/terminal/panes/${paneId}/input`, {
    method: 'POST',
    body: JSON.stringify({ data: 'echo CORE_SMOKE_TERMINAL_OK\r', encoding: 'utf8' }),
  });
  await waitForTerminalText(paneId, 'CORE_SMOKE_TERMINAL_OK');
  const auditLogs = await api('/api/audit/logs?limit=50');
  const auditActions = new Set(auditLogs.map((entry) => entry.action));
  assert(auditActions.has('file.create'), 'audit log records file creation');
  assert(auditActions.has('git.stage'), 'audit log records git stage');
  assert(auditActions.has('git.commit'), 'audit log records git commit');
  assert(auditActions.has('terminal.input'), 'audit log records terminal input');
  const terminalAudit = auditLogs.find((entry) => entry.action === 'terminal.input' && entry.paneId === paneId);
  assert(terminalAudit?.metadata?.bytes > 0 && !JSON.stringify(terminalAudit).includes('CORE_SMOKE_TERMINAL_OK'), 'terminal audit records byte length without command payload');
  await api(`/api/terminal/panes/${paneId}`, { method: 'DELETE' });
  paneId = undefined;

  console.log('core api smoke ok');
} finally {
  if (paneId) {
    await api(`/api/terminal/panes/${paneId}`, { method: 'DELETE' }).catch(() => {});
  }
  if (projectId) {
    await api(`/api/projects/${projectId}`, { method: 'DELETE' }).catch(() => {});
  }
  await rm(root, { recursive: true, force: true });
}

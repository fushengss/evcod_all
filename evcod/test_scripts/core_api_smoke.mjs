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
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers ?? {}) },
  });
  if (!response.ok) {
    throw new Error(`${path} -> ${response.status} ${await response.text()}`);
  }
  if (response.status === 204) {
    return null;
  }
  return response.json();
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

  const pane = await api('/api/terminal/panes', {
    method: 'POST',
    body: JSON.stringify({ projectId: project.id, rows: 24, cols: 100 }),
  });
  paneId = pane.id;
  assert(pane.cwd === root, 'terminal starts in project cwd');
  await waitForTerminalReady(paneId);
  await api(`/api/terminal/panes/${paneId}/input`, {
    method: 'POST',
    body: JSON.stringify({ data: 'echo CORE_SMOKE_TERMINAL_OK\r', encoding: 'utf8' }),
  });
  await waitForTerminalText(paneId, 'CORE_SMOKE_TERMINAL_OK');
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

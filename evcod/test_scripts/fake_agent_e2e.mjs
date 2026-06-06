import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const warpRoot = resolve(root, '..', 'evcod_warp');
const warpBin = resolve(warpRoot, 'bin', 'evcod-warp.js');
const base = process.env.EVCOD_CORE_URL ?? 'http://127.0.0.1:10065';
const apiKey =
  process.env.EVCOD_API_KEY ??
  (await readFile(new URL('../.tmp/e2e-key.txt', import.meta.url), 'utf8')).trim();
const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };

async function api(path, init = {}) {
  const response = await fetch(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  if (!response.ok) throw new Error(`${path} -> ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

async function waitFor(predicate, label, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const conversation = await api('/api/conversations', {
  method: 'POST',
  body: JSON.stringify({ title: 'Fake agent E2E' }),
});

const child = spawn(process.execPath, [warpBin, 'fake', '--core', base, '--api-key', apiKey, '--conversation', conversation.id, '--terminal'], {
  cwd: warpRoot,
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});

let output = '';
child.stdout.on('data', (chunk) => {
  output += chunk.toString();
});
child.stderr.on('data', (chunk) => {
  output += chunk.toString();
});

try {
  await waitFor(() => output.includes(`bound to conversation ${conversation.id}`), 'wrapper binding');

  const turn = await api(`/api/conversations/${conversation.id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content: 'fake e2e ping' }),
  });
  if (!Array.isArray(turn.messages) || turn.messages[0]?.source !== 'web') {
    throw new Error('Web-origin message was not persisted correctly');
  }

  const assistant = await waitFor(async () => {
    const messages = await api(`/api/conversations/${conversation.id}/messages`);
    return messages.find((message) => message.role === 'assistant' && message.content.includes('fake e2e ping'));
  }, 'fake assistant response');

  if (assistant.status !== 'completed') {
    throw new Error(`Expected completed assistant message, got ${assistant.status}`);
  }

  const sessions = await api(`/api/agent/sessions?${new URLSearchParams({ conversationId: conversation.id })}`);
  if (sessions[0]?.lockOwner) {
    throw new Error(`Expected released lock, got ${sessions[0].lockOwner}`);
  }

  console.log('fake agent e2e ok');
} finally {
  child.stdin.end('/exit\n');
  child.kill();
}

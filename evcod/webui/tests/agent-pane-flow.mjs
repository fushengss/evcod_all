import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

const keyPath = new URL('../../.tmp/e2e-key.txt', import.meta.url);
const apiKey = (process.env.EVCOD_API_KEY ?? (await readFile(keyPath, 'utf8'))).trim();
const coreBase = process.env.EVCOD_CORE_URL ?? 'http://127.0.0.1:10065';
const webBase = process.env.EVCOD_WEB_URL ?? 'http://127.0.0.1:10066';
const projectRoot = resolve(fileURLToPath(new URL(`../../.tmp/agent-pane-flow-${Date.now()}`, import.meta.url)));
const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERT FAILED: ${message}`);
}

async function api(path, init = {}) {
  const response = await fetch(`${coreBase}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers ?? {}) },
  });
  if (!response.ok) throw new Error(`${path} -> ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

async function waitForNewPane(beforeIds) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const panes = await api('/api/terminal/panes');
    const pane = panes.find((item) => !beforeIds.has(item.id));
    if (pane) return pane;
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error('Timed out waiting for new pane');
}

async function waitForPaneText(paneId, expected) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const snapshot = await api(`/api/terminal/panes/${paneId}/snapshot`);
    const text = Buffer.from(snapshot.data, snapshot.encoding).toString('utf8');
    if (text.includes(expected)) return text;
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error(`Timed out waiting for terminal text: ${expected}`);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function selectSession(page, title) {
  const section = page.locator('.side-section').filter({
    has: page.locator('.side-heading-toggle', { hasText: 'Sessions' }),
  }).first();
  await section.waitFor();
  const toggle = section.locator('.side-heading-toggle').first();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
  }
  const row = section.getByRole('button', { name: new RegExp(escapeRegExp(title)) }).first();
  await row.waitFor();
  await row.click();
}

let browser;
const paneIds = [];
let projectId;

try {
  await mkdir(projectRoot, { recursive: true });
  await writeFile(resolve(projectRoot, 'README.md'), '# Agent pane flow\n', 'utf8');
  const project = await api('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: 'Agent Pane Flow', path: projectRoot }),
  });
  projectId = project.id;

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  page.setDefaultTimeout(20_000);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.addInitScript(({ key, endpoint, activeProjectId }) => {
    localStorage.setItem(
      'evcod-webui',
      JSON.stringify({
        state: {
          connections: [{ id: 'local', alias: 'Local core', endpoint, apiKey: key }],
          activeCoreId: 'local',
          activeProjectId,
          mode: 'terminal',
          paneViews: {},
        },
        version: 0,
      }),
    );
  }, { key: apiKey, endpoint: coreBase, activeProjectId: project.id });

  await page.goto(webBase, { waitUntil: 'domcontentloaded' });
  await page.locator('.samuxy-shell').waitFor();
  await page.getByText('Agent Pane Flow').first().click();

  const beforeFirst = new Set((await api('/api/terminal/panes')).map((pane) => pane.id));
  await page.getByRole('button', { name: /New pane/i }).click();
  const paneA = await waitForNewPane(beforeFirst);
  paneIds.push(paneA.id);
  await page.locator('.terminal-host .xterm').waitFor();

  const beforeSecond = new Set((await api('/api/terminal/panes')).map((pane) => pane.id));
  await page.getByRole('button', { name: /New pane/i }).click();
  const paneB = await waitForNewPane(beforeSecond);
  paneIds.push(paneB.id);

  await api(`/api/terminal/panes/${paneB.id}/input`, {
    method: 'POST',
    body: JSON.stringify({ data: 'echo PANE_B_TERMINAL_OK\r', encoding: 'utf8' }),
  });
  await page.waitForFunction(
    () => document.querySelector('.terminal-host .xterm-rows')?.textContent?.includes('PANE_B_TERMINAL_OK'),
    undefined,
    { timeout: 15_000 },
  );

  await page.locator('.term-tab-main').nth(0).click();
  await page.locator('.title-actions').getByRole('button', { name: /^Chat$/ }).click();
  await expect(page.getByText('No messages')).toBeVisible();
  const fakeConversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ projectId: project.id, title: 'Fake pane fixture' }),
  });
  await api('/api/agent/launch', {
    method: 'POST',
    body: JSON.stringify({ conversationId: fakeConversation.id, paneId: paneA.id, agentType: 'fake' }),
  });
  await waitForPaneText(paneA.id, 'evcod-warp fake bound to conversation');
  await page.getByRole('button', { name: 'Sync' }).click();
  await selectSession(page, 'Fake pane fixture');
  await expect(page.locator('.agent-state')).toContainText(/fake \/ idle|fake \/ running/);
  await expect(page.getByRole('button', { name: 'Add attachment' })).toBeVisible();
  await expect(page.locator('.composer-chip select')).toHaveCount(0);
  await expect(page.getByLabel('AI Agent type')).toBeVisible();
  await expect(page.getByLabel('AI Agent model')).toBeVisible();
  await expect(page.getByLabel('Thinking effort')).toBeVisible();
  await expect(page.getByLabel('Permission mode')).toBeVisible();
  await page.getByLabel('AI Agent type').click();
  await expect(page.getByRole('listbox', { name: 'AI Agent type' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByLabel('AI Agent model').click();
  await expect(page.getByRole('listbox', { name: 'AI Agent model' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Toggle fast mode' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Toggle plan mode' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Conversation summary' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Context summary' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Usage summary' })).toBeVisible();
  await page.getByRole('button', { name: 'Conversation summary' }).click();
  await expect(page.getByRole('dialog', { name: 'Conversation summary' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Context summary' }).click();
  await expect(page.getByRole('dialog', { name: 'Context summary' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Usage summary' }).click();
  await expect(page.getByRole('dialog', { name: 'Usage summary' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Toggle fast mode' }).click();
  await page.getByRole('button', { name: 'Toggle plan mode' }).click();
  await page.getByRole('textbox', { name: 'Send a prompt' }).fill('mode-check');
  await page.getByRole('button', { name: /^Send$/ }).click();
  await page.getByText('Fast mode: prioritize').waitFor();
  await page.getByText('Plan mode: produce').waitFor();
  await expect(page.locator('.chat-user-bubble', { hasText: 'mode-check' })).toHaveCount(1);
  const modeMessages = await api(`/api/conversations/${fakeConversation.id}/messages`);
  const modeMessage = modeMessages.find((message) => message.content === 'mode-check');
  assert(modeMessage?.payload?.agentContent?.includes('EVCOD turn controls'), 'mode message carries hidden agentContent');
  assert(modeMessage.payload.agentContent.includes('User request:\nmode-check'), 'hidden agentContent keeps visible prompt as user request');
  await expect(page.getByRole('button', { name: 'Toggle fast mode' })).toBeEnabled();
  await page.getByRole('button', { name: 'Toggle fast mode' }).click();
  await page.getByRole('button', { name: 'Toggle plan mode' }).click();

  await page.getByRole('textbox', { name: 'Send a prompt' }).fill('pane-a-sync');
  await page.getByRole('button', { name: /^Send$/ }).click();
  await page.getByText('Fake fake received: pane-a-sync').waitFor();

  await page.locator('.title-actions').getByRole('button', { name: /^Terminal$/ }).click();
  await page.waitForFunction(
    () => document.querySelector('.terminal-host .xterm-rows')?.textContent?.includes('evcod-warp fake bound to conversation'),
    undefined,
    { timeout: 15_000 },
  );
  await api(`/api/terminal/panes/${paneA.id}/input`, {
    method: 'POST',
    body: JSON.stringify({ data: 'pane-a-terminal\r', encoding: 'utf8' }),
  });
  await page.locator('.title-actions').getByRole('button', { name: /^Chat$/ }).click();
  await page.getByText('pane-a-terminal', { exact: true }).waitFor();
  await page.getByText('Fake fake received: pane-a-terminal').waitFor();
  await expect(page.locator('.chat-user', { hasText: 'pane-a-terminal' })).toContainText('terminal');

  await page.getByRole('textbox', { name: 'Send a prompt' }).fill('link-check README.md:1');
  await page.getByRole('button', { name: /^Send$/ }).click();
  await page.locator('.chat-user', { hasText: 'link-check README.md:1' }).locator('.inline-file-link', { hasText: 'README.md:1' }).click();
  await page.locator('.term-tab.document', { hasText: 'README.md' }).waitFor();
  await page.locator('.main-editor-title', { hasText: 'README.md' }).waitFor();
  await page.locator('.title-actions').getByRole('button', { name: /^Chat$/ }).click();

  await page.locator('.term-tab-main').nth(1).click();
  await expect(page.getByText('Remote Terminal').first()).toBeVisible();
  await page.locator('.title-actions').getByRole('button', { name: /^Chat$/ }).click();
  await expect(page.getByText('No messages')).toBeVisible();
  await expect(page.getByText('Fake fake received: pane-a-sync')).toHaveCount(0);

  const panesAfterRefresh = await api('/api/terminal/panes');
  const refreshedPaneB = panesAfterRefresh.find((pane) => pane.id === paneB.id);
  assert(refreshedPaneB, 'pane B still exists after refreshing state');
  const sessionsForFakeConversation = await api(`/api/agent/sessions?conversationId=${encodeURIComponent(fakeConversation.id)}`);
  assert(sessionsForFakeConversation.length === 1, 'fake conversation keeps a single bound session');
  assert(sessionsForFakeConversation[0].paneId === paneA.id, 'fake conversation remains bound to pane A only');

  const parserConversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ projectId: project.id, title: 'Parser fixture' }),
  });
  await api('/api/agent/sessions', {
    method: 'POST',
    body: JSON.stringify({ conversationId: parserConversation.id, paneId: paneB.id, agentType: 'fake' }),
  });
  const parserUserResult = await api(`/api/conversations/${parserConversation.id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content: 'parser user', source: 'web' }),
  });
  const parserTurnId = parserUserResult.messages?.[0]?.turnId;
  assert(parserTurnId, 'parser first user has a turn id');
  await api(`/api/conversations/${parserConversation.id}/agent/messages`, {
    method: 'POST',
    body: JSON.stringify({ role: 'assistant', kind: 'reasoning', content: 'inspect file then answer', status: 'completed', source: 'agent', turnId: parserTurnId }),
  });
  await api(`/api/conversations/${parserConversation.id}/agent/messages`, {
    method: 'POST',
    body: JSON.stringify({
      role: 'assistant',
      kind: 'tool_call',
      content: 'ReadFile',
      turnId: parserTurnId,
      status: 'running',
      source: 'agent',
      payload: { toolCallId: 'tool-1', toolName: 'ReadFile', input: { path: 'README.md' } },
    }),
  });
  await api(`/api/conversations/${parserConversation.id}/agent/messages`, {
    method: 'POST',
    body: JSON.stringify({
      role: 'assistant',
      kind: 'tool_result',
      content: 'done',
      turnId: parserTurnId,
      status: 'completed',
      source: 'agent',
      payload: { toolCallId: 'tool-1', toolName: 'ReadFile', output: 'file body' },
    }),
  });
  await api(`/api/conversations/${parserConversation.id}/agent/messages`, {
    method: 'POST',
    body: JSON.stringify({ role: 'assistant', kind: 'usage', content: '', turnId: parserTurnId, status: 'completed', source: 'agent', payload: { inputTokens: 2, outputTokens: 3 } }),
  });
  const parserSecondUserResult = await api(`/api/conversations/${parserConversation.id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content: 'parser user second turn', source: 'web' }),
  });
  const parserSecondTurnId = parserSecondUserResult.messages?.[0]?.turnId;
  assert(parserSecondTurnId, 'parser second user has a turn id');
  await api(`/api/conversations/${parserConversation.id}/agent/messages`, {
    method: 'POST',
    body: JSON.stringify({
      role: 'assistant',
      kind: 'tool_call',
      content: 'ReadFile',
      turnId: parserSecondTurnId,
      status: 'running',
      source: 'agent',
      payload: { toolCallId: 'tool-1', toolName: 'ReadFile', input: { path: 'README-second.md' } },
    }),
  });
  await api(`/api/conversations/${parserConversation.id}/agent/messages`, {
    method: 'POST',
    body: JSON.stringify({
      role: 'assistant',
      kind: 'tool_result',
      content: 'done',
      turnId: parserSecondTurnId,
      status: 'completed',
      source: 'agent',
      payload: { toolCallId: 'tool-1', toolName: 'ReadFile', output: 'second file body' },
    }),
  });
  await api(`/api/conversations/${parserConversation.id}/agent/messages`, {
    method: 'POST',
    body: JSON.stringify({
      role: 'assistant',
      kind: 'todo_list',
      content: '',
      turnId: parserSecondTurnId,
      status: 'completed',
      source: 'agent',
      payload: {
        items: [
          { text: 'Inspect parser state', completed: true },
          { text: 'Render todo list', completed: false },
        ],
      },
    }),
  });
  await api(`/api/conversations/${parserConversation.id}/agent/messages`, {
    method: 'POST',
    body: JSON.stringify({
      role: 'system',
      kind: 'compaction',
      content: 'Context compacted after parser fixture',
      turnId: parserSecondTurnId,
      status: 'completed',
      source: 'agent',
      payload: { summary: 'Context compacted after parser fixture' },
    }),
  });

  await page.getByRole('button', { name: 'Sync' }).click();
  await selectSession(page, 'Parser fixture');
  await page.getByText('Thought complete').first().waitFor();
  await expect(page.locator('.stream-badge.tool', { hasText: 'ReadFile' })).toHaveCount(2);
  await page.locator('.todo-list-card', { hasText: 'Inspect parser state' }).waitFor();
  await page.locator('.todo-list-card', { hasText: 'Render todo list' }).waitFor();
  await page.locator('.compaction-log', { hasText: 'Context compacted after parser fixture' }).waitFor();
  await page.locator('.stream-badge.tool', { hasText: 'ReadFile' }).first().click();
  await page.locator('.tool-detail-path', { hasText: 'README.md' }).first().waitFor();
  await page.locator('.tool-detail-section', { hasText: 'Content' }).first().waitFor();
  await page.getByText('file body').first().waitFor();
  await page.getByText('5 tokens').first().waitFor();
  await page.getByRole('button', { name: 'Usage summary' }).click();
  await expect(page.getByRole('dialog', { name: 'Usage summary' })).toContainText('5');

  if (pageErrors.length > 0) throw new Error(`Browser page errors: ${pageErrors.join('; ')}`);
  console.log('agent pane flow ok');
} finally {
  for (const paneId of paneIds) {
    await api(`/api/terminal/panes/${paneId}`, { method: 'DELETE' }).catch(() => {});
  }
  if (projectId) {
    await api(`/api/projects/${projectId}`, { method: 'DELETE' }).catch(() => {});
  }
  await rm(projectRoot, { recursive: true, force: true }).catch(() => {});
  await browser?.close().catch(() => {});
}

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

const keyPath = new URL('../../.tmp/e2e-key.txt', import.meta.url);
const apiKey = (process.env.EVCOD_API_KEY ?? (await readFile(keyPath, 'utf8'))).trim();
const coreBase = process.env.EVCOD_CORE_URL ?? 'http://127.0.0.1:10065';
const webBase = process.env.EVCOD_WEB_URL ?? 'http://127.0.0.1:10066';
const runId = Date.now();
const projectRoot = resolve(fileURLToPath(new URL(`../../.tmp/agent-all-agents-${runId}`, import.meta.url)));
const projectName = `Agent All Agents ${runId}`;
const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };

const AGENTS = {
  claude: {
    title: 'Claude',
    catalog: ['opus', 'claude-sonnet-4-6'],
    browser: [['opus'], ['sonnet'], ['claude-sonnet-4-6', 'Sonnet 4.6']],
  },
  opencode: {
    title: 'OpenCode',
    catalog: ['opencode/big-pickle', 'openai/gpt-5.5', 'anthropic/claude-sonnet-4-6', 'qwen/qwen3-coder-plus'],
    browser: [['big-pickle'], ['gpt-5.5', 'GPT-5.5'], ['claude-sonnet-4-6', 'Claude Sonnet 4.6'], ['qwen3-coder-plus', 'Qwen3 Coder Plus']],
  },
  codex: {
    title: 'Codex',
    catalog: ['gpt-5.5', 'gpt-5-codex', 'gpt-5.2-codex'],
    browser: [['gpt-5.5'], ['gpt-5-codex'], ['gpt-5.2-codex']],
  },
  gemini: {
    title: 'Gemini',
    catalog: ['gemini-3.5-pro', 'gemini-2.5-flash'],
    browser: [['gemini-3.5-pro'], ['gemini-2.5-flash']],
  },
  qwen: {
    title: 'Qwen',
    catalog: ['qwen3-coder-plus', 'qwen3-coder-flash', 'qwen-max'],
    browser: [['qwen3-coder-plus'], ['qwen3-coder-flash'], ['qwen-max']],
  },
};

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

function includesText(text, needle) {
  return String(text ?? '').toLowerCase().includes(String(needle).toLowerCase());
}

function includesAny(text, values) {
  return values.some((value) => includesText(text, value));
}

function titleCase(value) {
  return value ? `${value.slice(0, 1).toUpperCase()}${value.slice(1)}` : value;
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

async function seedBrowser(page, projectId) {
  await page.addInitScript(({ key, endpoint, activeProjectId }) => {
    localStorage.setItem(
      'evcod-webui',
      JSON.stringify({
        state: {
          connections: [{ id: 'local', alias: 'Local core', endpoint, apiKey: key, defaultAgentType: 'claude' }],
          activeCoreId: 'local',
          activeProjectId,
          mode: 'terminal',
          paneViews: {},
        },
        version: 0,
      }),
    );
  }, { key: apiKey, endpoint: coreBase, activeProjectId: projectId });
}

async function openProjectChat(page, project) {
  await page.goto(webBase, { waitUntil: 'domcontentloaded' });
  await page.locator('.samuxy-shell').waitFor();
  await page.getByText(project.name).first().click();
  const before = new Set((await api('/api/terminal/panes')).map((pane) => pane.id));
  await page.getByRole('button', { name: /New pane/i }).click();
  const pane = await waitForNewPane(before);
  await page.locator('.terminal-host .xterm').waitFor();
  await page.locator('.title-actions').getByRole('button', { name: /^Chat$/ }).click();
  await page.getByRole('textbox', { name: 'Send a prompt' }).waitFor();
  return pane;
}

async function chooseAgent(page, agentTitle) {
  await page.getByLabel('AI Agent type').click();
  await page.getByRole('option', { name: new RegExp(agentTitle, 'i') }).first().click();
}

function catalogModelIds(catalog, agentId) {
  return new Set((catalog.agents.find((item) => item.id === agentId)?.models ?? []).map((model) => model.id));
}

let browser;
let project;
const paneIds = [];

try {
  await mkdir(projectRoot, { recursive: true });
  await writeFile(resolve(projectRoot, 'README.md'), '# Agent all agents flow\n', 'utf8');
  project = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name: projectName, path: projectRoot }) });

  const catalog = await api('/api/agent/catalog');
  for (const [agentId, spec] of Object.entries(AGENTS)) {
    const ids = catalogModelIds(catalog, agentId);
    for (const model of spec.catalog) assert(ids.has(model), `${agentId} catalog should include ${model}`);
  }

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  page.setDefaultTimeout(20_000);
  await seedBrowser(page, project.id);
  const pane = await openProjectChat(page, project);
  paneIds.push(pane.id);

  for (const spec of Object.values(AGENTS)) {
    await chooseAgent(page, spec.title);
    await page.getByLabel('AI Agent model').click();
    const text = await page.getByRole('listbox', { name: 'AI Agent model' }).textContent();
    for (const labels of spec.browser) {
      assert(includesAny(text, labels), `${spec.title} model list should include one of ${labels.join(' / ')}`);
    }
    await page.keyboard.press('Escape');
  }

  for (const [agentId, spec] of Object.entries(AGENTS)) {
    const conversation = await api('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({ projectId: project.id, title: `Cancel ${agentId} ${runId}` }),
    });
    const session = await api('/api/agent/sessions', {
      method: 'POST',
      body: JSON.stringify({ conversationId: conversation.id, paneId: pane.id, agentType: agentId }),
    });
    await api(`/api/agent/sessions/${session.id}/lock`, {
      method: 'POST',
      body: JSON.stringify({ owner: 'web', turnId: `turn-${agentId}` }),
    });
    await api(`/api/conversations/${conversation.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: `${agentId} cancel fixture`, source: 'web' }),
    });

    await page.getByRole('button', { name: 'Sync' }).click();
    await selectSession(page, `Cancel ${agentId} ${runId}`);
    await expect(page.locator('.agent-state')).toContainText(new RegExp(`${agentId} / running`));
    await page.getByRole('textbox', { name: 'Send a prompt' }).fill(`${agentId} draft should not hide cancel`);
    const cancelButton = page.locator('.composer-send-button.cancel');
    await expect(cancelButton).toBeEnabled();
    await cancelButton.click();
    await page.getByText(`Cancel requested for ${titleCase(agentId)}`).waitFor();
    const sessions = await api(`/api/agent/sessions?conversationId=${encodeURIComponent(conversation.id)}`);
    assert(sessions[0]?.status === 'cancelling', `${agentId} cancel should move session to cancelling`);
    assert(spec.title, 'agent spec keeps a browser title');
  }

  console.log('agent all agents flow ok');
} finally {
  await browser?.close().catch(() => undefined);
  for (const paneId of paneIds) await api(`/api/terminal/panes/${paneId}`, { method: 'DELETE' }).catch(() => undefined);
  if (project?.id) await api(`/api/projects/${project.id}`, { method: 'DELETE' }).catch(() => undefined);
  await rm(projectRoot, { recursive: true, force: true }).catch(() => undefined);
}

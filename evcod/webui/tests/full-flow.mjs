import { mkdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const exec = promisify(execFile);
const keyPath = new URL('../../.tmp/e2e-key.txt', import.meta.url);
const apiKey = (process.env.EVCOD_API_KEY ?? (await readFile(keyPath, 'utf8'))).trim();
const coreBase = process.env.EVCOD_CORE_URL ?? 'http://127.0.0.1:10065';
const webBase = process.env.EVCOD_WEB_URL ?? 'http://127.0.0.1:10066';
const runId = Date.now();
const projectRoot = resolve(fileURLToPath(new URL(`../../.tmp/full-flow-project-${runId}`, import.meta.url)));
const projectName = `Full Flow Browser Project ${runId}`;
let browser;
let paneId;
const paneIdsForCleanup = [];
let projectId;

await mkdir(projectRoot, { recursive: true });
await writeFile(resolve(projectRoot, 'README.md'), '# Full Flow\n', 'utf8');
await exec('git', ['init'], { cwd: projectRoot });
await exec('git', ['config', 'user.email', 'full-flow@example.test'], { cwd: projectRoot });
await exec('git', ['config', 'user.name', 'Full Flow'], { cwd: projectRoot });

const pageErrors = [];

async function ensureSideSectionOpen(page, label, visibleSelector) {
  if ((await page.locator(visibleSelector).count()) > 0) return;
  const toggle = page.locator('.side-heading-toggle', { hasText: label }).first();
  if ((await toggle.count()) > 0) {
    await toggle.click();
  }
  await page.locator(visibleSelector).first().waitFor();
}

async function waitForScreenRestore(page, paneId, marker) {
  const deadline = Date.now() + 15_000;
  let lastState;
  while (Date.now() < deadline) {
    lastState = await page.evaluate(
      ({ id, expected }) => {
        const key = `evcod.terminal.screen.v1.${id}`;
        const raw = window.localStorage.getItem(key) ?? '';
        let savedAt = '';
        try {
          savedAt = JSON.parse(raw).savedAt ?? '';
        } catch {}
        return {
          source: document.querySelector('.terminal-host')?.getAttribute('data-restore-source') ?? '',
          selectedPaneId: document.querySelector('.term-tab.selected .term-tab-main')?.getAttribute('data-pane-id') ?? '',
          hasCache: raw.length > 0,
          hasMarker: raw.includes(expected),
          cacheLength: raw.length,
          savedAt,
          ageMs: savedAt ? Date.now() - Date.parse(savedAt) : null,
          keys: Object.keys(window.localStorage).filter((item) => item.startsWith('evcod.terminal.screen.v1.')),
        };
      },
      { id: paneId, expected: marker },
    );
    if (lastState.selectedPaneId === paneId && lastState.source === 'screen' && lastState.hasMarker) return;
    await page.waitForTimeout(250);
  }
  throw new Error(`Terminal screen restore failed: ${JSON.stringify(lastState)}`);
}

async function waitForNewPane(beforeIds) {
  const deadline = Date.now() + 15_000;
  let panes = [];
  while (Date.now() < deadline) {
    panes = await fetch(`${coreBase}/api/terminal/panes`, {
      headers: { authorization: `Bearer ${apiKey}` },
    }).then((response) => response.json());
    const pane = panes.find((item) => !beforeIds.has(item.id));
    if (pane) return pane;
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error(`Timed out waiting for new pane; panes=${JSON.stringify(panes)}`);
}

try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.addInitScript(({ key, endpoint }) => {
    localStorage.setItem(
      'evcod-webui',
      JSON.stringify({
        state: {
          connections: [
            {
              id: 'local',
              alias: 'Local core',
              endpoint,
              apiKey: key,
            },
          ],
          activeCoreId: 'local',
          mode: 'terminal',
        },
        version: 0,
      }),
    );
  }, { key: apiKey, endpoint: coreBase });

  await page.goto(webBase, { waitUntil: 'domcontentloaded' });
  await page.locator('.samuxy-shell').waitFor();
  await ensureSideSectionOpen(page, 'Add project', 'input[placeholder="Project name"]');
  await page.getByPlaceholder('Project name').fill(projectName);
  await page.getByRole('button', { name: 'Browse', exact: true }).click();
  const picker = page.locator('.directory-picker');
  await picker.waitFor();
  await page.waitForFunction(() => !document.querySelector('.directory-picker .spin'));
  const pickerInput = picker.locator('input');
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await pickerInput.fill(projectRoot);
    await page.waitForTimeout(150);
    if ((await pickerInput.inputValue()) === projectRoot) break;
  }
  await expect(pickerInput).toHaveValue(projectRoot);
  await picker.getByRole('button', { name: /Open/i }).click();
  await expect(pickerInput).toHaveValue(projectRoot);
  await expect(picker.getByRole('button', { name: /Select Folder/i })).toBeEnabled();
  await picker.getByRole('button', { name: /Select Folder/i }).click();
  await picker.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: /Add project/i }).last().click();
  await page.getByText(projectName).first().waitFor();

  const projects = await fetch(`${coreBase}/api/projects`, {
    headers: { authorization: `Bearer ${apiKey}` },
  }).then((response) => response.json());
  const project = projects.find((item) => item.name === projectName && item.path === projectRoot);
  if (!project) throw new Error('Project was not added through browser folder picker');
  projectId = project.id;

  await fetch(`${coreBase}/api/files/mkdir`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project.id, path: 'src' }),
  });
  await fetch(`${coreBase}/api/files/create`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project.id, path: 'src/app.txt', content: 'created by full flow\n' }),
  });
  await fetch(`${coreBase}/api/files/write`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project.id, path: 'src/app.txt', content: 'updated by full flow\n' }),
  });
  const file = await fetch(`${coreBase}/api/files/read?${new URLSearchParams({ projectId: project.id, path: 'src/app.txt' })}`, {
    headers: { authorization: `Bearer ${apiKey}` },
  }).then((response) => response.json());
  if (!file.content.includes('updated by full flow')) throw new Error('File read/write flow failed');

  const gitStatus = await fetch(`${coreBase}/api/git/status?${new URLSearchParams({ projectId: project.id })}`, {
    headers: { authorization: `Bearer ${apiKey}` },
  }).then((response) => response.json());
  if (!gitStatus.files.some((entry) => entry.path === 'src/app.txt')) throw new Error('Git status did not see created file');

  await fetch(`${coreBase}/api/git/stage`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project.id, paths: ['README.md', 'src/app.txt'] }),
  });
  await fetch(`${coreBase}/api/git/commit`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project.id, message: 'full flow commit' }),
  });

  await page.getByText(projectName).first().click();
  const panesBefore = await fetch(`${coreBase}/api/terminal/panes`, {
    headers: { authorization: `Bearer ${apiKey}` },
  }).then((response) => response.json());
  const paneIds = new Set(panesBefore.map((pane) => pane.id));
  await page.getByRole('button', { name: /New pane/i }).click();
  await page.locator('.terminal-host .xterm').waitFor();
  await page.waitForTimeout(800);
  const panesAfter = await fetch(`${coreBase}/api/terminal/panes`, {
    headers: { authorization: `Bearer ${apiKey}` },
  }).then((response) => response.json());
  const pane = panesAfter.find((item) => !paneIds.has(item.id));
  if (!pane || pane.cwd !== projectRoot) throw new Error(`Terminal pane cwd mismatch: ${pane?.cwd}`);
  paneId = pane.id;
  paneIdsForCleanup.push(pane.id);
  await fetch(`${coreBase}/api/terminal/panes/${pane.id}/input`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ data: 'echo FULL_FLOW_TERMINAL_OK\r', encoding: 'utf8' }),
  });
  await page.waitForFunction(
    () => document.querySelector('.terminal-host .xterm-rows')?.textContent?.includes('FULL_FLOW_TERMINAL_OK'),
    undefined,
    { timeout: 15_000 },
  );
  await page.getByRole('button', { name: 'Open terminal paste fallback' }).click();
  await page.getByRole('textbox', { name: 'Terminal paste text' }).fill('echo TERMINAL_QUICK_KEYS_OK');
  await page.getByRole('button', { name: 'Send paste' }).click();
  await page.getByRole('button', { name: 'Send Enter' }).click();
  await page.waitForFunction(
    () => document.querySelector('.terminal-host .xterm-rows')?.textContent?.includes('TERMINAL_QUICK_KEYS_OK'),
    undefined,
    { timeout: 15_000 },
  );
  const beforeRestorePane = await fetch(`${coreBase}/api/terminal/panes`, {
    headers: { authorization: `Bearer ${apiKey}` },
  }).then((response) => response.json());
  const beforeRestoreIds = new Set(beforeRestorePane.map((item) => item.id));
  await page.getByRole('button', { name: /New pane/i }).click();
  await page.waitForFunction(
    () => document.querySelector('.terminal-host')?.getAttribute('data-restore-source') !== 'empty',
    undefined,
    { timeout: 15_000 },
  );
  const secondPane = await waitForNewPane(beforeRestoreIds);
  paneIdsForCleanup.push(secondPane.id);
  await page.waitForFunction(
    (id) => document.querySelector('.term-tab.selected .term-tab-main')?.getAttribute('data-pane-id') === id,
    secondPane.id,
    { timeout: 15_000 },
  );
  await fetch(`${coreBase}/api/terminal/panes/${secondPane.id}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${apiKey}` },
  });
  const secondCleanupIndex = paneIdsForCleanup.indexOf(secondPane.id);
  if (secondCleanupIndex >= 0) {
    paneIdsForCleanup.splice(secondCleanupIndex, 1);
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.samuxy-shell').waitFor();
  await page.getByText(projectName).first().click();
  await page.locator('.terminal-host .xterm').waitFor();
  await page.waitForFunction(
    (id) => document.querySelector('.term-tab.selected .term-tab-main')?.getAttribute('data-pane-id') === id,
    pane.id,
    { timeout: 15_000 },
  );
  await waitForScreenRestore(page, pane.id, 'TERMINAL_QUICK_KEYS_OK');

  const conversation = await fetch(`${coreBase}/api/conversations`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project.id, title: 'Full flow conversation' }),
  }).then((response) => response.json());
  const turn = await fetch(`${coreBase}/api/conversations/${conversation.id}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ content: 'verify full flow' }),
  }).then((response) => response.json());
  if (!Array.isArray(turn.messages) || turn.messages.length !== 1 || turn.messages[0].role !== 'user') {
    throw new Error('Conversation user-message flow failed');
  }
  const agentMessage = await fetch(`${coreBase}/api/conversations/${conversation.id}/agent/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      role: 'assistant',
      kind: 'text',
      content: 'timeline agent ',
      turnId: turn.messages[0].turnId,
      source: 'agent',
      status: 'streaming',
    }),
  }).then((response) => response.json());
  await fetch(`${coreBase}/api/conversations/${conversation.id}/agent/messages/${agentMessage.id}`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ delta: 'render ok', status: 'streaming' }),
  });
  await fetch(`${coreBase}/api/conversations/${conversation.id}/agent/messages/${agentMessage.id}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'completed' }),
  });
  await fetch(`${coreBase}/api/conversations/${conversation.id}/queue`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ content: 'timeline queued prompt', source: 'web' }),
  });
  let blockedMessageReads = 0;
  await page.route(`${coreBase}/api/conversations/${conversation.id}/messages`, async (route) => {
    if (route.request().method() === 'GET') {
      blockedMessageReads += 1;
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'messages endpoint intentionally blocked by full-flow timeline regression' }),
      });
      return;
    }
    await route.continue();
  });
  await page.locator('button[title="Sync"]').click();
  await ensureSideSectionOpen(page, 'Sessions', `.list-row:has-text("${conversation.title}")`);
  await page.getByText(conversation.title).first().click();
  await page.locator('.conversation').waitFor();
  await expect(page.locator('.messages')).toContainText('verify full flow');
  await expect(page.locator('.messages')).toContainText('timeline agent render ok');
  await expect(page.getByLabel('Queued messages')).toContainText('timeline queued prompt');
  if (blockedMessageReads > 0) {
    throw new Error(`Chat render read /messages ${blockedMessageReads} time(s); expected timeline-only render`);
  }

  await page.screenshot({ path: '../.tmp/full-flow-browser.png', fullPage: true });

  if (pageErrors.length > 0) {
    throw new Error(`Browser page errors: ${pageErrors.join('; ')}`);
  }

  console.log('full flow ok');
} finally {
  for (const id of paneIdsForCleanup) {
    await fetch(`${coreBase}/api/terminal/panes/${id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${apiKey}` },
    }).catch(() => {});
  }
  if (projectId) {
    await fetch(`${coreBase}/api/projects/${projectId}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${apiKey}` },
    }).catch(() => {});
  }
  await browser?.close().catch(() => {});
  await rm(projectRoot, { recursive: true, force: true }).catch(() => {});
}

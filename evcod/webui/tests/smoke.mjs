import { mkdir, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const keyPath = new URL('../../.tmp/e2e-key.txt', import.meta.url);
const apiKey = (process.env.EVCOD_API_KEY ?? (await readFile(keyPath, 'utf8'))).trim();
const coreBase = process.env.EVCOD_CORE_URL ?? 'http://127.0.0.1:10065';
const webBase = process.env.EVCOD_WEB_URL ?? 'http://127.0.0.1:10066';
const root = resolve(fileURLToPath(new URL(`../../.tmp/smoke-${Date.now()}`, import.meta.url)));

async function api(path, init = {}) {
  const response = await fetch(`${coreBase}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok) throw new Error(`${path} -> ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

await mkdir(root, { recursive: true });
const project = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name: 'Smoke Project', path: root }) });

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });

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
await page.locator('.samuxy-shell').waitFor({ timeout: 10_000 });
await page.getByText(project.name).first().click();
await page.getByText(/Remote Terminal|No panes open yet|Create terminal/).first().waitFor({ timeout: 10_000 });
await page.getByText(/Live stream connected|Connected/).first().waitFor({ timeout: 10_000 });
await page.getByRole('button', { name: /Settings/i }).click();
await page.getByText('Control surface for frontend and every core.').waitFor({ timeout: 10_000 });
await page.getByLabel('Show Chat buttons and conversation entry points globally').uncheck();
await page.getByRole('button', { name: /Workspace/i }).click();
await page.getByText(/Remote Terminal|No panes open yet|Create terminal/).first().waitFor({ timeout: 10_000 });
const visibleChatButtons = await page.getByRole('button', { name: /^Chat$/ }).count();
if (visibleChatButtons !== 0) {
  throw new Error(`Chat buttons should be hidden when the global switch is off; found ${visibleChatButtons}`);
}
const panesBeforeCreate = await fetch(`${coreBase}/api/terminal/panes`, {
  headers: { authorization: `Bearer ${apiKey}` },
}).then((response) => response.json());
const existingPaneIds = new Set(panesBeforeCreate.map((pane) => pane.id));
await page.getByRole('button', { name: /New pane/i }).click();
await page.locator('.terminal-host .xterm').waitFor({ timeout: 10_000 });
let createdPane;
const createDeadline = Date.now() + 10_000;
while (Date.now() < createDeadline && !createdPane) {
  const panesAfterCreate = await fetch(`${coreBase}/api/terminal/panes`, {
    headers: { authorization: `Bearer ${apiKey}` },
  }).then((response) => response.json());
  createdPane = panesAfterCreate.find((pane) => !existingPaneIds.has(pane.id));
  if (!createdPane) await new Promise((resolve) => setTimeout(resolve, 250));
}
if (!createdPane) {
  throw new Error('No terminal pane was created by the Web UI');
}

await fetch(`${coreBase}/api/terminal/panes/${createdPane.id}/input`, {
  method: 'POST',
  headers: {
    authorization: `Bearer ${apiKey}`,
    'content-type': 'application/json',
  },
  body: JSON.stringify({ data: 'echo EVCOD_WEB_TERMINAL_OK\r', encoding: 'utf8' }),
});

await page.waitForFunction(
  () => document.querySelector('.terminal-host .xterm-rows')?.textContent?.includes('EVCOD_WEB_TERMINAL_OK'),
  undefined,
  { timeout: 10_000 },
);

await browser.close();

const panes = await fetch(`${coreBase}/api/terminal/panes`, {
  headers: { authorization: `Bearer ${apiKey}` },
}).then((response) => response.json());
await Promise.all(
  panes.map((pane) =>
    fetch(`${coreBase}/api/terminal/panes/${pane.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${apiKey}` },
    }).catch(() => undefined),
  ),
);
await api(`/api/projects/${project.id}`, { method: 'DELETE' }).catch(() => undefined);
await rm(root, { recursive: true, force: true }).catch(() => undefined);

console.log('webui smoke ok');

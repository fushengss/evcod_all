// Feature regression flow: exercises the endpoints + UI added in this round
// (git log/branches/checkout/branch/stash, robust file read for text/image/binary,
// nested relative file listing, search, the worktree-refresh deadlock fix, and the
// Files tree + VS Code-like Git graph/diff tabs in the browser).
import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from '@playwright/test';

const exec = promisify(execFile);
const key = (process.env.EVCOD_API_KEY ?? (await readFile(new URL('../../.tmp/e2e-key.txt', import.meta.url), 'utf8'))).trim();
const base = process.env.EVCOD_CORE_URL ?? 'http://127.0.0.1:10065';
const webBase = process.env.EVCOD_WEB_URL ?? 'http://127.0.0.1:10066';
const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
const runId = Date.now();
const root = resolve(fileURLToPath(new URL(`../../.tmp/feature-flow-${runId}`, import.meta.url)));
const projectName = `Feature Flow ${runId}`;

async function api(path, init = {}) {
  const response = await fetch(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  if (!response.ok) throw new Error(`${path} -> ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}
function assert(condition, message) {
  if (!condition) throw new Error(`ASSERT FAILED: ${message}`);
}

// --- Build a repository with history, nested dirs, an image and a binary file ---
await mkdir(resolve(root, 'src/lib'), { recursive: true });
await writeFile(resolve(root, 'README.md'), '# Feature\n\nHello **world**.\n');
await writeFile(resolve(root, 'src/main.txt'), 'hello\n');
await writeFile(resolve(root, 'src/lib/util.txt'), 'shared util helper\n');
// A valid 1x1 transparent PNG.
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
await writeFile(resolve(root, 'logo.png'), png);
await writeFile(resolve(root, 'data.bin'), Buffer.from([0, 1, 2, 3, 0, 255, 10, 0, 9]));

await exec('git', ['init'], { cwd: root });
await exec('git', ['config', 'user.email', 'feature@example.test'], { cwd: root });
await exec('git', ['config', 'user.name', 'Feature'], { cwd: root });
await exec('git', ['add', '-A'], { cwd: root });
await exec('git', ['commit', '-m', 'initial'], { cwd: root });
await writeFile(resolve(root, 'CHANGELOG.md'), 'changes\n');
await exec('git', ['add', '-A'], { cwd: root });
await exec('git', ['commit', '-m', 'second'], { cwd: root });

const project = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name: projectName, path: root }) });
const pid = project.id;
const q = (extra = {}) => `?${new URLSearchParams({ projectId: pid, ...extra })}`;

// --- File listing returns RELATIVE paths (regression: previously absolute \\?\ paths) ---
const rootList = await api(`/api/files/list${q()}`);
assert(rootList.some((e) => e.path === 'README.md' && !e.isDir), 'root listing exposes README.md as a relative path');
const srcList = await api(`/api/files/list${q({ path: 'src' })}`);
assert(srcList.some((e) => e.path === 'src/main.txt'), 'nested listing returns src/main.txt relative to root');
assert(srcList.some((e) => e.path === 'src/lib' && e.isDir), 'nested listing returns the src/lib directory');

// --- Robust file read: text / image / binary ---
const text = await api(`/api/files/read${q({ path: 'README.md' })}`);
assert(text.content.includes('# Feature') && text.binary === false, 'text read returns content, not binary');
const image = await api(`/api/files/read${q({ path: 'logo.png' })}`);
assert(image.image === true && image.mime === 'image/png' && image.encoding === 'base64' && image.content.length > 0, 'image read returns base64 + mime');
const binary = await api(`/api/files/read${q({ path: 'data.bin' })}`);
assert(binary.previewKind === 'unsupported' && binary.image === false && binary.content === '', 'unsupported binary extension is not previewed');

// --- Search ---
const search = await api(`/api/files/search${q({ q: 'util helper' })}`);
assert(search.hits.some((h) => h.path === 'src/lib/util.txt'), 'search finds the nested match');

// --- Git log ---
const log = await api(`/api/git/log${q()}`);
assert(log.length >= 2 && log[0].subject === 'second', 'git log returns commits newest-first');
assert(log[0].shortHash && log[0].author === 'Feature' && log[0].relativeDate, 'git log commit carries metadata');
assert(Array.isArray(log[0].parents) && log[0].parents.length >= 1, 'git log commit carries parent hashes for graph rendering');

// --- Branches + create/checkout ---
const branches = await api(`/api/git/branches${q()}`);
const current = branches.find((b) => b.current);
assert(current, 'a current branch is reported');
await api('/api/git/branch', { method: 'POST', body: JSON.stringify({ projectId: pid, name: 'feature/x', checkout: true }) });
const afterCreate = await api(`/api/git/branches${q()}`);
assert(afterCreate.find((b) => b.current && b.name === 'feature/x'), 'created and switched to feature/x');
await api('/api/git/checkout', { method: 'POST', body: JSON.stringify({ projectId: pid, branch: current.name }) });
const afterCheckout = await api(`/api/git/branches${q()}`);
assert(afterCheckout.find((b) => b.current && b.name === current.name), 'checked back out to the original branch');

// --- Worktree refresh must NOT hang (deadlock regression guard) ---
const refreshed = await Promise.race([
  api('/api/worktrees/refresh', { method: 'POST', body: JSON.stringify({ projectId: pid }) }),
  new Promise((_, reject) => setTimeout(() => reject(new Error('worktrees/refresh timed out — possible deadlock')), 8000)),
]);
assert(Array.isArray(refreshed) && refreshed.length >= 1, 'worktree refresh returns at least the primary worktree');

// --- Stash push / list / pop ---
await writeFile(resolve(root, 'README.md'), '# Feature edited\n');
await api('/api/git/stash', { method: 'POST', body: JSON.stringify({ projectId: pid, message: 'wip' }) });
const stashes = await api(`/api/git/stash${q()}`);
assert(stashes.length >= 1, 'a stash entry exists after stashing a change');
await api('/api/git/stash/apply', { method: 'POST', body: JSON.stringify({ projectId: pid, reference: stashes[0].reference, drop: true }) });

// --- Browser: Files tree + Git graph/diff tabs render and behave ---
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  page.setDefaultTimeout(15_000);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.addInitScript(({ key: k, endpoint }) => {
    localStorage.setItem(
      'evcod-webui',
      JSON.stringify({
        state: {
          connections: [{ id: 'local', alias: 'Local core', endpoint, apiKey: k }],
          activeCoreId: 'local',
          mode: 'terminal',
        },
        version: 0,
      }),
    );
  }, { key, endpoint: base });
  await page.goto(webBase, { waitUntil: 'domcontentloaded' });
  await page.locator('.samuxy-shell').waitFor();
  await page.getByText(projectName).first().click();

  // File tree: expand src, open README, confirm the main workspace editor opens (relies on the relative-path fix).
  await page.locator('.tree-row', { hasText: 'src' }).first().click();
  await page.getByText('main.txt').first().waitFor();
  await page.locator('.tree-row', { hasText: 'README.md' }).first().click();
  await page.locator('.main-editor').waitFor();

  // Git: open the panel, confirm history graph renders, then open a working-tree diff as a central tab.
  await writeFile(resolve(root, 'README.md'), '# Feature browser diff\n');
  await page.locator('.side-switcher button', { hasText: 'Git' }).click();
  await page.getByText('second').first().waitFor();
  await page.locator('.change-row', { hasText: 'README.md' }).first().click();
  await page.locator('.term-tab.document.diff', { hasText: 'README.md' }).waitFor();
  await page.locator('.diff-editor').waitFor();
  await page.locator('.diff-editor .monaco-host.diff, .diff-editor .diff-view.standalone').first().waitFor();
  assert((await page.locator('.git-scm-scroll .diff-wrap.scm').count()) === 0, 'Git panel does not open diff in the bottom of the sidebar');

  await page.screenshot({ path: '../.tmp/feature-flow-browser.png', fullPage: true });
  const actionablePageErrors = pageErrors.filter((message) => message !== 'Canceled');
  if (actionablePageErrors.length > 0) throw new Error(`Browser page errors: ${actionablePageErrors.join('; ')}`);
} finally {
  await browser?.close().catch(() => {});
}

console.log('feature flow ok');
await api(`/api/projects/${pid}`, { method: 'DELETE' }).catch(() => undefined);
await rm(root, { recursive: true, force: true }).catch(() => {});

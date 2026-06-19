import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, extname, join, normalize, resolve, sep } from 'node:path';
import { homedir, platform } from 'node:os';
import {
  normalizeClaudeTranscriptLine,
  normalizeCodexTranscriptLine,
  normalizeGeminiTranscriptMessage,
  normalizeQwenTranscriptLine,
} from './normalizer.js';

const DISCOVERY_POLL_MS = 800;
const MIRROR_POLL_MS = 1200;
const DEFAULT_INPUT_READY_DELAY_MS = 800;
const DEFAULT_IMPLICIT_TURN_COMPLETE_MS = 1800;
const DEFAULT_STARTUP_CONFIRM_DELAY_MS = 700;

// Generic wrapper for agents that run native interactive CLIs (claude, codex,
// gemini, qwen). The agent's own TUI owns the pane terminal; this controller
// mirrors durable transcript records into evcod chat and forwards web prompts
// by typing into the same pane PTY.
export class NativeAgentController {
  constructor({
    core,
    conversationId,
    paneId,
    agentType,
    projectPath,
    projectId,
    model,
    permissionMode,
    passthroughArgs = [],
    homeDir = homedir(),
    env = process.env,
    spawnImpl = spawn,
  }) {
    this.core = core;
    this.conversationId = conversationId;
    this.paneId = paneId;
    this.agentType = agentType;
    this.projectPath = projectPath;
    this.projectId = projectId;
    this.model = model;
    this.lastSyncedModel = String(model ?? '').trim() || undefined;
    this.permissionMode = normalizePermissionMode(permissionMode);
    this.effort = undefined;
    this.fastMode = false;
    this.planMode = false;
    this.passthroughArgs = Array.isArray(passthroughArgs) ? passthroughArgs : [];
    this.homeDir = homeDir;
    this.env = env;
    this.spawnImpl = spawnImpl;
    this.scheduledTurns = new Set();
    this.pendingWebEchoes = new Map();
    this.pendingWebEchoTurns = new Map();
    this.turnQueue = Promise.resolve();
    this.turnInjected = new Map();
    this.turnCompleted = new Set();
    this.turnCompletionWaiters = new Map();
    this.implicitCompletionTimers = new Map();
    this.emitted = new Map();
    this.ownershipCache = new Map();
    this.fallbackMessageSeq = 0;
    this.transcriptEpoch = 0;
    this.lastKnownSize = 0;
    this.lastMessageCount = 0;
    this.partialLine = '';
    this.activeTurnId = undefined;
    this.activeOwner = undefined;
    this.session = undefined;
    this.proc = undefined;
    this.stopped = false;
    this.stopping = false;
    this.startupErrorEmitted = false;
    this.discoveryPollMs = nativeDiscoveryPollMs(env);
    this.mirrorPollMs = nativeMirrorPollMs(env);
    this.implicitTurnCompleteMs = nativeImplicitTurnCompleteMs(env);
  }

  async start({ waitForTranscript = true } = {}) {
    const agentConfig = getAgentConfig(this.agentType, this.projectPath, {
      homeDir: this.homeDir,
      env: this.env,
      model: this.model,
      permissionMode: this.permissionMode,
      passthroughArgs: this.passthroughArgs,
    });
    if (!agentConfig) throw new Error(`Unknown agent type: ${this.agentType}`);

    this.agentConfig = agentConfig;
    this.parseTranscriptLine = agentConfig.parseTranscriptLine;
    this.parseTranscriptMessage = agentConfig.parseTranscriptMessage;
    for (const dir of agentConfig.ensureDirs) {
      mkdirSync(dir, { recursive: true });
    }

    if (!this.conversationId) {
      const conversation = await this.core.createConversation(this.projectId, `${this.agentType} session`);
      this.conversationId = conversation.id;
    }
    this.session = await this.core.bindSession({
      conversationId: this.conversationId,
      paneId: this.paneId,
      agentType: this.agentType,
    });
    await this.#updateLifecycle({ status: 'initializing', statusReason: 'native CLI starting' });

    const beforeSpawn = snapshotTranscriptFiles(agentConfig);
    this.discoveryBaseline = beforeSpawn;
    this.proc = this.spawnImpl(agentConfig.command, agentConfig.args, {
      cwd: this.projectPath,
      stdio: 'inherit',
      env: { ...this.env, ...agentConfig.env },
      shell: platform() === 'win32',
    });

    this.proc?.on?.('error', (err) => {
      this.stopped = true;
      console.error(`[native-agent] ${this.agentType} spawn error:`, err);
      void this.#emitStartupError(`Failed to start ${this.agentType}: ${err instanceof Error ? err.message : String(err)}`);
    });
    this.proc?.on?.('exit', (code) => {
      this.stopped = true;
      console.error(`[native-agent] ${this.agentType} exited with code ${code}`);
      if (!this.stopping && code !== 0) {
        void this.#emitStartupError(`${this.agentType} exited during startup${code == null ? '' : ` with code ${code}`}`);
      }
    });

    this.#scheduleStartupConfirmation(agentConfig);
    this.inputReadyAt = Date.now() + agentConfig.inputReadyDelayMs;
    await this.#updateLifecycle({ status: 'idle', statusReason: 'native CLI ready' });
    if (!waitForTranscript) {
      return { agentType: this.agentType, transcriptPath: undefined };
    }

    const transcript = await this.#discoverTranscript(beforeSpawn, 15);
    if (!transcript) {
      console.error(`[native-agent] ${this.agentType} transcript not found after 15s`);
      this.transcriptPath = undefined;
      return { agentType: this.agentType, transcriptPath: undefined };
    }

    this.transcriptPath = transcript.path;
    this.lastKnownSize = transcript.offsetBytes ?? 0;
    this.lastMessageCount = transcript.offsetMessages ?? 0;
    return { agentType: this.agentType, transcriptPath: this.transcriptPath };
  }

  async #discoverTranscript(beforeSpawn, maxWaitSec) {
    const deadline = Date.now() + maxWaitSec * 1000;
    while (Date.now() < deadline) {
      await delay(this.discoveryPollMs);
      const current = snapshotTranscriptFiles(this.agentConfig);
      const changed = [];
      for (const file of current.values()) {
        const previous = beforeSpawn.get(file.path);
        if (!previous) {
          changed.push({ ...file, offsetBytes: 0, offsetMessages: 0 });
          continue;
        }
        if (file.size > previous.size || file.mtimeMs > previous.mtimeMs) {
          changed.push({ ...file, offsetBytes: previous.size, offsetMessages: previous.messageCount ?? 0 });
        }
      }
      changed.sort((a, b) => b.mtimeMs - a.mtimeMs);
      if (changed[0]) return changed[0];
      if (this.stopped) return null;
    }
    return null;
  }

  subscribe() {
    return this.core.subscribe((event) => void this.#handleEvent(event));
  }

  async catchUpPending() {
    const messages = await this.core.listMessages(this.conversationId).catch(() => []);
    let pending = [];
    for (const message of messages) {
      if (message.role === 'user') pending.push(message);
      else if (message.role === 'assistant') pending = [];
    }
    let firstInjected;
    for (const message of pending) {
      if (message.source === 'agent' || message.source === 'terminal') continue;
      const turnId = String(message.turnId ?? message.id ?? '');
      if (!turnId) continue;
      const injected = this.enqueuePrompt(agentPromptFromMessage(message), turnId, message.source ?? 'web');
      firstInjected ??= injected;
    }
    await (firstInjected ?? Promise.resolve());
  }

  async #handleEvent(event) {
    if (!event || event.type !== 'event') return;
    if (event.payload?.conversationId !== this.conversationId) return;
    if (event.event === 'turn.requested') {
      const message = event.payload.message;
      const source = String(event.payload.source ?? message?.source ?? 'web');
      if (message?.source === 'agent' || source === 'agent' || source === 'terminal') return;
      const turnId = String(event.payload.turnId ?? message?.turnId ?? '');
      await this.enqueuePrompt(agentPromptFromMessage(message, event.payload), turnId, source);
    } else if (event.event === 'permission.responded') {
      const permission = event.payload.permission ?? {};
      const response = String(permission.response ?? event.payload.response ?? '').toLowerCase();
      const input = nativePermissionResponseInput(this.agentType, {
        response,
        allow: response === 'allow' || response === 'approved' || response === 'yes',
        permission,
      });
      if (input && this.paneId) await this.core.inputPane(this.paneId, input).catch(() => undefined);
    } else if (event.event === 'agent.cancel.requested') {
      if (this.paneId) await this.core.inputPane(this.paneId, '\x03').catch(() => undefined);
      await this.#completeActiveTurn('canceled').catch(() => undefined);
    } else if (event.event === 'agent.config.changed') {
      await this.#applySessionConfigEvent(event.payload);
    } else if (event.event === 'agent.model.changed') {
      // The web UI changed the model on a running session: type the provider's
      // model-switch command into the native TUI so both sides stay in sync.
      // Only act on web-originated changes (source "launch"/"terminal" are
      // already reflected by the CLI and must not be re-injected).
      await this.#applySessionConfigEvent(event.payload, { modelOnly: true });
    }
  }

  async enqueuePrompt(prompt, turnId, source) {
    if (!turnId || this.scheduledTurns.has(turnId)) return this.#waitForTurnInjected(turnId);
    this.scheduledTurns.add(turnId);
    if (this.session && !this.session.lockOwner) {
      await this.#updateLifecycle({ status: 'pending_turn', statusReason: 'turn queued' });
    }
    if (source !== 'terminal') {
      const normalized = normalizePrompt(prompt);
      if (normalized) {
        this.pendingWebEchoTurns.set(turnId, normalized);
        incrementCount(this.pendingWebEchoes, normalized);
      }
    }
    const injected = this.#createTurnInjected(turnId);
    this.turnQueue = this.turnQueue.catch(() => undefined).then(() => this.#runQueuedPrompt(prompt, turnId, source));
    return injected;
  }

  async #runQueuedPrompt(prompt, turnId, source) {
    const completed = this.#waitForTurnCompletion(turnId);
    const sent = await this.promptFromChat(prompt, turnId, source);
    this.#resolveTurnInjected(turnId);
    if (sent) await completed;
  }

  async promptFromChat(prompt, turnId, source) {
    if (!prompt.trim() || !this.paneId) return false;
    const owner = source === 'terminal' ? 'terminal' : 'web';
    try {
      await this.#waitUntilInputReady();
      this.activeTurnId = turnId || undefined;
      this.activeOwner = owner;
      if (this.session) this.session = await this.core.acquireLock(this.session.id, owner, turnId);
      await this.core.inputPane(this.paneId, terminalSubmit(prompt));
      return true;
    } catch (error) {
      await this.#emitMessage({
        kind: 'error',
        content: error instanceof Error ? error.message : String(error),
        status: 'failed',
      });
      await this.#completeActiveTurn('failed');
      return false;
    }
  }

  async runMirror() {
    while (!this.stopped) {
      await delay(this.mirrorPollMs);
      await this.syncOnce();
    }
  }

  async syncOnce() {
    if (!this.transcriptPath || !existsSync(this.transcriptPath)) {
      await this.#rediscoverTranscript();
      return;
    }
    let grew = true;
    try {
      grew = statSync(this.transcriptPath).size !== this.lastKnownSize;
    } catch {
      grew = true;
    }
    await this.#syncCurrentTranscript();
    // When the current transcript is idle, the agent may have rotated to a new
    // file (claude `/clear`, a fresh codex rollout). Follow that file so messages
    // produced after the rotation are not lost.
    if (!grew && this.#followRotation()) {
      await this.#syncCurrentTranscript();
    }
  }

  async #syncCurrentTranscript() {
    if (this.agentConfig.transcriptFormat === 'json') {
      await this.#syncJsonTranscript();
    } else {
      await this.#syncJsonlTranscript();
    }
  }

  // Switch to a newer transcript that belongs to this session. Only files we can
  // attribute to this agent are eligible: those under a project-scoped search
  // root, or (codex, whose sessions dir is global) whose session_meta cwd matches
  // this project. Returns true when the active transcript was switched.
  #followRotation() {
    if (this.stopped || !this.agentConfig) return false;
    let currentMtime = 0;
    try {
      currentMtime = statSync(this.transcriptPath).mtimeMs;
    } catch {
      currentMtime = 0;
    }
    let best;
    for (const file of snapshotTranscriptFiles(this.agentConfig).values()) {
      if (file.path === this.transcriptPath || file.mtimeMs <= currentMtime) continue;
      if (!this.#isOwnedTranscript(file.path)) continue;
      if (!best || file.mtimeMs > best.mtimeMs) best = file;
    }
    if (!best) return false;
    this.transcriptPath = best.path;
    this.lastKnownSize = 0;
    this.lastMessageCount = 0;
    this.partialLine = '';
    this.fallbackMessageSeq = 0;
    this.transcriptEpoch++;
    return true;
  }

  #isOwnedTranscript(path) {
    const cached = this.ownershipCache.get(path);
    if (cached !== undefined) return cached;
    let owned = false;
    for (const root of this.agentConfig.searchRoots ?? []) {
      if (root.scoped && isPathInside(path, root.dir)) {
        owned = true;
        break;
      }
    }
    if (!owned && this.agentType === 'codex') {
      owned = codexTranscriptCwd(path) === resolve(this.projectPath);
    }
    this.ownershipCache.set(path, owned);
    return owned;
  }

  async #rediscoverTranscript() {
    if (!this.agentConfig || this.stopped) return;
    const transcript = await this.#discoverTranscript(this.discoveryBaseline ?? new Map(), 1);
    if (!transcript) return;
    if (this.transcriptPath !== transcript.path) {
      this.partialLine = '';
      this.fallbackMessageSeq = 0;
      this.transcriptEpoch++;
    }
    this.transcriptPath = transcript.path;
    this.lastKnownSize = transcript.offsetBytes ?? 0;
    this.lastMessageCount = transcript.offsetMessages ?? 0;
  }

  async #syncJsonlTranscript() {
    try {
      const stat = statSync(this.transcriptPath);
      if (stat.size < this.lastKnownSize) {
        this.lastKnownSize = 0;
        this.partialLine = '';
        this.fallbackMessageSeq = 0;
        this.transcriptEpoch++;
      }
      if (stat.size === this.lastKnownSize) return;

      const fullText = readFileSync(this.transcriptPath, 'utf8');
      const chunk = this.partialLine + fullText.slice(this.lastKnownSize);
      this.lastKnownSize = stat.size;

      const lines = chunk.split(/\r?\n/);
      this.partialLine = chunk.endsWith('\n') || chunk.endsWith('\r') ? '' : (lines.pop() ?? '');
      for (const raw of lines) {
        if (!raw.trim()) continue;
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch {
          continue;
        }
        const recordKey = `${this.transcriptPath}:jsonl:${this.transcriptEpoch}:${this.fallbackMessageSeq++}`;
        await this.#emitParsedMessages(this.parseTranscriptLine(parsed), recordKey);
      }
    } catch {
      // The agent may be writing the file; retry on the next poll.
    }
  }

  async #syncJsonTranscript() {
    try {
      const parsed = JSON.parse(readFileSync(this.transcriptPath, 'utf8'));
      const records = Array.isArray(parsed) ? parsed : parsed.messages;
      if (!Array.isArray(records)) return;
      if (records.length < this.lastMessageCount) {
        this.lastMessageCount = 0;
        this.transcriptEpoch++;
      }
      const baseIndex = this.lastMessageCount;
      const next = records.slice(baseIndex);
      this.lastMessageCount = records.length;
      for (const [index, record] of next.entries()) {
        await this.#emitParsedMessages(this.parseTranscriptMessage(record), `${this.transcriptPath}:json:${this.transcriptEpoch}:${baseIndex + index}`);
      }
    } catch {
      // The JSON document may be mid-write; retry on the next poll.
    }
  }

  async #emitParsedMessages(messages, recordKey) {
    let partIndex = 0;
    for (const message of messages ?? []) {
      const fallbackKey = recordKey ? `${recordKey}:${partIndex}` : undefined;
      partIndex++;
      const partKey = messageKey(message, fallbackKey);
      if (this.emitted.has(partKey)) continue;
      this.emitted.set(partKey, true);
      if (message.kind === 'session_config') {
        await this.#applyCliSessionConfig(message.payload);
        continue;
      }
      if (message.role === 'user') {
        await this.#emitUserMessage(message);
        continue;
      }
      await this.#emitMessage(message);
      if (message.finalizesTurn) await this.#completeActiveTurn('completed');
      else this.#scheduleImplicitCompletionIfReady(message);
    }
  }

  // Mirror a CLI-side config change (e.g. codex `/model` typed in the TUI) back
  // to the core so the web UI's selector follows it. Tagged source "terminal"
  // so the core does not echo it back as a model-switch keystroke.
  async #applyCliSessionConfig(config) {
    const model = String(config?.model ?? '').trim();
    const permissionMode = config?.permissionMode == null || config?.permissionMode === '' ? '' : normalizePermissionMode(config.permissionMode);
    const effort = String(config?.effort ?? '').trim();
    const patch = { configSource: 'terminal' };
    if (model && model !== this.lastSyncedModel) {
      this.lastSyncedModel = model;
      patch.model = model;
    }
    if (permissionMode && permissionMode !== this.permissionMode) {
      this.permissionMode = permissionMode;
      patch.permissionMode = permissionMode;
    }
    if (effort && effort !== this.effort) {
      this.effort = effort;
      patch.effort = effort;
    }
    if (Object.keys(patch).length === 1 || !this.session?.id) return;
    if (typeof this.core.updateSession !== 'function') return;
    this.session = await this.core.updateSession(this.session.id, patch).catch(() => this.session);
  }

  async #applySessionConfigEvent(config, { modelOnly = false } = {}) {
    const source = String(config?.source ?? 'web');
    const model = String(config?.model ?? '').trim();
    const permissionMode = config?.permissionMode == null || config?.permissionMode === '' ? '' : normalizePermissionMode(config.permissionMode);
    const effort = String(config?.effort ?? '').trim();
    const shouldSwitchModel = source === 'web' && model && model !== this.lastSyncedModel;
    if (model) {
      this.model = model;
      this.lastSyncedModel = model;
    }
    if (!modelOnly) {
      if (permissionMode) this.permissionMode = permissionMode;
      if (effort) this.effort = effort;
      if (typeof config?.fastMode === 'boolean') this.fastMode = config.fastMode;
      if (typeof config?.planMode === 'boolean') this.planMode = config.planMode;
    }
    if (shouldSwitchModel && this.paneId) {
      const input = nativeModelSwitchInput(this.agentType, model);
      if (input) await this.core.inputPane(this.paneId, input).catch(() => undefined);
    }
  }

  async #emitUserMessage(message) {
    const content = String(message.content ?? '');
    const normalized = normalizePrompt(content);
    if (!normalized) return;
    if (this.#consumePendingWebEcho(normalized)) return;
    if (this.activeTurnId) await this.#completeActiveTurn('completed');
    const result = await this.core.sendUserMessage(this.conversationId, content, 'terminal');
    const saved = result?.messages?.[0];
    this.activeTurnId = String(saved?.turnId ?? saved?.id ?? '') || undefined;
    this.activeOwner = 'terminal';
    if (this.session && this.activeTurnId) {
      this.session = await this.core.acquireLock(this.session.id, 'terminal', this.activeTurnId).catch(() => this.session);
    }
  }

  #consumePendingWebEcho(normalized) {
    if (!decrementCount(this.pendingWebEchoes, normalized)) return false;
    for (const [turnId, prompt] of this.pendingWebEchoTurns) {
      if (prompt === normalized) {
        this.pendingWebEchoTurns.delete(turnId);
        break;
      }
    }
    return true;
  }

  #forgetPendingWebEcho(turnId) {
    const normalized = this.pendingWebEchoTurns.get(turnId);
    if (!normalized) return;
    this.pendingWebEchoTurns.delete(turnId);
    decrementCount(this.pendingWebEchoes, normalized);
  }

  async #emitMessage(message) {
    const { finalizesTurn, key, ...rest } = message;
    await this.core.createAgentMessage(this.conversationId, {
      role: rest.role ?? 'assistant',
      kind: rest.kind ?? 'text',
      content: rest.content ?? '',
      turnId: this.activeTurnId,
      status: rest.status ?? 'completed',
      source: 'agent',
      payload: rest.payload,
    });
  }

  async #completeActiveTurn(status) {
    if (!this.activeTurnId) return;
    const turnId = this.activeTurnId;
    const owner = this.activeOwner ?? 'web';
    this.activeTurnId = undefined;
    this.activeOwner = undefined;
    this.#clearImplicitCompletion(turnId);
    this.#forgetPendingWebEcho(turnId);
    this.#resolveTurnCompletion(turnId);
    await this.core.completeTurn(this.conversationId, turnId, status).catch(() => undefined);
    if (this.session) {
      this.session = await this.core.releaseLock(this.session.id, owner, status === 'completed' || status === 'canceled' ? 'idle' : 'error').catch(() => this.session);
    }
  }

  async #emitStartupError(content) {
    if (this.startupErrorEmitted) return;
    this.startupErrorEmitted = true;
    await this.#emitMessage({
      kind: 'error',
      content,
      status: 'failed',
      payload: { agentType: this.agentType, startup: true },
    }).catch(() => undefined);
    if (this.activeTurnId) await this.#completeActiveTurn('failed').catch(() => undefined);
    await this.#updateLifecycle({ status: 'error' });
  }

  #scheduleImplicitCompletionIfReady(message) {
    if (!this.activeTurnId || this.implicitTurnCompleteMs < 0) return;
    const turnId = this.activeTurnId;
    this.#clearImplicitCompletion(turnId);
    if (message.kind !== 'text' || (message.role && message.role !== 'assistant')) return;
    if (message.status && message.status !== 'completed') return;
    const timer = setTimeout(() => {
      if (this.activeTurnId === turnId) void this.#completeActiveTurn('completed');
    }, this.implicitTurnCompleteMs);
    this.implicitCompletionTimers.set(turnId, timer);
  }

  #clearImplicitCompletion(turnId) {
    const timer = this.implicitCompletionTimers.get(turnId);
    if (!timer) return;
    clearTimeout(timer);
    this.implicitCompletionTimers.delete(turnId);
  }

  async #waitUntilInputReady() {
    const delayMs = (this.inputReadyAt ?? 0) - Date.now();
    if (delayMs > 0) await delay(delayMs);
  }

  #scheduleStartupConfirmation(agentConfig) {
    const input = agentConfig.startupConfirmInput;
    if (!input || !this.paneId || typeof this.core.inputPane !== 'function') return;
    const delayMs = nativeStartupConfirmDelayMs(this.env);
    setTimeout(() => {
      if (this.stopped || this.stopping) return;
      void this.core.inputPane(this.paneId, input).catch(() => undefined);
    }, delayMs);
  }

  #createTurnInjected(turnId) {
    if (!turnId || this.turnInjected.has(turnId)) return this.#waitForTurnInjected(turnId);
    let resolveInjected;
    const promise = new Promise((resolveWait) => {
      resolveInjected = resolveWait;
    });
    this.turnInjected.set(turnId, { promise, resolve: resolveInjected });
    return promise;
  }

  #waitForTurnInjected(turnId) {
    return this.turnInjected.get(turnId)?.promise ?? Promise.resolve();
  }

  #resolveTurnInjected(turnId) {
    const waiter = this.turnInjected.get(turnId);
    if (!waiter) return;
    this.turnInjected.delete(turnId);
    waiter.resolve();
  }

  #waitForTurnCompletion(turnId) {
    if (!turnId || this.turnCompleted.has(turnId)) return Promise.resolve();
    return new Promise((resolveWait) => {
      const waiters = this.turnCompletionWaiters.get(turnId) ?? [];
      waiters.push(resolveWait);
      this.turnCompletionWaiters.set(turnId, waiters);
    });
  }

  #resolveTurnCompletion(turnId) {
    if (!turnId) return;
    this.turnCompleted.add(turnId);
    const waiters = this.turnCompletionWaiters.get(turnId) ?? [];
    this.turnCompletionWaiters.delete(turnId);
    for (const resolveWait of waiters) resolveWait();
  }

  async stop() {
    this.stopping = true;
    this.stopped = true;
    for (const timer of this.implicitCompletionTimers.values()) clearTimeout(timer);
    this.implicitCompletionTimers.clear();
    await this.#completeActiveTurn('failed').catch(() => undefined);
    if (this.proc && !this.proc.killed) this.proc.kill?.();
    await this.#updateLifecycle({ status: 'closed', statusReason: 'controller stopped' });
    this.core.close?.();
  }

  async #updateLifecycle(patch) {
    if (!this.session?.id || typeof this.core.updateSession !== 'function') return;
    this.session = await this.core.updateSession(this.session.id, patch).catch(() => this.session);
  }
}

export function getAgentConfig(agentType, projectPath, { homeDir = homedir(), env = process.env, model, permissionMode, passthroughArgs = [] } = {}) {
  const encodedPath = encodeProjectPath(projectPath);
  const modelArgs = nativeModelArgs(agentType, model);
  const extraArgs = Array.isArray(passthroughArgs) ? passthroughArgs : [];
  const mode = normalizePermissionMode(permissionMode);

  switch (agentType) {
    case 'claude': {
      const transcriptDir = join(homeDir, '.claude', 'projects', encodedPath);
      const permissionArgs = mode === 'full-access' ? ['--dangerously-skip-permissions'] : [];
      return {
        command: env.EVCOD_CLAUDE_BIN ?? env.CLAUDE_BIN ?? 'claude',
        args: [...permissionArgs, ...modelArgs, '--add-dir', projectPath, ...extraArgs],
        ensureDirs: [transcriptDir],
        searchRoots: [{ dir: transcriptDir, recursive: false, scoped: true }],
        extensions: ['.jsonl'],
        transcriptFormat: 'jsonl',
        parseTranscriptLine: normalizeClaudeTranscriptLine,
        inputReadyDelayMs: nativeInputReadyDelayMs(env),
        startupConfirmInput: shouldAutoAcceptClaudeBypassWarning(env, mode) ? '2\r' : undefined,
        env: {},
      };
    }

    case 'codex': {
      const transcriptDir = join(homeDir, '.codex', 'sessions');
      return {
        command: env.EVCOD_CODEX_BIN ?? env.CODEX_BIN ?? 'codex',
        args: [...modelArgs, ...extraArgs],
        ensureDirs: [transcriptDir],
        searchRoots: [{ dir: transcriptDir, recursive: true, scoped: false }],
        extensions: ['.jsonl'],
        transcriptFormat: 'jsonl',
        parseTranscriptLine: normalizeCodexTranscriptLine,
        inputReadyDelayMs: nativeInputReadyDelayMs(env),
        env: {},
      };
    }

    case 'gemini': {
      const geminiRoot = join(homeDir, '.gemini');
      const slug = geminiProjectSlug(projectPath, homeDir);
      const projectChatDir = join(geminiRoot, 'tmp', slug, 'chats');
      return {
        command: env.EVCOD_GEMINI_BIN ?? env.GEMINI_BIN ?? 'gemini',
        args: [...modelArgs, ...extraArgs],
        ensureDirs: [projectChatDir],
        searchRoots: [
          { dir: projectChatDir, recursive: false, scoped: true },
          { dir: join(geminiRoot, 'tmp'), recursive: true, scoped: false },
        ],
        extensions: ['.json'],
        transcriptFormat: 'json',
        parseTranscriptMessage: normalizeGeminiTranscriptMessage,
        inputReadyDelayMs: nativeInputReadyDelayMs(env),
        env: {},
      };
    }

    case 'qwen': {
      const transcriptDir = join(homeDir, '.qwen', 'projects', encodedPath, 'chats');
      return {
        command: env.EVCOD_QWEN_BIN ?? env.QWEN_BIN ?? 'qwen',
        args: [...modelArgs, ...extraArgs],
        ensureDirs: [transcriptDir],
        searchRoots: [{ dir: transcriptDir, recursive: false, scoped: true }],
        extensions: ['.jsonl'],
        transcriptFormat: 'jsonl',
        parseTranscriptLine: normalizeQwenTranscriptLine,
        inputReadyDelayMs: nativeInputReadyDelayMs(env),
        env: {},
      };
    }

    default:
      return null;
  }
}

// Keystrokes that switch the active model inside a native agent TUI. Best-effort
// and consistent with how prompts/permissions are injected: claude/codex/gemini/
// qwen all expose a `/model <id>` slash command in their interactive UI.
export function nativeModelSwitchInput(agentType, model) {
  const trimmed = String(model ?? '').trim();
  if (!trimmed) return '';
  const normalized = String(agentType ?? '').toLowerCase();
  if (['claude', 'codex', 'gemini', 'qwen'].includes(normalized)) {
    return terminalSubmit(`/model ${trimmed}`);
  }
  return '';
}

function nativeModelArgs(agentType, model) {
  const trimmed = String(model ?? '').trim();
  if (!trimmed) return [];
  switch (agentType) {
    case 'claude':
    case 'codex':
    case 'gemini':
    case 'qwen':
      return ['--model', trimmed];
    default:
      return [];
  }
}

export function encodeProjectPath(path) {
  const raw = String(path ?? '');
  const absolute = /^[a-zA-Z]:[\\/]/.test(raw) ? raw : resolve(raw);
  return absolute.replace(/[^a-zA-Z0-9]/g, '-');
}

function isPathInside(path, dir) {
  const base = resolve(dir);
  const target = resolve(path);
  return target === base || target.startsWith(base + sep);
}

// Read the cwd a codex rollout was started in (recorded in its session_meta
// record) so a globally-stored rollout can be attributed to a project.
function codexTranscriptCwd(path) {
  try {
    for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
      if (!raw.trim()) continue;
      let record;
      try {
        record = JSON.parse(raw);
      } catch {
        continue;
      }
      const cwd = record?.payload?.cwd ?? record?.cwd;
      if (record?.type === 'session_meta' || cwd) {
        return cwd ? resolve(String(cwd)) : '';
      }
    }
  } catch {
    // Unreadable file: treat as unattributable.
  }
  return '';
}

function snapshotTranscriptFiles(config) {
  const files = new Map();
  for (const root of config.searchRoots) {
    for (const file of listFiles(root.dir, root.recursive, config.extensions)) {
      try {
        const stat = statSync(file);
        files.set(file, {
          path: file,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          messageCount: config.transcriptFormat === 'json' ? jsonMessageCount(file) : undefined,
        });
      } catch {
        // Ignore files that disappear between readdir and stat.
      }
    }
  }
  return files;
}

function listFiles(dir, recursive, extensions) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (recursive) out.push(...listFiles(path, true, extensions));
      continue;
    }
    if (entry.isFile() && extensions.includes(extname(entry.name))) out.push(path);
  }
  return out;
}

function jsonMessageCount(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const records = Array.isArray(parsed) ? parsed : parsed.messages;
    return Array.isArray(records) ? records.length : 0;
  } catch {
    return 0;
  }
}

function geminiProjectSlug(projectPath, homeDir) {
  const projectsPath = join(homeDir, '.gemini', 'projects.json');
  const normalizedProjectPath = normalizeProjectPath(projectPath);
  if (existsSync(projectsPath)) {
    try {
      const projects = JSON.parse(readFileSync(projectsPath, 'utf8')).projects ?? {};
      for (const [path, slug] of Object.entries(projects)) {
        if (normalizeProjectPath(path) === normalizedProjectPath && typeof slug === 'string' && slug) return slug;
      }
    } catch {
      // Fall through to deterministic slug fallback.
    }
  }
  return slugify(basename(resolve(projectPath))) || 'project';
}

function normalizeProjectPath(path) {
  return normalize(resolve(path)).replace(/\\/g, '/').toLowerCase();
}

function slugify(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function messageKey(message, fallbackKey) {
  if (fallbackKey) return `${message.kind ?? 'text'}:${fallbackKey}`;
  if (message.key) return message.key;
  const payload = message.payload ?? {};
  const toolCallId = payload.toolCallId ?? payload.call_id ?? payload.id;
  if (toolCallId) return `${message.kind}:${toolCallId}`;
  return `${message.kind ?? 'text'}:${JSON.stringify([message.content ?? '', payload]).slice(0, 500)}`;
}

function normalizePrompt(value) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim();
}

function agentPromptFromMessage(message, payload) {
  return String(payload?.agentContent ?? message?.payload?.agentContent ?? message?.content ?? '');
}

// Inject a chat prompt into a native agent's TUI and submit it. A bare CR
// submits the current input, so a multi-line prompt sent as "a\rb\r" would be
// submitted line-by-line (splitting one prompt into several and breaking the
// web-echo dedup). Modern agent TUIs (claude/codex/gemini/qwen) enable
// bracketed paste, so wrap multi-line text in paste markers — newlines inside a
// paste are treated as literal newlines — then send a single trailing CR to
// submit the whole prompt at once. Single-line prompts keep the simple path.
function terminalSubmit(value) {
  const text = String(value ?? '');
  if (/[\r\n]/.test(text)) {
    return `\x1b[200~${text.replace(/\r\n/g, '\n')}\x1b[201~\r`;
  }
  return `${text}\r`;
}

function nativePermissionResponseInput(agentType, { response, allow, permission = {} } = {}) {
  const explicit = explicitPermissionResponseInput(response, allow, permission);
  if (explicit) return terminalSubmit(explicit);
  const normalizedAgent = String(agentType ?? '').toLowerCase();
  if (normalizedAgent === 'claude') return allow ? '1\r' : '2\r';
  if (['codex', 'gemini', 'qwen'].includes(normalizedAgent)) return allow ? 'y\r' : 'n\r';
  return '';
}

function explicitPermissionResponseInput(response, allow, permission) {
  const mappings = permission.providerResponseInputs ?? permission.responseInputs ?? permission.terminalInputs;
  if (mappings && typeof mappings === 'object') {
    const byResponse = stringFromUnknown(mappings[response]);
    if (byResponse) return byResponse;
    const byDecision = stringFromUnknown(mappings[allow ? 'allow' : 'deny']);
    if (byDecision) return byDecision;
  }
  const direct = stringFromUnknown(permission.terminalInput ?? permission.responseInput);
  if (direct) return direct;
  const decisionInput = allow
    ? stringFromUnknown(permission.allowInput ?? permission.approveInput ?? permission.acceptInput)
    : stringFromUnknown(permission.denyInput ?? permission.rejectInput ?? permission.declineInput);
  return decisionInput;
}

function stringFromUnknown(value) {
  return typeof value === 'string' && value.trim() ? value : '';
}

function nativeInputReadyDelayMs(env) {
  const parsed = Number.parseInt(env.EVCOD_NATIVE_INPUT_READY_DELAY_MS ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_INPUT_READY_DELAY_MS;
}

function nativeImplicitTurnCompleteMs(env) {
  const parsed = Number.parseInt(env.EVCOD_NATIVE_IMPLICIT_TURN_COMPLETE_MS ?? '', 10);
  return Number.isFinite(parsed) ? parsed : DEFAULT_IMPLICIT_TURN_COMPLETE_MS;
}

function nativeDiscoveryPollMs(env) {
  const parsed = Number.parseInt(env.EVCOD_NATIVE_DISCOVERY_POLL_MS ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DISCOVERY_POLL_MS;
}

function nativeMirrorPollMs(env) {
  const parsed = Number.parseInt(env.EVCOD_NATIVE_MIRROR_POLL_MS ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : MIRROR_POLL_MS;
}

function nativeStartupConfirmDelayMs(env) {
  const parsed = Number.parseInt(env.EVCOD_NATIVE_STARTUP_CONFIRM_DELAY_MS ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_STARTUP_CONFIRM_DELAY_MS;
}

function normalizePermissionMode(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  return ['full-access', 'ask-first', 'read-only'].includes(normalized) ? normalized : 'full-access';
}

function shouldAutoAcceptClaudeBypassWarning(env, mode) {
  if (mode !== 'full-access') return false;
  return String(env.EVCOD_CLAUDE_AUTO_ACCEPT_BYPASS_WARNING ?? '1') !== '0';
}

function incrementCount(map, key) {
  if (!key) return;
  map.set(key, (map.get(key) ?? 0) + 1);
}

function decrementCount(map, key) {
  const count = map.get(key) ?? 0;
  if (count <= 0) return false;
  if (count === 1) map.delete(key);
  else map.set(key, count - 1);
  return true;
}

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

import { spawn } from 'node:child_process';
import { OpencodeServer, delay, normalizeOpencodeMessage } from './opencode-server.js';
import { buildToolPayload } from './tool-detail.js';

const DEFAULT_MODEL = { providerID: 'opencode', modelID: 'big-pickle' };
const POLL_INTERVAL_MS = 600;

// Orchestrates the "native TUI + conversation intercept" experience for opencode,
// mirroring HAPI's wrap-don't-rewrite model:
//   1. spawn a headless `opencode serve`,
//   2. create (or reuse) one session,
//   3. spawn the real `opencode attach <url> --session <sid>` TUI in the pane so
//      the user sees opencode's own interface — not a custom readline,
//   4. poll that session and mirror its parts (reasoning/text/tool/usage) into the
//      evcod chat so the web conversation stays in sync,
//   5. forward chat prompts (evcod relay `turn.requested`) into the same session,
//      so a message typed in the web chat also appears in the TUI.
export class OpencodeTuiController {
  constructor({ core, conversationId, paneId, projectId, cwd = process.cwd(), model = DEFAULT_MODEL, attach = true }) {
    this.core = core;
    this.conversationId = conversationId;
    this.paneId = paneId;
    this.projectId = projectId;
    this.cwd = cwd;
    this.model = parseOpencodeModel(model) ?? model;
    this.modelKey = opencodeModelKey(this.model);
    this.permissionMode = undefined;
    this.effort = undefined;
    this.fastMode = false;
    this.planMode = false;
    this.attach = attach;
    this.server = undefined;
    this.serverProc = undefined;
    this.tuiProc = undefined;
    this.sessionId = undefined;
    this.session = undefined;
    this.emitted = new Map(); // partKey -> { messageId, status }
    this.openByPart = new Map(); // partKey -> evcod message id (for streaming deltas)
    this.syncedUserMessages = new Set();
    this.pendingWebEchoes = new Map();
    this.completedMessages = new Set();
    this.completedTurns = new Set();
    this.cancelledTurns = new Set();
    this.currentTurnId = undefined;
    this.activeOwner = undefined;
    this.locked = false;
    this.stopped = false;
    this.scheduledTurns = new Set();
    this.turnQueue = Promise.resolve();
  }

  async start() {
    if (!this.conversationId) {
      const conversation = await this.core.createConversation(this.projectId, 'opencode session');
      this.conversationId = conversation.id;
    }
    this.session = await this.core.bindSession({
      conversationId: this.conversationId,
      paneId: this.paneId,
      agentType: 'opencode',
    });
    await this.#updateLifecycle({ status: 'initializing', statusReason: 'opencode server starting' });
    const url = await this.#startServer();
    this.server = new OpencodeServer(url);
    await this.server.waitReady();
    this.sessionId = await this.server.createSession();
    await this.#updateLifecycle({
      status: 'idle',
      statusReason: 'opencode session ready',
      providerSessionId: this.sessionId,
    });
    return { url, sessionId: this.sessionId };
  }

  async #startServer() {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const command = process.env.OPENCODE_BIN ?? 'opencode';
    this.serverProc = spawn(command, ['serve', '--hostname', '127.0.0.1', '--port', String(port)], {
      cwd: this.cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.serverProc.stdout?.resume();
    this.serverProc.stderr?.resume();
    return url;
  }

  // Print the exact command for the native TUI; the caller (the terminal pane)
  // runs it so the user sees opencode's own interface attached to our session.
  attachCommand() {
    const command = process.env.OPENCODE_BIN ?? 'opencode';
    return `${command} attach ${this.server.baseUrl} --session ${this.sessionId} --dir ${quote(this.cwd)}`;
  }

  subscribe() {
    return this.core.subscribe((event) => void this.#handleEvent(event));
  }

  // Process any user prompt that landed before we subscribed (the web chat can
  // auto-start the wrapper and POST the first message before our relay socket is
  // open, so that turn.requested would otherwise be lost). Dedup by turnId means
  // the live handler won't re-run a turn we pick up here.
  async catchUpPending() {
    const messages = await this.core.listMessages(this.conversationId).catch(() => []);
    let pending = [];
    for (const message of messages) {
      if (message.role === 'user') pending.push(message);
      else if (message.role === 'assistant') pending = [];
    }
    for (const message of pending) {
      const turnId = String(message.turnId ?? message.id ?? '');
      if (turnId) void this.enqueuePrompt(agentPromptFromMessage(message), turnId, message.source ?? 'web');
    }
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
    } else if (event.event === 'agent.config.changed' || event.event === 'agent.model.changed') {
      await this.#applySessionConfigEvent(event.payload, { modelOnly: event.event === 'agent.model.changed' });
    } else if (event.event === 'agent.cancel.requested') {
      if (this.currentTurnId) this.cancelledTurns.add(this.currentTurnId);
      if (this.sessionId) await this.server.abort(this.sessionId);
      await this.#completeActiveTurn('canceled').catch(() => undefined);
    }
  }

  async enqueuePrompt(prompt, turnId, source) {
    if (!turnId || this.scheduledTurns.has(turnId)) return this.turnQueue;
    this.scheduledTurns.add(turnId);
    if (this.session && !this.session.lockOwner) {
      await this.#updateLifecycle({ status: 'pending_turn', statusReason: 'turn queued' });
    }
    this.turnQueue = this.turnQueue.catch(() => undefined).then(() => this.promptFromChat(prompt, turnId, source));
    return this.turnQueue;
  }

  // A prompt typed in the web chat (or sent from the terminal) goes to the SAME
  // opencode session, so it shows in the native TUI too, then streams back.
  async promptFromChat(prompt, turnId, source) {
    if (!prompt.trim() || this.stopped) return;
    const owner = source === 'terminal' ? 'terminal' : 'web';
    this.currentTurnId = turnId || undefined;
    this.activeOwner = owner;
    try {
      this.session = await this.core.acquireLock(this.session.id, owner, turnId, undefined, this.sessionId);
      this.locked = true;
      if (owner !== 'terminal') this.#trackPendingWebEcho(prompt);
      await this.server.sendMessage(this.sessionId, prompt, this.model);
      await this.#drainUntilComplete();
      if (this.cancelledTurns.delete(turnId)) return;
      await this.core.completeTurn(this.conversationId, turnId, 'completed');
      this.session = await this.core.releaseLock(this.session.id, owner, 'idle');
    } catch (error) {
      await this.#emitError(error instanceof Error ? error.message : String(error));
      await this.core.completeTurn(this.conversationId, turnId, 'failed').catch(() => undefined);
      if (this.session) this.session = await this.core.releaseLock(this.session.id, owner, 'error').catch(() => this.session);
    } finally {
      this.locked = false;
      this.currentTurnId = undefined;
      this.activeOwner = undefined;
    }
  }

  // Poll the opencode session and stream every new/changed part into evcod until
  // the latest assistant message reports time.completed (or we hit the cap).
  async #drainUntilComplete(maxMs = 180000) {
    const deadline = Date.now() + maxMs;
    let settledRounds = 0;
    while (Date.now() < deadline && !this.stopped) {
      const messages = await this.server.listMessages(this.sessionId).catch(() => undefined);
      if (messages) {
        const done = await this.#syncMessages(messages);
        if (done) {
          // One more sync to flush trailing parts, then finish.
          await delay(POLL_INTERVAL_MS);
          await this.#syncMessages(await this.server.listMessages(this.sessionId).catch(() => messages));
          return;
        }
        settledRounds = 0;
      } else {
        settledRounds += 1;
        if (settledRounds > 8) return;
      }
      await delay(POLL_INTERVAL_MS);
    }
  }

  // Continuous background mirror so the chat reflects work even when the user is
  // driving from the TUI (not via a chat prompt). Runs for the controller's life.
  async runMirror() {
    while (!this.stopped) {
      if (!this.locked) await this.syncOnce();
      await delay(POLL_INTERVAL_MS * 2);
    }
  }

  async syncOnce() {
    const messages = await this.server?.listMessages(this.sessionId).catch(() => undefined);
    if (messages) await this.#syncMessages(messages);
  }

  async #syncMessages(messages) {
    let latestComplete = false;
    for (const raw of messages) {
      const { messageId, role, parts, completed, tokens } = normalizeOpencodeMessage(raw);
      if (role === 'user') {
        await this.#syncUserMessage(messageId, parts);
        continue;
      }
      const messageComplete = Boolean(completed);
      for (const part of parts) {
        await this.#syncPart(part, messageComplete);
      }
      if (messageComplete && tokens && !this.completedMessages.has(messageId)) {
        this.completedMessages.add(messageId);
        await this.#emitUsage(`${messageId}:usage`, tokens);
      }
      if (messageComplete && this.activeOwner === 'terminal') {
        await this.#completeActiveTurn(this.cancelledTurns.has(this.currentTurnId) ? 'canceled' : 'completed');
      }
      latestComplete = messageComplete;
    }
    return latestComplete;
  }

  async #syncUserMessage(messageId, parts) {
    if (!messageId || this.syncedUserMessages.has(messageId)) return;
    const content = parts
      .filter((part) => part.kind === 'text')
      .map((part) => part.text)
      .filter(Boolean)
      .join('\n')
      .trim();
    this.syncedUserMessages.add(messageId);
    if (!content) return;
    const normalized = normalizePrompt(content);
    if (this.#consumePendingWebEcho(normalized)) return;
    const result = await this.core.sendUserMessage(this.conversationId, content, 'terminal');
    const saved = result?.messages?.[0];
    const turnId = String(saved?.turnId ?? saved?.id ?? '');
    if (!turnId) return;
    this.scheduledTurns.add(turnId);
    this.currentTurnId = turnId;
    this.activeOwner = 'terminal';
    if (this.session) {
      this.session = await this.core.acquireLock(this.session.id, 'terminal', turnId, undefined, this.sessionId).catch(() => this.session);
    }
  }

  async #syncPart(part, messageComplete) {
    if (part.kind === 'usage') {
      // Per-message usage is emitted once from the message-level tokens (with the
      // richer totals); skip the intermediate step-finish usage parts.
      return;
    }
    if (part.kind === 'tool') {
      await this.#emitTool(part);
      return;
    }
    // text / reasoning: create once, then append deltas as the text grows.
    const status = messageComplete ? 'completed' : part.status;
    const existing = this.openByPart.get(part.partKey);
    if (!existing) {
      const saved = await this.core.createAgentMessage(this.conversationId, {
        role: part.role,
        kind: part.kind === 'reasoning' ? 'reasoning' : 'text',
        content: part.text,
        turnId: this.currentTurnId,
        status,
        source: 'agent',
      });
      this.openByPart.set(part.partKey, { id: saved.id, length: part.text.length, status });
      return;
    }
    if (part.text.length > existing.length) {
      const delta = part.text.slice(existing.length);
      await this.core.appendDelta(this.conversationId, existing.id, delta, status);
      existing.length = part.text.length;
      existing.status = status;
    } else if (status !== existing.status) {
      await this.core.updateMessage(this.conversationId, existing.id, status);
      existing.status = status;
    }
  }

  async #emitTool(part) {
    const key = part.partKey;
    const prev = this.emitted.get(key);
    const status = part.status === 'completed' || part.status === 'error' ? (part.status === 'error' ? 'failed' : 'completed') : 'running';
    if (!prev) {
      const call = await this.core.createAgentMessage(this.conversationId, {
        role: 'assistant',
        kind: 'tool_call',
        content: part.toolName,
        turnId: this.currentTurnId,
        status,
        source: 'agent',
        payload: buildToolPayload({
          toolCallId: key,
          toolName: part.toolName,
          turnId: this.currentTurnId,
          input: part.input,
          output: part.output,
          error: part.error,
          status,
          payload: part.raw ?? {},
        }),
      });
      this.emitted.set(key, { messageId: call.id, status });
    } else if (prev.status !== status) {
      await this.core.updateMessage(this.conversationId, prev.messageId, status, {
        ...buildToolPayload({
          toolCallId: key,
          toolName: part.toolName,
          turnId: this.currentTurnId,
          input: part.input,
          output: part.output,
          error: part.error,
          status,
          payload: part.raw ?? {},
        }),
      });
      prev.status = status;
    }
    // Emit a paired tool_result once the tool settles.
    if ((status === 'completed' || status === 'failed') && !this.emitted.has(`${key}:result`)) {
      this.emitted.set(`${key}:result`, { status });
      await this.core.createAgentMessage(this.conversationId, {
        role: 'assistant',
        kind: 'tool_result',
        content: typeof part.output === 'string' ? part.output : JSON.stringify(part.output ?? part.error ?? ''),
        turnId: this.currentTurnId,
        status,
        source: 'agent',
        payload: buildToolPayload({
          toolCallId: key,
          toolName: part.toolName,
          turnId: this.currentTurnId,
          input: part.input,
          output: part.output,
          error: part.error,
          status,
          payload: part.raw ?? {},
        }),
      });
    }
  }

  async #emitUsage(key, tokens) {
    if (this.emitted.has(key)) return;
    this.emitted.set(key, { status: 'completed' });
    await this.core.createAgentMessage(this.conversationId, {
      role: 'assistant',
      kind: 'usage',
      content: '',
      turnId: this.currentTurnId,
      status: 'completed',
      source: 'agent',
      payload: {
        inputTokens: tokens.input ?? 0,
        outputTokens: tokens.output ?? 0,
        totalTokens: tokens.total ?? (tokens.input ?? 0) + (tokens.output ?? 0),
        reasoningTokens: tokens.reasoning,
        cache: tokens.cache,
      },
    });
  }

  async #emitError(message) {
    await this.core.createAgentMessage(this.conversationId, {
      role: 'assistant',
      kind: 'error',
      content: message,
      turnId: this.currentTurnId,
      status: 'failed',
      source: 'agent',
    });
  }

  async #applySessionConfigEvent(config, { modelOnly = false } = {}) {
    const source = String(config?.source ?? 'web');
    const model = parseOpencodeModel(config?.model);
    const nextModelKey = opencodeModelKey(model);
    const shouldSwitchModel = source === 'web' && model && nextModelKey !== this.modelKey;
    if (model) {
      this.model = model;
      this.modelKey = nextModelKey;
    }
    if (!modelOnly) {
      const permissionMode = String(config?.permissionMode ?? '').trim();
      const effort = String(config?.effort ?? '').trim();
      if (permissionMode) this.permissionMode = permissionMode;
      if (effort) this.effort = effort;
      if (typeof config?.fastMode === 'boolean') this.fastMode = config.fastMode;
      if (typeof config?.planMode === 'boolean') this.planMode = config.planMode;
    }
    if (shouldSwitchModel && this.paneId && typeof this.core.inputPane === 'function') {
      await this.core.inputPane(this.paneId, terminalSubmit(`/model ${model.providerID}/${model.modelID}`)).catch(() => undefined);
    }
  }

  async #completeActiveTurn(status) {
    if (!this.currentTurnId || this.completedTurns.has(this.currentTurnId)) return;
    const turnId = this.currentTurnId;
    const owner = this.activeOwner ?? 'web';
    this.completedTurns.add(turnId);
    this.currentTurnId = undefined;
    this.activeOwner = undefined;
    await this.core.completeTurn(this.conversationId, turnId, status).catch(() => undefined);
    if (this.session) {
      this.session = await this.core.releaseLock(this.session.id, owner, status === 'completed' || status === 'canceled' ? 'idle' : 'error').catch(() => this.session);
    }
  }

  #trackPendingWebEcho(prompt) {
    const normalized = normalizePrompt(prompt);
    if (!normalized) return;
    this.pendingWebEchoes.set(normalized, (this.pendingWebEchoes.get(normalized) ?? 0) + 1);
  }

  #consumePendingWebEcho(normalized) {
    const count = this.pendingWebEchoes.get(normalized) ?? 0;
    if (count <= 0) return false;
    if (count === 1) this.pendingWebEchoes.delete(normalized);
    else this.pendingWebEchoes.set(normalized, count - 1);
    return true;
  }

  async stop() {
    this.stopped = true;
    await this.#completeActiveTurn('failed').catch(() => undefined);
    if (this.sessionId) await this.server?.abort(this.sessionId).catch(() => undefined);
    if (this.tuiProc && !this.tuiProc.killed) this.tuiProc.kill();
    if (this.serverProc && !this.serverProc.killed) this.serverProc.kill();
    await this.#updateLifecycle({ status: 'closed', statusReason: 'controller stopped' });
    this.core.close?.();
  }

  async #updateLifecycle(patch) {
    if (!this.session?.id || typeof this.core.updateSession !== 'function') return;
    this.session = await this.core.updateSession(this.session.id, patch).catch(() => this.session);
  }
}

function quote(value) {
  if (/^[A-Za-z0-9_./:\\-]+$/.test(value)) return value;
  return `"${value.replace(/(["\\])/g, '\\$1')}"`;
}

function parseOpencodeModel(value) {
  if (value && typeof value === 'object' && value.providerID && value.modelID) {
    return { providerID: String(value.providerID), modelID: String(value.modelID) };
  }
  const text = String(value ?? '').trim();
  const slash = text.indexOf('/');
  if (slash <= 0 || slash === text.length - 1) return undefined;
  return { providerID: text.slice(0, slash), modelID: text.slice(slash + 1) };
}

function opencodeModelKey(model) {
  return model?.providerID && model?.modelID ? `${model.providerID}/${model.modelID}` : '';
}

function terminalSubmit(value) {
  return `${value}\r`;
}

function normalizePrompt(value) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim();
}

function agentPromptFromMessage(message, payload) {
  return String(payload?.agentContent ?? message?.payload?.agentContent ?? message?.content ?? '');
}

// Ask the OS for an ephemeral free port by binding to 0.
async function freePort() {
  const net = await import('node:net');
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

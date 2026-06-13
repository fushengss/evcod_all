import { randomUUID } from 'node:crypto';

const TEXT_FLUSH_MS = 75;
const TEXT_FLUSH_BYTES = 3072;

export class SessionController {
  constructor({ core, backend, agentType, conversationId, paneId, projectId, passthroughArgs = [], terminalMode = false }) {
    this.core = core;
    this.backend = backend;
    this.agentType = agentType;
    this.conversationId = conversationId;
    this.paneId = paneId;
    this.projectId = projectId;
    this.passthroughArgs = passthroughArgs;
    this.terminalMode = terminalMode;
    this.session = undefined;
    this.currentAbort = undefined;
    this.currentTurnId = undefined;
    this.scheduledTurns = new Set();
    this.turnQueue = Promise.resolve();
    this.openMessages = new Map();
    this.buffers = new Map();
  }

  async start() {
    if (!this.conversationId) {
      const conversation = await this.core.createConversation(this.projectId, `${this.agentType} session`);
      this.conversationId = conversation.id;
    }
    this.session = await this.core.bindSession({
      conversationId: this.conversationId,
      paneId: this.paneId,
      agentType: this.agentType,
    });
    await this.updateLifecycle({ status: 'initializing', statusReason: 'backend initializing' });
    await this.backend.initialize({
      agentType: this.agentType,
      cwd: process.cwd(),
      passthroughArgs: this.passthroughArgs ?? [],
      emit: (message) => this.emitAgentMessage(message),
    });
    await this.backend.newSession({ conversationId: this.conversationId, paneId: this.paneId });
    await this.updateLifecycle({ status: 'idle', statusReason: 'backend ready' });
    return this.session;
  }

  subscribe() {
    return this.core.subscribe((event) => void this.handleEvent(event));
  }

  async handleEvent(event) {
    if (!event || event.type !== 'event') return;
    if (event.payload?.conversationId !== this.conversationId) return;
    if (event.event === 'turn.requested') {
      const message = event.payload.message;
      if (message?.source === 'agent') return;
      const turnId = String(event.payload.turnId ?? message?.turnId ?? randomUUID());
      await this.enqueuePrompt(agentPromptFromMessage(message, event.payload), turnId, String(event.payload.source ?? message?.source ?? 'web'));
    } else if (event.event === 'permission.responded') {
      const permission = event.payload.permission ?? {};
      const requestId = String(permission.id ?? permission.permissionId ?? event.payload.permissionId ?? '');
      if (!requestId) return;
      const response = String(permission.response ?? event.payload.response ?? '').toLowerCase();
      await this.backend.respondToPermission({
        requestId,
        response,
        allow: response === 'allow' || response === 'approved' || response === 'yes',
        permission,
      });
    } else if (event.event === 'agent.cancel.requested') {
      await this.backend.cancelPrompt();
      this.currentAbort?.abort();
    }
  }

  async promptFromTerminal(prompt) {
    const result = await this.core.sendUserMessage(this.conversationId, prompt, 'terminal');
    const message = result.messages?.[0];
    await this.enqueuePrompt(prompt, message?.turnId ?? randomUUID(), 'terminal');
  }

  async enqueuePrompt(prompt, turnId, source) {
    const normalizedTurnId = String(turnId || randomUUID());
    if (this.scheduledTurns.has(normalizedTurnId)) return this.turnQueue;
    this.scheduledTurns.add(normalizedTurnId);
    if (this.session && !this.session.lockOwner) {
      await this.updateLifecycle({ status: 'pending_turn', statusReason: 'turn queued' });
    }
    this.turnQueue = this.turnQueue.catch(() => undefined).then(() => this.runPrompt(prompt, normalizedTurnId, source));
    return this.turnQueue;
  }

  async runPrompt(prompt, turnId, source) {
    if (!prompt.trim() || !this.session) return;
    const owner = source === 'terminal' ? 'terminal' : 'web';
    this.currentAbort = new AbortController();
    this.currentTurnId = turnId;
    try {
      this.session = await this.core.acquireLock(this.session.id, owner, turnId);
      await this.backend.prompt({ prompt, turnId, source, signal: this.currentAbort.signal });
      await this.flushAll('completed');
      await this.core.completeTurn(this.conversationId, turnId, 'completed');
      this.session = await this.core.releaseLock(this.session.id, owner, 'idle');
    } catch (error) {
      await this.emitAgentMessage({
        kind: 'error',
        role: 'assistant',
        content: error instanceof Error ? error.message : String(error),
        status: 'failed',
      });
      await this.flushAll('failed');
      await this.core.completeTurn(this.conversationId, turnId, 'failed').catch(() => undefined);
      if (this.session) await this.core.releaseLock(this.session.id, owner, 'error').catch(() => undefined);
    } finally {
      this.currentAbort = undefined;
      this.currentTurnId = undefined;
    }
  }

  async emitAgentMessage(message) {
    const kind = message.kind ?? 'text';
    if (kind === 'text' || kind === 'reasoning') {
      await this.emitBuffered(message);
      return;
    }
    // Finalize any open text/reasoning bubbles before a tool/usage/plan/error so
    // the timeline stays in order — text emitted after a tool starts a fresh
    // bubble below it instead of merging back into the earlier text above it.
    await this.flushAll('completed');
    const saved = await this.core.createAgentMessage(this.conversationId, {
      role: message.role ?? 'assistant',
      kind,
      content: message.content ?? '',
      turnId: this.currentTurnId,
      status: message.status ?? 'completed',
      source: 'agent',
      payload: message.payload,
    });
    return saved;
  }

  async emitBuffered(message) {
    const kind = message.kind ?? 'text';
    const role = message.role ?? 'assistant';
    const key = streamKey(message);
    let item = this.openMessages.get(key);
    if (!item) {
      const saved = await this.core.createAgentMessage(this.conversationId, {
        role,
        kind,
        content: '',
        turnId: this.currentTurnId,
        status: message.status ?? 'streaming',
        source: 'agent',
        payload: message.payload,
      });
      item = { id: saved.id, lastFlush: Date.now(), bytes: 0, timer: undefined };
      this.openMessages.set(key, item);
      this.buffers.set(key, '');
    }
    const next = `${this.buffers.get(key) ?? ''}${message.content ?? ''}`;
    this.buffers.set(key, next);
    item.bytes += Buffer.byteLength(message.content ?? '', 'utf8');
    const age = Date.now() - item.lastFlush;
    if (age >= TEXT_FLUSH_MS || item.bytes >= TEXT_FLUSH_BYTES || message.status === 'completed') {
      await this.flushKey(key, message.status ?? 'streaming', message.payload);
      return;
    }
    if (!item.timer) {
      item.timer = setTimeout(() => {
        item.timer = undefined;
        void this.flushKey(key, 'streaming');
      }, TEXT_FLUSH_MS);
    }
  }

  async flushKey(key, status = 'streaming', payload) {
    const item = this.openMessages.get(key);
    if (!item) return;
    const delta = this.buffers.get(key) ?? '';
    if (!delta && status === 'streaming') return;
    this.buffers.set(key, '');
    item.bytes = 0;
    item.lastFlush = Date.now();
    if (item.timer) {
      clearTimeout(item.timer);
      item.timer = undefined;
    }
    await this.core.appendDelta(this.conversationId, item.id, delta, status, payload);
    if (status === 'completed' || status === 'failed') {
      this.openMessages.delete(key);
      this.buffers.delete(key);
    }
  }

  async flushAll(status = 'completed') {
    const keys = [...this.openMessages.keys()];
    await Promise.all(keys.map((key) => this.flushKey(key, status)));
  }

  async stop() {
    this.currentAbort?.abort();
    await this.backend.disconnect();
    await this.flushAll('completed').catch(() => undefined);
    await this.updateLifecycle({ status: 'closed', statusReason: 'controller stopped' });
    this.core.close();
  }

  async updateLifecycle(patch) {
    if (!this.session || typeof this.core.updateSession !== 'function') return;
    this.session = await this.core.updateSession(this.session.id, patch).catch(() => this.session);
  }
}

function streamKey(message) {
  return `${message.role ?? 'assistant'}:${message.kind ?? 'text'}`;
}

function agentPromptFromMessage(message, payload) {
  return String(payload?.agentContent ?? message?.payload?.agentContent ?? message?.content ?? '');
}

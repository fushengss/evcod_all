export class CoreBridge {
  constructor({ coreUrl, apiKey, WebSocketImpl = globalThis.WebSocket, fetchImpl = globalThis.fetch }) {
    this.coreUrl = (coreUrl ?? 'http://127.0.0.1:4865').replace(/\/$/, '');
    this.apiKey = apiKey ?? '';
    this.WebSocketImpl = WebSocketImpl;
    this.fetchImpl = fetchImpl;
    this.socket = undefined;
  }

  async request(path, init = {}) {
    const response = await this.fetchImpl(`${this.coreUrl}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
        ...(init.headers ?? {}),
      },
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({ message: response.statusText }));
      throw new Error(body.message ?? response.statusText);
    }
    if (response.status === 204) return undefined;
    return response.json();
  }

  async createConversation(projectId, title = 'Agent session') {
    return this.request('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({ projectId, title }),
    });
  }

  async sendUserMessage(conversationId, content, source = 'web') {
    return this.request(`/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content, source }),
    });
  }

  async listMessages(conversationId) {
    return this.request(`/api/conversations/${conversationId}/messages`);
  }

  async listTurns(conversationId) {
    return this.request(`/api/conversations/${conversationId}/turns`);
  }

  async listTimeline(conversationId, { afterSeq = 0, limit = 500 } = {}) {
    const params = new URLSearchParams();
    if (afterSeq) params.set('afterSeq', String(afterSeq));
    if (limit) params.set('limit', String(limit));
    const query = params.toString();
    return this.request(`/api/conversations/${conversationId}/timeline${query ? `?${query}` : ''}`);
  }

  async listPermissions(conversationId) {
    return this.request(`/api/conversations/${conversationId}/permissions`);
  }

  async createPermission(conversationId, permission) {
    return this.request(`/api/conversations/${conversationId}/permissions`, {
      method: 'POST',
      body: JSON.stringify(permission),
    });
  }

  async respondPermission(conversationId, permissionId, response, responder = 'agent') {
    return this.request(`/api/conversations/${conversationId}/permissions/${permissionId}/respond`, {
      method: 'POST',
      body: JSON.stringify({ response, responder }),
    });
  }

  async listQueue(conversationId) {
    return this.request(`/api/conversations/${conversationId}/queue`);
  }

  async enqueueMessage(conversationId, { content, source = 'web', scheduledAt, payload } = {}) {
    return this.request(`/api/conversations/${conversationId}/queue`, {
      method: 'POST',
      body: JSON.stringify({ content, source, scheduledAt, payload }),
    });
  }

  async sendQueuedMessage(conversationId, queuedMessageId) {
    return this.request(`/api/conversations/${conversationId}/queue/${queuedMessageId}/send`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async cancelQueuedMessage(conversationId, queuedMessageId) {
    return this.request(`/api/conversations/${conversationId}/queue/${queuedMessageId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  // Type text into a pane's terminal — used to inject chat prompts into a native
  // agent TUI (claude/codex/...) that owns the pane's stdin.
  async inputPane(paneId, data) {
    return this.request(`/api/terminal/panes/${paneId}/input`, {
      method: 'POST',
      body: JSON.stringify({ data, encoding: 'utf8' }),
    });
  }

  async bindSession({ conversationId, paneId, agentType }) {
    return this.request('/api/agent/sessions', {
      method: 'POST',
      body: JSON.stringify({ conversationId, paneId, agentType }),
    });
  }

  async listSessions(conversationId) {
    const qs = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : '';
    return this.request(`/api/agent/sessions${qs}`);
  }

  async acquireLock(sessionId, owner, turnId, expectedVersion, providerSessionId) {
    return this.request(`/api/agent/sessions/${sessionId}/lock`, {
      method: 'POST',
      body: JSON.stringify({ owner, turnId, expectedVersion, providerSessionId }),
    });
  }

  async releaseLock(sessionId, owner, status = 'idle') {
    return this.request(`/api/agent/sessions/${sessionId}/release`, {
      method: 'POST',
      body: JSON.stringify({ owner, status }),
    });
  }

  async updateSession(sessionId, patch) {
    return this.request(`/api/agent/sessions/${sessionId}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  async cancelSession(sessionId, owner = 'web') {
    return this.request(`/api/agent/sessions/${sessionId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ owner }),
    });
  }

  async createAgentMessage(conversationId, message) {
    return this.request(`/api/conversations/${conversationId}/agent/messages`, {
      method: 'POST',
      body: JSON.stringify(message),
    });
  }

  async appendDelta(conversationId, messageId, delta, status, payload) {
    return this.request(`/api/conversations/${conversationId}/agent/messages/${messageId}`, {
      method: 'PATCH',
      body: JSON.stringify({ delta, status, payload }),
    });
  }

  async updateMessage(conversationId, messageId, status, payload) {
    return this.request(`/api/conversations/${conversationId}/agent/messages/${messageId}`, {
      method: 'PUT',
      body: JSON.stringify({ status, payload }),
    });
  }

  async completeTurn(conversationId, turnId, status = 'completed') {
    return this.request(`/api/conversations/${conversationId}/turns/${turnId}/complete`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    });
  }

  async rejectTurn(conversationId, turnId, consumerId, reason = '') {
    return this.request(`/api/conversations/${conversationId}/turns/${turnId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ consumerId, reason }),
    });
  }

  async retryTurn(conversationId, turnId, source = 'web') {
    return this.request(`/api/conversations/${conversationId}/turns/${turnId}/retry`, {
      method: 'POST',
      body: JSON.stringify({ source }),
    });
  }

  subscribe(onEvent) {
    if (!this.WebSocketImpl) {
      throw new Error('WebSocket is not available in this Node runtime');
    }
    const url = `${this.coreUrl.replace(/^http/, 'ws')}/ws/relay?token=${encodeURIComponent(this.apiKey)}`;
    const socket = new this.WebSocketImpl(url);
    this.socket = socket;
    socket.addEventListener('message', (message) => {
      try {
        onEvent(JSON.parse(message.data));
      } catch {
        // Ignore malformed frames.
      }
    });
    return socket;
  }

  close() {
    this.socket?.close();
  }
}

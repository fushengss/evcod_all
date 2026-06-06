// Minimal HTTP client for a headless `opencode serve` instance. The TUI
// orchestrator uses this to drive and observe the same session that the native
// `opencode attach` TUI is rendering, so chat and terminal stay in sync.

export class OpencodeServer {
  constructor(baseUrl, { fetchImpl = globalThis.fetch } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.fetchImpl = fetchImpl;
  }

  async #json(path, init) {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    });
    if (!response.ok) {
      throw new Error(`opencode ${path} -> ${response.status} ${await response.text().catch(() => '')}`);
    }
    if (response.status === 204) return undefined;
    return response.json();
  }

  async waitReady(timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        await this.#json('/session', { method: 'GET' });
        return true;
      } catch {
        await delay(200);
      }
    }
    throw new Error('opencode server did not become ready');
  }

  listSessions() {
    return this.#json('/session', { method: 'GET' });
  }

  async createSession() {
    const session = await this.#json('/session', { method: 'POST', body: '{}' });
    return session?.id ?? session?.info?.id;
  }

  // Fire-and-forget prompt: opencode streams the assistant reply into the
  // session, which the orchestrator's poller picks up.
  sendMessage(sessionId, text, model) {
    const body = { parts: [{ type: 'text', text }] };
    if (model?.providerID && model?.modelID) body.model = { providerID: model.providerID, modelID: model.modelID };
    return this.#json(`/session/${sessionId}/message`, { method: 'POST', body: JSON.stringify(body) });
  }

  listMessages(sessionId) {
    return this.#json(`/session/${encodeURIComponent(sessionId)}/message`, { method: 'GET' });
  }

  abort(sessionId) {
    return this.#json(`/session/${encodeURIComponent(sessionId)}/abort`, { method: 'POST', body: '{}' }).catch(() => undefined);
  }
}

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Normalize one opencode message (info + parts) into the shape the evcod chat
// understands. Returns an ordered list of { partKey, role, kind, text, status,
// payload } so the caller can diff against what it has already emitted.
export function normalizeOpencodeMessage(message) {
  const info = message.info ?? message;
  const role = info.role ?? 'assistant';
  const parts = message.parts ?? info.parts ?? [];
  const messageId = info.id ?? message.id ?? '';
  const out = [];
  parts.forEach((part, index) => {
    const partKey = `${messageId}:${part.id ?? index}`;
    const type = part.type;
    if (type === 'text') {
      const text = String(part.text ?? '');
      if (!text) return;
      out.push({ partKey, role, kind: 'text', text, status: partStatus(part) });
    } else if (type === 'reasoning') {
      const text = String(part.text ?? part.reasoning ?? '');
      if (!text) return;
      out.push({ partKey, role: 'assistant', kind: 'reasoning', text, status: partStatus(part) });
    } else if (type === 'tool') {
      const state = part.state ?? {};
      const status = state.status ?? 'pending';
      out.push({
        partKey,
        role: 'assistant',
        kind: 'tool',
        toolName: part.tool ?? part.name ?? 'tool',
        status,
        input: state.input ?? part.input,
        output: state.output ?? state.result,
        error: state.error ?? (status === 'error' ? state.output : undefined),
      });
    } else if (type === 'step-finish') {
      const tokens = part.tokens ?? {};
      out.push({ partKey, role: 'assistant', kind: 'usage', tokens });
    }
  });
  return { messageId, role, parts: out };
}

function partStatus(part) {
  const status = part.state?.status ?? part.status;
  if (status === 'completed' || status === 'done') return 'completed';
  if (status === 'error' || status === 'failed') return 'failed';
  return 'streaming';
}

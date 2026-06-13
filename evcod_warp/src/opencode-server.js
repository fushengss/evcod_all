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
  const info = asRecord(message?.info) ?? asRecord(message?.data?.info) ?? asRecord(message?.message) ?? asRecord(message?.data) ?? asRecord(message) ?? {};
  const role = inferRole(message, info);
  const rawParts = collectOpencodeParts(message, info);
  const messageId = firstString(info, 'id', 'messageId', 'messageID') ?? firstString(message, 'id', 'messageId', 'messageID') ?? fallbackMessageId(role, rawParts.length ? rawParts : info);
  const out = [];
  rawParts.forEach((part, index) => {
    out.push(...normalizeOpencodePart(part, index, messageId, role));
  });
  if (out.length === 0) {
    const text = opencodeText(message?.content ?? info.content ?? message?.text ?? info.text ?? message?.message ?? info.message);
    if (text) out.push({ partKey: `${messageId}:text`, role, kind: 'text', text, status: messageStatus(message, info) });
  }
  return {
    messageId,
    role,
    parts: out,
    completed: isOpencodeMessageComplete(message, info),
    tokens: opencodeTokens(message, info),
  };
}

function partStatus(part) {
  const status = part?.state?.status ?? part?.status ?? part?.state;
  if (status === 'completed' || status === 'done') return 'completed';
  if (status === 'error' || status === 'failed') return 'failed';
  return 'streaming';
}

function normalizeOpencodePart(rawPart, index, messageId, messageRole) {
  const part = asRecord(rawPart) ?? { text: rawPart };
  const type = String(part.type ?? part.kind ?? '').toLowerCase().replace(/_/g, '-');
  const partKey = `${messageId}:${part.id ?? part.partId ?? part.partID ?? index}`;
  if (type === 'step-finish' || type === 'step-finished' || type === 'usage' || type === 'token-usage') {
    return [{ partKey, role: 'assistant', kind: 'usage', tokens: part.tokens ?? part.usage ?? part }];
  }
  if (isToolPart(type, part)) {
    const state = asRecord(part.state) ?? part;
    const status = String(state.status ?? part.status ?? 'pending');
    return [{
      partKey,
      role: 'assistant',
      kind: 'tool',
      toolName: String(part.tool ?? part.name ?? part.toolName ?? state.tool ?? state.name ?? 'tool'),
      status,
      input: state.input ?? part.input ?? state.arguments ?? part.arguments ?? state.args ?? part.args,
      output: state.output ?? state.result ?? part.output ?? part.result,
      error: state.error ?? part.error ?? (status === 'error' || status === 'failed' ? state.output ?? part.output : undefined),
      raw: part,
    }];
  }
  if (isReasoningPart(type, part)) {
    const text = opencodeText(part.text ?? part.reasoning ?? part.thinking ?? part.content ?? part.message ?? part.delta);
    return text ? [{ partKey, role: 'assistant', kind: 'reasoning', text, status: partStatus(part) }] : [];
  }
  const text = opencodeText(part.text ?? part.content ?? part.message ?? part.delta ?? part.input ?? part.output);
  return text ? [{ partKey, role: part.role ?? messageRole, kind: 'text', text, status: partStatus(part) }] : [];
}

function inferRole(message, info) {
  const value = String(message?.role ?? info.role ?? message?.type ?? info.type ?? '').toLowerCase();
  if (value.includes('user')) return 'user';
  if (value.includes('system')) return 'system';
  return 'assistant';
}

function collectOpencodeParts(message, info) {
  const candidates = [
    message?.parts,
    info.parts,
    message?.data?.parts,
    info.data?.parts,
    message?.message?.parts,
    info.message?.parts,
    message?.content,
    info.content,
  ];
  for (const value of candidates) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

function isOpencodeMessageComplete(message, info) {
  const status = String(message?.status ?? info.status ?? message?.state ?? info.state ?? '').toLowerCase();
  return Boolean(message?.time?.completed ?? info.time?.completed ?? message?.completed ?? info.completed) ||
    status === 'completed' ||
    status === 'done' ||
    status === 'idle';
}

function messageStatus(message, info) {
  return isOpencodeMessageComplete(message, info) ? 'completed' : 'streaming';
}

function opencodeTokens(message, info) {
  return info.tokens ?? message?.tokens ?? info.usage ?? message?.usage;
}

function isToolPart(type, part) {
  return type === 'tool' ||
    type === 'tool-call' ||
    type === 'tool-use' ||
    type === 'tool-invocation' ||
    part.tool ||
    part.toolName ||
    part.functionCall;
}

function isReasoningPart(type, part) {
  return type === 'reasoning' ||
    type === 'thinking' ||
    type === 'thought' ||
    part.reasoning != null ||
    part.thinking != null;
}

function opencodeText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(opencodeText).filter(Boolean).join('\n');
  if (typeof value !== 'object') return String(value);
  return opencodeText(value.text ?? value.content ?? value.message ?? value.delta ?? value.input_text ?? value.output_text);
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function firstString(value, ...keys) {
  const record = asRecord(value);
  if (!record) return undefined;
  for (const key of keys) {
    const item = record[key];
    if (typeof item === 'string' && item) return item;
  }
  return undefined;
}

function fallbackMessageId(role, value) {
  return `opencode:${role}:${JSON.stringify(value ?? '').slice(0, 180)}`;
}

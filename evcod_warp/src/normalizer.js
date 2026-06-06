export function normalizeClaudeEvent(event) {
  if (event.type === 'assistant' && event.message?.content) {
    return flattenClaudeContent(event.message.content);
  }
  if (event.type === 'result') {
    return [{ kind: 'usage', status: 'completed', payload: event.usage ?? event }];
  }
  if (event.type === 'system') {
    return [{ kind: 'plan', role: 'system', status: 'completed', content: event.subtype ?? 'system', payload: event }];
  }
  if (event.type === 'error') {
    return [{ kind: 'error', status: 'failed', content: event.message ?? JSON.stringify(event), payload: event }];
  }
  if (event.text) {
    return [{ kind: 'text', content: String(event.text), status: 'streaming', payload: event }];
  }
  return [];
}

function flattenClaudeContent(blocks) {
  const out = [];
  for (const block of blocks) {
    if (block.type === 'text') {
      out.push({ kind: 'text', content: block.text ?? '', status: 'streaming', payload: block });
    } else if (block.type === 'thinking') {
      out.push({ kind: 'reasoning', content: block.thinking ?? block.text ?? '', status: 'streaming', payload: block });
    } else if (block.type === 'tool_use') {
      out.push({
        kind: 'tool_call',
        content: block.name ?? 'tool',
        status: 'running',
        payload: { toolCallId: block.id, toolName: block.name, input: block.input },
      });
    } else if (block.type === 'tool_result') {
      out.push({
        kind: 'tool_result',
        content: typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? ''),
        status: block.is_error ? 'failed' : 'completed',
        payload: { toolCallId: block.tool_use_id, isError: block.is_error },
      });
    }
  }
  return out;
}

// Parse one line from a Claude Code session transcript (~/.claude/projects/<cwd>/<id>.jsonl).
// Transcript lines are complete (not token-streamed): assistant lines carry content
// blocks; tool results arrive as user-role lines with tool_result blocks; plain
// string user content is the human prompt (already shown in chat) and is skipped.
export function normalizeClaudeTranscriptLine(line) {
  if (!line || typeof line !== 'object') return [];
  const content = line.message?.content;
  if (line.type === 'assistant') {
    if (Array.isArray(content)) return flattenClaudeContent(content).map(finalizeTranscriptStatus);
    if (typeof content === 'string' && content) return [{ kind: 'text', content, status: 'completed', payload: line }];
    return [];
  }
  if (line.type === 'user' && Array.isArray(content)) {
    return flattenClaudeContent(content).filter((message) => message.kind === 'tool_result');
  }
  if (line.type === 'result') {
    return [{ kind: 'usage', status: 'completed', payload: line.usage ?? line }];
  }
  return [];
}

// Transcript lines are already final, so streamed text/reasoning is complete.
function finalizeTranscriptStatus(message) {
  if (message.kind === 'text' || message.kind === 'reasoning') return { ...message, status: 'completed' };
  return message;
}

export function normalizeAcpNotification(frame) {
  const params = frame.params ?? {};
  const update = params.update ?? params;
  const kind = update.kind ?? update.type ?? update.sessionUpdate ?? frame.method;
  const text = update.text ?? update.content?.text ?? update.content;
  if (kind === 'user_message_chunk') {
    return [];
  }
  if (kind === 'agent_message_chunk') {
    return [{ kind: 'text', role: 'assistant', content: String(text ?? ''), status: 'streaming', payload: frame }];
  }
  if (kind === 'agent_thought_chunk') {
    return [{ kind: 'reasoning', content: String(text ?? ''), status: 'streaming', payload: frame }];
  }
  if (kind === 'thinking' || kind === 'reasoning') {
    return [{ kind: 'reasoning', content: String(text ?? ''), status: 'streaming', payload: frame }];
  }
  if (kind === 'text' || kind === 'session/update/text' || update.text) {
    return [{ kind: 'text', content: String(text ?? ''), status: 'streaming', payload: frame }];
  }
  if (kind === 'tool_call' || kind === 'toolCall') {
    return [{ kind: 'tool_call', content: String(update.name ?? 'tool'), status: update.status ?? 'running', payload: update }];
  }
  if (kind === 'tool_result' || kind === 'toolResult') {
    return [{ kind: 'tool_result', content: String(update.content ?? ''), status: update.status ?? 'completed', payload: update }];
  }
  if (kind === 'usage') {
    return [{ kind: 'usage', status: 'completed', payload: update }];
  }
  if (kind === 'error') {
    return [{ kind: 'error', content: String(update.message ?? update.error ?? 'agent error'), status: 'failed', payload: update }];
  }
  return [];
}

export function normalizeCodexEvent(event) {
  const type = event.type ?? event.event ?? event.msg?.type;
  const payload = event.msg ?? event;
  if (type === 'agent_message' || type === 'message' || payload.text) {
    return [{ kind: 'text', content: String(payload.text ?? payload.message ?? ''), status: 'streaming', payload }];
  }
  if (type === 'agent_reasoning' || type === 'reasoning') {
    return [{ kind: 'reasoning', content: String(payload.text ?? payload.reasoning ?? ''), status: 'streaming', payload }];
  }
  if (type === 'tool_call') {
    return [{ kind: 'tool_call', content: String(payload.name ?? 'tool'), status: payload.status ?? 'running', payload }];
  }
  if (type === 'tool_result') {
    return [{ kind: 'tool_result', content: String(payload.output ?? payload.content ?? ''), status: payload.status ?? 'completed', payload }];
  }
  if (type === 'token_usage' || type === 'usage') {
    return [{ kind: 'usage', status: 'completed', payload }];
  }
  if (type === 'error') {
    return [{ kind: 'error', content: String(payload.message ?? 'codex error'), status: 'failed', payload }];
  }
  return [];
}

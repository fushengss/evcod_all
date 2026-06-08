import { buildToolPayload } from './tool-detail.js';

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
        payload: buildToolPayload({ toolCallId: block.id, toolName: block.name, input: block.input, status: 'running', payload: block }),
      });
    } else if (block.type === 'tool_result') {
      const content = typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '');
      out.push({
        kind: 'tool_result',
        content,
        status: block.is_error ? 'failed' : 'completed',
        payload: buildToolPayload({
          toolCallId: block.tool_use_id,
          output: block.is_error ? undefined : content,
          error: block.is_error ? content : undefined,
          status: block.is_error ? 'failed' : 'completed',
          payload: { ...block, isError: block.is_error },
        }),
      });
    }
  }
  return out;
}

function parseMaybeJson(value) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function stringifyContent(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function extractCodexText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map(codexContentPartText).filter(Boolean).join('\n');
  }
  return codexContentPartText(value);
}

function codexContentPartText(part) {
  if (part == null) return '';
  if (typeof part === 'string') return part;
  if (typeof part !== 'object') return String(part);
  const type = part.type;
  const value = part.text ?? part.message ?? part.delta ?? part.reasoning ?? part.content;
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return extractCodexText(value);
  if (type === 'text' || type === 'input_text' || type === 'output_text') return stringifyContent(value);
  return '';
}

// Parse one line from a Claude Code session transcript (~/.claude/projects/<cwd>/<id>.jsonl).
// Transcript lines are complete (not token-streamed): assistant lines carry content
// blocks; tool results arrive as user-role lines with tool_result blocks; plain
// string user content is the native TUI prompt and is mirrored as a terminal
// user message unless the controller recognizes it as a web-injected prompt.
export function normalizeClaudeTranscriptLine(line) {
  if (!line || typeof line !== 'object') return [];
  const content = line.message?.content;
  if (line.type === 'assistant') {
    if (Array.isArray(content)) return flattenClaudeContent(content).map(finalizeTranscriptStatus);
    if (typeof content === 'string' && content) return [{ kind: 'text', content, status: 'completed', payload: line }];
    return [];
  }
  if (line.type === 'user') {
    if (typeof content === 'string' && content.trim()) {
      return [{
        role: 'user',
        kind: 'text',
        content,
        status: 'completed',
        payload: line,
        key: `claude:user:${line.uuid ?? line.promptId ?? line.timestamp ?? content.slice(0, 40)}`,
      }];
    }
    if (Array.isArray(content)) {
      const toolResults = flattenClaudeContent(content).filter((message) => message.kind === 'tool_result');
      if (toolResults.length > 0) return toolResults;
      const text = content.map((block) => block.text ?? block.content?.text ?? '').filter(Boolean).join('\n');
      return text
        ? [{
            role: 'user',
            kind: 'text',
            content: text,
            status: 'completed',
            payload: line,
            key: `claude:user:${line.uuid ?? line.promptId ?? line.timestamp ?? text.slice(0, 40)}`,
          }]
        : [];
    }
  }
  if (line.type === 'result') {
    return [{ kind: 'usage', status: 'completed', payload: line.usage ?? line, finalizesTurn: true, key: `claude:result:${line.uuid ?? line.sessionId ?? line.timestamp ?? ''}` }];
  }
  return [];
}

// Parse one JSONL record from a Codex CLI rollout transcript
// (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl).
export function normalizeCodexTranscriptLine(line) {
  if (!line || typeof line !== 'object') return [];
  const payload = line.payload ?? {};
  const type = payload.type;
  if (line.type === 'response_item') {
    if (type === 'message') {
      const text = extractCodexText(payload.content);
      if (payload.role === 'user') {
        return text.trim() && !shouldIgnoreSyntheticCodexUserMessage(text)
          ? [{
              role: 'user',
              kind: 'text',
              content: text,
              status: 'completed',
              payload,
              key: `codex:user:${payload.id ?? line.timestamp ?? text.slice(0, 40)}`,
            }]
          : [];
      }
      if (payload.role && payload.role !== 'assistant') return [];
      return text
        ? [{ kind: 'text', role: 'assistant', content: text, status: 'completed', payload, key: `codex:message:${payload.id ?? line.timestamp ?? text.slice(0, 40)}` }]
        : [];
    }
    if (type === 'reasoning') {
      const summary = Array.isArray(payload.summary)
        ? payload.summary.map((part) => part.text ?? part.summary ?? '').filter(Boolean).join('\n')
        : stringifyContent(payload.summary);
      return summary
        ? [{ kind: 'reasoning', content: summary, status: 'completed', payload, key: `codex:reasoning:${line.timestamp ?? summary.slice(0, 40)}` }]
        : [];
    }
    if (type === 'function_call' || type === 'custom_tool_call' || type === 'tool_search_call') {
      const input = parseMaybeJson(payload.arguments ?? payload.input ?? {});
      return [
        {
          kind: 'tool_call',
          content: payload.name ?? type,
          status: payload.status === 'completed' ? 'completed' : 'running',
          payload: buildToolPayload({
            toolCallId: payload.call_id,
            toolName: payload.name ?? type,
            input,
            status: payload.status === 'completed' ? 'completed' : 'running',
            payload,
          }),
          key: `codex:tool_call:${payload.call_id ?? line.timestamp ?? payload.name ?? ''}`,
        },
      ];
    }
    if (type === 'function_call_output' || type === 'custom_tool_call_output' || type === 'tool_search_output') {
      const output = stringifyContent(payload.output ?? payload.tools ?? payload.execution ?? '');
      const failed = payload.status === 'failed' || payload.status === 'error';
      return [
        {
          kind: 'tool_result',
          content: output,
          status: failed ? 'failed' : 'completed',
          payload: buildToolPayload({
            toolCallId: payload.call_id,
            output: failed ? undefined : output,
            error: failed ? output : undefined,
            status: failed ? 'failed' : 'completed',
            payload,
          }),
          key: `codex:tool_result:${payload.call_id ?? line.timestamp ?? ''}`,
        },
      ];
    }
  }
  if (line.type === 'event_msg' && type === 'token_count') {
    const usage = payload.info?.last_token_usage ?? payload.info?.total_token_usage ?? payload.info ?? payload;
    return [{ kind: 'usage', status: 'completed', payload: usage, key: `codex:usage:${line.timestamp ?? JSON.stringify(usage).slice(0, 80)}` }];
  }
  if (line.type === 'event_msg' && type === 'user_message') {
    const content = codexUserMessageText(payload);
    return content.trim() && !shouldIgnoreSyntheticCodexUserMessage(content)
      ? [{
          role: 'user',
          kind: 'text',
          content,
          status: 'completed',
          payload,
          key: `codex:user:${payload.id ?? line.timestamp ?? content.slice(0, 40)}`,
        }]
      : [];
  }
  if (line.type === 'event_msg' && (type === 'agent_message' || type === 'agent_message_delta')) {
    const content = extractCodexText(payload.message ?? payload.text ?? payload.content ?? payload.delta);
    return content
      ? [{
          role: 'assistant',
          kind: 'text',
          content,
          status: 'completed',
          payload,
          key: `codex:${type}:${payload.id ?? line.timestamp ?? content.slice(0, 40)}`,
        }]
      : [];
  }
  if (line.type === 'event_msg' && (type === 'agent_reasoning' || type === 'agent_reasoning_delta')) {
    const content = extractCodexText(payload.delta ?? payload.text ?? payload.message ?? payload.reasoning ?? payload.content);
    return content
      ? [{
          kind: 'reasoning',
          content,
          status: 'completed',
          payload,
          key: `codex:${type}:${payload.id ?? line.timestamp ?? content.slice(0, 40)}`,
        }]
      : [];
  }
  if (line.type === 'event_msg' && type === 'task_complete') {
    return [{ kind: 'usage', status: 'completed', payload, finalizesTurn: true, key: `codex:task_complete:${payload.turn_id ?? line.timestamp ?? ''}` }];
  }
  if (line.type === 'event_msg' && (type === 'task_failed' || type === 'turn_aborted')) {
    const content = String(payload.message ?? payload.error ?? type);
    return [{ kind: 'error', content, status: 'failed', payload, finalizesTurn: true, key: `codex:${type}:${payload.turn_id ?? line.timestamp ?? content}` }];
  }
  if (line.type === 'event_msg' && type === 'error') {
    return [{ kind: 'error', content: String(payload.message ?? 'codex error'), status: 'failed', payload, finalizesTurn: true }];
  }
  return [];
}

function codexUserMessageText(payload) {
  if (payload.message != null) return String(payload.message);
  if (payload.text != null) return String(payload.text);
  if (payload.content != null) return extractCodexText(payload.content);
  if (Array.isArray(payload.text_elements)) {
    return payload.text_elements
      .map((part) => (typeof part === 'string' ? part : part.text ?? part.content ?? part.message ?? ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function shouldIgnoreSyntheticCodexUserMessage(content) {
  const normalized = String(content ?? '').trim();
  return normalized.startsWith('# AGENTS.md instructions') || normalized.startsWith('<environment_context>');
}

// Parse one JSONL record from Qwen Code transcripts
// (~/.qwen/projects/<encoded-cwd>/chats/<sessionId>.jsonl).
export function normalizeQwenTranscriptLine(line) {
  if (!line || typeof line !== 'object') return [];
  const message = line.message ?? {};
  const parts = Array.isArray(message.parts) ? message.parts : [];
  const out = [];
  if (line.type === 'tool_result' || parts.some((part) => part.functionResponse)) {
    for (const part of parts) {
      const response = part.functionResponse;
      if (!response) continue;
      out.push({
        kind: 'tool_result',
        content: stringifyContent(response.response?.output ?? response.response ?? ''),
        status: 'completed',
        payload: buildToolPayload({
          toolCallId: response.id,
          toolName: response.name,
          output: response.response,
          status: 'completed',
          payload: { raw: response },
        }),
        key: `qwen:tool_result:${response.id ?? line.uuid ?? line.timestamp ?? ''}`,
      });
    }
    return out;
  }
  if (line.type === 'user' || message.role === 'user') {
    const text = parts.map((part) => part.text ?? part.content ?? '').filter(Boolean).join('\n');
    return text.trim()
      ? [{
          role: 'user',
          kind: 'text',
          content: text,
          status: 'completed',
          payload: line,
          key: `qwen:user:${line.uuid ?? line.timestamp ?? text.slice(0, 40)}`,
        }]
      : [];
  }
  if (line.type === 'assistant' || message.role === 'model') {
    for (const part of parts) {
      if (part.text) {
        out.push({ kind: 'text', content: String(part.text), status: 'completed', payload: line, key: `qwen:text:${line.uuid ?? line.timestamp ?? part.text.slice(0, 40)}` });
      }
      if (part.functionCall) {
        const call = part.functionCall;
        out.push({
          kind: 'tool_call',
          content: call.name ?? 'tool',
          status: 'running',
          payload: buildToolPayload({ toolCallId: call.id, toolName: call.name, input: call.args, status: 'running', payload: { raw: call } }),
          key: `qwen:tool_call:${call.id ?? line.uuid ?? line.timestamp ?? call.name ?? ''}`,
        });
      }
    }
    if (line.usageMetadata && out.some((item) => item.kind === 'text')) {
      out.push({ kind: 'usage', status: 'completed', payload: line.usageMetadata, finalizesTurn: true, key: `qwen:usage:${line.uuid ?? line.timestamp ?? ''}` });
    }
    return out;
  }
  return [];
}

// Parse one message object from Gemini CLI chat files
// (~/.gemini/tmp/<projectSlug>/chats/session-*.json).
export function normalizeGeminiTranscriptMessage(message) {
  if (!message || typeof message !== 'object') return [];
  const userToolResults = geminiFunctionResponses(message);
  if ((message.type === 'user' || message.role === 'user' || message.type === 'tool_result') && userToolResults.length > 0) return userToolResults;
  if (message.type === 'user' || message.role === 'user') {
    const text = geminiUserText(message);
    return text.trim()
      ? [{
          role: 'user',
          kind: 'text',
          content: text,
          status: 'completed',
          payload: message,
          key: `gemini:user:${message.id ?? message.timestamp ?? text.slice(0, 40)}`,
        }]
      : [];
  }
  const out = [];
  if (message.type === 'error') {
    return [{ kind: 'error', content: String(message.content ?? message.message ?? 'gemini error'), status: 'failed', payload: message, finalizesTurn: true }];
  }
  if (message.type === 'gemini' || message.role === 'model' || message.role === 'assistant') {
    if (Array.isArray(message.thoughts)) {
      for (const thought of message.thoughts) {
        const content = [thought.subject, thought.description].filter(Boolean).join('\n');
        if (content) {
          out.push({ kind: 'reasoning', content, status: 'completed', payload: thought, key: `gemini:thought:${message.id ?? message.timestamp ?? ''}:${out.length}` });
        }
      }
    }
    const content = message.content;
    if (Array.isArray(content)) {
      for (const part of content) {
        if (part.text) out.push({ kind: 'text', content: String(part.text), status: 'completed', payload: part, key: `gemini:text:${message.id ?? message.timestamp ?? ''}:${out.length}` });
        if (part.functionCall) {
          const call = part.functionCall;
          out.push({
            kind: 'tool_call',
            content: call.name ?? 'tool',
            status: 'running',
            payload: buildToolPayload({ toolCallId: call.id ?? call.name, toolName: call.name, input: call.args, status: 'running', payload: { raw: call } }),
            key: `gemini:tool_call:${call.id ?? call.name ?? message.id ?? ''}`,
          });
        }
        if (part.functionResponse) {
          const response = part.functionResponse;
          const output = stringifyContent(response.response?.output ?? response.response ?? '');
          out.push({
            kind: 'tool_result',
            content: output,
            status: 'completed',
            payload: buildToolPayload({
              toolCallId: response.id ?? response.name,
              toolName: response.name,
              output: response.response ?? output,
              status: 'completed',
              payload: { raw: response },
            }),
            key: `gemini:tool_result:${response.id ?? response.name ?? message.id ?? ''}`,
          });
        }
      }
    } else if (content) {
      out.push({ kind: 'text', content: String(content), status: 'completed', payload: message, key: `gemini:text:${message.id ?? message.timestamp ?? String(content).slice(0, 40)}` });
    }
    if (message.tokens) {
      out.push({ kind: 'usage', status: 'completed', payload: message.tokens, finalizesTurn: true, key: `gemini:usage:${message.id ?? message.timestamp ?? ''}` });
    }
    return out;
  }
  return [];
}

function geminiFunctionResponses(message) {
  const content = message.content;
  if (!Array.isArray(content)) return [];
  const out = [];
  for (const part of content) {
    const response = part.functionResponse;
    if (!response) continue;
    const output = stringifyContent(response.response?.output ?? response.response ?? '');
    out.push({
      kind: 'tool_result',
      content: output,
      status: 'completed',
      payload: buildToolPayload({
        toolCallId: response.id ?? response.name,
        toolName: response.name,
        output: response.response ?? output,
        status: 'completed',
        payload: { raw: response },
      }),
      key: `gemini:tool_result:${response.id ?? response.name ?? message.id ?? ''}`,
    });
  }
  return out;
}

function geminiUserText(message) {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => part.text ?? part.content ?? '').filter(Boolean).join('\n');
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
    return [{
      kind: 'tool_call',
      content: String(update.name ?? 'tool'),
      status: update.status ?? 'running',
      payload: buildToolPayload({
        toolCallId: update.toolCallId ?? update.tool_call_id ?? update.callId ?? update.call_id ?? update.id,
        toolName: update.name ?? update.toolName,
        input: update.input ?? update.arguments ?? update.params,
        status: update.status ?? 'running',
        payload: update,
      }),
    }];
  }
  if (kind === 'tool_result' || kind === 'toolResult') {
    const content = String(update.content ?? update.output ?? update.result ?? '');
    const failed = update.status === 'failed' || update.status === 'error';
    return [{
      kind: 'tool_result',
      content,
      status: failed ? 'failed' : update.status ?? 'completed',
      payload: buildToolPayload({
        toolCallId: update.toolCallId ?? update.tool_call_id ?? update.callId ?? update.call_id ?? update.id,
        toolName: update.name ?? update.toolName,
        output: failed ? undefined : (update.output ?? update.result ?? content),
        error: failed ? update.error ?? content : update.error,
        status: failed ? 'failed' : update.status ?? 'completed',
        payload: update,
      }),
    }];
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
    return [{
      kind: 'tool_call',
      content: String(payload.name ?? 'tool'),
      status: payload.status ?? 'running',
      payload: buildToolPayload({
        toolCallId: payload.toolCallId ?? payload.tool_call_id ?? payload.callId ?? payload.call_id ?? payload.id,
        toolName: payload.name ?? payload.toolName,
        input: payload.input ?? payload.arguments ?? payload.params,
        status: payload.status ?? 'running',
        payload,
      }),
    }];
  }
  if (type === 'tool_result') {
    const content = String(payload.output ?? payload.content ?? '');
    const failed = payload.status === 'failed' || payload.status === 'error';
    return [{
      kind: 'tool_result',
      content,
      status: failed ? 'failed' : payload.status ?? 'completed',
      payload: buildToolPayload({
        toolCallId: payload.toolCallId ?? payload.tool_call_id ?? payload.callId ?? payload.call_id ?? payload.id,
        toolName: payload.name ?? payload.toolName,
        output: failed ? undefined : (payload.output ?? payload.content ?? content),
        error: failed ? payload.error ?? content : payload.error,
        status: failed ? 'failed' : payload.status ?? 'completed',
        payload,
      }),
    }];
  }
  if (type === 'token_usage' || type === 'usage') {
    return [{ kind: 'usage', status: 'completed', payload }];
  }
  if (type === 'error') {
    return [{ kind: 'error', content: String(payload.message ?? 'codex error'), status: 'failed', payload }];
  }
  return [];
}

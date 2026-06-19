import { buildToolPayload } from './tool-detail.js';

export function normalizeClaudeEvent(event) {
  const special = normalizeSpecialMessage(event, `claude:event:${event?.uuid ?? event?.id ?? event?.timestamp ?? ''}`);
  if (special) return [special];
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
      const todo = isTodoToolName(block.name)
        ? todoListMessage(block.input ?? block, {
            key: `claude:todo:${block.id ?? block.name ?? ''}`,
            payload: { ...block, toolCallId: block.id, toolName: block.name },
          })
        : undefined;
      if (todo) {
        out.push(todo);
        continue;
      }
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
  const special = normalizeSpecialMessage(line, `claude:${line.type ?? 'event'}:${line.uuid ?? line.id ?? line.timestamp ?? ''}`);
  if (special) return [special];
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
  const special = normalizeSpecialMessage(payload, `codex:${type ?? line.type ?? 'event'}:${payload.id ?? line.timestamp ?? ''}`);
  if (special) return [special];
  // Codex records the active model (and approval/sandbox) per turn in a
  // turn_context record. Surface it as a session_config signal so the controller
  // can mirror a CLI-side model switch back to the web UI (CLI -> UI sync).
  if (line.type === 'turn_context') {
    const model = String(payload.model ?? payload.collaboration_mode?.settings?.model ?? '').trim();
    const permissionMode = codexPermissionMode(payload.approval_policy ?? payload.approvalPolicy ?? payload.collaboration_mode?.settings?.approval_policy);
    const effort = String(payload.reasoning_effort ?? payload.reasoningEffort ?? payload.collaboration_mode?.settings?.reasoning_effort ?? '').trim();
    const config = {};
    if (model) config.model = model;
    if (permissionMode) config.permissionMode = permissionMode;
    if (effort) config.effort = effort;
    if (Object.keys(config).length === 0) return [];
    return [{ kind: 'session_config', status: 'completed', payload: config, key: `codex:turn_context:${payload.turn_id ?? line.timestamp ?? model ?? ''}` }];
  }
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
      const todo = isTodoToolName(payload.name)
        ? todoListMessage(input, {
            key: `codex:todo:${payload.call_id ?? line.timestamp ?? payload.name ?? ''}`,
            payload: { ...payload, input },
          })
        : undefined;
      if (todo) return [todo];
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
  // Codex writes every user/assistant message to the rollout twice: once as a
  // durable `response_item` (handled above) and once as an `event_msg`
  // (`user_message` / `agent_message`) for live streaming. Mirroring both would
  // duplicate every message in the web chat, so the durable `response_item` is
  // the single source of truth for message text and these `event_msg` variants
  // are ignored. Reasoning is the exception: `response_item` reasoning summaries
  // are often empty/encrypted, so readable reasoning only arrives via `event_msg`.
  if (line.type === 'event_msg' && (type === 'user_message' || isCodexAssistantMessageType(type))) {
    return [];
  }
  if (line.type === 'event_msg' && isCodexReasoningType(type)) {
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

function shouldIgnoreSyntheticCodexUserMessage(content) {
  const normalized = String(content ?? '').trim();
  return normalized.startsWith('# AGENTS.md instructions') || normalized.startsWith('<environment_context>');
}

function codexPermissionMode(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (!normalized) return '';
  if (['never', 'on-request', 'on_request', 'ask', 'ask-first', 'ask_first'].includes(normalized)) return 'ask-first';
  if (['read-only', 'read_only', 'readonly'].includes(normalized)) return 'read-only';
  if (['on-failure', 'on_failure', 'untrusted'].includes(normalized)) return 'ask-first';
  if (['always', 'full-access', 'full_access', 'danger-full-access'].includes(normalized)) return 'full-access';
  return '';
}

function isCodexAssistantMessageType(type) {
  return [
    'agent_message',
    'agent_message_delta',
    'assistant_message',
    'assistant_message_delta',
    'message_output',
    'output_text',
    'output_text_delta',
  ].includes(String(type ?? ''));
}

function isCodexReasoningType(type) {
  return [
    'agent_reasoning',
    'agent_reasoning_delta',
    'assistant_reasoning',
    'assistant_reasoning_delta',
    'reasoning',
    'reasoning_delta',
  ].includes(String(type ?? ''));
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

function normalizeSpecialMessage(source, key) {
  const record = asRecord(source);
  const kind = normalizedKind(record?.kind ?? record?.type ?? record?.event ?? record?.sessionUpdate);
  if (isTodoKind(kind)) return todoListMessage(source, { key });
  if (isCompactionKind(kind)) return compactionMessage(source, key);
  if (isAskUserKind(kind)) return askUserMessage(source, key);
  if (isInputFormKind(kind)) return inputFormMessage(source, key);
  if (isPermissionKind(kind)) return permissionMessage(source, key);
  return undefined;
}

function todoListMessage(source, { key, payload } = {}) {
  const items = extractTodoItems(source);
  if (items.length === 0) return undefined;
  const basePayload = asRecord(payload) ?? asRecord(source) ?? {};
  return {
    kind: 'todo_list',
    content: todoContent(items),
    status: 'completed',
    payload: { ...basePayload, items },
    key,
  };
}

function compactionMessage(source, key) {
  const record = asRecord(source);
  const summary = String(record?.summary ?? record?.message ?? record?.content ?? record?.text ?? 'Context compacted').trim() || 'Context compacted';
  return {
    kind: 'compaction',
    role: 'system',
    content: summary,
    status: 'completed',
    payload: record ?? { summary },
    key,
  };
}

function permissionMessage(source, key) {
  const record = asRecord(source) ?? {};
  const title = String(record.title ?? record.name ?? record.permission ?? record.toolName ?? 'Permission requested').trim();
  const description = String(record.description ?? record.message ?? record.reason ?? record.content ?? '').trim();
  const action = String(record.action ?? record.command ?? record.tool ?? '').trim();
  const content = [title, description, action].filter(Boolean).join('\n');
  return {
    kind: 'permission',
    role: 'system',
    content: content || 'Permission requested',
    status: 'streaming',
    payload: { ...record, timelineType: 'permission_request', interactionType: record.interactionType ?? record.interaction_type ?? 'permission' },
    key,
  };
}

function askUserMessage(source, key) {
  const record = asRecord(source) ?? {};
  const question = String(record.question ?? record.prompt ?? record.title ?? record.message ?? record.content ?? 'User input requested').trim();
  const description = String(record.description ?? record.detail ?? record.reason ?? '').trim();
  return {
    kind: 'ask_user',
    role: 'system',
    content: [question, description].filter(Boolean).join('\n') || 'User input requested',
    status: 'streaming',
    payload: { ...record, timelineType: 'interactive_request', interactionType: 'ask_user' },
    key,
  };
}

function inputFormMessage(source, key) {
  const record = asRecord(source) ?? {};
  const title = String(record.title ?? record.name ?? record.prompt ?? record.message ?? record.content ?? 'Input form requested').trim();
  const description = String(record.description ?? record.detail ?? record.reason ?? '').trim();
  return {
    kind: 'input_form',
    role: 'system',
    content: [title, description].filter(Boolean).join('\n') || 'Input form requested',
    status: 'streaming',
    payload: { ...record, timelineType: 'interactive_request', interactionType: 'input_form' },
    key,
  };
}

function extractTodoItems(source) {
  const record = asRecord(source);
  const todo = asRecord(record?.todo);
  const input = asRecord(record?.input);
  const candidates = [record?.items, record?.todos, todo?.items, todo?.todos, input?.items, input?.todos];
  const sourceItems = candidates.find(Array.isArray);
  if (!sourceItems) return [];
  return sourceItems
    .map((item) => {
      if (typeof item === 'string') return { text: item, completed: false };
      const itemRecord = asRecord(item);
      if (!itemRecord) return undefined;
      const text = String(itemRecord.text ?? itemRecord.content ?? itemRecord.title ?? itemRecord.activeForm ?? '').trim();
      if (!text) return undefined;
      const status = String(itemRecord.status ?? itemRecord.state ?? '').toLowerCase();
      return {
        text,
        completed: itemRecord.completed === true || status === 'completed' || status === 'done' || status === 'checked',
        ...(status ? { status } : {}),
      };
    })
    .filter(Boolean);
}

function todoContent(items) {
  return items.map((item) => `${item.completed ? '[x]' : '[ ]'} ${item.text}`).join('\n');
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function normalizedKind(value) {
  return String(value ?? '').trim().replace(/[.\s-]+/g, '_').toLowerCase();
}

function isTodoKind(kind) {
  return ['todo', 'todos', 'todo_list', 'task_list'].includes(normalizedKind(kind));
}

function isTodoToolName(name) {
  return ['todowrite', 'todo_write', 'todo', 'todo_list', 'task_list'].includes(normalizedKind(name));
}

function isCompactionKind(kind) {
  return ['compaction', 'compact', 'context_compaction', 'context_compacted', 'session_compacted'].includes(normalizedKind(kind));
}

function isPermissionKind(kind) {
  return [
    'permission',
    'permissions',
    'permission_request',
    'permission_requested',
    'approval',
    'approval_request',
    'approval_requested',
    'tool_permission',
    'tool_permission_request',
  ].includes(normalizedKind(kind));
}

function isAskUserKind(kind) {
  return ['ask_user', 'askuser', 'ask_user_request', 'user_question', 'question', 'question_request', 'input_request'].includes(normalizedKind(kind));
}

function isInputFormKind(kind) {
  return ['input_form', 'inputform', 'input_form_request', 'form_request', 'input_requested', 'request_user_input'].includes(normalizedKind(kind));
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
  const special = normalizeSpecialMessage(update, `acp:${kind ?? frame.method ?? ''}:${update.id ?? update.messageId ?? ''}`);
  if (special) return [special];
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
  const special = normalizeSpecialMessage(payload, `codex:event:${type ?? ''}:${payload.id ?? payload.call_id ?? ''}`);
  if (special) return [special];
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

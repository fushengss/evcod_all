import { isThinkingMessage, parseThinking, parseTool, parseUsage } from '../messageParts';
import type { ChatMessage, PermissionRequest } from '../types';
import { mergeToolDetails, normalizeToolDetail, normalizeToolStatus } from './toolDetail';
import type {
  ActivityStreamItem,
  AssistantStreamItem,
  EvcodStreamItem,
  InteractiveRequestField,
  InteractiveRequestStreamItem,
  TodoListStreamItem,
  ToolCallStreamItem,
  TurnFooterStreamItem,
} from './streamTypes';

export function chatMessagesToStreamItems(messages: ChatMessage[], permissions: PermissionRequest[] = []): EvcodStreamItem[] {
  const sorted = [...messages].sort(bySeq);
  const items: EvcodStreamItem[] = [];
  const toolIndex = new Map<string, number>();
  const assistantTextByTurn = new Map<string, string>();

  for (const message of sorted) {
    const timestamp = parseDate(message.createdAt);
    const turnKey = message.turnId ?? message.id;

    if (message.role === 'user' && message.kind === 'text') {
      items.push({
        kind: 'user_message',
        id: message.id,
        message,
        text: message.content,
        timestamp,
        source: message.source,
        turnId: message.turnId,
      });
      continue;
    }

    if (isThinkingMessage(message)) {
      const thinking = parseThinking(message);
      const previous = items[items.length - 1];
      if (previous?.kind === 'thought' && previous.turnId === message.turnId) {
        previous.text = appendChunk(previous.text, thinking.text);
        previous.timestamp = timestamp;
        previous.status = message.status === 'streaming' ? 'loading' : 'ready';
        continue;
      }
      items.push({
        kind: 'thought',
        id: message.id,
        text: thinking.text,
        subject: thinking.subject,
        timestamp,
        status: message.status === 'streaming' ? 'loading' : 'ready',
        turnId: message.turnId,
      });
      continue;
    }

    if (message.kind === 'tool_call' || message.kind === 'tool_result') {
      const tool = parseTool(message);
      const callId = tool.id;
      const toolKey = `${message.turnId ?? 'global'}:${callId}`;
      const existingIndex = toolIndex.get(toolKey);
      const hasResult = message.kind === 'tool_result';
      const hasError = Boolean(tool.error) || message.status === 'failed';
      const detail = normalizeToolDetail({
        name: tool.name,
        input: tool.input,
        output: tool.output,
        error: tool.error,
        payload: message.payload,
        fallbackText: message.content,
      });
      const incoming: ToolCallStreamItem = {
        kind: 'tool_call',
        id: `tool:${toolKey}`,
        callId,
        name: tool.name,
        timestamp,
        status: normalizeToolStatus(tool.status, hasResult, hasError),
        input: tool.input,
        output: tool.output,
        error: tool.error,
        detail,
        metadata: asRecord(message.payload?.metadata),
        turnId: message.turnId,
      };
      if (existingIndex !== undefined) {
        const existing = items[existingIndex];
        if (existing?.kind === 'tool_call') {
          items[existingIndex] = mergeToolItem(existing, incoming);
          continue;
        }
      }
      toolIndex.set(toolKey, items.length);
      items.push(incoming);
      continue;
    }

    if (message.kind === 'usage') {
      const usage = parseUsage(message);
      const footer: TurnFooterStreamItem = {
        kind: 'turn_footer',
        id: `turn-footer:${message.turnId ?? message.id}`,
        timestamp,
        turnId: message.turnId,
        status: message.status === 'failed' ? 'failed' : 'completed',
        usage,
        assistantText: assistantTextByTurn.get(turnKey) ?? '',
      };
      items.push(footer);
      continue;
    }

    if (message.kind === 'plan') {
      items.push({
        kind: 'tool_call',
        id: `plan:${message.id}`,
        callId: `plan:${message.id}`,
        name: 'Plan',
        timestamp,
        status: 'completed',
        detail: { type: 'plan', text: message.content },
        turnId: message.turnId,
      });
      continue;
    }

    if (message.kind === 'todo' || message.kind === 'todo_list') {
      items.push({
        kind: 'todo_list',
        id: message.id,
        timestamp,
        items: parseTodoItems(message),
        turnId: message.turnId,
      });
      continue;
    }

    if (message.kind === 'compaction') {
      items.push({
        kind: 'compaction',
        id: message.id,
        timestamp,
        summary: compactionSummary(message),
        metadata: asRecord(message.payload),
        turnId: message.turnId,
      });
      continue;
    }

    if (isInteractiveRequestMessage(message)) {
      items.push(interactiveRequestItem(message, permissions, timestamp));
      continue;
    }

    if (message.kind === 'activity' || message.kind === 'status') {
      items.push({
        kind: 'activity_log',
        id: message.id,
        timestamp,
        activityType: activityTypeFromMessage(message),
        message: message.content,
        metadata: message.payload,
        turnId: message.turnId,
      });
      continue;
    }

    if (message.kind === 'error') {
      items.push({
        kind: 'activity_log',
        id: message.id,
        timestamp,
        activityType: 'error',
        message: message.content || 'Agent error',
        metadata: message.payload,
        turnId: message.turnId,
      });
      continue;
    }

    if (message.role === 'assistant' || message.role === 'system') {
      const text = message.content;
      const previous = items[items.length - 1];
      if (previous?.kind === 'assistant_message' && previous.turnId === message.turnId && canMergeAssistant(previous, message)) {
        const mergedText = appendChunk(previous.text, text);
        previous.text = mergedText;
        previous.blocks = splitMarkdownBlocks(mergedText);
        previous.timestamp = timestamp;
        previous.status = message.status ?? previous.status;
      } else {
        items.push({
          kind: 'assistant_message',
          id: message.id,
          message,
          messageId: message.id,
          text,
          blocks: splitMarkdownBlocks(text),
          timestamp,
          status: message.status ?? 'completed',
          turnId: message.turnId,
        });
      }
      assistantTextByTurn.set(turnKey, appendChunk(assistantTextByTurn.get(turnKey) ?? '', text));
      continue;
    }

    items.push({
      kind: 'activity_log',
      id: message.id,
      timestamp,
      activityType: 'info',
      message: message.content,
      metadata: message.payload,
      turnId: message.turnId,
    });
  }

  return finalizeInactiveThoughts(items);
}

export function splitMarkdownBlocks(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n');
  const blocks: string[] = [];
  let buffer: string[] = [];
  let inFence = false;
  let fenceMarker = '';

  const flush = () => {
    const value = buffer.join('\n');
    if (value.trim().length > 0) blocks.push(value);
    buffer = [];
  };

  for (const line of normalized.split('\n')) {
    const fence = /^(\s*)(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const marker = fence[2] ?? '';
      if (!inFence) {
        if (buffer.length > 0) flush();
        inFence = true;
        fenceMarker = marker[0] ?? '`';
      } else if (marker[0] === fenceMarker) {
        buffer.push(line);
        flush();
        inFence = false;
        fenceMarker = '';
        continue;
      }
    }

    if (!inFence && line.trim() === '') {
      flush();
      continue;
    }

    buffer.push(line);
  }

  if (buffer.length > 0) flush();
  return blocks.length > 0 ? blocks : [text];
}

function mergeToolItem(existing: ToolCallStreamItem, incoming: ToolCallStreamItem): ToolCallStreamItem {
  const status = mergeToolStatus(existing.status, incoming.status);
  return {
    ...existing,
    name: existing.name || incoming.name,
    timestamp: incoming.timestamp,
    status,
    input: incoming.input ?? existing.input,
    output: incoming.output ?? existing.output,
    error: incoming.error ?? existing.error,
    detail: mergeToolDetails(existing.detail, incoming.detail),
    metadata: { ...(existing.metadata ?? {}), ...(incoming.metadata ?? {}) },
    turnId: existing.turnId ?? incoming.turnId,
  };
}

function mergeToolStatus(a: ToolCallStreamItem['status'], b: ToolCallStreamItem['status']): ToolCallStreamItem['status'] {
  if (a === 'failed' || b === 'failed') return 'failed';
  if (a === 'completed' || b === 'completed') return 'completed';
  if (a === 'canceled' || b === 'canceled') return 'canceled';
  return 'running';
}

function finalizeInactiveThoughts(items: EvcodStreamItem[]) {
  return items.map((item, index) =>
    item.kind === 'thought' && item.status === 'loading' && index < items.length - 1 ? { ...item, status: 'ready' as const } : item,
  );
}

function canMergeAssistant(previous: AssistantStreamItem, message: ChatMessage) {
  if (previous.messageId === message.id) return true;
  if (previous.status === 'streaming' || message.status === 'streaming') return true;
  return false;
}

function appendChunk(base: string, chunk: string) {
  if (!base) return chunk;
  if (!chunk) return base;
  return `${base}${chunk}`;
}

function activityTypeFromMessage(message: ChatMessage): ActivityStreamItem['activityType'] {
  const value = String(message.payload?.activityType ?? message.status ?? '').toLowerCase();
  if (value === 'error' || value === 'failed') return 'error';
  if (value === 'success' || value === 'completed') return 'success';
  if (value === 'system') return 'system';
  return 'info';
}

function parseTodoItems(message: ChatMessage): TodoListStreamItem['items'] {
  const payload = asRecord(message.payload);
  const source = firstArray(payload?.items, payload?.todos, asRecord(payload?.todo)?.items, parseJsonArray(message.content));
  if (source) {
    const parsed = source
      .map((item) => {
        if (typeof item === 'string') return { text: item, completed: false };
        const record = asRecord(item);
        if (!record) return undefined;
        const text = String(record.text ?? record.content ?? record.title ?? '').trim();
        if (!text) return undefined;
        const status = String(record.status ?? record.state ?? '').toLowerCase();
        return { text, completed: record.completed === true || status === 'completed' || status === 'done' || status === 'checked' };
      })
      .filter((item): item is { text: string; completed: boolean } => Boolean(item));
    if (parsed.length > 0) return parsed;
  }
  return message.content
    .split(/\r?\n/)
    .map((line) => {
      const match = /^\s*(?:[-*]\s*)?(?:\[(x|X| )\]\s*)?(.*)$/.exec(line);
      const text = (match?.[2] ?? line).trim();
      return text ? { text, completed: (match?.[1] ?? '')?.toLowerCase() === 'x' } : undefined;
    })
    .filter((item): item is { text: string; completed: boolean } => Boolean(item));
}

function compactionSummary(message: ChatMessage) {
  const payload = asRecord(message.payload);
  return String(payload?.summary ?? payload?.message ?? message.content ?? 'Context compacted').trim() || 'Context compacted';
}

function interactiveRequestItem(message: ChatMessage, permissions: PermissionRequest[], timestamp: Date): InteractiveRequestStreamItem {
  const messagePayload = asRecord(message.payload) ?? {};
  const messagePermissionId = stringFromUnknown(firstValue(messagePayload.permissionId, messagePayload.permission_id, messagePayload.requestId, messagePayload.id));
  const fallbackId = messagePermissionId || message.id;
  const permission =
    permissions.find((item) => item.id === fallbackId) ??
    permissions.find((item) => item.id === message.id || item.payload?.permissionId === fallbackId || item.payload?.id === fallbackId);
  const permissionPayload = asRecord(permission?.payload) ?? {};
  const payload = { ...messagePayload, ...permissionPayload };
  const interactionType = normalizeInteractionType(firstValue(payload.interactionType, payload.interaction_type, payload.requestType, payload.request_type, message.kind));
  const title =
    stringFromUnknown(firstValue(permission?.action, payload.question, payload.prompt, payload.title, payload.message, payload.action, message.content)) ||
    defaultInteractiveTitle(interactionType);
  const description = stringFromUnknown(firstValue(payload.description, payload.detail, payload.reason));
  const choices = permission?.choices?.length ? permission.choices : stringArrayFromUnknown(firstValue(payload.choices, payload.actions));
  return {
    kind: 'interactive_request',
    id: `interactive:${permission?.id ?? fallbackId}`,
    message,
    permission,
    permissionId: permission?.id ?? fallbackId,
    interactionType,
    title,
    description,
    choices: choices.length > 0 ? choices : defaultInteractiveChoices(interactionType),
    defaultChoice: permission?.defaultChoice ?? stringFromUnknown(firstValue(payload.defaultChoice, payload.default_choice)),
    fields: inputFieldsFromPayload(payload),
    resources: permission?.resources?.length ? permission.resources : stringArrayFromUnknown(firstValue(payload.resources, payload.resource)),
    risk: permission?.risk || stringFromUnknown(payload.risk),
    response: permission?.response,
    status: permission?.status ?? (message.status === 'streaming' ? 'pending' : message.status ?? 'pending'),
    timestamp,
    turnId: message.turnId,
  };
}

function isInteractiveRequestMessage(message: ChatMessage) {
  const payload = asRecord(message.payload);
  const interactionType = normalizeInteractionType(firstValue(payload?.interactionType, payload?.interaction_type, payload?.requestType, payload?.request_type, message.kind));
  return interactionType === 'permission' || interactionType === 'ask_user' || interactionType === 'input_form';
}

function normalizeInteractionType(value: unknown) {
  const kind = normalizeToken(stringFromUnknown(value));
  switch (kind) {
    case 'ask_user':
    case 'askuser':
    case 'ask_user_request':
    case 'user_question':
    case 'question':
    case 'question_request':
      return 'ask_user';
    case 'input_form':
    case 'inputform':
    case 'input_form_request':
    case 'form_request':
    case 'input_requested':
    case 'request_user_input':
      return 'input_form';
    case 'permission':
    case 'permissions':
    case 'permission_request':
    case 'permission_requested':
    case 'approval':
    case 'approval_request':
    case 'approval_requested':
    case 'tool_permission':
    case 'tool_permission_request':
      return 'permission';
    default:
      return kind || 'permission';
  }
}

function defaultInteractiveTitle(interactionType: string) {
  if (interactionType === 'ask_user') return 'User input requested';
  if (interactionType === 'input_form') return 'Input form requested';
  return 'Permission requested';
}

function defaultInteractiveChoices(interactionType: string) {
  if (interactionType === 'ask_user') return ['respond', 'cancel'];
  if (interactionType === 'input_form') return ['submit', 'cancel'];
  return ['allow', 'deny'];
}

function inputFieldsFromPayload(payload: Record<string, unknown>): InteractiveRequestField[] {
  const form = asRecord(payload.form);
  const fields = firstArray(payload.fields, payload.inputs, form?.fields, form?.inputs);
  if (fields) {
    return fields.map(normalizeInputField).filter((field): field is InteractiveRequestField => Boolean(field));
  }
  const schema = asRecord(firstValue(payload.schema, payload.inputSchema, form?.schema));
  const properties = asRecord(schema?.properties);
  if (!properties) return [];
  const required = new Set(stringArrayFromUnknown(schema?.required));
  return Object.entries(properties)
    .map(([name, raw]) => normalizeInputField({ name, ...(asRecord(raw) ?? {}), required: required.has(name) }))
    .filter((field): field is InteractiveRequestField => Boolean(field));
}

function normalizeInputField(value: unknown): InteractiveRequestField | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const name = stringFromUnknown(firstValue(record.name, record.id, record.key));
  if (!name) return undefined;
  const options = stringArrayFromUnknown(firstValue(record.options, record.enum, asRecord(record.schema)?.enum));
  const schemaType = stringFromUnknown(firstValue(record.type, asRecord(record.schema)?.type)).toLowerCase();
  const type = options.length > 0 ? 'select' : schemaType === 'boolean' ? 'checkbox' : schemaType === 'integer' ? 'number' : schemaType || 'text';
  return {
    name,
    label: stringFromUnknown(firstValue(record.label, record.title, name)) || name,
    type,
    required: record.required === true,
    placeholder: stringFromUnknown(record.placeholder),
    options,
    value: firstValue(record.value, record.default),
  };
}

function firstArray(...values: unknown[]) {
  return values.find((value): value is unknown[] => Array.isArray(value));
}

function firstValue(...values: unknown[]) {
  return values.find((value) => value !== undefined && value !== null && stringFromUnknown(value) !== '');
}

function stringFromUnknown(value: unknown) {
  if (typeof value === 'string') return value.trim();
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

function stringArrayFromUnknown(value: unknown) {
  if (Array.isArray(value)) return value.map(stringFromUnknown).filter(Boolean);
  const stringValue = stringFromUnknown(value);
  return stringValue ? [stringValue] : [];
}

function normalizeToken(value: string) {
  return value.trim().replace(/[.\s-]+/g, '_').toLowerCase();
}

function parseJsonArray(value: string) {
  if (!value.trim()) return undefined;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function bySeq(a: ChatMessage, b: ChatMessage) {
  return (a.seq ?? 0) - (b.seq ?? 0) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

function parseDate(value?: string) {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

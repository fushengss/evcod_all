import type { ChatMessage } from './types';

type JsonRecord = Record<string, unknown>;

export type ThinkingDisplay = {
  text: string;
  status: 'thinking' | 'done';
  subject: string;
};

export type ToolDisplay = {
  id: string;
  name: string;
  status: string;
  input?: unknown;
  output?: unknown;
  error?: unknown;
  raw?: unknown;
};

export type UsageDisplay = {
  input?: number;
  output?: number;
  reasoning?: number;
  total?: number;
  contextWindowMaxTokens?: number;
  contextWindowUsedTokens?: number;
  totalCostUsd?: number;
  cache?: unknown;
  label: string;
  raw?: unknown;
};

export function isThinkingMessage(message: ChatMessage) {
  return message.kind === 'reasoning' || message.kind === 'thinking' || message.kind === 'thought';
}

export function parseThinking(message: ChatMessage): ThinkingDisplay {
  const payload = asRecord(message.payload);
  const update = nestedUpdate(payload);
  const subject = stringValue(update?.subject) ?? stringValue(update?.title) ?? stringValue(payload?.subject) ?? 'Thinking';
  return {
    text: message.content,
    status: message.status === 'streaming' ? 'thinking' : 'done',
    subject,
  };
}

export function parseTool(message: ChatMessage): ToolDisplay {
  const payload = asRecord(message.payload);
  const update = nestedUpdate(payload) ?? payload;
  const content = asRecord(update?.content);
  const id =
    stringValue(message.payload?.tool_call_id) ??
    stringValue(message.payload?.toolCallId) ??
    stringValue(update?.tool_call_id) ??
    stringValue(update?.toolCallId) ??
    stringValue(content?.tool_call_id) ??
    stringValue(content?.toolCallId) ??
    stringValue(update?.id) ??
    message.id;
  const name =
    stringValue(message.payload?.name) ??
    stringValue(message.payload?.toolName) ??
    stringValue(update?.name) ??
    stringValue(update?.toolName) ??
    stringValue(update?.title) ??
    stringValue(update?.kind) ??
    stringValue(content?.name) ??
    message.content;
  const output = pickFirst(message.payload?.output, update?.output, update?.result, content?.output, content?.result, message.kind === 'tool_result' ? message.content : undefined);
  const input = pickFirst(message.payload?.input, update?.input, update?.arguments, update?.params, content?.input);
  const error = pickFirst(update?.error, content?.error, message.status === 'failed' ? message.content : undefined);
  return {
    id,
    name: name || 'tool',
    status: stringValue(update?.status) ?? stringValue(update?.state) ?? message.status ?? (message.kind === 'tool_result' ? 'completed' : 'running'),
    input,
    output,
    error,
    raw: message.payload?.raw_provider_payload ?? message.payload?.rawProviderPayload ?? message.payload,
  };
}

export function parseUsage(message: ChatMessage): UsageDisplay {
  const payload = asRecord(message.payload) ?? {};
  const update = nestedUpdate(payload) ?? payload;
  const input =
    numberValue(update.inputTokens) ??
    numberValue(update.input_tokens) ??
    numberValue(update.prompt_tokens) ??
    numberValue(update.promptTokenCount);
  const output =
    numberValue(update.outputTokens) ??
    numberValue(update.output_tokens) ??
    numberValue(update.completion_tokens) ??
    numberValue(update.candidatesTokenCount);
  const reasoning = numberValue(update.reasoningTokens) ?? numberValue(update.reasoning_tokens);
  const total =
    numberValue(update.totalTokens) ??
    numberValue(update.total_tokens) ??
    numberValue(update.totalTokenCount) ??
    (input !== undefined || output !== undefined || reasoning !== undefined ? (input ?? 0) + (output ?? 0) + (reasoning ?? 0) : undefined);
  const contextWindowMaxTokens = numberValue(update.contextWindowMaxTokens) ?? numberValue(update.context_window_max_tokens);
  const contextWindowUsedTokens =
    numberValue(update.contextWindowUsedTokens) ??
    numberValue(update.context_window_used_tokens) ??
    numberValue(update.contextTokens) ??
    numberValue(update.context_tokens);
  const totalCostUsd = numberValue(update.totalCostUsd) ?? numberValue(update.total_cost_usd) ?? numberValue(update.costUsd) ?? numberValue(update.cost_usd);
  const label = total !== undefined ? `${total} tokens` : 'Usage';
  return { input, output, reasoning, total, contextWindowMaxTokens, contextWindowUsedTokens, totalCostUsd, cache: update.cache, label, raw: message.payload };
}

export function compactJson(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function nestedUpdate(payload?: JsonRecord) {
  if (!payload) return undefined;
  return asRecord(payload.update) ?? asRecord(asRecord(payload.params)?.update) ?? asRecord(asRecord(payload.content)?.update);
}

function asRecord(value: unknown): JsonRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonRecord) : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function pickFirst(...values: unknown[]) {
  return values.find((value) => value !== undefined && value !== null && value !== '');
}

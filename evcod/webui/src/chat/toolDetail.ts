import { compactJson, parseTool } from '../messageParts';
import type { ChatMessage } from '../types';
import type { EvcodToolDetail, EvcodToolStatus } from './streamTypes';

type JsonRecord = Record<string, unknown>;

export type ParsedToolMessage = ReturnType<typeof parseTool>;

export function toolCallId(message: ChatMessage) {
  return parseTool(message).id;
}

export function normalizeToolStatus(status?: string, hasResult?: boolean, hasError?: boolean): EvcodToolStatus {
  const value = String(status ?? '').toLowerCase();
  if (hasError || value === 'failed' || value === 'error') return 'failed';
  if (value === 'canceled' || value === 'cancelled') return 'canceled';
  if (hasResult || value === 'completed' || value === 'done' || value === 'success') return 'completed';
  return 'running';
}

export function normalizeToolDetail(input: {
  name: string;
  input?: unknown;
  output?: unknown;
  error?: unknown;
  payload?: unknown;
  fallbackText?: string;
}): EvcodToolDetail {
  const payload = asRecord(input.payload);
  const existing = payload?.toolDetail ?? payload?.detail;
  if (isToolDetail(existing)) {
    return enrichDetail(existing, input.output, input.error);
  }

  const args = asRecord(input.input) ?? asRecord(payload?.input) ?? {};
  const output = pickFirst(input.output, payload?.output, payload?.result);
  const error = pickFirst(input.error, payload?.error);
  const name = normalizeToolName(input.name);

  if (name === 'plan') {
    return { type: 'plan', text: String(pickFirst(input.fallbackText, output, args.text, args.plan, '') ?? '') };
  }
  if (isShellTool(name)) {
    return {
      type: 'shell',
      command: String(pickFirst(args.command, args.cmd, args.shell, input.input, input.fallbackText, input.name) ?? input.name),
      ...optionalString('cwd', pickFirst(args.cwd, payload?.cwd)),
      ...optionalString('output', output),
      ...optionalNumberOrNull('exitCode', pickFirst(args.exitCode, args.exit_code, payload?.exitCode, payload?.exit_code)),
    };
  }
  if (isReadTool(name)) {
    return {
      type: 'read',
      filePath: String(pickFirst(args.filePath, args.file_path, args.path, args.file, args.filename, input.fallbackText, input.name) ?? input.name),
      ...optionalString('content', pickFirst(asRecord(output)?.output, asRecord(output)?.content, output)),
      ...optionalNumber('offset', pickFirst(args.offset, args.startLine, args.start_line)),
      ...optionalNumber('limit', pickFirst(args.limit, args.maxLines, args.max_lines)),
    };
  }
  if (isEditTool(name)) {
    return {
      type: 'edit',
      filePath: String(pickFirst(args.filePath, args.file_path, args.path, args.file, args.filename, input.fallbackText, input.name) ?? input.name),
      ...optionalString('oldString', pickFirst(args.oldString, args.old_string, args.oldText, args.old_text)),
      ...optionalString('newString', pickFirst(args.newString, args.new_string, args.newText, args.new_text)),
      ...optionalString('unifiedDiff', pickFirst(args.unifiedDiff, args.unified_diff, args.diff, args.patch, output)),
    };
  }
  if (isWriteTool(name)) {
    return {
      type: 'write',
      filePath: String(pickFirst(args.filePath, args.file_path, args.path, args.file, args.filename, input.fallbackText, input.name) ?? input.name),
      ...optionalString('content', pickFirst(args.content, args.text, asRecord(output)?.output, asRecord(output)?.content, output)),
    };
  }
  if (isSearchTool(name)) {
    return {
      type: 'search',
      query: String(pickFirst(args.query, args.pattern, args.search, args.glob, input.fallbackText, input.name) ?? input.name),
      toolName: searchToolName(name),
      ...optionalString('content', output),
      ...optionalStringArray('filePaths', pickFirst(args.filePaths, args.file_paths, args.paths, payload?.filePaths)),
      ...optionalNumber('numMatches', pickFirst(args.numMatches, args.num_matches, payload?.numMatches)),
    };
  }
  if (isFetchTool(name)) {
    return {
      type: 'fetch',
      url: String(pickFirst(args.url, args.href, input.fallbackText, input.name) ?? input.name),
      ...optionalString('prompt', args.prompt),
      ...optionalString('result', output),
      ...optionalNumber('code', pickFirst(args.code, payload?.code, payload?.statusCode, payload?.status_code)),
    };
  }

  const unknownOutput = error ?? output ?? null;
  return {
    type: 'unknown',
    input: input.input ?? payload ?? null,
    output: unknownOutput,
  };
}

export function mergeToolDetails(existing: EvcodToolDetail, incoming: EvcodToolDetail): EvcodToolDetail {
  if (existing.type === 'unknown' && incoming.type !== 'unknown') return incoming;
  if (incoming.type === 'unknown' && existing.type !== 'unknown') {
    return attachUnknownOutput(existing, incoming.output);
  }
  if (existing.type === 'unknown' && incoming.type === 'unknown') {
    return {
      type: 'unknown',
      input: incoming.input ?? existing.input,
      output: incoming.output ?? existing.output,
    };
  }
  if (existing.type === incoming.type) {
    if (hasFilePath(existing) && hasFilePath(incoming)) {
      return { ...existing, ...incoming, filePath: existing.filePath || incoming.filePath } as EvcodToolDetail;
    }
    return { ...existing, ...incoming } as EvcodToolDetail;
  }
  return incoming;
}

export function toolSummary(detail: EvcodToolDetail, name: string): string {
  switch (detail.type) {
    case 'shell':
      return detail.command;
    case 'read':
    case 'edit':
    case 'write':
      return detail.filePath;
    case 'search':
      return detail.query;
    case 'fetch':
      return detail.url;
    case 'plan':
      return 'Plan';
    case 'plain_text':
      return detail.label ?? name;
    case 'worktree_setup':
      return detail.worktreePath;
    case 'sub_agent':
      return detail.description ?? detail.subAgentType ?? name;
    case 'unknown': {
      const text = compactJson(detail.input);
      return text.length > 120 ? `${text.slice(0, 117)}...` : text || name;
    }
  }
}

function attachUnknownOutput(detail: EvcodToolDetail, output: unknown): EvcodToolDetail {
  if (output === undefined || output === null || output === '') return detail;
  if (detail.type === 'shell') return { ...detail, output: String(output) };
  if (detail.type === 'read') return { ...detail, content: String(output) };
  if (detail.type === 'write') return { ...detail, content: detail.content ?? String(output) };
  if (detail.type === 'fetch') return { ...detail, result: String(output) };
  if (detail.type === 'search') return { ...detail, content: String(output) };
  return detail;
}

function hasFilePath(detail: EvcodToolDetail): detail is Extract<EvcodToolDetail, { filePath: string }> {
  return 'filePath' in detail;
}

function enrichDetail(detail: EvcodToolDetail, output: unknown, error: unknown): EvcodToolDetail {
  if (error !== undefined && error !== null && detail.type === 'unknown') return { ...detail, output: error };
  return attachUnknownOutput(detail, output);
}

function isToolDetail(value: unknown): value is EvcodToolDetail {
  const detail = asRecord(value);
  return typeof detail?.type === 'string';
}

function normalizeToolName(name: string) {
  return name.trim().replace(/[.\s-]+/g, '_').toLowerCase();
}

function isShellTool(name: string) {
  return ['bash', 'shell', 'exec', 'exec_command', 'command', 'run_command', 'terminal'].includes(name) || name.includes('bash');
}

function isReadTool(name: string) {
  return ['read', 'read_file', 'view_file', 'readfile', 'open_file'].includes(name);
}

function isWriteTool(name: string) {
  return ['write', 'write_file', 'create_file', 'writefile'].includes(name);
}

function isEditTool(name: string) {
  return ['edit', 'multiedit', 'multi_edit', 'apply_patch', 'apply_diff', 'str_replace_editor', 'replace'].includes(name);
}

function isSearchTool(name: string) {
  return ['search', 'websearch', 'web_search', 'grep', 'glob', 'find', 'ripgrep'].includes(name);
}

function isFetchTool(name: string) {
  return ['fetch', 'webfetch', 'web_fetch', 'http'].includes(name);
}

function searchToolName(name: string): 'search' | 'grep' | 'glob' | 'web_search' {
  if (name.includes('grep') || name === 'ripgrep') return 'grep';
  if (name.includes('glob')) return 'glob';
  if (name.includes('web')) return 'web_search';
  return 'search';
}

function asRecord(value: unknown): JsonRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonRecord) : undefined;
}

function pickFirst(...values: unknown[]) {
  return values.find((value) => value !== undefined && value !== null && value !== '');
}

function optionalString<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  return typeof value === 'string' && value !== '' ? { [key]: value } as Partial<Record<K, string>> : {};
}

function optionalStringArray<K extends string>(key: K, value: unknown): Partial<Record<K, string[]>> {
  if (Array.isArray(value)) {
    const items = value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    return items.length > 0 ? { [key]: items } as Partial<Record<K, string[]>> : {};
  }
  return {};
}

function optionalNumber<K extends string>(key: K, value: unknown): Partial<Record<K, number>> {
  return typeof value === 'number' && Number.isFinite(value) ? { [key]: value } as Partial<Record<K, number>> : {};
}

function optionalNumberOrNull<K extends string>(key: K, value: unknown): Partial<Record<K, number | null>> {
  if (value === null) return { [key]: null } as Partial<Record<K, number | null>>;
  return optionalNumber(key, value);
}

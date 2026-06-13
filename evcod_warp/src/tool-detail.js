function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function pickFirst(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== '');
}

function pickFirstDefined(...values) {
  return values.find((value) => value !== undefined);
}

function stringValue(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'string') return value;
  return String(value);
}

function numberValue(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function normalizeToolName(name) {
  return String(name ?? 'tool').trim().replace(/[.\s-]+/g, '_').toLowerCase();
}

function isShellTool(name) {
  return ['bash', 'shell', 'exec', 'exec_command', 'command', 'run_command', 'terminal'].includes(name) || name.includes('bash');
}

function isReadTool(name) {
  return ['read', 'read_file', 'readfile', 'view_file', 'open_file'].includes(name);
}

function isWriteTool(name) {
  return ['write', 'write_file', 'writefile', 'create_file'].includes(name);
}

function isEditTool(name) {
  return ['edit', 'multiedit', 'multi_edit', 'apply_patch', 'apply_diff', 'str_replace_editor', 'replace'].includes(name);
}

function isSearchTool(name) {
  return ['search', 'websearch', 'web_search', 'grep', 'glob', 'find', 'ripgrep'].includes(name);
}

function isFetchTool(name) {
  return ['fetch', 'webfetch', 'web_fetch', 'http'].includes(name);
}

function optionalString(key, value) {
  const text = typeof value === 'string' && value.length > 0 ? value : undefined;
  return text ? { [key]: text } : {};
}

function optionalNumber(key, value) {
  const number = numberValue(value);
  return number !== undefined ? { [key]: number } : {};
}

function optionalNumberOrNull(key, value) {
  if (value === null) return { [key]: null };
  return optionalNumber(key, value);
}

function optionalStringArray(key, value) {
  if (!Array.isArray(value)) return {};
  const items = value.filter((item) => typeof item === 'string' && item.trim().length > 0);
  return items.length > 0 ? { [key]: items } : {};
}

function searchToolName(name) {
  if (name.includes('grep') || name === 'ripgrep') return 'grep';
  if (name.includes('glob')) return 'glob';
  if (name.includes('web')) return 'web_search';
  return 'search';
}

export function buildToolDetail({ toolName, input, output, error, payload, fallbackText }) {
  const existing = asRecord(payload)?.toolDetail ?? asRecord(payload)?.detail;
  if (asRecord(existing)?.type) return existing;

  const args = asRecord(input) ?? asRecord(asRecord(payload)?.input) ?? {};
  const result = pickFirst(output, asRecord(payload)?.output, asRecord(payload)?.result);
  const failure = pickFirst(error, asRecord(payload)?.error);
  const normalizedName = normalizeToolName(toolName);

  if (normalizedName === 'plan') {
    return { type: 'plan', text: stringValue(pickFirst(fallbackText, result, args.text, args.plan)) ?? '' };
  }
  if (isShellTool(normalizedName)) {
    return {
      type: 'shell',
      command: stringValue(pickFirst(args.command, args.cmd, args.shell, typeof input === 'string' ? input : undefined, fallbackText, toolName)) ?? String(toolName ?? 'shell'),
      ...optionalString('cwd', pickFirst(args.cwd, asRecord(payload)?.cwd)),
      ...optionalString('output', result),
      ...optionalNumberOrNull('exitCode', pickFirst(args.exitCode, args.exit_code, asRecord(payload)?.exitCode, asRecord(payload)?.exit_code)),
    };
  }
  if (isReadTool(normalizedName)) {
    return {
      type: 'read',
      filePath: stringValue(pickFirst(args.filePath, args.file_path, args.path, args.file, args.filename, fallbackText, toolName)) ?? String(toolName ?? 'read'),
      ...optionalString('content', pickFirst(asRecord(result)?.output, asRecord(result)?.content, result)),
      ...optionalNumber('offset', pickFirst(args.offset, args.startLine, args.start_line)),
      ...optionalNumber('limit', pickFirst(args.limit, args.maxLines, args.max_lines)),
    };
  }
  if (isEditTool(normalizedName)) {
    return {
      type: 'edit',
      filePath: stringValue(pickFirst(args.filePath, args.file_path, args.path, args.file, args.filename, fallbackText, toolName)) ?? String(toolName ?? 'edit'),
      ...optionalString('oldString', pickFirst(args.oldString, args.old_string, args.oldText, args.old_text)),
      ...optionalString('newString', pickFirst(args.newString, args.new_string, args.newText, args.new_text)),
      ...optionalString('unifiedDiff', pickFirst(args.unifiedDiff, args.unified_diff, args.diff, args.patch, result)),
    };
  }
  if (isWriteTool(normalizedName)) {
    return {
      type: 'write',
      filePath: stringValue(pickFirst(args.filePath, args.file_path, args.path, args.file, args.filename, fallbackText, toolName)) ?? String(toolName ?? 'write'),
      ...optionalString('content', pickFirst(args.content, args.text, asRecord(result)?.output, asRecord(result)?.content, result)),
    };
  }
  if (isSearchTool(normalizedName)) {
    return {
      type: 'search',
      query: stringValue(pickFirst(args.query, args.pattern, args.search, args.glob, fallbackText, toolName)) ?? String(toolName ?? 'search'),
      toolName: searchToolName(normalizedName),
      ...optionalString('content', result),
      ...optionalStringArray('filePaths', pickFirst(args.filePaths, args.file_paths, args.paths, asRecord(payload)?.filePaths)),
      ...optionalNumber('numMatches', pickFirst(args.numMatches, args.num_matches, asRecord(payload)?.numMatches)),
    };
  }
  if (isFetchTool(normalizedName)) {
    return {
      type: 'fetch',
      url: stringValue(pickFirst(args.url, args.href, fallbackText, toolName)) ?? String(toolName ?? 'fetch'),
      ...optionalString('prompt', args.prompt),
      ...optionalString('result', result),
      ...optionalNumber('code', pickFirst(args.code, asRecord(payload)?.code, asRecord(payload)?.statusCode, asRecord(payload)?.status_code)),
    };
  }

  return {
    type: 'unknown',
    input: input ?? asRecord(payload) ?? null,
    output: failure ?? result ?? null,
  };
}

export function buildToolPayload({ toolCallId, toolName, turnId, input, output, error, status, payload = {}, fallbackText }) {
  const base = asRecord(payload) ?? {};
  const name = toolName ?? base.toolName ?? base.name ?? base.title ?? base.kind ?? 'tool';
  const callId = toolCallId ?? base.toolCallId ?? base.tool_call_id ?? base.call_id ?? base.id ?? String(name);
  const resolvedTurnId = pickFirst(turnId, base.turn_id, base.turnId, base.turnID);
  const normalizedStatus = stringValue(status ?? base.status ?? base.state) ?? 'running';
  const startedAt = stringValue(pickFirst(base.started_at, base.startedAt, asRecord(base.time)?.started, base.created_at, base.createdAt));
  const completedAt = stringValue(pickFirst(base.completed_at, base.completedAt, asRecord(base.time)?.completed, base.updated_at, base.updatedAt));
  const normalizedInput = pickFirstDefined(input, base.input, base.arguments, base.params, null);
  const normalizedOutput = pickFirstDefined(output, base.output, base.result, null);
  const normalizedError = pickFirstDefined(error, base.error, null);
  const rawProviderPayload = pickFirstDefined(base.raw_provider_payload, base.rawProviderPayload, base.raw, base.providerPayload, base.provider_payload, base);
  const detail = buildToolDetail({ toolName: name, input, output, error, payload: base, fallbackText });
  return {
    ...base,
    timelineType: 'tool_call',
    tool_call_id: callId,
    toolCallId: callId,
    turn_id: resolvedTurnId ?? null,
    turnId: resolvedTurnId ?? base.turnId,
    name,
    toolName: name,
    status: normalizedStatus,
    input: normalizedInput,
    output: normalizedOutput,
    error: normalizedError,
    started_at: startedAt ?? null,
    startedAt: startedAt,
    completed_at: completedAt ?? null,
    completedAt: completedAt,
    raw_provider_payload: rawProviderPayload,
    rawProviderPayload,
    toolDetail: detail,
  };
}

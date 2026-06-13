import type { ChatMessage, PermissionRequest } from '../types';

export type EvcodToolDetail =
  | { type: 'shell'; command: string; cwd?: string; output?: string; exitCode?: number | null }
  | { type: 'read'; filePath: string; content?: string; offset?: number; limit?: number }
  | { type: 'edit'; filePath: string; oldString?: string; newString?: string; unifiedDiff?: string }
  | { type: 'write'; filePath: string; content?: string }
  | {
      type: 'search';
      query: string;
      toolName?: 'search' | 'grep' | 'glob' | 'web_search';
      content?: string;
      filePaths?: string[];
      webResults?: Array<{ title: string; url: string }>;
      annotations?: string[];
      numFiles?: number;
      numMatches?: number;
      durationMs?: number;
      durationSeconds?: number;
      truncated?: boolean;
      mode?: 'content' | 'files_with_matches' | 'count';
    }
  | { type: 'fetch'; url: string; prompt?: string; result?: string; code?: number; codeText?: string; bytes?: number; durationMs?: number }
  | { type: 'worktree_setup'; worktreePath: string; branchName: string; log: string }
  | { type: 'sub_agent'; subAgentType?: string; description?: string; childSessionId?: string; log: string }
  | { type: 'plain_text'; label?: string; text?: string }
  | { type: 'plan'; text: string }
  | { type: 'unknown'; input: unknown; output: unknown };

export type EvcodToolStatus = 'running' | 'completed' | 'failed' | 'canceled';

export type EvcodUsage = {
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

export type EvcodStreamItem =
  | UserStreamItem
  | AssistantStreamItem
  | ThoughtStreamItem
  | ToolCallStreamItem
  | TodoListStreamItem
  | CompactionStreamItem
  | InteractiveRequestStreamItem
  | ActivityStreamItem
  | TurnFooterStreamItem;

export type UserStreamItem = {
  kind: 'user_message';
  id: string;
  message: ChatMessage;
  text: string;
  timestamp: Date;
  source?: string;
  turnId?: string;
};

export type AssistantStreamItem = {
  kind: 'assistant_message';
  id: string;
  message: ChatMessage;
  messageId: string;
  text: string;
  blocks: string[];
  timestamp: Date;
  status: 'streaming' | 'completed' | 'failed' | string;
  turnId?: string;
};

export type ThoughtStreamItem = {
  kind: 'thought';
  id: string;
  text: string;
  subject: string;
  timestamp: Date;
  status: 'loading' | 'ready';
  turnId?: string;
};

export type ToolCallStreamItem = {
  kind: 'tool_call';
  id: string;
  callId: string;
  name: string;
  timestamp: Date;
  status: EvcodToolStatus;
  input?: unknown;
  output?: unknown;
  error?: unknown;
  detail: EvcodToolDetail;
  metadata?: Record<string, unknown>;
  turnId?: string;
};

export type TodoListStreamItem = {
  kind: 'todo_list';
  id: string;
  timestamp: Date;
  items: Array<{ text: string; completed: boolean }>;
  turnId?: string;
};

export type CompactionStreamItem = {
  kind: 'compaction';
  id: string;
  timestamp: Date;
  summary: string;
  metadata?: Record<string, unknown>;
  turnId?: string;
};

export type InteractiveRequestField = {
  name: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'password' | 'checkbox' | 'select' | string;
  required?: boolean;
  placeholder?: string;
  options?: string[];
  value?: unknown;
};

export type InteractiveRequestStreamItem = {
  kind: 'interactive_request';
  id: string;
  message: ChatMessage;
  permission?: PermissionRequest;
  permissionId: string;
  interactionType: 'permission' | 'ask_user' | 'input_form' | string;
  title: string;
  description?: string;
  choices: string[];
  defaultChoice?: string;
  fields: InteractiveRequestField[];
  resources?: string[];
  risk?: string;
  response?: string;
  status: string;
  timestamp: Date;
  turnId?: string;
};

export type ActivityStreamItem = {
  kind: 'activity_log';
  id: string;
  timestamp: Date;
  activityType: 'system' | 'info' | 'success' | 'error';
  message: string;
  metadata?: Record<string, unknown>;
  turnId?: string;
};

export type TurnFooterStreamItem = {
  kind: 'turn_footer';
  id: string;
  timestamp: Date;
  turnId?: string;
  status: 'running' | 'completed' | 'failed' | 'canceled';
  usage?: EvcodUsage;
  assistantText: string;
};

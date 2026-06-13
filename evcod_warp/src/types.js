/**
 * @typedef {'fake' | 'claude' | 'opencode' | 'codex' | string} AgentType
 * @typedef {'text' | 'reasoning' | 'tool_call' | 'tool_result' | 'usage' | 'plan' | 'todo_list' | 'compaction' | 'error'} AgentMessageKind
 *
 * @typedef {object} AgentMessage
 * @property {AgentMessageKind} kind
 * @property {'assistant' | 'system'} [role]
 * @property {string} [content]
 * @property {string} [status]
 * @property {Record<string, unknown>} [payload]
 *
 * @typedef {object} BackendContext
 * @property {AgentType} agentType
 * @property {string} cwd
 * @property {string[]} passthroughArgs
 * @property {(message: AgentMessage) => Promise<void>} emit
 *
 * @typedef {object} AgentBackend
 * @property {(context: BackendContext) => Promise<void>} initialize
 * @property {(input: { conversationId: string, paneId?: string }) => Promise<Record<string, unknown>>} newSession
 * @property {(input: { prompt: string, turnId: string, source: string, signal: AbortSignal }) => Promise<void>} prompt
 * @property {() => Promise<void>} cancelPrompt
 * @property {(input: { requestId: string, response: string, allow: boolean, permission?: Record<string, unknown> }) => Promise<void>} respondToPermission
 * @property {() => Promise<void>} disconnect
 */

export {};

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  BrainCircuit,
  ChevronRight,
  Cpu,
  ListChecks,
  LockKeyhole,
  Play,
  Send,
  Sparkles,
  Square,
  Terminal,
  User,
  Wrench,
} from 'lucide-react';
import { CoreApi } from '../api';
import { cx, diffLineKind, formatTime } from '../lib';
import { useAppStore } from '../store';
import { toast, toastError } from '../feedback';
import { Markdown } from '../markdown';
import { chatMessagesToStreamItems } from '../chat/chatStreamAdapter';
import { compactJson, isThinkingMessage, parseThinking, parseTool, parseUsage } from '../messageParts';
import type { AgentSession, ChatMessage, RpcEvent } from '../types';
import { ChatStreamView } from './chat/ChatStreamView';

const AGENTS = ['claude', 'opencode', 'codex', 'gemini', 'qwen'];
// Free, no-auth opencode-hosted models so the chat works out of the box; the
// native opencode TUI offers the full model picker for everything else.
const OPENCODE_MODELS = [
  'opencode/big-pickle',
  'opencode/deepseek-v4-flash-free',
  'opencode/mimo-v2.5-free',
  'opencode/minimax-m3-free',
  'opencode/nemotron-3-ultra-free',
];

export function ConversationView(props: {
  api?: CoreApi;
  projectId?: string;
  conversationId?: string;
  activePaneId?: string;
  events: RpcEvent[];
  onConversation: (id?: string) => void;
  onPane: (id?: string) => void;
  onPaneConversation?: (paneId: string, conversationId?: string) => void;
  onPaneMode?: (paneId: string, mode: 'terminal' | 'conversation') => void;
  onOpenFile?: (path: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [session, setSession] = useState<AgentSession | undefined>();
  const frontendSettings = useAppStore((state) => state.frontendSettings);
  const activeCore = useAppStore((state) => {
    const activeCoreId = state.activeCoreId;
    return state.connections.find((core) => core.id === activeCoreId) ?? state.connections[0];
  });
  const [agentType, setAgentType] = useState(activeCore?.defaultAgentType ?? frontendSettings.defaultAgentType);
  const [model, setModel] = useState(activeCore?.defaultOpenCodeModel ?? frontendSettings.defaultOpenCodeModel);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    if (!props.api || !props.conversationId) {
      setMessages([]);
      setSession(undefined);
      return undefined;
    }
    let active = true;
    Promise.all([props.api.listMessages(props.conversationId), props.api.listAgentSessions(props.conversationId)])
      .then(([messageItems, sessions]) => {
        if (!active) return;
        setMessages(messageItems);
        const next = sessions[0];
        setSession(next);
        if (next?.agentType) setAgentType(next.agentType);
        else setAgentType(activeCore?.defaultAgentType ?? frontendSettings.defaultAgentType);
      })
      .catch((error) => {
        if (active) toastError(error, 'Could not load conversation');
      });
    return () => {
      active = false;
    };
  }, [activeCore?.defaultAgentType, frontendSettings.defaultAgentType, props.api, props.conversationId]);

  useEffect(() => {
    if (!session) {
      setAgentType(activeCore?.defaultAgentType ?? frontendSettings.defaultAgentType);
      setModel(activeCore?.defaultOpenCodeModel ?? frontendSettings.defaultOpenCodeModel);
    }
  }, [activeCore?.defaultAgentType, activeCore?.defaultOpenCodeModel, frontendSettings.defaultAgentType, frontendSettings.defaultOpenCodeModel, session]);

  useEffect(() => {
    for (const event of props.events.slice(-80)) {
      if (event.payload.conversationId !== props.conversationId) continue;
      if (event.event === 'message.stream') {
        const message = event.payload.message as ChatMessage | undefined;
        if (message) setMessages((items) => upsertMessage(items, message));
      } else if (event.event === 'message.delta') {
        const message = event.payload.message as ChatMessage | undefined;
        const messageId = event.payload.messageId as string | undefined;
        const delta = String(event.payload.delta ?? '');
        const status = event.payload.status as string | undefined;
        setMessages((items) => {
          if (message) return upsertMessage(items, message);
          if (!messageId) return items;
          return items.map((item) => (item.id === messageId ? { ...item, content: item.content + delta, status } : item));
        });
      } else if (event.event === 'message.status') {
        const message = event.payload.message as ChatMessage | undefined;
        if (message) setMessages((items) => upsertMessage(items, message));
      } else if (
        event.event === 'agent.session.bound' ||
        event.event === 'agent.session.updated' ||
        event.event === 'agent.lock.changed' ||
        event.event === 'agent.cancel.requested'
      ) {
        const next = event.payload.session as AgentSession | undefined;
        if (next) {
          setSession(next);
          if (next.agentType) setAgentType(next.agentType);
        }
      }
    }
  }, [props.events, props.conversationId]);

  const items = useMemo(() => chatMessagesToStreamItems(messages), [messages]);

  useEffect(() => {
    if (stickToBottomRef.current) {
      listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
    }
  }, [items]);

  function onMessageScroll() {
    const node = listRef.current;
    if (!node) return;
    stickToBottomRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 96;
  }

  async function ensureConversation() {
    if (!props.api) return undefined;
    if (props.conversationId) return props.conversationId;
    const conversation = await props.api.createConversation(props.projectId, 'Remote assistance');
    props.onConversation(conversation.id);
    await props.onRefresh();
    return conversation.id;
  }

  async function startAgent(): Promise<AgentSession | undefined> {
    if (!props.api) {
      toast('Connect a core first', 'error');
      return undefined;
    }
    setStarting(true);
    try {
      const conversationId = await ensureConversation();
      if (!conversationId) return undefined;
      let paneId = props.activePaneId;
      if (!paneId) {
        const pane = await props.api.createPane(
          props.projectId,
          activeCore?.terminalRows ?? frontendSettings.terminalRows,
          activeCore?.terminalCols ?? frontendSettings.terminalCols,
        );
        paneId = pane.id;
        props.onPane(pane.id);
      }
      props.onPaneConversation?.(paneId, conversationId);
      props.onPaneMode?.(paneId, 'conversation');
      props.onConversation(conversationId);
      const next = await props.api.bindAgentSession({ conversationId, paneId, agentType });
      setSession(next);
      const command = props.api.agentCommand(agentType, conversationId, paneId, agentType === 'opencode' ? model : undefined);
      await props.api.inputPane(paneId, `${command}\r`);
      await props.onRefresh();
      toast(`${agentType} launch sent to terminal`, 'success');
      return next;
    } catch (error) {
      toastError(error, 'Could not start agent');
      return undefined;
    } finally {
      setStarting(false);
    }
  }

  async function cancelAgent() {
    if (!props.api || !session) return;
    setCancelling(true);
    try {
      setSession(await props.api.cancelAgentSession(session.id, 'web'));
    } catch (error) {
      toastError(error, 'Could not cancel turn');
    } finally {
      setCancelling(false);
    }
  }

  async function send() {
    if (!props.api) {
      toast('Connect a core first', 'error');
      return;
    }
    if (!draft.trim() || sending || starting) return;
    // Default to launching via the wrapper: if no agent is bound yet, start one
    // (evcod-warp) before sending the first prompt from the chat interface.
    let activeSession = session;
    if (!activeSession) {
      activeSession = await startAgent();
      if (!activeSession) return;
    }
    if (isLockedByTerminal(activeSession)) return;
    setSending(true);
    try {
      // Use the bound session's conversation, not ensureConversation(): right
      // after auto-start, props.conversationId is still stale (no re-render yet),
      // so re-deriving it would create a second conversation the wrapper isn't
      // bound to and the prompt would never reach the agent.
      const conversationId = activeSession.conversationId ?? (await ensureConversation());
      if (!conversationId) return;
      const content = draft.trim();
      setDraft('');
      const result = await props.api.sendMessage(conversationId, content);
      setMessages((items) => result.messages.reduce(upsertMessage, items));
    } catch (error) {
      toastError(error, 'Could not send message');
    } finally {
      setSending(false);
    }
  }

  const lockedByTerminal = session ? isLockedByTerminal(session) : false;
  const locked = Boolean(session?.lockOwner);
  const composerBusy = sending || starting || lockedByTerminal;
  const statusText = session ? `${session.agentType} / ${session.status}` : 'No agent bound';

  return (
    <div className="conversation">
      <div className="agent-strip">
        <div className="agent-controls">
          <select value={agentType} onChange={(event) => setAgentType(event.target.value)} disabled={starting || locked}>
            {AGENTS.map((agent) => (
              <option key={agent} value={agent}>
                {agent}
              </option>
            ))}
          </select>
          {agentType === 'opencode' ? (
            <select className="model-select" value={model} onChange={(event) => setModel(event.target.value)} disabled={starting || locked} title="opencode model">
              {OPENCODE_MODELS.map((name) => (
                <option key={name} value={name}>
                  {name.replace('opencode/', '')}
                </option>
              ))}
            </select>
          ) : null}
          <button className="ghost-sm" onClick={startAgent} disabled={starting || locked}>
            <Play size={13} /> {starting ? 'Starting' : session ? 'Restart' : 'Start'}
          </button>
          <button className="ghost-sm danger" onClick={cancelAgent} disabled={!session || !locked || cancelling}>
            <Square size={13} /> {cancelling ? 'Cancelling' : 'Cancel'}
          </button>
        </div>
        <div className="agent-state">
          <span className={cx('agent-dot', session?.status === 'running' ? 'run' : session ? 'ok' : 'idle')} />
          <span>{statusText}</span>
          {session?.lockOwner ? (
            <span className="lock-chip">
              <LockKeyhole size={12} /> {session.lockOwner}
            </span>
          ) : null}
        </div>
      </div>

      <div className="messages" ref={listRef} onScroll={onMessageScroll}>
        {items.length === 0 ? (
          <div className="empty-state">
            <Sparkles size={28} />
            <span>No messages</span>
            <small className="muted">{session ? statusText : 'Start an agent session'}</small>
          </div>
        ) : (
          <ChatStreamView items={items} onOpenFile={props.onOpenFile} />
        )}
      </div>
      <div className={cx('composer', lockedByTerminal && 'locked')}>
        <textarea
          value={draft}
          disabled={composerBusy}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
          placeholder={lockedByTerminal ? 'Terminal turn is running' : session ? 'Send a prompt' : 'Send a prompt to launch the agent'}
        />
        <button onClick={send} disabled={composerBusy || !draft.trim()}>
          <Send size={16} /> {sending ? 'Sending' : starting ? 'Starting' : 'Send'}
        </button>
      </div>
    </div>
  );
}

function MessageCard({ message }: { message: ChatMessage }) {
  const icon =
    isThinkingMessage(message) ? (
      <BrainCircuit size={13} />
    ) : message.role === 'assistant' ? (
      <Bot size={13} />
    ) : message.role === 'system' ? (
      <Terminal size={13} />
    ) : (
      <User size={13} />
    );
  return (
    <article className={cx('message', message.role, message.kind, message.status === 'failed' && 'failed')}>
      <div className="message-meta">
        <span className="message-author">
          {icon}
          {messageLabel(message)}
          {message.status && message.status !== 'completed' ? <em>{message.status}</em> : null}
        </span>
        <time>{formatTime(message.createdAt)}</time>
      </div>
      <MessageBody message={message} />
    </article>
  );
}

function MessageBody({ message }: { message: ChatMessage }) {
  if (isThinkingMessage(message)) {
    return <ThinkingMessage message={message} />;
  }
  if (message.kind === 'tool_call' || message.kind === 'tool_result') {
    const tool = parseTool(message);
    const input = compactJson(tool.input);
    const output = compactJson(tool.error ?? tool.output);
    return (
      <div className={cx('agent-detail', message.kind)}>
        <Wrench size={14} />
        <div>
          <strong>
            {tool.name}
            <span className={cx('inline-status', tool.status === 'running' || tool.status === 'streaming' ? 'run' : tool.status === 'failed' ? 'bad' : 'ok')}>
              {tool.status}
            </span>
          </strong>
          {input ? (
            <details>
              <summary>Input</summary>
              <pre>{input}</pre>
            </details>
          ) : null}
          {output ? (
            <details open={message.kind === 'tool_result'}>
              <summary>{tool.error ? 'Error' : 'Output'}</summary>
              <pre>{output}</pre>
            </details>
          ) : null}
          {!input && !output ? <pre>{compactJson(tool.raw ?? { content: message.content })}</pre> : null}
        </div>
      </div>
    );
  }
  if (message.kind === 'usage') {
    const usage = parseUsage(message);
    return (
      <div className="agent-detail usage">
        <Cpu size={14} />
        <div>
          <strong>{usage.label}</strong>
          <div className="usage-grid">
            {usage.input !== undefined ? <span>Input {usage.input}</span> : null}
            {usage.output !== undefined ? <span>Output {usage.output}</span> : null}
            {usage.total !== undefined ? <span>Total {usage.total}</span> : null}
          </div>
          <details>
            <summary>Raw</summary>
            <pre>{compactJson(usage.raw ?? {})}</pre>
          </details>
        </div>
      </div>
    );
  }
  if (message.kind === 'plan') {
    return (
      <div className="agent-detail plan">
        <ListChecks size={14} />
        <p>{message.content}</p>
      </div>
    );
  }
  if (message.kind === 'error') {
    return (
      <div className="agent-detail error">
        <AlertTriangle size={14} />
        <p>{message.content}</p>
      </div>
    );
  }
  return message.role === 'assistant' ? <Markdown source={message.content} /> : <p className="message-text">{message.content}</p>;
}

function ThinkingMessage({ message }: { message: ChatMessage }) {
  const thinking = parseThinking(message);
  const done = thinking.status === 'done';
  const [expanded, setExpanded] = useState(!done);
  // Match AionUi: stay open while reasoning streams, then auto-collapse when done.
  useEffect(() => {
    if (done) setExpanded(false);
  }, [done]);
  return (
    <div className={cx('thinking-block', done && 'done', expanded && 'expanded')}>
      <button className="thinking-header" onClick={() => setExpanded((value) => !value)}>
        <span className={cx('thinking-pulse', !done && 'live')} />
        <span>{done ? 'Thought complete' : thinking.subject}</span>
        <ChevronRight size={12} />
      </button>
      <div className="thinking-body">
        <p>{thinking.text || (done ? 'No reasoning content.' : 'Thinking...')}</p>
      </div>
    </div>
  );
}

function upsertMessage(items: ChatMessage[], message: ChatMessage) {
  const index = items.findIndex((item) => item.id === message.id);
  if (index < 0) return [...items, message].sort(bySeq);
  const next = [...items];
  next[index] = message;
  return next.sort(bySeq);
}

function bySeq(a: ChatMessage, b: ChatMessage) {
  return (a.seq ?? 0) - (b.seq ?? 0) || a.createdAt.localeCompare(b.createdAt);
}

function isLockedByTerminal(session: AgentSession) {
  return Boolean(session.lockOwner && session.lockOwner !== 'web');
}

function messageLabel(message: ChatMessage) {
  if (isThinkingMessage(message)) return 'Thinking';
  if (message.kind && message.kind !== 'text') return message.kind.replace('_', ' ');
  return message.source === 'terminal' ? 'terminal' : message.role;
}

type RenderItem =
  | { type: 'message'; message: ChatMessage }
  | { type: 'tool'; id: string; call?: ChatMessage; result?: ChatMessage };

// Pair each tool_call with its tool_result (matched by tool-call id) so a tool
// renders as one card — name + input + output + final status — instead of two
// disconnected rows. Every other message passes through untouched, in order.
function groupMessages(messages: ChatMessage[]): RenderItem[] {
  const items: RenderItem[] = [];
  const toolIndex = new Map<string, number>();
  for (const message of messages) {
    if (message.kind === 'tool_call' || message.kind === 'tool_result') {
      const id = parseTool(message).id;
      const existing = toolIndex.get(id);
      const current = existing !== undefined ? items[existing] : undefined;
      if (current && current.type === 'tool') {
        if (message.kind === 'tool_result') current.result = message;
        else current.call = message;
        continue;
      }
      toolIndex.set(id, items.length);
      items.push(message.kind === 'tool_result' ? { type: 'tool', id, result: message } : { type: 'tool', id, call: message });
      continue;
    }
    items.push({ type: 'message', message });
  }
  return items;
}

function ToolCard({ call, result }: { call?: ChatMessage; result?: ChatMessage }) {
  const [expanded, setExpanded] = useState(false);
  const callTool = call ? parseTool(call) : undefined;
  const resultTool = result ? parseTool(result) : undefined;
  const name = callTool?.name ?? resultTool?.name ?? 'tool';
  const input = callTool?.input ?? resultTool?.input;
  const error = resultTool?.error ?? (result?.status === 'failed' ? result.content : undefined);
  const output = error ?? resultTool?.output ?? callTool?.output;
  const isError = Boolean(error) || result?.status === 'failed';
  const status = result ? (isError ? 'failed' : 'completed') : callTool?.status ?? 'running';
  const tone = status === 'running' || status === 'streaming' ? 'run' : isError ? 'bad' : 'ok';
  const diff = toolDiff(name, input);
  const inputText = compactJson(input);
  const outputText = compactJson(output);
  const createdAt = call?.createdAt ?? result?.createdAt;
  const detail = inputText || outputText || diff;
  return (
    <article className={cx('message', 'assistant', 'tool_call', isError && 'failed')}>
      <div className="message-meta">
        <span className="message-author">
          <Wrench size={13} />
          {name}
          <span className={cx('inline-status', tone)}>{status}</span>
        </span>
        {createdAt ? <time>{formatTime(createdAt)}</time> : null}
      </div>
      {detail ? (
        <div className="agent-detail tool-call">
          <div>
            {diff ? <ToolDiff path={diff.path} diff={diff.text} /> : null}
            {inputText ? (
              <details open={!diff && expanded} onToggle={(event) => setExpanded((event.target as HTMLDetailsElement).open)}>
                <summary>Input</summary>
                <pre>{inputText}</pre>
              </details>
            ) : null}
            {outputText ? (
              <details open={Boolean(result)}>
                <summary>{isError ? 'Error' : 'Output'}</summary>
                <pre>{outputText}</pre>
              </details>
            ) : null}
          </div>
        </div>
      ) : null}
    </article>
  );
}

function ToolDiff({ path, diff }: { path: string; diff: string }) {
  return (
    <div className="tool-diff">
      {path ? <div className="tool-diff-path">{path}</div> : null}
      <pre className="tool-diff-body">
        {diff.split('\n').map((line, index) => (
          <span key={index} className={cx('diff-line', diffLineKind(line))}>
            {line || ' '}
          </span>
        ))}
      </pre>
    </div>
  );
}

// Build a before/after diff for edit-style tools so file changes read like AionUi's
// FileChangesPanel instead of a wall of JSON.
function toolDiff(name: string, input: unknown): { path: string; text: string } | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const args = input as Record<string, unknown>;
  const lower = name.toLowerCase();
  const path = String(args.file_path ?? args.path ?? args.filename ?? args.filePath ?? '');
  const oldString = args.old_string ?? args.oldText ?? args.old_str;
  const newString = args.new_string ?? args.newText ?? args.new_str;
  if (oldString !== undefined || newString !== undefined) {
    return { path, text: buildDiff(String(oldString ?? ''), String(newString ?? '')) };
  }
  if ((lower.includes('write') || lower.includes('create')) && typeof args.content === 'string') {
    return { path, text: buildDiff('', args.content) };
  }
  return undefined;
}

function buildDiff(oldText: string, newText: string): string {
  const lines: string[] = [];
  if (oldText) for (const line of oldText.split('\n')) lines.push(`-${line}`);
  if (newText) for (const line of newText.split('\n')) lines.push(`+${line}`);
  return lines.join('\n');
}

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  BrainCircuit,
  ChevronRight,
  Cpu,
  ListChecks,
  MessageSquare,
  Sparkles,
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
import { createTimelineRenderState, reduceTimelineEvents, type TimelineRenderState } from '../chat/timelineRenderState';
import type { InteractiveRequestStreamItem } from '../chat/streamTypes';
import { compactJson, isThinkingMessage, parseThinking, parseTool, parseUsage } from '../messageParts';
import type { AgentCatalogEntry, AgentHistoryItem, AgentSession, ChatMessage, Conversation, QueuedMessage, RpcEvent, TimelineEvent } from '../types';
import { ChatStreamView } from './chat/ChatStreamView';
import {
  ComposerInput,
  type ComposerContextSummary,
  type ComposerConversationSummary,
  type ComposerUsageSummary,
} from './chat/ComposerInput';

const AGENTS = ['claude', 'opencode', 'codex', 'gemini', 'qwen'];
const BUILTIN_AGENT_MODELS: Record<string, string[]> = {
  claude: ['opus', 'sonnet', 'haiku', 'claude-opus-4-8', 'claude-opus-4-8[1m]', 'claude-sonnet-4-6', 'claude-sonnet-4-6[1m]', 'claude-haiku-4-5'],
  opencode: [
    'opencode/big-pickle',
    'opencode/deepseek-v4-flash-free',
    'opencode/mimo-v2.5-free',
    'opencode/minimax-m3-free',
    'opencode/nemotron-3-ultra-free',
    'openai/gpt-5.5',
    'openai/gpt-5.5-pro',
    'openai/gpt-5.4',
    'openai/gpt-5.4-mini',
    'anthropic/claude-opus-4-8',
    'anthropic/claude-sonnet-4-6',
    'google/gemini-3.5-pro',
    'deepseek/deepseek-chat-v3.2',
    'qwen/qwen3-coder-plus',
  ],
  codex: ['gpt-5.5', 'gpt-5.5-pro', 'gpt-5.4', 'gpt-5.4-pro', 'gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-5.3-codex', 'gpt-5.2-codex', 'gpt-5.1-codex-max', 'gpt-5.1-codex-mini', 'gpt-5-codex', 'gpt-5.2', 'gpt-5.1', 'gpt-5'],
  gemini: ['gemini-3.5-pro', 'gemini-3.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash'],
  qwen: ['qwen3-coder-plus', 'qwen3-coder-flash', 'qwen3-coder-next', 'qwen3-coder', 'qwen-plus', 'qwen-max'],
};

export function ConversationView(props: {
  api?: CoreApi;
  projectId?: string;
  conversationId?: string;
  activePaneId?: string;
  conversations?: Conversation[];
  events: RpcEvent[];
  onConversation: (id?: string) => void;
  onPane: (id?: string) => void;
  onPaneConversation?: (paneId: string, conversationId?: string) => void;
  onPaneMode?: (paneId: string, mode: 'terminal' | 'conversation') => void;
  onOpenFile?: (path: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const [timelineState, setTimelineState] = useState<TimelineRenderState>(() => createTimelineRenderState());
  const timelineStateRef = useRef(timelineState);
  const timelineConversationRef = useRef<string | undefined>(props.conversationId);
  const timelineCatchupRef = useRef<Promise<void>>(Promise.resolve());
  const messages = timelineState.messages;
  const permissions = timelineState.permissions;
  const queuedMessages = timelineState.queuedMessages;
  const session = timelineState.session;
  const frontendSettings = useAppStore((state) => state.frontendSettings);
  const activeCore = useAppStore((state) => {
    const activeCoreId = state.activeCoreId;
    return state.connections.find((core) => core.id === activeCoreId) ?? state.connections[0];
  });
  const initialAgentType = activeCore?.defaultAgentType ?? frontendSettings.defaultAgentType;
  const [agentCatalog, setAgentCatalog] = useState<AgentCatalogEntry[]>([]);
  const [agentType, setAgentType] = useState(initialAgentType);
  const [model, setModel] = useState(initialAgentType === 'opencode' ? activeCore?.defaultOpenCodeModel ?? frontendSettings.defaultOpenCodeModel : '');
  const [effort, setEffort] = useState('extra-high');
  const [permissionMode, setPermissionMode] = useState('full-access');
  const [fastMode, setFastMode] = useState(false);
  const [planMode, setPlanMode] = useState(false);
  const [draft, setDraft] = useState('');
  const [autocompletePaths, setAutocompletePaths] = useState<string[]>([]);
  const [importConversationId, setImportConversationId] = useState('');
  const [agentHistory, setAgentHistory] = useState<AgentHistoryItem[]>([]);
  const [importHistoryId, setImportHistoryId] = useState('');
  const [importingHistory, setImportingHistory] = useState(false);
  const [sending, setSending] = useState(false);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const processedEventSeqRef = useRef(0);

  useEffect(() => {
    timelineStateRef.current = timelineState;
  }, [timelineState]);

  useEffect(() => {
    if (!props.api) {
      setAgentCatalog([]);
      return;
    }
    let active = true;
    props.api
      .agentCatalog()
      .then((catalog) => {
        if (active) setAgentCatalog(catalog.agents ?? []);
      })
      .catch((error) => {
        if (active) {
          setAgentCatalog([]);
          toastError(error, 'Could not load agent catalog');
        }
      });
    return () => {
      active = false;
    };
  }, [props.api]);

  useEffect(() => {
    if (!props.api || !props.conversationId) {
      const empty = createTimelineRenderState();
      timelineStateRef.current = empty;
      timelineConversationRef.current = undefined;
      setTimelineState(empty);
      return undefined;
    }
    let active = true;
    processedEventSeqRef.current = 0;
    const empty = createTimelineRenderState();
    timelineStateRef.current = empty;
    timelineConversationRef.current = props.conversationId;
    setTimelineState(empty);
    Promise.all([collectTimeline(props.api, props.conversationId, 0), props.api.listAgentSessions(props.conversationId).catch(() => [] as AgentSession[])])
      .then(([timeline, sessions]) => {
        if (!active) return;
        const reduced = withSessionFallback(reduceTimelineEvents(createTimelineRenderState(), timeline), sessions[0]);
        timelineStateRef.current = reduced;
        timelineConversationRef.current = props.conversationId;
        setTimelineState(reduced);
      })
      .catch((error) => {
        if (active) toastError(error, 'Could not load conversation');
      });
    return () => {
      active = false;
    };
  }, [activeCore?.defaultAgentType, frontendSettings.defaultAgentType, props.api, props.conversationId]);

  useEffect(() => {
    if (!props.api || !props.projectId) {
      setAutocompletePaths([]);
      return undefined;
    }
    let active = true;
    async function loadPaths() {
      if (!props.api || !props.projectId) return;
      const root = await props.api.listFiles(props.projectId).catch(() => []);
      const paths = new Set<string>();
      for (const entry of root) {
        paths.add(entry.path);
      }
      const dirs = root.filter((entry) => entry.isDir).slice(0, 12);
      const nested = await Promise.all(dirs.map((entry) => props.api!.listFiles(props.projectId!, entry.path).catch(() => [])));
      for (const entries of nested) {
        for (const entry of entries) paths.add(entry.path);
      }
      if (active) setAutocompletePaths(Array.from(paths).sort((left, right) => left.localeCompare(right)).slice(0, 240));
    }
    void loadPaths();
    return () => {
      active = false;
    };
  }, [props.api, props.projectId]);

  useEffect(() => {
    if (!props.api || props.conversationId) {
      setAgentHistory([]);
      return undefined;
    }
    let active = true;
    props.api
      .agentHistory(props.projectId)
      .then((result) => {
        if (active) setAgentHistory(result.items ?? []);
      })
      .catch(() => {
        if (active) setAgentHistory([]);
      });
    return () => {
      active = false;
    };
  }, [props.api, props.conversationId, props.projectId]);

  useEffect(() => {
    if (session?.agentType) {
      setAgentType(session.agentType);
      // Prefer the model persisted on the session so the selector reflects the
      // live agent (and stays in sync after a model change) instead of resetting
      // to the agent default on every session update.
      setModel(session.model?.trim() ? session.model : defaultModelForAgent(session.agentType));
      setPermissionMode(session.permissionMode?.trim() ? session.permissionMode : 'full-access');
      setEffort(session.effort?.trim() ? session.effort : 'extra-high');
      setFastMode(Boolean(session.fastMode));
      setPlanMode(Boolean(session.planMode));
      return;
    }
    const nextAgent = activeCore?.defaultAgentType ?? frontendSettings.defaultAgentType;
    setAgentType(nextAgent);
    setModel(defaultModelForAgent(nextAgent));
    setPermissionMode('full-access');
    setEffort('extra-high');
    setFastMode(false);
    setPlanMode(false);
  }, [activeCore?.defaultAgentType, activeCore?.defaultOpenCodeModel, frontendSettings.defaultAgentType, frontendSettings.defaultOpenCodeModel, session]);

  useEffect(() => {
    if (!model) setModel(defaultModelForAgent(agentType));
  }, [agentCatalog, agentType, model]);

  useEffect(() => {
    const nextEvents = props.events.filter((event) => {
      const seq = event.seq ?? 0;
      return seq > processedEventSeqRef.current;
    });
    if (nextEvents.length > 0) {
      processedEventSeqRef.current = Math.max(processedEventSeqRef.current, ...nextEvents.map((event) => event.seq ?? 0));
    }
    if (nextEvents.some((event) => event.payload.conversationId === props.conversationId && isConversationTimelineKind(event.event))) {
      void catchUpTimeline(props.conversationId);
    }
  }, [props.events, props.conversationId]);

  const items = useMemo(() => chatMessagesToStreamItems(messages, permissions), [messages, permissions]);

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

  async function reloadTimeline(conversationId: string) {
    if (!props.api) return;
    const [timeline, sessions] = await Promise.all([collectTimeline(props.api, conversationId, 0), props.api.listAgentSessions(conversationId).catch(() => [] as AgentSession[])]);
    const reduced = withSessionFallback(reduceTimelineEvents(createTimelineRenderState(), timeline), sessions[0]);
    timelineStateRef.current = reduced;
    timelineConversationRef.current = conversationId;
    setTimelineState(reduced);
  }

  function catchUpTimeline(conversationId = props.conversationId) {
    if (!props.api || !conversationId) return Promise.resolve();
    const run = async () => {
      if (!props.api) return;
      const timeline = await collectTimeline(props.api, conversationId, timelineStateRef.current.lastSeq);
      if (timeline.length === 0) return;
      if (timelineConversationRef.current && timelineConversationRef.current !== conversationId) return;
      setTimelineState((current) => {
        const next = reduceTimelineEvents(current, timeline);
        timelineStateRef.current = next;
        timelineConversationRef.current = conversationId;
        return next;
      });
    };
    timelineCatchupRef.current = timelineCatchupRef.current.then(run, run);
    return timelineCatchupRef.current;
  }

  async function syncConversation() {
    if (!props.api || !props.conversationId) return;
    try {
      await reloadTimeline(props.conversationId);
      toast('Conversation synced', 'success');
    } catch (error) {
      toastError(error, 'Could not sync conversation');
    }
  }

  async function ensureConversation() {
    if (!props.api) return undefined;
    if (props.conversationId) return { id: props.conversationId, created: false };
    const conversation = await props.api.createConversation(props.projectId, 'Remote assistance');
    props.onConversation(conversation.id);
    await props.onRefresh();
    return { id: conversation.id, created: true };
  }

  async function emitActivity(conversationId: string, content: string, activityType: 'system' | 'info' | 'success' | 'error' = 'info') {
    if (!props.api) return undefined;
    const message = await props.api.createAgentMessage(conversationId, {
      role: 'system',
      kind: 'activity',
      content,
      status: activityType === 'error' ? 'failed' : 'completed',
      source: 'agent',
      payload: { activityType },
    });
    await catchUpTimeline(conversationId);
    return message;
  }

  async function startAgent(): Promise<AgentSession | undefined> {
    if (!props.api) {
      toast('Connect a core first', 'error');
      return undefined;
    }
    setStarting(true);
    try {
      const ensured = await ensureConversation();
      const conversationId = ensured?.id;
      if (!conversationId) return undefined;
      if (ensured.created) await emitActivity(conversationId, 'Chat conversation created', 'system');
      let paneId = props.activePaneId;
      if (!paneId) {
        await emitActivity(conversationId, 'Creating native terminal pane', 'info');
        const pane = await props.api.createPane(
          props.projectId,
          activeCore?.terminalRows ?? frontendSettings.terminalRows,
          activeCore?.terminalCols ?? frontendSettings.terminalCols,
        );
        paneId = pane.id;
        props.onPane(pane.id);
        await emitActivity(conversationId, 'Native terminal pane is ready', 'success');
      }
      props.onPaneConversation?.(paneId, conversationId);
      props.onPaneMode?.(paneId, 'conversation');
      props.onConversation(conversationId);
      await emitActivity(conversationId, `Binding ${titleCase(agentType)} to Chat`, 'info');
      const launched = await props.api.launchAgent({
        conversationId,
        paneId,
        agentType,
        model: model.trim() ? model : undefined,
        permissionMode,
        effort,
        fastMode,
        planMode,
      });
      const next = launched.session;
      await catchUpTimeline(conversationId);
      await emitActivity(conversationId, `Launching ${titleCase(agentType)} in the native terminal`, 'info');
      await emitActivity(conversationId, `Waiting for ${titleCase(agentType)} to connect`, 'info');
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
      await emitActivity(session.conversationId, `Cancel requested for ${titleCase(session.agentType)}`, 'info').catch(() => undefined);
      await props.api.cancelAgentSession(session.id, 'web');
      await catchUpTimeline(session.conversationId);
    } catch (error) {
      toastError(error, 'Could not cancel turn');
    } finally {
      setCancelling(false);
    }
  }

  async function send(submittedContent?: string) {
    if (!props.api) {
      toast('Connect a core first', 'error');
      return false;
    }
    const content = (submittedContent ?? draft).trim();
    if (!content || sending || starting) return false;
    // Default to launching via the wrapper: if no agent is bound yet, start one
    // (evcod-warp) before sending the first prompt from the chat interface.
    let activeSession = session;
    if (!activeSession) {
      activeSession = await startAgent();
      if (!activeSession) return false;
    }
    if (isLockedByTerminal(activeSession)) return false;
    setSending(true);
    try {
      // Use the bound session's conversation, not ensureConversation(): right
      // after auto-start, props.conversationId is still stale (no re-render yet),
      // so re-deriving it would create a second conversation the wrapper isn't
      // bound to and the prompt would never reach the agent.
      const ensured = activeSession.conversationId ? { id: activeSession.conversationId } : await ensureConversation();
      const conversationId = ensured?.id;
      if (!conversationId) return false;
      setDraft('');
      const agentContent = buildAgentPrompt(content, { fastMode, planMode, effort, permissionMode });
      await props.api.sendMessage(conversationId, content, {
        payload: buildSendPayload(content, agentContent, { fastMode, planMode, effort, permissionMode }),
      });
      await catchUpTimeline(conversationId);
      return true;
    } catch (error) {
      toastError(error, 'Could not send message');
      return false;
    } finally {
      setSending(false);
    }
  }

  async function enqueueDraft(content: string, scheduledAt?: string) {
    if (!props.api) {
      toast('Connect a core first', 'error');
      return false;
    }
    const trimmed = content.trim();
    if (!trimmed || sending || starting) return false;
    try {
      const ensured = await ensureConversation();
      const conversationId = ensured?.id;
      if (!conversationId) return false;
      const agentContent = buildAgentPrompt(trimmed, { fastMode, planMode, effort, permissionMode });
      await props.api.enqueueMessage(conversationId, {
        content: trimmed,
        source: 'web',
        scheduledAt,
        payload: buildSendPayload(trimmed, agentContent, { fastMode, planMode, effort, permissionMode }),
      });
      await catchUpTimeline(conversationId);
      setDraft('');
      toast(scheduledAt ? 'Message scheduled' : 'Message queued', 'success');
      return true;
    } catch (error) {
      toastError(error, 'Could not queue message');
      return false;
    }
  }

  async function sendQueued(queuedMessage: QueuedMessage) {
    if (!props.api || sending || starting) return;
    setSending(true);
    try {
      let activeSession = session;
      if (!activeSession) {
        activeSession = await startAgent();
        if (!activeSession) return;
      }
      await props.api.sendQueuedMessage(queuedMessage.conversationId, queuedMessage.id);
      await catchUpTimeline(queuedMessage.conversationId);
    } catch (error) {
      toastError(error, 'Could not send queued message');
    } finally {
      setSending(false);
    }
  }

  async function cancelQueued(queuedMessage: QueuedMessage) {
    if (!props.api) return;
    try {
      await props.api.cancelQueuedMessage(queuedMessage.conversationId, queuedMessage.id);
      await catchUpTimeline(queuedMessage.conversationId);
    } catch (error) {
      toastError(error, 'Could not cancel queued message');
    }
  }

  async function respondInteractiveRequest(item: InteractiveRequestStreamItem, response: string) {
    if (!props.api) return;
    try {
      await props.api.respondPermission(item.message.conversationId, item.permissionId, response, 'web');
      await catchUpTimeline(item.message.conversationId);
    } catch (error) {
      toastError(error, 'Could not send response');
    }
  }

  const lockedByTerminal = session ? isLockedByTerminal(session) : false;
  const locked = Boolean(session?.lockOwner);
  const composerBusy = sending || starting || lockedByTerminal;
  const statusText = session ? `${session.agentType} / ${agentLifecycleLabel(session)}` : 'No agent bound';
  const catalogEntries = useMemo(() => buildCatalogEntries(agentCatalog, agentType), [agentCatalog, agentType]);
  const agentOptions = useMemo(
    () =>
      catalogEntries.map((entry) => ({
        value: entry.id,
        label: entry.label || titleCase(entry.id),
        description: entry.available ? availableAgentDescription(entry) : 'Not detected on this core',
      })),
    [catalogEntries],
  );
  const modelOptions = useMemo(() => buildModelOptions(catalogEntries.find((entry) => entry.id === agentType), model, agentType), [agentType, catalogEntries, model]);
  const selectedModelLabel = useMemo(() => modelOptions.find((option) => option.value === model)?.label ?? shortModelLabel(model), [model, modelOptions]);
  const conversationSummary = useMemo(() => buildConversationSummary(messages, props.conversationId), [messages, props.conversationId]);
  const usageSummary = useMemo(() => buildUsageSummary(messages), [messages]);
  const contextSummary = useMemo(
    () =>
      buildContextSummary(messages, usageSummary, {
        model,
        modelLabel: selectedModelLabel,
        fastMode,
        planMode,
        effort,
        permissionMode,
      }),
    [effort, fastMode, messages, model, permissionMode, planMode, selectedModelLabel, usageSummary],
  );
  const importableConversations = useMemo(
    () =>
      (props.conversations ?? [])
        .filter((conversation) => (!props.projectId || conversation.projectId === props.projectId) && conversation.id !== props.conversationId)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    [props.conversations, props.conversationId, props.projectId],
  );

  function importConversation(id?: string) {
    const conversationId = id || importConversationId || importableConversations[0]?.id;
    if (!conversationId) return;
    if (props.activePaneId) {
      props.onPaneConversation?.(props.activePaneId, conversationId);
      props.onPaneMode?.(props.activePaneId, 'conversation');
    }
    props.onConversation(conversationId);
  }

  async function importAgentHistory() {
    if (!props.api) return;
    const history = agentHistory.find((item) => item.id === (importHistoryId || agentHistory[0]?.id));
    if (!history) return;
    setImportingHistory(true);
    try {
      const result = await props.api.importAgentHistory({ projectId: props.projectId, path: history.path, agentType: history.agentType });
      const conversationId = result.conversation.id;
      if (props.activePaneId) {
        props.onPaneConversation?.(props.activePaneId, conversationId);
        props.onPaneMode?.(props.activePaneId, 'conversation');
      }
      props.onConversation(conversationId);
      await reloadTimeline(conversationId);
      await props.onRefresh();
      toast('Agent history imported', 'success');
    } catch (error) {
      toastError(error, 'Could not import agent history');
    } finally {
      setImportingHistory(false);
    }
  }

  function defaultModelForAgent(nextAgent: string) {
    const entry = agentCatalog.find((item) => item.id === nextAgent);
    if (entry?.defaultModel) return entry.defaultModel;
    if (nextAgent === 'opencode') return activeCore?.defaultOpenCodeModel ?? frontendSettings.defaultOpenCodeModel;
    const fallback = fallbackCatalogEntry(nextAgent);
    if (fallback.defaultModel) return fallback.defaultModel;
    return '';
  }

  function changeAgentType(nextAgent: string) {
    setAgentType(nextAgent);
    setModel(defaultModelForAgent(nextAgent));
  }

  function handleModelChange(nextModel: string) {
    setModel(nextModel);
    // When a session is already running, push the change so the core records it
    // and warp types the model switch into the native CLI (two-way model sync).
    const live = session?.id && session.status !== 'closed' && session.status !== 'unbound';
    if (props.api && live && nextModel.trim() && nextModel !== session?.model) {
      props.api
        .updateAgentSession(session!.id, { model: nextModel, configSource: 'web' })
        .catch((error) => toastError(error, 'Could not update model'));
    }
  }

  function updateSessionControls(patch: Partial<Pick<AgentSession, 'permissionMode' | 'effort' | 'fastMode' | 'planMode'>>) {
    const live = session?.id && session.status !== 'closed' && session.status !== 'unbound';
    if (!props.api || !live) return;
    props.api.updateAgentSession(session!.id, { ...patch, configSource: 'web' }).catch((error) => toastError(error, 'Could not update controls'));
  }

  function handlePermissionModeChange(nextPermissionMode: string) {
    setPermissionMode(nextPermissionMode);
    if (nextPermissionMode !== session?.permissionMode) updateSessionControls({ permissionMode: nextPermissionMode });
  }

  function handleEffortChange(nextEffort: string) {
    setEffort(nextEffort);
    if (nextEffort !== session?.effort) updateSessionControls({ effort: nextEffort });
  }

  function handleFastModeChange(nextFastMode: boolean) {
    setFastMode(nextFastMode);
    if (nextFastMode !== Boolean(session?.fastMode)) updateSessionControls({ fastMode: nextFastMode });
  }

  function handlePlanModeChange(nextPlanMode: boolean) {
    setPlanMode(nextPlanMode);
    if (nextPlanMode !== Boolean(session?.planMode)) updateSessionControls({ planMode: nextPlanMode });
  }

  return (
    <div className="conversation">
      <div className="messages" ref={listRef} onScroll={onMessageScroll}>
        {items.length === 0 ? (
          <div className="empty-state">
            <Sparkles size={28} />
            <span>No messages</span>
            <small className="muted">{session ? statusText : 'Start an agent session'}</small>
            {!props.conversationId && importableConversations.length > 0 ? (
              <div className="empty-actions import-conversation">
                <select
                  aria-label="Import conversation"
                  value={importConversationId || importableConversations[0]?.id || ''}
                  onChange={(event) => setImportConversationId(event.target.value)}
                >
                  {importableConversations.map((conversation) => (
                    <option key={conversation.id} value={conversation.id}>
                      {conversation.title}
                    </option>
                  ))}
                </select>
                <button className="ghost-sm" onClick={() => importConversation()}>
                  <MessageSquare size={14} /> Import conversation
                </button>
              </div>
            ) : null}
            {!props.conversationId && agentHistory.length > 0 ? (
              <div className="empty-actions import-conversation">
                <select
                  aria-label="Import agent history"
                  value={importHistoryId || agentHistory[0]?.id || ''}
                  onChange={(event) => setImportHistoryId(event.target.value)}
                >
                  {agentHistory.map((history) => (
                    <option key={history.id} value={history.id}>
                      {titleCase(history.agentType)} · {history.title}
                    </option>
                  ))}
                </select>
                <button className="ghost-sm" disabled={importingHistory} onClick={() => void importAgentHistory()}>
                  <MessageSquare size={14} /> Import agent history
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <ChatStreamView items={items} onOpenFile={props.onOpenFile} onRespondInteractiveRequest={respondInteractiveRequest} />
        )}
      </div>
      <ComposerInput
        draft={draft}
        onDraftChange={setDraft}
        onSend={send}
        onCancel={cancelAgent}
        agentType={agentType}
        model={model}
        agentOptions={agentOptions}
        modelOptions={modelOptions}
        onAgentTypeChange={changeAgentType}
        onModelChange={handleModelChange}
        effort={effort}
        onEffortChange={handleEffortChange}
        permissionMode={permissionMode}
        onPermissionModeChange={handlePermissionModeChange}
        fastMode={fastMode}
        onFastModeChange={handleFastModeChange}
        planMode={planMode}
        onPlanModeChange={handlePlanModeChange}
        conversationSummary={conversationSummary}
        contextSummary={contextSummary}
        usageSummary={usageSummary}
        onSyncConversation={syncConversation}
        autocompletePaths={autocompletePaths}
        queuedMessages={queuedMessages}
        onQueueDraft={enqueueDraft}
        onSendQueued={sendQueued}
        onCancelQueued={cancelQueued}
        session={session}
        statusText={statusText}
        disabled={composerBusy}
        lockedByTerminal={lockedByTerminal}
        sending={sending}
        starting={starting}
        cancelling={cancelling}
      />
    </div>
  );
}

async function collectTimeline(api: CoreApi, conversationId: string, afterSeq: number) {
  const timeline: TimelineEvent[] = [];
  let cursor = afterSeq;
  for (;;) {
    const batch = await api.listTimeline(conversationId, { afterSeq: cursor, limit: 500 });
    if (batch.length === 0) break;
    timeline.push(...batch);
    cursor = Math.max(cursor, ...batch.map((event) => event.seq));
    if (batch.length < 500) break;
  }
  return timeline;
}

function withSessionFallback(state: TimelineRenderState, session: AgentSession | undefined): TimelineRenderState {
  if (state.session || !session) return state;
  return { ...state, session };
}

function isConversationTimelineKind(kind: string) {
  return (
    kind === 'message.stream' ||
    kind === 'message.delta' ||
    kind === 'message.status' ||
    kind === 'queue.created' ||
    kind === 'queue.updated' ||
    kind === 'queue.cancelled' ||
    kind === 'queue.consumed' ||
    kind === 'permission.requested' ||
    kind === 'permission.responded' ||
    kind === 'agent.session.bound' ||
    kind === 'agent.session.updated' ||
    kind === 'agent.lifecycle.changed' ||
    kind === 'agent.lock.changed' ||
    kind === 'agent.cancel.requested' ||
    kind === 'turn.accepted' ||
    kind === 'turn.started' ||
    kind === 'turn.cancelling' ||
    kind === 'turn.completed' ||
    kind === 'turn.failed' ||
    kind === 'turn.cancelled' ||
    kind === 'turn.rejected' ||
    kind === 'turn.retried'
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

function bySeq(a: ChatMessage, b: ChatMessage) {
  return (a.seq ?? 0) - (b.seq ?? 0) || a.createdAt.localeCompare(b.createdAt);
}

function isLockedByTerminal(session: AgentSession) {
  return Boolean(session.lockOwner && session.lockOwner !== 'web');
}

function agentLifecycleLabel(session: AgentSession) {
  switch (session.status) {
    case 'initializing':
      return 'initializing';
    case 'pending_turn':
      return 'pending turn';
    case 'blocked_on_permission':
      return 'blocked on permission';
    case 'cancelling':
      return 'cancelling';
    case 'error':
      return session.statusReason ? `error: ${session.statusReason}` : 'error';
    case 'closed':
      return 'closed';
    case 'running':
      return 'running';
    case 'idle':
      return 'idle';
    case 'unbound':
      return 'unbound';
    default:
      return session.status || 'idle';
  }
}

function buildCatalogEntries(catalog: AgentCatalogEntry[], currentAgent: string) {
  const byId = new Map<string, AgentCatalogEntry>();
  for (const entry of catalog) {
    if (entry.id) byId.set(entry.id, entry);
  }
  for (const agent of AGENTS) {
    if (!byId.has(agent)) byId.set(agent, fallbackCatalogEntry(agent));
  }
  if (currentAgent && !byId.has(currentAgent)) byId.set(currentAgent, fallbackCatalogEntry(currentAgent));
  return Array.from(byId.values());
}

function fallbackCatalogEntry(agent: string): AgentCatalogEntry {
  const modelIds = BUILTIN_AGENT_MODELS[agent] ?? [];
  const models = modelIds.map((model, index) => ({
    id: model,
    label: shortModelLabel(model),
    source: 'frontend fallback',
    isDefault: index === 0,
  }));
  return {
    id: agent,
    label: titleCase(agent),
    available: false,
    defaultModel: models.find((model) => model.isDefault)?.id ?? '',
    models,
    sources: models.length ? ['frontend fallback'] : [],
  };
}

function buildModelOptions(entry: AgentCatalogEntry | undefined, currentModel: string, agentType: string) {
  const seen = new Set<string>();
  const options: Array<{ value: string; label: string; description?: string }> = [
    {
      value: '',
      label: 'CLI default',
      description: `Use ${titleCase(agentType)} default model`,
    },
  ];
  for (const model of entry?.models ?? []) {
    if (!model.id || seen.has(model.id)) continue;
    seen.add(model.id);
    options.push({
      value: model.id,
      label: model.label || shortModelLabel(model.id),
      description: model.description || model.source || undefined,
    });
  }
  if (currentModel && !seen.has(currentModel)) {
    options.push({
      value: currentModel,
      label: shortModelLabel(currentModel),
      description: 'Current selection',
    });
  }
  return options;
}

function availableAgentDescription(entry: AgentCatalogEntry) {
  if (entry.command) return `Detected ${entry.command}`;
  if (entry.sources?.length) return `Configured from ${entry.sources[0]}`;
  return 'Configured on this core';
}

function titleCase(value: string) {
  return value ? `${value.slice(0, 1).toUpperCase()}${value.slice(1)}` : value;
}

function shortModelLabel(value: string) {
  const slash = value.lastIndexOf('/');
  return slash >= 0 ? value.slice(slash + 1) : value;
}

type TurnControlState = {
  fastMode: boolean;
  planMode: boolean;
  effort: string;
  permissionMode: string;
};

function buildAgentPrompt(content: string, controls: TurnControlState) {
  const directives = buildModeDirectives(controls);
  if (directives.length === 0) return content;
  return ['EVCOD turn controls:', ...directives.map((item) => `- ${item}`), '', 'User request:', content].join('\n');
}

function buildSendPayload(content: string, agentContent: string, controls: TurnControlState): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    modes: {
      fastMode: controls.fastMode,
      planMode: controls.planMode,
      effort: controls.effort,
      permissionMode: controls.permissionMode,
    },
  };
  if (agentContent !== content) payload.agentContent = agentContent;
  return payload;
}

function buildModeDirectives(controls: TurnControlState) {
  const directives: string[] = [];
  if (controls.fastMode) {
    directives.push('Fast mode: prioritize the shortest reliable path, avoid optional exploration, and keep the final answer concise.');
  }
  if (controls.planMode) {
    directives.push('Plan mode: produce a concrete plan first; do not modify files or run write/destructive commands until the user approves implementation.');
  }
  if (controls.permissionMode === 'read-only') {
    directives.push('Permission mode: read-only. Inspect and explain only; do not modify files or persistent state.');
  } else if (controls.permissionMode === 'ask-first') {
    directives.push('Permission mode: ask before file writes, destructive commands, dependency installs, or long-running actions.');
  }
  if (controls.effort && controls.effort !== 'extra-high') {
    directives.push(`Reasoning effort: ${controls.effort}.`);
  }
  return directives;
}

function buildConversationSummary(messages: ChatMessage[], conversationId?: string): ComposerConversationSummary {
  const sorted = [...messages].sort(bySeq);
  const last = sorted[sorted.length - 1];
  return {
    conversationId,
    totalMessages: messages.length,
    userMessages: messages.filter((message) => message.role === 'user').length,
    assistantMessages: messages.filter((message) => message.role === 'assistant').length,
    terminalMessages: messages.filter((message) => message.source === 'terminal').length,
    webMessages: messages.filter((message) => message.source === 'web' || !message.source).length,
    lastMessageAt: last?.createdAt,
  };
}

function buildUsageSummary(messages: ChatMessage[]): ComposerUsageSummary {
  const usages = messages.filter((message) => message.kind === 'usage').map(parseUsage);
  const totals = usages.reduce(
    (sum, usage) => ({
      input: sum.input + (usage.input ?? 0),
      output: sum.output + (usage.output ?? 0),
      reasoning: sum.reasoning + (usage.reasoning ?? 0),
      total: sum.total + (usage.total ?? 0),
      totalCostUsd: sum.totalCostUsd + (usage.totalCostUsd ?? 0),
    }),
    { input: 0, output: 0, reasoning: 0, total: 0, totalCostUsd: 0 },
  );
  const last = usages[usages.length - 1];
  return {
    hasUsage: usages.length > 0,
    turns: usages.length,
    input: totals.input,
    output: totals.output,
    reasoning: totals.reasoning,
    total: totals.total,
    lastInput: last?.input,
    lastOutput: last?.output,
    lastReasoning: last?.reasoning,
    lastTotal: last?.total,
    totalCostUsd: totals.totalCostUsd > 0 ? totals.totalCostUsd : undefined,
  };
}

function buildContextSummary(
  messages: ChatMessage[],
  usageSummary: ComposerUsageSummary,
  options: TurnControlState & { model: string; modelLabel: string },
): ComposerContextSummary {
  const measured = latestMeasuredContext(messages);
  const maxTokens = measured?.maxTokens ?? inferContextWindow(options.model);
  const estimatedUsed = Math.max(usageSummary.total, estimateMessageTokens(messages));
  const usedTokens = measured?.usedTokens ?? estimatedUsed;
  const percentage = maxTokens > 0 ? (usedTokens / maxTokens) * 100 : 0;
  return {
    usedTokens,
    maxTokens,
    percentage,
    measured: Boolean(measured),
    messageCount: messages.length,
    activeModes: activeModeLabels(options),
    modelLabel: options.modelLabel,
  };
}

function latestMeasuredContext(messages: ChatMessage[]) {
  for (const message of [...messages].reverse()) {
    if (message.kind !== 'usage') continue;
    const usage = parseUsage(message);
    if (usage.contextWindowMaxTokens !== undefined && usage.contextWindowUsedTokens !== undefined) {
      return { maxTokens: usage.contextWindowMaxTokens, usedTokens: usage.contextWindowUsedTokens };
    }
  }
  return undefined;
}

function estimateMessageTokens(messages: ChatMessage[]) {
  const chars = messages.reduce((sum, message) => sum + (message.content?.length ?? 0), 0);
  return Math.ceil(chars / 4);
}

function inferContextWindow(model: string) {
  const value = model.toLowerCase();
  if (value.includes('1m') || value.includes('1-million') || value.includes('gemini')) return 1_000_000;
  if (value.includes('gpt-5') || value.includes('codex')) return 400_000;
  if (value.includes('opus') || value.includes('sonnet') || value.includes('claude')) return 200_000;
  return 200_000;
}

function activeModeLabels(controls: TurnControlState) {
  const labels: string[] = [];
  if (controls.fastMode) labels.push('Fast');
  if (controls.planMode) labels.push('Plan');
  if (controls.permissionMode === 'read-only') labels.push('Read only');
  if (controls.permissionMode === 'ask-first') labels.push('Ask first');
  if (controls.effort && controls.effort !== 'extra-high') labels.push(`Effort ${controls.effort}`);
  return labels;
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

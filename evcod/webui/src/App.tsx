import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronLeft, ChevronRight, MessageSquare, PanelRightClose, PanelRightOpen, Plus, RefreshCw, Settings, TerminalSquare } from 'lucide-react';
import { CoreApi } from './api';
import { useAppStore } from './store';
import { basename, cx } from './lib';
import { toast, toastError, FeedbackHost } from './feedback';
import { Sidebar } from './components/Sidebar';
import { WorkspaceStrip } from './components/WorkspaceStrip';
import { PaneTabs } from './components/PaneTabs';
import { TerminalView } from './components/TerminalView';
import { ConversationView } from './components/ConversationView';
import { RightPanel } from './components/RightPanel';
import { SettingsPage } from './components/SettingsPage';
import { HostWorkspace } from './components/HostWorkspace';
import type { Conversation, GitFileStatus, Project, RpcEvent, TerminalPane, TimelineEvent, Worktree, WorkspaceTab } from './types';

type Health = 'idle' | 'ok' | 'warn' | 'error';

function isWorkspaceDocumentTab(tab?: WorkspaceTab): tab is WorkspaceTab {
  return Boolean(tab && (tab.kind === 'editor' || tab.kind === 'diff' || tab.kind === 'diff-staged' || tab.kind === 'diffViewer'));
}

function isWorkspaceDiffTab(tab?: WorkspaceTab): tab is WorkspaceTab {
  return Boolean(tab && (tab.kind === 'diff' || tab.kind === 'diff-staged' || tab.kind === 'diffViewer'));
}

const FileEditorWorkspace = lazy(() =>
  import('./components/FileEditorWorkspace').then((module) => ({ default: module.FileEditorWorkspace })),
);

const BINARY_TERMINAL_MAGIC = new TextEncoder().encode('EVCODT1\n');

function decodeBinaryRpcEvent(data: ArrayBuffer): RpcEvent | undefined {
  const bytes = new Uint8Array(data);
  const headerOffset = BINARY_TERMINAL_MAGIC.length + 4;
  if (bytes.length < headerOffset) return undefined;
  for (let index = 0; index < BINARY_TERMINAL_MAGIC.length; index += 1) {
    if (bytes[index] !== BINARY_TERMINAL_MAGIC[index]) return undefined;
  }
  const headerLength =
    (bytes[BINARY_TERMINAL_MAGIC.length] << 24) |
    (bytes[BINARY_TERMINAL_MAGIC.length + 1] << 16) |
    (bytes[BINARY_TERMINAL_MAGIC.length + 2] << 8) |
    bytes[BINARY_TERMINAL_MAGIC.length + 3];
  const bodyOffset = headerOffset + headerLength;
  if (headerLength <= 0 || bodyOffset > bytes.length) return undefined;
  const header = JSON.parse(new TextDecoder().decode(bytes.slice(headerOffset, bodyOffset))) as RpcEvent;
  return {
    ...header,
    payload: {
      ...(header.payload ?? {}),
      terminalBytes: bytes.slice(bodyOffset),
    },
  };
}

function App() {
  const {
    connections,
    activeCoreId,
    activeView,
    workspaceScope,
    activeProjectId,
    activePaneId,
    activeConversationId,
    mode,
    paneViews,
    frontendSettings,
    railExpanded,
    rightPanel,
    rightPanelWidth,
    rightPanelCollapsed,
    setActiveCore,
    setActiveView,
    setActiveProject,
    setActivePane,
    setActiveConversation,
    setMode,
    setPaneMode,
    setPaneConversation,
    removePaneView,
    setRailExpanded,
    setRightPanel,
    setRightPanelWidth,
    setRightPanelCollapsed,
  } = useAppStore();

  const activeCore = connections.find((core) => core.id === activeCoreId) ?? connections[0];
  const api = useMemo(() => (activeCore?.apiKey ? new CoreApi(activeCore) : undefined), [activeCore]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [worktrees, setWorktrees] = useState<Worktree[]>([]);
  const [activeWorktreeId, setActiveWorktreeId] = useState<string | undefined>();
  const [workspaceTabs, setWorkspaceTabs] = useState<WorkspaceTab[]>([]);
  const [panes, setPanes] = useState<TerminalPane[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [events, setEvents] = useState<RpcEvent[]>([]);
  const [status, setStatus] = useState('Disconnected');
  const [health, setHealth] = useState<Health>('idle');
  const [resizing, setResizing] = useState(false);
  const terminalClearRef = useRef<(() => void) | null>(null);

  const activeWorkspaceTab = workspaceTabs.find((tab) => tab.active);
  const activeEditorTab = isWorkspaceDocumentTab(activeWorkspaceTab) ? activeWorkspaceTab : undefined;
  const documentTabs = workspaceTabs.filter(isWorkspaceDocumentTab);
  const activeFilePath = activeEditorTab?.kind === 'editor' ? activeEditorTab.path : undefined;
  const activeDiffPath = isWorkspaceDiffTab(activeEditorTab) ? activeEditorTab.path : undefined;
  const activeDiffStaged = activeEditorTab?.kind === 'diff-staged';
  const showChatControls = frontendSettings.showChatControls;
  const activePaneView = activePaneId ? paneViews[activePaneId] : undefined;
  const fallbackMode = mode === 'editor' ? 'terminal' : mode;
  const activeMode = activeEditorTab ? 'editor' : showChatControls ? (activePaneId ? activePaneView?.mode ?? fallbackMode : fallbackMode) : 'terminal';
  const paneConversationId = activePaneId ? activePaneView?.conversationId : undefined;
  const activeViewConversationId = activePaneId ? paneConversationId : activeConversationId;
  const isSettings = activeView === 'settings';
  const isHostWorkspace = activeView === 'workspace' && workspaceScope === 'host';
  const projectPanes = isHostWorkspace ? [] : activeProjectId ? panes.filter((pane) => pane.projectId === activeProjectId) : panes;
  const defaultRows = activeCore?.terminalRows ?? frontendSettings.terminalRows;
  const defaultCols = activeCore?.terminalCols ?? frontendSettings.terminalCols;
  const activeViewConversationIdRef = useRef<string | undefined>(activeViewConversationId);

  const refresh = useCallback(async () => {
    if (!api) {
      setStatus('API key required');
      setHealth('idle');
      return;
    }
    try {
      const [system, projectList, paneList, conversationList, sessionList] = await Promise.all([
        api.system(),
        api.listProjects(),
        api.listPanes(),
        api.listConversations(),
        api.listAgentSessions().catch(() => []),
      ]);
      setProjects(projectList);
      setPanes(paneList);
      setConversations(conversationList);
      setStatus(`Connected · protocol ${String(system.protocolVersion ?? 1)}`);
      setHealth('ok');

      const latestState = useAppStore.getState();
      const currentWorkspaceScope = latestState.workspaceScope;
      const currentProjectId = latestState.activeProjectId;
      const currentPaneId = latestState.activePaneId;
      const currentConversationId = latestState.activeConversationId;

      if (currentWorkspaceScope === 'host') {
        if (currentProjectId) setActiveProject(undefined);
        setWorktrees([]);
        setWorkspaceTabs([]);
        setActiveWorktreeId(undefined);
        setActivePane(undefined);
        return;
      }

      // Keep the active project valid even if it was deleted elsewhere.
      const projectId = projectList.some((project) => project.id === currentProjectId)
        ? currentProjectId
        : projectList[0]?.id;
      if (projectId !== currentProjectId) setActiveProject(projectId);

      if (projectId) {
        const treeList = await api.listWorktrees(projectId).catch(() => [] as Worktree[]);
        setWorktrees(treeList);
        const treeId = treeList.some((tree) => tree.id === activeWorktreeId) ? activeWorktreeId : treeList[0]?.id;
        if (treeId !== activeWorktreeId) setActiveWorktreeId(treeId);
        setWorkspaceTabs(await api.listWorkspaceTabs(projectId, treeId).catch(() => []));
      } else {
        setWorktrees([]);
        setWorkspaceTabs([]);
        setActiveWorktreeId(undefined);
      }

      const projectPanes = projectId ? paneList.filter((pane) => pane.projectId === projectId) : paneList;
      const nextPaneId = currentPaneId && projectPanes.some((pane) => pane.id === currentPaneId) ? currentPaneId : projectPanes[0]?.id;
      if (nextPaneId !== currentPaneId) setActivePane(nextPaneId);

      for (const session of sessionList) {
        if (session.paneId && conversationList.some((conversation) => conversation.id === session.conversationId)) {
          setPaneConversation(session.paneId, session.conversationId);
        }
      }

      const activePaneAfterSync = useAppStore.getState().activePaneId;
      if (!activePaneAfterSync && !nextPaneId && currentConversationId && !conversationList.some((item) => item.id === currentConversationId)) {
        setActiveConversation(conversationList[0]?.id);
      }
    } catch (error) {
      setHealth('error');
      setStatus(error instanceof Error ? error.message : 'Connection failed');
    }
  }, [
    activeProjectId,
    activeWorktreeId,
    api,
    setActiveConversation,
    setActivePane,
    setActiveProject,
    setPaneConversation,
    workspaceScope,
  ]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Hold the latest event handler in a ref so the socket only reconnects when the
  // core endpoint/key actually changes — not on every project or pane switch.
  const seqRef = useRef(0);
  const lastTimelineSeqByConversationRef = useRef<Record<string, number>>({});
  const onEventRef = useRef<(event: RpcEvent) => void>(() => {});
  activeViewConversationIdRef.current = activeViewConversationId;
  onEventRef.current = (parsed) => {
    if (parsed.type !== 'event') return;
    seqRef.current += 1;
    const stamped = { ...parsed, seq: seqRef.current };
    setEvents((items) => [...items.slice(-200), stamped]);
    if (
      parsed.event === 'paneOwnershipChanged' ||
      parsed.event === 'turn.accepted' ||
      parsed.event === 'turn.completed' ||
      parsed.event === 'turn.failed' ||
      parsed.event === 'turn.cancelled' ||
      parsed.event === 'turn.rejected' ||
      parsed.event === 'turn.retried' ||
      parsed.event === 'agent.session.bound' ||
      parsed.event === 'agent.session.updated' ||
      parsed.event === 'agent.lifecycle.changed' ||
      parsed.event === 'agent.lock.changed'
    ) {
      void refresh();
    }
  };

  const replayTimeline = useCallback(
    async (conversationId?: string) => {
      if (!api || !conversationId) return;
      const afterSeq = lastTimelineSeqByConversationRef.current[conversationId] ?? 0;
      const timeline = await api.listTimeline(conversationId, { afterSeq, limit: 500 }).catch(() => [] as TimelineEvent[]);
      if (timeline.length === 0) return;
      let maxTimelineSeq = afterSeq;
      for (const item of timeline) {
        maxTimelineSeq = Math.max(maxTimelineSeq, item.seq);
        onEventRef.current({
          type: 'event',
          event: item.kind,
          payload: {
            conversationId: item.conversationId,
            turnId: item.turnId,
            ...(item.payload ?? {}),
          },
        });
      }
      lastTimelineSeqByConversationRef.current[conversationId] = maxTimelineSeq;
    },
    [api],
  );

  useEffect(() => {
    void replayTimeline(activeViewConversationId);
  }, [activeViewConversationId, replayTimeline]);

  useEffect(() => {
    if (!api) {
      setHealth('idle');
      return undefined;
    }
    let disposed = false;
    let socket: WebSocket | undefined;
    let retry: number | undefined;
    const connect = () => {
      if (disposed) return;
      socket = new WebSocket(api.wsUrl({ terminalFrames: 'binary' }), api.wsProtocols());
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => {
        setStatus((current) => (current.startsWith('Connected') ? current : 'Connected · live'));
        setHealth('ok');
        void replayTimeline(activeViewConversationIdRef.current);
      };
      socket.onerror = () => setHealth('warn');
      socket.onmessage = (message) => {
        try {
          const event =
            typeof message.data === 'string'
              ? (JSON.parse(message.data) as RpcEvent)
              : message.data instanceof ArrayBuffer
                ? decodeBinaryRpcEvent(message.data)
                : undefined;
          if (event) onEventRef.current(event);
        } catch {
          // Ignore malformed frames rather than tearing the socket down.
        }
      };
      socket.onclose = () => {
        if (disposed) return;
        setHealth('warn');
        setStatus('Reconnecting…');
        retry = window.setTimeout(connect, 1600);
      };
    };
    connect();
    return () => {
      disposed = true;
      if (retry !== undefined) window.clearTimeout(retry);
      socket?.close();
    };
  }, [api, replayTimeline]);

  const activeProject = projects.find((project) => project.id === activeProjectId);
  const activeWorktree = worktrees.find((worktree) => worktree.id === activeWorktreeId);
  const activePath = activeWorktree?.path ?? activeProject?.path ?? 'No project selected';

  const onWorktree = (id: string) => {
    setActiveView('workspace');
    setActiveWorktreeId(id);
    setActivePane(undefined);
  };

  const clearActiveWorkspaceTab = useCallback(() => {
    const tab = workspaceTabs.find((item) => item.active);
    if (!tab) return;
    setWorkspaceTabs((items) => items.map((item) => (item.id === tab.id ? { ...item, active: false } : item)));
    if (api) {
      void api.updateWorkspaceTab(tab.id, { active: false }).then(refresh).catch((error) => toastError(error));
    }
  }, [api, refresh, workspaceTabs]);

  const onActivateTab = (tab: WorkspaceTab) => {
    if (api) void api.updateWorkspaceTab(tab.id, { active: true }).then(refresh).catch((error) => toastError(error));
    if (tab.kind === 'vcs') {
      setRightPanel('git');
      setMode('terminal');
    } else if (isWorkspaceDocumentTab(tab)) {
      setRightPanel(isWorkspaceDiffTab(tab) ? 'git' : 'files');
      setMode('editor');
    } else {
      setMode('terminal');
    }
  };

  const activatePane = (id: string) => {
    setActivePane(id);
    clearActiveWorkspaceTab();
  };

  const switchMode = async (nextMode: 'terminal' | 'conversation') => {
    if (nextMode === 'conversation' && !showChatControls) return;
    if (activeEditorTab) clearActiveWorkspaceTab();
    if (activePaneId) setPaneMode(activePaneId, nextMode);
    else setMode(nextMode);
  };

  async function openFileInWorkspace(path: string) {
    if (!api || !activeProjectId) {
      toast('Connect a core first', 'error');
      return;
    }
    const existing = workspaceTabs.find((tab) => tab.kind === 'editor' && tab.path === path);
    try {
      if (existing) {
        await api.updateWorkspaceTab(existing.id, { active: true, title: basename(path) });
      } else {
        await api.createWorkspaceTab(activeProjectId, 'editor', basename(path), path, activeWorktreeId);
      }
      setMode('editor');
      setRightPanel('files');
      await refresh();
    } catch (error) {
      toastError(error, 'Could not open file');
    }
  }

  async function openDiffInWorkspace(file: GitFileStatus) {
    if (!api || !activeProjectId) {
      toast('Connect a core first', 'error');
      return;
    }
    const kind = file.staged ? 'diff-staged' : 'diff';
    const title = `${basename(file.path)} ${file.staged ? '(Index)' : '(Working Tree)'}`;
    const existing = workspaceTabs.find((tab) => tab.kind === kind && tab.path === file.path);
    try {
      if (existing) {
        await api.updateWorkspaceTab(existing.id, { active: true, title });
      } else {
        await api.createWorkspaceTab(activeProjectId, kind, title, file.path, activeWorktreeId);
      }
      setMode('editor');
      setRightPanel('git');
      await refresh();
    } catch (error) {
      toastError(error, 'Could not open diff');
    }
  }

  async function closeWorkspaceTab(tab: WorkspaceTab) {
    if (!api) return;
    try {
      const remaining = workspaceTabs.filter((item) => item.id !== tab.id && isWorkspaceDocumentTab(item));
      const next = remaining[remaining.length - 1];
      await api.deleteWorkspaceTab(tab.id);
      if (tab.active && next) {
        await api.updateWorkspaceTab(next.id, { active: true });
        setMode('editor');
      } else if (tab.active) {
        setMode('terminal');
      }
      await refresh();
    } catch (error) {
      toastError(error, 'Could not close tab');
    }
  }

  async function openGitReview(diff: string, branch: string, targetBranch?: string) {
    if (!api || !activeProjectId) {
      toast('Connect a core first', 'error');
      return;
    }
    if (!showChatControls) {
      toast('Chat controls are disabled', 'info');
      return;
    }
    try {
      let paneId = activePaneId;
      if (!paneId) {
        const pane = await api.createPane(activeProjectId, defaultRows, defaultCols);
        paneId = pane.id;
      }
      const title = `Git review: ${activeProject?.name ?? branch}`;
      const conversation = await api.createConversation(activeProjectId, title);
      const compareText = targetBranch && targetBranch !== branch ? `Target branch: ${targetBranch}\n` : '';
      await api.sendMessage(
        conversation.id,
        `Please review this Git diff and focus on bugs, regressions, risky behavior, and missing tests.\nCurrent branch: ${branch}\n${compareText}\n\`\`\`diff\n${diff}\n\`\`\``,
      );
      clearActiveWorkspaceTab();
      setActivePane(paneId);
      setPaneConversation(paneId, conversation.id);
      setPaneMode(paneId, 'conversation');
      setActiveConversation(conversation.id);
      await refresh();
    } catch (error) {
      toastError(error, 'Could not start review');
    }
  }

  async function openConversation(id: string) {
    if (!showChatControls) return;
    if (!api) {
      setActiveConversation(id);
      setMode('conversation');
      return;
    }
    try {
      const sessions = await api.listAgentSessions(id);
      const boundPaneId = sessions.find((session) => session.paneId)?.paneId;
      if (boundPaneId) {
        setActivePane(boundPaneId);
        setPaneConversation(boundPaneId, id);
        setPaneMode(boundPaneId, 'conversation');
      } else if (activePaneId) {
        setPaneConversation(activePaneId, id);
        setPaneMode(activePaneId, 'conversation');
      } else {
        setActiveConversation(id);
        setMode('conversation');
      }
      await refresh();
    } catch (error) {
      toastError(error, 'Could not open conversation');
    }
  }

  async function onNewChat() {
    if (!showChatControls) return;
    if (!api) {
      toast('Connect a core first', 'error');
      return;
    }
    try {
      let paneId = activePaneId;
      if (!paneId) {
        const pane = await api.createPane(activeProjectId, defaultRows, defaultCols);
        paneId = pane.id;
        setActivePane(pane.id);
      }
      const conversation = await api.createConversation(activeProjectId, 'Remote assistance');
      setPaneConversation(paneId, conversation.id);
      setPaneMode(paneId, 'conversation');
      setActiveConversation(conversation.id);
      await refresh();
    } catch (error) {
      toastError(error, 'Could not start conversation');
    }
  }

  async function onDeleteProject(id: string) {
    if (!api) return;
    try {
      await api.deleteProject(id);
      if (activeProjectId === id) setActiveProject(undefined);
      await refresh();
      toast('Project removed', 'success');
    } catch (error) {
      toastError(error, 'Could not remove project');
    }
  }

  async function newPane() {
    if (!api) {
      toast('Connect a core first', 'error');
      return;
    }
    try {
      const pane = await api.createPane(activeProjectId, defaultRows, defaultCols);
      clearActiveWorkspaceTab();
      setActivePane(pane.id);
      setPaneMode(pane.id, 'terminal');
      await refresh();
    } catch (error) {
      toastError(error, 'Could not create terminal');
    }
  }

  async function closePane(pane: TerminalPane) {
    if (!api) return;
    try {
      await api.closePane(pane.id);
      removePaneView(pane.id);
      if (activePaneId === pane.id) {
        const next = projectPanes.find((item) => item.id !== pane.id);
        setActivePane(next?.id);
      }
      await refresh();
    } catch (error) {
      toastError(error, 'Could not close terminal');
    }
  }

  const startResize = (event: ReactPointerEvent) => {
    event.preventDefault();
    setResizing(true);
    const startX = event.clientX;
    const startWidth = rightPanelWidth;
    const onMove = (move: PointerEvent) => setRightPanelWidth(startWidth + (startX - move.clientX));
    const onUp = () => {
      setResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const conversationNode = (
    <ConversationView
      api={api}
      projectId={activeProjectId}
      conversationId={activeViewConversationId}
      activePaneId={activePaneId}
      conversations={conversations}
      events={events}
      onConversation={setActiveConversation}
      onPane={setActivePane}
      onPaneConversation={setPaneConversation}
      onPaneMode={setPaneMode}
      onOpenFile={(path) => void openFileInWorkspace(path)}
      onRefresh={refresh}
    />
  );

  const titleName = isSettings ? 'Settings' : isHostWorkspace ? activeCore?.alias ?? 'Host' : activeProject?.name ?? 'evcod';
  const titleMode = isSettings
    ? 'Configuration'
    : isHostWorkspace
      ? 'Host'
      : activeMode === 'editor'
        ? 'Editor'
        : activeMode === 'terminal'
          ? 'Remote Terminal'
          : 'Conversation';
  const titlePath = isSettings
    ? activeCore?.endpoint ?? 'No core selected'
    : isHostWorkspace
      ? activeCore?.endpoint ?? 'No core selected'
      : activeEditorTab?.path ?? activePath;

  return (
    <main
      className={cx('samuxy-shell', railExpanded && 'rail-expanded', resizing && 'resizing', rightPanelCollapsed && 'panel-collapsed', isSettings && 'settings-view')}
      data-theme={frontendSettings.uiStyle}
      style={{ '--right-width': `${rightPanelWidth}px` } as CSSProperties}
    >
      <Sidebar
        railExpanded={railExpanded}
        api={api}
        activeCoreId={activeCoreId}
        activeProjectId={activeProjectId}
        activeWorktreeId={activeWorktreeId}
        activeConversationId={activeViewConversationId}
        projects={projects}
        worktrees={worktrees}
        conversations={conversations}
        showChatControls={showChatControls}
        onCore={(id) => {
          setActiveView('workspace');
          setActiveCore(id);
        }}
        onSettings={() => setActiveView('settings')}
        onToggleRail={() => setRailExpanded(!railExpanded)}
        onProject={(id) => {
          setActiveView('workspace');
          setActiveProject(id);
          setActiveWorktreeId(undefined);
        }}
        onWorktree={onWorktree}
        onConversation={(id) => void openConversation(id)}
        onNewChat={onNewChat}
        onDeleteProject={onDeleteProject}
        onRefresh={refresh}
      />

      <section className="main-column">
        <header className="titlebar">
          <div className="nav-arrows">
            <button aria-label="Back" disabled>
              <ChevronLeft size={14} />
            </button>
            <button aria-label="Forward" disabled>
              <ChevronRight size={14} />
            </button>
          </div>
          <div className="window-title">
            <span className={cx('health-dot', health)} title={status} />
            <strong>{titleName}</strong>
            <span className="mode-label">
              {titleMode}
            </span>
            <span className="title-path">{titlePath}</span>
          </div>
          <div className="title-actions">
            {isSettings ? (
              <button className="ghost-sm" onClick={() => setActiveView('workspace')}>
                <TerminalSquare size={13} /> Workspace
              </button>
            ) : isHostWorkspace ? null : (
              <div className="mode-toggle">
                <button className={cx(activeMode === 'terminal' && 'selected')} onClick={() => void switchMode('terminal')}>
                  <TerminalSquare size={15} /> Terminal
                </button>
                {showChatControls ? (
                  <button className={cx(activeMode === 'conversation' && 'selected')} onClick={() => void switchMode('conversation')}>
                    <MessageSquare size={15} /> Chat
                  </button>
                ) : null}
              </div>
            )}
            <button className="ghost-icon" onClick={() => refresh()} title="Sync">
              <RefreshCw size={15} />
            </button>
            {isSettings ? (
              <button className="ghost-icon active" title="Settings">
                <Settings size={15} />
              </button>
            ) : isHostWorkspace ? null : (
              <button
                className="ghost-icon"
                onClick={() => setRightPanelCollapsed(!rightPanelCollapsed)}
                title={rightPanelCollapsed ? 'Show panel' : 'Hide panel'}
              >
                {rightPanelCollapsed ? <PanelRightOpen size={15} /> : <PanelRightClose size={15} />}
              </button>
            )}
          </div>
        </header>

        {isSettings ? (
          <div className="settings-strip">
            <span>Frontend</span>
            <span>Core connections</span>
            <span>Runtime inspection</span>
          </div>
        ) : isHostWorkspace ? (
          <div className="host-strip">
            <span>主机</span>
            <span>{activeCore?.alias ?? 'No core'}</span>
            <span>History 7d / 1m 5m 30m</span>
          </div>
        ) : (
          <WorkspaceStrip
            api={api}
            projectId={activeProjectId}
            projectPath={activeProject?.path}
            worktrees={worktrees}
            activeWorktreeId={activeWorktreeId}
            onWorktree={onWorktree}
            onOpenGit={() => {
              setRightPanel('git');
              setRightPanelCollapsed(false);
            }}
            onRefresh={refresh}
          />
        )}

        <div className="statusline">
          <span className="status-text">
            <span className={cx('health-dot', health)} />
            {status}
          </span>
          <span className="status-meta">
            {!isSettings && activeWorktree?.branch ? <span className="status-branch">{activeWorktree.branch}</span> : null}
            <span>{activeCore?.alias ?? 'No core'}</span>
          </span>
        </div>

        {isSettings ? (
          <div className="content-row settings-content-row">
            <SettingsPage api={api} activeCoreId={activeCoreId} onCore={setActiveCore} onRefresh={refresh} />
          </div>
        ) : isHostWorkspace ? (
          <div className="content-row host-content-row">
            <section className="workspace-area host-workspace-area" aria-label="Host">
              <HostWorkspace api={api} core={activeCore} status={status} />
            </section>
          </div>
        ) : (
        <div className="content-row">
          <section className="workspace-area" aria-label="Workspace">
            <PaneTabs
              panes={projectPanes}
              activePaneId={activePaneId}
              workspaceTabs={documentTabs}
              activeWorkspaceTab={activeEditorTab}
              paneViews={paneViews}
              globalMode={mode === 'editor' ? 'terminal' : mode}
              showChatControls={showChatControls}
              onActivate={activatePane}
              onActivateWorkspaceTab={onActivateTab}
              onSetMode={setPaneMode}
              onNew={newPane}
              onClose={closePane}
              onCloseWorkspaceTab={closeWorkspaceTab}
              onClear={() => terminalClearRef.current?.()}
            />
            <div className="workspace-body">
              {activeMode === 'editor' ? (
                <Suspense fallback={<div className="workspace-empty"><div className="empty-state small"><span>Loading editor...</span></div></div>}>
                  <FileEditorWorkspace
                    api={api}
                    projectId={activeProjectId}
                    worktreeId={activeWorktreeId}
                    tab={activeEditorTab}
                    onRefresh={refresh}
                    onClose={closeWorkspaceTab}
                  />
                </Suspense>
              ) : activePaneId ? (
                activeMode === 'terminal' ? (
                  <TerminalView
                    api={api}
                    projectId={activeProjectId}
                    paneId={activePaneId}
                    panes={projectPanes}
                    events={events}
                    clearRef={terminalClearRef}
                    onNewPane={newPane}
                  />
                ) : showChatControls ? (
                  conversationNode
                ) : (
                  <TerminalView
                    api={api}
                    projectId={activeProjectId}
                    paneId={activePaneId}
                    panes={projectPanes}
                    events={events}
                    clearRef={terminalClearRef}
                    onNewPane={newPane}
                  />
                )
              ) : showChatControls && activeViewConversationId ? (
                conversationNode
              ) : (
                <div className="workspace-empty">
                  <div className="empty-state">
                    <TerminalSquare size={28} />
                    <span>{activeProjectId ? 'No panes open yet.' : 'Select a project to begin.'}</span>
                    <div className="empty-actions">
                      <button className="primary-action inline" onClick={newPane}>
                        <Plus size={14} /> Create terminal
                      </button>
                      {showChatControls ? (
                        <button className="ghost-sm" onClick={onNewChat}>
                          <MessageSquare size={14} /> New chat
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>
          {!rightPanelCollapsed ? (
            <>
              <div className="resize-handle" role="separator" aria-label="Resize panel" onPointerDown={startResize} />
              <RightPanel
                api={api}
                activeProjectId={activeProjectId}
                activeWorktreeId={activeWorktreeId}
                repoName={activeWorktree?.name ?? activeProject?.name}
                events={events}
                panel={rightPanel}
                onPanel={setRightPanel}
                activeFilePath={activeFilePath}
                activeDiffPath={activeDiffPath}
                activeDiffStaged={activeDiffStaged}
                onOpenFile={openFileInWorkspace}
                onOpenDiff={openDiffInWorkspace}
                onReviewChanges={openGitReview}
                onClearEvents={() => setEvents([])}
                onRefresh={refresh}
              />
            </>
          ) : null}
        </div>
        )}
      </section>
      <FeedbackHost />
    </main>
  );
}

export default App;

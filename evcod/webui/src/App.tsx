import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronLeft, ChevronRight, MessageSquare, PanelRightClose, PanelRightOpen, Plus, RefreshCw, TerminalSquare } from 'lucide-react';
import { CoreApi } from './api';
import { useAppStore } from './store';
import { cx } from './lib';
import { toast, toastError, FeedbackHost } from './feedback';
import { Sidebar } from './components/Sidebar';
import { WorkspaceStrip } from './components/WorkspaceStrip';
import { PaneTabs } from './components/PaneTabs';
import { TerminalView } from './components/TerminalView';
import { ConversationView } from './components/ConversationView';
import { RightPanel } from './components/RightPanel';
import type { Conversation, Project, RpcEvent, TerminalPane, Worktree, WorkspaceTab } from './types';

type Health = 'idle' | 'ok' | 'warn' | 'error';

function App() {
  const {
    connections,
    activeCoreId,
    activeProjectId,
    activePaneId,
    activeConversationId,
    mode,
    paneViews,
    railExpanded,
    rightPanel,
    rightPanelWidth,
    rightPanelCollapsed,
    setActiveCore,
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

  const activePaneView = activePaneId ? paneViews[activePaneId] : undefined;
  const activeMode = activePaneId ? activePaneView?.mode ?? mode : mode;
  const paneConversationId = activePaneId ? activePaneView?.conversationId : undefined;
  const activeViewConversationId = activePaneId ? paneConversationId : activeConversationId;
  const projectPanes = activeProjectId ? panes.filter((pane) => pane.projectId === activeProjectId) : panes;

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

      // Keep the active project valid even if it was deleted elsewhere.
      const projectId = projectList.some((project) => project.id === activeProjectId)
        ? activeProjectId
        : projectList[0]?.id;
      if (projectId !== activeProjectId) setActiveProject(projectId);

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
      const nextPaneId = activePaneId && projectPanes.some((pane) => pane.id === activePaneId) ? activePaneId : projectPanes[0]?.id;
      if (nextPaneId !== activePaneId) setActivePane(nextPaneId);

      for (const session of sessionList) {
        if (session.paneId && conversationList.some((conversation) => conversation.id === session.conversationId)) {
          setPaneConversation(session.paneId, session.conversationId);
        }
      }

      const nextPaneConversationId = nextPaneId ? useAppStore.getState().paneViews[nextPaneId]?.conversationId : undefined;
      if (nextPaneConversationId && conversationList.some((item) => item.id === nextPaneConversationId)) {
        setActiveConversation(nextPaneConversationId);
      } else if (!nextPaneId && activeConversationId && !conversationList.some((item) => item.id === activeConversationId)) {
        setActiveConversation(conversationList[0]?.id);
      }
    } catch (error) {
      setHealth('error');
      setStatus(error instanceof Error ? error.message : 'Connection failed');
    }
  }, [
    activeConversationId,
    activePaneId,
    activeProjectId,
    activeWorktreeId,
    api,
    setActiveConversation,
    setActivePane,
    setActiveProject,
    setPaneConversation,
  ]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Hold the latest event handler in a ref so the socket only reconnects when the
  // core endpoint/key actually changes — not on every project or pane switch.
  const seqRef = useRef(0);
  const onEventRef = useRef<(event: RpcEvent) => void>(() => {});
  onEventRef.current = (parsed) => {
    if (parsed.type !== 'event') return;
    seqRef.current += 1;
    const stamped = { ...parsed, seq: seqRef.current };
    setEvents((items) => [...items.slice(-200), stamped]);
    if (
      parsed.event === 'paneOwnershipChanged' ||
      parsed.event === 'turn.completed' ||
      parsed.event === 'agent.session.bound' ||
      parsed.event === 'agent.session.updated' ||
      parsed.event === 'agent.lock.changed'
    ) {
      void refresh();
    }
  };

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
      socket = new WebSocket(api.wsUrl());
      socket.onopen = () => {
        setStatus((current) => (current.startsWith('Connected') ? current : 'Connected · live'));
        setHealth('ok');
      };
      socket.onerror = () => setHealth('warn');
      socket.onmessage = (message) => {
        try {
          onEventRef.current(JSON.parse(message.data) as RpcEvent);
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
  }, [api]);

  const activeProject = projects.find((project) => project.id === activeProjectId);
  const activeWorktree = worktrees.find((worktree) => worktree.id === activeWorktreeId);
  const activePath = activeWorktree?.path ?? activeProject?.path ?? 'No project selected';

  const onWorktree = (id: string) => {
    setActiveWorktreeId(id);
    setActivePane(undefined);
  };

  const onActivateTab = (tab: WorkspaceTab) => {
    if (api) void api.updateWorkspaceTab(tab.id, { active: true }).then(refresh).catch((error) => toastError(error));
    if (tab.kind === 'vcs') setRightPanel('git');
    else if (tab.kind === 'editor') setRightPanel('files');
    else setMode('terminal');
  };

  const switchMode = (nextMode: 'terminal' | 'conversation') => {
    if (activePaneId) setPaneMode(activePaneId, nextMode);
    else setMode(nextMode);
  };

  async function openConversation(id: string) {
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
    if (!api) {
      toast('Connect a core first', 'error');
      return;
    }
    try {
      let paneId = activePaneId;
      if (!paneId) {
        const pane = await api.createPane(activeProjectId);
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
      const pane = await api.createPane(activeProjectId);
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
      events={events}
      onConversation={setActiveConversation}
      onPane={setActivePane}
      onPaneConversation={setPaneConversation}
      onPaneMode={setPaneMode}
      onRefresh={refresh}
    />
  );

  return (
    <main
      className={cx('samuxy-shell', railExpanded && 'rail-expanded', resizing && 'resizing', rightPanelCollapsed && 'panel-collapsed')}
      style={{ '--right-width': `${rightPanelWidth}px` } as CSSProperties}
    >
      <Sidebar
        railExpanded={railExpanded}
        api={api}
        activeCoreId={activeCoreId}
        activeProjectId={activeProjectId}
        activeConversationId={activeViewConversationId}
        projects={projects}
        conversations={conversations}
        onCore={setActiveCore}
        onToggleRail={() => setRailExpanded(!railExpanded)}
        onProject={(id) => {
          setActiveProject(id);
          setActiveWorktreeId(undefined);
        }}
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
            <strong>{activeProject?.name ?? 'evcod'}</strong>
            <span className="mode-label">{activeMode === 'terminal' ? 'Remote Terminal' : 'Conversation'}</span>
            <span className="title-path">{activePath}</span>
          </div>
          <div className="title-actions">
            <div className="mode-toggle">
              <button className={cx(activeMode === 'terminal' && 'selected')} onClick={() => switchMode('terminal')}>
                <TerminalSquare size={15} /> Terminal
              </button>
              <button className={cx(activeMode === 'conversation' && 'selected')} onClick={() => switchMode('conversation')}>
                <MessageSquare size={15} /> Chat
              </button>
            </div>
            <button className="ghost-icon" onClick={() => refresh()} title="Sync">
              <RefreshCw size={15} />
            </button>
            <button
              className="ghost-icon"
              onClick={() => setRightPanelCollapsed(!rightPanelCollapsed)}
              title={rightPanelCollapsed ? 'Show panel' : 'Hide panel'}
            >
              {rightPanelCollapsed ? <PanelRightOpen size={15} /> : <PanelRightClose size={15} />}
            </button>
          </div>
        </header>

        <WorkspaceStrip
          api={api}
          projectId={activeProjectId}
          projectPath={activeProject?.path}
          worktrees={worktrees}
          activeWorktreeId={activeWorktreeId}
          tabs={workspaceTabs}
          onWorktree={onWorktree}
          onActivateTab={onActivateTab}
          onRefresh={refresh}
        />

        <div className="statusline">
          <span className="status-text">
            <span className={cx('health-dot', health)} />
            {status}
          </span>
          <span className="status-meta">
            {activeWorktree?.branch ? <span className="status-branch">{activeWorktree.branch}</span> : null}
            <span>{activeCore?.alias ?? 'No core'}</span>
          </span>
        </div>

        <div className="content-row">
          <section className="workspace-area" aria-label="Workspace">
            <PaneTabs
              panes={projectPanes}
              activePaneId={activePaneId}
              paneViews={paneViews}
              globalMode={mode}
              onActivate={setActivePane}
              onSetMode={setPaneMode}
              onNew={newPane}
              onClose={closePane}
              onClear={() => terminalClearRef.current?.()}
            />
            <div className="workspace-body">
              {activePaneId ? (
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
                ) : (
                  conversationNode
                )
              ) : activeViewConversationId ? (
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
                      <button className="ghost-sm" onClick={onNewChat}>
                        <MessageSquare size={14} /> New chat
                      </button>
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
                events={events}
                panel={rightPanel}
                onPanel={setRightPanel}
                onClearEvents={() => setEvents([])}
                onRefresh={refresh}
              />
            </>
          ) : null}
        </div>
      </section>
      <FeedbackHost />
    </main>
  );
}

export default App;

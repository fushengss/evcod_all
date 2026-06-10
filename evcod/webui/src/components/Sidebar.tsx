import { useEffect, useState } from 'react';
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Folder,
  GitBranch,
  KeyRound,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Plus,
  Server,
  Settings,
  TerminalSquare,
  Trash2,
} from 'lucide-react';
import { CoreApi } from '../api';
import { useAppStore } from '../store';
import { cx, formatDateTime } from '../lib';
import { confirmDialog, toast, toastError } from '../feedback';
import type { Conversation, Project, Worktree } from '../types';
import { DirectoryPicker } from './DirectoryPicker';

type SideSection = 'hostConnection' | 'addProject' | 'sessions';

export function Sidebar(props: {
  railExpanded: boolean;
  api?: CoreApi;
  activeCoreId?: string;
  activeProjectId?: string;
  activeWorktreeId?: string;
  activeConversationId?: string;
  projects: Project[];
  worktrees: Worktree[];
  conversations: Conversation[];
  showChatControls: boolean;
  onCore: (id: string) => void;
  onSettings: () => void;
  onToggleRail: () => void;
  onProject: (id?: string) => void;
  onWorktree: (id: string) => void;
  onConversation: (id: string) => void;
  onNewChat: () => void;
  onDeleteProject: (id: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const { connections, addConnection, removeConnection, updateConnection } = useAppStore();
  const activeCore = connections.find((core) => core.id === props.activeCoreId) ?? connections[0];
  const [alias, setAlias] = useState(activeCore?.alias ?? '');
  const [endpoint, setEndpoint] = useState(activeCore?.endpoint ?? 'http://127.0.0.1:10065');
  const [apiKey, setApiKey] = useState(activeCore?.apiKey ?? '');
  const [projectPath, setProjectPath] = useState('');
  const [projectName, setProjectName] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState<Record<SideSection, boolean>>({
    hostConnection: true,
    addProject: true,
    sessions: true,
  });

  useEffect(() => {
    setAlias(activeCore?.alias ?? '');
    setEndpoint(activeCore?.endpoint ?? 'http://127.0.0.1:10065');
    setApiKey(activeCore?.apiKey ?? '');
  }, [activeCore]);

  async function addProjectClick() {
    if (!props.api) {
      toast('Connect a core first', 'error', 'Add an endpoint and API key, then Save.');
      return;
    }
    if (!projectPath.trim()) {
      toast('Pick a folder', 'info', 'Use Browse to choose a folder on the core machine.');
      return;
    }
    setBusy(true);
    try {
      const name = projectName.trim() || projectPath.split(/[\\/]/).filter(Boolean).pop() || 'Project';
      const project = await props.api.addProject(name, projectPath.trim());
      setProjectName('');
      setProjectPath('');
      await props.onRefresh();
      props.onProject(project.id);
      toast('Project added', 'success', project.name);
    } catch (error) {
      toastError(error, 'Could not add project');
    } finally {
      setBusy(false);
    }
  }

  async function testConnection() {
    if (!endpoint.trim() || !apiKey.trim()) {
      toast('Endpoint and API key required', 'error');
      return;
    }
    setTesting(true);
    try {
      const probe = new CoreApi({ id: 'probe', alias, endpoint: endpoint.trim(), apiKey: apiKey.trim() });
      const info = await probe.system();
      toast('Core reachable', 'success', `${String(info.name ?? 'core')} · protocol ${String(info.protocolVersion ?? 1)}`);
    } catch (error) {
      toastError(error, 'Connection failed');
    } finally {
      setTesting(false);
    }
  }

  async function deleteProject(project: Project) {
    const ok = await confirmDialog({
      title: 'Remove project?',
      message: `“${project.name}” will be removed from evcod. Files on disk are not touched.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    props.onDeleteProject(project.id);
  }

  function toggleSection(section: SideSection) {
    setCollapsedSections((current) => ({ ...current, [section]: !current[section] }));
  }

  function sectionOpen(section: SideSection) {
    return !collapsedSections[section];
  }

  return (
    <aside className="project-rail" data-expanded={props.railExpanded} aria-label="Project rail">
      <div className="traffic-space">
        <span className="traffic-dot close" />
        <span className="traffic-dot minimize" />
        <span className="traffic-dot zoom" />
        <span className="brand-mark">evcod</span>
      </div>
      <button
        className="rail-button toggle"
        aria-label="Toggle sidebar"
        aria-expanded={props.railExpanded}
        onClick={props.onToggleRail}
      >
        {props.railExpanded ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
        <span className="rail-label">Collapse</span>
      </button>

      <div className="project-stack host-tree">
        {connections.map((core) => {
          const coreActive = core.id === props.activeCoreId;
          return (
            <div className={cx('host-tree-group', coreActive && 'active')} key={core.id}>
              <button
                className={cx('project-token host-token', coreActive && !props.activeProjectId && 'active')}
                title={core.endpoint}
                onClick={() => props.onCore(core.id)}
              >
                <Server size={15} />
                <span className="rail-label token-text">
                  <span className="token-title">{core.alias}</span>
                  <small>{core.endpoint.replace(/^https?:\/\//, '')}</small>
                </span>
              </button>

              {props.railExpanded && coreActive ? (
                <div className="tree-children">
                  {props.projects.map((project) => (
                    <div className={cx('project-token-wrap tree-project', project.id === props.activeProjectId && 'active')} key={project.id}>
                      <button
                        className={cx('project-token', project.id === props.activeProjectId && 'active')}
                        title={project.path}
                        onClick={() => props.onProject(project.id)}
                      >
                        <span className="project-token-letter">{project.name.slice(0, 1).toUpperCase()}</span>
                        <span className="rail-label token-text">
                          <span className="token-title">{project.name}</span>
                          <small>{project.path}</small>
                        </span>
                      </button>
                      {props.railExpanded ? (
                        <button className="token-trash" aria-label={`Remove ${project.name}`} onClick={() => deleteProject(project)}>
                          <Trash2 size={13} />
                        </button>
                      ) : null}
                      {project.id === props.activeProjectId ? (
                        <div className="worktree-children">
                          {props.worktrees.map((worktree) => (
                            <button
                              className={cx('worktree-token', worktree.id === props.activeWorktreeId && 'active')}
                              key={worktree.id}
                              title={worktree.path}
                              onClick={() => props.onWorktree(worktree.id)}
                            >
                              <GitBranch size={13} />
                              <span className="rail-label token-text">
                                <span className="token-title">{worktree.name}</span>
                                <small>{worktree.branch ?? worktree.path}</small>
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                  <button className="project-token add" onClick={addProjectClick} title="Add the project from the fields below">
                    <Plus size={15} />
                    <span className="rail-label">Add project</span>
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {props.railExpanded ? (
        <div className="rail-details">
          <section className="side-section">
            <div className="side-heading collapsible-heading">
              <button
                className="side-heading-toggle"
                onClick={() => toggleSection('hostConnection')}
                aria-expanded={sectionOpen('hostConnection')}
              >
                {sectionOpen('hostConnection') ? (
                  <ChevronDown className="collapse-caret" size={13} />
                ) : (
                  <ChevronRight className="collapse-caret" size={13} />
                )}
                <Server size={14} /> Host connection
              </button>
            </div>
            {sectionOpen('hostConnection') ? (
              <div className="form-grid">
                <input value={alias} onChange={(event) => setAlias(event.target.value)} placeholder="Alias" />
                <input value={endpoint} onChange={(event) => setEndpoint(event.target.value)} placeholder="http://127.0.0.1:10065" />
                <input value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="API key" type="password" />
                <div className="button-row four">
                  <button onClick={testConnection} disabled={testing} title="Test connection">
                    <Plug size={14} /> {testing ? 'Testing' : 'Test'}
                  </button>
                  <button onClick={() => activeCore && updateConnection(activeCore.id, { alias, endpoint, apiKey })} title="Save to active core">
                    <KeyRound size={14} /> Save
                  </button>
                  <button onClick={() => addConnection({ alias: alias || 'Core', endpoint, apiKey })} title="Add as new core">
                    <Plus size={14} /> Add
                  </button>
                  {activeCore && connections.length > 1 ? (
                    <button className="danger" onClick={() => removeConnection(activeCore.id)} title="Remove core">
                      <Trash2 size={14} />
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </section>

          <section className="side-section">
            <div className="side-heading collapsible-heading">
              <button
                className="side-heading-toggle"
                onClick={() => toggleSection('addProject')}
                aria-expanded={sectionOpen('addProject')}
              >
                {sectionOpen('addProject') ? (
                  <ChevronDown className="collapse-caret" size={13} />
                ) : (
                  <ChevronRight className="collapse-caret" size={13} />
                )}
                <Folder size={14} /> Add project
              </button>
            </div>
            {sectionOpen('addProject') ? (
              <div className="form-grid">
                <input value={projectName} onChange={(event) => setProjectName(event.target.value)} placeholder="Project name" />
                <div className="path-picker-row">
                  <input value={projectPath} onChange={(event) => setProjectPath(event.target.value)} placeholder="C:\\path\\to\\workspace" />
                  <button onClick={() => setPickerOpen(true)}>
                    <Folder size={14} /> Browse
                  </button>
                </div>
                <button className="primary-action" onClick={addProjectClick} disabled={busy}>
                  <Plus size={14} /> Add project
                </button>
              </div>
            ) : null}
          </section>

          {props.showChatControls ? (
            <section className="side-section">
              <div className="side-heading collapsible-heading">
                <button
                  className="side-heading-toggle"
                  onClick={() => toggleSection('sessions')}
                  aria-expanded={sectionOpen('sessions')}
                >
                  {sectionOpen('sessions') ? (
                    <ChevronDown className="collapse-caret" size={13} />
                  ) : (
                    <ChevronRight className="collapse-caret" size={13} />
                  )}
                  <MessageSquare size={14} /> Sessions
                </button>
                <button className="heading-action" onClick={props.onNewChat} title="New conversation">
                  <Plus size={13} />
                </button>
              </div>
              {sectionOpen('sessions') ? (
                <div className="stack">
                  {props.conversations.length === 0 ? <p className="muted tiny">No conversations yet.</p> : null}
                  {[...props.conversations]
                    .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
                    .slice(0, 10)
                    .map((conversation) => (
                      <button
                        className={cx('list-row', conversation.id === props.activeConversationId && 'active')}
                        key={conversation.id}
                        onClick={() => props.onConversation(conversation.id)}
                      >
                        <span>{conversation.title}</span>
                        <small>{formatDateTime(conversation.updatedAt)}</small>
                      </button>
                    ))}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}

      <div className="rail-footer">
        <button className="rail-button" title="Terminal" onClick={() => useAppStore.getState().setMode('terminal')}>
          <TerminalSquare size={16} />
          <span className="rail-label">Terminal</span>
        </button>
        {props.showChatControls ? (
          <button className="rail-button" title="Chat" onClick={() => useAppStore.getState().setMode('conversation')}>
            <Bot size={16} />
            <span className="rail-label">Chat</span>
          </button>
        ) : null}
        <button className="rail-button" title="Settings" onClick={props.onSettings}>
          <Settings size={16} />
          <span className="rail-label">Settings</span>
        </button>
      </div>
      {pickerOpen ? (
        <DirectoryPicker
          api={props.api}
          initialPath={projectPath}
          onCancel={() => setPickerOpen(false)}
          onSelect={(path) => {
            setProjectPath(path);
            setProjectName((current) => current || path.split(/[\\/]/).filter(Boolean).pop() || 'Project');
            setPickerOpen(false);
          }}
        />
      ) : null}
    </aside>
  );
}

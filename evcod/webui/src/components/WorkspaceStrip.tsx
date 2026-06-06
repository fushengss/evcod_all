import { useState } from 'react';
import { Code2, GitBranch, Pin, PinOff, Plus, RefreshCw, TerminalSquare, X } from 'lucide-react';
import { CoreApi } from '../api';
import { cx } from '../lib';
import { confirmDialog, toast, toastError } from '../feedback';
import type { Worktree, WorkspaceTab } from '../types';

export function WorkspaceStrip(props: {
  api?: CoreApi;
  projectId?: string;
  projectPath?: string;
  worktrees: Worktree[];
  activeWorktreeId?: string;
  tabs: WorkspaceTab[];
  onWorktree: (id: string) => void;
  onActivateTab: (tab: WorkspaceTab) => void;
  onRefresh: () => Promise<void>;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [branch, setBranch] = useState('');
  const [path, setPath] = useState('');
  const [createBranch, setCreateBranch] = useState(true);
  const [busy, setBusy] = useState(false);

  async function openTab(kind: string) {
    if (!props.api || !props.projectId) return;
    const title = kind === 'vcs' ? 'Source Control' : kind === 'editor' ? 'Editor' : 'Terminal';
    try {
      await props.api.createWorkspaceTab(props.projectId, kind, title, undefined, props.activeWorktreeId);
      await props.onRefresh();
    } catch (error) {
      toastError(error, 'Could not open tab');
    }
  }

  async function closeTab(tab: WorkspaceTab) {
    if (!props.api) return;
    try {
      await props.api.deleteWorkspaceTab(tab.id);
      await props.onRefresh();
    } catch (error) {
      toastError(error, 'Could not close tab');
    }
  }

  async function togglePin(tab: WorkspaceTab) {
    if (!props.api) return;
    try {
      await props.api.updateWorkspaceTab(tab.id, { pinned: !tab.pinned });
      await props.onRefresh();
    } catch (error) {
      toastError(error, 'Could not update tab');
    }
  }

  async function refreshWorktrees() {
    if (!props.api || !props.projectId) return;
    try {
      await props.api.refreshWorktrees(props.projectId);
      await props.onRefresh();
      toast('Worktrees refreshed', 'success');
    } catch (error) {
      toastError(error, 'Could not refresh worktrees');
    }
  }

  async function removeWorktree(worktree: Worktree) {
    if (!props.api) return;
    const ok = await confirmDialog({
      title: 'Remove worktree?',
      message: `Remove “${worktree.name}”${worktree.managedByEvcod ? ' and its git worktree' : ''}?`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await props.api.removeWorktree(worktree.id);
      if (props.activeWorktreeId === worktree.id) {
        const fallback = props.worktrees.find((item) => item.id !== worktree.id && item.isPrimary);
        if (fallback) props.onWorktree(fallback.id);
      }
      await props.onRefresh();
      toast('Worktree removed', 'success');
    } catch (error) {
      toastError(error, 'Could not remove worktree');
    }
  }

  async function submitCreate() {
    if (!props.api || !props.projectId) return;
    if (!name.trim() || !branch.trim() || !path.trim()) {
      toast('Name, branch and path are required', 'info');
      return;
    }
    setBusy(true);
    try {
      const worktree = await props.api.createWorktree({
        projectId: props.projectId,
        name: name.trim(),
        path: path.trim(),
        branch: branch.trim(),
        createBranch,
      });
      setCreating(false);
      setName('');
      setBranch('');
      setPath('');
      await props.onRefresh();
      props.onWorktree(worktree.id);
      toast('Worktree created', 'success', worktree.name);
    } catch (error) {
      toastError(error, 'Could not create worktree');
    } finally {
      setBusy(false);
    }
  }

  const kindIcon = (kind: string) =>
    kind === 'vcs' ? <GitBranch size={13} /> : kind === 'editor' ? <Code2 size={13} /> : <TerminalSquare size={13} />;

  return (
    <div className="workspace-strip">
      <div className="worktree-pills">
        {props.worktrees.map((worktree) => (
          <div className={cx('worktree-pill', worktree.id === props.activeWorktreeId && 'selected')} key={worktree.id}>
            <button className="worktree-main" onClick={() => props.onWorktree(worktree.id)} title={worktree.path}>
              <GitBranch size={13} />
              <span className="worktree-name">{worktree.name}</span>
              {worktree.branch ? <small>{worktree.branch}</small> : null}
            </button>
            {worktree.canBeRemoved && !worktree.isPrimary ? (
              <button className="worktree-x" aria-label={`Remove ${worktree.name}`} onClick={() => removeWorktree(worktree)}>
                <X size={12} />
              </button>
            ) : null}
          </div>
        ))}
        <button className="strip-ghost" onClick={() => setCreating((value) => !value)} disabled={!props.projectId} title="New worktree">
          <Plus size={13} /> Worktree
        </button>
        <button className="strip-ghost" onClick={refreshWorktrees} disabled={!props.projectId} title="Rescan git worktrees">
          <RefreshCw size={13} />
        </button>
      </div>

      <div className="workspace-tabs">
        {props.tabs.map((tab) => (
          <div className={cx('ws-tab', tab.active && 'selected', tab.pinned && 'pinned')} key={tab.id}>
            <button className="ws-tab-main" onClick={() => props.onActivateTab(tab)} title={tab.title}>
              {kindIcon(tab.kind)}
              <span>{tab.title}</span>
            </button>
            <button className="ws-tab-pin" aria-label={tab.pinned ? 'Unpin tab' : 'Pin tab'} onClick={() => togglePin(tab)}>
              {tab.pinned ? <PinOff size={11} /> : <Pin size={11} />}
            </button>
            {!tab.pinned ? (
              <button className="ws-tab-x" aria-label="Close tab" onClick={() => closeTab(tab)}>
                <X size={11} />
              </button>
            ) : null}
          </div>
        ))}
        <button className="strip-ghost" onClick={() => openTab('terminal')} disabled={!props.projectId}>
          <Plus size={13} /> Tab
        </button>
        <button className="strip-ghost" onClick={() => openTab('vcs')} disabled={!props.projectId}>
          <GitBranch size={13} /> Git
        </button>
      </div>

      {creating ? (
        <div className="worktree-create" role="dialog" aria-label="Create worktree">
          <div className="worktree-create-grid">
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Worktree name" />
            <input value={branch} onChange={(event) => setBranch(event.target.value)} placeholder="Branch name" />
            <input value={path} onChange={(event) => setPath(event.target.value)} placeholder="Absolute path for the new worktree" />
            <label className="checkbox-row">
              <input type="checkbox" checked={createBranch} onChange={(event) => setCreateBranch(event.target.checked)} />
              Create new branch
            </label>
            <div className="picker-buttons">
              <button onClick={() => setCreating(false)}>Cancel</button>
              <button className="primary-action" onClick={submitCreate} disabled={busy}>
                Create worktree
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

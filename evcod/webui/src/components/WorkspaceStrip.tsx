import { useState } from 'react';
import { GitBranch, Plus, RefreshCw, X } from 'lucide-react';
import { CoreApi } from '../api';
import { cx } from '../lib';
import { confirmDialog, toast, toastError } from '../feedback';
import type { Worktree } from '../types';

export function WorkspaceStrip(props: {
  api?: CoreApi;
  projectId?: string;
  projectPath?: string;
  worktrees: Worktree[];
  activeWorktreeId?: string;
  onWorktree: (id: string) => void;
  onOpenGit: () => void;
  onRefresh: () => Promise<void>;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [branch, setBranch] = useState('');
  const [path, setPath] = useState('');
  const [createBranch, setCreateBranch] = useState(true);
  const [busy, setBusy] = useState(false);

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
        <button className="strip-ghost" onClick={props.onOpenGit} disabled={!props.projectId}>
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

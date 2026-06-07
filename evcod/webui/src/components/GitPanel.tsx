import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  ChevronUp,
  Columns2,
  GitBranch,
  Hash,
  History,
  Minus,
  Pilcrow,
  Plus,
  RefreshCw,
  Rows3,
  Undo2,
} from 'lucide-react';
import { CoreApi } from '../api';
import { cx, gitStatusMeta } from '../lib';
import { confirmDialog, toast, toastError } from '../feedback';
import type { GitBranch as GitBranchT, GitCommit, GitDiffContent, GitFileStatus, GitStashEntry, GitStatus } from '../types';
import { MonacoDiffViewer, type MonacoDiffHandle } from './MonacoEditors';

type SubTab = 'changes' | 'history' | 'stash';

export function GitPanel(props: { api?: CoreApi; activeProjectId?: string; activeWorktreeId?: string; onRefresh: () => Promise<void> }) {
  const [status, setStatus] = useState<GitStatus>();
  const [branches, setBranches] = useState<GitBranchT[]>([]);
  const [commits, setCommits] = useState<GitCommit[]>();
  const [stashes, setStashes] = useState<GitStashEntry[]>();
  const [selected, setSelected] = useState<GitFileStatus>();
  const [diffContent, setDiffContent] = useState<GitDiffContent>();
  const [diffLoading, setDiffLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [tab, setTab] = useState<SubTab>('changes');
  const [branchMenu, setBranchMenu] = useState(false);
  const [newBranch, setNewBranch] = useState('');
  const [busy, setBusy] = useState(false);
  const [sideBySide, setSideBySide] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth > 900));
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const diffRef = useRef<MonacoDiffHandle>(null);

  const { api, activeProjectId, activeWorktreeId } = props;

  const refreshGit = useCallback(async () => {
    if (!api || !activeProjectId) {
      setStatus(undefined);
      return;
    }
    try {
      setError('');
      const [nextStatus, nextBranches] = await Promise.all([
        api.gitStatus(activeProjectId, activeWorktreeId),
        api.gitBranches(activeProjectId, activeWorktreeId).catch(() => []),
      ]);
      setStatus(nextStatus);
      setBranches(nextBranches);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Git status failed');
      setStatus(undefined);
    }
  }, [api, activeProjectId, activeWorktreeId]);

  useEffect(() => {
    setSelected(undefined);
    setDiffContent(undefined);
    setCommits(undefined);
    setStashes(undefined);
    void refreshGit();
  }, [refreshGit]);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 900px)');
    const sync = () => {
      if (media.matches) setSideBySide(false);
    };
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (tab === 'history' && !commits && api && activeProjectId) {
      api.gitLog(activeProjectId, activeWorktreeId).then(setCommits).catch((error) => toastError(error, 'Could not load history'));
    }
    if (tab === 'stash' && !stashes && api && activeProjectId) {
      api.gitStashList(activeProjectId, activeWorktreeId).then(setStashes).catch((error) => toastError(error, 'Could not load stashes'));
    }
  }, [tab, commits, stashes, api, activeProjectId, activeWorktreeId]);

  // Wrap a git mutation: run, surface errors, then refresh the affected views.
  async function run(label: string, fn: () => Promise<unknown>, options: { history?: boolean; stash?: boolean } = {}) {
    if (!api || !activeProjectId) return;
    setBusy(true);
    try {
      await fn();
      await refreshGit();
      if (options.history) setCommits(await api.gitLog(activeProjectId, activeWorktreeId).catch(() => []));
      if (options.stash) setStashes(await api.gitStashList(activeProjectId, activeWorktreeId).catch(() => []));
      await props.onRefresh();
      if (label) toast(label, 'success');
    } catch (error) {
      toastError(error, `${label || 'Git operation'} failed`);
    } finally {
      setBusy(false);
    }
  }

  async function selectFile(file: GitFileStatus) {
    if (!api || !activeProjectId) return;
    setSelected(file);
    setDiffContent(undefined);
    setDiffLoading(true);
    try {
      const result = await api.gitDiffContent(activeProjectId, file.path, file.staged, activeWorktreeId);
      setDiffContent(result);
    } catch (error) {
      setDiffContent(undefined);
      toastError(error, 'Could not load diff');
    } finally {
      setDiffLoading(false);
    }
  }

  async function commit() {
    if (!message.trim()) {
      toast('Enter a commit message', 'info');
      return;
    }
    const text = message.trim();
    await run('Committed', async () => {
      await api!.gitCommit(activeProjectId!, text, false, activeWorktreeId);
      setMessage('');
    }, { history: true });
  }

  async function discard(file: GitFileStatus) {
    const ok = await confirmDialog({
      title: 'Discard changes?',
      message: `Local changes to "${file.path}" will be lost.`,
      confirmLabel: 'Discard',
      danger: true,
    });
    if (!ok) return;
    await run('Changes discarded', () => api!.gitDiscard(activeProjectId!, [file.path], activeWorktreeId));
    if (selected?.path === file.path) {
      setSelected(undefined);
      setDiffContent(undefined);
    }
  }

  async function checkout(branch: string) {
    setBranchMenu(false);
    if (status?.branch === branch) return;
    setSelected(undefined);
    setDiffContent(undefined);
    await run(`Switched to ${branch}`, () => api!.gitCheckout(activeProjectId!, branch, false, activeWorktreeId), { history: true });
  }

  async function createBranch() {
    if (!newBranch.trim()) return;
    const name = newBranch.trim();
    setNewBranch('');
    setBranchMenu(false);
    await run(`Created ${name}`, () => api!.gitCreateBranch(activeProjectId!, name, undefined, activeWorktreeId), { history: true });
  }

  const files = status?.files ?? [];
  const stagedFiles = useMemo(() => files.filter((file) => file.staged), [files]);
  const unstagedFiles = useMemo(() => files.filter((file) => !file.staged), [files]);
  const stagedCount = stagedFiles.length;
  const hasChanges = files.length > 0;

  function renderChangeSection(title: string, items: GitFileStatus[]) {
    return (
      <div className="change-section">
        <div className="change-section-head">
          <span>{title}</span>
          <em>{items.length}</em>
        </div>
        {items.length === 0 ? <p className="muted tiny pad">No files.</p> : null}
        {items.map((file) => {
          const meta = gitStatusMeta(file.status);
          return (
            <div
              className={cx('change-row', selected?.path === file.path && selected?.staged === file.staged && 'active')}
              key={`${file.path}-${file.staged}-${file.index}-${file.worktree}`}
              onClick={() => selectFile(file)}
            >
              <span className={cx('git-badge', meta.tone)}>{meta.label}</span>
              <span className="change-path" title={file.path}>{file.path}</span>
              <span className="change-actions">
                <button
                  className="icon-btn xs"
                  title={file.staged ? 'Unstage' : 'Stage'}
                  onClick={(event) => {
                    event.stopPropagation();
                    void run(file.staged ? 'Unstaged' : 'Staged', () => (
                      file.staged
                        ? api!.gitUnstage(activeProjectId!, [file.path], activeWorktreeId)
                        : api!.gitStage(activeProjectId!, [file.path], activeWorktreeId)
                    ));
                  }}
                >
                  {file.staged ? <Minus size={12} /> : <Plus size={12} />}
                </button>
                {!file.staged ? (
                  <button className="icon-btn xs danger" aria-label="Discard" title="Discard" onClick={(event) => { event.stopPropagation(); void discard(file); }}>
                    <Undo2 size={12} />
                  </button>
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
    );
  }

  if (!activeProjectId) {
    return (
      <section className="panel fill">
        <div className="empty-state">
          <GitBranch size={26} />
          <span>Select a project to see source control.</span>
        </div>
      </section>
    );
  }

  return (
    <section className="panel git-panel">
      <div className="panel-toolbar">
        <div className="branch-control">
          <button className="branch-button" onClick={() => setBranchMenu((value) => !value)} disabled={!status}>
            <GitBranch size={14} />
            <span className="branch-name">{status?.branch ?? 'no branch'}</span>
            <ChevronDown size={13} />
          </button>
          {branchMenu ? (
            <div className="branch-menu" role="menu">
              <div className="branch-list">
                {branches.map((branch) => (
                  <button className={cx('branch-item', branch.current && 'current')} key={branch.name} onClick={() => checkout(branch.name)}>
                    {branch.current ? <Check size={13} /> : <span className="branch-spacer" />}
                    {branch.name}
                  </button>
                ))}
                {branches.length === 0 ? <p className="muted tiny pad">No branches yet.</p> : null}
              </div>
              <div className="mini-form branch-create">
                <input value={newBranch} onChange={(event) => setNewBranch(event.target.value)} placeholder="new-branch"
                  onKeyDown={(event) => event.key === 'Enter' && createBranch()} spellCheck={false} />
                <button className="icon-btn" onClick={createBranch} title="Create & switch">
                  <Plus size={14} />
                </button>
              </div>
            </div>
          ) : null}
        </div>
        <div className="toolbar-actions">
          {status ? (
            <span className="track-counts" title="ahead / behind upstream">
              <ArrowUpFromLine size={11} />{status.ahead}
              <ArrowDownToLine size={11} />{status.behind}
            </span>
          ) : null}
          <button className="icon-btn" onClick={refreshGit} title="Refresh"><RefreshCw size={14} /></button>
        </div>
      </div>

      <div className="git-actions">
        <button onClick={() => run('Pulled', () => api!.gitPull(activeProjectId!, activeWorktreeId), { history: true })} disabled={busy}>
          <ArrowDownToLine size={13} /> Pull
        </button>
        <button onClick={() => run('Pushed', () => api!.gitPush(activeProjectId!, activeWorktreeId))} disabled={busy}>
          <ArrowUpFromLine size={13} /> Push
        </button>
        <button onClick={() => run('Stashed', () => api!.gitStashPush(activeProjectId!, undefined, activeWorktreeId), { stash: true })} disabled={busy || !hasChanges}>
          <Archive size={13} /> Stash
        </button>
      </div>

      {error ? <div className="error-box">{error}</div> : null}

      <div className="sub-tabs">
        <button className={cx(tab === 'changes' && 'selected')} onClick={() => setTab('changes')}>Changes {hasChanges ? <em>{files.length}</em> : null}</button>
        <button className={cx(tab === 'history' && 'selected')} onClick={() => setTab('history')}>History</button>
        <button className={cx(tab === 'stash' && 'selected')} onClick={() => setTab('stash')}>Stash</button>
      </div>

      {tab === 'changes' ? (
        <div className="git-changes">
          <div className="commit-box">
            <textarea value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Commit message"
              onKeyDown={(event) => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') void commit(); }} />
            <div className="commit-actions">
              <button className="ghost-sm" disabled={!hasChanges || busy}
                onClick={() => run('Staged all', () => api!.gitStage(activeProjectId!, unstagedFiles.map((file) => file.path), activeWorktreeId))}>
                Stage all
              </button>
              {stagedCount > 0 ? (
                <button className="ghost-sm" disabled={busy}
                  onClick={() => run('Unstaged all', () => api!.gitUnstage(activeProjectId!, stagedFiles.map((file) => file.path), activeWorktreeId))}>
                  Unstage all
                </button>
              ) : null}
              <button className="primary-action inline" onClick={commit} disabled={busy || !message.trim()}>
                <Check size={13} /> Commit{stagedCount > 0 ? ` (${stagedCount})` : ''}
              </button>
            </div>
          </div>

          <div className="file-list">
            {files.length === 0 ? (
              <div className="empty-state small">
                <Check size={20} />
                <span>Working tree clean</span>
              </div>
            ) : null}
            {stagedFiles.length > 0 ? renderChangeSection('Staged Changes', stagedFiles) : null}
            {unstagedFiles.length > 0 ? renderChangeSection('Changes', unstagedFiles) : null}
          </div>

          {selected ? (
            <div className="diff-wrap">
              <div className="diff-head">
                <span className="diff-title" title={selected.path}>{selected.path}</span>
                <span className="diff-actions">
                  <button className={cx('icon-btn xs', sideBySide && 'active')} title="Side-by-side diff" onClick={() => setSideBySide(true)}>
                    <Columns2 size={12} />
                  </button>
                  <button className={cx('icon-btn xs', !sideBySide && 'active')} title="Inline diff" onClick={() => setSideBySide(false)}>
                    <Rows3 size={12} />
                  </button>
                  <button className={cx('icon-btn xs', ignoreWhitespace && 'active')} title="Ignore whitespace" onClick={() => setIgnoreWhitespace((value) => !value)}>
                    <Pilcrow size={12} />
                  </button>
                  <button className="icon-btn xs" title="Previous change" onClick={() => diffRef.current?.previousChange()}>
                    <ChevronUp size={12} />
                  </button>
                  <button className="icon-btn xs" title="Next change" onClick={() => diffRef.current?.nextChange()}>
                    <ChevronDown size={12} />
                  </button>
                </span>
              </div>
              {diffLoading ? (
                <div className="diff-empty muted">Loading diff...</div>
              ) : diffContent && !diffContent.unsupported ? (
                <MonacoDiffViewer
                  ref={diffRef}
                  original={diffContent.original}
                  modified={diffContent.modified}
                  originalLabel={diffContent.originalLabel}
                  modifiedLabel={diffContent.modifiedLabel}
                  language={diffContent.language}
                  sideBySide={sideBySide}
                  ignoreWhitespace={ignoreWhitespace}
                />
              ) : diffContent?.diff ? (
                <pre className="diff-view">{diffContent.diff}</pre>
              ) : (
                <div className="diff-empty muted">No diff output.</div>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === 'history' ? (
        <div className="commit-list">
          {!commits ? <p className="muted tiny pad">Loading…</p> : null}
          {commits && commits.length === 0 ? (
            <div className="empty-state small"><History size={20} /><span>No commits yet.</span></div>
          ) : null}
          {commits?.map((commit) => (
            <div className="commit-row" key={commit.hash} title={`${commit.hash}\n${commit.author} <${commit.email}>`}>
              <span className="commit-hash"><Hash size={11} />{commit.shortHash}</span>
              <span className="commit-subject">{commit.subject}</span>
              <span className="commit-meta">{commit.author} · {commit.relativeDate}</span>
            </div>
          ))}
        </div>
      ) : null}

      {tab === 'stash' ? (
        <div className="stash-list">
          {!stashes ? <p className="muted tiny pad">Loading…</p> : null}
          {stashes && stashes.length === 0 ? (
            <div className="empty-state small"><Archive size={20} /><span>No stashes.</span></div>
          ) : null}
          {stashes?.map((entry) => (
            <div className="stash-row" key={entry.reference}>
              <span className="stash-ref">{entry.reference}</span>
              <span className="stash-msg" title={entry.message}>{entry.message}</span>
              <button className="ghost-sm" disabled={busy}
                onClick={() => run('Stash applied', () => api!.gitStashApply(activeProjectId!, entry.reference, true, activeWorktreeId), { stash: true })}>
                Pop
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

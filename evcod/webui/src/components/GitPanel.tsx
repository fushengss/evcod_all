import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  GitBranch,
  GitCompareArrows,
  Hash,
  History,
  Minus,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Sparkles,
  Undo2,
} from 'lucide-react';
import { CoreApi } from '../api';
import { cx, gitStatusMeta } from '../lib';
import { confirmDialog, toast, toastError } from '../feedback';
import type { GitBranch as GitBranchT, GitCommit, GitFileStatus, GitStashEntry, GitStatus } from '../types';

type SubTab = 'changes' | 'history' | 'stash';
type GraphLane = { id: string; color: string };
type GraphRowModel = {
  commit: GitCommit;
  input: GraphLane[];
  output: GraphLane[];
  nodeIndex: number;
  nodeColor: string;
  kind: 'head' | 'node' | 'merge';
};

const graphColors = ['#ffb000', '#dc267f', '#994f00', '#40b0a6', '#b66dff'];
const laneWidth = 11;
const laneHeight = 22;

function filename(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function dirname(path: string) {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index);
}

function nextGraphColor(index: number) {
  return graphColors[index % graphColors.length];
}

function buildCommitGraph(commits: GitCommit[]): GraphRowModel[] {
  const rows: GraphRowModel[] = [];
  let lanes: GraphLane[] = [];
  let colorIndex = 0;

  for (let index = 0; index < commits.length; index += 1) {
    const commit = commits[index];
    const parents = commit.parents ?? [];
    const input = lanes.map((lane) => ({ ...lane }));
    let nodeIndex = input.findIndex((lane) => lane.id === commit.hash);
    if (nodeIndex === -1) nodeIndex = input.length;

    const inheritedColor = input[nodeIndex]?.color ?? nextGraphColor(colorIndex++);
    const output: GraphLane[] = [];
    let firstParentAdded = false;

    for (const lane of input) {
      if (lane.id === commit.hash) {
        if (parents.length > 0) {
          output.push({ id: parents[0], color: inheritedColor });
          firstParentAdded = true;
        }
      } else {
        output.push(lane);
      }
    }

    if (!firstParentAdded && parents.length > 0) {
      output.splice(Math.min(nodeIndex, output.length), 0, { id: parents[0], color: inheritedColor });
    }

    for (let parentIndex = 1; parentIndex < parents.length; parentIndex += 1) {
      const parent = parents[parentIndex];
      if (!output.some((lane) => lane.id === parent)) {
        output.push({ id: parent, color: nextGraphColor(colorIndex++) });
      }
    }

    const nodeColor = output[nodeIndex]?.color ?? input[nodeIndex]?.color ?? inheritedColor;
    rows.push({
      commit,
      input,
      output,
      nodeIndex,
      nodeColor,
      kind: index === 0 ? 'head' : parents.length > 1 ? 'merge' : 'node',
    });
    lanes = output;
  }

  return rows;
}

function laneCenter(index: number) {
  return laneWidth * (index + 1);
}

function CommitGraphSvg(props: { row: GraphRowModel }) {
  const { row } = props;
  const laneCount = Math.max(row.input.length, row.output.length, row.nodeIndex + 1, 1);
  const width = laneWidth * (laneCount + 1);
  const paths: Array<{ d: string; color: string; width?: number }> = [];

  row.input.forEach((lane, index) => {
    paths.push({ d: `M ${laneCenter(index)} 0 V ${laneHeight / 2}`, color: lane.color });
  });
  row.output.forEach((lane, index) => {
    paths.push({ d: `M ${laneCenter(index)} ${laneHeight / 2} V ${laneHeight}`, color: lane.color });
  });

  const currentX = laneCenter(row.nodeIndex);
  const parentIds = row.commit.parents ?? [];
  for (const parent of parentIds) {
    const parentIndex = row.output.findIndex((lane) => lane.id === parent);
    if (parentIndex === -1 || parentIndex === row.nodeIndex) continue;
    const parentX = laneCenter(parentIndex);
    const midY = laneHeight / 2;
    const curve = parentX > currentX ? 5 : -5;
    paths.push({
      d: `M ${currentX} ${midY} C ${currentX + curve} ${midY}, ${parentX - curve} ${midY}, ${parentX} ${laneHeight}`,
      color: row.output[parentIndex]?.color ?? row.nodeColor,
      width: 1.4,
    });
  }

  return (
    <svg className="scm-graph-svg" width={width} height={laneHeight} viewBox={`0 0 ${width} ${laneHeight}`} aria-hidden="true">
      {paths.map((path, index) => (
        <path key={index} d={path.d} stroke={path.color} strokeWidth={path.width ?? 1.4} fill="none" strokeLinecap="round" />
      ))}
      <circle className={cx('scm-graph-node', row.kind)} cx={currentX} cy={laneHeight / 2} r={row.kind === 'head' ? 6 : row.kind === 'merge' ? 5 : 4.5} stroke={row.nodeColor} />
      {row.kind === 'head' ? <circle className="scm-graph-node-inner" cx={currentX} cy={laneHeight / 2} r={2.2} /> : null}
    </svg>
  );
}

export function GitPanel(props: {
  api?: CoreApi;
  activeProjectId?: string;
  activeWorktreeId?: string;
  repoName?: string;
  activeDiffPath?: string;
  activeDiffStaged?: boolean;
  onOpenDiff?: (file: GitFileStatus) => Promise<void> | void;
  onReviewChanges?: (diff: string, branch: string, targetBranch?: string) => Promise<void> | void;
  onRefresh: () => Promise<void>;
}) {
  const [status, setStatus] = useState<GitStatus>();
  const [branches, setBranches] = useState<GitBranchT[]>([]);
  const [commits, setCommits] = useState<GitCommit[]>();
  const [stashes, setStashes] = useState<GitStashEntry[]>();
  const [selected, setSelected] = useState<GitFileStatus>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [tab, setTab] = useState<SubTab>('changes');
  const [branchMenu, setBranchMenu] = useState(false);
  const [newBranch, setNewBranch] = useState('');
  const [commitMenu, setCommitMenu] = useState(false);
  const [actionMenu, setActionMenu] = useState(false);
  const [targetBranch, setTargetBranch] = useState('');
  const [busy, setBusy] = useState(false);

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
    setCommits(undefined);
    setStashes(undefined);
    void refreshGit();
  }, [refreshGit]);

  useEffect(() => {
    if (!api || !activeProjectId) return;
    if (tab === 'history' && !commits) {
      api.gitLog(activeProjectId, activeWorktreeId).then(setCommits).catch((err) => toastError(err, 'Could not load history'));
    }
    if (tab === 'stash' && !stashes) {
      api.gitStashList(activeProjectId, activeWorktreeId).then(setStashes).catch((err) => toastError(err, 'Could not load stashes'));
    }
  }, [tab, commits, stashes, api, activeProjectId, activeWorktreeId]);

  useEffect(() => {
    if (api && activeProjectId && !commits) {
      api.gitLog(activeProjectId, activeWorktreeId).then(setCommits).catch(() => setCommits([]));
    }
  }, [api, activeProjectId, activeWorktreeId, commits]);

  useEffect(() => {
    if (!branches.length) return;
    if (targetBranch && branches.some((branch) => branch.name === targetBranch)) return;
    setTargetBranch(branches.find((branch) => !branch.current)?.name ?? status?.branch ?? branches[0]?.name ?? '');
  }, [branches, status?.branch, targetBranch]);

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
    } catch (err) {
      toastError(err, `${label || 'Git operation'} failed`);
    } finally {
      setBusy(false);
    }
  }

  async function selectFile(file: GitFileStatus) {
    setSelected(file);
    if (props.onOpenDiff) {
      await props.onOpenDiff(file);
    } else {
      toast('Diff opening is unavailable in this view', 'info', file.path);
    }
  }

  function generateCommitMessage() {
    if (!hasChanges) {
      toast('No changes to summarize', 'info');
      return;
    }
    const statusWords = new Set(files.map((file) => file.status));
    const target = files.length === 1 ? filename(files[0].path) : `${files.length} files`;
    const type = statusWords.has('added') ? 'feat' : statusWords.has('deleted') ? 'chore' : 'fix';
    const verb = statusWords.has('added') ? 'add' : statusWords.has('deleted') ? 'remove' : 'update';
    setMessage(`${type}: ${verb} ${target}`);
    setCommitMenu(false);
  }

  async function commit(stageAll = stagedCount === 0 && unstagedFiles.length > 0) {
    if (!message.trim()) {
      toast('Enter a commit message', 'info');
      return;
    }
    const text = message.trim();
    await run('Committed', async () => {
      await api!.gitCommit(activeProjectId!, text, stageAll, activeWorktreeId);
      setMessage('');
      setCommitMenu(false);
    }, { history: true });
  }

  async function reviewChanges() {
    if (!api || !activeProjectId || !props.onReviewChanges) return;
    await run('', async () => {
      const result = await api.gitDiff(activeProjectId, undefined, false, activeWorktreeId);
      if (!result.diff.trim()) {
        toast('No working tree diff to review', 'info');
        return;
      }
      await props.onReviewChanges!(result.diff, currentBranch, targetBranch);
    });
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
    }
  }

  async function checkout(branch: string) {
    setBranchMenu(false);
    if (status?.branch === branch) return;
    setSelected(undefined);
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
  const currentBranch = status?.branch ?? 'no branch';
  const repoName = props.repoName ?? 'Repository';
  const graphRows = useMemo(() => buildCommitGraph(commits ?? []), [commits]);

  function renderChangeSection(title: string, items: GitFileStatus[]) {
    return (
      <div className="change-section">
        <div className="change-section-head">
          <ChevronDown size={13} />
          <span>{title}</span>
          <em>{items.length}</em>
        </div>
        {items.map((file) => {
          const meta = gitStatusMeta(file.status);
          const activeFromTab = props.activeDiffPath === file.path && Boolean(props.activeDiffStaged) === file.staged;
          const active = props.activeDiffPath ? activeFromTab : selected?.path === file.path && selected?.staged === file.staged;
          return (
            <div
              className={cx('change-row', active && 'active')}
              key={`${file.path}-${file.staged}-${file.index}-${file.worktree}`}
              onClick={() => selectFile(file)}
            >
              <span className={cx('git-file-icon', meta.tone)}><GitBranch size={13} /></span>
              <span className="change-path" title={file.path}>{filename(file.path)}</span>
              <span className="change-dir" title={file.path}>{dirname(file.path)}</span>
              <span className={cx('git-badge', meta.tone)}>{meta.label}</span>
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
      <div className="git-scm-head">
        <div className="panel-title scm-title">{'\u6e90\u4ee3\u7801\u7ba1\u7406'}</div>
        <div className="toolbar-actions">
          <button className="icon-btn" onClick={refreshGit} title="Refresh"><RefreshCw size={14} /></button>
          <button className={cx('icon-btn', actionMenu && 'active')} onClick={() => setActionMenu((value) => !value)} title="More actions"><MoreHorizontal size={15} /></button>
        </div>
      </div>

      {actionMenu ? (
        <div className="scm-action-menu">
          <button onClick={() => { setActionMenu(false); void refreshGit(); }}><RefreshCw size={13} /> Refresh</button>
          <button
            disabled={!hasChanges || busy || unstagedFiles.length === 0}
            onClick={() => {
              setActionMenu(false);
              void run('Staged all', () => api!.gitStage(activeProjectId!, unstagedFiles.map((file) => file.path), activeWorktreeId));
            }}
          >
            <Plus size={13} /> Stage All Changes
          </button>
          <button
            disabled={stagedFiles.length === 0 || busy}
            onClick={() => {
              setActionMenu(false);
              void run('Unstaged all', () => api!.gitUnstage(activeProjectId!, stagedFiles.map((file) => file.path), activeWorktreeId));
            }}
          >
            <Minus size={13} /> Unstage All Changes
          </button>
          <button disabled={busy} onClick={() => { setActionMenu(false); void run('Pulled', () => api!.gitPull(activeProjectId!, activeWorktreeId), { history: true }); }}>
            <ArrowDownToLine size={13} /> Pull
          </button>
          <button disabled={busy} onClick={() => { setActionMenu(false); void run('Pushed', () => api!.gitPush(activeProjectId!, activeWorktreeId)); }}>
            <ArrowUpFromLine size={13} /> Push
          </button>
          <button
            disabled={busy || !hasChanges}
            onClick={() => {
              setActionMenu(false);
              setTab('stash');
              void run('Stashed', () => api!.gitStashPush(activeProjectId!, undefined, activeWorktreeId), { stash: true });
            }}
          >
            <Archive size={13} /> Stash
          </button>
        </div>
      ) : null}

      {error ? <div className="error-box">{error}</div> : null}

      <div className="git-scm-scroll">
        <section className="scm-section">
          <button className="scm-section-title" onClick={() => setTab('changes')}>
            <ChevronDown size={13} />
            <span>{'\u66f4\u6539'}</span>
            {hasChanges ? <em>{files.length}</em> : null}
          </button>

          <div className="commit-box vscode">
            <div className="commit-input-wrap">
              <textarea
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder={`\u63d0\u4ea4\u53d8\u66f4\u5185\u5bb9(Ctrl+Enter \u5728"${currentBranch}"\u63d0\u4ea4)`}
                onKeyDown={(event) => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') void commit(); }}
              />
              <button className="commit-ai" title="Generate commit message" onClick={generateCommitMessage}><Sparkles size={16} /></button>
              <button className={cx('commit-input-menu', commitMenu && 'active')} title="Commit options" onClick={() => setCommitMenu((value) => !value)}><ChevronDown size={14} /></button>
            </div>
            {commitMenu ? (
              <div className="commit-menu">
                <button onClick={generateCommitMessage} disabled={!hasChanges}><Sparkles size={13} /> Generate Commit Message</button>
                <button onClick={() => void commit(false)} disabled={busy || !message.trim() || stagedFiles.length === 0}><Check size={13} /> Commit Staged</button>
                <button onClick={() => void commit(true)} disabled={busy || !message.trim() || !hasChanges}><Plus size={13} /> Stage All and Commit</button>
              </div>
            ) : null}
            <button className="scm-commit-button" onClick={() => void commit()} disabled={busy || !message.trim() || !hasChanges}>
              <Check size={16} />
              <span>{'\u63d0\u4ea4'}</span>
              <small>Ctrl+Enter</small>
              <ChevronDown size={15} />
            </button>
            <div className="commit-actions">
              <button
                className="ghost-sm"
                disabled={!hasChanges || busy || unstagedFiles.length === 0}
                onClick={() => run('Staged all', () => api!.gitStage(activeProjectId!, unstagedFiles.map((file) => file.path), activeWorktreeId))}
              >
                Stage all
              </button>
              {stagedCount > 0 ? (
                <button className="ghost-sm" disabled={busy} onClick={() => run('Unstaged all', () => api!.gitUnstage(activeProjectId!, stagedFiles.map((file) => file.path), activeWorktreeId))}>
                  Unstage all
                </button>
              ) : null}
            </div>
          </div>

          <div className="file-list scm">
            {files.length === 0 ? (
              <div className="empty-state small">
                <Check size={20} />
                <span>Working tree clean</span>
              </div>
            ) : null}
            {stagedFiles.length > 0 ? renderChangeSection('\u6682\u5b58\u7684\u66f4\u6539', stagedFiles) : null}
            {unstagedFiles.length > 0 ? renderChangeSection('\u66f4\u6539', unstagedFiles) : null}
          </div>
        </section>

        <section className="scm-section repo-section">
          <button className="scm-section-title">
            <ChevronDown size={13} />
            <span>{'\u5b58\u50a8\u5e93'}</span>
          </button>
          <div className="repo-row">
            <Hash size={15} />
            <span className="repo-name">{repoName}</span>
            <button className="repo-branch" onClick={() => setBranchMenu((value) => !value)} disabled={!status}>
              <GitBranch size={14} />{currentBranch}<ChevronDown size={12} />
            </button>
            {status ? (
              <span className="track-counts" title="ahead / behind upstream">
                <RefreshCw size={12} />{status.ahead + status.behind}
                <ArrowUpFromLine size={11} />{status.ahead}
              </span>
            ) : null}
            <button className={cx('icon-btn xs', actionMenu && 'active')} title="Repository actions" onClick={() => setActionMenu((value) => !value)}><MoreHorizontal size={14} /></button>
          </div>
          {branchMenu ? (
            <div className="branch-menu inline" role="menu">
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
          <div className="git-actions vscode">
            <button onClick={() => run('Pulled', () => api!.gitPull(activeProjectId!, activeWorktreeId), { history: true })} disabled={busy}>
              <ArrowDownToLine size={13} /> Pull
            </button>
            <button onClick={() => run('Pushed', () => api!.gitPush(activeProjectId!, activeWorktreeId))} disabled={busy}>
              <ArrowUpFromLine size={13} /> Push
            </button>
            <button onClick={() => {
              setTab('stash');
              void run('Stashed', () => api!.gitStashPush(activeProjectId!, undefined, activeWorktreeId), { stash: true });
            }} disabled={busy || !hasChanges}>
              <Archive size={13} /> Stash
            </button>
          </div>
        </section>

        <section className="scm-section review-section">
          <button className="scm-section-title">
            <ChevronDown size={13} />
            <span>{'\u667a\u80fd\u4f53\u5ba1\u67e5'}</span>
          </button>
          <button className="review-button" onClick={() => void reviewChanges()} disabled={!hasChanges || busy || !props.onReviewChanges}>
            {'\u603b\u7ed3\u5e76\u5ba1\u67e5'}
            <ChevronDown size={15} />
          </button>
          <div className="review-compare">
            <span className="branch-select static"><GitBranch size={15} />{currentBranch}</span>
            <GitCompareArrows size={17} />
            <label className="branch-select select">
              <GitBranch size={15} />
              <select value={targetBranch || currentBranch} onChange={(event) => setTargetBranch(event.target.value)}>
                {branches.map((branch) => (
                  <option key={branch.name} value={branch.name}>{branch.name}</option>
                ))}
                {branches.length === 0 ? <option value={currentBranch}>{currentBranch}</option> : null}
              </select>
            </label>
          </div>
        </section>

        <section className="scm-section graph-section">
          <div className="graph-head">
            <button className="scm-section-title" onClick={() => setTab('history')}>
              <ChevronDown size={13} />
              <span>{'\u56fe\u5f62'}</span>
            </button>
            <div className="graph-actions">
              <button className="icon-btn xs" title="Refresh history" onClick={() => {
                setTab('history');
                if (api && activeProjectId) void api.gitLog(activeProjectId, activeWorktreeId).then(setCommits).catch((err) => toastError(err, 'Could not load history'));
              }}><RefreshCw size={13} /></button>
            </div>
          </div>
          <div className="graph-list">
            {!commits ? <p className="muted tiny pad">Loading...</p> : null}
            {commits && commits.length === 0 ? (
              <div className="empty-state small"><History size={20} /><span>No commits yet.</span></div>
            ) : null}
            {graphRows.map((row, index) => (
              <div className="graph-row" key={row.commit.hash} title={`${row.commit.hash}\n${row.commit.author} <${row.commit.email}>`}>
                <span className="graph-visual"><CommitGraphSvg row={row} /></span>
                <span className="graph-subject">{row.commit.subject}</span>
                <span className="graph-author">{row.commit.author}</span>
                {index === 0 ? <span className="graph-ref"><GitBranch size={11} />{currentBranch}</span> : null}
              </div>
            ))}
          </div>
        </section>

        {tab === 'stash' ? (
          <section className="scm-section">
            <button className="scm-section-title">
              <ChevronDown size={13} />
              <span>Stash</span>
            </button>
            <div className="stash-list scm">
              {!stashes ? <p className="muted tiny pad">Loading...</p> : null}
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
          </section>
        ) : null}
      </div>
    </section>
  );
}

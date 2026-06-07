import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Eye,
  File as FileIcon,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { CoreApi } from '../api';
import { basename, cx, formatBytes, gitStatusMeta, parentPath } from '../lib';
import { confirmDialog, toast, toastError } from '../feedback';
import { Markdown } from '../markdown';
import type { FileEntry, FileReadResult, FileSearchHit } from '../types';
import { MonacoTextEditor } from './MonacoEditors';

type Row = { entry: FileEntry; depth: number };

function ancestors(path: string): string[] {
  const parts = path.split('/').filter(Boolean);
  const result: string[] = [];
  let acc = '';
  for (let i = 0; i < parts.length - 1; i += 1) {
    acc = acc ? `${acc}/${parts[i]}` : parts[i];
    result.push(acc);
  }
  return result;
}

export function FilesPanel(props: { api?: CoreApi; activeProjectId?: string; activeWorktreeId?: string; onRefresh: () => Promise<void> }) {
  const [rootEntries, setRootEntries] = useState<FileEntry[]>([]);
  const [childrenByDir, setChildrenByDir] = useState<Record<string, FileEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());

  const [selectedPath, setSelectedPath] = useState<string>();
  const [preview, setPreview] = useState<FileReadResult>();
  const [content, setContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [showRendered, setShowRendered] = useState(false);
  const [saving, setSaving] = useState(false);

  const [newPath, setNewPath] = useState('');
  const [renaming, setRenaming] = useState<string>();
  const [renameValue, setRenameValue] = useState('');

  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<FileSearchHit[]>();
  const [searching, setSearching] = useState(false);

  const { api, activeProjectId, activeWorktreeId } = props;

  // Mirror the expanded set into a ref so context-change reloads can re-fetch the
  // open directories without re-running every time the user toggles a folder.
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  const loadDir = useCallback(
    async (path: string) => {
      if (!api || !activeProjectId) return [] as FileEntry[];
      const entries = await api.listFiles(activeProjectId, path, activeWorktreeId);
      setChildrenByDir((current) => ({ ...current, [path]: entries }));
      return entries;
    },
    [api, activeProjectId, activeWorktreeId],
  );

  const loadRoot = useCallback(async () => {
    if (!api || !activeProjectId) {
      setRootEntries([]);
      return;
    }
    try {
      setRootEntries(await api.listFiles(activeProjectId, '', activeWorktreeId));
    } catch (error) {
      setRootEntries([]);
      toastError(error, 'Could not list files');
    }
  }, [api, activeProjectId, activeWorktreeId]);

  // Re-read the root plus every currently-expanded directory so the tree stays
  // truthful after create/delete/rename without collapsing the user's view.
  const reloadTree = useCallback(async () => {
    await loadRoot();
    await Promise.all([...expandedRef.current].map((dir) => loadDir(dir).catch(() => [])));
  }, [loadRoot, loadDir]);

  // Full reset only when the PROJECT changes — a genuinely different file space.
  useEffect(() => {
    setExpanded(new Set());
    expandedRef.current = new Set();
    setChildrenByDir({});
    setSelectedPath(undefined);
    setPreview(undefined);
    setHits(undefined);
    setSearchOpen(false);
  }, [activeProjectId]);

  // (Re)load on any context change. Expansion is preserved across the brief
  // worktree-settle that follows selecting a project (undefined -> primary).
  useEffect(() => {
    void reloadTree();
  }, [reloadTree]);

  async function toggleDir(entry: FileEntry) {
    const next = new Set(expanded);
    if (next.has(entry.path)) {
      next.delete(entry.path);
      setExpanded(next);
      return;
    }
    next.add(entry.path);
    setExpanded(next);
    if (!childrenByDir[entry.path]) {
      setLoadingDirs((current) => new Set(current).add(entry.path));
      try {
        await loadDir(entry.path);
      } catch (error) {
        toastError(error, 'Could not open folder');
      } finally {
        setLoadingDirs((current) => {
          const updated = new Set(current);
          updated.delete(entry.path);
          return updated;
        });
      }
    }
  }

  async function openFile(entry: FileEntry) {
    if (!api || !activeProjectId) return;
    try {
      const result = await api.readFile(activeProjectId, entry.path, activeWorktreeId);
      setSelectedPath(entry.path);
      setPreview(result);
      setContent(result.previewKind === 'text' ? result.content : '');
      setDirty(false);
      setShowRendered(result.previewKind === 'text' && result.language === 'markdown');
    } catch (error) {
      toastError(error, 'Could not read file');
    }
  }

  async function save() {
    if (!api || !activeProjectId || !selectedPath || saving) return;
    setSaving(true);
    try {
      await api.writeFile(activeProjectId, selectedPath, content, activeWorktreeId);
      setDirty(false);
      setPreview((current) => (current ? { ...current, content } : current));
      await reloadTree();
      await props.onRefresh();
      toast('Saved', 'success', selectedPath);
    } catch (error) {
      toastError(error, 'Could not save file');
    } finally {
      setSaving(false);
    }
  }

  async function createEntry(kind: 'file' | 'dir') {
    if (!api || !activeProjectId || !newPath.trim()) {
      toast('Enter a path', 'info', kind === 'dir' ? 'e.g. src/components' : 'e.g. src/index.ts');
      return;
    }
    const target = newPath.trim().replace(/\\/g, '/');
    try {
      if (kind === 'dir') {
        await api.createDirectory(activeProjectId, target, activeWorktreeId);
      } else {
        await api.createFile(activeProjectId, target, '', activeWorktreeId);
      }
      setNewPath('');
      const toOpen = ancestors(target);
      setExpanded((current) => new Set([...current, ...toOpen]));
      await reloadTree();
      await Promise.all(toOpen.map((dir) => loadDir(dir).catch(() => [])));
      await props.onRefresh();
      toast(kind === 'dir' ? 'Folder created' : 'File created', 'success', target);
      if (kind === 'file') void openFile({ name: basename(target), path: target, isDir: false, size: 0 });
    } catch (error) {
      toastError(error, 'Could not create');
    }
  }

  async function deleteEntry(entry: FileEntry, event: ReactMouseEvent) {
    event.stopPropagation();
    if (!api || !activeProjectId) return;
    const ok = await confirmDialog({
      title: `Delete ${entry.isDir ? 'folder' : 'file'}?`,
      message: `"${entry.path}" will be permanently deleted from disk.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteFile(activeProjectId, entry.path, activeWorktreeId);
      if (selectedPath === entry.path) {
        setSelectedPath(undefined);
        setPreview(undefined);
      }
      await reloadTree();
      await props.onRefresh();
      toast('Deleted', 'success', entry.path);
    } catch (error) {
      toastError(error, 'Could not delete');
    }
  }

  function beginRename(entry: FileEntry, event: ReactMouseEvent) {
    event.stopPropagation();
    setRenaming(entry.path);
    setRenameValue(entry.name);
  }

  async function commitRename(entry: FileEntry) {
    if (!api || !activeProjectId) return;
    const trimmed = renameValue.trim();
    setRenaming(undefined);
    if (!trimmed || trimmed === entry.name) return;
    const parent = parentPath(entry.path);
    const to = parent ? `${parent}/${trimmed}` : trimmed;
    try {
      await api.renameFile(activeProjectId, entry.path, to, activeWorktreeId);
      if (selectedPath === entry.path) setSelectedPath(to);
      await reloadTree();
      await props.onRefresh();
      toast('Renamed', 'success', `${entry.name} -> ${trimmed}`);
    } catch (error) {
      toastError(error, 'Could not rename');
    }
  }

  async function runSearch() {
    if (!api || !activeProjectId || !query.trim()) return;
    setSearching(true);
    try {
      const result = await api.searchFiles(activeProjectId, query.trim(), activeWorktreeId);
      setHits(result.hits);
    } catch (error) {
      toastError(error, 'Search failed');
    } finally {
      setSearching(false);
    }
  }

  const rows = useMemo(() => {
    const build = (entries: FileEntry[], depth: number): Row[] => {
      const out: Row[] = [];
      for (const entry of entries) {
        out.push({ entry, depth });
        if (entry.isDir && expanded.has(entry.path)) {
          const kids = childrenByDir[entry.path];
          if (kids) out.push(...build(kids, depth + 1));
        }
      }
      return out;
    };
    return build(rootEntries, 0);
  }, [rootEntries, childrenByDir, expanded]);

  const isTextPreview = preview?.previewKind === 'text';
  const isImagePreview = preview?.previewKind === 'image';
  const isMarkdownPreview = isTextPreview && preview?.language === 'markdown';

  if (!activeProjectId) {
    return (
      <section className="panel fill">
        <div className="empty-state">
          <FileText size={26} />
          <span>Select a project to browse files.</span>
        </div>
      </section>
    );
  }

  return (
    <section className="panel files-panel">
      <div className="panel-toolbar">
        <div className="panel-title">
          <FileText size={15} /> Files
        </div>
        <div className="toolbar-actions">
          <button className={cx('icon-btn', searchOpen && 'active')} onClick={() => setSearchOpen((value) => !value)} title="Search in files">
            <Search size={14} />
          </button>
          <button className="icon-btn" onClick={() => void reloadTree()} title="Refresh">
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      <div className="mini-form create-row">
        <input value={newPath} onChange={(event) => setNewPath(event.target.value)} placeholder="path/to/new-item" spellCheck={false}
          onKeyDown={(event) => event.key === 'Enter' && createEntry('file')} />
        <button className="icon-btn" onClick={() => createEntry('file')} title="New file">
          <FilePlus size={14} />
        </button>
        <button className="icon-btn" onClick={() => createEntry('dir')} title="New folder">
          <FolderPlus size={14} />
        </button>
      </div>

      {searchOpen ? (
        <div className="search-block">
          <div className="mini-form">
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search file contents" spellCheck={false}
              onKeyDown={(event) => event.key === 'Enter' && runSearch()} />
            <button className="icon-btn" onClick={runSearch} title="Search">
              <Search size={14} className={searching ? 'spin' : undefined} />
            </button>
          </div>
          {hits ? (
            <div className="search-results">
              {hits.length === 0 ? <p className="muted tiny">No matches.</p> : null}
              {hits.map((hit, index) => (
                <button className="search-hit" key={`${hit.path}-${hit.line}-${index}`}
                  onClick={() => openFile({ name: basename(hit.path), path: hit.path, isDir: false, size: 0 })}>
                  <span className="hit-path">{hit.path}<em>:{hit.line}</em></span>
                  <code>{hit.preview}</code>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="tree">
        {rows.length === 0 ? <p className="muted tiny pad">This folder is empty.</p> : null}
        {rows.map(({ entry, depth }) => {
          const meta = gitStatusMeta(entry.gitStatus);
          const isSelected = selectedPath === entry.path;
          return (
            <div
              className={cx('tree-row', entry.isDir && 'dir', isSelected && 'active')}
              key={entry.path}
              style={{ paddingLeft: 6 + depth * 13 }}
              onClick={() => (entry.isDir ? void toggleDir(entry) : void openFile(entry))}
            >
              <span className="tree-twist">
                {entry.isDir ? (expanded.has(entry.path) ? <ChevronDown size={13} /> : <ChevronRight size={13} />) : null}
              </span>
              <span className="tree-icon">
                {entry.isDir ? (
                  expanded.has(entry.path) ? <FolderOpen size={13} /> : <Folder size={13} />
                ) : (
                  <FileIcon size={13} />
                )}
              </span>
              {renaming === entry.path ? (
                <input
                  className="rename-input"
                  autoFocus
                  value={renameValue}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => setRenameValue(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void commitRename(entry);
                    if (event.key === 'Escape') setRenaming(undefined);
                  }}
                  onBlur={() => setRenaming(undefined)}
                />
              ) : (
                <span className="tree-name">{entry.name}</span>
              )}
              {meta.label ? <span className={cx('git-badge', meta.tone)}>{meta.label}</span> : null}
              <span className="row-actions">
                <button className="icon-btn xs" aria-label="Rename" onClick={(event) => beginRename(entry, event)}>
                  <Pencil size={12} />
                </button>
                <button className="icon-btn xs danger" aria-label="Delete" onClick={(event) => deleteEntry(entry, event)}>
                  <Trash2 size={12} />
                </button>
              </span>
            </div>
          );
        })}
      </div>

      {selectedPath && preview ? (
        <div className="editor-panel">
          <div className="editor-head">
            <span className="editor-path" title={selectedPath}>
              {isImagePreview ? <ImageIcon size={13} /> : <FileText size={13} />}
              {selectedPath}
              {dirty ? <em className="dirty-dot" title="Unsaved changes">*</em> : null}
            </span>
            <div className="editor-actions">
              {isMarkdownPreview ? (
                <button className="icon-btn" onClick={() => setShowRendered((value) => !value)} title={showRendered ? 'Edit source' : 'Preview'}>
                  {showRendered ? <Pencil size={13} /> : <Eye size={13} />}
                </button>
              ) : null}
              {dirty ? (
                <button className="icon-btn" onClick={() => { setContent(preview.content); setDirty(false); }} title="Revert">
                  <RotateCcw size={13} />
                </button>
              ) : null}
              <button className="icon-btn" aria-label="Close file" onClick={() => { setSelectedPath(undefined); setPreview(undefined); }}>
                <X size={13} />
              </button>
            </div>
          </div>
          <div className="editor-body">
            {isImagePreview && !preview.tooLarge ? (
              <div className="image-preview">
                <img src={`data:${preview.mime};base64,${preview.content}`} alt={selectedPath} />
                <small className="muted">{formatBytes(preview.size)}</small>
              </div>
            ) : preview.previewKind === 'unsupported' || preview.binary ? (
              <div className="empty-state small">
                {isImagePreview ? <ImageIcon size={22} /> : <FileIcon size={22} />}
                <span>{isImagePreview ? 'Image too large to preview' : 'Preview is not available for this file type'} - {formatBytes(preview.size)}</span>
                <small className="muted">
                  {preview.reason === 'binary' ? 'Binary content is not shown.' : 'Only supported text/code and image files can be previewed.'}
                </small>
              </div>
            ) : showRendered ? (
              <div className="md-preview">
                <Markdown source={content} />
              </div>
            ) : (
              <MonacoTextEditor
                value={content}
                language={preview.language}
                readOnly={preview.tooLarge}
                onChange={(value) => {
                  if (preview.tooLarge) return;
                  setContent(value);
                  setDirty(true);
                }}
                onSave={() => {
                  if (!preview.tooLarge) void save();
                }}
              />
            )}
          </div>
          {isTextPreview ? (
            <div className="editor-foot">
              {preview.tooLarge ? (
                <small className="warn">Large file - opened read-only (first 2 MB shown).</small>
              ) : (
                <>
                  <span className="muted tiny">{formatBytes(preview.size)}</span>
                  <button className="primary-action inline" onClick={save} disabled={!dirty || saving}>
                    <Save size={14} /> {saving ? 'Saving' : 'Save'}
                  </button>
                </>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

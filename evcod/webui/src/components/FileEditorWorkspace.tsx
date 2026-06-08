import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Columns2,
  Eye,
  File as FileIcon,
  FileText,
  GitCompareArrows,
  Image as ImageIcon,
  Pencil,
  Pilcrow,
  RotateCcw,
  Rows3,
  Save,
  X,
} from 'lucide-react';
import { useRef } from 'react';
import { CoreApi } from '../api';
import { toast, toastError } from '../feedback';
import { basename, cx, formatBytes } from '../lib';
import { Markdown } from '../markdown';
import type { FileReadResult, GitDiffContent, WorkspaceTab } from '../types';
import { MonacoDiffViewer, MonacoTextEditor, type MonacoDiffHandle } from './MonacoEditors';

export function FileEditorWorkspace(props: {
  api?: CoreApi;
  projectId?: string;
  worktreeId?: string;
  tab?: WorkspaceTab;
  onRefresh: () => Promise<void>;
  onClose: (tab: WorkspaceTab) => Promise<void> | void;
}) {
  const [preview, setPreview] = useState<FileReadResult>();
  const [content, setContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [showRendered, setShowRendered] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [diffContent, setDiffContent] = useState<GitDiffContent>();
  const [diffLoading, setDiffLoading] = useState(false);
  const [sideBySide, setSideBySide] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth > 900));
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const diffRef = useRef<MonacoDiffHandle>(null);

  const path = props.tab?.path;
  const isDiffTab = props.tab?.kind === 'diff' || props.tab?.kind === 'diff-staged' || props.tab?.kind === 'diffViewer';
  const diffStaged = props.tab?.kind === 'diff-staged';

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (isDiffTab) {
        setPreview(undefined);
        setContent('');
        setDirty(false);
        setError('');
        return;
      }
      if (!props.api || !props.projectId || !path) {
        setPreview(undefined);
        setContent('');
        setDirty(false);
        setError('');
        return;
      }
      setLoading(true);
      setError('');
      try {
        const result = await props.api.readFile(props.projectId, path, props.worktreeId);
        if (cancelled) return;
        setPreview(result);
        setContent(result.previewKind === 'text' ? result.content : '');
        setDirty(false);
        setShowRendered(result.previewKind === 'text' && result.language === 'markdown');
      } catch (loadError) {
        if (cancelled) return;
        setPreview(undefined);
        setContent('');
        setDirty(false);
        setError(loadError instanceof Error ? loadError.message : 'Could not read file');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [props.api, props.projectId, props.worktreeId, path, isDiffTab]);

  useEffect(() => {
    let cancelled = false;
    async function loadDiff() {
      if (!isDiffTab) {
        setDiffContent(undefined);
        setDiffLoading(false);
        return;
      }
      if (!props.api || !props.projectId || !path) {
        setDiffContent(undefined);
        setError('');
        return;
      }
      setDiffLoading(true);
      setError('');
      try {
        const result = await props.api.gitDiffContent(props.projectId, path, diffStaged, props.worktreeId);
        if (!cancelled) setDiffContent(result);
      } catch (loadError) {
        if (!cancelled) {
          setDiffContent(undefined);
          setError(loadError instanceof Error ? loadError.message : 'Could not read diff');
        }
      } finally {
        if (!cancelled) setDiffLoading(false);
      }
    }
    void loadDiff();
    return () => {
      cancelled = true;
    };
  }, [props.api, props.projectId, props.worktreeId, path, isDiffTab, diffStaged]);

  async function save() {
    if (!props.api || !props.projectId || !path || !preview || preview.tooLarge || saving) return;
    setSaving(true);
    try {
      await props.api.writeFile(props.projectId, path, content, props.worktreeId);
      setDirty(false);
      setPreview({ ...preview, content });
      await props.onRefresh();
      toast('Saved', 'success', path);
    } catch (saveError) {
      toastError(saveError, 'Could not save file');
    } finally {
      setSaving(false);
    }
  }

  if (!props.tab || !path) {
    return (
      <div className="workspace-empty">
        <div className="empty-state">
          <FileText size={28} />
          <span>Open a file from the Files panel.</span>
        </div>
      </div>
    );
  }

  const isTextPreview = preview?.previewKind === 'text';
  const isImagePreview = preview?.previewKind === 'image';
  const isMarkdownPreview = isTextPreview && preview?.language === 'markdown';

  if (isDiffTab) {
    return (
      <section className="main-editor diff-editor" aria-label="Diff editor">
        <div className="main-editor-head">
          <div className="main-editor-title" title={path}>
            <GitCompareArrows size={15} />
            <span>{path}</span>
            {diffStaged ? <em className="editor-tag">staged</em> : <em className="editor-tag">working tree</em>}
          </div>
          <div className="main-editor-actions">
            <button className={cx('icon-btn', sideBySide && 'active')} title="Side-by-side diff" onClick={() => setSideBySide(true)}>
              <Columns2 size={14} />
            </button>
            <button className={cx('icon-btn', !sideBySide && 'active')} title="Inline diff" onClick={() => setSideBySide(false)}>
              <Rows3 size={14} />
            </button>
            <button className={cx('icon-btn', ignoreWhitespace && 'active')} title="Ignore whitespace" onClick={() => setIgnoreWhitespace((value) => !value)}>
              <Pilcrow size={14} />
            </button>
            <button className="icon-btn" title="Previous change" onClick={() => diffRef.current?.previousChange()}>
              <ChevronUp size={14} />
            </button>
            <button className="icon-btn" title="Next change" onClick={() => diffRef.current?.nextChange()}>
              <ChevronDown size={14} />
            </button>
            <button className="icon-btn" aria-label="Close diff" onClick={() => props.onClose(props.tab!)}>
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="main-editor-body">
          {diffLoading ? (
            <div className="empty-state small">
              <GitCompareArrows size={22} />
              <span>Opening diff for {basename(path)}</span>
            </div>
          ) : error ? (
            <div className="empty-state small">
              <FileIcon size={22} />
              <span>{error}</span>
            </div>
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
            <pre className="diff-view standalone">{diffContent.diff}</pre>
          ) : (
            <div className="empty-state small">
              <GitCompareArrows size={22} />
              <span>No diff output.</span>
            </div>
          )}
        </div>

        <div className="main-editor-foot">
          <span>{diffContent?.originalLabel ?? (diffStaged ? 'HEAD' : 'Index')}</span>
          <span>{diffContent?.modifiedLabel ?? (diffStaged ? 'Index' : 'Working Tree')}</span>
          {diffContent?.unsupported ? <span className="warn">{diffContent.reason ?? 'unsupported diff preview'}</span> : null}
        </div>
      </section>
    );
  }

  return (
    <section className="main-editor" aria-label="File editor">
      <div className="main-editor-head">
        <div className="main-editor-title" title={path}>
          {isImagePreview ? <ImageIcon size={15} /> : <FileText size={15} />}
          <span>{path}</span>
          {dirty ? <em className="dirty-dot" title="Unsaved changes">*</em> : null}
        </div>
        <div className="main-editor-actions">
          {isMarkdownPreview ? (
            <button className="icon-btn" onClick={() => setShowRendered((value) => !value)} title={showRendered ? 'Edit source' : 'Preview'}>
              {showRendered ? <Pencil size={14} /> : <Eye size={14} />}
            </button>
          ) : null}
          {dirty && preview ? (
            <button className="icon-btn" onClick={() => { setContent(preview.content); setDirty(false); }} title="Revert">
              <RotateCcw size={14} />
            </button>
          ) : null}
          {isTextPreview && !preview?.tooLarge ? (
            <button className="primary-action inline" onClick={save} disabled={!dirty || saving}>
              <Save size={14} /> {saving ? 'Saving' : 'Save'}
            </button>
          ) : null}
          <button className="icon-btn" aria-label="Close file" onClick={() => props.onClose(props.tab!)}>
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="main-editor-body">
        {loading ? (
          <div className="empty-state small">
            <FileText size={22} />
            <span>Opening {basename(path)}</span>
          </div>
        ) : error ? (
          <div className="empty-state small">
            <FileIcon size={22} />
            <span>{error}</span>
          </div>
        ) : isImagePreview && preview && !preview.tooLarge ? (
          <div className="image-preview full">
            <img src={`data:${preview.mime};base64,${preview.content}`} alt={path} />
            <small className="muted">{formatBytes(preview.size)}</small>
          </div>
        ) : preview?.previewKind === 'unsupported' || preview?.binary ? (
          <div className="empty-state small">
            {isImagePreview ? <ImageIcon size={22} /> : <FileIcon size={22} />}
            <span>{isImagePreview ? 'Image too large to preview' : 'Preview is not available for this file type'} - {formatBytes(preview?.size)}</span>
            <small className="muted">
              {preview?.reason === 'binary' ? 'Binary content is not shown.' : 'Only supported text/code and image files can be previewed.'}
            </small>
          </div>
        ) : showRendered ? (
          <div className="md-preview main">
            <Markdown source={content} />
          </div>
        ) : preview ? (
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
        ) : null}
      </div>

      <div className="main-editor-foot">
        <span>{preview?.language || preview?.extension || 'file'}</span>
        <span>{formatBytes(preview?.size)}</span>
        {preview?.tooLarge ? <span className="warn">Large file opened read-only. First 2 MB shown.</span> : null}
      </div>
    </section>
  );
}

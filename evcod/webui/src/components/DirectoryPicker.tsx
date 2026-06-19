import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, CornerLeftUp, Folder, FolderOpen, RefreshCw, X } from 'lucide-react';
import { CoreApi } from '../api';
import { toast } from '../feedback';
import type { DirectoryListing } from '../types';

type Crumb = { label: string; path: string };

// Split an absolute path into clickable breadcrumb segments. Works for both
// Windows (C:\a\b) and POSIX (/a/b) styles by sniffing the separator.
function toCrumbs(path: string): Crumb[] {
  if (!path) return [];
  const sep = path.includes('\\') ? '\\' : '/';
  const segments = path.split(/[\\/]/).filter(Boolean);
  const crumbs: Crumb[] = [];
  let acc = '';
  segments.forEach((segment, index) => {
    if (index === 0 && sep === '\\') {
      acc = segment.endsWith(':') ? `${segment}\\` : segment;
    } else if (index === 0) {
      acc = `/${segment}`;
    } else {
      acc = acc.endsWith(sep) ? `${acc}${segment}` : `${acc}${sep}${segment}`;
    }
    crumbs.push({ label: segment, path: acc });
  });
  return crumbs;
}

export function DirectoryPicker(props: {
  api?: CoreApi;
  initialPath?: string;
  onCancel: () => void;
  onSelect: (path: string) => void;
}) {
  const [listing, setListing] = useState<DirectoryListing>();
  const [path, setPath] = useState(props.initialPath ?? '');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const editedPathRef = useRef(false);
  const pathInputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(
    async (target?: string) => {
      if (!props.api) {
        setError('Core connection required — add an endpoint and API key first.');
        return;
      }
      setLoading(true);
      try {
        setError('');
        const next = await props.api.browseDirectories(target);
        setListing(next);
        const currentInput = pathInputRef.current?.value ?? '';
        if (target !== undefined || (!editedPathRef.current && !currentInput.trim())) {
          setPath(next.path || target || '');
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Directory browse failed');
      } finally {
        setLoading(false);
      }
    },
    [props.api],
  );

  useEffect(() => {
    if (!editedPathRef.current) void load(props.initialPath);
  }, [load, props.initialPath]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') props.onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  const crumbs = toCrumbs(listing?.path ?? '');

  return (
    <div className="picker-backdrop" role="presentation" onMouseDown={props.onCancel}>
      <section className="directory-picker" aria-label="Remote folder picker" onMouseDown={(event) => event.stopPropagation()}>
        <div className="picker-title">
          <strong>
            <FolderOpen size={15} /> Choose core folder
          </strong>
          <button aria-label="Close folder picker" onClick={props.onCancel}>
            <X size={14} />
          </button>
        </div>

        <div className="picker-breadcrumb">
          <button
            className="crumb-up"
            aria-label="Up one level"
            disabled={!listing?.parent}
            onClick={() => listing?.parent && load(listing.parent)}
          >
            <ArrowUp size={13} />
          </button>
          <div className="crumbs">
            {crumbs.length === 0 ? <span className="muted">Default locations</span> : null}
            {crumbs.map((crumb, index) => (
              <span className="crumb" key={`${crumb.path}:${index}`}>
                <button onClick={() => load(crumb.path)}>{crumb.label}</button>
                {index < crumbs.length - 1 ? <span className="crumb-sep">/</span> : null}
              </span>
            ))}
          </div>
        </div>

        <div className="path-picker-row">
          <input
            ref={pathInputRef}
            value={path}
            onChange={(event) => {
              editedPathRef.current = true;
              setPath(event.target.value);
            }}
            onInput={(event) => {
              editedPathRef.current = true;
              setPath(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') load(pathInputRef.current?.value ?? path);
            }}
            placeholder="C:\\path\\to\\workspace"
            spellCheck={false}
          />
          <button onClick={() => load(pathInputRef.current?.value ?? path)}>
            <RefreshCw size={14} className={loading ? 'spin' : undefined} /> Open
          </button>
        </div>

        {error ? <div className="error-box">{error}</div> : null}

        <div className="directory-list">
          {listing?.parent ? (
            <button className="directory-row parent" onClick={() => load(listing.parent)}>
              <CornerLeftUp size={14} />
              <span>..</span>
              <small>{listing.parent}</small>
            </button>
          ) : null}
          {listing?.entries.length === 0 && !error ? (
            <div className="empty-state small">
              <Folder size={20} />
              <span>No sub-folders here.</span>
            </div>
          ) : null}
          {listing?.entries.map((entry, index) => (
            <button className="directory-row" key={`${entry.path}:${entry.name}:${index}`} onClick={() => load(entry.path)}>
              <Folder size={14} />
              <span>{entry.name}</span>
              <small>{entry.path}</small>
            </button>
          ))}
        </div>

        <div className="picker-actions">
          <span className="picker-current" title={path}>
            {path || 'Select a folder'}
          </span>
          <div className="picker-buttons">
            <button onClick={props.onCancel}>Cancel</button>
            <button
              className="primary-action"
              disabled={!path.trim()}
              onClick={() => {
                if (!path.trim()) {
                  toast('Choose a folder first', 'info');
                  return;
                }
                props.onSelect(path.trim());
              }}
            >
              Select Folder
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

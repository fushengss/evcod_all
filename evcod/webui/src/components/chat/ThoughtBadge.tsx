import { useEffect, useState } from 'react';
import { BrainCircuit, ChevronRight } from 'lucide-react';
import { cx, formatTime } from '../../lib';
import type { ThoughtStreamItem } from '../../chat/streamTypes';

export function ThoughtBadge({ item }: { item: ThoughtStreamItem }) {
  const loading = item.status === 'loading';
  const [expanded, setExpanded] = useState(loading);

  useEffect(() => {
    if (!loading) setExpanded(false);
  }, [loading]);

  return (
    <article className={cx('stream-badge thought', loading && 'running', expanded && 'expanded')}>
      <button type="button" className="stream-badge-head" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded}>
        <span className="stream-badge-icon">
          <BrainCircuit size={14} />
        </span>
        <span className="stream-badge-title">{loading ? item.subject : 'Thought complete'}</span>
        <span className="stream-badge-summary">{formatTime(item.timestamp.toISOString())}</span>
        <ChevronRight size={13} />
      </button>
      {expanded ? (
        <div className="stream-badge-detail">
          <pre>{item.text || (loading ? 'Thinking...' : 'No reasoning content.')}</pre>
        </div>
      ) : null}
    </article>
  );
}

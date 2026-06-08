import { useMemo, useState } from 'react';
import { Bot, ChevronRight, FileText, Globe, ListChecks, Pencil, Search, SquareTerminal, Wrench } from 'lucide-react';
import { toolSummary } from '../../chat/toolDetail';
import { cx, formatTime } from '../../lib';
import type { EvcodToolDetail, ToolCallStreamItem } from '../../chat/streamTypes';
import { ToolCallDetails } from './ToolCallDetails';

export function ToolCallBadge({ item, isLastInSequence }: { item: ToolCallStreamItem; isLastInSequence?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = useMemo(() => toolIcon(item.detail), [item.detail]);
  const loading = item.status === 'running';
  const failed = item.status === 'failed';
  const summary = toolSummary(item.detail, item.name);

  return (
    <article className={cx('stream-badge tool', loading && 'running', failed && 'failed', expanded && 'expanded', isLastInSequence && 'last')}>
      <button type="button" className="stream-badge-head" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded}>
        <span className="stream-badge-icon">
          <Icon size={14} />
        </span>
        <span className="stream-badge-title">{displayToolName(item.name, item.detail)}</span>
        <span className="stream-badge-summary">{summary}</span>
        <span className={cx('tool-state', stateTone(item.status))}>{item.status}</span>
        <time>{formatTime(item.timestamp.toISOString())}</time>
        <ChevronRight size={13} />
      </button>
      {expanded ? (
        <div className="stream-badge-detail">
          <ToolCallDetails detail={item.detail} input={item.input} output={item.output} error={item.error} />
        </div>
      ) : null}
    </article>
  );
}

function displayToolName(name: string, detail: EvcodToolDetail) {
  if (detail.type === 'plan') return 'Plan';
  return name || detail.type;
}

function stateTone(status: ToolCallStreamItem['status']) {
  if (status === 'running') return 'run';
  if (status === 'failed' || status === 'canceled') return 'bad';
  return 'ok';
}

function toolIcon(detail: EvcodToolDetail) {
  switch (detail.type) {
    case 'shell':
      return SquareTerminal;
    case 'read':
    case 'write':
      return FileText;
    case 'edit':
      return Pencil;
    case 'search':
      return Search;
    case 'fetch':
      return Globe;
    case 'plan':
      return ListChecks;
    case 'sub_agent':
      return Bot;
    default:
      return Wrench;
  }
}

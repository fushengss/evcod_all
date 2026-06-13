import { useMemo, useState } from 'react';
import { Activity, FileText, GitBranch, Trash2 } from 'lucide-react';
import { CoreApi } from '../api';
import { cx, formatTime } from '../lib';
import type { GitFileStatus, RpcEvent } from '../types';
import { FilesPanel } from './FilesPanel';
import { GitPanel } from './GitPanel';

type Panel = 'files' | 'git' | 'events';

export function RightPanel(props: {
  api?: CoreApi;
  activeProjectId?: string;
  activeWorktreeId?: string;
  repoName?: string;
  activeFilePath?: string;
  events: RpcEvent[];
  panel: Panel;
  onPanel: (panel: Panel) => void;
  onOpenFile?: (path: string) => Promise<void> | void;
  onOpenDiff?: (file: GitFileStatus) => Promise<void> | void;
  activeDiffPath?: string;
  activeDiffStaged?: boolean;
  onReviewChanges?: (diff: string, branch: string, targetBranch?: string) => Promise<void> | void;
  onClearEvents: () => void;
  onRefresh: () => Promise<void>;
}) {
  return (
    <aside className="right-panel">
      <div className="side-switcher">
        <button className={cx(props.panel === 'files' && 'selected')} onClick={() => props.onPanel('files')}>
          <FileText size={14} /> Files
        </button>
        <button className={cx(props.panel === 'git' && 'selected')} onClick={() => props.onPanel('git')}>
          <GitBranch size={14} /> Git
        </button>
        <button className={cx(props.panel === 'events' && 'selected')} onClick={() => props.onPanel('events')}>
          <Activity size={14} /> Events
        </button>
      </div>
      <div className="right-panel-body">
        {props.panel === 'files' ? <FilesPanel {...props} /> : null}
        {props.panel === 'git' ? <GitPanel {...props} /> : null}
        {props.panel === 'events' ? <EventsPanel events={props.events} onClear={props.onClearEvents} /> : null}
      </div>
    </aside>
  );
}

const EVENT_TONE: Record<string, string> = {
  terminalOutput: 'neutral',
  paneOwnershipChanged: 'info',
  'message.stream': 'info',
  'message.delta': 'info',
  'message.status': 'info',
  'agent.session.bound': 'ok',
  'agent.session.updated': 'info',
  'agent.lifecycle.changed': 'info',
  'agent.lock.changed': 'warn',
  'agent.cancel.requested': 'warn',
  'tool.call': 'warn',
  'tool.result': 'ok',
  'turn.accepted': 'info',
  'turn.completed': 'ok',
  'turn.failed': 'danger',
  'turn.cancelled': 'warn',
  'turn.rejected': 'danger',
  'turn.retried': 'info',
  'stream.lagged': 'danger',
};

function EventsPanel(props: { events: RpcEvent[]; onClear: () => void }) {
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState<number | null>(null);

  const rows = useMemo(() => {
    const list = props.events.map((event, index) => ({ event, index }));
    const needle = filter.trim().toLowerCase();
    const filtered = needle ? list.filter(({ event }) => event.event.toLowerCase().includes(needle)) : list;
    return filtered.slice(-60).reverse();
  }, [props.events, filter]);

  return (
    <section className="panel events-panel">
      <div className="panel-toolbar">
        <div className="panel-title">
          <Activity size={15} /> Live events
        </div>
        <button className="icon-btn" onClick={props.onClear} title="Clear events">
          <Trash2 size={14} />
        </button>
      </div>
      <div className="mini-form single">
        <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter by event name" spellCheck={false} />
      </div>
      <div className="event-list">
        {rows.length === 0 ? <p className="muted tiny pad">No events yet.</p> : null}
        {rows.map(({ event, index }) => {
          const tone = EVENT_TONE[event.event] ?? 'neutral';
          const payload = JSON.stringify(event.payload);
          const ts = typeof event.payload.timestamp === 'string' ? formatTime(event.payload.timestamp) : '';
          return (
            <div className={cx('event-row', expanded === index && 'expanded')} key={`${event.event}-${index}`}
              onClick={() => setExpanded(expanded === index ? null : index)}>
              <div className="event-line">
                <span className={cx('event-dot', tone)} />
                <span className="event-name">{event.event}</span>
                {ts ? <time>{ts}</time> : null}
              </div>
              <code className="event-payload">{expanded === index ? JSON.stringify(event.payload, null, 2) : payload.slice(0, 140)}</code>
            </div>
          );
        })}
      </div>
    </section>
  );
}

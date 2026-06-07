import { Eraser, MessageSquare, Plus, TerminalSquare, X } from 'lucide-react';
import { cx } from '../lib';
import type { AppMode, PaneViewState } from '../store';
import type { TerminalPane } from '../types';

// A single, always-visible strip of pane tabs shared by both views. Every pane is
// an independent unit that the user flips between terminal and chat *in its own
// tab* — switching one pane's mode never touches another pane or the worktree.
export function PaneTabs(props: {
  panes: TerminalPane[];
  activePaneId?: string;
  paneViews: Record<string, PaneViewState>;
  globalMode: AppMode;
  showChatControls: boolean;
  onActivate: (id: string) => void;
  onSetMode: (paneId: string, mode: AppMode) => void;
  onNew: () => void;
  onClose: (pane: TerminalPane) => void;
  onClear?: () => void;
}) {
  const activeMode = props.showChatControls
    ? props.activePaneId
      ? props.paneViews[props.activePaneId]?.mode ?? props.globalMode
      : props.globalMode
    : 'terminal';

  return (
    <div className="pane-strip">
      <div className="tabbar-scroll">
        {props.panes.map((pane) => {
          const mode = props.showChatControls ? props.paneViews[pane.id]?.mode ?? props.globalMode : 'terminal';
          const isChat = mode === 'conversation';
          const selected = pane.id === props.activePaneId;
          return (
            <div className={cx('term-tab', selected && 'selected', isChat && 'chat')} key={pane.id}>
              <button className="term-tab-main" onClick={() => props.onActivate(pane.id)} title={pane.cwd}>
                <span className={cx('term-dot', pane.status === 'running' ? 'live' : 'dead')} />
                {isChat ? <MessageSquare size={13} /> : <TerminalSquare size={13} />}
                <span className="term-tab-title">{pane.title}</span>
              </button>
              {props.showChatControls ? (
                <button
                  className="term-tab-mode"
                  title={isChat ? 'Show as terminal' : 'Show as chat'}
                  aria-label={isChat ? `Show ${pane.title} as terminal` : `Show ${pane.title} as chat`}
                  onClick={() => {
                    props.onActivate(pane.id);
                    props.onSetMode(pane.id, isChat ? 'terminal' : 'conversation');
                  }}
                >
                  {isChat ? <TerminalSquare size={12} /> : <MessageSquare size={12} />}
                </button>
              ) : null}
              <button className="term-tab-x" aria-label={`Close ${pane.title}`} onClick={() => props.onClose(pane)}>
                <X size={11} />
              </button>
            </div>
          );
        })}
        <button className="strip-ghost" onClick={props.onNew}>
          <Plus size={13} /> New pane
        </button>
      </div>
      {props.activePaneId && activeMode === 'terminal' && props.onClear ? (
        <button className="strip-ghost" onClick={props.onClear} title="Clear view">
          <Eraser size={13} />
        </button>
      ) : null}
    </div>
  );
}
